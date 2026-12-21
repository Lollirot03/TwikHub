use crate::services::AppConfig;
use crate::{
    sync_global_limit_to_active, AppState,
};
use tauri::{AppHandle, Manager, State};

#[tauri::command]
pub fn check_ffmpeg(state: State<'_, AppState>) -> Result<String, String> {
    Ok(state.ffmpeg.get_path().to_string_lossy().to_string())
}

#[derive(serde::Serialize)]
pub struct AiApiKeysPayload {
    pub gemini_api_key: String,
    pub groq_api_key: String,
}

#[tauri::command]
pub fn get_ai_api_keys() -> AiApiKeysPayload {
    let (gemini, groq) = crate::services::secrets::get_ai_api_keys();
    AiApiKeysPayload {
        gemini_api_key: gemini.unwrap_or_default(),
        groq_api_key: groq.unwrap_or_default(),
    }
}

#[tauri::command]
pub fn set_ai_api_key(provider: String, value: String) -> Result<(), String> {
    crate::services::secrets::set_ai_api_key(&provider, &value)
}

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> AppConfig {
    let mut cfg = state.storage.load_config();
    // Never expose the Twitch session token to the frontend
    cfg.twitch_token = None;
    cfg
}

pub fn allow_config_asset_dirs(app_handle: &AppHandle, cfg: &AppConfig) {
    let scope = app_handle.asset_protocol_scope();
    let dirs = [
        Some(&cfg.download_dir),
        cfg.vod_download_dir.as_ref(),
        cfg.clip_download_dir.as_ref(),
        cfg.stream_download_dir.as_ref(),
        cfg.chat_download_dir.as_ref(),
        cfg.web_download_dir.as_ref(),
        cfg.studio_download_dir.as_ref(),
    ];
    for dir in dirs.into_iter().flatten() {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            let _ = scope.allow_directory(trimmed, true);
        }
    }
}

#[tauri::command]
pub async fn save_config(
    config: AppConfig,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let saved = state
        .storage
        .update_config(|existing| {
            let preserved_daemon_targets = existing.daemon_targets.clone();
            let preserved_username = existing.twitch_username.clone();
            let preserved_avatar = existing.twitch_avatar.clone();
            *existing = config.clone();
            // Keep session & daemon rules authoritative in Rust
            existing.twitch_token = None;
            if existing.twitch_username.is_none() && preserved_username.is_some() {
                existing.twitch_username = preserved_username;
            }
            if existing.twitch_avatar.is_none() && preserved_avatar.is_some() {
                existing.twitch_avatar = preserved_avatar;
            }
            if !preserved_daemon_targets.is_empty() && existing.daemon_targets.is_empty() {
                existing.daemon_targets = preserved_daemon_targets;
            }
        })
        .map_err(|e| e.to_string())?;
    allow_config_asset_dirs(&app_handle, &saved);
    state.daemon.set_save_dir(saved.download_dir.clone()).await;
    sync_global_limit_to_active(&state, saved.speed_limit_mbps, false);
    Ok(())
}

#[tauri::command]
pub async fn export_app_config_file(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let mut cfg = state.storage.load_config();
    // Never export credentials into backup JSON
    cfg.twitch_token = None;
    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    let file = rfd::AsyncFileDialog::new()
        .set_title("Exportar configuración completa de TwikHub")
        .set_file_name("twikhub_backup.json")
        .add_filter("JSON Config", &["json"])
        .save_file()
        .await;
    if let Some(handle) = file {
        let path_str = handle.path().to_string_lossy().to_string();
        std::fs::write(handle.path(), json).map_err(|e| e.to_string())?;
        Ok(Some(path_str))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub async fn import_app_config_file(state: State<'_, AppState>) -> Result<Option<AppConfig>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title("Importar configuración de TwikHub (.json)")
        .add_filter("JSON Config", &["json"])
        .pick_file()
        .await;
    if let Some(handle) = file {
        let raw = std::fs::read_to_string(handle.path()).map_err(|e| e.to_string())?;
        let mut parsed: AppConfig = serde_json::from_str(&raw).map_err(|e| format!("Archivo JSON inválido: {}", e))?;
        parsed.twitch_token = None;
        // Never silently arm a post-download script from an imported backup JSON
        parsed.post_download_script = None;
        state.storage.save_config(&parsed).map_err(|e| e.to_string())?;
        state.daemon.replace_targets(parsed.daemon_targets.clone()).await;
        Ok(Some(parsed))
    } else {
        Ok(None)
    }
}
