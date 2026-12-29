use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;

use crate::engine::DownloadProgress;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebFormat {
    pub format_id: String,
    pub resolution: String,
    pub ext: String,
    pub note: String,
    pub filesize_approx: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebFeedItem {
    pub id: String,
    pub title: String,
    pub url: String,
    pub duration_seconds: u64,
    pub thumbnail_url: String,
    pub uploader: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebMediaItem {
    pub url: String,
    pub title: String,
    pub uploader: String,
    pub thumbnail_url: String,
    pub duration_seconds: f64,
    pub is_gallery: bool,
    pub images: Vec<String>,
    pub formats: Vec<WebFormat>,
    #[serde(default)]
    pub playback_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebAdvancedOptions {
    pub url: String,
    pub output_path: String,
    pub format_id: Option<String>,
    pub is_audio_only: bool,
    pub audio_format: Option<String>, // "mp3", "m4a", "wav", "flac"
    pub download_subtitles: bool,
    pub subtitle_langs: Option<String>,
    pub embed_subtitles: bool,
    pub download_thumbnail: bool,
    pub embed_thumbnail: bool,
    pub cookies_browser: Option<String>,
    pub cookies_file: Option<String>,
    pub embed_metadata: bool,
    pub embed_chapters: bool,
    pub sponsorblock: Option<String>, // "remove", "mark"
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

use crate::platforms::tiktok::{read_protected_cookies, TempCookieFile};
use crate::services::StorageManager;

pub struct WebEngine {
    ytdlp_path: PathBuf,
    gallerydl_path: PathBuf,
    ffmpeg_path: PathBuf,
    storage: Arc<StorageManager>,
}

impl WebEngine {
    pub fn new(ffmpeg_path: PathBuf, storage: Arc<StorageManager>) -> Self {
        let ytdlp = Self::find_binary("yt-dlp.exe").unwrap_or_else(|| PathBuf::from("yt-dlp.exe"));
        let gallerydl = Self::find_binary("gallery-dl.exe").unwrap_or_else(|| PathBuf::from("gallery-dl.exe"));
        Self {
            ytdlp_path: ytdlp,
            gallerydl_path: gallerydl,
            ffmpeg_path,
            storage,
        }
    }

    fn detect_web_platform_for_url(url: &str) -> Option<&'static str> {
        let parsed = url::Url::parse(url.trim()).ok()?;
        let host = parsed.host_str()?.to_ascii_lowercase();
        if host == "instagram.com" || host.ends_with(".instagram.com") {
            Some("instagram")
        } else if host == "facebook.com" || host.ends_with(".facebook.com") || host == "fb.watch" {
            Some("facebook")
        } else if host == "x.com" || host.ends_with(".x.com") || host == "twitter.com" || host.ends_with(".twitter.com") {
            Some("x")
        } else if host == "youtube.com" || host.ends_with(".youtube.com") || host == "youtu.be" {
            Some("youtube")
        } else if host == "reddit.com" || host.ends_with(".reddit.com") || host == "redd.it" {
            Some("reddit")
        } else if host == "tiktok.com" || host.ends_with(".tiktok.com") {
            Some("tiktok")
        } else {
            None
        }
    }

    fn attach_temp_cookies(&self, cmd: &mut Command, url: &str) -> Option<TempCookieFile> {
        let cfg = self.storage.load_config();
        if !cfg.use_web_account_cookies {
            return None;
        }
        let plat = Self::detect_web_platform_for_url(url)?;
        let path = if plat == "tiktok" {
            self.storage.tiktok_cookies_path()
        } else {
            self.storage.web_cookies_path(plat)
        };
        let plain = read_protected_cookies(&path)?;
        let guard = TempCookieFile::create(&plain).ok()?;
        cmd.arg("--cookies").arg(guard.path());
        Some(guard)
    }

    fn extract_stderr_summary(output: &std::process::Output) -> String {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: Vec<&str> = stderr
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .rev()
            .take(4)
            .collect();
        tail.into_iter().rev().collect::<Vec<_>>().join(" | ")
    }

    fn create_ytdlp_cmd(&self) -> Command {
        let mut cmd = Command::new(&self.ytdlp_path);
        cmd.arg("--ignore-config");
        cmd.kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }

    fn create_gallerydl_cmd(&self) -> Command {
        let mut cmd = Command::new(&self.gallerydl_path);
        cmd.kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }

    pub fn find_binary(name: &str) -> Option<PathBuf> {
        let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf()));
        let mut candidates = Vec::new();
        if let Some(ref d) = exe_dir {
            candidates.push(d.join("resources").join("bin").join(name));
            candidates.push(d.join("_up_").join("resources").join("bin").join(name));
            candidates.push(d.join("bin").join(name));
            candidates.push(d.join(name));
        }
        #[cfg(debug_assertions)]
        {
            candidates.push(PathBuf::from("resources").join("bin").join(name));
            candidates.push(PathBuf::from("../resources").join("bin").join(name));
        }

        for c in candidates {
            if c.exists() {
                return Some(c);
            }
        }

        let mut where_cmd = std::process::Command::new("where");
        where_cmd.arg(name);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            where_cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if let Ok(output) = where_cmd.output() {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                if let Some(first_line) = stdout.lines().next() {
                    let p = PathBuf::from(first_line.trim());
                    if p.exists() {
                        return Some(p);
                    }
                }
            }
        }
        None
    }

    /// Extracts video metadata or photo gallery items using yt-dlp & gallery-dl
    pub async fn extract_info(&self, url: &str) -> Result<WebMediaItem> {
        let clean_url = url.trim();
        if clean_url.is_empty() || clean_url.starts_with('-') {
            return Err(anyhow!("URL inválida"));
        }
        let parsed = url::Url::parse(clean_url)
            .map_err(|_| anyhow!("URL web inválida: debe comenzar por http:// o https://"))?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err(anyhow!("Esquema de URL no permitido: {}", parsed.scheme()));
        }
        let host = parsed
            .host_str()
            .unwrap_or("")
            .to_ascii_lowercase();
        let path = parsed.path().to_ascii_lowercase();

        let is_host = |domain: &str| host == domain || host.ends_with(&format!(".{}", domain));
        let is_pure_photo_gallery = (is_host("instagram.com") && path.starts_with("/p/"))
            || (is_host("reddit.com") && path.contains("/gallery"))
            || is_host("imgur.com")
            || is_host("pinterest.com");

        // 1. Check strict photo gallery URLs first (leaving x.com / reels / videos to yt-dlp first so formats work)
        if is_pure_photo_gallery {
            if let Ok(gallery_item) = self.try_gallery_extract(clean_url).await {
                if !gallery_item.images.is_empty() {
                    return Ok(gallery_item);
                }
            }
        }

        // 2. Otherwise or fallback, query yt-dlp JSON dump
        let mut cmd = self.create_ytdlp_cmd();
        let _cookie_guard = self.attach_temp_cookies(&mut cmd, clean_url);
        cmd.arg("-J")
            .arg("--no-warnings")
            .arg("--no-playlist")
            .arg("--")
            .arg(clean_url);

        let output = cmd.output().await.map_err(|e| anyhow!("Error al ejecutar yt-dlp: {}", e))?;
        if output.status.success() {
            let json_str = String::from_utf8_lossy(&output.stdout);
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&json_str) {
                let title = val["title"].as_str().unwrap_or("Vídeo Web").to_string();
                let uploader = val["uploader"].as_str().or_else(|| val["channel"].as_str()).unwrap_or("Web").to_string();
                let thumbnail_url = val["thumbnail"].as_str().unwrap_or("").to_string();
                let duration_seconds = val["duration"].as_f64().unwrap_or(0.0);

                let mut formats = Vec::new();
                let mut best_muxed_url: Option<(i64, String)> = None;
                if let Some(raw_formats) = val["formats"].as_array() {
                    for f in raw_formats {
                        let fid = f["format_id"].as_str().unwrap_or("").to_string();
                        let height = f["height"].as_i64().unwrap_or(0);
                        let vcodec = f["vcodec"].as_str().unwrap_or("none");
                        let acodec = f["acodec"].as_str().unwrap_or("none");
                        let ext = f["ext"].as_str().unwrap_or("mp4").to_string();
                        let note = f["format_note"].as_str().unwrap_or("").to_string();
                        let filesize = f["filesize"].as_u64().or_else(|| f["filesize_approx"].as_u64());
                        let f_url = f["url"].as_str().unwrap_or("");

                        if height > 0 && vcodec != "none" && acodec != "none" && !f_url.is_empty() && ext != "mhtml" {
                            let is_better = best_muxed_url.as_ref().is_none_or(|(bh, _)| height > *bh);
                            if is_better {
                                best_muxed_url = Some((height, f_url.to_string()));
                            }
                        }

                        if height > 0 && vcodec != "none" {
                            let res_label = format!("{}p", height);
                            let prefer_new = ext == "mp4" || vcodec.starts_with("avc");
                            if let Some(existing) = formats.iter_mut().find(|existing: &&mut WebFormat| existing.resolution == res_label) {
                                let existing_is_pref = existing.ext == "mp4";
                                let better_size = filesize.unwrap_or(0) > existing.filesize_approx.unwrap_or(0);
                                if (prefer_new && !existing_is_pref) || (prefer_new == existing_is_pref && better_size) {
                                    *existing = WebFormat {
                                        format_id: fid,
                                        resolution: res_label,
                                        ext,
                                        note,
                                        filesize_approx: filesize,
                                    };
                                }
                            } else {
                                formats.push(WebFormat {
                                    format_id: fid,
                                    resolution: res_label,
                                    ext,
                                    note,
                                    filesize_approx: filesize,
                                });
                            }
                        }
                    }
                }

                let playback_url = best_muxed_url
                    .map(|(_, u)| u)
                    .or_else(|| val["url"].as_str().filter(|s| !s.is_empty()).map(|s| s.to_string()));

                // Sort formats descending by resolution
                formats.sort_by(|a, b| {
                    let h_a: i32 = a.resolution.trim_end_matches('p').parse().unwrap_or(0);
                    let h_b: i32 = b.resolution.trim_end_matches('p').parse().unwrap_or(0);
                    h_b.cmp(&h_a)
                });

                if formats.is_empty() {
                    formats.push(WebFormat {
                        format_id: "best".to_string(),
                        resolution: "Mejor Calidad".to_string(),
                        ext: "mp4".to_string(),
                        note: "Directo".to_string(),
                        filesize_approx: None,
                    });
                }

                return Ok(WebMediaItem {
                    url: clean_url.to_string(),
                    title,
                    uploader,
                    thumbnail_url,
                    duration_seconds,
                    is_gallery: false,
                    images: Vec::new(),
                    formats,
                    playback_url,
                });
            }
        }

        // 3. Fallback to gallery-dl if yt-dlp didn't recognize video
        self.try_gallery_extract(clean_url).await
    }

    async fn try_gallery_extract(&self, url: &str) -> Result<WebMediaItem> {
        let clean = url.trim();
        let parsed = url::Url::parse(clean).map_err(|_| anyhow!("URL de galería inválida"))?;
        if (parsed.scheme() != "http" && parsed.scheme() != "https") || clean.starts_with('-') {
            return Err(anyhow!("URL de galería no permitida"));
        }
        let mut cmd = self.create_gallerydl_cmd();
        let _cookie_guard = self.attach_temp_cookies(&mut cmd, clean);
        cmd.arg("-j")
            .arg("--no-download")
            .arg("--")
            .arg(clean);

        let output = cmd.output().await.map_err(|e| anyhow!("Error al ejecutar gallery-dl: {}", e))?;
        let stdout = String::from_utf8_lossy(&output.stdout);

        let mut image_urls = Vec::new();
        let mut title = "Galería de Fotos".to_string();
        let mut uploader = "Web".to_string();

        let extract_meta = |obj: &serde_json::Map<String, serde_json::Value>, title: &mut String, uploader: &mut String| {
            if let Some(t) = obj.get("description").or_else(|| obj.get("title")).or_else(|| obj.get("content")) {
                if let Some(s) = t.as_str() {
                    if !s.trim().is_empty() {
                        *title = s.trim().chars().take(60).collect();
                    }
                }
            }
            if let Some(u) = obj.get("username").or_else(|| obj.get("author")).or_else(|| obj.get("uploader")) {
                if let Some(s) = u.as_str() {
                    if !s.trim().is_empty() {
                        *uploader = s.trim().to_string();
                    }
                }
            }
        };

        let mut parsed_any = false;
        let stream = serde_json::Deserializer::from_str(&stdout).into_iter::<serde_json::Value>();
        for val in stream.flatten() {
            parsed_any = true;
            if let Some(items) = val.as_array() {
                for el in items {
                    if let Some(obj) = el.as_object() {
                        extract_meta(obj, &mut title, &mut uploader);
                        if let Some(u) = obj.get("url").and_then(|v| v.as_str()) {
                            if u.starts_with("http") && !image_urls.contains(&u.to_string()) {
                                image_urls.push(u.to_string());
                            }
                        }
                    } else if let Some(s) = el.as_str() {
                        if s.starts_with("http") && !image_urls.contains(&s.to_string()) {
                            image_urls.push(s.to_string());
                        }
                    } else if let Some(nested) = el.as_array() {
                        for sub in nested {
                            if let Some(items2) = sub.as_array() {
                                for el2 in items2 {
                                    if let Some(obj) = el2.as_object() {
                                        extract_meta(obj, &mut title, &mut uploader);
                                    } else if let Some(s) = el2.as_str() {
                                        if s.starts_with("http") && !image_urls.contains(&s.to_string()) {
                                            image_urls.push(s.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            } else if let Some(obj) = val.as_object() {
                extract_meta(obj, &mut title, &mut uploader);
                if let Some(u) = obj.get("url").and_then(|v| v.as_str()) {
                    if u.starts_with("http") && !image_urls.contains(&u.to_string()) {
                        image_urls.push(u.to_string());
                    }
                }
            }
        }

        if image_urls.is_empty() {
            let detail = if !output.status.success() || !parsed_any {
                Self::extract_stderr_summary(&output)
            } else {
                String::new()
            };
            return Err(anyhow!(
                "No se pudo extraer contenido multimedia del enlace proporcionado{}",
                if detail.is_empty() { String::new() } else { format!(": {}", detail) }
            ));
        }

        let first_thumb = image_urls.first().cloned().unwrap_or_default();

        Ok(WebMediaItem {
            url: url.to_string(),
            title,
            uploader,
            thumbnail_url: first_thumb,
            duration_seconds: 0.0,
            is_gallery: true,
            images: image_urls,
            formats: Vec::new(),
            playback_url: None,
        })
    }

    /// Downloads a video using yt-dlp with optional audio extraction
    pub async fn download_video(
        &self,
        url: &str,
        output_path: &str,
        format_id: Option<String>,
        is_audio_only: bool,
        speed_limit_mbps: Option<f64>,
    ) -> Result<()> {
        let mut cmd = self.create_ytdlp_cmd();
        let _cookie_guard = self.attach_temp_cookies(&mut cmd, url);
        cmd.arg("--no-update");
        if !output_path.contains("%(") {
            cmd.arg("--no-playlist").arg("--playlist-items").arg("1");
        }
        let ffmpeg_loc = self
            .ffmpeg_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(&self.ffmpeg_path);
        cmd.arg("--ffmpeg-location").arg(ffmpeg_loc);
        cmd.arg("-o").arg(output_path);

        if let Some(mb_s) = speed_limit_mbps {
            if mb_s > 0.001 {
                let kbps = (mb_s * 1024.0).round().max(1.0) as u64;
                cmd.arg("--limit-rate").arg(format!("{}K", kbps));
            }
        }

        if is_audio_only {
            cmd.arg("-x").arg("--audio-format").arg("mp3");
        } else if let Some(ref fid) = format_id {
            cmd.arg("-f").arg(format!("{}+bestaudio/{}/best", fid, fid));
        }

        let clean_url = url.trim();
        let parsed = url::Url::parse(clean_url).map_err(|_| anyhow!("URL de descarga inválida"))?;
        if (parsed.scheme() != "http" && parsed.scheme() != "https") || clean_url.starts_with('-') {
            return Err(anyhow!("URL de descarga no permitida"));
        }

        Self::run_ytdlp_with_progress(cmd, clean_url, None, None, None).await
    }

    async fn run_ytdlp_with_progress(
        mut cmd: Command,
        clean_url: &str,
        download_id: Option<&str>,
        cancel_token: Option<Arc<AtomicBool>>,
        app_handle: Option<AppHandle>,
    ) -> Result<()> {
        cmd.arg("--newline")
            .arg("--progress")
            .arg("--progress-template")
            .arg("download:__TWIK_PROG__|%(progress._percent_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.speed)s")
            .arg("--")
            .arg(clean_url)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let stderr_handle = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(mut err) = stderr {
                let _ = err.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut lines = stdout.map(|s| BufReader::new(s).lines());
        let mut cancel_poll = tokio::time::interval(std::time::Duration::from_millis(250));

        loop {
            if cancel_token.as_ref().is_some_and(|c| c.load(Ordering::SeqCst)) {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(anyhow!("Descarga web cancelada por el usuario"));
            }

            if let Some(ref mut reader) = lines {
                tokio::select! {
                    line_res = reader.next_line() => {
                        match line_res {
                            Ok(Some(line)) => {
                                if let Some(rest) = line.strip_prefix("__TWIK_PROG__|") {
                                    let parts: Vec<&str> = rest.split('|').collect();
                                    let pct = parts.first()
                                        .map(|s| s.trim().trim_end_matches('%').parse::<f64>().unwrap_or(0.0))
                                        .unwrap_or(0.0)
                                        .clamp(0.0, 99.5);
                                    let dl_bytes = parts.get(1).and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0);
                                    let total_bytes = parts.get(2).and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0);
                                    let speed_bps = parts.get(3).and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(0.0);
                                    let speed_mbps = (speed_bps * 8.0) / 1_000_000.0;

                                    if let (Some(app), Some(id)) = (&app_handle, download_id) {
                                        let _ = app.emit("download-progress", DownloadProgress {
                                            id: id.to_string(),
                                            downloaded_bytes: dl_bytes,
                                            total_bytes,
                                            downloaded_segments: 0,
                                            total_segments: 0,
                                            speed_mbps,
                                            percentage: pct,
                                            status: format!("Descargando con yt-dlp ({:.1}%)...", pct),
                                            is_finished: false,
                                            downloaded_seconds: 0.0,
                                            total_seconds: 0.0,
                                            speed_limit_mbps: 0.0,
                                        });
                                    }
                                }
                            }
                            Ok(None) => break,
                            Err(_) => break,
                        }
                    }
                    _ = cancel_poll.tick() => {}
                }
            } else {
                break;
            }
        }

        let status = child.wait().await?;
        let stderr_text = stderr_handle.await.unwrap_or_default();
        if !status.success() {
            let tail: Vec<&str> = stderr_text
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .rev()
                .take(4)
                .collect();
            let detail = tail.into_iter().rev().collect::<Vec<_>>().join(" | ");
            return Err(anyhow!(
                "yt-dlp finalizó con error{}",
                if detail.is_empty() { String::new() } else { format!(": {}", detail) }
            ));
        }
        Ok(())
    }

    /// Downloads a video using yt-dlp with full advanced options (subtitles, cookies, chapters, sponsorblock, etc.)
    pub async fn download_video_advanced(
        &self,
        opts: &WebAdvancedOptions,
        speed_limit_mbps: Option<f64>,
        download_id: Option<&str>,
        cancel_token: Option<Arc<AtomicBool>>,
        app_handle: Option<AppHandle>,
    ) -> Result<()> {
        let mut cmd = self.create_ytdlp_cmd();
        let _cookie_guard = self.attach_temp_cookies(&mut cmd, &opts.url);
        cmd.arg("--no-update");
        if !opts.output_path.contains("%(") {
            cmd.arg("--no-playlist").arg("--playlist-items").arg("1");
        }
        let ffmpeg_loc = self
            .ffmpeg_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(&self.ffmpeg_path);
        cmd.arg("--ffmpeg-location").arg(ffmpeg_loc);
        cmd.arg("-o").arg(&opts.output_path);

        if let Some(mb_s) = speed_limit_mbps {
            if mb_s > 0.001 {
                let kbps = (mb_s * 1024.0).round().max(1.0) as u64;
                cmd.arg("--limit-rate").arg(format!("{}K", kbps));
            }
        }

        if opts.is_audio_only {
            cmd.arg("-x");
            let fmt = opts.audio_format.as_deref().unwrap_or("mp3");
            cmd.arg("--audio-format").arg(fmt);
        } else if let Some(ref fid) = opts.format_id {
            if !fid.is_empty() && fid != "best" {
                cmd.arg("-f").arg(format!("{}+bestaudio/{}/best", fid, fid));
            }
        }

        if opts.download_subtitles || opts.embed_subtitles {
            cmd.arg("--write-subs");
            if let Some(ref langs) = opts.subtitle_langs {
                if !langs.is_empty() {
                    cmd.arg("--sub-langs").arg(langs);
                }
            }
        }

        if opts.embed_subtitles {
            cmd.arg("--embed-subs");
        }

        if opts.download_thumbnail {
            cmd.arg("--write-thumbnail").arg("--write-description");
        }

        if opts.embed_thumbnail {
            cmd.arg("--embed-thumbnail");
        }

        if let Some(ref file) = opts.cookies_file {
            if !file.is_empty() {
                cmd.arg("--cookies").arg(file);
            }
        } else if let Some(ref browser) = opts.cookies_browser {
            let trimmed_browser = browser.trim();
            if !trimmed_browser.is_empty()
                && trimmed_browser != "none"
                && trimmed_browser != "auto"
            {
                cmd.arg("--cookies-from-browser").arg(trimmed_browser);
            }
        }

        if opts.embed_metadata {
            cmd.arg("--add-metadata");
        }

        if opts.embed_chapters {
            cmd.arg("--embed-chapters");
        }

        if let Some(ref sp) = opts.sponsorblock {
            if sp == "remove" {
                cmd.arg("--sponsorblock-remove").arg("all");
            } else if sp == "mark" {
                cmd.arg("--sponsorblock-mark").arg("all");
            }
        }

        let clean_url = opts.url.trim();
        let parsed = url::Url::parse(clean_url).map_err(|_| anyhow!("URL de descarga inválida"))?;
        if (parsed.scheme() != "http" && parsed.scheme() != "https") || clean_url.starts_with('-') {
            return Err(anyhow!("URL de descarga no permitida"));
        }

        Self::run_ytdlp_with_progress(cmd, clean_url, download_id, cancel_token, app_handle).await
    }

    /// Downloads gallery images using gallery-dl to a destination folder
    pub async fn download_gallery(&self, url: &str, output_dir: &str) -> Result<()> {
        let clean_url = url.trim();
        let parsed = url::Url::parse(clean_url).map_err(|_| anyhow!("URL de galería inválida"))?;
        if (parsed.scheme() != "http" && parsed.scheme() != "https") || clean_url.starts_with('-') {
            return Err(anyhow!("URL de galería no permitida"));
        }
        let mut cmd = self.create_gallerydl_cmd();
        let _cookie_guard = self.attach_temp_cookies(&mut cmd, clean_url);
        cmd.arg("-d").arg(output_dir).arg("--").arg(clean_url);

        let output = cmd.output().await?;
        if !output.status.success() {
            let detail = Self::extract_stderr_summary(&output);
            return Err(anyhow!(
                "gallery-dl finalizó con error{}",
                if detail.is_empty() { String::new() } else { format!(": {}", detail) }
            ));
        }
        Ok(())
    }

    /// Runs yt-dlp -U to self-update the binary, falling back to `python -m pip install -U yt-dlp`
    /// when yt-dlp was installed via pip/PyPI.
    pub async fn update_ytdlp(&self) -> Result<String> {
        let mut cmd = self.create_ytdlp_cmd();
        cmd.arg("-U");
        let output = cmd.output().await?;
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let combined = if stdout.is_empty() {
            stderr
        } else if stderr.is_empty() {
            stdout
        } else {
            format!("{}\n{}", stdout, stderr).trim().to_string()
        };

        let lower = combined.to_lowercase();
        if output.status.success() || lower.contains("up to date") || lower.contains("updated yt-dlp") {
            return Ok(combined);
        }

        if lower.contains("installed yt-dlp with pip") || lower.contains("wheel from pypi") {
            for py_bin in ["python", "py"] {
                let mut pip_cmd = Command::new(py_bin);
                pip_cmd.args(["-m", "pip", "install", "--upgrade", "yt-dlp"]);
                pip_cmd.kill_on_drop(true);
                #[cfg(windows)]
                pip_cmd.creation_flags(CREATE_NO_WINDOW);

                if let Ok(pip_out) = pip_cmd.output().await {
                    if pip_out.status.success() {
                        let pip_stdout = String::from_utf8_lossy(&pip_out.stdout).trim().to_string();
                        let last_line = pip_stdout.lines().last().unwrap_or("yt-dlp actualizado vía pip");
                        return Ok(format!("Actualizado con pip ({}): {}", py_bin, last_line));
                    }
                }
            }
        }

        Err(anyhow!("Respuesta al actualizar yt-dlp: {}", combined))
    }

    pub async fn update_gallerydl(&self) -> Result<String> {
        let mut cmd = Command::new(&self.gallerydl_path);
        cmd.arg("--update");
        cmd.kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(output) = cmd.output().await {
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let combined = if stdout.is_empty() { stderr } else { stdout };
            if output.status.success() || combined.to_lowercase().contains("up to date") {
                return Ok(if combined.is_empty() {
                    "gallery-dl ya está actualizado.".to_string()
                } else {
                    combined
                });
            }
        }
        for py_bin in ["python", "py"] {
            let mut pip_cmd = Command::new(py_bin);
            pip_cmd.args(["-m", "pip", "install", "--upgrade", "gallery-dl"]);
            pip_cmd.kill_on_drop(true);
            #[cfg(windows)]
            pip_cmd.creation_flags(CREATE_NO_WINDOW);
            if let Ok(pip_out) = pip_cmd.output().await {
                if pip_out.status.success() {
                    let pip_stdout = String::from_utf8_lossy(&pip_out.stdout).trim().to_string();
                    let last_line = pip_stdout.lines().last().unwrap_or("gallery-dl actualizado vía pip");
                    return Ok(format!("Actualizado con pip ({}): {}", py_bin, last_line));
                }
            }
        }
        Err(anyhow!("No se pudo actualizar gallery-dl.exe ni vía pip"))
    }

    /// Downloads selected images from web galleries directly to a destination directory
    pub async fn download_selected_images(&self, images: Vec<String>, output_dir: &str) -> Result<usize> {
        tokio::fs::create_dir_all(output_dir).await?;
        static IMAGE_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
        let client = IMAGE_CLIENT.get_or_init(|| {
            reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .build()
                .unwrap_or_default()
        });

        let mut downloaded = 0;
        for (idx, img_url) in images.into_iter().enumerate() {
            let trimmed = img_url.trim();
            if trimmed.is_empty() {
                continue;
            }
            let file_ext = if trimmed.contains(".webp") {
                "webp"
            } else if trimmed.contains(".png") {
                "png"
            } else if trimmed.contains(".gif") {
                "gif"
            } else {
                "jpg"
            };

            let stamp = chrono::Utc::now().format("%Y%m%d_%H%M%S");
            let mut suffix = 0usize;
            let dest_path = loop {
                let candidate_name = if suffix == 0 {
                    format!("image_{}_{:03}.{}", stamp, idx + 1, file_ext)
                } else {
                    format!("image_{}_{:03}_{}.{}", stamp, idx + 1, suffix, file_ext)
                };
                let candidate = std::path::Path::new(output_dir).join(candidate_name);
                if !candidate.exists() {
                    break candidate;
                }
                suffix += 1;
            };

            if let Ok(resp) = client.get(trimmed).send().await {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes().await {
                        if tokio::fs::write(&dest_path, bytes).await.is_ok() {
                            downloaded += 1;
                        }
                    }
                }
            }
        }
        Ok(downloaded)
    }

    /// Downloads only .srt subtitles / transcript without downloading the video
    pub async fn download_subtitles_only(
        &self,
        url: &str,
        output_dir: &str,
        lang: &str,
    ) -> Result<String> {
        let trimmed = url.trim();
        if trimmed.is_empty() || trimmed.starts_with('-') {
            return Err(anyhow!("URL inválida"));
        }
        tokio::fs::create_dir_all(output_dir).await?;

        let lang_arg = if lang.trim().is_empty() {
            "es,en".to_string()
        } else {
            format!("{},es,en", lang.trim())
        };

        let mut cmd = self.create_ytdlp_cmd();
        let _cookie_guard = self.attach_temp_cookies(&mut cmd, trimmed);
        cmd.args([
            "--skip-download",
            "--write-subs",
            "--write-auto-subs",
            "--sub-langs",
            &lang_arg,
            "--sub-format",
            "srt",
            "--convert-subs",
            "srt",
            "--no-playlist",
            "-P",
            output_dir,
            "-o",
            "%(title).120B.%(ext)s",
            "--",
            trimmed,
        ]);

        let output = cmd.output().await?;
        if !output.status.success() {
            let detail = Self::extract_stderr_summary(&output);
            return Err(anyhow!(
                "No se pudieron extraer subtítulos: {}",
                if detail.is_empty() { "sin subtítulos disponibles" } else { &detail }
            ));
        }

        Ok(output_dir.to_string())
    }

    /// Lists recent entries from a YouTube/TikTok channel or playlist URL
    pub async fn fetch_channel_feed(&self, url: &str, limit: usize) -> Result<Vec<WebFeedItem>> {
        let trimmed = url.trim();
        if trimmed.is_empty() || trimmed.starts_with('-') {
            return Err(anyhow!("URL de canal o playlist inválida"));
        }
        let max_items = limit.clamp(1, 30);

        let mut cmd = self.create_ytdlp_cmd();
        let _cookie_guard = self.attach_temp_cookies(&mut cmd, trimmed);
        cmd.args([
            "--flat-playlist",
            "--dump-single-json",
            "--playlist-end",
            &max_items.to_string(),
            "--no-warnings",
            "--",
            trimmed,
        ]);

        let output = cmd.output().await?;
        if !output.status.success() {
            let detail = Self::extract_stderr_summary(&output);
            return Err(anyhow!(
                "No se pudo leer el canal/playlist: {}",
                if detail.is_empty() { "error desconocido" } else { &detail }
            ));
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let parsed: serde_json::Value = serde_json::from_str(&stdout)
            .map_err(|e| anyhow!("Respuesta inválida del feed: {}", e))?;

        let feed_uploader = parsed
            .get("uploader")
            .or_else(|| parsed.get("channel"))
            .or_else(|| parsed.get("title"))
            .and_then(|v| v.as_str())
            .unwrap_or("Canal Web")
            .to_string();

        let entries = parsed
            .get("entries")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut items = Vec::new();
        for entry in entries {
            let id = entry.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let title = entry.get("title").and_then(|v| v.as_str()).unwrap_or("Vídeo").to_string();
            let raw_url = entry
                .get("webpage_url")
                .or_else(|| entry.get("url"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let item_url = if raw_url.starts_with("http") {
                raw_url
            } else if !id.is_empty() && trimmed.to_lowercase().contains("youtube") {
                format!("https://www.youtube.com/watch?v={}", id)
            } else {
                raw_url
            };
            if item_url.is_empty() {
                continue;
            }
            let duration_seconds = entry
                .get("duration")
                .and_then(|v| v.as_f64())
                .map(|d| d.max(0.0) as u64)
                .unwrap_or(0);
            let thumbnail_url = entry
                .get("thumbnails")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(|u| u.as_str())
                .or_else(|| entry.get("thumbnail").and_then(|u| u.as_str()))
                .unwrap_or("")
                .to_string();
            let uploader = entry
                .get("uploader")
                .and_then(|v| v.as_str())
                .unwrap_or(&feed_uploader)
                .to_string();

            items.push(WebFeedItem {
                id: if id.is_empty() { item_url.clone() } else { id },
                title,
                url: item_url,
                duration_seconds,
                thumbnail_url,
                uploader,
            });
        }

        Ok(items)
    }
}
