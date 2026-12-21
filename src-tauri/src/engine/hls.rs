use anyhow::{anyhow, Result};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, USER_AGENT};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::{mpsc, Semaphore};
use url::Url;

use super::ffmpeg::FfmpegEngine;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamQuality {
    pub name: String,
    pub resolution: String,
    pub fps: u32,
    pub bandwidth: u64,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadProgress {
    pub id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub downloaded_segments: usize,
    pub total_segments: usize,
    pub speed_mbps: f64,
    pub percentage: f64,
    pub status: String,
    pub is_finished: bool,
    #[serde(default)]
    pub downloaded_seconds: f64,
    #[serde(default)]
    pub total_seconds: f64,
    #[serde(default)]
    pub speed_limit_mbps: f64,
}

#[derive(Debug, Clone)]
pub struct HlsDownloadOptions {
    pub output_format: String, // "mp4" | "mov" | "mov_pcm" | "mkv" | "ts"
    pub stable_sync: bool,
}

impl Default for HlsDownloadOptions {
    fn default() -> Self {
        Self {
            output_format: "mp4".to_string(),
            stable_sync: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct HlsSegment {
    pub sequence: usize,
    pub url: String,
    pub duration: f64,
    pub is_ad: bool,
    pub init_url: Option<String>,
    pub init_byte_range: Option<(u64, u64)>,
    pub byte_range: Option<(u64, u64)>,
    pub discontinuity_before: bool,
}

#[derive(Debug)]
struct RateLimiterState {
    tokens: f64,
    last_update: Instant,
}

/// Thread-safe, dynamically adjustable token-bucket rate limiter.
/// Changing or removing the limit takes effect within <=50ms across all active workers.
#[derive(Debug)]
pub struct DynamicRateLimiter {
    bytes_per_sec_bits: AtomicU64,
    generation: AtomicU64,
    state: std::sync::Mutex<RateLimiterState>,
}

impl DynamicRateLimiter {
    pub fn new(limit_mb_s: Option<f64>) -> Self {
        let bytes_per_sec = match limit_mb_s {
            Some(mb_s) if mb_s > 0.001 => mb_s * 1024.0 * 1024.0,
            _ => 0.0,
        };
        let initial_tokens = if bytes_per_sec > 0.0 {
            (bytes_per_sec * 0.5).clamp(32_768.0, 1_048_576.0)
        } else {
            0.0
        };
        Self {
            bytes_per_sec_bits: AtomicU64::new(bytes_per_sec.to_bits()),
            generation: AtomicU64::new(0),
            state: std::sync::Mutex::new(RateLimiterState {
                tokens: initial_tokens,
                last_update: Instant::now(),
            }),
        }
    }

    pub fn set_limit_mb_s(&self, limit_mb_s: Option<f64>) {
        let bytes_per_sec = match limit_mb_s {
            Some(mb_s) if mb_s > 0.001 => mb_s * 1024.0 * 1024.0,
            _ => 0.0,
        };
        self.bytes_per_sec_bits
            .store(bytes_per_sec.to_bits(), Ordering::Release);
        self.generation.fetch_add(1, Ordering::Release);
        if let Ok(mut st) = self.state.lock() {
            let max_burst = if bytes_per_sec > 0.0 {
                (bytes_per_sec * 0.5).clamp(32_768.0, 1_048_576.0)
            } else {
                0.0
            };
            st.tokens = st.tokens.max(0.0).min(max_burst);
            st.last_update = Instant::now();
        }
    }

    pub fn get_limit_mb_s(&self) -> f64 {
        let bps = f64::from_bits(self.bytes_per_sec_bits.load(Ordering::Acquire));
        if bps > 0.0 {
            bps / (1024.0 * 1024.0)
        } else {
            0.0
        }
    }

    pub async fn acquire(&self, bytes: usize, cancel_token: &AtomicBool) {
        if bytes == 0 {
            return;
        }
        let rate = f64::from_bits(self.bytes_per_sec_bits.load(Ordering::Acquire));
        if rate <= 0.0 {
            return;
        }

        let my_gen = self.generation.load(Ordering::Acquire);
        let wait_secs = {
            let Ok(mut st) = self.state.lock() else {
                return;
            };
            let max_burst = (rate * 0.5).clamp(32_768.0, 1_048_576.0);
            let now = Instant::now();
            let elapsed = now.saturating_duration_since(st.last_update).as_secs_f64();
            st.last_update = now;
            st.tokens = (st.tokens + elapsed * rate).min(max_burst);
            st.tokens -= bytes as f64;
            if st.tokens < 0.0 {
                (-st.tokens) / rate
            } else {
                0.0
            }
        };

        if wait_secs <= 0.001 {
            return;
        }

        let mut remaining = Duration::from_secs_f64(wait_secs);
        let slice = Duration::from_millis(50);
        while !remaining.is_zero() {
            if cancel_token.load(Ordering::Relaxed)
                || self.generation.load(Ordering::Acquire) != my_gen
                || f64::from_bits(self.bytes_per_sec_bits.load(Ordering::Acquire)) <= 0.0
            {
                break;
            }
            let step = remaining.min(slice);
            tokio::time::sleep(step).await;
            remaining = remaining.saturating_sub(step);
        }
    }
}

/// Sliding-window throughput calculator (~2.5s window) so real-time speed responds quickly
/// when the user edits download speed limits mid-download.
struct SpeedTracker {
    samples: VecDeque<(Instant, u64)>,
    window: Duration,
}

impl SpeedTracker {
    fn new() -> Self {
        let mut samples = VecDeque::with_capacity(16);
        samples.push_back((Instant::now(), 0));
        Self {
            samples,
            window: Duration::from_secs_f64(2.5),
        }
    }

    fn record_and_mbps(&mut self, total_bytes: u64) -> f64 {
        let now = Instant::now();
        self.samples.push_back((now, total_bytes));
        while self.samples.len() > 2 {
            if let Some(&(front_time, _)) = self.samples.front() {
                if now.saturating_duration_since(front_time) > self.window {
                    self.samples.pop_front();
                } else {
                    break;
                }
            }
        }
        if let (Some(&(t0, b0)), Some(&(t1, b1))) = (self.samples.front(), self.samples.back()) {
            let dt = t1.saturating_duration_since(t0).as_secs_f64();
            if dt >= 0.1 {
                let db = b1.saturating_sub(b0);
                return (db as f64 * 8.0) / (dt * 1_000_000.0);
            }
        }
        0.0
    }
}

pub struct HlsDownloader {
    client: reqwest::Client,
    direct_client: reqwest::Client,
    ffmpeg: Arc<FfmpegEngine>,
}

enum PlaylistOrDirect {
    Playlist(Vec<HlsSegment>, bool, String),
    Direct(reqwest::Response, String),
}

impl HlsDownloader {
    pub fn new(ffmpeg: Arc<FfmpegEngine>) -> Self {
        let mut headers = HeaderMap::new();
        headers.insert(
            USER_AGENT,
            HeaderValue::from_static("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"),
        );
        headers.insert(
            ACCEPT,
            HeaderValue::from_static("*/*"),
        );

        let client = reqwest::Client::builder()
            .default_headers(headers.clone())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(45))
            .build()
            .unwrap_or_default();

        let direct_client = reqwest::Client::builder()
            .default_headers(headers)
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default();

        Self { client, direct_client, ffmpeg }
    }

    fn is_direct_media_url(url: &str) -> bool {
        let path = Url::parse(url)
            .map(|u| u.path().to_lowercase())
            .unwrap_or_else(|_| url.split(['?', '#']).next().unwrap_or("").to_lowercase());
        path.ends_with(".mp4")
            || path.ends_with(".m4v")
            || path.ends_with(".mov")
            || path.ends_with(".webm")
            || path.ends_with(".mkv")
            || path.ends_with(".avi")
            || path.ends_with(".flv")
    }

    fn is_direct_media_content_type(content_type: &str) -> bool {
        let ct = content_type.split(';').next().unwrap_or("").trim().to_lowercase();
        if ct.is_empty()
            || ct == "application/vnd.apple.mpegurl"
            || ct == "application/x-mpegurl"
            || ct == "audio/mpegurl"
            || ct == "audio/x-mpegurl"
        {
            return false;
        }
        ct.starts_with("video/") || ct.starts_with("audio/") || ct == "application/mp4"
    }

    /// Fetches and parses a master M3U8 playlist to extract available stream qualities
    pub async fn fetch_qualities(&self, master_url: &str) -> Result<Vec<StreamQuality>> {
        if Self::is_direct_media_url(master_url) {
            return Ok(vec![StreamQuality {
                name: "Original (Calidad Directa)".to_string(),
                resolution: "Original".to_string(),
                fps: 60,
                bandwidth: 0,
                url: master_url.to_string(),
            }]);
        }

        let text = self.client.get(master_url).send().await?.text().await?;
        let base_url = Url::parse(master_url)?;

        let mut qualities = Vec::new();
        let lines: Vec<&str> = text.lines().collect();

        for i in 0..lines.len() {
            let line = lines[i].trim();
            if line.starts_with("#EXT-X-STREAM-INF:") {
                let mut bandwidth = 0;
                let mut resolution = "Desconocida".to_string();
                let mut fps = 30;
                let mut name = "Audio / Alternativo".to_string();

                for (k, v) in Self::parse_m3u8_attributes(line.trim_start_matches("#EXT-X-STREAM-INF:")) {
                    let v = v.as_str();
                    match k.as_str() {
                        "BANDWIDTH" => bandwidth = v.parse().unwrap_or(0),
                        "RESOLUTION" => {
                            resolution = v.to_string();
                            if resolution.contains("1920x1080") {
                                name = "1080p (Source)".to_string();
                            } else if resolution.contains("1280x720") {
                                name = "720p".to_string();
                            } else if resolution.contains("852x480") || resolution.contains("854x480") {
                                name = "480p".to_string();
                            } else if resolution.contains("640x360") {
                                name = "360p".to_string();
                            } else if resolution.contains("284x160") || resolution.contains("256x144") {
                                name = "160p".to_string();
                            }
                        }
                        "FRAME-RATE" => fps = v.parse::<f64>().unwrap_or(30.0) as u32,
                        "VIDEO" => {
                            if v == "chunked" {
                                name = format!("{} (Source)", resolution);
                            }
                        }
                        _ => {}
                    }
                }

                if i + 1 < lines.len() {
                    let stream_uri = lines[i + 1].trim();
                    if !stream_uri.starts_with('#') && !stream_uri.is_empty() {
                        let resolved_url = base_url.join(stream_uri)?.to_string();
                        qualities.push(StreamQuality {
                            name: if fps > 30 && !name.contains(&fps.to_string()) && !name.to_lowercase().contains("source") {
                                format!("{}{}", name, fps)
                            } else {
                                name
                            },
                            resolution,
                            fps,
                            bandwidth,
                            url: resolved_url,
                        });
                    }
                }
            }
        }

        if qualities.is_empty() {
            qualities.push(StreamQuality {
                name: "Original (Calidad Directa)".to_string(),
                resolution: "Original".to_string(),
                fps: 60,
                bandwidth: 0,
                url: master_url.to_string(),
            });
        }

        Ok(qualities)
    }

    /// Splits `#EXT-X-*` comma-separated `KEY=VALUE` attributes while ignoring commas inside quotes.
    fn parse_m3u8_attributes(params: &str) -> Vec<(String, String)> {
        let mut attrs = Vec::new();
        let mut current = String::new();
        let mut in_quotes = false;
        let mut quote_char = '"';

        let push_attr = |raw: &str, out: &mut Vec<(String, String)>| {
            if let Some((k, v)) = raw.split_once('=') {
                let key = k.trim().to_string();
                let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
                if !key.is_empty() {
                    out.push((key, val));
                }
            }
        };

        for ch in params.chars() {
            if (ch == '"' || ch == '\'') && (!in_quotes || ch == quote_char) {
                in_quotes = !in_quotes;
                quote_char = ch;
                current.push(ch);
            } else if ch == ',' && !in_quotes {
                push_attr(&current, &mut attrs);
                current.clear();
            } else {
                current.push(ch);
            }
        }
        if !current.trim().is_empty() {
            push_attr(&current, &mut attrs);
        }
        attrs
    }

    /// Parses an HLS `<length>[@<offset>]` byte range spec per RFC 8216.
    fn parse_byte_range_spec(spec: &str, prev_end: Option<u64>) -> Option<(u64, u64)> {
        let cleaned = spec.trim().trim_matches('"').trim_matches('\'');
        if cleaned.is_empty() {
            return None;
        }
        if let Some((len_str, off_str)) = cleaned.split_once('@') {
            let len: u64 = len_str.trim().parse().ok()?;
            let off: u64 = off_str.trim().parse().ok()?;
            if len == 0 {
                return None;
            }
            Some((off, len))
        } else {
            let len: u64 = cleaned.parse().ok()?;
            let off = prev_end?;
            if len == 0 {
                return None;
            }
            Some((off, len))
        }
    }

    fn parse_ext_x_map(line: &str, base_url: &Url) -> Option<(String, Option<(u64, u64)>)> {
        let rest = line.strip_prefix("#EXT-X-MAP:")?;
        let mut uri: Option<String> = None;
        let mut byte_range: Option<(u64, u64)> = None;
        for (k, v) in Self::parse_m3u8_attributes(rest) {
            if k == "URI" && !v.is_empty() {
                if let Ok(resolved) = base_url.join(&v) {
                    uri = Some(resolved.to_string());
                }
            } else if k == "BYTERANGE" {
                byte_range = Self::parse_byte_range_spec(&v, Some(0));
            }
        }
        uri.map(|u| (u, byte_range))
    }

    fn parse_m3u8_segments(final_url: &str, text: &str) -> Result<(Vec<HlsSegment>, bool, String)> {
        let base_url = Url::parse(final_url)?;
        let mut segments = Vec::new();
        let mut is_end_list = false;

        let mut current_duration = 2.0;
        let mut sequence = 0;
        let mut in_ad_block = false;
        let mut current_init_url: Option<String> = None;
        let mut current_init_byte_range: Option<(u64, u64)> = None;
        let mut pending_discontinuity = false;
        let mut pending_byte_range_spec: Option<String> = None;
        let mut last_range_end_by_uri: HashMap<String, u64> = HashMap::new();

        for line in text.lines() {
            let line = line.trim();
            if line.starts_with("#EXT-X-MEDIA-SEQUENCE:") {
                if let Ok(num) = line.trim_start_matches("#EXT-X-MEDIA-SEQUENCE:").parse::<usize>() {
                    sequence = num;
                }
            } else if let Some(key_rest) = line.strip_prefix("#EXT-X-KEY:") {
                let attrs = Self::parse_m3u8_attributes(key_rest);
                if let Some((_, method)) = attrs.iter().find(|(k, _)| k == "METHOD") {
                    if !method.eq_ignore_ascii_case("NONE") {
                        return Err(anyhow!(
                            "Este stream está cifrado o protegido ({}), descarga directa HLS no soportada.",
                            method
                        ));
                    }
                }
            } else if line.starts_with("#EXT-X-MAP:") {
                if let Some((init_uri, init_range)) = Self::parse_ext_x_map(line, &base_url) {
                    current_init_url = Some(init_uri);
                    current_init_byte_range = init_range;
                }
            } else if let Some(spec) = line.strip_prefix("#EXT-X-BYTERANGE:") {
                pending_byte_range_spec = Some(spec.trim().to_string());
            } else if line == "#EXT-X-ENDLIST" {
                is_end_list = true;
            } else if line.starts_with("#EXT-X-DATERANGE:")
                && (line.contains("CLASS=\"twitch-ad\"") || line.contains("stitched-ad"))
            {
                in_ad_block = true;
            } else if line.starts_with("#EXT-X-DISCONTINUITY") {
                in_ad_block = false;
                pending_discontinuity = true;
            } else if line.starts_with("#EXT-X-CUE-IN") {
                in_ad_block = false;
            } else if line.starts_with("#EXTINF:") {
                let title_part = line.split(',').nth(1).unwrap_or("").trim();
                if title_part.starts_with("Amazon|") || title_part.contains("stitched-ad") {
                    in_ad_block = true;
                } else if title_part.eq_ignore_ascii_case("live") {
                    in_ad_block = false;
                }
                let dur_str = line.trim_start_matches("#EXTINF:").split(',').next().unwrap_or("2.0");
                current_duration = dur_str.parse().unwrap_or(2.0);
            } else if !line.starts_with('#') && !line.is_empty() {
                let seg_url = base_url.join(line)?.to_string();
                let byte_range = pending_byte_range_spec.take().and_then(|spec| {
                    let prev_end = last_range_end_by_uri.get(&seg_url).copied();
                    let parsed = Self::parse_byte_range_spec(&spec, prev_end);
                    if let Some((off, len)) = parsed {
                        last_range_end_by_uri.insert(seg_url.clone(), off.saturating_add(len));
                    }
                    parsed
                });
                segments.push(HlsSegment {
                    sequence,
                    url: seg_url,
                    duration: current_duration,
                    is_ad: in_ad_block,
                    init_url: current_init_url.clone(),
                    init_byte_range: current_init_byte_range,
                    byte_range,
                    discontinuity_before: pending_discontinuity,
                });
                pending_discontinuity = false;
                sequence += 1;
            }
        }

        Ok((segments, is_end_list, final_url.to_string()))
    }

    async fn fetch_playlist_or_direct(&self, playlist_url: &str) -> Result<PlaylistOrDirect> {
        let mut text_opt = None;
        let mut final_url = playlist_url.to_string();
        let mut last_error = String::new();

        // 1. Intentar descargar la playlist con hasta 3 reintentos rápidos (tolerancia a microcortes de red)
        for attempt in 1..=3 {
            match self.direct_client.get(&final_url).send().await {
                Ok(resp) => {
                    let status = resp.status();
                    if status.is_success() {
                        final_url = resp.url().to_string();
                        let content_type = resp
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();

                        if Self::is_direct_media_content_type(&content_type) {
                            return Ok(PlaylistOrDirect::Direct(resp, content_type));
                        }

                        if let Ok(content) = resp.text().await {
                            if content.contains("#EXTINF") {
                                text_opt = Some(content);
                                break;
                            } else if content.contains("#EXT-X-STREAM-INF") {
                                // Master Playlist multivariante detectada: auto-resolver a la mejor variante
                                if let Ok(quals) = self.fetch_qualities(&final_url).await {
                                    if let Some(best) = quals.first() {
                                        final_url = best.url.clone();
                                        continue;
                                    }
                                }
                                last_error = "Master playlist recibida pero no se pudieron resolver variantes".to_string();
                            } else {
                                last_error = "Playlist recibida sin fragmentos #EXTINF".to_string();
                            }
                        }
                    } else {
                        last_error = format!("HTTP error {}", status);
                    }
                }
                Err(e) => {
                    last_error = format!("Error de conexión: {}", e);
                }
            }
            if attempt < 3 {
                tokio::time::sleep(Duration::from_millis(350 * attempt as u64)).await;
            }
        }

        // 2. Si falló y la URL contiene index-dvr.m3u8 (habitual cuando un directo finaliza y pasa a VOD archivado),
        // intentar automáticamente con index.m3u8 o index-unmuted.m3u8
        if text_opt.is_none() && playlist_url.contains("index-dvr.m3u8") {
            let candidates = [
                playlist_url.replace("index-dvr.m3u8", "index.m3u8"),
                playlist_url.replace("index-dvr.m3u8", "index-unmuted.m3u8"),
            ];
            for cand in candidates {
                if let Ok(resp) = self.client.get(&cand).send().await {
                    if resp.status().is_success() {
                        if let Ok(content) = resp.text().await {
                            if content.contains("#EXTINF") {
                                final_url = cand;
                                text_opt = Some(content);
                                break;
                            }
                        }
                    }
                }
            }
        }

        let text = text_opt.ok_or_else(|| {
            anyhow!(
                "No se pudo cargar la lista de fragmentos M3U8 ({}): {}",
                playlist_url,
                last_error
            )
        })?;

        let (segments, is_end_list, resolved) = Self::parse_m3u8_segments(&final_url, &text)?;
        Ok(PlaylistOrDirect::Playlist(segments, is_end_list, resolved))
    }

    /// Parses a media playlist (VOD or Live Stream) and extracts segment items with Ad-Skip tagging
    pub async fn fetch_segments(&self, playlist_url: &str) -> Result<(Vec<HlsSegment>, bool, String)> {
        match self.fetch_playlist_or_direct(playlist_url).await? {
            PlaylistOrDirect::Playlist(segments, is_end_list, resolved) => Ok((segments, is_end_list, resolved)),
            PlaylistOrDirect::Direct(_, _) => Err(anyhow!(
                "La URL corresponde a un archivo multimedia directo y no a una playlist M3U8 ({})",
                playlist_url
            )),
        }
    }

    /// Downloads a direct media file (e.g., Twitch/Kick clip MP4) with dynamic rate limiting,
    /// cancellation, trimming, container remuxing, or audio extraction.
    #[allow(clippy::too_many_arguments)]
    async fn download_direct_media<F>(
        &self,
        id: &str,
        media_url: &str,
        output_path: &str,
        crop_start: Option<f64>,
        crop_end: Option<f64>,
        audio_only: bool,
        options: HlsDownloadOptions,
        limiter: Arc<DynamicRateLimiter>,
        cancel_token: Arc<AtomicBool>,
        progress_callback: F,
    ) -> Result<()>
    where
        F: Fn(DownloadProgress) + Send + Sync + 'static,
    {
        let mut resp_opt = None;
        let mut content_type = String::new();
        let mut last_error = String::new();

        for attempt in 1..=3 {
            if cancel_token.load(Ordering::Relaxed) {
                return Err(anyhow!("Descarga cancelada"));
            }
            match self.direct_client.get(media_url).send().await {
                Ok(resp) => {
                    if resp.status().is_success() {
                        content_type = resp
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        resp_opt = Some(resp);
                        break;
                    } else {
                        last_error = format!("HTTP error {}", resp.status());
                    }
                }
                Err(e) => {
                    last_error = format!("Error de conexión: {}", e);
                }
            }
            if attempt < 3 {
                tokio::time::sleep(Duration::from_millis(350 * attempt as u64)).await;
            }
        }

        let resp = resp_opt.ok_or_else(|| {
            anyhow!(
                "No se pudo descargar el archivo multimedia ({}): {}",
                media_url,
                last_error
            )
        })?;

        self.download_direct_response(
            id,
            media_url,
            resp,
            &content_type,
            output_path,
            crop_start,
            crop_end,
            audio_only,
            options,
            limiter,
            cancel_token,
            progress_callback,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn download_direct_response<F>(
        &self,
        id: &str,
        media_url: &str,
        mut resp: reqwest::Response,
        content_type: &str,
        output_path: &str,
        crop_start: Option<f64>,
        crop_end: Option<f64>,
        audio_only: bool,
        options: HlsDownloadOptions,
        limiter: Arc<DynamicRateLimiter>,
        cancel_token: Arc<AtomicBool>,
        progress_callback: F,
    ) -> Result<()>
    where
        F: Fn(DownloadProgress) + Send + Sync + 'static,
    {
        if cancel_token.load(Ordering::Relaxed) {
            return Err(anyhow!("Descarga cancelada"));
        }

        if let (Some(s), Some(e)) = (crop_start, crop_end) {
            if e <= s {
                return Err(anyhow!(
                    "El intervalo de recorte seleccionado no es válido ({:.1}s - {:.1}s)",
                    s,
                    e
                ));
            }
        }

        if let Some(parent) = std::path::Path::new(output_path).parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }

        let has_crop = crop_start.is_some() || crop_end.is_some();
        let lower_out = output_path.to_lowercase();
        let fmt = options.output_format.trim().to_lowercase();
        let url_path = Url::parse(media_url)
            .map(|u| u.path().to_lowercase())
            .unwrap_or_else(|_| media_url.split(['?', '#']).next().unwrap_or("").to_lowercase());
        let is_mp4_source = url_path.ends_with(".mp4")
            || url_path.ends_with(".m4v")
            || content_type.to_lowercase().contains("mp4");
        let same_mp4_container =
            is_mp4_source && lower_out.ends_with(".mp4") && fmt == "mp4" && !options.stable_sync;
        let needs_ffmpeg = has_crop || audio_only || !same_mp4_container;

        let temp_path = if needs_ffmpeg {
            format!("{}.tmp_src", output_path)
        } else {
            format!("{}.part", output_path)
        };

        let total_bytes = resp.content_length().unwrap_or(0);
        let mut downloaded_bytes: u64 = 0;
        let start_time = Instant::now();
        let mut last_progress_report = Instant::now();
        let mut speed_tracker = SpeedTracker::new();

        let mut file = tokio::fs::File::create(&temp_path).await?;
        let download_result: Result<()> = async {
            while let Some(chunk) = resp.chunk().await? {
                if cancel_token.load(Ordering::Relaxed) {
                    return Err(anyhow!("Descarga cancelada"));
                }
                limiter.acquire(chunk.len(), &cancel_token).await;
                if cancel_token.load(Ordering::Relaxed) {
                    return Err(anyhow!("Descarga cancelada"));
                }
                file.write_all(&chunk).await?;
                downloaded_bytes += chunk.len() as u64;

                if last_progress_report.elapsed() >= Duration::from_millis(250) {
                    let speed = speed_tracker.record_and_mbps(downloaded_bytes);
                    let max_pct = if needs_ffmpeg { 90.0 } else { 99.9 };
                    let pct = if total_bytes > 0 {
                        ((downloaded_bytes as f64 / total_bytes as f64) * max_pct).min(max_pct)
                    } else {
                        0.0
                    };
                    progress_callback(DownloadProgress {
                        id: id.to_string(),
                        downloaded_bytes,
                        total_bytes,
                        downloaded_segments: 0,
                        total_segments: 1,
                        speed_mbps: speed,
                        percentage: pct,
                        status: if audio_only {
                            "Descargando pista de audio...".to_string()
                        } else {
                            "Descargando archivo multimedia...".to_string()
                        },
                        is_finished: false,
                        downloaded_seconds: 0.0,
                        total_seconds: 0.0,
                        speed_limit_mbps: limiter.get_limit_mb_s(),
                    });
                    last_progress_report = Instant::now();
                }
            }
            file.flush().await?;
            Ok(())
        }
        .await;

        drop(file);

        if let Err(e) = download_result {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(e);
        }

        if downloaded_bytes == 0 {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(anyhow!("El archivo descargado está vacío"));
        }

        if total_bytes > 0 && downloaded_bytes < total_bytes {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(anyhow!(
                "Descarga directa incompleta ({} de {} bytes)",
                downloaded_bytes,
                total_bytes
            ));
        }

        if needs_ffmpeg {
            let elapsed_secs = start_time.elapsed().as_secs_f64().max(0.001);
            let speed = (downloaded_bytes as f64 * 8.0) / (elapsed_secs * 1_000_000.0);
            progress_callback(DownloadProgress {
                id: id.to_string(),
                downloaded_bytes,
                total_bytes: total_bytes.max(downloaded_bytes),
                downloaded_segments: 1,
                total_segments: 1,
                speed_mbps: speed,
                percentage: 92.0,
                status: "Procesando archivo con FFmpeg...".to_string(),
                is_finished: false,
                downloaded_seconds: 0.0,
                total_seconds: 0.0,
                speed_limit_mbps: limiter.get_limit_mb_s(),
            });

            let (video_start_opt, audio_start_opt, _) =
                self.ffmpeg.probe_stream_start_times(&temp_path).await;
            let has_audio = audio_start_opt.is_some();
            let audio_filter =
                FfmpegEngine::build_audio_sync_filter(video_start_opt, audio_start_opt);
            let start_sec = crop_start.filter(|&s| s > 0.0);
            let end_sec = crop_end.filter(|&e| e > 0.0);
            let trim_duration = match (start_sec, end_sec) {
                (Some(s), Some(e)) => Some((e - s).max(0.1)),
                (None, Some(e)) => Some(e),
                _ => None,
            };
            let is_mp4_or_mov_out = matches!(fmt.as_str(), "mp4" | "mov" | "mov_pcm" | "mov_pcm24")
                || lower_out.ends_with(".mov")
                || lower_out.ends_with(".mp4")
                || lower_out.ends_with(".m4v");

            let mut cmd = self.ffmpeg.create_command();
            cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");
            if let Some(start) = start_sec {
                cmd.arg("-ss").arg(format!("{:.3}", start));
            }
            cmd.arg("-i").arg(&temp_path);
            if let Some(dur) = trim_duration {
                cmd.arg("-t").arg(format!("{:.3}", dur));
            }

            if audio_only {
                if !has_audio {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    return Err(anyhow!("El archivo origen no contiene pista de audio"));
                }
                if lower_out.ends_with(".mp3") {
                    cmd.arg("-vn").arg("-c:a").arg("libmp3lame").arg("-b:a").arg("320k");
                } else if lower_out.ends_with(".aac") || lower_out.ends_with(".m4a") {
                    cmd.arg("-vn").arg("-c:a").arg("aac").arg("-b:a").arg("256k");
                } else if lower_out.ends_with(".wav") {
                    cmd.arg("-vn").arg("-c:a").arg("pcm_s16le");
                } else if lower_out.ends_with(".opus") {
                    cmd.arg("-vn").arg("-c:a").arg("libopus").arg("-b:a").arg("192k");
                } else if lower_out.ends_with(".ogg") {
                    cmd.arg("-vn").arg("-c:a").arg("libvorbis").arg("-q:a").arg("6");
                } else if lower_out.ends_with(".flac") {
                    cmd.arg("-vn").arg("-c:a").arg("flac");
                } else {
                    cmd.arg("-vn").arg("-c:a").arg("aac").arg("-b:a").arg("256k");
                }
            } else {
                if has_audio {
                    cmd.arg("-map").arg("0:v:0").arg("-map").arg("0:a:0");
                } else {
                    cmd.arg("-map").arg("0:v:0");
                }
                // Re-encode when trimming from a mid-clip offset (start_sec > 0) or when stable_sync is enabled,
                // so frame 0 starts cleanly without keyframe preroll or multi-second edit-list gaps.
                let needs_reencode = options.stable_sync || start_sec.is_some();
                if needs_reencode {
                    let (_, enc_args) = self.ffmpeg.detect_best_video_encoder().await;
                    for arg in enc_args {
                        cmd.arg(arg);
                    }
                    cmd.arg("-fps_mode").arg("cfr");
                    if has_audio {
                        cmd.arg("-af").arg("aresample=async=1:first_pts=0");
                        if fmt == "mov_pcm24" {
                            cmd.arg("-c:a").arg("pcm_s24le").arg("-ar").arg("48000").arg("-ac").arg("2");
                        } else if fmt == "mov_pcm" {
                            cmd.arg("-c:a").arg("pcm_s16le").arg("-ar").arg("48000").arg("-ac").arg("2");
                        } else {
                            cmd.arg("-c:a").arg("aac").arg("-b:a").arg("256k").arg("-ar").arg("48000");
                        }
                    }
                } else {
                    cmd.arg("-c:v").arg("copy");
                    if video_start_opt.unwrap_or(0.0) > 0.005 {
                        cmd.arg("-bsf:v").arg("setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS");
                    }
                    if has_audio {
                        if fmt == "mov_pcm24" {
                            cmd.arg("-af")
                                .arg(&audio_filter)
                                .arg("-c:a")
                                .arg("pcm_s24le")
                                .arg("-ar")
                                .arg("48000")
                                .arg("-ac")
                                .arg("2");
                        } else if fmt == "mov_pcm" {
                            cmd.arg("-af")
                                .arg(&audio_filter)
                                .arg("-c:a")
                                .arg("pcm_s16le")
                                .arg("-ar")
                                .arg("48000")
                                .arg("-ac")
                                .arg("2");
                        } else {
                            cmd.arg("-c:a").arg("copy");
                            if audio_start_opt.unwrap_or(0.0) > 0.005 && is_mp4_or_mov_out {
                                cmd.arg("-bsf:a").arg("setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS");
                            }
                        }
                    }
                }
                // Omitimos -avoid_negative_ts make_zero en MP4/MOV para evitar desplazar los B-frames a PTS > 0
                // y generar un edit-list vacío (media_time = -1) de frames negros al inicio.
                if !is_mp4_or_mov_out {
                    cmd.arg("-avoid_negative_ts").arg("make_zero");
                }
                let direct_bytes = tokio::fs::metadata(&temp_path).await.map(|m| m.len()).unwrap_or(0);
                let direct_faststart = direct_bytes <= 4 * 1024 * 1024 * 1024;
                if fmt == "mov" || fmt == "mov_pcm" || fmt == "mov_pcm24" || lower_out.ends_with(".mov") {
                    if direct_faststart {
                        cmd.arg("-movflags").arg("+faststart");
                    }
                    cmd.arg("-f").arg("mov");
                } else if fmt == "mp4" || lower_out.ends_with(".mp4") || lower_out.ends_with(".m4v") {
                    if direct_faststart {
                        cmd.arg("-movflags").arg("+faststart");
                    }
                    cmd.arg("-f").arg("mp4");
                } else if fmt == "mkv" || lower_out.ends_with(".mkv") {
                    cmd.arg("-f").arg("matroska");
                } else if fmt == "ts" || lower_out.ends_with(".ts") {
                    cmd.arg("-f").arg("mpegts");
                }
            }
            cmd.arg(output_path);
            cmd.stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::piped());

            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    return Err(anyhow!("No se pudo iniciar FFmpeg: {}", e));
                }
            };

            let mut stderr_pipe = child.stderr.take();
            let stderr_task = tokio::spawn(async move {
                use tokio::io::AsyncReadExt;
                let mut buf = Vec::new();
                if let Some(ref mut reader) = stderr_pipe {
                    let _ = reader.read_to_end(&mut buf).await;
                }
                String::from_utf8_lossy(&buf).trim().to_string()
            });

            let wait_res = loop {
                if cancel_token.load(Ordering::Relaxed) {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    break Err(anyhow!("Descarga cancelada"));
                }
                match tokio::time::timeout(Duration::from_millis(200), child.wait()).await {
                    Ok(Ok(status)) => break Ok(status),
                    Ok(Err(e)) => break Err(anyhow!("Error al esperar a FFmpeg: {}", e)),
                    Err(_) => continue,
                }
            };

            let _ = tokio::fs::remove_file(&temp_path).await;

            match wait_res {
                Ok(status) if status.success() => {}
                Ok(_) => {
                    let _ = tokio::fs::remove_file(output_path).await;
                    let err_detail = stderr_task.await.unwrap_or_default();
                    let detail_str = if !err_detail.is_empty() {
                        format!(": {}", err_detail)
                    } else {
                        String::new()
                    };
                    return Err(anyhow!("FFmpeg finalizó con error{}", detail_str));
                }
                Err(e) => {
                    let _ = tokio::fs::remove_file(output_path).await;
                    return Err(e);
                }
            }
        } else if let Err(e) = tokio::fs::rename(&temp_path, output_path).await {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(anyhow!("No se pudo guardar el archivo final: {}", e));
        }

        let final_bytes = tokio::fs::metadata(output_path)
            .await
            .map(|m| m.len())
            .unwrap_or(downloaded_bytes);
        let elapsed_secs = start_time.elapsed().as_secs_f64().max(0.001);
        let speed = (downloaded_bytes as f64 * 8.0) / (elapsed_secs * 1_000_000.0);

        progress_callback(DownloadProgress {
            id: id.to_string(),
            downloaded_bytes: final_bytes,
            total_bytes: final_bytes,
            downloaded_segments: 1,
            total_segments: 1,
            speed_mbps: speed,
            percentage: 100.0,
            status: "Descarga completada".to_string(),
            is_finished: true,
            downloaded_seconds: 0.0,
            total_seconds: 0.0,
            speed_limit_mbps: limiter.get_limit_mb_s(),
        });

        Ok(())
    }

    /// High-performance concurrent in-memory download with Ad-Skip, Audio-Only, DMCA Unmute,
    /// dynamic Speed Limiter (Token-Bucket), and continuous Live Stream tracking (Update Track).
    #[allow(clippy::too_many_arguments)]
    pub async fn download_stream<F>(
        &self,
        id: &str,
        playlist_url: &str,
        output_path: &str,
        crop_start: Option<f64>,
        crop_end: Option<f64>,
        ad_skip: bool,
        audio_only: bool,
        unmute_vods: bool,
        update_track: bool,
        speed_limit_mb_s: Option<f64>,
        cancel_token: Arc<AtomicBool>,
        progress_callback: F,
    ) -> Result<()>
    where
        F: Fn(DownloadProgress) + Send + Sync + 'static,
    {
        let limiter = Arc::new(DynamicRateLimiter::new(speed_limit_mb_s));
        self.download_stream_with_limiter(
            id,
            playlist_url,
            output_path,
            crop_start,
            crop_end,
            ad_skip,
            audio_only,
            unmute_vods,
            update_track,
            limiter,
            cancel_token,
            progress_callback,
        )
        .await
    }

    /// Same as `download_stream`, using an externally controllable `DynamicRateLimiter`.
    #[allow(clippy::too_many_arguments)]
    pub async fn download_stream_with_limiter<F>(
        &self,
        id: &str,
        playlist_url: &str,
        output_path: &str,
        crop_start: Option<f64>,
        crop_end: Option<f64>,
        ad_skip: bool,
        audio_only: bool,
        unmute_vods: bool,
        update_track: bool,
        limiter: Arc<DynamicRateLimiter>,
        cancel_token: Arc<AtomicBool>,
        progress_callback: F,
    ) -> Result<()>
    where
        F: Fn(DownloadProgress) + Send + Sync + 'static,
    {
        self.download_stream_with_controls(
            id,
            playlist_url,
            output_path,
            crop_start,
            crop_end,
            ad_skip,
            audio_only,
            unmute_vods,
            update_track,
            HlsDownloadOptions::default(),
            limiter,
            cancel_token,
            Arc::new(AtomicBool::new(false)),
            progress_callback,
        )
        .await
    }

    /// Full download controller supporting live rate limiting, graceful stop-and-save,
    /// faststart container finalization, MOV PCM conversion, and stable CFR sync.
    #[allow(clippy::too_many_arguments)]
    pub async fn download_stream_with_controls<F>(
        &self,
        id: &str,
        playlist_url: &str,
        output_path: &str,
        crop_start: Option<f64>,
        crop_end: Option<f64>,
        ad_skip: bool,
        audio_only: bool,
        unmute_vods: bool,
        update_track: bool,
        options: HlsDownloadOptions,
        limiter: Arc<DynamicRateLimiter>,
        cancel_token: Arc<AtomicBool>,
        stop_and_save_token: Arc<AtomicBool>,
        progress_callback: F,
    ) -> Result<()>
    where
        F: Fn(DownloadProgress) + Send + Sync + 'static,
    {
        if let (Some(s), Some(e)) = (crop_start, crop_end) {
            if e <= s {
                return Err(anyhow!(
                    "El intervalo de recorte seleccionado no es válido ({:.1}s - {:.1}s)",
                    s,
                    e
                ));
            }
        }
        // When a fixed end-time crop is specified on a live stream, stop after the cropped range
        let update_track = update_track && crop_end.is_none();

        if Self::is_direct_media_url(playlist_url) {
            return self
                .download_direct_media(
                    id,
                    playlist_url,
                    output_path,
                    crop_start,
                    crop_end,
                    audio_only,
                    options,
                    limiter,
                    cancel_token,
                    progress_callback,
                )
                .await;
        }

        let (raw_segments, mut is_end_list, resolved_playlist_url) =
            match self.fetch_playlist_or_direct(playlist_url).await? {
                PlaylistOrDirect::Playlist(segs, end_list, resolved) => (segs, end_list, resolved),
                PlaylistOrDirect::Direct(resp, content_type) => {
                    return self
                        .download_direct_response(
                            id,
                            playlist_url,
                            resp,
                            &content_type,
                            output_path,
                            crop_start,
                            crop_end,
                            audio_only,
                            options,
                            limiter,
                            cancel_token,
                            progress_callback,
                        )
                        .await;
                }
            };
        if raw_segments.is_empty() {
            return Err(anyhow!("No se encontraron fragmentos de vídeo"));
        }

        // Preserve max raw sequence even if ad_skip filters all initial live pre-roll segments
        let initial_raw_max_seq = raw_segments.iter().map(|s| s.sequence).max();

        // Apply ad-skip filter and mark discontinuity boundaries across skipped ad blocks
        let mut filtered_ad_segments: Vec<HlsSegment> = Vec::with_capacity(raw_segments.len());
        let mut skipped_ad_gap = false;
        for mut s in raw_segments.iter().cloned() {
            if ad_skip && s.is_ad {
                skipped_ad_gap = true;
                continue;
            }
            if skipped_ad_gap {
                if !filtered_ad_segments.is_empty() {
                    s.discontinuity_before = true;
                }
                skipped_ad_gap = false;
            }
            filtered_ad_segments.push(s);
        }

        // Time-Range Selective Download (Zero-Waste Trimmer):
        let initial_segments = if crop_start.is_some() || crop_end.is_some() {
            let start_sec = crop_start.unwrap_or(0.0);
            let end_sec = crop_end.unwrap_or(f64::MAX);

            let mut current_timeline = 0.0;
            let mut selected = Vec::new();

            for s in filtered_ad_segments {
                let seg_start = current_timeline;
                let seg_end = current_timeline + s.duration;
                current_timeline = seg_end;

                if seg_end > start_sec && seg_start < end_sec {
                    selected.push(s);
                }
            }
            selected
        } else {
            filtered_ad_segments
        };

        if initial_segments.is_empty() && (!update_track || is_end_list) {
            return Err(anyhow!(
                "No se encontraron fragmentos en el intervalo de tiempo seleccionado ({:.1}s - {:.1}s)",
                crop_start.unwrap_or(0.0),
                crop_end.unwrap_or(0.0)
            ));
        }

        let has_fmp4_segments = raw_segments.iter().chain(initial_segments.iter()).any(|s| {
            let p = s.url.split('?').next().unwrap_or("").to_lowercase();
            s.init_url.is_some() || p.ends_with(".mp4") || p.ends_with(".m4s")
        });
        let norm_fmt = options.output_format.trim().to_lowercase();
        let needs_finalize = !audio_only
            && (options.stable_sync
                || matches!(norm_fmt.as_str(), "mp4" | "mov" | "mov_pcm" | "mov_pcm24"));
        let capture_path = if needs_finalize {
            if has_fmp4_segments {
                format!("{}.capture.mp4", output_path)
            } else {
                format!("{}.capture.ts", output_path)
            }
        } else {
            output_path.to_string()
        };

        let direct_ts_capture = !has_fmp4_segments && !audio_only && (needs_finalize || norm_fmt == "ts");

        enum CaptureSink {
            DirectFile {
                writer: tokio::io::BufWriter<tokio::fs::File>,
                part_paths: Vec<String>,
                current_part_bytes: u64,
                base_capture_path: String,
                allow_split: bool,
            },
            FfmpegPipe {
                child: tokio::process::Child,
                stdin: tokio::process::ChildStdin,
                stderr_log: Arc<tokio::sync::Mutex<String>>,
            },
        }

        let mut sink = if direct_ts_capture {
            if let Some(parent) = std::path::Path::new(&capture_path).parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }
            let f = tokio::fs::File::create(&capture_path).await?;
            CaptureSink::DirectFile {
                writer: tokio::io::BufWriter::with_capacity(512 * 1024, f),
                part_paths: vec![capture_path.clone()],
                current_part_bytes: 0,
                base_capture_path: capture_path.clone(),
                allow_split: needs_finalize,
            }
        } else {
            let (mut child, stdin) = self
                .ffmpeg
                .spawn_hls_muxer(&capture_path, None, None, audio_only, has_fmp4_segments)?;
            let stderr_pipe = child.stderr.take();
            let stderr_log = Arc::new(tokio::sync::Mutex::new(String::new()));
            let stderr_log_c = stderr_log.clone();
            if let Some(mut err_reader) = stderr_pipe {
                tokio::spawn(async move {
                    use tokio::io::AsyncReadExt;
                    let mut buf = vec![0u8; 2048];
                    while let Ok(n) = err_reader.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        let s = String::from_utf8_lossy(&buf[..n]);
                        let mut lock = stderr_log_c.lock().await;
                        if lock.len() < 4096 {
                            lock.push_str(&s);
                        }
                    }
                });
            }
            CaptureSink::FfmpegPipe {
                child,
                stdin,
                stderr_log,
            }
        };

        // Catch-up / VOD & DVR from minute 0 have hundreds/thousands of backlog segments:
        // scale up concurrency and reorder buffers so a single slow CDN edge never stalls the pipeline.
        let is_backlog_burst = initial_segments.len() > 24;
        let worker_concurrency = if is_backlog_burst { 28 } else { 10 };
        let semaphore = Arc::new(Semaphore::new(worker_concurrency));

        let total_bytes_downloaded = Arc::new(AtomicU64::new(0));
        let throughput_bytes = Arc::new(AtomicU64::new(0));
        let completed_segments = Arc::new(AtomicU64::new(0));
        let failed_segments = Arc::new(AtomicU64::new(0));
        let total_segments_count = Arc::new(AtomicU64::new(initial_segments.len() as u64));

        let total_initial_duration_sec: f64 = initial_segments.iter().map(|s| s.duration).sum();
        let total_duration_ms = Arc::new(AtomicU64::new((total_initial_duration_sec * 1000.0) as u64));
        let completed_duration_ms = Arc::new(AtomicU64::new(0));
        let failed_duration_ms = Arc::new(AtomicU64::new(0));

        type InitKey = (String, Option<(u64, u64)>);
        let init_cache: Arc<tokio::sync::Mutex<HashMap<InitKey, Vec<u8>>>> =
            Arc::new(tokio::sync::Mutex::new(HashMap::new()));
        let (tx, mut rx) = mpsc::channel::<(usize, bool, Option<InitKey>, Vec<u8>)>(if is_backlog_burst { 256 } else { 64 });
        let client = self.client.clone();
        let cancel_clone = cancel_token.clone();
        let cancel_writer = cancel_token.clone();
        let stop_save_dl = stop_and_save_token.clone();
        let stop_save_p = stop_and_save_token.clone();
        let stop_save_writer = stop_and_save_token.clone();

        // Queue channel for segments to download: (contiguous write_seq, segment)
        // Separating write_seq from playlist MEDIA-SEQUENCE guarantees gapless ordered writes
        // even when Ad-Skip, time-range cropping, or live MEDIA-SEQUENCE resets drop/skip segments.
        let (seg_tx, mut seg_rx) = mpsc::channel::<(usize, HlsSegment)>(if is_backlog_burst { 512 } else { 100 });

        // Worker dispatcher: reads segments from seg_rx and downloads them concurrently
        let client_c = client.clone();
        let sem_c = semaphore.clone();
        let tx_c = tx.clone();
        let init_cache_c = init_cache.clone();
        let throughput_b = throughput_bytes.clone();
        let comp_seg = completed_segments.clone();
        let comp_dur = completed_duration_ms.clone();
        let fail_seg = failed_segments.clone();
        let fail_dur = failed_duration_ms.clone();
        let cancel_dl = cancel_clone.clone();
        let limiter_c = limiter.clone();

        tokio::spawn(async move {
            while let Some((write_seq, segment)) = seg_rx.recv().await {
                if cancel_dl.load(Ordering::Relaxed) {
                    break;
                }

                let sem_permit = match sem_c.clone().acquire_owned().await {
                    Ok(p) => p,
                    Err(_) => break,
                };
                if cancel_dl.load(Ordering::Relaxed) {
                    break;
                }
                let client_w = client_c.clone();
                let tx_w = tx_c.clone();
                let init_cache_w = init_cache_c.clone();
                let throughput_b_w = throughput_b.clone();
                let comp_seg_w = comp_seg.clone();
                let comp_dur_w = comp_dur.clone();
                let fail_seg_w = fail_seg.clone();
                let fail_dur_w = fail_dur.clone();
                let limiter_w = limiter_c.clone();
                let cancel_worker = cancel_dl.clone();
                let stop_save_worker = stop_save_dl.clone();

                tokio::spawn(async move {
                    let _permit = sem_permit;
                    let mut retries = 0;

                    // Fetch & cache fMP4 initialization segment (#EXT-X-MAP) once per unique URI+range
                    let seg_init_key: Option<InitKey> = segment
                        .init_url
                        .clone()
                        .map(|u| (u, segment.init_byte_range));
                    if let Some(ref key) = seg_init_key {
                        let already_cached = {
                            let guard = init_cache_w.lock().await;
                            guard.contains_key(key)
                        };
                        if !already_cached {
                            for _ in 0..3 {
                                if cancel_worker.load(Ordering::Relaxed) {
                                    break;
                                }
                                let mut init_req = client_w.get(&key.0);
                                if let Some((off, len)) = key.1 {
                                    init_req = init_req.header(
                                        reqwest::header::RANGE,
                                        format!("bytes={}-{}", off, off.saturating_add(len).saturating_sub(1)),
                                    );
                                }
                                if let Ok(resp) = init_req.send().await {
                                    let status = resp.status();
                                    if status.is_success() {
                                        if let Ok(init_bytes) = resp.bytes().await {
                                            let sliced = match key.1 {
                                                Some((off, len)) if status != reqwest::StatusCode::PARTIAL_CONTENT => {
                                                    let s = off as usize;
                                                    let e = s.saturating_add(len as usize);
                                                    if init_bytes.len() >= e {
                                                        Some(init_bytes[s..e].to_vec())
                                                    } else {
                                                        None
                                                    }
                                                }
                                                Some((_, len)) => {
                                                    if init_bytes.len() as u64 == len {
                                                        Some(init_bytes.to_vec())
                                                    } else {
                                                        None
                                                    }
                                                }
                                                None => {
                                                    if !init_bytes.is_empty() {
                                                        Some(init_bytes.to_vec())
                                                    } else {
                                                        None
                                                    }
                                                }
                                            };
                                            if let Some(prefix) = sliced {
                                                let mut guard = init_cache_w.lock().await;
                                                guard.entry(key.clone()).or_insert(prefix);
                                                break;
                                            }
                                        }
                                    }
                                }
                                tokio::time::sleep(Duration::from_millis(250)).await;
                            }
                        }
                    }

                    let target_urls = if unmute_vods && segment.url.contains("-muted") {
                        let unmuted_1 = segment
                            .url
                            .replace("-muted.ts", ".ts")
                            .replace("-muted.mp4", ".mp4")
                            .replace("-muted.m4s", ".m4s");
                        let unmuted_2 = segment
                            .url
                            .replace("-muted.ts", "-unmuted.ts")
                            .replace("-muted.m4s", "-unmuted.m4s");
                        vec![unmuted_1, unmuted_2, segment.url.clone()]
                    } else {
                        vec![segment.url.clone()]
                    };

                    loop {
                        if cancel_worker.load(Ordering::Relaxed) {
                            break;
                        }
                        let mut downloaded = false;
                        for url in &target_urls {
                            let mut req = client_w.get(url);
                            if let Some((off, len)) = segment.byte_range {
                                req = req.header(
                                    reqwest::header::RANGE,
                                    format!("bytes={}-{}", off, off.saturating_add(len).saturating_sub(1)),
                                );
                            }
                            if let Ok(mut resp) = req.send().await {
                                let status = resp.status();
                                if status.is_success() {
                                    let expected_len = resp.content_length();
                                    let mut raw_body = Vec::new();
                                    let mut stream_err = false;
                                    loop {
                                        match resp.chunk().await {
                                            Ok(Some(chunk)) => {
                                                if cancel_worker.load(Ordering::Relaxed) {
                                                    stream_err = true;
                                                    break;
                                                }
                                                if !stop_save_worker.load(Ordering::Relaxed) {
                                                    limiter_w.acquire(chunk.len(), &cancel_worker).await;
                                                }
                                                if cancel_worker.load(Ordering::Relaxed) {
                                                    stream_err = true;
                                                    break;
                                                }
                                                throughput_b_w.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                                                raw_body.extend_from_slice(&chunk);
                                            }
                                            Ok(None) => break,
                                            Err(_) => {
                                                stream_err = true;
                                                break;
                                            }
                                        }
                                    }
                                    let body_len = raw_body.len() as u64;
                                    let size_ok = expected_len.map_or(true, |exp| exp == 0 || body_len >= exp);
                                    let media_slice: Option<&[u8]> = if !stream_err && body_len > 0 && size_ok {
                                        match segment.byte_range {
                                            Some((_, len)) if status == reqwest::StatusCode::PARTIAL_CONTENT => {
                                                if body_len == len {
                                                    Some(&raw_body)
                                                } else {
                                                    None
                                                }
                                            }
                                            Some((off, len)) => {
                                                let s = off as usize;
                                                let e = s.saturating_add(len as usize);
                                                if raw_body.len() >= e {
                                                    Some(&raw_body[s..e])
                                                } else {
                                                    None
                                                }
                                            }
                                            None => Some(&raw_body),
                                        }
                                    } else {
                                        None
                                    };
                                    if let Some(slice) = media_slice {
                                        let bytes = slice.to_vec();
                                        let _ = tx_w
                                            .send((write_seq, segment.discontinuity_before, seg_init_key.clone(), bytes))
                                            .await;
                                        comp_seg_w.fetch_add(1, Ordering::Relaxed);
                                        comp_dur_w.fetch_add((segment.duration * 1000.0) as u64, Ordering::Relaxed);
                                        downloaded = true;
                                        break;
                                    }
                                }
                            }
                        }

                        if downloaded {
                            break;
                        }

                        retries += 1;
                        let max_retries = if stop_save_worker.load(Ordering::Relaxed) { 2 } else { 5 };
                        if retries >= max_retries {
                            // Send empty marker so writer advances past failed segment without stalling,
                            // but record the missed segment so completion status warns about gaps.
                            fail_seg_w.fetch_add(1, Ordering::Relaxed);
                            fail_dur_w.fetch_add((segment.duration * 1000.0) as u64, Ordering::Relaxed);
                            let _ = tx_w
                                .send((write_seq, segment.discontinuity_before, None, Vec::new()))
                                .await;
                            comp_seg_w.fetch_add(1, Ordering::Relaxed);
                            comp_dur_w.fetch_add((segment.duration * 1000.0) as u64, Ordering::Relaxed);
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(400 * retries)).await;
                    }
                });
            }
        });

        // Producer task: feeds initial segments and handles live updates if update_track is true
        let playlist_url_str = resolved_playlist_url;
        let client_p = self.client.clone();
        let seg_tx_clone = seg_tx.clone();
        let total_segs_p = total_segments_count.clone();
        let total_dur_p = total_duration_ms.clone();
        let cancel_p = cancel_token.clone();

        let live_status_msg = Arc::new(std::sync::Mutex::new(String::new()));
        let live_status_msg_p = live_status_msg.clone();

        tokio::spawn(async move {
            let mut last_seq: Option<usize> = initial_raw_max_seq;
            let mut next_write_seq: usize = 0;
            let mut seen_segments: HashSet<(String, Option<(u64, u64)>)> =
                HashSet::with_capacity(initial_segments.len() + 64);

            for s in initial_segments {
                if cancel_p.load(Ordering::Relaxed) || stop_save_p.load(Ordering::Relaxed) {
                    break;
                }
                last_seq = Some(last_seq.map_or(s.sequence, |prev| prev.max(s.sequence)));
                if !s.is_ad {
                    seen_segments.insert((s.url.clone(), s.byte_range));
                }
                let write_seq = next_write_seq;
                next_write_seq += 1;
                if seg_tx_clone.send((write_seq, s)).await.is_err() {
                    return;
                }
            }

            // If update_track is enabled and the stream has not signaled end-of-list,
            // poll the live playlist for newly generated segments with Fail-Safe DVR anti-microcuts!
            if update_track && !is_end_list && !stop_save_p.load(Ordering::Relaxed) {
                let mut reconnect_attempts = 0;
                let max_reconnects = 30; // 30 intentos x 5s = 150s (2.5 minutos de tolerancia Fail-Safe DVR)

                while !cancel_p.load(Ordering::Relaxed)
                    && !stop_save_p.load(Ordering::Relaxed)
                    && !is_end_list
                {
                    // Si no estamos en microcorte, cuenta regresiva visible de 4 segundos
                    if reconnect_attempts == 0 {
                        for rem_sec in (1..=4).rev() {
                            if cancel_p.load(Ordering::Relaxed)
                                || stop_save_p.load(Ordering::Relaxed)
                                || is_end_list
                            {
                                break;
                            }
                            if let Ok(mut lock) = live_status_msg_p.lock() {
                                *lock = format!("Descargando... (Próxima actualización: {}s)", rem_sec);
                            }
                            tokio::time::sleep(Duration::from_secs(1)).await;
                        }
                    }

                    if cancel_p.load(Ordering::Relaxed)
                        || stop_save_p.load(Ordering::Relaxed)
                        || is_end_list
                    {
                        break;
                    }

                    let fetch_res = client_p.get(&playlist_url_str).send().await;
                    let mut segments_added = 0;

                    if let Ok(resp) = fetch_res {
                        if resp.status().is_success() {
                            let effective_poll_url = resp.url().to_string();
                            if let Ok(text) = resp.text().await {
                                if let Ok((parsed_segs, parsed_end, _)) =
                                    Self::parse_m3u8_segments(&effective_poll_url, &text)
                                {
                                    if parsed_end {
                                        is_end_list = true;
                                    }

                                    // Detect significant MEDIA-SEQUENCE reset (e.g., stream encoder restart)
                                    let mut seq_reset = false;
                                    if let (Some(max_playlist_seq), Some(prev_last)) =
                                        (parsed_segs.iter().map(|s| s.sequence).max(), last_seq)
                                    {
                                        if max_playlist_seq.saturating_add(30) < prev_last {
                                            last_seq = None;
                                            seen_segments.clear();
                                            seq_reset = true;
                                        }
                                    }

                                    let mut poll_ad_gap = false;
                                    for mut seg in parsed_segs {
                                        let is_new = match last_seq {
                                            Some(prev) => seg.sequence > prev,
                                            None => true,
                                        };
                                        if !is_new {
                                            continue;
                                        }
                                        last_seq = Some(seg.sequence);

                                        if ad_skip && seg.is_ad {
                                            poll_ad_gap = true;
                                            continue;
                                        }

                                        if !seg.is_ad && !seen_segments.insert((seg.url.clone(), seg.byte_range)) {
                                            continue;
                                        }

                                        if seq_reset || poll_ad_gap {
                                            seg.discontinuity_before = true;
                                            seq_reset = false;
                                            poll_ad_gap = false;
                                        }

                                        let write_seq = next_write_seq;
                                        next_write_seq += 1;
                                        total_segs_p.fetch_add(1, Ordering::Relaxed);
                                        total_dur_p.fetch_add((seg.duration * 1000.0) as u64, Ordering::Relaxed);
                                        if seg_tx_clone.send((write_seq, seg)).await.is_err() {
                                            return;
                                        }
                                        segments_added += 1;
                                    }
                                }
                            }
                        }
                    }

                    if is_end_list {
                        if let Ok(mut lock) = live_status_msg_p.lock() {
                            *lock = "Transmisión finalizada por el creador. Finalizando...".to_string();
                        }
                        break;
                    }

                    if segments_added > 0 {
                        // Flujo normal: se recibieron nuevos fragmentos del directo
                        reconnect_attempts = 0;
                    } else {
                        reconnect_attempts += 1;
                        if reconnect_attempts <= 3 {
                            // Primeros 3 sondeos sin nuevos fragmentos (12-15 seg):
                            // Simplemente estamos al día con la cámara del streamer esperando el siguiente fragmento
                            for rem_sec in (1..=4).rev() {
                                if cancel_p.load(Ordering::Relaxed)
                                    || stop_save_p.load(Ordering::Relaxed)
                                    || is_end_list
                                {
                                    break;
                                }
                                if let Ok(mut lock) = live_status_msg_p.lock() {
                                    *lock = format!(
                                        "🔴 Grabando en directo (al día con la emisión, próximo fragmento en {}s)...",
                                        rem_sec
                                    );
                                }
                                tokio::time::sleep(Duration::from_secs(1)).await;
                            }
                        } else if reconnect_attempts <= max_reconnects {
                            // Más de 15 segundos reales sin recibir ningún fragmento nuevo: posible microcorte de OBS o caída de red
                            let warn_attempt = reconnect_attempts - 3;
                            let max_warn = max_reconnects - 3;
                            for rem_sec in (1..=5).rev() {
                                if cancel_p.load(Ordering::Relaxed)
                                    || stop_save_p.load(Ordering::Relaxed)
                                    || is_end_list
                                {
                                    break;
                                }
                                if let Ok(mut lock) = live_status_msg_p.lock() {
                                    *lock = format!(
                                        "⚠️ Posible microcorte detectado. Reconectando stream (Intento {}/{}) en {}s...",
                                        warn_attempt, max_warn, rem_sec
                                    );
                                }
                                tokio::time::sleep(Duration::from_secs(1)).await;
                            }
                        } else {
                            if let Ok(mut lock) = live_status_msg_p.lock() {
                                *lock = "Stream desconectado tras 2.5 minutos de intentos.".to_string();
                            }
                            break;
                        }
                    }
                }
            }
            drop(seg_tx_clone);
        });
        drop(seg_tx);
        drop(tx);

        let mut buffer: HashMap<usize, (bool, Option<InitKey>, Vec<u8>)> = HashMap::new();
        let mut expected_sequence: usize = 0;
        let mut pending_split = false;
        let mut active_written_init: Option<InitKey> = None;
        let start_time = Instant::now();
        let mut last_progress_report = Instant::now();
        let mut speed_tracker = SpeedTracker::new();

        async fn cleanup_sink_files(sink: CaptureSink, remove_files: bool) {
            let parts = match sink {
                CaptureSink::DirectFile { writer, part_paths, .. } => {
                    drop(writer);
                    part_paths
                }
                CaptureSink::FfmpegPipe { mut child, stdin, .. } => {
                    drop(stdin);
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    Vec::new()
                }
            };
            if remove_files {
                for p in parts {
                    let _ = tokio::fs::remove_file(&p).await;
                }
            }
        }

        async fn write_to_sink(sink: &mut CaptureSink, split_before: bool, data: &[u8]) -> Result<()> {
            match sink {
                CaptureSink::DirectFile {
                    writer,
                    part_paths,
                    current_part_bytes,
                    base_capture_path,
                    allow_split,
                } => {
                    if *allow_split && split_before && *current_part_bytes > 0 {
                        writer.flush().await?;
                        writer.shutdown().await?;
                        let next_path = format!("{}.part{}.ts", base_capture_path, part_paths.len());
                        let f = tokio::fs::File::create(&next_path).await?;
                        *writer = tokio::io::BufWriter::with_capacity(512 * 1024, f);
                        part_paths.push(next_path);
                        *current_part_bytes = 0;
                    }
                    writer.write_all(data).await?;
                    *current_part_bytes += data.len() as u64;
                    Ok(())
                }
                CaptureSink::FfmpegPipe {
                    child,
                    stdin,
                    stderr_log,
                } => {
                    if let Err(e) = stdin.write_all(data).await {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        let err_detail = stderr_log.lock().await.clone();
                        let detail_str = if !err_detail.trim().is_empty() {
                            format!(" (FFmpeg: {})", err_detail.trim())
                        } else {
                            String::new()
                        };
                        return Err(anyhow!("Error al escribir en FFmpeg pipe: {}{}", e, detail_str));
                    }
                    Ok(())
                }
            }
        }

        loop {
            if cancel_writer.load(Ordering::Relaxed) {
                cleanup_sink_files(sink, true).await;
                if needs_finalize {
                    let _ = tokio::fs::remove_file(&capture_path).await;
                } else {
                    let _ = tokio::fs::remove_file(output_path).await;
                }
                return Err(anyhow!("Descarga cancelada"));
            }

            match tokio::time::timeout(Duration::from_millis(400), rx.recv()).await {
                Ok(Some((seq, split_before, seg_init, data))) => {
                    const MAX_OUT_OF_ORDER_CHUNKS: usize = 512;
                    buffer.insert(seq, (split_before, seg_init, data));
                    if buffer.len() > MAX_OUT_OF_ORDER_CHUNKS {
                        if let Some(&min_seq) = buffer.keys().min() {
                            if min_seq > expected_sequence {
                                expected_sequence = min_seq;
                            } else {
                                buffer.remove(&min_seq);
                            }
                        }
                    }
                    while let Some((seg_split, seg_init_k, chunk)) = buffer.remove(&expected_sequence) {
                        pending_split |= seg_split;
                        if !chunk.is_empty() {
                            let mut to_write = Vec::new();
                            if let Some(ref ik) = seg_init_k {
                                if active_written_init.as_ref() != Some(ik) {
                                    let guard = init_cache.lock().await;
                                    if let Some(init_bytes) = guard.get(ik) {
                                        to_write.extend_from_slice(init_bytes);
                                    }
                                    active_written_init = Some(ik.clone());
                                }
                            }
                            to_write.extend_from_slice(&chunk);
                            total_bytes_downloaded.fetch_add(to_write.len() as u64, Ordering::Relaxed);
                            if let Err(e) = write_to_sink(&mut sink, pending_split, &to_write).await {
                                cancel_writer.store(true, Ordering::Relaxed);
                                cleanup_sink_files(sink, needs_finalize).await;
                                if needs_finalize {
                                    let _ = tokio::fs::remove_file(&capture_path).await;
                                } else {
                                    let _ = tokio::fs::remove_file(output_path).await;
                                }
                                return Err(e);
                            }
                            pending_split = false;
                        }
                        expected_sequence += 1;
                    }
                }
                Ok(None) => {
                    // All segments produced and downloaded - flush any remaining buffer in order
                    while !buffer.is_empty() {
                        if let Some((seg_split, seg_init_k, chunk)) = buffer.remove(&expected_sequence) {
                            pending_split |= seg_split;
                            if !chunk.is_empty() {
                                let mut to_write = Vec::new();
                                if let Some(ref ik) = seg_init_k {
                                    if active_written_init.as_ref() != Some(ik) {
                                        let guard = init_cache.lock().await;
                                        if let Some(init_bytes) = guard.get(ik) {
                                            to_write.extend_from_slice(init_bytes);
                                        }
                                        active_written_init = Some(ik.clone());
                                    }
                                }
                                to_write.extend_from_slice(&chunk);
                                total_bytes_downloaded.fetch_add(to_write.len() as u64, Ordering::Relaxed);
                                if let Err(e) = write_to_sink(&mut sink, pending_split, &to_write).await {
                                    cancel_writer.store(true, Ordering::Relaxed);
                                    cleanup_sink_files(sink, needs_finalize).await;
                                    if needs_finalize {
                                        let _ = tokio::fs::remove_file(&capture_path).await;
                                    } else {
                                        let _ = tokio::fs::remove_file(output_path).await;
                                    }
                                    return Err(e);
                                }
                                pending_split = false;
                            }
                            expected_sequence += 1;
                        } else {
                            let mut keys: Vec<usize> = buffer.keys().cloned().collect();
                            keys.sort();
                            if let Some(next_seq) = keys.first().copied() {
                                if next_seq >= expected_sequence {
                                    expected_sequence = next_seq;
                                } else {
                                    buffer.remove(&next_seq);
                                }
                            } else {
                                break;
                            }
                        }
                    }
                    break;
                }
                Err(_) => {
                    // Timeout (can happen while waiting for live stream segments)
                }
            }

            if last_progress_report.elapsed() >= Duration::from_millis(250) {
                let bytes = total_bytes_downloaded.load(Ordering::Relaxed);
                let live_bytes = throughput_bytes.load(Ordering::Relaxed);
                let speed = speed_tracker.record_and_mbps(live_bytes);
                let done_segs = completed_segments.load(Ordering::Relaxed) as usize;
                let total_segs = total_segments_count.load(Ordering::Relaxed) as usize;
                let pct = if total_segs > 0 {
                    (done_segs as f64 / total_segs as f64) * 100.0
                } else {
                    0.0
                };

                let override_text = live_status_msg.lock().map(|m| m.clone()).unwrap_or_default();
                let status_text = if stop_save_writer.load(Ordering::Relaxed) {
                    "Deteniendo y guardando grabación limpiamente...".to_string()
                } else if !override_text.is_empty() && (done_segs >= total_segs || override_text.contains("Microcorte")) {
                    override_text
                } else if update_track && done_segs >= total_segs {
                    "Descargando... (Próxima actualización: 1s)".to_string()
                } else if audio_only {
                    "Descargando pista de audio...".to_string()
                } else {
                    "Descargando vídeo en memoria...".to_string()
                };

                let done_dur_sec = completed_duration_ms.load(Ordering::Relaxed) as f64 / 1000.0;
                let total_dur_sec = total_duration_ms.load(Ordering::Relaxed) as f64 / 1000.0;

                progress_callback(DownloadProgress {
                    id: id.to_string(),
                    downloaded_bytes: bytes,
                    total_bytes: 0,
                    downloaded_segments: done_segs,
                    total_segments: total_segs,
                    speed_mbps: speed,
                    percentage: pct.min(99.9),
                    status: status_text,
                    is_finished: false,
                    downloaded_seconds: done_dur_sec,
                    total_seconds: total_dur_sec,
                    speed_limit_mbps: limiter.get_limit_mb_s(),
                });
                last_progress_report = Instant::now();
            }
        }

        let capture_parts: Vec<String> = match sink {
            CaptureSink::DirectFile {
                mut writer,
                part_paths,
                ..
            } => {
                writer.flush().await?;
                writer.shutdown().await?;
                part_paths
            }
            CaptureSink::FfmpegPipe {
                mut child,
                stdin,
                stderr_log,
            } => {
                drop(stdin);
                let status = child.wait().await?;
                if !status.success() {
                    if needs_finalize {
                        let _ = tokio::fs::remove_file(&capture_path).await;
                    }
                    let err_detail = stderr_log.lock().await.clone();
                    let detail_str = if !err_detail.trim().is_empty() {
                        format!(": {}", err_detail.trim())
                    } else {
                        String::new()
                    };
                    return Err(anyhow!("FFmpeg finalizó con error{}", detail_str));
                }
                vec![capture_path.clone()]
            }
        };

        let was_stopped_cleanly = stop_save_writer.load(Ordering::Relaxed);
        let raw_bytes = total_bytes_downloaded.load(Ordering::Relaxed);
        if raw_bytes == 0 {
            for p in &capture_parts {
                let _ = tokio::fs::remove_file(p).await;
            }
            if !needs_finalize {
                let _ = tokio::fs::remove_file(output_path).await;
            }
            if was_stopped_cleanly {
                return Err(anyhow!("Descarga cancelada (sin fragmentos descargados)"));
            }
            return Err(anyhow!("No se pudo descargar ningún fragmento válido del vídeo"));
        }
        let final_segs = completed_segments.load(Ordering::Relaxed) as usize;
        let final_dur_sec = completed_duration_ms.load(Ordering::Relaxed) as f64 / 1000.0;
        let total_dur_sec = total_duration_ms.load(Ordering::Relaxed) as f64 / 1000.0;
        let max_dur = final_dur_sec.max(total_dur_sec);

        if needs_finalize {
            let base_finalize_msg = if options.stable_sync {
                "Normalizando vídeo/audio estable (CFR)".to_string()
            } else if norm_fmt == "mov_pcm24" {
                "Convirtiendo audio a PCM 24-bit + sincronizando 0ms (.mov +faststart)".to_string()
            } else if norm_fmt == "mov_pcm" {
                "Convirtiendo audio a PCM 16-bit + sincronizando 0ms (.mov +faststart)".to_string()
            } else {
                "Optimizando contenedor y sincronía (+faststart)".to_string()
            };
            progress_callback(DownloadProgress {
                id: id.to_string(),
                downloaded_bytes: raw_bytes,
                total_bytes: 0,
                downloaded_segments: final_segs,
                total_segments: final_segs,
                speed_mbps: 0.0,
                percentage: 95.0,
                status: format!("{} (0%)...", base_finalize_msg),
                is_finished: false,
                downloaded_seconds: max_dur,
                total_seconds: max_dur,
                speed_limit_mbps: limiter.get_limit_mb_s(),
            });

            let mut concat_manifest_path: Option<String> = None;
            let finalize_input = if capture_parts.len() > 1 {
                let manifest = format!("{}.concat.txt", capture_path);
                let mut lines = String::new();
                for part in &capture_parts {
                    let fname = std::path::Path::new(part)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(part.as_str())
                        .replace('\'', "'\\''");
                    lines.push_str(&format!("file '{}'\n", fname));
                }
                tokio::fs::write(&manifest, lines).await?;
                concat_manifest_path = Some(manifest.clone());
                manifest
            } else {
                capture_path.clone()
            };

            let res = self
                .ffmpeg
                .finalize_container_with_progress(
                    &finalize_input,
                    output_path,
                    &norm_fmt,
                    options.stable_sync,
                    max_dur,
                    Some(&cancel_writer),
                    |pct, _cur_sec, spd| {
                        let speed_suffix = if spd.is_empty() {
                            String::new()
                        } else {
                            format!(" • {}", spd)
                        };
                        progress_callback(DownloadProgress {
                            id: id.to_string(),
                            downloaded_bytes: raw_bytes,
                            total_bytes: 0,
                            downloaded_segments: final_segs,
                            total_segments: final_segs,
                            speed_mbps: 0.0,
                            percentage: (95.0 + (pct / 100.0) * 4.9).clamp(95.0, 99.9),
                            status: format!("{} ({:.0}%{})...", base_finalize_msg, pct, speed_suffix),
                            is_finished: false,
                            downloaded_seconds: max_dur,
                            total_seconds: max_dur,
                            speed_limit_mbps: limiter.get_limit_mb_s(),
                        });
                    },
                )
                .await;

            match res {
                Ok(_) => {
                    for p in &capture_parts {
                        let _ = tokio::fs::remove_file(p).await;
                    }
                    if let Some(ref m) = concat_manifest_path {
                        let _ = tokio::fs::remove_file(m).await;
                    }
                }
                Err(e) => {
                    if cancel_writer.load(Ordering::Relaxed) {
                        for p in &capture_parts {
                            let _ = tokio::fs::remove_file(p).await;
                        }
                        if let Some(ref m) = concat_manifest_path {
                            let _ = tokio::fs::remove_file(m).await;
                        }
                    }
                    return Err(e);
                }
            }
        }

        let final_bytes = tokio::fs::metadata(output_path)
            .await
            .map(|m| m.len())
            .unwrap_or(raw_bytes);
        let elapsed_secs = start_time.elapsed().as_secs_f64().max(0.001);
        let speed = (raw_bytes as f64 * 8.0) / (elapsed_secs * 1_000_000.0);

        let failed_segs = failed_segments.load(Ordering::Relaxed);
        let failed_secs = (failed_duration_ms.load(Ordering::Relaxed) as f64) / 1000.0;
        let final_status = match (was_stopped_cleanly, failed_segs > 0) {
            (true, true) => format!(
                "Grabación detenida y guardada con {} huecos (~{:.0}s perdidos)",
                failed_segs,
                failed_secs.round()
            ),
            (true, false) => "Grabación detenida y guardada".to_string(),
            (false, true) => format!(
                "Completado con {} huecos (~{:.0}s perdidos)",
                failed_segs,
                failed_secs.round()
            ),
            (false, false) => "Descarga completada".to_string(),
        };

        progress_callback(DownloadProgress {
            id: id.to_string(),
            downloaded_bytes: final_bytes,
            total_bytes: final_bytes,
            downloaded_segments: final_segs,
            total_segments: final_segs,
            speed_mbps: speed,
            percentage: 100.0,
            status: final_status,
            is_finished: true,
            downloaded_seconds: max_dur,
            total_seconds: max_dur,
            speed_limit_mbps: limiter.get_limit_mb_s(),
        });

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::HlsDownloader;

    #[test]
    fn detects_direct_media_urls_with_query_params() {
        assert!(HlsDownloader::is_direct_media_url(
            "https://d1index63qxojbr.cloudfront.net/nauth/4d6ec1b4-827e-47e9-8b8a-c7df12078d4c/landscape/h264/1080/index.mp4?sig=abc&token=xyz"
        ));
        assert!(HlsDownloader::is_direct_media_url(
            "https://production.assets.clips.twitchcdn.net/AT-cm%7C12345.mp4"
        ));
        assert!(HlsDownloader::is_direct_media_url(
            "https://clips.kick.com/clip.webm?foo=bar#frag"
        ));
        assert!(!HlsDownloader::is_direct_media_url(
            "https://usher.ttvnw.net/vod/12345.m3u8?sig=abc&token=xyz"
        ));
        assert!(!HlsDownloader::is_direct_media_url(
            "https://clips.kick.com/123/playlist.m3u8"
        ));
    }

    #[test]
    fn detects_direct_media_content_types() {
        assert!(HlsDownloader::is_direct_media_content_type("video/mp4"));
        assert!(HlsDownloader::is_direct_media_content_type("video/mp4; codecs=\"avc1\""));
        assert!(HlsDownloader::is_direct_media_content_type("application/mp4"));
        assert!(!HlsDownloader::is_direct_media_content_type("application/vnd.apple.mpegurl"));
        assert!(!HlsDownloader::is_direct_media_content_type("application/x-mpegurl"));
        assert!(!HlsDownloader::is_direct_media_content_type("text/plain; charset=utf-8"));
        assert!(!HlsDownloader::is_direct_media_content_type(""));
    }

    #[test]
    fn parses_quoted_m3u8_attributes_without_breaking_codecs() {
        let attrs = HlsDownloader::parse_m3u8_attributes(
            "BANDWIDTH=8500000,RESOLUTION=1920x1080,CODECS=\"avc1.64002A,mp4a.40.2\",FRAME-RATE=60.000",
        );
        assert_eq!(attrs.len(), 4);
        assert_eq!(attrs[0], ("BANDWIDTH".into(), "8500000".into()));
        assert_eq!(attrs[1], ("RESOLUTION".into(), "1920x1080".into()));
        assert_eq!(attrs[2], ("CODECS".into(), "avc1.64002A,mp4a.40.2".into()));
        assert_eq!(attrs[3], ("FRAME-RATE".into(), "60.000".into()));
    }

    #[test]
    fn parses_m3u8_segments_properly() {
        let playlist = "\
#EXTM3U
#EXT-X-MEDIA-SEQUENCE:10
#EXTINF:2.5,
seg10.ts
#EXTINF:3.0,Amazon|ad
seg11.ts
#EXT-X-DISCONTINUITY
#EXTINF:2.0,
seg12.ts
#EXT-X-ENDLIST
";
        let (segs, is_end, _) =
            HlsDownloader::parse_m3u8_segments("https://cdn.example.com/vod/index.m3u8", playlist)
                .unwrap();
        assert!(is_end);
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0].sequence, 10);
        assert_eq!(segs[0].url, "https://cdn.example.com/vod/seg10.ts");
        assert!(!segs[0].is_ad);
        assert!(!segs[0].discontinuity_before);
        assert!(segs[1].is_ad);
        assert!(!segs[2].is_ad);
        assert!(segs[2].discontinuity_before);
        assert_eq!(segs[0].init_url, None);
    }

    #[test]
    fn parses_ext_x_map_init_uri_and_live_ad_reset() {
        let playlist = "\
#EXTM3U
#EXT-X-VERSION:7
#EXT-X-MEDIA-SEQUENCE:50
#EXT-X-MAP:URI=\"init-v1.mp4\",BYTERANGE=\"720@0\"
#EXTINF:2.0,live
chunk50.m4s
#EXTINF:2.0,Amazon|stitched-ad
ad51.m4s
#EXTINF:2.0,live
chunk52.m4s
#EXT-X-MAP:URI=\"/vod/init-v2.mp4\"
#EXTINF:2.0,live
chunk53.m4s
#EXT-X-ENDLIST
";
        let (segs, is_end, _) =
            HlsDownloader::parse_m3u8_segments("https://cdn.example.com/hls/playlist.m3u8", playlist)
                .unwrap();
        assert!(is_end);
        assert_eq!(segs.len(), 4);
        assert_eq!(segs[0].sequence, 50);
        assert!(!segs[0].is_ad);
        assert_eq!(segs[0].init_url.as_deref(), Some("https://cdn.example.com/hls/init-v1.mp4"));
        assert_eq!(segs[0].init_byte_range, Some((0, 720)));
        assert!(segs[1].is_ad);
        assert!(!segs[2].is_ad);
        assert_eq!(segs[2].init_url.as_deref(), Some("https://cdn.example.com/hls/init-v1.mp4"));
        assert_eq!(segs[3].init_url.as_deref(), Some("https://cdn.example.com/vod/init-v2.mp4"));
        assert_eq!(segs[3].init_byte_range, None);
    }

    #[test]
    fn parses_ext_x_byterange_explicit_and_implicit_offsets() {
        let playlist = "\
#EXTM3U
#EXT-X-VERSION:4
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-BYTERANGE:1000@500
#EXTINF:2.0,
1554.ts
#EXT-X-BYTERANGE:2000
#EXTINF:2.0,
1554.ts
#EXT-X-BYTERANGE:1500@0
#EXTINF:2.0,
1555.ts
#EXT-X-ENDLIST
";
        let (segs, is_end, _) =
            HlsDownloader::parse_m3u8_segments("https://clips.kick.com/clip/playlist.m3u8", playlist)
                .unwrap();
        assert!(is_end);
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0].byte_range, Some((500, 1000)));
        assert_eq!(segs[1].byte_range, Some((1500, 2000)));
        assert_eq!(segs[2].byte_range, Some((0, 1500)));
    }

    #[test]
    fn dynamic_rate_limiter_updates_limit_cleanly() {
        let limiter = super::DynamicRateLimiter::new(None);
        assert_eq!(limiter.get_limit_mb_s(), 0.0);

        limiter.set_limit_mb_s(Some(2.5));
        assert!((limiter.get_limit_mb_s() - 2.5).abs() < 1e-6);

        limiter.set_limit_mb_s(Some(0.0));
        assert_eq!(limiter.get_limit_mb_s(), 0.0);

        limiter.set_limit_mb_s(Some(10.0));
        assert!((limiter.get_limit_mb_s() - 10.0).abs() < 1e-6);

        limiter.set_limit_mb_s(None);
        assert_eq!(limiter.get_limit_mb_s(), 0.0);
    }
}
