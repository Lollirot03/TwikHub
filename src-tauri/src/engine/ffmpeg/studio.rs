use super::*;
use anyhow::{anyhow, Result};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::Ordering;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};

impl FfmpegEngine {
    pub fn format_hype_timestamp(sec: f64) -> String {
        let total_s = sec.max(0.0) as u64;
        let h = total_s / 3600;
        let m = (total_s % 3600) / 60;
        let s = total_s % 60;
        if h > 0 {
            format!("{:02}:{:02}:{:02}", h, m, s)
        } else {
            format!("{:02}:{:02}", m, s)
        }
    }

    pub fn parse_srt_subtitles(content: &str) -> Vec<(f64, String)> {
        let mut messages = Vec::new();
        let mut current_time: Option<f64> = None;
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.contains("-->") {
                let parts: Vec<&str> = trimmed.split("-->").collect();
                if let Some(start_str) = parts.first() {
                    let s = start_str.trim().replace(',', ".");
                    let time_parts: Vec<&str> = s.split(':').collect();
                    if time_parts.len() == 3 {
                        let h: f64 = time_parts[0].parse().unwrap_or(0.0);
                        let m: f64 = time_parts[1].parse().unwrap_or(0.0);
                        let sec: f64 = time_parts[2].parse().unwrap_or(0.0);
                        current_time = Some(h * 3600.0 + m * 60.0 + sec);
                    }
                }
            } else if let Some(t) = current_time {
                if !trimmed.is_empty() && !trimmed.chars().all(|c| c.is_ascii_digit()) {
                    messages.push((t, trimmed.to_string()));
                    current_time = None;
                }
            }
        }
        messages
    }

    /// Ultrarrápido, 100% continuo (sin puntos ciegos) análisis de audio RMS y fusión de chat
    pub async fn detect_audio_hype_peaks(
        &self,
        app_handle: Option<&tauri::AppHandle>,
        input: &str,
        duration_seconds: f64,
    ) -> Result<HypeDetectionResult> {
        let resolved = self.resolve_video_path(input);
        if duration_seconds <= 1.0 {
            return Ok(HypeDetectionResult {
                waveform: Vec::new(),
                moments: Vec::new(),
                bucket_interval_seconds: 10.0,
                total_duration_seconds: duration_seconds,
            });
        }

        // Intervalo de bucket adaptativo según duración:
        let bucket_interval_seconds = if duration_seconds > 3600.0 {
            10.0
        } else if duration_seconds > 600.0 {
            5.0
        } else {
            2.0
        };

        let sample_rate: usize = 1000; // 1000 Hz mono = 1 muestra cada 1 milisegundo
        let bytes_per_sample = 2usize; // 16-bit PCM little endian
        let samples_per_bucket = (sample_rate as f64 * bucket_interval_seconds) as usize;
        let bytes_per_bucket = samples_per_bucket * bytes_per_sample;

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-i")
            .arg(&resolved)
            .arg("-vn")
            .arg("-ac")
            .arg("1")
            .arg("-ar")
            .arg(sample_rate.to_string())
            .arg("-f")
            .arg("s16le")
            .arg("-")
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        let mut child = cmd.spawn()?;
        let mut stdout = child.stdout.take().ok_or_else(|| anyhow!("No se pudo capturar la salida de FFmpeg"))?;

        let mut bucket_buf = vec![0u8; bytes_per_bucket];
        let mut raw_rms_values: Vec<f64> = Vec::new();
        let mut last_reported_pct = 0u32;

        loop {
            let mut total_read = 0usize;
            while total_read < bytes_per_bucket {
                match stdout.read(&mut bucket_buf[total_read..]).await {
                    Ok(0) => break,
                    Ok(n) => total_read += n,
                    Err(_) => break,
                }
            }

            if total_read < bytes_per_sample {
                break;
            }

            let valid_samples = total_read / bytes_per_sample;
            let mut sum_sq: f64 = 0.0;
            for i in 0..valid_samples {
                let sample = i16::from_le_bytes([bucket_buf[i * 2], bucket_buf[i * 2 + 1]]) as f64;
                sum_sq += sample * sample;
            }
            let rms = if valid_samples > 0 { (sum_sq / valid_samples as f64).sqrt() } else { 0.0 };
            raw_rms_values.push(rms);

            if duration_seconds > 0.0 {
                let current_sec = raw_rms_values.len() as f64 * bucket_interval_seconds;
                let pct = ((current_sec / duration_seconds) * 100.0).clamp(1.0, 99.0) as u32;
                if pct > last_reported_pct {
                    last_reported_pct = pct;
                    if let Some(app) = app_handle {
                        let _ = app.emit("hype_detect_progress", pct);
                    }
                }
            }
        }

        let status = child.wait().await?;
        if let Some(app) = app_handle {
            let _ = app.emit("hype_detect_progress", 100u32);
        }
        if !status.success() && raw_rms_values.is_empty() {
            return Err(anyhow!("FFmpeg falló al analizar el audio del vídeo (código {:?})", status.code()));
        }

        let max_rms = raw_rms_values.iter().cloned().fold(0.0_f64, f64::max);
        let eff_max = if max_rms > 0.0 { max_rms } else { 1.0 };
        let audio_waveform: Vec<f64> = raw_rms_values
            .iter()
            .map(|&v| (v / eff_max).clamp(0.0, 1.0))
            .collect();

        // -------------------------------------------------------------
        // Detección y Fusión de Chat acompañante (.chat.json, .json, .srt)
        // -------------------------------------------------------------
        let resolved_path = PathBuf::from(&resolved);
        let stem = resolved_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let parent = resolved_path.parent().unwrap_or_else(|| Path::new(""));

        let candidate_chat_paths = [
            parent.join(format!("{}.chat.json", stem)),
            parent.join(format!("{}.json", stem)),
            parent.join(format!("{}.chat.srt", stem)),
            parent.join(format!("{}.srt", stem)),
        ];

        let mut chat_messages: Vec<(f64, String)> = Vec::new();
        for cand in &candidate_chat_paths {
            if cand.is_file() {
                if cand.extension().and_then(|e| e.to_str()) == Some("json") {
                    if let Ok(content) = std::fs::read_to_string(cand) {
                        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                            if let Some(arr) = val.as_array() {
                                for item in arr {
                                    let offset = item.get("offset")
                                        .or_else(|| item.get("time"))
                                        .or_else(|| item.get("timestamp"))
                                        .or_else(|| item.get("content_offset_seconds"))
                                        .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok())))
                                        .unwrap_or(0.0);
                                    let msg = item.get("message")
                                        .or_else(|| item.get("text"))
                                        .or_else(|| item.get("body"))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    if !msg.is_empty() {
                                        chat_messages.push((offset, msg.to_string()));
                                    }
                                }
                            }
                        }
                    }
                } else if cand.extension().and_then(|e| e.to_str()) == Some("srt") {
                    if let Ok(content) = std::fs::read_to_string(cand) {
                        chat_messages.extend(Self::parse_srt_subtitles(&content));
                    }
                }
                if !chat_messages.is_empty() {
                    break;
                }
            }
        }

        let total_buckets = audio_waveform.len().max(
            if duration_seconds > 0.0 { (duration_seconds / bucket_interval_seconds).ceil() as usize } else { 0 }
        );

        let mut chat_scores = vec![0.0_f64; total_buckets];
        for (t, msg) in &chat_messages {
            let b = (*t / bucket_interval_seconds) as usize;
            if b < total_buckets {
                let lower = msg.to_lowercase();
                let mut weight = 1.0_f64;
                if lower.contains("jaja") || lower.contains("xd") || lower.contains("kekw") || lower.contains("lul") || lower.contains("lmao") {
                    weight += 2.5;
                }
                if lower.contains("pog") || lower.contains("clip") || lower.contains("omg") || lower.contains("wtf") || lower.contains("hype") {
                    weight += 3.0;
                }
                if msg.chars().any(|c| c == '!') {
                    weight += 1.0;
                }
                chat_scores[b] += weight;
            }
        }

        let max_chat = chat_scores.iter().cloned().fold(0.0_f64, f64::max);
        let eff_chat_max = if max_chat > 0.0 { max_chat } else { 1.0 };
        let chat_waveform: Vec<f64> = chat_scores.iter().map(|&s| if max_chat > 0.0 { (s / eff_chat_max).clamp(0.0, 1.0) } else { 0.0 }).collect();

        let has_chat = chat_waveform.iter().any(|&v| v > 0.05);
        let has_audio = audio_waveform.iter().any(|&v| v > 0.05);
        if raw_rms_values.is_empty() && !has_chat {
            return Err(anyhow!("No se pudieron extraer muestras de audio ni chat para detectar momentos"));
        }

        let (chat_weight, audio_weight) = if has_chat && !has_audio {
            (1.0, 0.0)
        } else if has_audio && !has_chat {
            (0.0, 1.0)
        } else {
            (0.55, 0.45)
        };

        let mut combined_scores = Vec::with_capacity(total_buckets);
        let mut raw_peaks: Vec<(f64, f64, f64, f64)> = Vec::new(); // (time_sec, score, chat_val, audio_val)

        let avg_audio = if !audio_waveform.is_empty() {
            audio_waveform.iter().sum::<f64>() / audio_waveform.len() as f64
        } else {
            0.0
        };
        let audio_std_dev = if !audio_waveform.is_empty() {
            let variance = audio_waveform.iter().map(|v| (v - avg_audio).powi(2)).sum::<f64>() / audio_waveform.len() as f64;
            variance.sqrt()
        } else {
            0.0
        };
        let audio_peak_threshold = (avg_audio + audio_std_dev * 0.75).clamp(0.38, 0.85);

        for i in 0..total_buckets {
            let c_val = chat_waveform.get(i).copied().unwrap_or(0.0);
            let a_val = audio_waveform.get(i).copied().unwrap_or(0.0);
            let mut score = c_val * chat_weight + a_val * audio_weight;
            if c_val >= 0.4 && a_val >= 0.4 {
                score *= 1.45;
            }
            combined_scores.push(score);

            let is_peak = if has_chat {
                score >= 0.35 || (c_val >= 0.5) || (a_val >= audio_peak_threshold)
            } else {
                a_val >= audio_peak_threshold || a_val >= 0.45
            };

            if is_peak {
                let t = i as f64 * bucket_interval_seconds;
                raw_peaks.push((t, score, c_val, a_val));
            }
        }

        raw_peaks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

        // Generar candidatos de clips [pico - 18s, pico + 14s] (32 segundos de duración estándar)
        let mut moments: Vec<LocalHypeMoment> = Vec::new();
        for (peak_t, score, c_val, a_val) in raw_peaks {
            let start = (peak_t - 18.0).max(0.0);
            let end = (peak_t + 14.0).min(duration_seconds);

            let overlapping = moments.iter().any(|m| !(end < m.start_seconds || start > m.end_seconds));
            if !overlapping && (end - start) >= 8.0 {
                let formatted_time = Self::format_hype_timestamp(peak_t);
                let formatted_start = Self::format_hype_timestamp(start);
                let formatted_end = Self::format_hype_timestamp(end);

                let label = if c_val >= 0.5 && a_val >= 0.5 {
                    format!("🔥 Hype Épico (Voz + Chat) @ {} [{} - {}]", formatted_time, formatted_start, formatted_end)
                } else if c_val >= 0.5 {
                    format!("😂 Momento Chat @ {} [{} - {}]", formatted_time, formatted_start, formatted_end)
                } else if a_val >= 0.5 {
                    format!("🎙️ Grito / Reacción @ {} [{} - {}]", formatted_time, formatted_start, formatted_end)
                } else {
                    format!("Highlight @ {} [{} - {}]", formatted_time, formatted_start, formatted_end)
                };

                let intensity = if score >= 0.75 {
                    5
                } else if score >= 0.55 {
                    4
                } else if score >= 0.40 {
                    3
                } else {
                    2
                };

                moments.push(LocalHypeMoment {
                    start_seconds: start,
                    end_seconds: end,
                    intensity,
                    label,
                    score,
                    peak_seconds: peak_t,
                });
            }

            if moments.len() >= 24 {
                break;
            }
        }

        // Si no se detectaron picos suficientes, generar distribuidos
        if moments.is_empty() && duration_seconds > 10.0 {
            let count = if duration_seconds > 3600.0 { 12 } else { 8 };
            let step = duration_seconds / (count as f64 + 1.0);
            for i in 1..=count {
                let peak_t = step * i as f64;
                let start = (peak_t - 18.0).max(0.0);
                let end = (peak_t + 14.0).min(duration_seconds);
                let formatted_time = Self::format_hype_timestamp(peak_t);
                let formatted_start = Self::format_hype_timestamp(start);
                let formatted_end = Self::format_hype_timestamp(end);
                moments.push(LocalHypeMoment {
                    start_seconds: start,
                    end_seconds: end,
                    intensity: 3,
                    label: format!("Highlight @ {} [{} - {}]", formatted_time, formatted_start, formatted_end),
                    score: 0.5,
                    peak_seconds: peak_t,
                });
            }
        }

        // Ordenar cronológicamente
        moments.sort_by(|a, b| a.start_seconds.partial_cmp(&b.start_seconds).unwrap_or(std::cmp::Ordering::Equal));

        let final_waveform = if has_chat && has_audio {
            let max_c = combined_scores.iter().cloned().fold(0.0_f64, f64::max).max(0.001);
            combined_scores.iter().map(|&s| (s / max_c).clamp(0.0, 1.0)).collect()
        } else if has_audio {
            audio_waveform
        } else {
            chat_waveform
        };

        Ok(HypeDetectionResult {
            waveform: final_waveform,
            moments,
            bucket_interval_seconds,
            total_duration_seconds: duration_seconds,
        })
    }

    pub async fn extract_audio_track(&self, input: &str, output: &str) -> Result<()> {
        let resolved = self.resolve_video_path(input);
        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-i")
            .arg(&resolved)
            .arg("-vn")
            .arg("-c:a")
            .arg("copy")
            .arg(output);
        let out = cmd.output().await?;
        if !out.status.success() {
            let mut cmd2 = self.create_command();
            cmd2.arg("-y")
                .arg("-i")
                .arg(&resolved)
                .arg("-vn")
                .arg("-c:a")
                .arg("libmp3lame")
                .arg("-q:a")
                .arg("2")
                .arg(output);
            let out2 = cmd2.output().await?;
            if !out2.status.success() {
                return Err(anyhow!("Error extrayendo pista de audio con FFmpeg"));
            }
        }
        Ok(())
    }

    pub fn apply_box_zoom(b: &NormalizedBox, zoom: f64) -> NormalizedBox {
        let z = zoom.clamp(1.0, 4.0);
        if z <= 1.001 {
            return b.clone();
        }
        let eff_w = (b.w / z).min(b.w);
        let eff_h = (b.h / z).min(b.h);
        let eff_x = (b.x + (b.w - eff_w) / 2.0).clamp(0.0, (1.0 - eff_w).max(0.0));
        let eff_y = (b.y + (b.h - eff_h) / 2.0).clamp(0.0, (1.0 - eff_h).max(0.0));
        NormalizedBox {
            x: eff_x,
            y: eff_y,
            w: eff_w,
            h: eff_h,
        }
    }

    pub fn escape_drawtext_value(text: &str) -> String {
        text.replace('\\', "\\\\\\\\")
            .replace('\'', "\\\\\\'")
            .replace(':', "\\\\:")
            .replace('[', "\\[")
            .replace(']', "\\]")
            .replace(',', "\\,")
            .replace(';', "\\;")
            .replace(' ', "\\ ")
            .replace('\r', "")
            .replace('\n', " ")
    }

    pub fn escape_filter_path(path: &str) -> String {
        path.replace('\\', "/")
            .replace(':', "\\\\:")
            .replace('\'', "\\\\\\'")
            .replace(' ', "\\ ")
            .replace('[', "\\[")
            .replace(']', "\\]")
            .replace(',', "\\,")
            .replace(';', "\\;")
    }

    pub fn resolve_fonts_dir() -> Option<String> {
        let mut candidates: Vec<std::path::PathBuf> = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                candidates.push(parent.join("resources").join("fonts"));
                candidates.push(parent.join("_up_").join("resources").join("fonts"));
            }
        }
        candidates.push(std::path::PathBuf::from("resources/fonts"));
        candidates.push(std::path::PathBuf::from("../resources/fonts"));
        candidates.push(std::path::PathBuf::from("src/assets/fonts"));
        candidates.push(std::path::PathBuf::from("../src/assets/fonts"));

        for c in candidates {
            if c.is_dir() {
                if let Ok(canon) = std::fs::canonicalize(&c) {
                    let s = canon.to_string_lossy().to_string();
                    let cleaned = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                    return Some(Self::escape_filter_path(&cleaned));
                }
                return Some(Self::escape_filter_path(&c.to_string_lossy()));
            }
        }
        None
    }

    /// Full professional framing exporter (Split, PiP, Single 9:16, Blur, 16:9, Divider, Headline & Subtitles)
    pub async fn export_pro_framed_clip(
        &self,
        p: ProFramingParams,
        app_handle: Option<&tauri::AppHandle>,
    ) -> Result<()> {
        if p.end_seconds <= p.start_seconds + 0.05 {
            return Err(anyhow!(
                "El intervalo del clip no es válido ({:.2}s - {:.2}s)",
                p.start_seconds,
                p.end_seconds
            ));
        }
        let duration = p.end_seconds - p.start_seconds.max(0.0);
        let resolved = self.resolve_video_path(&p.input_path);
        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-ss")
            .arg(format!("{:.3}", p.start_seconds.max(0.0)))
            .arg("-to")
            .arg(format!("{:.3}", p.end_seconds))
            .arg("-i")
            .arg(&resolved);

        let clamp_box = |b: NormalizedBox| -> NormalizedBox {
            let x = b.x.clamp(0.0, 0.95);
            let y = b.y.clamp(0.0, 0.95);
            let w = b.w.clamp(0.05, 1.0 - x);
            let h = b.h.clamp(0.05, 1.0 - y);
            NormalizedBox { x, y, w, h }
        };

        let mut filter_complex;
        let mut current_tag = "base".to_string();

        match p.mode.as_str() {
            "pip" => {
                let raw_cam = clamp_box(p.cam_box.unwrap_or(NormalizedBox { x: 0.68, y: 0.04, w: 0.28, h: 0.34 }));
                let raw_game = clamp_box(p.game_box.unwrap_or(NormalizedBox { x: 0.08, y: 0.12, w: 0.84, h: 0.78 }));
                let cam = Self::apply_box_zoom(&raw_cam, p.cam_zoom.unwrap_or(1.0));
                let game = Self::apply_box_zoom(&raw_game, p.game_zoom.unwrap_or(1.0));

                let cam_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", cam.w, cam.h, cam.x, cam.y);
                let game_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", game.w, game.h, game.x, game.y);

                let mut pip_size_px = (1080.0 * p.pip_size.unwrap_or(0.35).clamp(0.15, 0.60)).round() as u32;
                if !pip_size_px.is_multiple_of(2) { pip_size_px += 1; }
                let pip_pos = if let (Some(px), Some(py)) = (p.pip_x, p.pip_y) {
                    let x_px = (1080.0 * px).round() as i64;
                    let y_px = (1920.0 * py).round() as i64;
                    format!("{}:{}", x_px.max(0), y_px.max(0))
                } else {
                    let corner = p.pip_corner.as_deref().unwrap_or("top_right");
                    match corner {
                        "top_left" => "36:72".to_string(),
                        "bottom_right" => "W-w-36:H-h-160".to_string(),
                        "bottom_left" => "36:H-h-160".to_string(),
                        _ => "W-w-36:72".to_string(),
                    }
                };

                filter_complex = format!(
                    "[0:v]split=2[in_game][in_cam];\
                    [in_game]{},scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[bg];\
                    [in_cam]{},scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},setsar=1[cam];\
                    [bg][cam]overlay={}[base]",
                    game_crop, cam_crop, pip_size_px, pip_size_px, pip_size_px, pip_size_px, pip_pos
                );
            }
            "split" => {
                let raw_cam = clamp_box(p.cam_box.unwrap_or(NormalizedBox { x: 0.68, y: 0.04, w: 0.28, h: 0.34 }));
                let raw_game = clamp_box(p.game_box.unwrap_or(NormalizedBox { x: 0.08, y: 0.12, w: 0.84, h: 0.78 }));
                let cam = Self::apply_box_zoom(&raw_cam, p.cam_zoom.unwrap_or(1.0));
                let game = Self::apply_box_zoom(&raw_game, p.game_zoom.unwrap_or(1.0));

                let cam_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", cam.w, cam.h, cam.x, cam.y);
                let game_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", game.w, game.h, game.x, game.y);

                let ratio = p.split_ratio.unwrap_or(0.38).clamp(0.20, 0.60);
                let mut cam_h = (1920.0 * ratio).round() as u32;
                if !cam_h.is_multiple_of(2) { cam_h += 1; }
                let game_h = 1920 - cam_h;

                let swap = p.swap_split.unwrap_or(false);
                if !swap {
                    filter_complex = format!(
                        "[0:v]split=2[in1][in2];\
                        [in1]{},scale=1080:{}:force_original_aspect_ratio=increase,crop=1080:{},setsar=1[top];\
                        [in2]{},scale=1080:{}:force_original_aspect_ratio=increase,crop=1080:{},setsar=1[bottom];\
                        [top][bottom]vstack=inputs=2[base]",
                        cam_crop, cam_h, cam_h, game_crop, game_h, game_h
                    );
                } else {
                    filter_complex = format!(
                        "[0:v]split=2[in1][in2];\
                        [in1]{},scale=1080:{}:force_original_aspect_ratio=increase,crop=1080:{},setsar=1[top];\
                        [in2]{},scale=1080:{}:force_original_aspect_ratio=increase,crop=1080:{},setsar=1[bottom];\
                        [top][bottom]vstack=inputs=2[base]",
                        game_crop, game_h, game_h, cam_crop, cam_h, cam_h
                    );
                }

                let div_thick = p.divider_thickness.unwrap_or(0);
                if div_thick > 0 {
                    let div_color = p.divider_color.as_deref().unwrap_or("f5a524").trim_start_matches('#');
                    let div_y = if !swap { cam_h as i64 - (div_thick as i64 / 2) } else { game_h as i64 - (div_thick as i64 / 2) };
                    filter_complex.push_str(&format!(
                        ";[base]drawbox=x=0:y={}:w=1080:h={}:color=0x{}@1:t=fill[divided]",
                        div_y.max(0), div_thick, div_color
                    ));
                    current_tag = "divided".to_string();
                }
            }
            "blur" => {
                let raw_fg = clamp_box(p.blur_fg_box.unwrap_or(NormalizedBox { x: 0.08, y: 0.15, w: 0.84, h: 0.70 }));
                let fg = Self::apply_box_zoom(&raw_fg, p.blur_fg_zoom.unwrap_or(1.0));
                let fg_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", fg.w, fg.h, fg.x, fg.y);

                let bg_zoom = p.blur_bg_zoom.unwrap_or(1.25).clamp(1.0, 2.0);
                let blur_val = p.blur_intensity.unwrap_or(25).clamp(2, 60);
                let dim_pct = (p.blur_dimming.unwrap_or(40.0) / 100.0).clamp(0.0, 0.90);
                let dim_filter = if dim_pct > 0.05 {
                    format!(",drawbox=color=black@{:.2}:t=fill", dim_pct)
                } else {
                    String::new()
                };

                let mut fg_w = (1080.0 * p.blur_width_pct.unwrap_or(0.92).clamp(0.50, 1.0)).round() as u32;
                if !fg_w.is_multiple_of(2) { fg_w += 1; }
                let pos_y_pct = p.blur_pos_y.unwrap_or(0.25).clamp(0.02, 0.75);
                let fg_y = (1920.0 * pos_y_pct).round() as i64;

                filter_complex = format!(
                    "[0:v]split=2[bg][fg];\
                    [bg]scale=1080*{:.2}:1920*{:.2}:force_original_aspect_ratio=increase,crop=1080:1920,boxblur={}:5{},setsar=1[blurred];\
                    [fg]{},scale={}:-2,setsar=1[scaled];\
                    [blurred][scaled]overlay=(W-w)/2:{}[base]",
                    bg_zoom, bg_zoom, blur_val, dim_filter, fg_crop, fg_w, fg_y
                );
            }
            "single" => {
                let raw_s = clamp_box(p.single_box.unwrap_or(NormalizedBox { x: 0.35, y: 0.0, w: 0.30, h: 1.0 }));
                let s = Self::apply_box_zoom(&raw_s, p.single_zoom.unwrap_or(1.0));
                let single_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4},scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1", s.w, s.h, s.x, s.y);
                filter_complex = format!("[0:v]{}[base]", single_crop);
            }
            _ => {
                // crop_16_9
                let raw_b = clamp_box(p.box_16_9.unwrap_or(NormalizedBox { x: 0.10, y: 0.10, w: 0.80, h: 0.80 }));
                let b = Self::apply_box_zoom(&raw_b, p.single_zoom.unwrap_or(1.0));
                let box_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4},scale=1920:1080,setsar=1", b.w, b.h, b.x, b.y);
                filter_complex = format!("[0:v]{}[base]", box_crop);
            }
        }

        // Headline Banner (Hook Title at top)
        if let Some(h) = p.headline {
            if h.enabled && !h.text.trim().is_empty() {
                let safe_text = Self::escape_drawtext_value(&h.text);
                let font_size = if h.font_size > 0 { h.font_size } else { 38 };
                let y_pct = if h.position_y > 0.0 { h.position_y } else { 0.08 };
                let y_px = (1920.0 * y_pct) as u32;
                let bg_col = h.bg_color.trim_start_matches('#');
                let txt_col = h.text_color.trim_start_matches('#');
                let opacity = h.bg_opacity.clamp(0.0, 1.0);

                let draw = format!(
                    ";[{}]drawtext=text={}:expansion=none:fontcolor=0x{}:fontsize={}:box=1:boxcolor=0x{}@{:.2}:boxborderw=12:x=(w-text_w)/2:y={}[with_head]",
                    current_tag, safe_text, txt_col, font_size, bg_col, opacity, y_px
                );
                filter_complex.push_str(&draw);
                current_tag = "with_head".to_string();
            }
        }

        let (target_w, target_h) = if p.mode == "crop_16_9" { (1920, 1080) } else { (1080, 1920) };
        let mut temp_ass_file: Option<std::path::PathBuf> = None;

        // Subtitles Overlay (Dynamic AI Whisper ASS Karaoke or static fallback)
        if let Some(ass_path) = &p.subtitle_ass_path {
            if !ass_path.trim().is_empty() && std::path::Path::new(ass_path).exists() {
                let eff_ass = if let Ok(adapted) = Self::adapt_ass_for_resolution(ass_path, target_w, target_h) {
                    if adapted != *ass_path {
                        temp_ass_file = Some(adapted.clone());
                    }
                    adapted.to_string_lossy().to_string()
                } else {
                    ass_path.clone()
                };
                let escaped_ass = Self::escape_filter_path(&eff_ass);
                let fonts_opt = Self::resolve_fonts_dir()
                    .map(|f| format!(":fontsdir={}", f))
                    .unwrap_or_default();
                let draw = format!(";[{}]subtitles={}{}[with_sub]", current_tag, escaped_ass, fonts_opt);
                filter_complex.push_str(&draw);
                current_tag = "with_sub".to_string();
            }
        } else if let Some(sub) = p.subtitle_text {
            if !sub.trim().is_empty() {
                let safe_sub = Self::escape_drawtext_value(&sub);
                let sub_y = p.subtitle_y.unwrap_or(1400);
                let (font_col, border_col) = match p.subtitle_style.as_deref() {
                    Some("mrbeast") => ("0x00f0ff", "black"),
                    Some("minimal") => ("white", "black"),
                    Some("kick") => ("0x53fc18", "black"),
                    _ => ("0xffd700", "black"),
                };

                let draw = format!(
                    ";[{}]drawtext=text={}:expansion=none:fontcolor={}:fontsize=44:borderw=5:bordercolor={}:x=(w-text_w)/2:y={}[with_sub]",
                    current_tag, safe_sub, font_col, border_col, sub_y
                );
                filter_complex.push_str(&draw);
                current_tag = "with_sub".to_string();
            }
        }

        cmd.arg("-filter_complex")
            .arg(&filter_complex)
            .arg("-map")
            .arg(format!("[{}]", current_tag))
            .arg("-map")
            .arg("0:a?");

        let (_enc_name, enc_args) = self.detect_best_video_encoder().await;
        for arg in enc_args {
            cmd.arg(arg);
        }

        cmd.arg("-c:a")
            .arg("aac")
            .arg("-b:a")
            .arg("192k");
        let lower_pro_out = p.output_path.to_lowercase();
        if lower_pro_out.ends_with(".mp4") || lower_pro_out.ends_with(".mov") || lower_pro_out.ends_with(".m4v") {
            cmd.arg("-movflags").arg("+faststart");
        }
        cmd.arg("-progress")
            .arg("pipe:1")
            .arg(&p.output_path);

        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        if let Some(app) = app_handle {
            let _ = app.emit("pro-clip-progress", ProClipProgress {
                percent: 0.0,
                current_seconds: 0.0,
                total_seconds: duration,
                fps: 0.0,
                status: "Iniciando renderizado de Clip Pro...".to_string(),
            });
        }

        self.studio_cancelled.store(false, Ordering::SeqCst);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                if let Some(ref tmp) = temp_ass_file {
                    let _ = std::fs::remove_file(tmp);
                }
                return Err(anyhow!("No se pudo iniciar FFmpeg: {}", e));
            }
        };
        if let Some(pid) = child.id() {
            *self.active_studio_pid.lock() = Some(pid);
        }
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("Failed to capture stdout"))?;
        let stderr = child.stderr.take();

        let err_task = tokio::spawn(async move {
            let mut err_buf = Vec::new();
            if let Some(mut err_stream) = stderr {
                let _ = err_stream.read_to_end(&mut err_buf).await;
            }
            String::from_utf8_lossy(&err_buf).to_string()
        });

        let mut reader = tokio::io::BufReader::new(stdout).lines();
        let mut last_reported_pct = 0.0f64;
        let mut cur_fps = 0.0f64;
        let mut was_cancelled = false;

        loop {
            if self.studio_cancelled.load(Ordering::SeqCst) {
                was_cancelled = true;
                let _ = child.kill().await;
                break;
            }
            match tokio::time::timeout(std::time::Duration::from_millis(250), reader.next_line()).await {
                Ok(Ok(Some(line))) => {
                    let trimmed = line.trim();
                    if let Some(fps_str) = trimmed.strip_prefix("fps=") {
                        if let Ok(f) = fps_str.trim().parse::<f64>() {
                            cur_fps = f;
                        }
                    } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                        if let Ok(us) = us_str.trim().parse::<f64>() {
                            let cur_sec = (us / 1_000_000.0).max(0.0);
                            let pct = ((cur_sec / duration) * 100.0).clamp(0.0, 99.5);
                            if pct - last_reported_pct >= 0.5 || pct >= 99.0 {
                                last_reported_pct = pct;
                                if let Some(app) = app_handle {
                                    let _ = app.emit("pro-clip-progress", ProClipProgress {
                                        percent: pct,
                                        current_seconds: cur_sec.min(duration),
                                        total_seconds: duration,
                                        fps: cur_fps,
                                        status: format!("Exportando Clip Pro ({:.1}% • {:.1} fps)...", pct, cur_fps),
                                    });
                                }
                            }
                        }
                    } else if trimmed == "progress=end" {
                        break;
                    }
                }
                Ok(Ok(None)) | Ok(Err(_)) => break,
                Err(_) => continue,
            }
        }

        if self.studio_cancelled.load(Ordering::SeqCst) {
            was_cancelled = true;
            let _ = child.kill().await;
        }
        let status = child.wait().await?;
        *self.active_studio_pid.lock() = None;
        let err_output = err_task.await.unwrap_or_default();
        if let Some(ref tmp) = temp_ass_file {
            let _ = std::fs::remove_file(tmp);
        }

        if was_cancelled {
            let _ = std::fs::remove_file(&p.output_path);
            return Err(anyhow!("Exportación cancelada por el usuario"));
        }

        if !status.success() {
            let sample = err_output.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" ");
            return Err(anyhow!("FFmpeg falló al exportar el clip pro: {}", sample));
        }

        if let Some(app) = app_handle {
            let _ = app.emit("pro-clip-progress", ProClipProgress {
                percent: 100.0,
                current_seconds: duration,
                total_seconds: duration,
                fps: cur_fps,
                status: "¡Clip Pro exportado con éxito!".to_string(),
            });
        }

        Ok(())
    }

    /// Adapt ASS subtitle file PlayRes and positions to match target canvas dimensions (e.g. 16:9 vs 9:16)
    pub(crate) fn adapt_ass_for_resolution(ass_path: &str, target_w: u32, target_h: u32) -> Result<std::path::PathBuf> {
        let content = std::fs::read_to_string(ass_path)?;

        let mut orig_w = 1080f64;
        let mut orig_h = 1920f64;

        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("PlayResX:") {
                if let Some(val) = trimmed.strip_prefix("PlayResX:") {
                    if let Ok(v) = val.trim().parse::<f64>() {
                        if v > 0.0 { orig_w = v; }
                    }
                }
            } else if trimmed.starts_with("PlayResY:") {
                if let Some(val) = trimmed.strip_prefix("PlayResY:") {
                    if let Ok(v) = val.trim().parse::<f64>() {
                        if v > 0.0 { orig_h = v; }
                    }
                }
            }
        }

        // If dimensions already match target, return original path
        if (orig_w.round() as u32) == target_w && (orig_h.round() as u32) == target_h {
            return Ok(std::path::PathBuf::from(ass_path));
        }

        let scale_x = target_w as f64 / orig_w;
        let scale_y = target_h as f64 / orig_h;
        let font_scale = (scale_y * 1.12).clamp(0.40, 2.0);

        let re_pos = regex::Regex::new(r"\\pos\((\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\)")
            .map_err(|e| anyhow!("Regex error: {}", e))?;
        let re_org = regex::Regex::new(r"\\org\((\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\)")
            .map_err(|e| anyhow!("Regex error: {}", e))?;

        let mut new_lines = Vec::new();

        for line in content.lines() {
            let trimmed = line.trim();

            if trimmed.starts_with("PlayResX:") {
                new_lines.push(format!("PlayResX: {}", target_w));
                continue;
            }
            if trimmed.starts_with("PlayResY:") {
                new_lines.push(format!("PlayResY: {}", target_h));
                continue;
            }

            // Adjust Style definitions (Default and BoxBg font sizes & outline widths)
            if trimmed.starts_with("Style:") {
                let mut new_parts: Vec<String> = line.split(',').map(|s| s.to_string()).collect();
                if new_parts.len() >= 17 {
                    // Part 2 is Fontsize
                    if let Ok(fs) = new_parts[2].trim().parse::<f64>() {
                        new_parts[2] = format!("{}", (fs * font_scale).round() as u32);
                    }
                    // Part 16 is Outline width
                    if let Ok(ow) = new_parts[16].trim().parse::<f64>() {
                        new_parts[16] = format!("{:.1}", (ow * font_scale).max(1.5));
                    }
                    new_lines.push(new_parts.join(","));
                    continue;
                }
            }

            // Adjust position coordinates \pos(x, y)
            let mut modified_line = line.to_string();
            if modified_line.contains(r"\pos(") {
                modified_line = re_pos.replace_all(&modified_line, |caps: &regex::Captures| {
                    let x: f64 = caps[1].parse().unwrap_or(orig_w * 0.5);
                    let y: f64 = caps[2].parse().unwrap_or(orig_h * 0.8);
                    let new_x = (x * scale_x).round();
                    let new_y = (y * scale_y).round();
                    format!(r"\pos({},{})", new_x, new_y)
                }).to_string();
            }

            // Adjust animation origin coordinates \org(x, y)
            if modified_line.contains(r"\org(") {
                modified_line = re_org.replace_all(&modified_line, |caps: &regex::Captures| {
                    let x: f64 = caps[1].parse().unwrap_or(orig_w * 0.5);
                    let y: f64 = caps[2].parse().unwrap_or(orig_h * 0.8);
                    let new_x = (x * scale_x).round();
                    let new_y = (y * scale_y).round();
                    format!(r"\org({},{})", new_x, new_y)
                }).to_string();
            }

            // If line contains vector drawing {\p1}...{\p0}, scale the drawing offsets
            if modified_line.contains(r"{\p1}") && modified_line.contains(r"{\p0}") {
                if let (Some(p1_idx), Some(p0_idx)) = (modified_line.find(r"{\p1}"), modified_line.find(r"{\p0}")) {
                    if p0_idx > p1_idx + 5 {
                        let prefix = &modified_line[..p1_idx + 5];
                        let vec_body = &modified_line[p1_idx + 5..p0_idx];
                        let suffix = &modified_line[p0_idx..];

                        let mut scaled_tokens = Vec::new();
                        for token in vec_body.split_whitespace() {
                            if let Ok(val) = token.parse::<f64>() {
                                scaled_tokens.push(format!("{:.1}", val * font_scale));
                            } else {
                                scaled_tokens.push(token.to_string());
                            }
                        }
                        modified_line = format!("{}{}{}", prefix, scaled_tokens.join(" "), suffix);
                    }
                }
            }

            new_lines.push(modified_line);
        }

        let temp_dir = std::env::temp_dir();
        let temp_path = temp_dir.join(format!(
            "twik_adapted_{}x{}_{}.ass",
            target_w,
            target_h,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));

        std::fs::write(&temp_path, new_lines.join("\n"))?;
        Ok(temp_path)
    }
}

