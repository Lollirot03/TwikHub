use crate::AppState;
use crate::services::{AppStats, WindowsNotificationRequest};
use tauri::State;

use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn open_in_file_manager(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("Ruta inválida".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let p = std::path::Path::new(trimmed);
        if p.is_file() {
            let canonical = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
            std::process::Command::new("explorer")
                .arg("/select,")
                .arg(&canonical)
                .spawn()
                .map_err(|e| format!("No se pudo abrir el explorador: {}", e))?;
            Ok(())
        } else if p.is_dir() {
            let canonical = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
            std::process::Command::new("explorer")
                .arg(&canonical)
                .spawn()
                .map_err(|e| format!("No se pudo abrir la carpeta: {}", e))?;
            Ok(())
        } else {
            Err("La carpeta o archivo especificado no existe".to_string())
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = trimmed;
        Ok(())
    }
}

#[tauri::command]
pub async fn get_local_transmux_url(
    path: String,
    force_transcode: Option<bool>,
    state: State<'_, crate::AppState>,
) -> Result<String, String> {
    let info = get_local_transmux_info(path, force_transcode, state).await?;
    Ok(info.url)
}

#[tauri::command]
pub async fn get_local_transmux_info(
    path: String,
    force_transcode: Option<bool>,
    state: State<'_, crate::AppState>,
) -> Result<crate::services::transmux::TransmuxInfo, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("Ruta de archivo inválida".to_string());
    }
    let p = std::path::Path::new(trimmed);
    let (_, enc_args) = state.ffmpeg.detect_best_video_encoder().await;
    crate::services::transmux::register_transmux_media(
        p,
        state.ffmpeg.get_path(),
        force_transcode.unwrap_or(false),
        enc_args,
    )
    .await
}

#[tauri::command]
pub async fn generate_seek_sprite(
    path: String,
    state: State<'_, crate::AppState>,
) -> Result<crate::engine::ffmpeg::SeekSpriteResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("Ruta de archivo inválida".to_string());
    }
    state
        .ffmpeg
        .generate_seek_sprite(trimmed)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_media_file(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("Ruta de archivo inválida".to_string());
    }
    let p = std::path::Path::new(trimmed);
    if !p.is_file() {
        return Err("El archivo especificado no existe".to_string());
    }
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let allowed = [
        "mp4", "mkv", "ts", "mov", "avi", "webm", "m4v", "mp3", "m4a", "wav", "flac", "aac",
        "ogg", "jpg", "jpeg", "png", "webp", "gif", "srt", "ass", "vtt",
    ];
    if !allowed.contains(&ext.as_str()) {
        return Err("Tipo de archivo no permitido para reproducción directa".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("explorer.exe");
        cmd.arg(trimmed);
        cmd.creation_flags(0x08000000);
        cmd.spawn().map_err(|e| format!("No se pudo abrir el archivo: {}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(trimmed).spawn();
        Ok(())
    }
}

#[tauri::command]
pub fn hide_to_tray(app_handle: AppHandle) -> Result<(), String> {
    if let Some(win) = app_handle.get_webview_window("main") {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
pub fn open_in_browser(url: String, app_handle: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let trimmed = url.trim();
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("URL inválida".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "URL inválida".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Solo se permiten enlaces HTTP/HTTPS".to_string());
    }
    app_handle
        .opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir el enlace: {}", e))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DiskSpaceCheck {
    pub has_space: bool,
    pub free_mb: u64,
    pub total_mb: u64,
}

#[tauri::command]
pub async fn check_disk_space(path: String, required_mb: Option<u64>) -> Result<DiskSpaceCheck, String> {
    let req_mb = required_mb.unwrap_or(1024);
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        extern "system" {
            fn GetDiskFreeSpaceExW(
                lpDirectoryName: *const u16,
                lpFreeBytesAvailableToCaller: *mut u64,
                lpTotalNumberOfBytes: *mut u64,
                lpTotalNumberOfFreeBytes: *mut u64,
            ) -> i32;
        }

        let raw_probe = if path.trim().is_empty() {
            std::path::PathBuf::from("C:\\")
        } else {
            let pb = std::path::PathBuf::from(path.trim());
            if pb.is_relative() {
                std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("C:\\")).join(pb)
            } else {
                pb
            }
        };
        let mut probe = raw_probe;
        while !probe.exists() {
            if let Some(parent) = probe.parent() {
                if parent.as_os_str().is_empty() {
                    break;
                }
                probe = parent.to_path_buf();
            } else {
                break;
            }
        }
        let p = probe.to_string_lossy().to_string();

        let wide_path: Vec<u16> = OsStr::new(&p).encode_wide().chain(std::iter::once(0)).collect();
        let mut free_bytes_avail: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut total_free: u64 = 0;

        let success = unsafe {
            GetDiskFreeSpaceExW(
                wide_path.as_ptr(),
                &mut free_bytes_avail,
                &mut total_bytes,
                &mut total_free,
            )
        };

        if success != 0 {
            let free_mb = free_bytes_avail / (1024 * 1024);
            let total_mb = total_bytes / (1024 * 1024);
            let has_space = free_mb >= req_mb;
            return Ok(DiskSpaceCheck {
                has_space,
                free_mb,
                total_mb,
            });
        }
    }

    Err("No se pudo comprobar el espacio libre en disco para esa ruta".to_string())
}

#[tauri::command]
pub fn set_system_wake_lock(prevent_sleep: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        extern "system" {
            fn SetThreadExecutionState(esFlags: u32) -> u32;
        }
        const ES_CONTINUOUS: u32 = 0x80000000;
        const ES_SYSTEM_REQUIRED: u32 = 0x00000001;
        let flags = if prevent_sleep {
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        } else {
            ES_CONTINUOUS
        };
        unsafe {
            SetThreadExecutionState(flags);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = prevent_sleep;
    }
    Ok(())
}

#[tauri::command]
pub async fn trigger_system_action(
    action: String,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    match action.as_str() {
        "shutdown" => {
            if state.daemon.has_active_recordings() || !state.active_downloads.lock().is_empty() {
                return Ok("Apagado omitido: hay grabaciones del Radar 24/7 o descargas activas en curso.".to_string());
            }
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                let mut cmd = std::process::Command::new("shutdown");
                cmd.args(["/s", "/t", "60", "/c", "TwikHub: Descargas finalizadas con éxito. Apagando equipo en 60 segundos."]);
                cmd.creation_flags(0x08000000);
                cmd.spawn().map_err(|e| e.to_string())?;
                Ok("Apagado programado en 60 segundos. Si deseas cancelarlo, ejecuta 'shutdown /a' en CMD.".to_string())
            }
            #[cfg(not(target_os = "windows"))]
            {
                Ok("Apagado no disponible en esta plataforma".to_string())
            }
        }
        "abort_shutdown" => {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                let mut cmd = std::process::Command::new("shutdown");
                cmd.arg("/a");
                cmd.creation_flags(0x08000000);
                let _ = cmd.output();
                Ok("Apagado programado cancelado con éxito.".to_string())
            }
            #[cfg(not(target_os = "windows"))]
            {
                Ok("Cancelación de apagado no disponible".to_string())
            }
        }
        "sleep" => {
            if state.daemon.has_active_recordings() || !state.active_downloads.lock().is_empty() {
                return Ok("Suspensión omitida: hay grabaciones del Radar 24/7 o descargas activas en curso.".to_string());
            }
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                let mut cmd = std::process::Command::new("rundll32.exe");
                cmd.args(["powrprof.dll,SetSuspendState", "0,1,0"]);
                cmd.creation_flags(0x08000000);
                cmd.spawn().map_err(|e| e.to_string())?;
                Ok("Equipo puesto en modo suspensión.".to_string())
            }
            #[cfg(not(target_os = "windows"))]
            {
                Ok("Suspensión no disponible en esta plataforma".to_string())
            }
        }
        "close_app" => {
            state.ffmpeg.cancel_studio_export().await;
            crate::graceful_shutdown(&app_handle);
            Ok("Cerrando aplicación de forma ordenada...".to_string())
        }
        _ => Ok("Acción no reconocida".to_string()),
    }
}

#[tauri::command]
pub fn get_app_statistics(state: State<'_, AppState>) -> Result<AppStats, String> {
    Ok(state.storage.load_stats())
}

#[tauri::command]
pub fn record_app_statistic(
    platform: String,
    bytes: u64,
    is_clip: bool,
    state: State<'_, AppState>,
) -> Result<AppStats, String> {
    state.storage.record_stat(&platform, bytes, is_clip).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn send_windows_notification(
    req: WindowsNotificationRequest,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let cfg = state.storage.load_config();
    state.notifications.notify(&cfg, req).await
}

async fn probe_tool_version(bin: &std::path::Path, args: &[&str]) -> String {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(args);
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    match tokio::time::timeout(std::time::Duration::from_secs(4), cmd.output()).await {
        Ok(Ok(out)) => {
            let text = String::from_utf8_lossy(&out.stdout);
            text.lines()
                .next()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .unwrap_or_else(|| "Disponible (sin salida de versión)".to_string())
        }
        Ok(Err(e)) => format!("No encontrado ({})", e),
        Err(_) => "Tiempo agotado".to_string(),
    }
}

#[tauri::command]
pub async fn get_system_diagnostics(state: State<'_, AppState>) -> Result<String, String> {
    let cfg = state.storage.load_config();
    let app_ver = env!("CARGO_PKG_VERSION");
    let ff_bin = state.ffmpeg.get_path().to_path_buf();
    let yt_bin = crate::services::web::WebEngine::find_binary("yt-dlp.exe")
        .unwrap_or_else(|| std::path::PathBuf::from("yt-dlp.exe"));
    let gd_bin = crate::services::web::WebEngine::find_binary("gallery-dl.exe")
        .unwrap_or_else(|| std::path::PathBuf::from("gallery-dl.exe"));

    let (ff_ver, yt_ver, gd_ver) = tokio::join!(
        probe_tool_version(&ff_bin, &["-version"]),
        probe_tool_version(&yt_bin, &["--version"]),
        probe_tool_version(&gd_bin, &["--version"])
    );

    let free_gb = crate::services::StorageManager::get_free_disk_bytes(&cfg.download_dir)
        .map(|b| format!("{:.2} GB libres", (b as f64) / (1024.0 * 1024.0 * 1024.0)))
        .unwrap_or_else(|| "Desconocido".to_string());

    let daemon_rules = state.daemon.get_targets().await;
    let recording_count = daemon_rules.iter().filter(|t| t.is_recording).count();

    Ok(format!(
        "TwikHub v{}\nOS: {} ({})\nFFmpeg: {}\nyt-dlp: {}\ngallery-dl: {}\nEspacio libre (descargas): {}\nRadar 24/7: {} reglas ({} activas ahora)\nHistorial: {} elementos",
        app_ver,
        std::env::consts::OS,
        std::env::consts::ARCH,
        ff_ver,
        yt_ver,
        gd_ver,
        free_gb,
        daemon_rules.len(),
        recording_count,
        cfg.history.len()
    ))
}

