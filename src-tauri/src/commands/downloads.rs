use crate::engine::{self, DownloadProgress, DynamicRateLimiter, HlsDownloadOptions};
use crate::services::FileNameGenerator;
use crate::{
    sync_global_limit_to_active, ActiveDownloadHandle, AppState, RemuxedFileResult,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

pub fn find_script_path(script_name: &str) -> Option<std::path::PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let candidates = [
                parent.join("scripts").join(script_name),
                parent.join("_up_").join("scripts").join(script_name),
                parent.join("..").join("scripts").join(script_name),
                parent.join(script_name),
            ];
            for c in &candidates {
                if c.exists() {
                    return Some(c.clone());
                }
            }
        }
    }
    #[cfg(debug_assertions)]
    {
        let cwd_candidates = [
            std::path::PathBuf::from("scripts").join(script_name),
            std::path::PathBuf::from("../scripts").join(script_name),
            std::path::PathBuf::from("src-tauri/scripts").join(script_name),
            std::path::PathBuf::from(script_name),
        ];
        for c in &cwd_candidates {
            if c.exists() {
                return Some(c.clone());
            }
        }
    }
    None
}

static CACHED_PYTHON_BIN: std::sync::OnceLock<String> = std::sync::OnceLock::new();

pub async fn find_python_binary() -> String {
    if let Some(cached) = CACHED_PYTHON_BIN.get() {
        return cached.clone();
    }

    let mut candidates = Vec::new();
    candidates.push("python".to_string());
    
    // Check user-installed Python in LocalAppData (sort descending so Python312 comes before Python310)
    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        let py_base = std::path::Path::new(&local_app).join("Programs").join("Python");
        if py_base.exists() {
            if let Ok(entries) = std::fs::read_dir(py_base) {
                let mut dir_candidates = Vec::new();
                for entry in entries.flatten() {
                    let exe = entry.path().join("python.exe");
                    if exe.exists() {
                        dir_candidates.push(exe.to_string_lossy().to_string());
                    }
                }
                dir_candidates.sort_by(|a, b| b.cmp(a));
                candidates.extend(dir_candidates);
            }
        }
    }

    candidates.push("py".to_string());
    candidates.push("python3".to_string());

    // Priority pass: Check which Python actually has faster_whisper installed
    for p in &candidates {
        let mut cmd = tokio::process::Command::new(p);
        cmd.current_dir(std::env::temp_dir());
        cmd.kill_on_drop(true);
        cmd.args(["-c", "import faster_whisper"]);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW: prevent CMD window flash
        if let Ok(status) = cmd.output().await {
            if status.status.success() {
                let _ = CACHED_PYTHON_BIN.set(p.clone());
                return p.clone();
            }
        }
    }

    // Fallback pass: Any working Python installation
    for p in &candidates {
        let mut cmd = tokio::process::Command::new(p);
        cmd.current_dir(std::env::temp_dir());
        cmd.kill_on_drop(true);
        cmd.arg("--version");
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW: prevent CMD window flash
        if let Ok(status) = cmd.output().await {
            if status.status.success() {
                let _ = CACHED_PYTHON_BIN.set(p.clone());
                return p.clone();
            }
        }
    }

    let fallback = "python".to_string();
    let _ = CACHED_PYTHON_BIN.set(fallback.clone());
    fallback
}

pub fn run_post_download_script(
    script_path: &str,
    file_path: &str,
    title: Option<&str>,
    channel: Option<&str>,
    download_type: Option<&str>,
) {
    let script = match std::fs::canonicalize(script_path) {
        Ok(p) if p.is_file() => p,
        _ => {
            eprintln!("[TwikHub] Post-download script not found: {}", script_path);
            return;
        }
    };
    let script_resolved = script.to_string_lossy().to_string();

    let file_dir = std::path::Path::new(file_path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    let ext = script.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();

    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let has_cmd_meta = |s: &str| {
            s.chars().any(|ch| matches!(ch, '&' | '|' | '<' | '>' | '^' | '%' | '"' | '\r' | '\n' | '\0'))
        };
        let mut c = if ext == "ps1" {
            let mut p = std::process::Command::new("powershell.exe");
            p.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", &script_resolved, file_path]);
            p
        } else if ext == "bat" || ext == "cmd" {
            if has_cmd_meta(&script_resolved) || has_cmd_meta(file_path) {
                eprintln!("[TwikHub] Post-download script aborted: unsafe shell metacharacters in path");
                return;
            }
            let mut p = std::process::Command::new("cmd.exe");
            p.args(["/D", "/C", "call", &script_resolved, file_path]);
            p
        } else {
            let mut p = std::process::Command::new(&script_resolved);
            p.arg(file_path);
            p
        };
        c.creation_flags(0x08000000);
        c
    };

    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = std::process::Command::new(&script_resolved);
        c.arg(file_path);
        c
    };

    let sanitize_env_val = |raw: &str| -> String {
        raw.chars()
            .filter(|c| !c.is_control() && !matches!(c, '&' | '|' | '>' | '<' | '%' | '^' | ';' | '`' | '$'))
            .take(240)
            .collect()
    };
    let safe_title = sanitize_env_val(title.unwrap_or(""));
    let safe_channel = sanitize_env_val(channel.unwrap_or(""));

    cmd.env("TWIKHUB_FILE", file_path)
        .env("TWIKHUB_TITLE", safe_title)
        .env("TWIKHUB_CHANNEL", safe_channel)
        .env("TWIKHUB_TYPE", download_type.unwrap_or("video"))
        .env("TWIKHUB_DIR", file_dir);

    tokio::task::spawn_blocking(move || {
        match cmd.spawn() {
            Ok(mut child) => {
                let _ = child.wait();
            }
            Err(e) => {
                eprintln!("[TwikHub] Failed to execute post-download script: {}", e);
            }
        }
    });
}

#[tauri::command]
pub async fn execute_post_download_script(
    file_path: String,
    title: Option<String>,
    channel: Option<String>,
    download_type: Option<String>,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let cfg = state.storage.load_config();
    if let Some(script) = cfg.post_download_script {
        if !script.trim().is_empty() {
            run_post_download_script(
                &script,
                &file_path,
                title.as_deref(),
                channel.as_deref(),
                download_type.as_deref(),
            );
            return Ok(true);
        }
    }
    Ok(false)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_download(
    id: String,
    m3u8_url: String,
    output_path: String,
    crop_start: Option<f64>,
    crop_end: Option<f64>,
    ad_handling: Option<String>,
    audio_only: Option<bool>,
    unmute_vods: Option<bool>,
    update_track: Option<bool>,
    output_format: Option<String>,
    stable_sync: Option<bool>,
    speed_limit_mb_s: Option<f64>,
    is_custom_speed_limit: Option<bool>,
    title: Option<String>,
    channel: Option<String>,
    content_type: Option<String>,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let output_path = FileNameGenerator::resolve_unique_path(std::path::Path::new(&output_path))
        .to_string_lossy()
        .to_string();
    let cancel_token = Arc::new(AtomicBool::new(false));
    let stop_and_save_token = Arc::new(AtomicBool::new(false));
    let is_custom = is_custom_speed_limit.unwrap_or(false);
    let cfg = state.storage.load_config();

    let effective_speed_limit = if is_custom {
        speed_limit_mb_s.filter(|&v| v > 0.001)
    } else {
        speed_limit_mb_s
            .filter(|&v| v > 0.001)
            .or_else(|| cfg.speed_limit_mbps.filter(|&v| v > 0.001))
    };

    let resolved_output_format = output_format
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            let lower = output_path.to_lowercase();
            if lower.ends_with(".mov") {
                "mov".to_string()
            } else if lower.ends_with(".mkv") {
                "mkv".to_string()
            } else if lower.ends_with(".ts") {
                "ts".to_string()
            } else {
                cfg.default_output_format.clone()
            }
        });
    let resolved_stable_sync = stable_sync.unwrap_or(cfg.stable_edit_sync);

    let rate_limiter = Arc::new(DynamicRateLimiter::new(effective_speed_limit));
    let has_custom_limit = Arc::new(AtomicBool::new(is_custom));

    {
        let mut map = state.active_downloads.lock();
        map.insert(
            id.clone(),
            ActiveDownloadHandle {
                cancel_token: cancel_token.clone(),
                stop_and_save_token: stop_and_save_token.clone(),
                rate_limiter: rate_limiter.clone(),
                has_custom_limit,
                output_path: output_path.clone(),
            },
        );
    }

    let hls = state.hls.clone();
    let id_clone = id.clone();
    let active_downloads_map = state.active_downloads.clone();
    let storage_clone = state.storage.clone();
    let output_path_clone = output_path.clone();
    let is_ad_skip = ad_handling.unwrap_or_else(|| "skip".to_string()) == "skip";
    let is_audio = audio_only.unwrap_or(false);
    let should_unmute = unmute_vods.unwrap_or(true);
    let should_update_track = update_track.unwrap_or(false);

    tokio::spawn(async move {
        let app_handle_progress = app_handle.clone();
        let id_for_cb = id_clone.clone();

        let res = hls
            .download_stream_with_controls(
                &id_for_cb,
                &m3u8_url,
                &output_path,
                crop_start,
                crop_end,
                is_ad_skip,
                is_audio,
                should_unmute,
                should_update_track,
                HlsDownloadOptions {
                    output_format: resolved_output_format,
                    stable_sync: resolved_stable_sync,
                },
                rate_limiter,
                cancel_token,
                stop_and_save_token,
                move |progress: DownloadProgress| {
                    let _ = app_handle_progress.emit("download-progress", progress);
                },
            )
            .await;

        {
            let mut map = active_downloads_map.lock();
            map.remove(&id_clone);
        }

        if let Err(e) = res {
            let _ = app_handle.emit(
                "download-error",
                serde_json::json!({
                    "id": id_clone,
                    "error": e.to_string()
                }),
            );
        } else {
            // Post download script execution
            let cfg = storage_clone.load_config();
            if let Some(ref script) = cfg.post_download_script {
                if !script.trim().is_empty() {
                    run_post_download_script(
                        script,
                        &output_path_clone,
                        title.as_deref(),
                        channel.as_deref(),
                        content_type.as_deref().or(Some("stream")),
                    );
                }
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn stop_and_save_download(id: String, state: State<'_, AppState>) -> Result<(), String> {
    {
        let map = state.active_downloads.lock();
        if let Some(handle) = map.get(&id) {
            handle.stop_and_save_token.store(true, Ordering::Relaxed);
            return Ok(());
        }
    }
    if state.ffmpeg.cancel_compress_job(&id) {
        return Ok(());
    }
    Err("Descarga no encontrada o ya finalizada".to_string())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct QueuedProgressPayload {
    #[serde(flatten)]
    progress: engine::hls::DownloadProgress,
    title: String,
    file_path: String,
    channel_name: String,
    duration_seconds: f64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct OrphanCaptureItem {
    pub path: String,
    pub file_name: String,
    pub target_path: String,
    pub target_name: String,
    pub size_bytes: u64,
    pub kind: String,
}

static CONVERT_QUEUE_SEMAPHORE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

pub fn build_converted_output_path(input_path: &str, fmt: &str, stable: bool) -> (std::path::PathBuf, &'static str) {
    let in_path = std::path::Path::new(input_path);
    let ext = match fmt {
        "mov" | "mov_pcm" | "mov_pcm24" => "mov",
        "mkv" => "mkv",
        "ts" => "ts",
        _ => "mp4",
    };

    let parent = in_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    let stem = in_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("video");

    let suffix = if stable {
        if fmt == "mov_pcm24" {
            "_davinci24_estable"
        } else if fmt == "mov_pcm" {
            "_davinci_estable"
        } else {
            "_estable"
        }
    } else if fmt == "mov_pcm24" {
        "_davinci_pcm24"
    } else if fmt == "mov_pcm" {
        "_davinci_pcm"
    } else if fmt == "mov" {
        "_davinci"
    } else if fmt == "mkv" {
        "_mkv"
    } else if fmt == "ts" {
        "_ts"
    } else {
        "_faststart"
    };

    let mut out_path = parent.join(format!("{}{}.{}", stem, suffix, ext));
    if out_path.exists() {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut idx = 0u32;
        loop {
            let candidate = if idx == 0 {
                parent.join(format!("{}{}_{}.{}", stem, suffix, ts, ext))
            } else {
                parent.join(format!("{}{}_{}_{}.{}", stem, suffix, ts, idx, ext))
            };
            if !candidate.exists() {
                out_path = candidate;
                break;
            }
            idx += 1;
        }
    }
    (out_path, ext)
}

#[tauri::command]
pub async fn remux_convert_video(
    input_path: String,
    target_format: String,
    stable_sync: Option<bool>,
    state: State<'_, AppState>,
) -> Result<RemuxedFileResult, String> {
    let in_path = std::path::Path::new(&input_path);
    if !in_path.exists() {
        return Err("El archivo original no existe en la ruta especificada".to_string());
    }

    let fmt = target_format.trim().to_lowercase();
    let stable = stable_sync.unwrap_or(false);
    let (out_path, _) = build_converted_output_path(&input_path, &fmt, stable);
    let out_str = out_path.to_string_lossy().to_string();
    let known_dur = state
        .ffmpeg
        .get_video_metadata(&input_path)
        .await
        .map(|m| m.duration_seconds)
        .unwrap_or(0.0);

    state
        .ffmpeg
        .finalize_container_with_progress(&input_path, &out_str, &fmt, stable, known_dur, None, |_, _, _| {})
        .await
        .map_err(|e| e.to_string())?;

    let meta = state.ffmpeg.get_video_metadata(&out_str).await.ok();
    let size = tokio::fs::metadata(&out_str)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    let file_name = out_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("video")
        .to_string();

    Ok(RemuxedFileResult {
        file_path: out_str,
        file_name,
        duration_seconds: meta.map(|m| m.duration_seconds).unwrap_or(known_dur),
        file_size_bytes: size,
    })
}

#[tauri::command]
pub async fn enqueue_convert_video(
    id: String,
    input_path: String,
    target_format: String,
    stable_sync: Option<bool>,
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<RemuxedFileResult, String> {
    let in_path = std::path::Path::new(&input_path);
    if !in_path.exists() {
        return Err("El archivo original no existe en la ruta especificada".to_string());
    }

    let fmt = target_format.trim().to_lowercase();
    let stable = stable_sync.unwrap_or(false);
    let (out_path, _) = build_converted_output_path(&input_path, &fmt, stable);
    let out_str = out_path.to_string_lossy().to_string();
    let file_name = out_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("video")
        .to_string();
    let known_dur = state
        .ffmpeg
        .get_video_metadata(&input_path)
        .await
        .map(|m| m.duration_seconds)
        .unwrap_or(0.0);
    let input_size = tokio::fs::metadata(&input_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);

    let cancel_token = Arc::new(AtomicBool::new(false));
    let stop_and_save_token = Arc::new(AtomicBool::new(false));
    let rate_limiter = Arc::new(engine::hls::DynamicRateLimiter::new(None));
    let has_custom_limit = Arc::new(AtomicBool::new(false));

    {
        let mut map = state.active_downloads.lock();
        map.insert(
            id.clone(),
            ActiveDownloadHandle {
                cancel_token: cancel_token.clone(),
                stop_and_save_token,
                rate_limiter,
                has_custom_limit,
                output_path: out_str.clone(),
            },
        );
    }

    let ffmpeg = state.ffmpeg.clone();
    let active_downloads_map = state.active_downloads.clone();
    let id_clone = id.clone();
    let out_str_clone = out_str.clone();
    let file_name_clone = file_name.clone();

    let _ = app_handle.emit(
        "download-progress",
        QueuedProgressPayload {
            progress: engine::hls::DownloadProgress {
                id: id_clone.clone(),
                downloaded_bytes: 0,
                total_bytes: input_size,
                downloaded_segments: 0,
                total_segments: 1,
                speed_mbps: 0.0,
                percentage: 1.0,
                status: "En cola para convertir / reparar...".to_string(),
                is_finished: false,
                downloaded_seconds: 0.0,
                total_seconds: known_dur,
                speed_limit_mbps: 0.0,
            },
            title: file_name_clone.clone(),
            file_path: out_str_clone.clone(),
            channel_name: "Conversión FFmpeg".to_string(),
            duration_seconds: known_dur,
        },
    );

    tokio::spawn(async move {
        let permit = CONVERT_QUEUE_SEMAPHORE.acquire().await.ok();
        let app_for_prog = app_handle.clone();
        let id_for_prog = id_clone.clone();
        let title_for_prog = file_name_clone.clone();
        let path_for_prog = out_str_clone.clone();

        let res = if cancel_token.load(Ordering::Relaxed) {
            Err(anyhow::anyhow!("Conversión cancelada por el usuario"))
        } else {
            ffmpeg
                .finalize_container_with_progress(
                    &input_path,
                    &out_str_clone,
                    &fmt,
                    stable,
                    known_dur,
                    Some(&cancel_token),
                    |pct, cur_sec, spd| {
                        let spd_txt = if spd.is_empty() {
                            String::new()
                        } else {
                            format!(" • {}", spd)
                        };
                        let _ = app_for_prog.emit(
                            "download-progress",
                            QueuedProgressPayload {
                                progress: engine::hls::DownloadProgress {
                                    id: id_for_prog.clone(),
                                    downloaded_bytes: input_size,
                                    total_bytes: input_size,
                                    downloaded_segments: 0,
                                    total_segments: 1,
                                    speed_mbps: 0.0,
                                    percentage: pct.clamp(1.0, 99.9),
                                    status: format!("Convirtiendo {} ({:.0}%{})...", fmt.to_uppercase(), pct, spd_txt),
                                    is_finished: false,
                                    downloaded_seconds: cur_sec,
                                    total_seconds: known_dur,
                                    speed_limit_mbps: 0.0,
                                },
                                title: title_for_prog.clone(),
                                file_path: path_for_prog.clone(),
                                channel_name: "Conversión FFmpeg".to_string(),
                                duration_seconds: known_dur,
                            },
                        );
                    },
                )
                .await
        };

        drop(permit);
        {
            let mut map = active_downloads_map.lock();
            map.remove(&id_clone);
        }

        match res {
            Ok(_) => {
                let final_size = tokio::fs::metadata(&out_str_clone)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);
                let final_dur = ffmpeg
                    .get_video_metadata(&out_str_clone)
                    .await
                    .map(|m| m.duration_seconds)
                    .unwrap_or(known_dur);
                let _ = app_handle.emit(
                    "download-progress",
                    QueuedProgressPayload {
                        progress: engine::hls::DownloadProgress {
                            id: id_clone,
                            downloaded_bytes: final_size,
                            total_bytes: final_size,
                            downloaded_segments: 1,
                            total_segments: 1,
                            speed_mbps: 0.0,
                            percentage: 100.0,
                            status: "Conversión completada (Alineado 0ms)".to_string(),
                            is_finished: true,
                            downloaded_seconds: final_dur,
                            total_seconds: final_dur,
                            speed_limit_mbps: 0.0,
                        },
                        title: file_name_clone,
                        file_path: out_str_clone,
                        channel_name: "Conversión FFmpeg".to_string(),
                        duration_seconds: final_dur,
                    },
                );
            }
            Err(e) => {
                let _ = app_handle.emit(
                    "download-progress",
                    QueuedProgressPayload {
                        progress: engine::hls::DownloadProgress {
                            id: id_clone,
                            downloaded_bytes: 0,
                            total_bytes: 0,
                            downloaded_segments: 0,
                            total_segments: 1,
                            speed_mbps: 0.0,
                            percentage: 0.0,
                            status: format!("Error: No se pudo convertir: {}", e),
                            is_finished: true,
                            downloaded_seconds: 0.0,
                            total_seconds: known_dur,
                            speed_limit_mbps: 0.0,
                        },
                        title: file_name_clone,
                        file_path: String::new(),
                        channel_name: "Conversión FFmpeg".to_string(),
                        duration_seconds: known_dur,
                    },
                );
            }
        }
    });

    Ok(RemuxedFileResult {
        file_path: out_str,
        file_name,
        duration_seconds: known_dur,
        file_size_bytes: input_size,
    })
}

pub fn infer_orphan_target(path: &std::path::Path) -> Option<(&'static str, String)> {
    let name = path.file_name()?.to_str()?;
    let lower = name.to_lowercase();
    let stripped = if lower.ends_with(".capture.ts") {
        ( "capture_ts", &name[..name.len() - ".capture.ts".len()] )
    } else if lower.ends_with(".capture.mp4") {
        ( "capture_mp4", &name[..name.len() - ".capture.mp4".len()] )
    } else if lower.ends_with(".part") {
        ( "part", &name[..name.len() - ".part".len()] )
    } else if lower.ends_with(".tmp_src") {
        ( "tmp_src", &name[..name.len() - ".tmp_src".len()] )
    } else {
        return None;
    };
    let parent = path.parent()?;
    let target = parent.join(stripped.1);
    Some((stripped.0, target.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn scan_orphan_captures(
    directories: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<OrphanCaptureItem>, String> {
    let mut results = Vec::new();
    let mut seen_dirs = std::collections::HashSet::new();
    let now = std::time::SystemTime::now();
    let active_paths: std::collections::HashSet<String> = {
        let map = state.active_downloads.lock();
        map.values()
            .map(|h| h.output_path.to_lowercase())
            .filter(|p| !p.is_empty())
            .collect()
    };

    for raw_dir in directories {
        let trimmed = raw_dir.trim();
        if trimmed.is_empty() || !seen_dirs.insert(trimmed.to_lowercase()) {
            continue;
        }
        let root = std::path::PathBuf::from(trimmed);
        if !root.is_dir() {
            continue;
        }
        let mut dirs_to_visit = vec![(root, 0usize)];
        while let Some((dir, depth)) = dirs_to_visit.pop() {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() && depth < 2 {
                    dirs_to_visit.push((p, depth + 1));
                    continue;
                }
                if !p.is_file() {
                    continue;
                }
                let Some((kind, target_path)) = infer_orphan_target(&p) else {
                    continue;
                };
                if active_paths.contains(&target_path.to_lowercase()) {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if let Ok(modified) = meta.modified() {
                    if now.duration_since(modified).map(|d| d.as_secs() < 5).unwrap_or(false) {
                        continue;
                    }
                }
                let file_name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("temp")
                    .to_string();
                let target_name = std::path::Path::new(&target_path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("rescatado.mp4")
                    .to_string();
                results.push(OrphanCaptureItem {
                    path: p.to_string_lossy().to_string(),
                    file_name,
                    target_path,
                    target_name,
                    size_bytes: meta.len(),
                    kind: kind.to_string(),
                });
            }
        }
    }
    Ok(results)
}

#[tauri::command]
pub async fn rescue_orphan_capture(
    id: String,
    orphan_path: String,
    target_format: Option<String>,
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<RemuxedFileResult, String> {
    let p = std::path::Path::new(&orphan_path);
    if !p.is_file() {
        return Err("El archivo temporal ya no existe".to_string());
    }
    let (_, base_target) = infer_orphan_target(p)
        .ok_or_else(|| "El archivo no corresponde a una captura temporal rescatable".to_string())?;
    let base_p = std::path::Path::new(&base_target);
    let base_ext = base_p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp4")
        .to_lowercase();

    let fmt = target_format
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| match base_ext.as_str() {
            "mov" => "mov_pcm".to_string(),
            "mkv" => "mkv".to_string(),
            "ts" => "ts".to_string(),
            _ => "mp4".to_string(),
        });

    let desired_ext = match fmt.as_str() {
        "mov" | "mov_pcm" | "mov_pcm24" => "mov",
        "mkv" => "mkv",
        "ts" => "ts",
        _ => "mp4",
    };

    let parent = p.parent().unwrap_or_else(|| std::path::Path::new("."));
    let stem = base_p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("rescatado");
    let mut out_path = parent.join(format!("{}.{}", stem, desired_ext));
    if out_path.exists() {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        out_path = parent.join(format!("{}_rescatado_{}.{}", stem, ts, desired_ext));
    }
    let out_str = out_path.to_string_lossy().to_string();
    let file_name = out_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("rescatado")
        .to_string();
    let known_dur = state
        .ffmpeg
        .get_video_metadata(&orphan_path)
        .await
        .map(|m| m.duration_seconds)
        .unwrap_or(0.0);
    let input_size = tokio::fs::metadata(&orphan_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);

    let cancel_token = Arc::new(AtomicBool::new(false));
    let stop_and_save_token = Arc::new(AtomicBool::new(false));
    let rate_limiter = Arc::new(engine::hls::DynamicRateLimiter::new(None));
    let has_custom_limit = Arc::new(AtomicBool::new(false));
    {
        let mut map = state.active_downloads.lock();
        map.insert(
            id.clone(),
            ActiveDownloadHandle {
                cancel_token: cancel_token.clone(),
                stop_and_save_token,
                rate_limiter,
                has_custom_limit,
                output_path: out_str.clone(),
            },
        );
    }

    let ffmpeg = state.ffmpeg.clone();
    let active_downloads_map = state.active_downloads.clone();
    let id_clone = id.clone();
    let out_str_clone = out_str.clone();
    let file_name_clone = file_name.clone();
    let orphan_clone = orphan_path.clone();

    let _ = app_handle.emit(
        "download-progress",
        QueuedProgressPayload {
            progress: engine::hls::DownloadProgress {
                id: id_clone.clone(),
                downloaded_bytes: 0,
                total_bytes: input_size,
                downloaded_segments: 0,
                total_segments: 1,
                speed_mbps: 0.0,
                percentage: 5.0,
                status: "Rescatando captura temporal...".to_string(),
                is_finished: false,
                downloaded_seconds: 0.0,
                total_seconds: known_dur,
                speed_limit_mbps: 0.0,
            },
            title: file_name_clone.clone(),
            file_path: out_str_clone.clone(),
            channel_name: "Rescate Temporal".to_string(),
            duration_seconds: known_dur,
        },
    );

    tokio::spawn(async move {
        let permit = CONVERT_QUEUE_SEMAPHORE.acquire().await.ok();
        let app_for_prog = app_handle.clone();
        let id_for_prog = id_clone.clone();
        let title_for_prog = file_name_clone.clone();
        let path_for_prog = out_str_clone.clone();

        let res = ffmpeg
            .finalize_container_with_progress(
                &orphan_clone,
                &out_str_clone,
                &fmt,
                false,
                known_dur,
                Some(&cancel_token),
                |pct, cur_sec, spd| {
                    let spd_txt = if spd.is_empty() {
                        String::new()
                    } else {
                        format!(" • {}", spd)
                    };
                    let _ = app_for_prog.emit(
                        "download-progress",
                        QueuedProgressPayload {
                            progress: engine::hls::DownloadProgress {
                                id: id_for_prog.clone(),
                                downloaded_bytes: input_size,
                                total_bytes: input_size,
                                downloaded_segments: 0,
                                total_segments: 1,
                                speed_mbps: 0.0,
                                percentage: pct.clamp(5.0, 99.9),
                                status: format!("Rescatando {} ({:.0}%{})...", fmt.to_uppercase(), pct, spd_txt),
                                is_finished: false,
                                downloaded_seconds: cur_sec,
                                total_seconds: known_dur,
                                speed_limit_mbps: 0.0,
                            },
                            title: title_for_prog.clone(),
                            file_path: path_for_prog.clone(),
                            channel_name: "Rescate Temporal".to_string(),
                            duration_seconds: known_dur,
                        },
                    );
                },
            )
            .await;

        drop(permit);
        {
            let mut map = active_downloads_map.lock();
            map.remove(&id_clone);
        }

        match res {
            Ok(_) => {
                let _ = tokio::fs::remove_file(&orphan_clone).await;
                let final_size = tokio::fs::metadata(&out_str_clone)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);
                let final_dur = ffmpeg
                    .get_video_metadata(&out_str_clone)
                    .await
                    .map(|m| m.duration_seconds)
                    .unwrap_or(known_dur);
                let _ = app_handle.emit(
                    "download-progress",
                    QueuedProgressPayload {
                        progress: engine::hls::DownloadProgress {
                            id: id_clone,
                            downloaded_bytes: final_size,
                            total_bytes: final_size,
                            downloaded_segments: 1,
                            total_segments: 1,
                            speed_mbps: 0.0,
                            percentage: 100.0,
                            status: "Captura rescatada con éxito".to_string(),
                            is_finished: true,
                            downloaded_seconds: final_dur,
                            total_seconds: final_dur,
                            speed_limit_mbps: 0.0,
                        },
                        title: file_name_clone,
                        file_path: out_str_clone,
                        channel_name: "Rescate Temporal".to_string(),
                        duration_seconds: final_dur,
                    },
                );
            }
            Err(e) => {
                let _ = app_handle.emit(
                    "download-progress",
                    QueuedProgressPayload {
                        progress: engine::hls::DownloadProgress {
                            id: id_clone,
                            downloaded_bytes: 0,
                            total_bytes: 0,
                            downloaded_segments: 0,
                            total_segments: 1,
                            speed_mbps: 0.0,
                            percentage: 0.0,
                            status: format!("Error: No se pudo rescatar: {}", e),
                            is_finished: true,
                            downloaded_seconds: 0.0,
                            total_seconds: known_dur,
                            speed_limit_mbps: 0.0,
                        },
                        title: file_name_clone,
                        file_path: String::new(),
                        channel_name: "Rescate Temporal".to_string(),
                        duration_seconds: known_dur,
                    },
                );
            }
        }
    });

    Ok(RemuxedFileResult {
        file_path: out_str,
        file_name,
        duration_seconds: known_dur,
        file_size_bytes: input_size,
    })
}

#[tauri::command]
pub async fn delete_orphan_capture(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if infer_orphan_target(p).is_none() {
        return Err("Solo se permite eliminar archivos temporales de captura".to_string());
    }
    if p.exists() {
        tokio::fs::remove_file(p)
            .await
            .map_err(|e| format!("No se pudo eliminar temporal: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub fn set_download_speed_limit(
    id: String,
    speed_limit_mb_s: Option<f64>,
    use_global: Option<bool>,
    state: State<'_, AppState>,
) -> Result<f64, String> {
    let map = state.active_downloads.lock();
    let handle = map
        .get(&id)
        .ok_or_else(|| "Descarga no encontrada o ya finalizada".to_string())?;

    if use_global.unwrap_or(false) {
        let cfg = state.storage.load_config();
        let global = cfg.speed_limit_mbps.filter(|&v| v > 0.001);
        handle.has_custom_limit.store(false, Ordering::Relaxed);
        handle.rate_limiter.set_limit_mb_s(global);
        Ok(global.unwrap_or(0.0))
    } else {
        let normalized = speed_limit_mb_s.filter(|&v| v > 0.001);
        handle.has_custom_limit.store(true, Ordering::Relaxed);
        handle.rate_limiter.set_limit_mb_s(normalized);
        Ok(normalized.unwrap_or(0.0))
    }
}

#[tauri::command]
pub fn set_global_speed_limit(
    speed_limit_mb_s: f64,
    apply_to_all_active: Option<bool>,
    state: State<'_, AppState>,
) -> Result<f64, String> {
    let normalized = if speed_limit_mb_s > 0.001 {
        Some(speed_limit_mb_s)
    } else {
        None
    };

    let mut cfg = state.storage.load_config();
    cfg.speed_limit_mbps = Some(normalized.unwrap_or(0.0));
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;

    sync_global_limit_to_active(&state, normalized, apply_to_all_active.unwrap_or(false));
    Ok(normalized.unwrap_or(0.0))
}

#[tauri::command]
pub fn cancel_download(id: String, state: State<'_, AppState>) -> Result<(), String> {
    {
        let map = state.active_downloads.lock();
        if let Some(handle) = map.get(&id) {
            // Primer clic en Cancelar: detiene la descarga limpiamente y guarda lo ya descargado.
            // Segundo clic (si ya estaba finalizando): cancela de forma forzada.
            if handle.stop_and_save_token.swap(true, Ordering::Relaxed) {
                handle.cancel_token.store(true, Ordering::Relaxed);
            }
            return Ok(());
        }
    }
    if state.ffmpeg.cancel_compress_job(&id) {
        return Ok(());
    }
    Err("Descarga no encontrada o ya finalizada".to_string())
}

#[tauri::command]
pub fn generate_file_name(
    template: String,
    channel: String,
    title: String,
    resolution: String,
    content_type: String,
    created_at: Option<String>,
) -> String {
    let parsed_dt = FileNameGenerator::parse_rfc3339_utc(created_at.as_deref());
    let mut vars = FileNameGenerator::create_date_vars(parsed_dt);
    vars.insert("channel", channel);
    vars.insert("title", title);
    vars.insert("resolution", resolution);
    vars.insert("type", content_type);
    FileNameGenerator::generate(&template, &vars, "mp4")
}

