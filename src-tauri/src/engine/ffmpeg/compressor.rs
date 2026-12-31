use super::*;
use anyhow::{anyhow, Result};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};
use tokio::process::{Child, Command};

impl FfmpegEngine {
    /// Analyzes a local video file and estimates the perceptual lossless compression floor for H.264 and HEVC.
    pub async fn analyze_video_for_compression(&self, input: &str) -> Result<VideoCompressionAnalysis> {
        let resolved = self.resolve_video_path(input);
        let file_size_bytes = tokio::fs::metadata(&resolved)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if file_size_bytes == 0 {
            return Err(anyhow!("El archivo no existe o está vacío"));
        }

        let mut cmd = self.create_command();
        cmd.arg("-i").arg(&resolved);
        let output = cmd.output().await?;
        let stderr = String::from_utf8_lossy(&output.stderr);

        let meta = Self::parse_video_metadata_from_stderr(&stderr, resolved.clone());
        let duration = meta.duration_seconds.max(1.0);
        let current_bitrate_kbps = (file_size_bytes as f64 * 8.0) / (duration * 1000.0);

        let mut video_codec = "unknown".to_string();
        for line in stderr.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("Stream #") && trimmed.contains("Video:") {
                if let Some(after) = trimmed.split("Video:").nth(1) {
                    if let Some(first_token) = after.trim().split([',', ' ']).next() {
                        if !first_token.is_empty() {
                            video_codec = first_token.to_lowercase();
                        }
                    }
                }
                break;
            }
        }

        let eff_pixels_sec = (meta.width.max(16) as f64)
            * (meta.height.max(16) as f64)
            * meta.fps.clamp(15.0, 120.0).powf(0.75);
        let audio_overhead_kbps = 160.0;
        let recommended_h264_min_kbps = (eff_pixels_sec * 0.075 / 1000.0) + audio_overhead_kbps;
        let recommended_hevc_min_kbps = (eff_pixels_sec * 0.045 / 1000.0) + audio_overhead_kbps;

        let max_lossless_save_h264_pct = if current_bitrate_kbps > 1.0 {
            ((1.0 - (recommended_h264_min_kbps / current_bitrate_kbps)) * 100.0).clamp(0.0, 75.0)
        } else {
            0.0
        };
        let max_lossless_save_hevc_pct = if current_bitrate_kbps > 1.0 {
            ((1.0 - (recommended_hevc_min_kbps / current_bitrate_kbps)) * 100.0).clamp(0.0, 82.0)
        } else {
            0.0
        };
        let already_highly_compressed = current_bitrate_kbps <= recommended_h264_min_kbps * 1.08;

        Ok(VideoCompressionAnalysis {
            file_path: resolved,
            file_size_bytes,
            duration_seconds: meta.duration_seconds,
            width: meta.width,
            height: meta.height,
            fps: meta.fps,
            video_codec,
            current_bitrate_kbps,
            recommended_h264_min_kbps,
            recommended_hevc_min_kbps,
            max_lossless_save_h264_pct,
            max_lossless_save_hevc_pct,
            already_highly_compressed,
        })
    }

    fn build_compress_vf_with_fps(opts: &CompressAdvancedOptions, source_fps: f64) -> Option<String> {
        let mut filters: Vec<String> = Vec::new();

        // 1. Deinterlace / Decomb
        let deint = opts.deinterlace_mode.as_deref().unwrap_or(if opts.deinterlace { "yadif" } else { "none" });
        match deint {
            "decomb" => filters.push("yadif=mode=0:deint=interlaced".to_string()),
            "yadif" => filters.push("yadif=mode=0".to_string()),
            _ => {}
        }

        // 2. Crop (manual top:bottom:left:right or aspect ratio preset)
        if let Some(ref crop_str) = opts.crop {
            let trimmed = crop_str.trim();
            if !trimmed.is_empty() && trimmed != "none" {
                match trimmed {
                    "16:9" => filters.push("crop='min(iw,ih*16/9)':'min(ih,iw*9/16)'".to_string()),
                    "9:16" => filters.push("crop='min(iw,ih*9/16)':'min(ih,iw*16/9)'".to_string()),
                    "1:1" => filters.push("crop='min(iw,ih)':'min(iw,ih)'".to_string()),
                    "4:3" => filters.push("crop='min(iw,ih*4/3)':'min(ih,iw*3/4)'".to_string()),
                    other => {
                        let parts: Vec<u32> = other
                            .split(':')
                            .filter_map(|p| p.trim().parse::<u32>().ok())
                            .collect();
                        if parts.len() == 4 && parts.iter().any(|&v| v > 0) {
                            let (top, bottom, left, right) = (parts[0], parts[1], parts[2], parts[3]);
                            filters.push(format!(
                                "crop=iw-{}-{}:ih-{}-{}:{}:{}",
                                left, right, top, bottom, left, top
                            ));
                        }
                    }
                }
            }
        }

        // 3. Rotate & Flip
        match opts.rotate.unwrap_or(0) {
            90 => filters.push("transpose=1".to_string()),
            180 => filters.push("transpose=1,transpose=1".to_string()),
            270 => filters.push("transpose=2".to_string()),
            _ => {}
        }
        if opts.flip_h {
            filters.push("hflip".to_string());
        }
        if opts.flip_v {
            filters.push("vflip".to_string());
        }

        // 4. Denoise
        let denoise_lvl = opts.denoise_level.as_deref().unwrap_or(if opts.denoise { "light" } else { "none" });
        match denoise_lvl {
            "light" => filters.push("hqdn3d=1.5:1.5:6:6".to_string()),
            "medium" => filters.push("hqdn3d=3.0:3.0:8:8".to_string()),
            "strong" => filters.push("hqdn3d=6.0:6.0:12:12".to_string()),
            _ => {}
        }

        // 5. Scale (with Lanczos or Bicubic)
        if let Some(max_h) = opts.max_height {
            if (240..=2160).contains(&max_h) {
                let algo = if opts.scale_algorithm.as_deref() == Some("lanczos") {
                    ":flags=lanczos"
                } else {
                    ":flags=bicubic"
                };
                filters.push(format!("scale=-2:'min(ih,{})'{}", max_h, algo));
            }
        }

        // 6. Sharpen (CAS)
        match opts.sharpen.as_deref().unwrap_or("none") {
            "light" => filters.push("cas=0.25".to_string()),
            "medium" => filters.push("cas=0.5".to_string()),
            "strong" => filters.push("cas=0.8".to_string()),
            _ => {}
        }

        // 7. Color adjustments & BT.709
        let br = opts.brightness.unwrap_or(0.0).clamp(-0.3, 0.3);
        let ct = opts.contrast.unwrap_or(1.0).clamp(0.5, 1.5);
        let sat = opts.saturation.unwrap_or(1.0).clamp(0.0, 2.0);
        if br.abs() > 0.005 || (ct - 1.0).abs() > 0.005 || (sat - 1.0).abs() > 0.005 {
            filters.push(format!("eq=brightness={:.3}:contrast={:.3}:saturation={:.3}", br, ct, sat));
        }
        if opts.force_bt709 {
            filters.push("colorspace=all=bt709:iall=bt601-6-625:fast=1".to_string());
        }

        // 8. FPS control (Source vs Peak Framerate vs CFR)
        if let Some(max_fps) = opts.max_fps {
            if (12..=120).contains(&max_fps) {
                let fps_mode = opts.fps_mode.as_deref().unwrap_or("peak");
                let src = if source_fps > 1.0 { source_fps } else { 60.0 };
                match fps_mode {
                    "source" => {}
                    "peak" => {
                        if src > (max_fps as f64) + 0.5 {
                            filters.push(format!("fps={}", max_fps));
                        }
                    }
                    _ => {
                        // "cfr"
                        filters.push(format!("fps={}", max_fps));
                    }
                }
            }
        }

        // 9. Subtitle Burn-in (.srt / .ass)
        if opts.subtitle_mode.as_deref() == Some("burn") {
            if let Some(ref sub_p) = opts.subtitle_path {
                let trimmed = sub_p.trim();
                if !trimmed.is_empty() && std::path::Path::new(trimmed).exists() {
                    let escaped = Self::escape_filter_path(trimmed);
                    if trimmed.to_lowercase().ends_with(".ass") || trimmed.to_lowercase().ends_with(".ssa") {
                        filters.push(format!("ass={}", escaped));
                    } else {
                        filters.push(format!("subtitles={}", escaped));
                    }
                }
            }
        }

        if filters.is_empty() {
            None
        } else {
            Some(filters.join(","))
        }
    }

    pub(super) fn build_compress_audio_args(
        opts: &CompressAdvancedOptions,
        fallback_aac_kbps: u32,
        is_webm: bool,
    ) -> Vec<String> {
        let mode = opts.audio_mode.as_deref().unwrap_or("aac_auto");
        if mode == "none" {
            return vec!["-an".into()];
        }
        let mut args: Vec<String> = Vec::new();
        if let Some(lufs) = opts.normalize_lufs {
            if (-30.0..=-5.0).contains(&lufs) {
                args.push("-af".into());
                args.push(format!("loudnorm=I={:.1}:TP=-1.5:LRA=11", lufs));
            }
        }
        let ch = match opts.audio_channels.as_deref().unwrap_or("original") {
            "stereo" => Some("2"),
            "mono" => Some("1"),
            _ => None,
        };
        let needs_reencode = !args.is_empty() || ch.is_some();

        if is_webm {
            if let Some(c) = ch {
                args.extend(["-ac".into(), c.into()]);
            }
            let opus_b = match mode {
                "opus_128" => "128k",
                "opus_64" => "64k",
                _ => "96k",
            };
            args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), opus_b.into()]);
            return args;
        }

        match mode {
            "copy" if !needs_reencode => {
                args.extend(["-c:a".into(), "copy".into()]);
                return args;
            }
            "copy" | "aac_192" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]),
            "aac_320" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "320k".into()]),
            "aac_256" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "256k".into()]),
            "aac_128" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "128k".into()]),
            "aac_96" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "96k".into()]),
            "opus_128" => args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "128k".into()]),
            "opus_96" => args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "96k".into()]),
            "opus_64" => args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "64k".into()]),
            "ac3_384" => args.extend(["-c:a".into(), "ac3".into(), "-b:a".into(), "384k".into()]),
            "flac" => args.extend(["-c:a".into(), "flac".into()]),
            _ => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), format!("{}k", fallback_aac_kbps)]),
        }
        if let Some(c) = ch {
            args.extend(["-ac".into(), c.into()]);
        }
        args
    }

    fn estimate_audio_kbps_for_target(opts: &CompressAdvancedOptions, total_kbps: f64) -> f64 {
        match opts.audio_mode.as_deref().unwrap_or("aac_auto") {
            "none" => 0.0,
            "copy" => 128.0,
            "aac_320" => 320.0,
            "aac_256" => 256.0,
            "aac_192" => 192.0,
            "aac_128" | "opus_128" => 128.0,
            "aac_96" | "opus_96" => 96.0,
            "opus_64" => 64.0,
            "ac3_384" => 384.0,
            "flac" => 700.0,
            _ => {
                if total_kbps > 500.0 {
                    128.0
                } else if total_kbps > 220.0 {
                    96.0
                } else {
                    64.0
                }
            }
        }
    }

    fn resolve_unique_output_path(desired: &str) -> String {
        let p = std::path::Path::new(desired);
        if !p.exists() {
            return desired.to_string();
        }
        let parent = p.parent().unwrap_or_else(|| std::path::Path::new(""));
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("video");
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("mp4");
        for i in 1..1000 {
            let candidate = parent.join(format!("{} ({}).{}", stem, i, ext));
            if !candidate.exists() {
                return candidate.to_string_lossy().to_string();
            }
        }
        desired.to_string()
    }

    fn parse_ffmpeg_speed(trimmed: &str) -> Option<f64> {
        trimmed
            .strip_prefix("speed=")
            .and_then(|s| s.trim().trim_end_matches('x').parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0)
    }

    fn build_vbr_video_args(
        enc: &str,
        codec: &str,
        video_kbps: u32,
        speed_preset: &str,
        use_10bit: bool,
        encoder_tune: Option<&str>,
    ) -> Vec<String> {
        let maxrate_kbps = ((video_kbps as f64) * 1.25).round() as u32;
        let bufsize_kbps = (video_kbps * 2).max(500);
        let nv_preset = match speed_preset {
            "ultrafast" => "p2",
            "fast" => "p4",
            "slow" | "veryslow" => "p6",
            _ => "p5",
        };
        let sw_preset = match speed_preset {
            "ultrafast" | "fast" | "medium" | "slow" => speed_preset,
            "veryslow" => "slow",
            _ => "medium",
        };
        let svt_preset = match speed_preset {
            "ultrafast" => "10",
            "fast" => "8",
            "slow" | "veryslow" => "5",
            _ => "6",
        };
        let amf_quality = match speed_preset {
            "ultrafast" | "fast" => "speed",
            "slow" | "veryslow" => "quality",
            _ => "balanced",
        };
        let use_hevc = codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265");

        let mut args = vec!["-c:v".into(), enc.to_string()];
        if enc.ends_with("_nvenc") {
            args.extend([
                "-preset".into(), nv_preset.into(),
                "-rc".into(), "vbr".into(),
                "-multipass".into(), "qres".into(),
                "-rc-lookahead".into(), "32".into(),
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
                "-spatial-aq".into(), "1".into(),
            ]);
            if use_hevc && use_10bit {
                args.extend(["-profile:v".into(), "main10".into()]);
            }
        } else if enc.ends_with("_qsv") {
            args.extend([
                "-preset".into(), sw_preset.into(),
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
            ]);
            if use_hevc && use_10bit {
                args.extend(["-profile:v".into(), "main10".into()]);
            }
        } else if enc.ends_with("_amf") {
            args.extend([
                "-quality".into(), amf_quality.into(),
                "-rc".into(), "vbr_peak".into(),
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
            ]);
            if use_hevc && use_10bit {
                args.extend(["-profile:v".into(), "main10".into()]);
            }
        } else if enc == "libsvtav1" {
            args.extend([
                "-preset".into(), svt_preset.into(),
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
                "-svtav1-params".into(), "rc=1".into(),
            ]);
        } else if enc == "libaom-av1" {
            args.extend([
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
                "-cpu-used".into(), "6".into(),
                "-row-mt".into(), "1".into(),
            ]);
        } else {
            args.extend([
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
            ]);
        }
        if use_hevc {
            args.extend(["-tag:v".into(), "hvc1".into()]);
        }
        if let Some(tune) = encoder_tune {
            if (enc == "libx264" && matches!(tune, "film" | "animation" | "grain" | "stillimage" | "fastdecode" | "zerolatency"))
                || (enc == "libx265" && matches!(tune, "grain" | "fastdecode" | "zerolatency" | "animation"))
            {
                args.extend(["-tune".into(), tune.into()]);
            }
        }
        args
    }

    /// Compresses a video using either CRF/CQ or 2-pass target MB with HandBrake-style controls.
    #[allow(clippy::too_many_arguments)]
    pub async fn compress_video(
        &self,
        app_handle: Option<&tauri::AppHandle>,
        job_id: &str,
        input_path: &str,
        output_path: &str,
        mode: &str,
        codec: &str,
        crf: u32,
        target_mb: Option<f64>,
        options: Option<CompressAdvancedOptions>,
    ) -> Result<CompressVideoResult> {
        let opts = options.unwrap_or_default();
        let speed_preset = opts.encoder_preset.as_deref().unwrap_or("medium");
        let encoder_mode = opts.encoder_mode.as_deref().unwrap_or("auto");
        let encoder_tune = opts.encoder_tune.as_deref().filter(|t| *t != "none" && !t.is_empty());
        let use_hevc = codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265");
        let use_av1 = codec.eq_ignore_ascii_case("av1");
        let use_10bit = opts.bit_depth.as_deref() == Some("10bit") && (use_hevc || use_av1);
        let pix_fmt = if use_10bit { "yuv420p10le" } else { "yuv420p" };

        let container = opts.container.as_deref().unwrap_or("mp4").to_lowercase();
        let is_mp4 = container == "mp4";
        let is_webm = container == "webm";
        let trim_start = opts.trim_start.filter(|t| *t > 0.05);
        let trim_end = opts.trim_end.filter(|t| *t > 0.1);
        let cancel_flag = Arc::new(AtomicBool::new(false));
        {
            let mut jobs = self.active_compress_jobs.lock();
            jobs.insert(job_id.to_string(), (cancel_flag.clone(), None));
        }

        let set_job_pid = |pid: Option<u32>| {
            let mut jobs = self.active_compress_jobs.lock();
            if let Some(entry) = jobs.get_mut(job_id) {
                entry.1 = pid;
            }
        };

        let resolved = self.resolve_video_path(input_path);
        let original_bytes = tokio::fs::metadata(&resolved)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if original_bytes == 0 {
            self.active_compress_jobs.lock().remove(job_id);
            return Err(anyhow!("El archivo de origen no existe o está vacío"));
        }

        let unique_out_path = Self::resolve_unique_output_path(output_path);
        let output_path = unique_out_path.as_str();

        if let Some(parent) = std::path::Path::new(output_path).parent() {
            if !parent.as_os_str().is_empty() {
                if let Err(e) = tokio::fs::create_dir_all(parent).await {
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("No se pudo crear la carpeta de destino: {}", e));
                }
            }
        }

        let meta = self.get_video_metadata(&resolved).await.ok();
        let source_fps = meta.as_ref().map(|m| m.fps).unwrap_or(60.0);
        let vf_opt = Self::build_compress_vf_with_fps(&opts, source_fps);
        let raw_duration = meta.as_ref().map(|m| m.duration_seconds).unwrap_or(0.0).max(1.0);
        let duration = match (trim_start, trim_end) {
            (Some(s), Some(e)) if e > s => (e - s).max(1.0),
            (Some(s), None) if raw_duration > s => (raw_duration - s).max(1.0),
            (None, Some(e)) => e.min(raw_duration).max(1.0),
            _ => raw_duration,
        };

        let is_target_mb = mode == "target_mb" && target_mb.unwrap_or(0.0) > 0.5;
        let allow_faststart = is_mp4
            && if is_target_mb {
                target_mb.unwrap_or(0.0) <= 4096.0
            } else {
                original_bytes <= 4 * 1024 * 1024 * 1024
            };
        let embed_sub_path = if opts.subtitle_mode.as_deref() == Some("embed") && !is_webm {
            opts.subtitle_path
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty() && std::path::Path::new(s).exists())
                .map(|s| s.to_string())
        } else {
            None
        };
        let encoder_used: String;

        let apply_input_trim = |c: &mut Command| {
            if let Some(s) = trim_start {
                c.args(["-ss", &format!("{:.3}", s)]);
            }
            if let Some(e) = trim_end {
                let start_base = trim_start.unwrap_or(0.0);
                if e > start_base {
                    c.args(["-t", &format!("{:.3}", e - start_base)]);
                }
            }
        };

        let drain_stderr = |child: &mut Child| -> tokio::task::JoinHandle<String> {
            let stderr = child.stderr.take();
            tokio::spawn(async move {
                let mut buf = String::new();
                if let Some(mut s) = stderr {
                    let _ = s.read_to_string(&mut buf).await;
                }
                buf
            })
        };

        if is_target_mb {
            let mb = target_mb.unwrap_or(24.0).clamp(1.0, 40000.0);
            let total_kbps = (mb * 8192.0 * 0.92) / duration;
            let audio_kbps = Self::estimate_audio_kbps_for_target(&opts, total_kbps);
            let video_kbps = (total_kbps - audio_kbps).max(120.0).round() as u32;
            let (hw_enc, _) = self
                .detect_video_encoder_pro(codec, crf, speed_preset, encoder_mode, encoder_tune, use_10bit)
                .await;
            let is_hw = hw_enc.ends_with("_nvenc") || hw_enc.ends_with("_qsv") || hw_enc.ends_with("_amf");

            if is_hw || use_av1 {
                encoder_used = format!("{} (VBR{})", hw_enc, if use_10bit { " 10-bit" } else { "" });
                let mut cmd = self.create_command_with_priority(opts.low_priority);
                cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-threads", "0"]);
                apply_input_trim(&mut cmd);
                cmd.args(["-i", &resolved]);
                if let Some(ref sub_p) = embed_sub_path {
                    cmd.args(["-i", sub_p]);
                }
                for a in Self::build_vbr_video_args(&hw_enc, codec, video_kbps, speed_preset, use_10bit, encoder_tune) {
                    cmd.arg(a);
                }
                if let Some(ref vf) = vf_opt {
                    cmd.args(["-vf", vf]);
                }
                if opts.strip_metadata {
                    cmd.args(["-map_metadata", "-1"]);
                }
                if !opts.keep_chapters {
                    cmd.args(["-map_chapters", "-1"]);
                }
                cmd.args(["-pix_fmt", pix_fmt]);
                for a in Self::build_compress_audio_args(&opts, audio_kbps as u32, is_webm) {
                    cmd.arg(a);
                }
                if embed_sub_path.is_some() {
                    cmd.args(["-map", "0:v:0", "-map", "0:a?", "-map", "1:0"]);
                    cmd.args(["-c:s", if is_mp4 { "mov_text" } else { "srt" }]);
                }
                if allow_faststart {
                    cmd.args(["-movflags", "+faststart"]);
                }
                cmd.args(["-progress", "pipe:1", output_path])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

                let mut child = match cmd.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        self.active_compress_jobs.lock().remove(job_id);
                        return Err(e.into());
                    }
                };
                set_job_pid(child.id());
                let stderr_task = drain_stderr(&mut child);

                if let Some(stdout) = child.stdout.take() {
                    let mut reader = tokio::io::BufReader::new(stdout).lines();
                    let mut cur_fps = 0.0_f64;
                    let mut cur_speed = 0.0_f64;
                    let mut cur_size = 0_u64;
                    while let Ok(Some(line)) = reader.next_line().await {
                        if cancel_flag.load(Ordering::SeqCst) {
                            let _ = child.kill().await;
                            break;
                        }
                        let trimmed = line.trim();
                        if let Some(f_str) = trimmed.strip_prefix("fps=") {
                            if let Ok(f) = f_str.trim().parse::<f64>() {
                                cur_fps = f;
                            }
                        } else if let Some(sp) = Self::parse_ffmpeg_speed(trimmed) {
                            cur_speed = sp;
                        } else if let Some(sz_str) = trimmed.strip_prefix("total_size=") {
                            if let Ok(sz) = sz_str.trim().parse::<u64>() {
                                cur_size = sz;
                            }
                        } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                            if let Ok(us) = us_str.parse::<f64>() {
                                let cur = (us / 1_000_000.0).max(0.0);
                                let pct = ((cur / duration) * 100.0).clamp(0.5, 99.5);
                                let eta = if cur_speed > 0.05 { ((duration - cur).max(0.0)) / cur_speed } else { 0.0 };
                                if let Some(app) = app_handle {
                                    let _ = app.emit("video-compress-progress", CompressProgress {
                                        job_id: job_id.to_string(),
                                        percent: pct,
                                        current_seconds: cur.min(duration),
                                        total_seconds: duration,
                                        fps: cur_fps,
                                        speed: cur_speed,
                                        eta_seconds: eta,
                                        output_bytes: cur_size,
                                        status: format!("Comprimiendo a {:.0} MB ({:.1} fps)...", mb, cur_fps),
                                    });
                                }
                            }
                        } else if trimmed == "progress=end" {
                            break;
                        }
                    }
                }
                let status = child.wait().await;
                let err_detail = stderr_task.await.unwrap_or_default();
                set_job_pid(None);

                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = tokio::fs::remove_file(output_path).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Compresión cancelada por el usuario"));
                }
                if !status.map(|s| s.success()).unwrap_or(false) {
                    let _ = tokio::fs::remove_file(output_path).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("FFmpeg falló ({}): {}", encoder_used, err_detail.trim()));
                }
            } else {
                let pass_log = std::env::temp_dir().join(format!("twikhub_2pass_{}_{}", std::process::id(), job_id.replace(|c: char| !c.is_ascii_alphanumeric(), "_")));
                let pass_log_str = pass_log.to_string_lossy().to_string();
                encoder_used = if use_hevc {
                    "libx265 (2-Pass)".to_string()
                } else {
                    "libx264 (2-Pass)".to_string()
                };

                let sw_preset = match speed_preset {
                    "ultrafast" | "fast" | "medium" | "slow" => speed_preset,
                    _ => "fast",
                };

                // Pass 1 (honors trim, vf filters, and preset)
                let mut p1 = self.create_command_with_priority(opts.low_priority);
                p1.args(["-y", "-hide_banner", "-loglevel", "error", "-threads", "0"]);
                apply_input_trim(&mut p1);
                p1.args(["-i", &resolved]);
                if use_hevc {
                    let stats_path = format!("{}_x265.log", pass_log_str);
                    p1.args([
                        "-c:v", "libx265", "-preset", sw_preset,
                        "-b:v", &format!("{}k", video_kbps),
                        "-x265-params", &format!("pass=1:stats={}:no-info=1", stats_path.replace('\\', "/").replace(':', "\\:")),
                    ]);
                    if use_10bit {
                        p1.args(["-profile:v", "main10"]);
                    }
                } else {
                    p1.args([
                        "-c:v", "libx264", "-preset", sw_preset,
                        "-b:v", &format!("{}k", video_kbps),
                        "-pass", "1", "-passlogfile", &pass_log_str,
                    ]);
                }
                if let Some(tune) = encoder_tune {
                    if (!use_hevc && matches!(tune, "film" | "animation" | "grain" | "stillimage" | "fastdecode" | "zerolatency"))
                        || (use_hevc && matches!(tune, "grain" | "fastdecode" | "zerolatency" | "animation"))
                    {
                        p1.args(["-tune", tune]);
                    }
                }
                if let Some(ref vf) = vf_opt {
                    p1.args(["-vf", vf]);
                }
                p1.args(["-pix_fmt", pix_fmt, "-an", "-f", "mp4", "-progress", "pipe:1"]);
                #[cfg(windows)]
                p1.arg("NUL");
                #[cfg(not(windows))]
                p1.arg("/dev/null");
                p1.stdout(Stdio::piped()).stderr(Stdio::piped());

                let mut p1_child = match p1.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        self.active_compress_jobs.lock().remove(job_id);
                        return Err(e.into());
                    }
                };
                set_job_pid(p1_child.id());
                let p1_err_task = drain_stderr(&mut p1_child);

                if let Some(stdout) = p1_child.stdout.take() {
                    let mut reader = tokio::io::BufReader::new(stdout).lines();
                    let mut cur_fps = 0.0_f64;
                    let mut cur_speed = 0.0_f64;
                    while let Ok(Some(line)) = reader.next_line().await {
                        if cancel_flag.load(Ordering::SeqCst) {
                            let _ = p1_child.kill().await;
                            break;
                        }
                        let trimmed = line.trim();
                        if let Some(f_str) = trimmed.strip_prefix("fps=") {
                            if let Ok(f) = f_str.trim().parse::<f64>() {
                                cur_fps = f;
                            }
                        } else if let Some(sp) = Self::parse_ffmpeg_speed(trimmed) {
                            cur_speed = sp;
                        } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                            if let Ok(us) = us_str.parse::<f64>() {
                                let cur = (us / 1_000_000.0).max(0.0);
                                let pct = ((cur / duration) * 50.0).clamp(0.5, 49.5);
                                let eta = if cur_speed > 0.05 { ((duration - cur).max(0.0) + duration) / cur_speed } else { 0.0 };
                                if let Some(app) = app_handle {
                                    let _ = app.emit("video-compress-progress", CompressProgress {
                                        job_id: job_id.to_string(),
                                        percent: pct,
                                        current_seconds: cur.min(duration),
                                        total_seconds: duration,
                                        fps: cur_fps,
                                        speed: cur_speed,
                                        eta_seconds: eta,
                                        output_bytes: 0,
                                        status: format!("Comprimiendo a {:.0} MB (Pasada 1/2 • {:.1} fps)...", mb, cur_fps),
                                    });
                                }
                            }
                        } else if trimmed == "progress=end" {
                            break;
                        }
                    }
                }
                let p1_status = p1_child.wait().await;
                let p1_err = p1_err_task.await.unwrap_or_default();
                set_job_pid(None);

                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = tokio::fs::remove_file(format!("{}-0.log", pass_log_str)).await;
                    let _ = tokio::fs::remove_file(format!("{}-0.log.mbtree", pass_log_str)).await;
                    let _ = tokio::fs::remove_file(format!("{}_x265.log", pass_log_str)).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Compresión cancelada por el usuario"));
                }
                if !p1_status.map(|s| s.success()).unwrap_or(false) {
                    let _ = tokio::fs::remove_file(format!("{}-0.log", pass_log_str)).await;
                    let _ = tokio::fs::remove_file(format!("{}-0.log.mbtree", pass_log_str)).await;
                    let _ = tokio::fs::remove_file(format!("{}_x265.log", pass_log_str)).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Falló la primera pasada 2-pass: {}", p1_err.trim()));
                }

                // Pass 2 (honors trim, vf filters, audio options, metadata, and preset)
                let mut p2 = self.create_command_with_priority(opts.low_priority);
                p2.args(["-y", "-hide_banner", "-loglevel", "error", "-threads", "0"]);
                apply_input_trim(&mut p2);
                p2.args(["-i", &resolved]);
                if let Some(ref sub_p) = embed_sub_path {
                    p2.args(["-i", sub_p]);
                }
                if use_hevc {
                    let stats_path = format!("{}_x265.log", pass_log_str);
                    p2.args([
                        "-c:v", "libx265", "-preset", sw_preset,
                        "-b:v", &format!("{}k", video_kbps),
                        "-x265-params", &format!("pass=2:stats={}:no-info=1", stats_path.replace('\\', "/").replace(':', "\\:")),
                        "-tag:v", "hvc1",
                    ]);
                    if use_10bit {
                        p2.args(["-profile:v", "main10"]);
                    }
                } else {
                    p2.args([
                        "-c:v", "libx264", "-preset", sw_preset,
                        "-b:v", &format!("{}k", video_kbps),
                        "-pass", "2", "-passlogfile", &pass_log_str,
                    ]);
                }
                if let Some(tune) = encoder_tune {
                    if (!use_hevc && matches!(tune, "film" | "animation" | "grain" | "stillimage" | "fastdecode" | "zerolatency"))
                        || (use_hevc && matches!(tune, "grain" | "fastdecode" | "zerolatency" | "animation"))
                    {
                        p2.args(["-tune", tune]);
                    }
                }
                if let Some(ref vf) = vf_opt {
                    p2.args(["-vf", vf]);
                }
                if opts.strip_metadata {
                    p2.args(["-map_metadata", "-1"]);
                }
                if !opts.keep_chapters {
                    p2.args(["-map_chapters", "-1"]);
                }
                p2.args(["-pix_fmt", pix_fmt]);
                for a in Self::build_compress_audio_args(&opts, audio_kbps as u32, is_webm) {
                    p2.arg(a);
                }
                if embed_sub_path.is_some() {
                    p2.args(["-map", "0:v:0", "-map", "0:a?", "-map", "1:0"]);
                    p2.args(["-c:s", if is_mp4 { "mov_text" } else { "srt" }]);
                }
                if allow_faststart {
                    p2.args(["-movflags", "+faststart"]);
                }
                p2.args(["-progress", "pipe:1", output_path]);
                p2.stdout(Stdio::piped()).stderr(Stdio::piped());

                let mut child = match p2.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        let _ = tokio::fs::remove_file(format!("{}-0.log", pass_log_str)).await;
                        let _ = tokio::fs::remove_file(format!("{}-0.log.mbtree", pass_log_str)).await;
                        let _ = tokio::fs::remove_file(format!("{}_x265.log", pass_log_str)).await;
                        self.active_compress_jobs.lock().remove(job_id);
                        return Err(e.into());
                    }
                };
                set_job_pid(child.id());
                let p2_err_task = drain_stderr(&mut child);

                if let Some(stdout) = child.stdout.take() {
                    let mut reader = tokio::io::BufReader::new(stdout).lines();
                    let mut cur_fps = 0.0_f64;
                    let mut cur_speed = 0.0_f64;
                    let mut cur_size = 0_u64;
                    while let Ok(Some(line)) = reader.next_line().await {
                        if cancel_flag.load(Ordering::SeqCst) {
                            let _ = child.kill().await;
                            break;
                        }
                        let trimmed = line.trim();
                        if let Some(f_str) = trimmed.strip_prefix("fps=") {
                            if let Ok(f) = f_str.trim().parse::<f64>() {
                                cur_fps = f;
                            }
                        } else if let Some(sp) = Self::parse_ffmpeg_speed(trimmed) {
                            cur_speed = sp;
                        } else if let Some(sz_str) = trimmed.strip_prefix("total_size=") {
                            if let Ok(sz) = sz_str.trim().parse::<u64>() {
                                cur_size = sz;
                            }
                        } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                            if let Ok(us) = us_str.parse::<f64>() {
                                let cur = (us / 1_000_000.0).max(0.0);
                                let pct = (50.0 + (cur / duration) * 50.0).clamp(50.0, 99.5);
                                let eta = if cur_speed > 0.05 { ((duration - cur).max(0.0)) / cur_speed } else { 0.0 };
                                if let Some(app) = app_handle {
                                    let _ = app.emit("video-compress-progress", CompressProgress {
                                        job_id: job_id.to_string(),
                                        percent: pct,
                                        current_seconds: cur.min(duration),
                                        total_seconds: duration,
                                        fps: cur_fps,
                                        speed: cur_speed,
                                        eta_seconds: eta,
                                        output_bytes: cur_size,
                                        status: format!("Comprimiendo a {:.0} MB (Pasada 2/2 • {:.1} fps)...", mb, cur_fps),
                                    });
                                }
                            }
                        } else if trimmed == "progress=end" {
                            break;
                        }
                    }
                }
                let status = child.wait().await;
                let p2_err = p2_err_task.await.unwrap_or_default();
                set_job_pid(None);
                let _ = tokio::fs::remove_file(format!("{}-0.log", pass_log_str)).await;
                let _ = tokio::fs::remove_file(format!("{}-0.log.mbtree", pass_log_str)).await;
                let _ = tokio::fs::remove_file(format!("{}_x265.log", pass_log_str)).await;

                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = tokio::fs::remove_file(output_path).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Compresión cancelada por el usuario"));
                }
                if !status.map(|s| s.success()).unwrap_or(false) {
                    let _ = tokio::fs::remove_file(output_path).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Falló la segunda pasada 2-pass: {}", p2_err.trim()));
                }
            }
        } else {
            let (enc_name, enc_args) = self
                .detect_video_encoder_pro(codec, crf, speed_preset, encoder_mode, encoder_tune, use_10bit)
                .await;
            encoder_used = if use_10bit {
                format!("{} (10-bit)", enc_name)
            } else {
                enc_name
            };

            if cancel_flag.load(Ordering::SeqCst) {
                self.active_compress_jobs.lock().remove(job_id);
                return Err(anyhow!("Compresión cancelada por el usuario"));
            }

            let mut cmd = self.create_command_with_priority(opts.low_priority);
            cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
            apply_input_trim(&mut cmd);
            cmd.args(["-i", &resolved]);
            if let Some(ref sub_p) = embed_sub_path {
                cmd.args(["-i", sub_p]);
            }
            for arg in enc_args {
                cmd.arg(arg);
            }
            if let Some(ref vf) = vf_opt {
                cmd.args(["-vf", vf]);
            }
            if opts.strip_metadata {
                cmd.args(["-map_metadata", "-1"]);
            }
            if !opts.keep_chapters {
                cmd.args(["-map_chapters", "-1"]);
            }
            cmd.args(["-pix_fmt", pix_fmt]);
            for a in Self::build_compress_audio_args(&opts, 192, is_webm) {
                cmd.arg(a);
            }
            if embed_sub_path.is_some() {
                cmd.args(["-map", "0:v:0", "-map", "0:a?", "-map", "1:0"]);
                cmd.args(["-c:s", if is_mp4 { "mov_text" } else { "srt" }]);
            }
            if allow_faststart {
                cmd.args(["-movflags", "+faststart"]);
            }
            cmd.args(["-progress", "pipe:1", output_path])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(e.into());
                }
            };
            set_job_pid(child.id());
            let err_task = drain_stderr(&mut child);

            if let Some(stdout) = child.stdout.take() {
                let mut reader = tokio::io::BufReader::new(stdout).lines();
                let mut cur_fps = 0.0_f64;
                let mut cur_speed = 0.0_f64;
                let mut cur_size = 0_u64;
                while let Ok(Some(line)) = reader.next_line().await {
                    if cancel_flag.load(Ordering::SeqCst) {
                        let _ = child.kill().await;
                        break;
                    }
                    let trimmed = line.trim();
                    if let Some(f_str) = trimmed.strip_prefix("fps=") {
                        if let Ok(f) = f_str.trim().parse::<f64>() {
                            cur_fps = f;
                        }
                    } else if let Some(sp) = Self::parse_ffmpeg_speed(trimmed) {
                        cur_speed = sp;
                    } else if let Some(sz_str) = trimmed.strip_prefix("total_size=") {
                        if let Ok(sz) = sz_str.trim().parse::<u64>() {
                            cur_size = sz;
                        }
                    } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                        if let Ok(us) = us_str.parse::<f64>() {
                            let cur = (us / 1_000_000.0).max(0.0);
                            let pct = ((cur / duration) * 100.0).clamp(0.5, 99.5);
                            let eta = if cur_speed > 0.05 { ((duration - cur).max(0.0)) / cur_speed } else { 0.0 };
                            if let Some(app) = app_handle {
                                let _ = app.emit("video-compress-progress", CompressProgress {
                                    job_id: job_id.to_string(),
                                    percent: pct,
                                    current_seconds: cur.min(duration),
                                    total_seconds: duration,
                                    fps: cur_fps,
                                    speed: cur_speed,
                                    eta_seconds: eta,
                                    output_bytes: cur_size,
                                    status: format!("Optimizando peso ({} • {:.1} fps)...", encoder_used, cur_fps),
                                });
                            }
                        }
                    } else if trimmed == "progress=end" {
                        break;
                    }
                }
            }
            let status = child.wait().await;
            let err_detail = err_task.await.unwrap_or_default();
            set_job_pid(None);

            if cancel_flag.load(Ordering::SeqCst) {
                let _ = tokio::fs::remove_file(output_path).await;
                self.active_compress_jobs.lock().remove(job_id);
                return Err(anyhow!("Compresión cancelada por el usuario"));
            }
            if !status.map(|s| s.success()).unwrap_or(false) {
                let _ = tokio::fs::remove_file(output_path).await;
                self.active_compress_jobs.lock().remove(job_id);
                return Err(anyhow!("FFmpeg falló al comprimir con {}: {}", encoder_used, err_detail.trim()));
            }
        }

        self.active_compress_jobs.lock().remove(job_id);

        let compressed_bytes = tokio::fs::metadata(output_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);

        if compressed_bytes == 0 {
            let _ = tokio::fs::remove_file(output_path).await;
            return Err(anyhow!(
                "FFmpeg finalizó sin generar el archivo de salida en {}",
                output_path
            ));
        }

        let mut final_output_path = output_path.to_string();
        if opts.replace_original && compressed_bytes > 0 && (compressed_bytes < original_bytes || is_target_mb) {
            let in_p = std::path::Path::new(&resolved);
            let out_p = std::path::Path::new(output_path);
            if in_p != out_p {
                let same_ext = in_p
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case(&container))
                    .unwrap_or(false);
                if same_ext {
                    if tokio::fs::remove_file(in_p).await.is_ok()
                        && tokio::fs::rename(out_p, in_p).await.is_ok() {
                            final_output_path = resolved.clone();
                        }
                } else {
                    let _ = tokio::fs::remove_file(in_p).await;
                }
            }
        }

        let saved_percent = if original_bytes > 0 {
            ((original_bytes as f64 - compressed_bytes as f64) / original_bytes as f64) * 100.0
        } else {
            0.0
        };

        if let Some(app) = app_handle {
            let _ = app.emit("video-compress-progress", CompressProgress {
                job_id: job_id.to_string(),
                percent: 100.0,
                current_seconds: duration,
                total_seconds: duration,
                fps: 0.0,
                speed: 0.0,
                eta_seconds: 0.0,
                output_bytes: compressed_bytes,
                status: format!("Compresión completada ({:.1}% ahorro)", saved_percent),
            });
        }

        Ok(CompressVideoResult {
            output_path: final_output_path,
            original_bytes,
            compressed_bytes,
            saved_percent,
            kept_original: false,
            encoder_used,
        })
    }

    /// Encodes a fast 5-second preview clip with the chosen compression settings to estimate final quality and size,
    /// plus an untouched 5-second original clip for A/B comparison.
    pub async fn preview_compress_sample(
        &self,
        input_path: &str,
        mode: &str,
        codec: &str,
        crf: u32,
        target_mb: Option<f64>,
        options: Option<CompressAdvancedOptions>,
    ) -> Result<CompressPreviewResult> {
        let opts = options.unwrap_or_default();
        let speed_preset = opts.encoder_preset.as_deref().unwrap_or("medium");
        let encoder_mode = opts.encoder_mode.as_deref().unwrap_or("auto");
        let encoder_tune = opts.encoder_tune.as_deref().filter(|t| *t != "none" && !t.is_empty());
        let use_hevc = codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265");
        let use_av1 = codec.eq_ignore_ascii_case("av1");
        let use_10bit = opts.bit_depth.as_deref() == Some("10bit") && (use_hevc || use_av1);
        let pix_fmt = if use_10bit { "yuv420p10le" } else { "yuv420p" };
        let container = opts.container.as_deref().unwrap_or("mp4").to_lowercase();
        let is_webm = container == "webm";
        let resolved = self.resolve_video_path(input_path);
        let meta = self.get_video_metadata(&resolved).await?;
        let total_dur = meta.duration_seconds.max(1.0);
        let default_start = if total_dur > 15.0 { total_dur * 0.2 } else { 0.0 };
        let start_sec = opts
            .preview_start_sec
            .or(opts.trim_start)
            .filter(|t| *t >= 0.0 && *t < total_dur)
            .unwrap_or(default_start);
        let sample_dur = (total_dur - start_sec).clamp(1.0, 5.0);

        let ts = chrono::Utc::now().timestamp_millis();
        let ext = if is_webm { "webm" } else if container == "mkv" { "mkv" } else { "mp4" };
        let sample_path = std::env::temp_dir()
            .join(format!("twikhub_preview_{}_{}.{}", std::process::id(), ts, ext));
        let sample_path_str = sample_path.to_string_lossy().to_string();

        let orig_sample_path = std::env::temp_dir()
            .join(format!("twikhub_preview_orig_{}_{}.mp4", std::process::id(), ts));
        let orig_sample_path_str = orig_sample_path.to_string_lossy().to_string();

        // Extract fast untouched original 5s clip for A/B comparison
        let mut orig_cmd = self.create_command();
        orig_cmd.args([
            "-y", "-hide_banner", "-loglevel", "error",
            "-ss", &format!("{:.3}", start_sec),
            "-t", &format!("{:.3}", sample_dur),
            "-i", &resolved,
            "-c", "copy",
            &orig_sample_path_str,
        ]);
        let orig_ok = orig_cmd.output().await.map(|o| o.status.success()).unwrap_or(false);
        let original_sample_bytes = if orig_ok {
            tokio::fs::metadata(&orig_sample_path).await.map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };

        let (enc_name, enc_args) = self
            .detect_video_encoder_pro(codec, crf, speed_preset, encoder_mode, encoder_tune, use_10bit)
            .await;
        let mut cmd = self.create_command();
        cmd.args([
            "-y", "-hide_banner", "-loglevel", "error",
            "-ss", &format!("{:.3}", start_sec),
            "-t", &format!("{:.3}", sample_dur),
            "-i", &resolved,
        ]);

        let is_target_mb = mode == "target_mb" && target_mb.unwrap_or(0.0) > 0.5;
        if is_target_mb {
            let mb = target_mb.unwrap_or(24.0).clamp(1.0, 40000.0);
            let total_kbps = (mb * 8192.0 * 0.92) / total_dur;
            let audio_kbps = Self::estimate_audio_kbps_for_target(&opts, total_kbps);
            let video_kbps = (total_kbps - audio_kbps).max(120.0).round() as u32;
            for a in Self::build_vbr_video_args(&enc_name, codec, video_kbps, speed_preset, use_10bit, encoder_tune) {
                cmd.arg(a);
            }
            for a in Self::build_compress_audio_args(&opts, audio_kbps as u32, is_webm) {
                cmd.arg(a);
            }
        } else {
            for a in enc_args {
                cmd.arg(a);
            }
            for a in Self::build_compress_audio_args(&opts, 192, is_webm) {
                cmd.arg(a);
            }
        }

        if let Some(vf) = Self::build_compress_vf_with_fps(&opts, meta.fps) {
            cmd.args(["-vf", &vf]);
        }
        if opts.strip_metadata {
            cmd.args(["-map_metadata", "-1"]);
        }
        cmd.args(["-pix_fmt", pix_fmt, &sample_path_str]);

        let output = cmd.output().await?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            let _ = tokio::fs::remove_file(&sample_path).await;
            let _ = tokio::fs::remove_file(&orig_sample_path).await;
            return Err(anyhow!("Error al generar vista previa: {}", err.trim()));
        }

        let sample_bytes = tokio::fs::metadata(&sample_path).await.map(|m| m.len()).unwrap_or(0);
        let eff_total = match (opts.trim_start, opts.trim_end) {
            (Some(s), Some(e)) if e > s => (e - s).max(1.0),
            (Some(s), None) if total_dur > s => (total_dur - s).max(1.0),
            (None, Some(e)) => e.min(total_dur).max(1.0),
            _ => total_dur,
        };
        let estimated_total_bytes = ((sample_bytes as f64 / sample_dur.max(0.5)) * eff_total).round() as u64;

        Ok(CompressPreviewResult {
            sample_path: sample_path_str,
            sample_bytes,
            sample_duration: sample_dur,
            estimated_total_bytes,
            encoder_used: if use_10bit { format!("{} (10-bit)", enc_name) } else { enc_name },
            original_sample_path: if orig_ok { orig_sample_path_str } else { String::new() },
            original_sample_bytes,
        })
    }

    fn parse_ffmpeg_video_kb(stderr: &str) -> Option<f64> {
        for line in stderr.lines().rev() {
            if let Some(pos) = line.find("video:") {
                let after = &line[pos + 6..];
                let num_str: String = after
                    .trim_start()
                    .chars()
                    .take_while(|c| c.is_ascii_digit() || *c == '.')
                    .collect();
                if let Ok(kb) = num_str.parse::<f64>() {
                    if kb > 0.0 {
                        return Some(kb);
                    }
                }
            }
            if let Some(pos) = line.find("Lsize=") {
                let after = &line[pos + 6..];
                let num_str: String = after
                    .trim_start()
                    .chars()
                    .take_while(|c| c.is_ascii_digit() || *c == '.')
                    .collect();
                if let Ok(kb) = num_str.parse::<f64>() {
                    if kb > 0.0 {
                        return Some(kb);
                    }
                }
            }
        }
        None
    }

    /// Pure planner for Smart <2GB compression using Option A fallback (Resolution first: 1080p30 before 720p30).
    pub fn compute_smart_2gb_plan(
        analysis: &VideoCompressionAnalysis,
        complexity_factor: f64,
        samples_analyzed: usize,
    ) -> SmartCompress2GbPlan {
        const MAX_TARGET_MB: f64 = 1950.0;
        let duration = analysis.duration_seconds.max(1.0);
        let orig_mb = (analysis.file_size_bytes as f64) / (1024.0 * 1024.0);
        let src_w = analysis.width.max(16) as f64;
        let src_h = analysis.height.max(16) as f64;
        let src_fps = analysis.fps.clamp(15.0, 120.0);
        let cf = complexity_factor.clamp(0.72, 1.35);

        let complexity_label = if cf < 0.85 {
            "Baja (escenas estáticas / charla)".to_string()
        } else if cf < 1.08 {
            "Media (movimiento moderado)".to_string()
        } else if cf < 1.24 {
            "Alta (gameplay / movimiento frecuente)".to_string()
        } else {
            "Muy Alta (acción intensa)".to_string()
        };

        let audio_mode = if duration > 14400.0 {
            "aac_128".to_string()
        } else {
            "aac_192".to_string()
        };
        let audio_kbps = if duration > 14400.0 { 128.0 } else { 192.0 };

        // Option A tiers:
        // 1) Original resolution & FPS
        // 2) Keep resolution (capped at 1080p if >1080p) and reduce FPS to 30
        // 3) 720p @ 30fps
        // 4) 480p @ 30fps (extreme multi-hour fallback)
        struct Tier {
            w: f64,
            h: f64,
            fps: f64,
            max_height: Option<u32>,
            max_fps: Option<u32>,
            reason: Option<String>,
        }

        let mut tiers: Vec<Tier> = vec![Tier {
            w: src_w,
            h: src_h,
            fps: src_fps,
            max_height: None,
            max_fps: None,
            reason: None,
        }];

        if src_fps > 35.0 {
            let cap_h = if analysis.height > 1080 { Some(1080) } else { None };
            let (tw, th) = if let Some(mh) = cap_h {
                let scale = (mh as f64) / src_h;
                ((src_w * scale).round(), mh as f64)
            } else {
                (src_w, src_h)
            };
            tiers.push(Tier {
                w: tw,
                h: th,
                fps: 30.0,
                max_height: cap_h,
                max_fps: Some(30),
                reason: Some(format!(
                    "Opción A: se bajó a {}p30 para no entrar en zona roja bajo 2 GB",
                    th.round() as u32
                )),
            });
        }

        if analysis.height > 720 {
            let scale = 720.0 / src_h;
            let tw = (src_w * scale).round();
            let tfps = src_fps.min(30.0);
            tiers.push(Tier {
                w: tw,
                h: 720.0,
                fps: tfps,
                max_height: Some(720),
                max_fps: if src_fps > 35.0 { Some(30) } else { None },
                reason: Some("Opción A: duración muy larga, ajustado a 720p30 para evitar zona roja bajo 2 GB".to_string()),
            });
        }

        if analysis.height > 480 {
            let scale = 480.0 / src_h;
            let tw = (src_w * scale).round();
            let tfps = src_fps.min(30.0);
            tiers.push(Tier {
                w: tw,
                h: 480.0,
                fps: tfps,
                max_height: Some(480),
                max_fps: if src_fps > 35.0 { Some(30) } else { None },
                reason: Some("Opción A: duración extrema, ajustado a 480p30 para evitar zona roja bajo 2 GB".to_string()),
            });
        }

        let mut chosen = &tiers[tiers.len() - 1];
        let mut chosen_target_mb = MAX_TARGET_MB;
        let mut chosen_target_kbps = (MAX_TARGET_MB * 8192.0) / duration;
        let mut chosen_zone = "yellow".to_string();

        for tier in &tiers {
            let eff_pixels_sec = tier.w * tier.h * tier.fps.clamp(15.0, 120.0).powf(0.75);
            let optimal_min_kbps = (eff_pixels_sec * 0.045 / 1000.0) * cf + audio_kbps;
            let acceptable_min_kbps = optimal_min_kbps * 0.68;
            // Target just above red boundary so it compresses as much as possible without entering red
            let safe_floor_kbps = acceptable_min_kbps * 1.06;
            let safe_floor_mb = (safe_floor_kbps * duration) / 8192.0;

            if safe_floor_mb <= MAX_TARGET_MB || std::ptr::eq(tier, &tiers[tiers.len() - 1]) {
                chosen = tier;
                let mut target_mb = safe_floor_mb.min(MAX_TARGET_MB);
                if orig_mb > 1.0 && orig_mb <= MAX_TARGET_MB && target_mb > orig_mb * 0.90 {
                    // Already under 2 GB: still aim for safe compression without exceeding 90% of original
                    target_mb = (orig_mb * 0.85).max(1.0);
                }
                chosen_target_mb = (target_mb * 10.0).round() / 10.0;
                chosen_target_kbps = (chosen_target_mb * 8192.0) / duration;
                chosen_zone = if chosen_target_kbps >= optimal_min_kbps {
                    "green".to_string()
                } else if chosen_target_kbps >= acceptable_min_kbps {
                    "yellow".to_string()
                } else {
                    "red".to_string()
                };
                break;
            }
        }

        let kept_original_res_fps = chosen.max_height.is_none() && chosen.max_fps.is_none();
        let res_tag = match (chosen.max_height, chosen.max_fps) {
            (None, None) => format!("{}p{}", analysis.height, src_fps.round() as u32),
            (None, Some(f)) => format!("{}p{}", analysis.height, f),
            (Some(h), Some(f)) => format!("{}p{}", h, f),
            (Some(h), None) => format!("{}p{}", h, src_fps.round() as u32),
        };
        let summary_label = format!(
            "🧠 Inteligente <2GB • {} HEVC 10-bit (~{} MB)",
            res_tag,
            chosen_target_mb.round() as u64
        );

        SmartCompress2GbPlan {
            analysis: analysis.clone(),
            codec: "hevc".to_string(),
            bit_depth: "10bit".to_string(),
            target_mb: chosen_target_mb,
            target_bitrate_kbps: (chosen_target_kbps * 10.0).round() / 10.0,
            max_height: chosen.max_height,
            max_fps: chosen.max_fps,
            audio_mode,
            complexity_factor: (cf * 100.0).round() / 100.0,
            complexity_label,
            samples_analyzed,
            kept_original_res_fps,
            fallback_reason: chosen.reason.clone(),
            quality_zone: chosen_zone,
            summary_label,
        }
    }

    /// Samples multiple points across the full video (10%-92%) to measure real complexity
    /// and returns the optimal <2GB compression plan without entering the red quality zone.
    pub async fn plan_smart_2gb_compression(
        &self,
        app: Option<&tauri::AppHandle>,
        job_id: &str,
        input: &str,
    ) -> Result<SmartCompress2GbPlan> {
        let emit_progress = |step: usize, total_steps: usize, percent: f64, stage: String| {
            if let Some(a) = app {
                let _ = a.emit(
                    "smart-compress-progress",
                    SmartCompressProgress {
                        job_id: job_id.to_string(),
                        step,
                        total_steps,
                        percent,
                        stage,
                    },
                );
            }
        };

        emit_progress(0, 6, 5.0, "Analizando metadatos del vídeo...".to_string());
        let analysis = self.analyze_video_for_compression(input).await?;
        let duration = analysis.duration_seconds.max(1.0);

        let sample_fractions: Vec<f64> = if duration < 30.0 {
            vec![0.2, 0.65]
        } else if duration < 90.0 {
            vec![0.15, 0.45, 0.78]
        } else {
            vec![0.10, 0.26, 0.42, 0.58, 0.75, 0.92]
        };
        let total_steps = sample_fractions.len();
        let sample_dur = duration.min(2.5).max(1.0);

        let mut measured_kbps: Vec<f64> = Vec::new();
        for (idx, frac) in sample_fractions.iter().enumerate() {
            let pct_label = (frac * 100.0).round() as u32;
            let progress_pct = 10.0 + ((idx as f64) / (total_steps as f64)) * 80.0;
            emit_progress(
                idx + 1,
                total_steps,
                progress_pct,
                format!("Muestreando tramo {}/{} ({}%)...", idx + 1, total_steps, pct_label),
            );

            let seek_sec = (duration * frac).min((duration - sample_dur).max(0.0));
            let mut cmd = self.create_command();
            cmd.args([
                "-hide_banner",
                "-ss",
                &format!("{:.2}", seek_sec),
                "-t",
                &format!("{:.2}", sample_dur),
                "-i",
                &analysis.file_path,
                "-an",
                "-sn",
                "-dn",
                "-c:v",
                "libx265",
                "-preset",
                "ultrafast",
                "-crf",
                "24",
                "-f",
                "null",
                "-",
            ]);
            let out = cmd.output().await;
            let kb_opt = match out {
                Ok(o) if o.status.success() => {
                    let stderr = String::from_utf8_lossy(&o.stderr);
                    Self::parse_ffmpeg_video_kb(&stderr)
                }
                _ => {
                    // Fallback to libx264 probe if libx265 is unavailable
                    let mut cmd2 = self.create_command();
                    cmd2.args([
                        "-hide_banner",
                        "-ss",
                        &format!("{:.2}", seek_sec),
                        "-t",
                        &format!("{:.2}", sample_dur),
                        "-i",
                        &analysis.file_path,
                        "-an",
                        "-sn",
                        "-dn",
                        "-c:v",
                        "libx264",
                        "-preset",
                        "ultrafast",
                        "-crf",
                        "23",
                        "-f",
                        "null",
                        "-",
                    ]);
                    match cmd2.output().await {
                        Ok(o2) if o2.status.success() => {
                            let stderr2 = String::from_utf8_lossy(&o2.stderr);
                            Self::parse_ffmpeg_video_kb(&stderr2).map(|k| k * 0.78)
                        }
                        _ => None,
                    }
                }
            };

            if let Some(kb) = kb_opt {
                let kbps = (kb * 8.0) / sample_dur;
                if kbps > 10.0 {
                    measured_kbps.push(kbps);
                }
            }
        }

        let complexity_factor = if measured_kbps.is_empty() {
            1.0
        } else {
            measured_kbps.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let p85_idx = ((measured_kbps.len() as f64) * 0.85)
                .floor()
                .clamp(0.0, (measured_kbps.len() - 1) as f64) as usize;
            let p85_kbps = measured_kbps[p85_idx];
            let baseline_video_kbps = (analysis.recommended_hevc_min_kbps - 160.0).max(200.0);
            (p85_kbps / baseline_video_kbps).clamp(0.72, 1.35)
        };

        let plan = Self::compute_smart_2gb_plan(&analysis, complexity_factor, measured_kbps.len());
        emit_progress(total_steps, total_steps, 100.0, plan.summary_label.clone());
        Ok(plan)
    }
}

#[cfg(test)]
mod smart_2gb_tests {
    use super::*;

    fn sample_analysis(duration_seconds: f64, width: u32, height: u32, fps: f64, size_gb: f64) -> VideoCompressionAnalysis {
        let file_size_bytes = (size_gb * 1024.0 * 1024.0 * 1024.0) as u64;
        VideoCompressionAnalysis {
            file_path: "test.mp4".to_string(),
            file_size_bytes,
            duration_seconds,
            width,
            height,
            fps,
            video_codec: "h264".to_string(),
            current_bitrate_kbps: (file_size_bytes as f64 * 8.0) / (duration_seconds * 1000.0),
            recommended_h264_min_kbps: 3500.0,
            recommended_hevc_min_kbps: 2200.0,
            max_lossless_save_h264_pct: 40.0,
            max_lossless_save_hevc_pct: 55.0,
            already_highly_compressed: false,
        }
    }

    #[test]
    fn keeps_1080p60_for_two_hour_stream_under_2gb() {
        let analysis = sample_analysis(7200.0, 1920, 1080, 60.0, 6.0);
        let plan = FfmpegEngine::compute_smart_2gb_plan(&analysis, 1.0, 6);
        assert!(plan.kept_original_res_fps);
        assert_eq!(plan.max_height, None);
        assert_eq!(plan.max_fps, None);
        assert!(plan.target_mb <= 1950.0);
        assert_ne!(plan.quality_zone, "red");
    }

    #[test]
    fn applies_option_a_1080p30_before_720p_for_three_hour_stream() {
        let analysis = sample_analysis(10800.0, 1920, 1080, 60.0, 9.0);
        let plan = FfmpegEngine::compute_smart_2gb_plan(&analysis, 1.0, 6);
        assert!(!plan.kept_original_res_fps);
        assert_eq!(plan.max_height, None);
        assert_eq!(plan.max_fps, Some(30));
        assert!(plan.target_mb <= 1950.0);
        assert_ne!(plan.quality_zone, "red");
    }

    #[test]
    fn applies_720p30_for_very_long_eight_hour_stream() {
        let analysis = sample_analysis(28800.0, 1920, 1080, 60.0, 22.0);
        let plan = FfmpegEngine::compute_smart_2gb_plan(&analysis, 1.0, 6);
        assert!(!plan.kept_original_res_fps);
        assert_eq!(plan.max_height, Some(720));
        assert_eq!(plan.max_fps, Some(30));
        assert_eq!(plan.audio_mode, "aac_128");
        assert!(plan.target_mb <= 1950.0);
        assert_ne!(plan.quality_zone, "red");
    }
}

