use crate::engine::{self};
use crate::AppState;
use tauri::{AppHandle, Manager, State};

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn compress_video_file(
    app: tauri::AppHandle,
    job_id: String,
    input_path: String,
    output_path: String,
    mode: String,
    codec: String,
    crf: u32,
    target_mb: Option<f64>,
    options: Option<engine::ffmpeg::CompressAdvancedOptions>,
    state: State<'_, AppState>,
) -> Result<engine::ffmpeg::CompressVideoResult, String> {
    state
        .ffmpeg
        .compress_video(
            Some(&app),
            &job_id,
            &input_path,
            &output_path,
            &mode,
            &codec,
            crf,
            target_mb,
            options,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pause_compress_job(job_id: String, state: State<'_, AppState>) -> bool {
    state.ffmpeg.pause_compress_job(&job_id)
}

#[tauri::command]
pub fn resume_compress_job(job_id: String, state: State<'_, AppState>) -> bool {
    state.ffmpeg.resume_compress_job(&job_id)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn preview_compress_sample(
    app_handle: AppHandle,
    input_path: String,
    mode: String,
    codec: String,
    crf: u32,
    target_mb: Option<f64>,
    options: Option<engine::ffmpeg::CompressAdvancedOptions>,
    state: State<'_, AppState>,
) -> Result<engine::ffmpeg::CompressPreviewResult, String> {
    let res = state
        .ffmpeg
        .preview_compress_sample(&input_path, &mode, &codec, crf, target_mb, options)
        .await
        .map_err(|e| e.to_string())?;
    let _ = app_handle.asset_protocol_scope().allow_file(&res.sample_path);
    if !res.original_sample_path.is_empty() {
        let _ = app_handle.asset_protocol_scope().allow_file(&res.original_sample_path);
    }
    Ok(res)
}

#[tauri::command]
pub async fn scan_folder_videos(
    app_handle: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    let exts = ["mp4", "ts", "mkv", "mov", "avi", "webm", "m4v", "flv"];
    let mut found = Vec::new();
    for raw in paths {
        let p = std::path::PathBuf::from(&raw);
        if p.is_file() {
            if let Some(ext) = p.extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()) {
                if exts.contains(&ext.as_str()) {
                    let _ = app_handle.asset_protocol_scope().allow_file(&p);
                    found.push(p.to_string_lossy().to_string());
                }
            }
        } else if p.is_dir() {
            if let Ok(mut rd) = tokio::fs::read_dir(&p).await {
                while let Ok(Some(entry)) = rd.next_entry().await {
                    let ep = entry.path();
                    if ep.is_file() {
                        if let Some(ext) = ep.extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()) {
                            if exts.contains(&ext.as_str()) {
                                let _ = app_handle.asset_protocol_scope().allow_file(&ep);
                                found.push(ep.to_string_lossy().to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    found.sort();
    found.dedup();
    Ok(found)
}

#[tauri::command]
pub async fn analyze_video_compression(
    input_path: String,
    state: State<'_, AppState>,
) -> Result<engine::ffmpeg::VideoCompressionAnalysis, String> {
    state
        .ffmpeg
        .analyze_video_for_compression(&input_path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn plan_smart_2gb_compression(
    app: AppHandle,
    job_id: Option<String>,
    input_path: String,
    state: State<'_, AppState>,
) -> Result<engine::ffmpeg::SmartCompress2GbPlan, String> {
    let jid = job_id.unwrap_or_else(|| "modal".to_string());
    state
        .ffmpeg
        .plan_smart_2gb_compression(Some(&app), &jid, &input_path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_video_encoder_info(state: State<'_, AppState>) -> Result<String, String> {
    let (name, _) = state.ffmpeg.detect_best_video_encoder().await;
    Ok(name)
}

