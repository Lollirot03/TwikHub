use super::*;
use anyhow::{anyhow, Result};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::process::{Child, ChildStdin, Command};

impl FfmpegEngine {
    /// Spawns FFmpeg configured to receive raw video chunks (MPEG-TS or fMP4) through stdin pipe
    /// and remux directly to an MP4/M4A file using fragmented MP4 keyframe indexing in memory.
    pub fn spawn_hls_muxer(
        &self,
        output_path: &str,
        _crop_start: Option<f64>,
        _crop_end: Option<f64>,
        audio_only: bool,
        is_fmp4_input: bool,
    ) -> Result<(Child, ChildStdin)> {
        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error");

        // Flags para el stream pipe:0:
        // -fflags +discardcorrupt descarta paquetes dañados sin regenerar DTS erróneos (+genpts puede invertir/duplicar DTS con B-frames).
        // Solo aplicamos -avoid_negative_ts make_zero en contenedores TS/MKV donde no existe el átomo edit-list (elst) de MP4/MOV;
        // en MP4/MOV make_zero desplaza los B-frames a PTS > 0 creando frames negros vacíos (media_time = -1) al inicio.
        let lower_out = output_path.to_lowercase();
        let is_mp4_or_mov_mux = !audio_only
            && (is_fmp4_input
                || lower_out.ends_with(".mp4")
                || lower_out.ends_with(".m4v")
                || lower_out.ends_with(".mov"));
        cmd.arg("-fflags").arg("+discardcorrupt");
        if !is_mp4_or_mov_mux {
            cmd.arg("-avoid_negative_ts").arg("make_zero");
        }
        cmd.arg("-i").arg("pipe:0");

        if audio_only {
            let lower = output_path.to_lowercase();
            if lower.ends_with(".mp3") {
                cmd.arg("-vn").arg("-c:a").arg("libmp3lame").arg("-b:a").arg("320k");
            } else if lower.ends_with(".aac") || lower.ends_with(".m4a") {
                cmd.arg("-vn").arg("-c:a").arg("aac").arg("-b:a").arg("256k");
            } else {
                cmd.arg("-vn").arg("-c:a").arg("copy");
            }
        } else {
            cmd.arg("-c").arg("copy");
            let lower = output_path.to_lowercase();
            if lower.ends_with(".ts") {
                // Captura nativa en MPEG-TS sin muxdelay artificial (evita el desfase de 1.4s por defecto de FFmpeg)
                cmd.arg("-muxdelay")
                    .arg("0")
                    .arg("-muxpreload")
                    .arg("0")
                    .arg("-f")
                    .arg("mpegts");
            } else if lower.ends_with(".mp4") || lower.ends_with(".m4v") || lower.ends_with(".mov") {
                // Solo convertir cabeceras ADTS->ASC cuando la entrada es MPEG-TS (los fragmentos fMP4 ya vienen en ASC)
                if !is_fmp4_input {
                    cmd.arg("-bsf:a").arg("aac_adtstoasc");
                }
                // Fragmented MP4 (+frag_keyframe+empty_moov+default_base_moof):
                // Escribe átomos de índice en cada keyframe, permitiendo streaming directo por pipe
                // sin requerir segunda pasada (evita fallos de pipe y archivos corruptos al detenerse).
                cmd.arg("-movflags").arg("+frag_keyframe+empty_moov+default_base_moof");
            }
        }

        if let Some(parent) = std::path::Path::new(output_path).parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        cmd.arg(output_path);

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("No se pudo abrir el stream stdin para FFmpeg"))?;

        Ok((child, stdin))
    }

    /// Parses video start time, audio start time, and total duration from `ffmpeg -i` stderr.
    pub async fn probe_stream_start_times(&self, input_path: &str) -> (Option<f64>, Option<f64>, f64) {
        let mut cmd = self.create_command();
        cmd.arg("-hide_banner")
            .arg("-analyzeduration")
            .arg("10M")
            .arg("-probesize")
            .arg("10M");
        if input_path.to_lowercase().ends_with(".concat.txt") {
            cmd.arg("-f").arg("concat").arg("-safe").arg("0");
        }
        cmd.arg("-i").arg(input_path);
        let Ok(out) = cmd.output().await else {
            return (None, None, 0.0);
        };
        let text = String::from_utf8_lossy(&out.stderr);
        let mut duration_secs = 0.0;
        let mut video_start: Option<f64> = None;
        let mut audio_start: Option<f64> = None;

        let parse_start = |line: &str| -> Option<f64> {
            let idx = line.find("start ")?;
            let rest = &line[idx + 6..];
            let token = rest
                .split(|c: char| c.is_whitespace() || c == ',')
                .next()?;
            token.parse::<f64>().ok()
        };

        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("Duration:") {
                if let Some(rest) = trimmed.strip_prefix("Duration:") {
                    if let Some(time_part) = rest.split(',').next() {
                        let parts: Vec<&str> = time_part.trim().split(':').collect();
                        if parts.len() == 3 {
                            let h: f64 = parts[0].parse().unwrap_or(0.0);
                            let m: f64 = parts[1].parse().unwrap_or(0.0);
                            let s: f64 = parts[2].parse().unwrap_or(0.0);
                            duration_secs = h * 3600.0 + m * 60.0 + s;
                        }
                    }
                }
            } else if trimmed.starts_with("Stream #") && trimmed.contains("Video:") {
                if video_start.is_none() {
                    video_start = Some(parse_start(trimmed).unwrap_or(0.0));
                }
            } else if trimmed.starts_with("Stream #") && trimmed.contains("Audio:")
                && audio_start.is_none() {
                    audio_start = Some(parse_start(trimmed).unwrap_or(0.0));
                }
        }

        (video_start, audio_start, duration_secs)
    }

    /// Builds an audio filtergraph that aligns audio start to frame 0 of the video stream
    /// without relying on `-avoid_negative_ts make_zero` (which creates blank `elst` frames on B-frame H.264).
    pub fn build_audio_sync_filter(video_start: Option<f64>, audio_start: Option<f64>) -> String {
        if let (Some(vs), Some(as_)) = (video_start, audio_start) {
            let delta = vs - as_;
            if delta > 0.005 {
                return format!(
                    "asetpts=PTS-STARTPTS,atrim=start={:.6},asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0",
                    delta
                );
            } else if delta < -0.005 {
                let delay_ms = ((-delta) * 1000.0).round() as u64;
                if delay_ms > 0 {
                    return format!(
                        "asetpts=PTS-STARTPTS,adelay={}:all=1,aresample=async=1:first_pts=0",
                        delay_ms
                    );
                }
            }
        }
        "aresample=async=1:first_pts=0".to_string()
    }

    /// Finalizes a captured stream/video file into a fast-opening standard container
    /// (`+faststart` for MP4/MOV, optional 16/24-bit uncompressed PCM audio for DaVinci Resolve,
    /// zero empty-edit `elst` alignment, and optional stable CFR + audio resample sync).
    pub async fn finalize_container(
        &self,
        input_path: &str,
        output_path: &str,
        output_format: &str,
        stable_sync: bool,
    ) -> Result<()> {
        self.finalize_container_with_progress(
            input_path,
            output_path,
            output_format,
            stable_sync,
            0.0,
            None,
            |_, _, _| {},
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn finalize_container_with_progress<F>(
        &self,
        input_path: &str,
        output_path: &str,
        output_format: &str,
        stable_sync: bool,
        known_duration_sec: f64,
        cancel_token: Option<&AtomicBool>,
        mut on_progress: F,
    ) -> Result<()>
    where
        F: FnMut(f64, f64, String) + Send,
    {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

        let fmt = output_format.trim().to_lowercase();
        let in_place = input_path.eq_ignore_ascii_case(output_path);
        let target_path = if in_place {
            format!("{}.final_tmp", output_path)
        } else {
            output_path.to_string()
        };

        if let Some(parent) = std::path::Path::new(&target_path).parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let (video_start_opt, audio_start_opt, probed_dur) =
            self.probe_stream_start_times(input_path).await;
        let total_dur = if probed_dur > 0.1 {
            probed_dur
        } else {
            known_duration_sec.max(0.0)
        };
        let has_audio = audio_start_opt.is_some();

        let lower_in = input_path.to_lowercase();
        let is_concat_input = lower_in.ends_with(".concat.txt");
        let is_ts_input = is_concat_input
            || lower_in.ends_with(".ts")
            || lower_in.ends_with(".mts")
            || lower_in.ends_with(".m2ts");

        // Omit +faststart on files > 4 GB to avoid a full second-pass disk rewrite on long recordings
        const FASTSTART_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;
        let input_size_bytes: u64 = if is_concat_input {
            let parent = std::path::Path::new(input_path)
                .parent()
                .unwrap_or_else(|| std::path::Path::new("."));
            if let Ok(manifest_txt) = tokio::fs::read_to_string(input_path).await {
                manifest_txt
                    .lines()
                    .filter_map(|l| l.trim().strip_prefix("file '").and_then(|r| r.strip_suffix('\'')))
                    .map(|rel| std::fs::metadata(parent.join(rel)).map(|m| m.len()).unwrap_or(0))
                    .sum()
            } else {
                0
            }
        } else {
            tokio::fs::metadata(input_path).await.map(|m| m.len()).unwrap_or(0)
        };
        let use_faststart = input_size_bytes <= FASTSTART_MAX_BYTES;

        let lower_out = output_path.to_lowercase();
        let is_mp4_or_mov_out = matches!(fmt.as_str(), "mp4" | "mov" | "mov_pcm" | "mov_pcm24")
            || (fmt.is_empty()
                && (lower_out.ends_with(".mp4")
                    || lower_out.ends_with(".mov")
                    || lower_out.ends_with(".m4v")))
            || (!matches!(fmt.as_str(), "mkv" | "ts")
                && (lower_out.ends_with(".mp4")
                    || lower_out.ends_with(".mov")
                    || lower_out.ends_with(".m4v")));

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-threads")
            .arg("0")
            .arg("-analyzeduration")
            .arg("10M")
            .arg("-probesize")
            .arg("10M");

        let audio_filter = Self::build_audio_sync_filter(video_start_opt, audio_start_opt);

        // Omitimos +genpts porque altera los DTS negativos de H.264 con B-frames y produce start_time > 0 / elst(-1).
        // En entradas TS/concat conservamos +discardcorrupt para descartar paquetes rotos limpiamente.
        if stable_sync || is_ts_input {
            cmd.arg("-fflags").arg("+discardcorrupt");
        }
        if is_concat_input {
            cmd.arg("-f").arg("concat").arg("-safe").arg("0");
        }
        cmd.arg("-i").arg(input_path);

        if has_audio {
            cmd.arg("-map").arg("0:v:0").arg("-map").arg("0:a:0");
        } else {
            cmd.arg("-map").arg("0:v:0").arg("-map").arg("0:a?");
        }

        if stable_sync {
            let (_, enc_args) = self.detect_best_video_encoder().await;
            for arg in enc_args {
                cmd.arg(arg);
            }
            cmd.arg("-fps_mode").arg("cfr");
            if has_audio {
                cmd.arg("-af").arg(&audio_filter);
                if fmt == "mov_pcm24" {
                    cmd.arg("-c:a").arg("pcm_s24le").arg("-ar").arg("48000").arg("-ac").arg("2");
                } else if fmt == "mov_pcm" {
                    cmd.arg("-c:a").arg("pcm_s16le").arg("-ar").arg("48000").arg("-ac").arg("2");
                } else {
                    cmd.arg("-c:a").arg("aac").arg("-b:a").arg("256k").arg("-ar").arg("48000");
                }
            }
            if !is_mp4_or_mov_out {
                cmd.arg("-avoid_negative_ts").arg("make_zero");
            }
        } else {
            cmd.arg("-c:v").arg("copy");
            // Si la fuente es MPEG-TS o tiene un start_time > 5ms (p.ej. captura en vivo/recorte mid-stream),
            // restamos STARTPTS a video (PTS y DTS) para empezar exactamente en PTS 0.000s sin crear edit-list vacío (-1).
            let video_needs_shift = is_ts_input || video_start_opt.unwrap_or(0.0) > 0.005;
            if video_needs_shift {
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
                    let audio_needs_shift = is_ts_input || audio_start_opt.unwrap_or(0.0) > 0.005;
                    if is_ts_input && matches!(fmt.as_str(), "mp4" | "mov") {
                        cmd.arg("-bsf:a")
                            .arg("aac_adtstoasc,setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS");
                    } else if audio_needs_shift && is_mp4_or_mov_out {
                        cmd.arg("-bsf:a").arg("setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS");
                    }
                }
            }
            if !is_mp4_or_mov_out {
                cmd.arg("-avoid_negative_ts").arg("make_zero");
            }
        }

        match fmt.as_str() {
            "mp4" | "mov" | "mov_pcm" | "mov_pcm24" => {
                if use_faststart {
                    cmd.arg("-movflags").arg("+faststart");
                }
                if fmt == "mov" || fmt == "mov_pcm" || fmt == "mov_pcm24" {
                    cmd.arg("-f").arg("mov");
                } else {
                    cmd.arg("-f").arg("mp4");
                }
            }
            "mkv" => {
                cmd.arg("-f").arg("matroska");
            }
            "ts" => {
                cmd.arg("-f").arg("mpegts");
            }
            _ => {
                if lower_out.ends_with(".mov") {
                    if use_faststart {
                        cmd.arg("-movflags").arg("+faststart");
                    }
                    cmd.arg("-f").arg("mov");
                } else if lower_out.ends_with(".mkv") {
                    cmd.arg("-f").arg("matroska");
                } else if lower_out.ends_with(".ts") {
                    cmd.arg("-f").arg("mpegts");
                } else if lower_out.ends_with(".webm") {
                    cmd.arg("-f").arg("webm");
                } else {
                    if use_faststart {
                        cmd.arg("-movflags").arg("+faststart");
                    }
                    cmd.arg("-f").arg("mp4");
                }
            }
        }

        cmd.arg("-progress")
            .arg("pipe:1")
            .arg("-nostats")
            .arg(&target_path);

        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("No se pudo leer progreso de FFmpeg"))?;
        let stderr = child.stderr.take();

        let err_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(mut stream) = stderr {
                let _ = stream.read_to_end(&mut buf).await;
            }
            String::from_utf8_lossy(&buf).trim().to_string()
        });

        let mut reader = BufReader::new(stdout).lines();
        let mut cur_speed = String::new();
        let mut last_emit = std::time::Instant::now();

        loop {
            if let Some(tok) = cancel_token {
                if tok.load(Ordering::Relaxed) {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    let _ = tokio::fs::remove_file(&target_path).await;
                    return Err(anyhow!("Conversión cancelada por el usuario"));
                }
            }

            match tokio::time::timeout(std::time::Duration::from_millis(150), reader.next_line()).await {
                Ok(Ok(Some(line))) => {
                    let trimmed = line.trim();
                    if let Some(val) = trimmed.strip_prefix("speed=") {
                        let s = val.trim();
                        if !s.is_empty() && s != "N/A" {
                            cur_speed = s.to_string();
                        }
                    } else if let Some(val) = trimmed.strip_prefix("out_time_us=") {
                        if let Ok(us) = val.trim().parse::<f64>() {
                            let cur_sec = (us / 1_000_000.0).max(0.0);
                            if last_emit.elapsed() >= std::time::Duration::from_millis(220) {
                                let pct = if total_dur > 0.1 {
                                    (cur_sec / total_dur * 100.0).clamp(0.0, 99.9)
                                } else {
                                    0.0
                                };
                                on_progress(pct, cur_sec, cur_speed.clone());
                                last_emit = std::time::Instant::now();
                            }
                        }
                    } else if trimmed == "progress=end" {
                        break;
                    }
                }
                Ok(Ok(None)) => break,
                Ok(Err(_)) => break,
                Err(_) => continue,
            }
        }

        let status = child.wait().await?;
        let err_detail = err_task.await.unwrap_or_default();

        if !status.success() {
            let _ = tokio::fs::remove_file(&target_path).await;
            return Err(anyhow!(
                "FFmpeg falló al finalizar el contenedor ({}){}",
                fmt,
                if err_detail.is_empty() {
                    String::new()
                } else {
                    format!(": {}", err_detail)
                }
            ));
        }

        let meta = tokio::fs::metadata(&target_path).await;
        if meta.map(|m| m.len()).unwrap_or(0) == 0 {
            let _ = tokio::fs::remove_file(&target_path).await;
            return Err(anyhow!("El archivo finalizado quedó vacío"));
        }

        if in_place {
            tokio::fs::rename(&target_path, output_path).await?;
        }

        Ok(())
    }

    /// Lossless cut for local files using keyframes (-c copy)
    pub async fn lossless_cut(
        &self,
        input: &str,
        output: &str,
        start_seconds: f64,
        end_seconds: f64,
    ) -> Result<()> {
        if end_seconds <= start_seconds {
            return Err(anyhow!(
                "El intervalo de corte no es válido ({:.2}s - {:.2}s)",
                start_seconds,
                end_seconds
            ));
        }
        let duration_seconds = end_seconds - start_seconds;
        let mut cmd = self.create_command();
        cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");
        if start_seconds > 0.0 {
            cmd.arg("-ss").arg(format!("{:.3}", start_seconds));
        }
        cmd.arg("-i")
            .arg(input)
            .arg("-t")
            .arg(format!("{:.3}", duration_seconds));
        let lower_out = output.to_lowercase();
        let is_mp4_or_mov =
            lower_out.ends_with(".mp4") || lower_out.ends_with(".mov") || lower_out.ends_with(".m4v");
        cmd.arg("-map")
            .arg("0:v:0")
            .arg("-map")
            .arg("0:a?")
            .arg("-c")
            .arg("copy");
        if is_mp4_or_mov {
            cmd.arg("-movflags").arg("+faststart");
        } else {
            cmd.arg("-avoid_negative_ts").arg("make_zero");
        }
        cmd.arg(output);

        let out = cmd.output().await?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(anyhow!("FFmpeg falló al realizar el corte sin pérdida: {}", err.trim()));
        }
        Ok(())
    }

    /// Exports vertical 9:16 (1080x1920) for TikTok, YouTube Shorts and Instagram Reels
    pub async fn export_vertical_9_16(
        &self,
        input: &str,
        output: &str,
        start_seconds: f64,
        end_seconds: f64,
        split_screen: bool,
    ) -> Result<()> {
        if end_seconds <= start_seconds {
            return Err(anyhow!(
                "El intervalo de exportación 9:16 no es válido ({:.2}s - {:.2}s)",
                start_seconds,
                end_seconds
            ));
        }
        let duration_seconds = end_seconds - start_seconds;
        let mut cmd = self.create_command();
        cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");
        if start_seconds > 0.0 {
            cmd.arg("-ss").arg(format!("{:.3}", start_seconds));
        }
        cmd.arg("-i")
            .arg(input)
            .arg("-t")
            .arg(format!("{:.3}", duration_seconds));

        if split_screen {
            let filter = "[0:v]split=2[cam][game];\
                [cam]crop=w=iw/3:h=ih/3:x=iw*2/3:y=0,scale=1080:720[top];\
                [game]crop=w=iw:h=ih:x=0:y=0,scale=1080:1200[bottom];\
                [top][bottom]vstack=inputs=2[v]";
            cmd.arg("-filter_complex").arg(filter).arg("-map").arg("[v]").arg("-map").arg("0:a?");
        } else {
            let filter = "[0:v]split=2[bg][fg];\
                [bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:20[blurred];\
                [fg]scale=1080:-1[sharp];\
                [blurred][sharp]overlay=(W-w)/2:(H-h)/2[v]";
            cmd.arg("-filter_complex").arg(filter).arg("-map").arg("[v]").arg("-map").arg("0:a?");
        }

        let (_enc_name, enc_args) = self.detect_best_video_encoder().await;
        for arg in enc_args {
            cmd.arg(arg);
        }

        cmd.arg("-c:a")
            .arg("aac")
            .arg("-b:a")
            .arg("192k")
            .arg("-movflags")
            .arg("+faststart")
            .arg(output);

        let status = cmd.status().await?;
        if !status.success() {
            return Err(anyhow!("FFmpeg falló al generar el formato vertical 9:16"));
        }
        Ok(())
    }

    /// Superimposes (burn-in) subtitle chat over video
    pub async fn burn_chat_subtitles(&self, input: &str, subtitle_path: &str, output: &str) -> Result<()> {
        let sub_escaped = Self::escape_filter_path(subtitle_path);
        let vf = format!("subtitles={}", sub_escaped);

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-i")
            .arg(input)
            .arg("-vf")
            .arg(vf)
            .arg("-c:a")
            .arg("copy")
            .arg(output);

        let status = cmd.status().await?;
        if !status.success() {
            return Err(anyhow!("FFmpeg falló al incrustar el chat en el vídeo"));
        }
        Ok(())
    }

    /// Extracts audio track from video file, transcoding automatically when the container requires it (e.g. PCM MOV -> MP3/AAC/M4A)
    pub async fn extract_audio(&self, input: &str, output: &str) -> Result<()> {
        let lower_out = output.to_lowercase();
        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-i")
            .arg(input)
            .arg("-vn");

        if lower_out.ends_with(".mp3") {
            cmd.arg("-c:a").arg("libmp3lame").arg("-b:a").arg("320k");
        } else if lower_out.ends_with(".aac") || lower_out.ends_with(".m4a") {
            cmd.arg("-c:a").arg("aac").arg("-b:a").arg("256k").arg("-ar").arg("48000");
        } else if lower_out.ends_with(".wav") {
            cmd.arg("-c:a").arg("pcm_s16le");
        } else if lower_out.ends_with(".flac") {
            cmd.arg("-c:a").arg("flac");
        } else if lower_out.ends_with(".ogg") || lower_out.ends_with(".opus") {
            cmd.arg("-c:a").arg("libopus").arg("-b:a").arg("192k");
        } else {
            cmd.arg("-c:a").arg("copy");
        }

        cmd.arg(output);

        let out = cmd.output().await?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(anyhow!("FFmpeg falló al extraer el audio: {}", err.trim()));
        }
        Ok(())
    }

    pub fn resolve_video_path(&self, input: &str) -> String {
        let p = std::path::Path::new(input);
        if p.exists() {
            return input.to_string();
        }
        for ext in &["mp4", "mkv", "ts", "mov", "avi", "webm", "m4v"] {
            let with_ext = format!("{}.{}", input, ext);
            if std::path::Path::new(&with_ext).exists() {
                return with_ext;
            }
        }
        if let (Some(parent), Some(file_prefix)) = (p.parent(), p.file_name()) {
            if let Ok(entries) = std::fs::read_dir(parent) {
                let prefix_lower = file_prefix.to_string_lossy().to_lowercase();
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.to_lowercase().starts_with(&prefix_lower) {
                        return entry.path().to_string_lossy().to_string();
                    }
                }
            }
        }
        input.to_string()
    }

    /// Fetches video duration, resolution and fps using FFmpeg
    pub async fn get_video_metadata(&self, input: &str) -> Result<VideoMetadata> {
        let resolved = self.resolve_video_path(input);
        let mut cmd = self.create_command();
        cmd.arg("-i").arg(&resolved);

        let output = cmd.output().await?;
        let stderr = String::from_utf8_lossy(&output.stderr);

        Ok(Self::parse_video_metadata_from_stderr(&stderr, resolved))
    }

    pub(super) fn parse_video_metadata_from_stderr(stderr: &str, resolved: String) -> VideoMetadata {
        let mut duration_seconds = 0.0;
        let mut width = 1920;
        let mut height = 1080;
        let mut fps = 60.0;

        // Parse Duration: 00:01:23.45
        if let Some(pos) = stderr.find("Duration: ") {
            let dur_str = &stderr[pos + 10..];
            if let Some(end) = dur_str.find(',') {
                let parts: Vec<&str> = dur_str[..end].trim().split(':').collect();
                if parts.len() == 3 {
                    let h: f64 = parts[0].parse().unwrap_or(0.0);
                    let m: f64 = parts[1].parse().unwrap_or(0.0);
                    let s: f64 = parts[2].parse().unwrap_or(0.0);
                    duration_seconds = h * 3600.0 + m * 60.0 + s;
                }
            }
        }

        // Parse resolution like 1920x1080 strictly on Stream #...Video: lines (ignoring filenames)
        let re_res = regex::Regex::new(r"\b(\d{2,5})x(\d{2,5})\b").ok();
        if let Some(re) = re_res {
            for line in stderr.lines() {
                let trimmed = line.trim();
                if !(trimmed.starts_with("Stream #") && trimmed.contains("Video:")) {
                    continue;
                }
                for cap in re.captures_iter(trimmed) {
                    if let (Some(w), Some(h)) = (cap.get(1), cap.get(2)) {
                        let pw: u32 = w.as_str().parse().unwrap_or(0);
                        let ph: u32 = h.as_str().parse().unwrap_or(0);
                        if pw >= 8 && ph >= 8 {
                            width = pw;
                            height = ph;
                            break;
                        }
                    }
                }
                break;
            }
        }

        // Parse fps
        let re_fps = regex::Regex::new(r"(\d+(?:\.\d+)?)\s*fps").ok();
        if let Some(re) = re_fps {
            if let Some(cap) = re.captures(stderr) {
                if let Some(f) = cap.get(1) {
                    fps = f.as_str().parse().unwrap_or(60.0);
                }
            }
        }

        VideoMetadata {
            duration_seconds,
            width,
            height,
            fps,
            resolved_path: resolved,
        }
    }

    /// Extracts video frame at specific timestamp as base64 JPEG
    pub async fn extract_video_frame(&self, input: &str, time_seconds: f64) -> Result<String> {
        let resolved = self.resolve_video_path(input);
        let mut cmd = self.create_command();
        cmd.arg("-ss")
            .arg(format!("{:.3}", time_seconds))
            .arg("-i")
            .arg(&resolved)
            .arg("-vframes")
            .arg("1")
            .arg("-q:v")
            .arg("2")
            .arg("-f")
            .arg("image2pipe")
            .arg("-vcodec")
            .arg("mjpeg")
            .arg("pipe:1");

        let output = cmd.output().await?;
        if output.stdout.is_empty() {
            return Err(anyhow!("No se pudo extraer el fotograma del vídeo"));
        }

        let b64 = base64_encode(&output.stdout);
        Ok(format!("data:image/jpeg;base64,{}", b64))
    }

    fn thumbnail_cache_path(resolved: &str, ts: f64) -> Option<PathBuf> {
        let meta = std::fs::metadata(resolved).ok()?;
        let size = meta.len();
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let key_input = format!("{}|{}|{}|{:.2}", resolved, size, mtime, ts);
        let mut hash: u64 = 0xcbf29ce484222325;
        for b in key_input.as_bytes() {
            hash ^= *b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        let cache_dir = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("TwikHub")
            .join("thumb_cache");
        let _ = std::fs::create_dir_all(&cache_dir);
        Some(cache_dir.join(format!("{:016x}.jpg", hash)))
    }

    fn is_valid_jpeg_bytes(bytes: &[u8]) -> bool {
        bytes.len() >= 4
            && bytes[0] == 0xFF
            && bytes[1] == 0xD8
            && bytes[bytes.len() - 2] == 0xFF
            && bytes[bytes.len() - 1] == 0xD9
    }

    fn prune_thumb_cache(cache_dir: &Path, max_entries: usize) {
        let Ok(entries) = std::fs::read_dir(cache_dir) else {
            return;
        };
        let mut files: Vec<(PathBuf, std::time::SystemTime)> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.extension().and_then(|s| s.to_str()) != Some("jpg") {
                    return None;
                }
                let mtime = e
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .unwrap_or(std::time::UNIX_EPOCH);
                Some((p, mtime))
            })
            .collect();
        if files.len() <= max_entries {
            return;
        }
        files.sort_by_key(|(_, mtime)| *mtime);
        let to_remove = files.len() - max_entries;
        for (old_path, _) in files.into_iter().take(to_remove) {
            let _ = std::fs::remove_file(old_path);
        }
    }

    /// Extracts video thumbnail at specified timestamp or 10% of duration, scaled for quick preview (cached atomically on disk)
    pub async fn extract_video_thumbnail(&self, input: &str, time_seconds: Option<f64>) -> Result<String> {
        let ts = time_seconds.unwrap_or(5.0);
        let resolved = self.resolve_video_path(input);
        let cache_file = Self::thumbnail_cache_path(&resolved, ts);
        if let Some(ref cf) = cache_file {
            if let Ok(cached_bytes) = tokio::fs::read(cf).await {
                if Self::is_valid_jpeg_bytes(&cached_bytes) {
                    return Ok(format!("data:image/jpeg;base64,{}", base64_encode(&cached_bytes)));
                }
                // Corrupt or truncated cache entry: remove it so it gets regenerated
                let _ = tokio::fs::remove_file(cf).await;
            }
        }
        let mut cmd = self.create_command();
        cmd.arg("-ss")
            .arg(format!("{:.3}", ts))
            .arg("-i")
            .arg(&resolved)
            .arg("-vf")
            .arg("scale=320:-1")
            .arg("-vframes")
            .arg("1")
            .arg("-q:v")
            .arg("4")
            .arg("-f")
            .arg("image2pipe")
            .arg("-vcodec")
            .arg("mjpeg")
            .arg("pipe:1");

        let mut output = cmd.output().await?;
        if output.stdout.is_empty() && ts > 0.5 {
            // Fallback for short clips / videos shorter than requested timestamp
            let mut fallback_cmd = self.create_command();
            fallback_cmd.arg("-ss")
                .arg("0.5")
                .arg("-i")
                .arg(&resolved)
                .arg("-vf")
                .arg("scale=320:-1")
                .arg("-vframes")
                .arg("1")
                .arg("-q:v")
                .arg("4")
                .arg("-f")
                .arg("image2pipe")
                .arg("-vcodec")
                .arg("mjpeg")
                .arg("pipe:1");
            output = fallback_cmd.output().await?;

            if output.stdout.is_empty() {
                let mut zero_cmd = self.create_command();
                zero_cmd.arg("-ss")
                    .arg("0.0")
                    .arg("-i")
                    .arg(&resolved)
                    .arg("-vf")
                    .arg("scale=320:-1")
                    .arg("-vframes")
                    .arg("1")
                    .arg("-q:v")
                    .arg("4")
                    .arg("-f")
                    .arg("image2pipe")
                    .arg("-vcodec")
                    .arg("mjpeg")
                    .arg("pipe:1");
                output = zero_cmd.output().await?;
            }
        }

        if output.stdout.is_empty() {
            return Err(anyhow!("No se pudo extraer la miniatura del vídeo"));
        }

        if let Some(ref cf) = cache_file {
            if Self::is_valid_jpeg_bytes(&output.stdout) {
                let tmp_path = cf.with_extension("jpg.tmp");
                if tokio::fs::write(&tmp_path, &output.stdout).await.is_ok() {
                    if tokio::fs::rename(&tmp_path, cf).await.is_err() {
                        let _ = tokio::fs::remove_file(&tmp_path).await;
                    } else if let Some(parent) = cf.parent() {
                        Self::prune_thumb_cache(parent, 500);
                    }
                }
            }
        }
        let b64 = base64_encode(&output.stdout);
        Ok(format!("data:image/jpeg;base64,{}", b64))
    }

    /// Generates a filmstrip of multiple evenly-spaced preview thumbnails across video duration
    pub async fn generate_filmstrip(&self, input: &str, count: usize, duration: f64) -> Result<Vec<FilmstripFrame>> {
        let count = count.clamp(2, 16);
        let duration = if duration <= 0.0 {
            let meta = self.get_video_metadata(input).await.unwrap_or(VideoMetadata {
                duration_seconds: 60.0,
                width: 1920,
                height: 1080,
                fps: 30.0,
                resolved_path: input.to_string(),
            });
            meta.duration_seconds
        } else {
            duration
        };

        if duration <= 0.5 {
            return Ok(Vec::new());
        }

        let step = duration / (count as f64);
        let semaphore = Arc::new(tokio::sync::Semaphore::new(4));
        let mut tasks = Vec::new();

        for i in 0..count {
            let ts = (i as f64 * step).min(duration - 0.1).max(0.05);
            let binary = self.binary_path.clone();
            let resolved = self.resolve_video_path(input);
            let sem = semaphore.clone();

            tasks.push(tokio::spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let mut cmd = Command::new(&binary);
                #[cfg(windows)]
                cmd.creation_flags(CREATE_NO_WINDOW);
                cmd.arg("-ss")
                    .arg(format!("{:.3}", ts))
                    .arg("-i")
                    .arg(&resolved)
                    .arg("-vf")
                    .arg("scale=160:90")
                    .arg("-vframes")
                    .arg("1")
                    .arg("-q:v")
                    .arg("5")
                    .arg("-f")
                    .arg("image2pipe")
                    .arg("-vcodec")
                    .arg("mjpeg")
                    .arg("pipe:1");

                if let Ok(output) = cmd.output().await {
                    if !output.stdout.is_empty() {
                        let b64 = base64_encode(&output.stdout);
                        return Some(FilmstripFrame {
                            timestamp: ts,
                            data_url: format!("data:image/jpeg;base64,{}", b64),
                        });
                    }
                }
                None
            }));
        }

        let mut frames = Vec::new();
        for task in tasks {
            if let Ok(Some(f)) = task.await {
                frames.push(f);
            }
        }

        // Sort by timestamp
        frames.sort_by(|a, b| a.timestamp.partial_cmp(&b.timestamp).unwrap_or(std::cmp::Ordering::Equal));
        Ok(frames)
    }

    pub async fn verify_media_integrity(&self, input_path: &str) -> Result<MediaIntegrityResult> {
        let resolved = self.resolve_video_path(input_path);
        let size = tokio::fs::metadata(&resolved)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if size == 0 {
            return Ok(MediaIntegrityResult {
                valid: false,
                file_size_bytes: 0,
                duration_seconds: 0.0,
                width: 0,
                height: 0,
                message: "El archivo no existe o está vacío (0 bytes).".to_string(),
            });
        }
        match self.get_video_metadata(&resolved).await {
            Ok(meta) => {
                let valid = meta.duration_seconds > 0.1 && (meta.width > 0 || meta.height > 0 || size > 1024);
                let message = if valid {
                    format!(
                        "Archivo íntegro ({}x{}, {:.1}s, {:.1} fps).",
                        meta.width, meta.height, meta.duration_seconds, meta.fps
                    )
                } else {
                    "El archivo no contiene pistas multimedia válidas o tiene duración 0.".to_string()
                };
                Ok(MediaIntegrityResult {
                    valid,
                    file_size_bytes: size,
                    duration_seconds: meta.duration_seconds,
                    width: meta.width,
                    height: meta.height,
                    message,
                })
            }
            Err(e) => Ok(MediaIntegrityResult {
                valid: false,
                file_size_bytes: size,
                duration_seconds: 0.0,
                width: 0,
                height: 0,
                message: format!("Archivo dañado o ilegible: {}", e),
            }),
        }
    }

    /// Attempts a lossless stream-copy remux to repair broken headers/timestamps into a unique `_reparado` output.
    pub async fn repair_media_file(&self, input_path: &str) -> Result<String> {
        let resolved = self.resolve_video_path(input_path);
        let p = Path::new(&resolved);
        if !p.is_file() {
            return Err(anyhow!("El archivo no existe: {}", resolved));
        }
        let parent = p.parent().unwrap_or_else(|| Path::new("."));
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("video");
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("mp4");
        let desired = parent.join(format!("{}_reparado.{}", stem, ext));
        let out_path = Self::resolve_non_overwriting_output(&resolved, &desired.to_string_lossy());

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-err_detect")
            .arg("ignore_err")
            .arg("-fflags")
            .arg("+genpts+discardcorrupt")
            .arg("-i")
            .arg(&resolved)
            .arg("-map")
            .arg("0:v?")
            .arg("-map")
            .arg("0:a?")
            .arg("-c")
            .arg("copy");
        if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
            cmd.arg("-movflags").arg("+faststart");
        }
        cmd.arg(&out_path);

        let output = cmd.output().await?;
        if !output.status.success() && !Path::new(&out_path).exists() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("FFmpeg no pudo reparar el archivo: {}", err));
        }
        Ok(out_path)
    }

    pub async fn extract_audio_from_video(&self, input_path: &str, output_path: &str, format: &str) -> Result<String> {
        let resolved = self.resolve_video_path(input_path);
        let fmt = format.trim().to_lowercase();
        let mut cmd = self.create_command();
        cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-i", &resolved, "-vn"]);
        match fmt.as_str() {
            "wav" => {
                cmd.args(["-c:a", "pcm_s24le", "-ar", "48000"]);
            }
            "flac" => {
                cmd.args(["-c:a", "flac"]);
            }
            _ => {
                cmd.args(["-c:a", "libmp3lame", "-b:a", "320k"]);
            }
        }
        cmd.arg(output_path);
        let output = cmd.output().await?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("Error extrayendo audio: {}", err.trim()));
        }
        Ok(output_path.to_string())
    }

    pub async fn capture_video_frame(&self, input_path: &str, output_path: &str, timestamp_sec: f64) -> Result<String> {
        let resolved = self.resolve_video_path(input_path);
        let ts = timestamp_sec.max(0.0);
        let mut cmd = self.create_command();
        cmd.args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{:.3}", ts),
            "-i",
            &resolved,
            "-frames:v",
            "1",
            "-q:v",
            "2",
            output_path,
        ]);
        let output = cmd.output().await?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("Error capturando fotograma: {}", err.trim()));
        }
        Ok(output_path.to_string())
    }

    /// Samples multiple frames around `timestamp_sec`, selects the sharpest (largest lossless PNG),
    /// and optionally crops to 16:9 or 9:16.
    pub async fn capture_sharp_thumbnail(
        &self,
        input_path: &str,
        output_dir: Option<&str>,
        timestamp_sec: f64,
        aspect_mode: &str,
    ) -> Result<String> {
        let resolved = self.resolve_video_path(input_path);
        let in_p = std::path::Path::new(&resolved);
        let stem = in_p.file_stem().and_then(|s| s.to_str()).unwrap_or("frame");
        let parent = output_dir
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| in_p.parent().unwrap_or_else(|| std::path::Path::new(".")).to_path_buf());
        tokio::fs::create_dir_all(&parent).await?;

        let vf_crop = match aspect_mode.trim() {
            "16:9" => Some("crop=w='if(gt(iw/ih,16/9),ih*16/9,iw)':h='if(gt(iw/ih,16/9),ih,iw*9/16)'"),
            "9:16" => Some("crop=w='if(gt(iw/ih,9/16),ih*9/16,iw)':h='if(gt(iw/ih,9/16),ih,iw*16/9)'"),
            _ => None,
        };

        let offsets = [-0.8_f64, -0.4, 0.0, 0.4, 0.8];
        let temp_dir = std::env::temp_dir();
        let pid = std::process::id();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);

        let mut best_path: Option<std::path::PathBuf> = None;
        let mut best_size: u64 = 0;
        let mut temp_files = Vec::new();

        for (idx, off) in offsets.iter().enumerate() {
            let ts = (timestamp_sec + *off).max(0.0);
            let tmp_path = temp_dir.join(format!("twikhub_sharp_{}_{}_{}.png", pid, stamp, idx));
            temp_files.push(tmp_path.clone());

            let mut cmd = self.create_command();
            cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-ss", &format!("{:.3}", ts), "-i", &resolved]);
            if let Some(vf) = vf_crop {
                cmd.args(["-vf", vf]);
            }
            cmd.args(["-frames:v", "1", &tmp_path.to_string_lossy()]);

            if let Ok(out) = cmd.output().await {
                if out.status.success() {
                    if let Ok(meta) = tokio::fs::metadata(&tmp_path).await {
                        if meta.len() >= best_size {
                            best_size = meta.len();
                            best_path = Some(tmp_path);
                        }
                    }
                }
            }
        }

        let winner = best_path.ok_or_else(|| anyhow!("No se pudo extraer ningún fotograma nítido del vídeo"))?;
        let aspect_tag = match aspect_mode.trim() {
            "16:9" => "_16x9",
            "9:16" => "_9x16",
            _ => "",
        };
        let mut out_path = parent.join(format!("{}_thumb_{:.0}s{}.png", stem, timestamp_sec.max(0.0), aspect_tag));
        let mut counter = 2usize;
        while out_path.exists() {
            out_path = parent.join(format!(
                "{}_thumb_{:.0}s{}_{}.png",
                stem,
                timestamp_sec.max(0.0),
                aspect_tag,
                counter
            ));
            counter += 1;
        }

        tokio::fs::copy(&winner, &out_path).await?;
        for tf in temp_files {
            let _ = tokio::fs::remove_file(tf).await;
        }

        Ok(out_path.to_string_lossy().to_string())
    }

    pub fn parse_silencedetect_output(stderr: &str) -> Vec<SilenceSegment> {
        let mut segments = Vec::new();
        let mut pending_start: Option<f64> = None;
        for line in stderr.lines() {
            if let Some(pos) = line.find("silence_start:") {
                let rest = line[pos + "silence_start:".len()..].trim();
                if let Some(tok) = rest.split_whitespace().next() {
                    if let Ok(val) = tok.parse::<f64>() {
                        pending_start = Some(val);
                    }
                }
            } else if let Some(pos) = line.find("silence_end:") {
                let rest = &line[pos + "silence_end:".len()..];
                let end_val = rest
                    .split('|')
                    .next()
                    .and_then(|s| s.split_whitespace().next())
                    .and_then(|tok| tok.parse::<f64>().ok());
                let dur_val = line
                    .find("silence_duration:")
                    .and_then(|dpos| line[dpos + "silence_duration:".len()..].split_whitespace().next())
                    .and_then(|tok| tok.parse::<f64>().ok());
                if let Some(end_s) = end_val {
                    let start_s = pending_start.take().unwrap_or_else(|| (end_s - dur_val.unwrap_or(0.0)).max(0.0));
                    let dur_s = dur_val.unwrap_or_else(|| (end_s - start_s).max(0.0));
                    segments.push(SilenceSegment {
                        start_seconds: start_s,
                        end_seconds: end_s,
                        duration_seconds: dur_s,
                    });
                }
            }
        }
        segments
    }

    pub async fn detect_audio_silences(
        &self,
        input_path: &str,
        noise_db: f64,
        min_duration_sec: f64,
    ) -> Result<Vec<SilenceSegment>> {
        let resolved = self.resolve_video_path(input_path);
        let db = noise_db.clamp(-80.0, -5.0);
        let min_d = min_duration_sec.clamp(0.3, 60.0);
        let mut cmd = self.create_command();
        cmd.args([
            "-hide_banner",
            "-i",
            &resolved,
            "-vn",
            "-af",
            &format!("silencedetect=noise={:.1}dB:d={:.2}", db, min_d),
            "-f",
            "null",
        ]);
        #[cfg(windows)]
        cmd.arg("NUL");
        #[cfg(not(windows))]
        cmd.arg("/dev/null");
        let output = cmd.output().await?;
        let stderr = String::from_utf8_lossy(&output.stderr);
        Ok(Self::parse_silencedetect_output(&stderr))
    }

    pub fn resolve_non_overwriting_output(input_path: &str, desired_output_path: &str) -> String {
        let in_p = std::path::Path::new(input_path);
        let out_p = std::path::Path::new(desired_output_path);
        let same_path = in_p == out_p
            || matches!(
                (std::fs::canonicalize(in_p), std::fs::canonicalize(out_p)),
                (Ok(a), Ok(b)) if a == b
            );
        if same_path && !out_p.exists() {
            let parent = out_p.parent().unwrap_or_else(|| std::path::Path::new("."));
            let stem = out_p.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
            let ext = out_p.extension().and_then(|e| e.to_str()).unwrap_or("");
            let candidate = if ext.is_empty() {
                parent.join(format!("{}_2", stem))
            } else {
                parent.join(format!("{}_2.{}", stem, ext))
            };
            return crate::services::FileNameGenerator::resolve_unique_path(&candidate)
                .to_string_lossy()
                .to_string();
        }
        crate::services::FileNameGenerator::resolve_unique_path(out_p)
            .to_string_lossy()
            .to_string()
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn process_audio_pro(
        &self,
        input_path: &str,
        output_path: &str,
        target_lufs: Option<f64>,
        voice_leveling: bool,
        remove_silences: bool,
        silence_noise_db: f64,
        min_silence_sec: f64,
    ) -> Result<String> {
        let resolved = self.resolve_video_path(input_path);
        let safe_output_path = Self::resolve_non_overwriting_output(&resolved, output_path);
        let silences = if remove_silences {
            self.detect_audio_silences(&resolved, silence_noise_db, min_silence_sec).await?
        } else {
            Vec::new()
        };

        let mut af_parts: Vec<String> = Vec::new();
        let mut vf_parts: Vec<String> = Vec::new();

        // Build silence-skip expression when silences are detected
        let mut has_trim = false;
        if !silences.is_empty() {
            let mut between_exprs = Vec::new();
            for s in silences.iter().take(120) {
                let st = (s.start_seconds + 0.10).max(0.0);
                let en = (s.end_seconds - 0.10).max(st);
                if en > st + 0.25 {
                    between_exprs.push(format!("between(t,{:.3},{:.3})", st, en));
                }
            }
            if !between_exprs.is_empty() {
                has_trim = true;
                let keep_expr = format!("not({})", between_exprs.join("+"));
                vf_parts.push(format!("select='{}',setpts=N/FRAME_RATE/TB", keep_expr));
                af_parts.push(format!("aselect='{}',asetpts=N/SR/TB", keep_expr));
            }
        }

        if voice_leveling {
            af_parts.push("acompressor=threshold=-20dB:ratio=4:attack=5:release=80:makeup=2".to_string());
            af_parts.push("alimiter=limit=-1.5dB".to_string());
        }

        if let Some(lufs) = target_lufs {
            let clamped = lufs.clamp(-24.0, -9.0);
            af_parts.push(format!("loudnorm=I={:.1}:TP=-1.5:LRA=11", clamped));
        }

        let out_ext = std::path::Path::new(&safe_output_path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("mp4")
            .to_ascii_lowercase();

        let mut cmd = self.create_command();
        cmd.args(["-n", "-hide_banner", "-loglevel", "error", "-i", &resolved]);

        if has_trim {
            cmd.args(["-vf", &vf_parts.join(",")]);
            cmd.args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]);
        } else {
            cmd.args(["-c:v", "copy"]);
        }

        if !af_parts.is_empty() {
            cmd.args(["-af", &af_parts.join(",")]);
        }

        if out_ext == "mov" {
            cmd.args(["-c:a", "pcm_s16le"]);
        } else {
            cmd.args(["-c:a", "aac", "-b:a", "192k"]);
        }

        cmd.arg(&safe_output_path);
        let output = cmd.output().await?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("Error en Audio Pro: {}", err.trim()));
        }
        Ok(safe_output_path)
    }

    pub async fn isolate_voice_ffmpeg(
        &self,
        input_path: &str,
        vocals_out: &str,
        instrumental_out: &str,
    ) -> Result<(String, String)> {
        let resolved = self.resolve_video_path(input_path);
        let safe_vocals = Self::resolve_non_overwriting_output(&resolved, vocals_out);
        let mut safe_inst = Self::resolve_non_overwriting_output(&resolved, instrumental_out);
        if safe_inst == safe_vocals {
            safe_inst = Self::resolve_non_overwriting_output(&safe_vocals, instrumental_out);
        }

        let mut cmd_v = self.create_command();
        cmd_v.args([
            "-n",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &resolved,
            "-vn",
            "-af",
            "pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1,highpass=f=180,lowpass=f=3800",
            "-c:a",
            "pcm_s16le",
            &safe_vocals,
        ]);
        let out_v = cmd_v.output().await?;
        if !out_v.status.success() {
            let err = String::from_utf8_lossy(&out_v.stderr);
            return Err(anyhow!("Error aislando voz: {}", err.trim()));
        }

        let mut cmd_i = self.create_command();
        cmd_i.args([
            "-n",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &resolved,
            "-vn",
            "-af",
            "pan=stereo|c0=c0-c1|c1=c1-c0",
            "-c:a",
            "pcm_s16le",
            &safe_inst,
        ]);
        let out_i = cmd_i.output().await?;
        if !out_i.status.success() {
            let err = String::from_utf8_lossy(&out_i.stderr);
            return Err(anyhow!("Error aislando música/fondo: {}", err.trim()));
        }
        Ok((safe_vocals, safe_inst))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_non_overwriting_output_avoids_existing_and_input_collisions() {
        let dir = std::env::temp_dir().join(format!(
            "twikhub_remux_unique_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let input = dir.join("clip.mp4");
        std::fs::write(&input, b"original-input").unwrap();

        let existing_out = dir.join("clip_audio_pro.mp4");
        std::fs::write(&existing_out, b"existing-output").unwrap();

        // 1. Salida existente -> resolve_unique_path crea " (1)" y el original queda intacto
        let unique_out = FfmpegEngine::resolve_non_overwriting_output(
            &input.to_string_lossy(),
            &existing_out.to_string_lossy(),
        );
        assert_ne!(unique_out, existing_out.to_string_lossy());
        assert!(unique_out.ends_with("clip_audio_pro (1).mp4"));
        assert_eq!(std::fs::read(&existing_out).unwrap(), b"existing-output");

        // 2. Salida igual a la entrada -> no toca la entrada y devuelve ruta única
        let same_as_input = FfmpegEngine::resolve_non_overwriting_output(
            &input.to_string_lossy(),
            &input.to_string_lossy(),
        );
        assert_ne!(same_as_input, input.to_string_lossy());
        assert!(same_as_input.ends_with("clip (1).mp4"));
        assert_eq!(std::fs::read(&input).unwrap(), b"original-input");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn thumb_cache_validates_jpeg_and_prunes_oldest() {
        assert!(FfmpegEngine::is_valid_jpeg_bytes(&[0xFF, 0xD8, 0x00, 0xFF, 0xD9]));
        assert!(!FfmpegEngine::is_valid_jpeg_bytes(&[0xFF, 0xD8, 0x00]));
        assert!(!FfmpegEngine::is_valid_jpeg_bytes(&[]));

        let dir = std::env::temp_dir().join(format!(
            "twikhub_thumb_prune_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        for idx in 0..5 {
            std::fs::write(dir.join(format!("{:04}.jpg", idx)), b"jpg").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        FfmpegEngine::prune_thumb_cache(&dir, 3);
        let remaining: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(remaining.len(), 3);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

