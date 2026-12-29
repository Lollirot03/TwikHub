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
pub async fn repair_media_file(
    path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.ffmpeg.repair_media_file(&path).await.map_err(|e| e.to_string())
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
pub async fn capture_sharp_thumbnail_png(
    input_path: String,
    timestamp_sec: f64,
    aspect_mode: Option<String>,
    output_dir: Option<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state
        .ffmpeg
        .capture_sharp_thumbnail(
            &input_path,
            output_dir.as_deref(),
            timestamp_sec,
            aspect_mode.as_deref().unwrap_or("original"),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_base64_png_frame(
    base64_data: String,
    file_stem: String,
    output_dir: String,
) -> Result<String, String> {
    use base64::Engine as _;
    let trimmed = base64_data
        .trim()
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(base64_data.trim());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Imagen PNG inválida: {}", e))?;

    let safe_stem: String = file_stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let stem = if safe_stem.is_empty() { "twikhub_frame" } else { safe_stem.as_str() };

    let dir = std::path::PathBuf::from(output_dir.trim());
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("No se pudo crear la carpeta destino: {}", e))?;

    let mut out_path = dir.join(format!("{}.png", stem));
    let mut counter = 2usize;
    while out_path.exists() {
        out_path = dir.join(format!("{}_{}.png", stem, counter));
        counter += 1;
    }

    tokio::fs::write(&out_path, bytes)
        .await
        .map_err(|e| format!("No se pudo guardar el fotograma: {}", e))?;

    Ok(out_path.to_string_lossy().to_string())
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

#[derive(Debug, Clone, serde::Deserialize)]
pub struct AudioProRequest {
    pub input_path: String,
    pub output_path: String,
    pub target_lufs: Option<f64>,
    pub voice_leveling: bool,
    pub remove_silences: bool,
    pub silence_noise_db: Option<f64>,
    pub min_silence_sec: Option<f64>,
}

#[tauri::command]
pub async fn process_audio_pro(
    req: AudioProRequest,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state
        .ffmpeg
        .process_audio_pro(
            &req.input_path,
            &req.output_path,
            req.target_lufs,
            req.voice_leveling,
            req.remove_silences,
            req.silence_noise_db.unwrap_or(-32.0),
            req.min_silence_sec.unwrap_or(1.2),
        )
        .await
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct DaVinciPackRequest {
    pub composition_params: engine::StudioExportParams,
    pub pack_dir: String,
    pub pack_name: String,
    pub srt_path: Option<String>,
    pub normalize_lufs: Option<f64>,
    pub include_alpha_subs: bool,
    pub alpha_width: Option<u32>,
    pub alpha_height: Option<u32>,
    pub alpha_fps: Option<f64>,
}

#[tauri::command]
pub async fn export_davinci_resolve_pack(
    app: AppHandle,
    req: DaVinciPackRequest,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let safe_name: String = req
        .pack_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ' ' { c } else { '_' })
        .collect();
    let folder_name = safe_name.trim();
    let final_name = if folder_name.is_empty() { "DaVinci_Pack" } else { folder_name };

    let mut pack_folder = std::path::PathBuf::from(req.pack_dir.trim()).join(final_name);
    let mut counter = 2usize;
    while pack_folder.exists() {
        pack_folder = std::path::PathBuf::from(req.pack_dir.trim()).join(format!("{}_{}", final_name, counter));
        counter += 1;
    }
    tokio::fs::create_dir_all(&pack_folder)
        .await
        .map_err(|e| format!("No se pudo crear carpeta de DaVinci Pack: {}", e))?;

    let mut comp_params = req.composition_params;
    let raw_clip_out = pack_folder.join("01_clip_edit_raw.mov");
    let final_clip_out = pack_folder.join("01_clip_edit.mov");
    comp_params.output_path = if req.normalize_lufs.is_some() {
        raw_clip_out.to_string_lossy().to_string()
    } else {
        final_clip_out.to_string_lossy().to_string()
    };
    if !matches!(comp_params.output_format.as_deref(), Some("mov_pcm") | Some("mov_pcm24")) {
        comp_params.output_format = Some("mov_pcm".to_string());
    }

    let ass_path_opt = comp_params.subtitle_ass_path.clone();
    let sub_text_opt = comp_params.subtitle_text.clone();
    let total_dur: f64 = comp_params
        .segments
        .iter()
        .map(|s| (s.end - s.start).max(0.0))
        .sum();

    state
        .ffmpeg
        .export_studio_composition(comp_params, Some(&app))
        .await
        .map_err(|e| e.to_string())?;

    if let Some(lufs) = req.normalize_lufs {
        let raw_str = raw_clip_out.to_string_lossy().to_string();
        let final_str = final_clip_out.to_string_lossy().to_string();
        state
            .ffmpeg
            .process_audio_pro(&raw_str, &final_str, Some(lufs), false, false, -32.0, 1.2)
            .await
            .map_err(|e| e.to_string())?;
        let _ = tokio::fs::remove_file(&raw_clip_out).await;
    }

    if req.include_alpha_subs && (ass_path_opt.is_some() || sub_text_opt.is_some()) {
        let alpha_out = pack_folder.join("02_subtitles_alpha.mov");
        let _ = state
            .ffmpeg
            .export_subtitles_alpha(
                Some(&app),
                ass_path_opt.as_deref(),
                sub_text_opt.as_deref(),
                0.0,
                total_dur.max(1.0),
                req.alpha_width.unwrap_or(1080),
                req.alpha_height.unwrap_or(1920),
                req.alpha_fps,
                &alpha_out.to_string_lossy(),
            )
            .await;
    }

    if let Some(ref srt) = req.srt_path {
        let src = std::path::Path::new(srt.trim());
        if src.is_file() {
            let _ = tokio::fs::copy(src, pack_folder.join("03_subtitles.srt")).await;
        }
    }
    if let Some(ref ass) = ass_path_opt {
        let src = std::path::Path::new(ass.trim());
        if src.is_file() {
            let _ = tokio::fs::copy(src, pack_folder.join("04_subtitles.ass")).await;
        }
    }

    Ok(pack_folder.to_string_lossy().to_string())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SubtitleSearchHit {
    pub subtitle_path: String,
    pub video_path: Option<String>,
    pub file_name: String,
    pub start_seconds: f64,
    pub text: String,
}

fn parse_cue_timestamp_sec(raw: &str) -> Option<f64> {
    let clean = raw.trim().replace(',', ".");
    let parts: Vec<&str> = clean.split(':').collect();
    match parts.len() {
        3 => {
            let h: f64 = parts[0].parse().ok()?;
            let m: f64 = parts[1].parse().ok()?;
            let s: f64 = parts[2].parse().ok()?;
            Some(h * 3600.0 + m * 60.0 + s)
        }
        2 => {
            let m: f64 = parts[0].parse().ok()?;
            let s: f64 = parts[1].parse().ok()?;
            Some(m * 60.0 + s)
        }
        _ => None,
    }
}

fn find_matching_video_for_sub(sub_path: &std::path::Path) -> Option<String> {
    let parent = sub_path.parent()?;
    let stem = sub_path.file_stem()?.to_str()?;
    let video_exts = ["mp4", "mov", "mkv", "ts", "webm"];
    let mut candidate_stems = vec![stem.to_string()];
    for lang in ["_es", "_en", ".es", ".en"] {
        if let Some(stripped) = stem.strip_suffix(lang) {
            candidate_stems.push(stripped.to_string());
        }
    }
    for cs in candidate_stems {
        for ext in video_exts {
            let cand = parent.join(format!("{}.{}", cs, ext));
            if cand.is_file() {
                return Some(cand.to_string_lossy().to_string());
            }
        }
    }
    None
}

#[tauri::command]
pub async fn search_local_subtitles_index(
    folders: Vec<String>,
    query: String,
) -> Result<Vec<SubtitleSearchHit>, String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Ok(Vec::new());
    }

    let mut sub_files: Vec<std::path::PathBuf> = Vec::new();
    for folder in folders {
        let root = std::path::PathBuf::from(folder.trim());
        if !root.is_dir() {
            continue;
        }
        let mut stack = vec![(root, 0usize)];
        while let Some((dir, depth)) = stack.pop() {
            if sub_files.len() >= 400 {
                break;
            }
            if let Ok(rd) = std::fs::read_dir(&dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        if depth < 2 {
                            stack.push((p, depth + 1));
                        }
                    } else if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                        let lower_ext = ext.to_ascii_lowercase();
                        if lower_ext == "srt" || lower_ext == "vtt" {
                            sub_files.push(p);
                            if sub_files.len() >= 400 {
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    let mut hits: Vec<SubtitleSearchHit> = Vec::new();
    for sub in sub_files {
        if hits.len() >= 120 {
            break;
        }
        let Ok(content) = std::fs::read_to_string(&sub) else {
            continue;
        };
        let video_path = find_matching_video_for_sub(&sub);
        let file_name = sub
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("subtitulos.srt")
            .to_string();

        let mut cur_start: Option<f64> = None;
        let mut cur_lines: Vec<String> = Vec::new();

        let flush_cue = |start_opt: Option<f64>, lines: &mut Vec<String>, hits: &mut Vec<SubtitleSearchHit>| {
            if let Some(st) = start_opt {
                if !lines.is_empty() {
                    let joined = lines.join(" ").trim().to_string();
                    if joined.to_lowercase().contains(&q) && hits.len() < 120 {
                        hits.push(SubtitleSearchHit {
                            subtitle_path: sub.to_string_lossy().to_string(),
                            video_path: video_path.clone(),
                            file_name: file_name.clone(),
                            start_seconds: st,
                            text: joined,
                        });
                    }
                }
            }
            lines.clear();
        };

        for raw_line in content.lines() {
            let line = raw_line.trim();
            if line.is_empty() {
                flush_cue(cur_start.take(), &mut cur_lines, &mut hits);
                if hits.len() >= 120 {
                    break;
                }
                continue;
            }
            if let Some(arrow_pos) = line.find("-->") {
                flush_cue(cur_start.take(), &mut cur_lines, &mut hits);
                let start_str = line[..arrow_pos].trim();
                cur_start = parse_cue_timestamp_sec(start_str);
            } else if cur_start.is_some() {
                cur_lines.push(line.to_string());
            }
        }
        flush_cue(cur_start.take(), &mut cur_lines, &mut hits);
    }

    Ok(hits)
}

const ALLOWED_TRIAGE_MEDIA_EXTS: &[&str] = &[
    "mp4", "mkv", "mov", "ts", "webm", "m4a", "wav", "mp3", "srt", "ass", "vtt",
];

fn validate_triage_target(
    src: &std::path::Path,
    history: &[crate::services::HistoryItem],
    allowed_roots: &[std::path::PathBuf],
) -> Result<(), String> {
    let src_canon = std::fs::canonicalize(src).ok();
    let in_history = history.iter().any(|item| {
        let hp = std::path::Path::new(item.file_path.trim());
        if hp == src {
            return true;
        }
        if let (Some(sc), Ok(hc)) = (&src_canon, std::fs::canonicalize(hp)) {
            return sc == &hc;
        }
        false
    });
    if in_history {
        return Ok(());
    }
    let ext_allowed = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let lower = e.to_ascii_lowercase();
            ALLOWED_TRIAGE_MEDIA_EXTS.contains(&lower.as_str())
        })
        .unwrap_or(false);
    let in_allowed_root = src_canon.as_ref().is_some_and(|sc| {
        allowed_roots
            .iter()
            .filter_map(|root| std::fs::canonicalize(root).ok())
            .any(|rc| sc.starts_with(&rc))
    });
    if ext_allowed && in_allowed_root {
        return Ok(());
    }
    Err("Ruta rechazada: el archivo no está en el historial ni dentro de tus carpetas de descargas configuradas.".to_string())
}

pub async fn triage_library_file_inner(
    file_path: String,
    action: String,
    subfolder_name: Option<String>,
    history: &[crate::services::HistoryItem],
    allowed_roots: &[std::path::PathBuf],
) -> Result<Option<String>, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("Ruta de archivo inválida.".to_string());
    }
    let src = std::path::Path::new(trimmed);
    if src.components().any(|c| matches!(c, std::path::Component::ParentDir)) || !src.is_file() {
        return Err("El archivo no existe o la ruta no es válida.".to_string());
    }
    validate_triage_target(src, history, allowed_roots)?;

    if action == "delete" {
        tokio::fs::remove_file(src)
            .await
            .map_err(|e| format!("No se pudo eliminar el archivo: {}", e))?;
        return Ok(None);
    }

    if action == "move" {
        let raw_folder = subfolder_name.unwrap_or_else(|| "Para Shorts".to_string());
        let safe_folder: String = raw_folder
            .chars()
            .filter(|c| *c != '/' && *c != '\\' && *c != ':' && !c.is_control())
            .collect();
        let folder = safe_folder.trim();
        if folder.is_empty() {
            return Err("Nombre de subcarpeta inválido.".to_string());
        }
        let parent = src.parent().unwrap_or_else(|| std::path::Path::new("."));
        let dest_dir = parent.join(folder);
        tokio::fs::create_dir_all(&dest_dir)
            .await
            .map_err(|e| format!("No se pudo crear la carpeta destino: {}", e))?;

        let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("clip");
        let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("mp4");
        let mut dest_path = dest_dir.join(format!("{}.{}", stem, ext));
        let mut counter = 2usize;
        while dest_path.exists() {
            dest_path = dest_dir.join(format!("{}_{}.{}", stem, counter, ext));
            counter += 1;
        }

        if tokio::fs::rename(src, &dest_path).await.is_err() {
            tokio::fs::copy(src, &dest_path)
                .await
                .map_err(|e| format!("No se pudo mover el archivo: {}", e))?;
            let _ = tokio::fs::remove_file(src).await;
        }
        return Ok(Some(dest_path.to_string_lossy().to_string()));
    }

    Err("Acción de triaje desconocida.".to_string())
}

#[tauri::command]
pub async fn triage_library_file(
    file_path: String,
    action: String,
    subfolder_name: Option<String>,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let cfg = state.storage.load_config();
    let mut allowed_roots = Vec::new();
    if !cfg.download_dir.trim().is_empty() {
        allowed_roots.push(std::path::PathBuf::from(cfg.download_dir.trim()));
    }
    if let Some(ref sdir) = cfg.stream_download_dir {
        if !sdir.trim().is_empty() {
            allowed_roots.push(std::path::PathBuf::from(sdir.trim()));
        }
    }
    triage_library_file_inner(file_path, action, subfolder_name, &cfg.history, &allowed_roots).await
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AudioSeparationResult {
    pub engine: String,
    pub vocals_path: String,
    pub instrumental_path: Option<String>,
}

#[tauri::command]
pub async fn separate_audio_stems(
    input_path: String,
    output_dir: Option<String>,
    state: State<'_, AppState>,
) -> Result<AudioSeparationResult, String> {
    let trimmed = input_path.trim();
    if trimmed.is_empty() {
        return Err("Ruta de vídeo vacía.".to_string());
    }
    let in_p = std::path::Path::new(trimmed);
    let stem = in_p.file_stem().and_then(|s| s.to_str()).unwrap_or("audio");
    let out_dir = output_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| in_p.parent().unwrap_or_else(|| std::path::Path::new(".")).to_path_buf());
    tokio::fs::create_dir_all(&out_dir)
        .await
        .map_err(|e| format!("No se pudo crear carpeta destino: {}", e))?;

    // Prefer Demucs AI two-stems separation when installed in user's Python
    let py_bin = find_python_binary().await;
    if !py_bin.trim().is_empty() {
        let mut check = tokio::process::Command::new(&py_bin);
        #[cfg(windows)]
        check.creation_flags(0x08000000);
        check.args(["-m", "demucs", "--help"]);
        if let Ok(out) = check.output().await {
            if out.status.success() {
                let mut demucs_cmd = tokio::process::Command::new(&py_bin);
                #[cfg(windows)]
                demucs_cmd.creation_flags(0x08000000);
                demucs_cmd.args([
                    "-m",
                    "demucs",
                    "--two-stems=vocals",
                    "-o",
                    &out_dir.to_string_lossy(),
                    trimmed,
                ]);
                if let Ok(d_out) = demucs_cmd.output().await {
                    if d_out.status.success() {
                        let vocals = out_dir.join("htdemucs").join(stem).join("vocals.wav");
                        let no_vocals = out_dir.join("htdemucs").join(stem).join("no_vocals.wav");
                        if vocals.is_file() {
                            return Ok(AudioSeparationResult {
                                engine: "Demucs IA (2 pistas)".to_string(),
                                vocals_path: vocals.to_string_lossy().to_string(),
                                instrumental_path: if no_vocals.is_file() {
                                    Some(no_vocals.to_string_lossy().to_string())
                                } else {
                                    None
                                },
                            });
                        }
                    }
                }
            }
        }
    }

    // Instant zero-dependency FFmpeg center-vocal / side-music separation fallback
    let vocals_out = out_dir.join(format!("{}_voz_aislada.wav", stem));
    let inst_out = out_dir.join(format!("{}_instrumental.wav", stem));
    let (actual_vocals, actual_inst) = state
        .ffmpeg
        .isolate_voice_ffmpeg(
            trimmed,
            &vocals_out.to_string_lossy(),
            &inst_out.to_string_lossy(),
        )
        .await
        .map_err(|e| e.to_string())?;

    Ok(AudioSeparationResult {
        engine: "FFmpeg Vocal Isolation (Centro/Lateral)".to_string(),
        vocals_path: actual_vocals,
        instrumental_path: Some(actual_inst),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::HistoryItem;

    #[tokio::test]
    async fn triage_rejects_disallowed_paths_and_allows_valid_history_entry() {
        let dir = std::env::temp_dir().join(format!(
            "twikhub_triage_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let bad_ext_file = dir.join("notes.txt");
        std::fs::write(&bad_ext_file, b"hello").unwrap();

        let valid_history_file = dir.join("clip_ok.mp4");
        std::fs::write(&valid_history_file, b"video").unwrap();

        let history = vec![HistoryItem {
            id: "h1".to_string(),
            title: "Clip".to_string(),
            file_path: valid_history_file.to_string_lossy().to_string(),
            date: "2026-12-28".to_string(),
            duration_seconds: 10,
            file_size_bytes: 5,
        }];

        // 1. Ruta fuera de la lista (y fuera del historial) -> error
        let outside_res = triage_library_file_inner(
            dir.join("non_existent_outside.exe").to_string_lossy().to_string(),
            "delete".to_string(),
            None,
            &history,
            &[],
        )
        .await;
        assert!(outside_res.is_err());

        // 2. Ruta existente con extensión no permitida y fuera del historial -> error
        let bad_ext_res = triage_library_file_inner(
            bad_ext_file.to_string_lossy().to_string(),
            "delete".to_string(),
            None,
            &history,
            &[],
        )
        .await;
        assert!(bad_ext_res.is_err());
        assert!(bad_ext_file.exists());

        // 2b. Ruta multimedia válida en extensión pero fuera de historial y fuera de carpetas permitidas -> error
        let outside_media = dir.join("other_folder_video.mp4");
        std::fs::write(&outside_media, b"video").unwrap();
        let outside_media_res = triage_library_file_inner(
            outside_media.to_string_lossy().to_string(),
            "delete".to_string(),
            None,
            &history,
            &[],
        )
        .await;
        assert!(outside_media_res.is_err());
        assert!(outside_media.exists());

        // 3. Ruta válida en historial -> se elimina
        let ok_res = triage_library_file_inner(
            valid_history_file.to_string_lossy().to_string(),
            "delete".to_string(),
            None,
            &history,
            &[],
        )
        .await;
        assert!(ok_res.is_ok());
        assert!(!valid_history_file.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
