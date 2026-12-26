use crate::commands::downloads::{find_python_binary, find_script_path};
use crate::engine::{self, FilmstripFrame};
use crate::AppState;
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn export_vertical_video(
    input: String,
    output: String,
    start_sec: f64,
    end_sec: f64,
    split_screen: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .ffmpeg
        .export_vertical_9_16(&input, &output, start_sec, end_sec, split_screen)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn lossless_cut(
    input: String,
    output: String,
    start_sec: f64,
    end_sec: f64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .ffmpeg
        .lossless_cut(&input, &output, start_sec, end_sec)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_video_metadata(
    path: String,
    state: State<'_, AppState>,
) -> Result<engine::VideoMetadata, String> {
    state.ffmpeg.get_video_metadata(&path).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn extract_video_frame(
    path: String,
    time_seconds: f64,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.ffmpeg.extract_video_frame(&path, time_seconds).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn detect_video_hype(
    app_handle: AppHandle,
    path: String,
    duration_seconds: f64,
    state: State<'_, AppState>,
) -> Result<engine::HypeDetectionResult, String> {
    state.ffmpeg.detect_audio_hype_peaks(Some(&app_handle), &path, duration_seconds).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn export_pro_framed_clip(
    app: tauri::AppHandle,
    params: engine::ProFramingParams,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.ffmpeg.export_pro_framed_clip(params, Some(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn export_studio_composition(
    app: tauri::AppHandle,
    params: engine::StudioExportParams,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.ffmpeg.export_studio_composition(params, Some(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cancel_studio_export(state: State<'_, AppState>) -> Result<(), String> {
    state.ffmpeg.cancel_studio_export().await;
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SubtitleWord {
    pub word: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SubtitlePhrase {
    pub index: usize,
    pub start: f64,
    pub end: f64,
    pub text: String,
    pub words: Vec<SubtitleWord>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AiSubtitleResult {
    pub success: bool,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub total_phrases: usize,
    #[serde(default)]
    pub phrases: Vec<SubtitlePhrase>,
    #[serde(default)]
    pub ass_path: String,
    #[serde(default)]
    pub srt_path: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct WhisperHardwareStatus {
    pub hardware_info: String,
    pub is_cuda: bool,
    pub cached_models: Vec<String>,
}

#[tauri::command]
pub async fn get_whisper_status() -> Result<WhisperHardwareStatus, String> {
    let mut cached_models = Vec::new();
    let user_profile = std::env::var("USERPROFILE").unwrap_or_default();
    let hub_path = std::path::Path::new(&user_profile)
        .join(".cache")
        .join("huggingface")
        .join("hub");

    if hub_path.exists() {
        if let Ok(entries) = std::fs::read_dir(hub_path) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.contains("whisper") {
                    if name.contains("large-v3-turbo") && !cached_models.contains(&"large-v3-turbo".to_string()) {
                        cached_models.push("large-v3-turbo".to_string());
                    } else if name.contains("small") && !cached_models.contains(&"small".to_string()) {
                        cached_models.push("small".to_string());
                    } else if name.contains("base") && !cached_models.contains(&"base".to_string()) {
                        cached_models.push("base".to_string());
                    } else if name.contains("tiny") && !cached_models.contains(&"tiny".to_string()) {
                        cached_models.push("tiny".to_string());
                    } else if name.contains("medium") && !cached_models.contains(&"medium".to_string()) {
                        cached_models.push("medium".to_string());
                    }
                }
            }
        }
    }

    if cached_models.is_empty() {
        cached_models.push("base".to_string());
    }

    // Dynamic hardware info check
    let (hardware_info, is_cuda) = {
        let mut nvsmi = std::process::Command::new("nvidia-smi");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            nvsmi.creation_flags(0x08000000);
        }
        nvsmi.args(["--query-gpu=name", "--format=csv,noheader"]);
        if let Ok(output) = nvsmi.output() {
            if output.status.success() {
                let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !name.is_empty() {
                    (format!("GPU: {} (CUDA / INT8)", name), true)
                } else {
                    ("CPU (Aceleración INT8 Multi-núcleo)".to_string(), false)
                }
            } else {
                ("CPU (Aceleración INT8 Multi-núcleo)".to_string(), false)
            }
        } else {
            ("CPU (Aceleración INT8 Multi-núcleo)".to_string(), false)
        }
    };

    Ok(WhisperHardwareStatus {
        hardware_info,
        is_cuda,
        cached_models,
    })
}

#[tauri::command]
pub async fn export_subtitles_to_file(source_path: String, target_path: String) -> Result<String, String> {
    let src_trim = source_path.trim();
    let tgt_trim = target_path.trim();
    if src_trim.is_empty()
        || tgt_trim.is_empty()
        || src_trim.chars().any(|c| c.is_control())
        || tgt_trim.chars().any(|c| c.is_control())
    {
        return Err("Ruta de subtítulos inválida.".to_string());
    }
    let src = std::path::Path::new(src_trim);
    let target = std::path::Path::new(tgt_trim);
    if src.components().any(|c| matches!(c, std::path::Component::ParentDir))
        || target.components().any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Ruta no permitida.".to_string());
    }
    let is_sub_ext = |p: &std::path::Path| {
        matches!(
            p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str(),
            "srt" | "ass" | "vtt"
        )
    };
    if !is_sub_ext(src) || !is_sub_ext(target) {
        return Err("Solo se permiten archivos de subtítulos (.srt, .ass, .vtt).".to_string());
    }
    if !src.is_file() {
        return Err("El archivo de subtítulos no existe.".to_string());
    }
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::copy(src, target).map_err(|e| format!("Error al exportar subtítulos: {}", e))?;
    Ok(tgt_trim.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn export_subtitles_alpha_clip(
    app: AppHandle,
    state: State<'_, AppState>,
    ass_path: Option<String>,
    subtitle_text: Option<String>,
    start_seconds: f64,
    end_seconds: f64,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<f64>,
    output_path: String,
) -> Result<String, String> {
    let w = width.unwrap_or(1080);
    let h = height.unwrap_or(1920);
    state
        .ffmpeg
        .export_subtitles_alpha(
            Some(&app),
            ass_path.as_deref(),
            subtitle_text.as_deref(),
            start_seconds,
            end_seconds,
            w,
            h,
            fps,
            &output_path,
        )
        .await
        .map_err(|e| format!("Error al exportar subtítulos transparentes: {}", e))?;
    Ok(output_path)
}

#[tauri::command]
pub async fn cancel_subtitles_alpha_export(
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.ffmpeg.cancel_subtitle_export().await;
    Ok(())
}

#[tauri::command]
pub async fn render_subtitle_preview_frame(
    state: State<'_, AppState>,
    ass_path: String,
    time_seconds: f64,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<String, String> {
    let w = width.unwrap_or(1080);
    let h = height.unwrap_or(1920);
    state
        .ffmpeg
        .render_subtitle_preview_frame(&ass_path, time_seconds, w, h)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn generate_ai_subtitles(
    video_path: String,
    start_seconds: f64,
    end_seconds: f64,
    model: Option<String>,
    language: Option<String>,
    style: Option<String>,
    words_per_phrase: Option<u32>,
    max_lines: Option<u32>,
    line_wrap_mode: Option<String>,
    position_x: Option<f64>,
    position_y: Option<f64>,
    font_name: Option<String>,
    font_size: Option<u32>,
    primary_color: Option<String>,
    secondary_color: Option<String>,
    outline_color: Option<String>,
    outline_width: Option<f64>,
    uppercase: Option<bool>,
    highlight_mode: Option<String>,
    animation: Option<String>,
    phrases_json: Option<String>,
    aspect_ratio: Option<String>,
    gemini_api_key: Option<String>,
    groq_api_key: Option<String>,
    state: State<'_, AppState>,
) -> Result<AiSubtitleResult, String> {
    let python_bin = find_python_binary().await;
    let script_path = find_script_path("whisper_transcribe.py")
        .ok_or_else(|| "No se encontró el script de Whisper en scripts/whisper_transcribe.py".to_string())?;

    let temp_dir = std::env::temp_dir();
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    let output_json = temp_dir.join(format!("twik_sub_{}.json", timestamp));
    let output_ass = temp_dir.join(format!("twik_sub_{}.ass", timestamp));

    let mut cmd = tokio::process::Command::new(&python_bin);
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

    cmd.arg(&script_path)
        .arg("--ffmpeg-bin")
        .arg(state.ffmpeg.get_path())
        .arg("--video")
        .arg(&video_path)
        .arg("--start")
        .arg(format!("{:.3}", start_seconds))
        .arg("--end")
        .arg(format!("{:.3}", end_seconds))
        .arg("--output-json")
        .arg(&output_json)
        .arg("--output-ass")
        .arg(&output_ass)
        .arg("--model")
        .arg(model.unwrap_or_else(|| "large-v3-turbo".to_string()))
        .arg("--language")
        .arg(language.unwrap_or_else(|| "auto".to_string()))
        .arg("--style")
        .arg(style.unwrap_or_else(|| "hormozi".to_string()))
        .arg("--words-per-phrase")
        .arg(words_per_phrase.unwrap_or(4).to_string())
        .arg("--max-lines")
        .arg(max_lines.unwrap_or(1).to_string())
        .arg("--line-wrap-mode")
        .arg(line_wrap_mode.unwrap_or_else(|| "balanced".to_string()));

    if let Some(px) = position_x {
        cmd.arg("--position-x").arg(format!("{:.2}", px));
    }
    if let Some(py) = position_y {
        cmd.arg("--position-y").arg(format!("{:.2}", py));
    }
    if let Some(ref fn_name) = font_name {
        if !fn_name.trim().is_empty() {
            cmd.arg("--font-name").arg(fn_name);
        }
    }
    if let Some(fs) = font_size {
        cmd.arg("--font-size").arg(fs.to_string());
    }
    if let Some(ref pc) = primary_color {
        if !pc.trim().is_empty() {
            cmd.arg("--primary-color").arg(pc);
        }
    }
    if let Some(ref sc) = secondary_color {
        if !sc.trim().is_empty() {
            cmd.arg("--secondary-color").arg(sc);
        }
    }
    if let Some(ref oc) = outline_color {
        if !oc.trim().is_empty() {
            cmd.arg("--outline-color").arg(oc);
        }
    }
    if let Some(ow) = outline_width {
        cmd.arg("--outline-width").arg(format!("{:.1}", ow));
    }
    if let Some(uc) = uppercase {
        cmd.arg("--uppercase").arg(if uc { "1" } else { "0" });
    }
    if let Some(ref hm) = highlight_mode {
        if !hm.trim().is_empty() {
            cmd.arg("--highlight-mode").arg(hm);
        }
    }
    if let Some(ref anim) = animation {
        if !anim.trim().is_empty() {
            cmd.arg("--animation").arg(anim);
        }
    }

    if let Some(ar) = aspect_ratio {
        cmd.arg("--aspect-ratio").arg(ar);
    }

    let (stored_gemini, stored_groq) = crate::services::secrets::get_ai_api_keys();
    let effective_gemini = gemini_api_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
        .or(stored_gemini);
    if let Some(ref key) = effective_gemini {
        cmd.env("TWIKHUB_GEMINI_API_KEY", key);
    }

    let effective_groq = groq_api_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
        .or(stored_groq);
    if let Some(ref key) = effective_groq {
        cmd.env("TWIKHUB_GROQ_API_KEY", key);
    }

    let mut temp_phrases_file: Option<std::path::PathBuf> = None;
    if let Some(pj) = phrases_json {
        if !pj.trim().is_empty() {
            let phrases_file = temp_dir.join(format!("twik_phrases_input_{}.json", timestamp));
            std::fs::write(&phrases_file, pj.as_bytes())
                .map_err(|e| format!("Error al escribir archivo temporal de frases: {}", e))?;
            cmd.arg("--phrases-json").arg(&phrases_file);
            temp_phrases_file = Some(phrases_file);
        }
    }

    // Clean up stale Whisper/subtitle temp files older than 24 hours
    if let Ok(entries) = std::fs::read_dir(&temp_dir) {
        let cutoff = std::time::SystemTime::now()
            .checked_sub(std::time::Duration::from_secs(24 * 3600))
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let is_whisper_tmp = (name.starts_with("twik_sub_") || name.starts_with("twik_phrases_input_"))
                && (name.ends_with(".json") || name.ends_with(".ass") || name.ends_with(".srt"));
            if is_whisper_tmp {
                if let Ok(meta) = entry.metadata() {
                    if let Ok(modified) = meta.modified() {
                        if modified < cutoff {
                            let _ = std::fs::remove_file(entry.path());
                        }
                    }
                }
            }
        }
    }

    let out = cmd.output().await.map_err(|e| format!("Error al ejecutar Whisper: {}", e))?;
    if let Some(ref pf) = temp_phrases_file {
        let _ = std::fs::remove_file(pf);
    }
    if !out.status.success() && !output_json.exists() {
        let err_text = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Whisper falló: {}", err_text));
    }

    if output_json.exists() {
        let content = std::fs::read_to_string(&output_json).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&output_json);
        let res: AiSubtitleResult = serde_json::from_str(&content).map_err(|e| format!("JSON parse error: {} -> {}", e, content))?;
        if !res.success {
            return Err(res.error.unwrap_or_else(|| "Error desconocido en Whisper".to_string()));
        }
        return Ok(res);
    }

    Err("Whisper no generó el archivo de subtítulos.".to_string())
}

#[tauri::command]
pub async fn extract_video_thumbnail(
    path: String,
    time_seconds: Option<f64>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.ffmpeg.extract_video_thumbnail(&path, time_seconds).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn extract_video_audio(
    input_path: String,
    output_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.ffmpeg.extract_audio_track(&input_path, &output_path).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn generate_filmstrip_thumbnails(
    path: String,
    count: Option<usize>,
    duration: Option<f64>,
    state: State<'_, AppState>,
) -> Result<Vec<FilmstripFrame>, String> {
    state
        .ffmpeg
        .generate_filmstrip(&path, count.unwrap_or(10), duration.unwrap_or(0.0))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn verify_media_integrity(
    path: String,
    state: State<'_, AppState>,
) -> Result<engine::ffmpeg::MediaIntegrityResult, String> {
    state.ffmpeg.verify_media_integrity(&path).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn extract_audio_to_format(
    input_path: String,
    format: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let ext = match format.trim().to_lowercase().as_str() {
        "wav" => "wav",
        "flac" => "flac",
        _ => "mp3",
    };
    let in_p = std::path::Path::new(&input_path);
    let stem = in_p.file_stem().and_then(|s| s.to_str()).unwrap_or("audio");
    let parent = in_p.parent().unwrap_or_else(|| std::path::Path::new("."));
    let out_path = parent.join(format!("{}_audio.{}", stem, ext));
    let out_str = out_path.to_string_lossy().to_string();
    state
        .ffmpeg
        .extract_audio_from_video(&input_path, &out_str, ext)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn capture_video_frame_png(
    input_path: String,
    timestamp_sec: f64,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let in_p = std::path::Path::new(&input_path);
    let stem = in_p.file_stem().and_then(|s| s.to_str()).unwrap_or("frame");
    let parent = in_p.parent().unwrap_or_else(|| std::path::Path::new("."));
    let out_path = parent.join(format!("{}_frame_{:.0}s.png", stem, timestamp_sec.max(0.0)));
    let out_str = out_path.to_string_lossy().to_string();
    state
        .ffmpeg
        .capture_video_frame(&input_path, &out_str, timestamp_sec)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn detect_audio_silences(
    input_path: String,
    noise_db: Option<f64>,
    min_duration_sec: Option<f64>,
    state: State<'_, AppState>,
) -> Result<Vec<engine::ffmpeg::SilenceSegment>, String> {
    state
        .ffmpeg
        .detect_audio_silences(&input_path, noise_db.unwrap_or(-32.0), min_duration_sec.unwrap_or(1.5))
        .await
        .map_err(|e| e.to_string())
}
