use super::*;
use anyhow::{anyhow, Result};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};

impl FfmpegEngine {
    /// Export subtitles on a pure transparent background (ProRes 4444 MOV with Alpha Channel)
    /// Perfect for overlaying directly in DaVinci Resolve, Premiere Pro, Final Cut, etc.
    pub async fn export_subtitles_alpha(
        &self,
        app_handle: Option<&tauri::AppHandle>,
        subtitle_ass_path: Option<&str>,
        subtitle_text: Option<&str>,
        start_seconds: f64,
        end_seconds: f64,
        width: u32,
        height: u32,
        fps: Option<f64>,
        output_path: &str,
    ) -> Result<()> {
        let duration = (end_seconds - start_seconds).max(0.1);
        let target = std::path::Path::new(output_path);
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        // Target framerate defaults to 60fps for maximum animation smoothness, matching 60fps streams
        let target_fps = fps.unwrap_or(60.0).round().clamp(24.0, 60.0) as u32;

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-threads")
            .arg("0")
            .arg("-f")
            .arg("lavfi")
            .arg("-i")
            .arg(format!("color=c=black@0.0:s={}x{}:r={}:d={:.3},format=yuva444p10le", width, height, target_fps, duration));

        let mut temp_ass_file: Option<std::path::PathBuf> = None;
        let mut effective_ass_path: Option<String> = None;

        if let Some(ass_path) = subtitle_ass_path {
            if !ass_path.trim().is_empty() && std::path::Path::new(ass_path).exists() {
                // Adapt ASS coordinates/PlayRes to target canvas resolution (e.g. 1920x1080 vs 1080x1920)
                if let Ok(adapted) = Self::adapt_ass_for_resolution(ass_path, width, height) {
                    if adapted != std::path::PathBuf::from(ass_path) {
                        temp_ass_file = Some(adapted.clone());
                    }
                    effective_ass_path = Some(adapted.to_string_lossy().to_string());
                } else {
                    effective_ass_path = Some(ass_path.to_string());
                }
            }
        }

        if let Some(ref ass_path) = effective_ass_path {
            let escaped_ass = Self::escape_filter_path(ass_path);
            let fonts_opt = Self::resolve_fonts_dir()
                .map(|f| format!(":fontsdir={}", f))
                .unwrap_or_default();
            cmd.arg("-vf").arg(format!("subtitles={}{}:alpha=1,format=yuva444p10le", escaped_ass, fonts_opt));
        } else if let Some(txt) = subtitle_text {
            let safe_sub = Self::escape_drawtext_value(txt);
            let font_sz = if height <= 1080 { 46 } else { 68 };
            cmd.arg("-vf").arg(format!(
                "drawtext=text={}:expansion=none:fontcolor=0xffd700:fontsize={}:borderw=5:bordercolor=black:x=(w-text_w)/2:y=(h-text_h)/2,format=yuva444p10le",
                safe_sub, font_sz
            ));
        }

        cmd.arg("-c:v")
            .arg("prores_ks")
            .arg("-profile:v")
            .arg("4444")
            .arg("-vendor")
            .arg("appl")
            .arg("-pix_fmt")
            .arg("yuva444p10le")
            .arg("-progress")
            .arg("pipe:1")
            .arg(output_path);

        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        self.subtitle_cancelled.store(false, Ordering::SeqCst);

        let mut child = cmd.spawn()?;
        *self.active_subtitle_pid.lock() = child.id();
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("No se pudo capturar stdout de FFmpeg"))?;
        let mut reader = tokio::io::BufReader::new(stdout).lines();

        let stderr = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut err_buf = Vec::new();
            if let Some(mut err_stream) = stderr {
                let _ = err_stream.read_to_end(&mut err_buf).await;
            }
            String::from_utf8_lossy(&err_buf).to_string()
        });

        if let Some(app) = app_handle {
            let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                percent: 0.0,
                current_seconds: 0.0,
                total_seconds: duration,
                fps: 0.0,
                status: "Iniciando renderizado ProRes 4444...".to_string(),
            });
        }

        let mut last_reported_pct = 0.0f64;
        let mut cur_fps = 0.0f64;

        while let Ok(Some(line)) = reader.next_line().await {
            if self.subtitle_cancelled.load(Ordering::SeqCst) {
                break;
            }
            let trimmed = line.trim();
            if trimmed.starts_with("fps=") {
                if let Ok(f) = trimmed["fps=".len()..].trim().parse::<f64>() {
                    cur_fps = f;
                }
            } else if trimmed.starts_with("out_time_us=") {
                if let Ok(us) = trimmed["out_time_us=".len()..].trim().parse::<f64>() {
                    let cur_sec = (us / 1_000_000.0).max(0.0);
                    let pct = ((cur_sec / duration) * 100.0).clamp(0.0, 99.5);
                    if pct - last_reported_pct >= 0.5 || pct >= 99.0 {
                        last_reported_pct = pct;
                        if let Some(app) = app_handle {
                            let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                                percent: pct,
                                current_seconds: cur_sec.min(duration),
                                total_seconds: duration,
                                fps: cur_fps,
                                status: format!("Exportando ProRes 4444 @ {}fps (Velocidad: {:.1} fps)...", target_fps, cur_fps),
                            });
                        }
                    }
                }
            } else if trimmed == "progress=end" {
                break;
            }
        }

        let is_cancelled = self.subtitle_cancelled.load(Ordering::SeqCst);
        if is_cancelled {
            let _ = child.kill().await;
        }

        let wait_res = child.wait().await;
        *self.active_subtitle_pid.lock() = None;

        // Cleanup temporary adapted ASS file if created
        if let Some(tmp) = temp_ass_file {
            let _ = std::fs::remove_file(tmp);
        }

        if is_cancelled {
            let _ = std::fs::remove_file(output_path);
            if let Some(app) = app_handle {
                let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                    percent: 0.0,
                    current_seconds: 0.0,
                    total_seconds: duration,
                    fps: 0.0,
                    status: "Exportación cancelada".to_string(),
                });
            }
            return Err(anyhow!("Exportación cancelada por el usuario"));
        }

        let status = wait_res?;
        let err_output = stderr_task.await.unwrap_or_default();

        if !status.success() {
            if let Some(app) = app_handle {
                let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                    percent: 0.0,
                    current_seconds: 0.0,
                    total_seconds: duration,
                    fps: 0.0,
                    status: "Error al exportar".to_string(),
                });
            }
            return Err(anyhow!("FFmpeg falló al exportar los subtítulos con canal alfa transparente: {}", err_output.trim()));
        }

        if let Some(app) = app_handle {
            let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                percent: 100.0,
                current_seconds: duration,
                total_seconds: duration,
                fps: cur_fps,
                status: "¡Exportación completada con éxito!".to_string(),
            });
        }

        Ok(())
    }

    /// Renders a single transparent PNG frame of the ASS subtitles using FFmpeg + libass
    /// so the live/detailed preview matches the exact ProRes 4444 DaVinci Resolve output.
    pub async fn render_subtitle_preview_frame(
        &self,
        ass_path: &str,
        time_seconds: f64,
        width: u32,
        height: u32,
    ) -> Result<String> {
        if ass_path.trim().is_empty() || !std::path::Path::new(ass_path).exists() {
            return Err(anyhow!("No se encontró el archivo .ass para previsualizar"));
        }

        let mut temp_ass_file: Option<std::path::PathBuf> = None;
        let effective_ass_path = match Self::adapt_ass_for_resolution(ass_path, width, height) {
            Ok(adapted) => {
                if adapted != std::path::PathBuf::from(ass_path) {
                    temp_ass_file = Some(adapted.clone());
                }
                adapted.to_string_lossy().to_string()
            }
            Err(_) => ass_path.to_string(),
        };

        let escaped_ass = Self::escape_filter_path(&effective_ass_path);
        let fonts_opt = Self::resolve_fonts_dir()
            .map(|f| format!(":fontsdir={}", f))
            .unwrap_or_default();
        let ts = time_seconds.max(0.0);

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-f")
            .arg("lavfi")
            .arg("-i")
            .arg(format!("color=c=black@0.0:s={}x{}:r=30:d=0.1,format=rgba", width, height))
            .arg("-vf")
            .arg(format!(
                "setpts=PTS+{:.3}/TB,subtitles={}{}:alpha=1,format=rgba",
                ts, escaped_ass, fonts_opt
            ))
            .arg("-vframes")
            .arg("1")
            .arg("-f")
            .arg("image2pipe")
            .arg("-vcodec")
            .arg("png")
            .arg("pipe:1");

        let output = cmd.output().await;

        if let Some(tmp) = temp_ass_file {
            let _ = std::fs::remove_file(tmp);
        }

        let output = output?;
        if !output.status.success() || output.stdout.is_empty() {
            let err_msg = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("Error al renderizar vista previa con FFmpeg: {}", err_msg.trim()));
        }

        let b64 = base64_encode(&output.stdout);
        Ok(format!("data:image/png;base64,{}", b64))
    }

}

