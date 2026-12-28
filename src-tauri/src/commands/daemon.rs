use crate::services::WatchTarget;
use crate::AppState;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub async fn get_daemon_targets(state: State<'_, AppState>) -> Result<Vec<WatchTarget>, String> {
    Ok(state.daemon.get_targets().await)
}

#[tauri::command]
pub async fn add_daemon_target(target: WatchTarget, state: State<'_, AppState>) -> Result<(), String> {
    state.daemon.add_target(target.clone()).await;
    let mut cfg = state.storage.load_config();
    cfg.daemon_targets.retain(|t| t.id != target.id);
    cfg.daemon_targets.push(target);
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn update_daemon_target(target: WatchTarget, state: State<'_, AppState>) -> Result<(), String> {
    let found = state.daemon.update_target(target.clone()).await;
    let mut cfg = state.storage.load_config();
    if let Some(existing) = cfg.daemon_targets.iter_mut().find(|t| t.id == target.id) {
        existing.platform = target.platform;
        existing.channel = target.channel;
        existing.quality = target.quality;
        existing.category_filter = target.category_filter;
        existing.title_regex = target.title_regex;
        existing.exclude_title_regex = target.exclude_title_regex;
        existing.discord_webhook = target.discord_webhook;
        existing.output_dir = target.output_dir;
        existing.enabled = target.enabled;
        existing.ad_handling = target.ad_handling;
        existing.use_filename_template = target.use_filename_template;
        existing.filename_template = target.filename_template;
        existing.output_format = target.output_format;
        existing.stable_sync = target.stable_sync;
        existing.record_mode = target.record_mode;
    } else if !found {
        return Err("Regla de vigilancia no encontrada".to_string());
    }
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn remove_daemon_target(id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.daemon.remove_target(&id).await;
    let mut cfg = state.storage.load_config();
    cfg.daemon_targets.retain(|t| t.id != id);
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn toggle_daemon_target(id: String, enabled: bool, state: State<'_, AppState>) -> Result<(), String> {
    state.daemon.toggle_target(&id, enabled).await;
    let mut cfg = state.storage.load_config();
    if let Some(t) = cfg.daemon_targets.iter_mut().find(|t| t.id == id) {
        t.enabled = enabled;
    }
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn stop_and_save_daemon_target(
    id: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<bool, String> {
    let ok = state.daemon.stop_and_save_target(&id).await;
    if ok {
        let targets = state.daemon.get_targets().await;
        let _ = app.emit("daemon-targets-updated", &targets);
    }
    Ok(ok)
}

#[tauri::command]
pub async fn cancel_daemon_target(
    id: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<bool, String> {
    let ok = state.daemon.cancel_recording_target(&id).await;
    if ok {
        let mut cfg = state.storage.load_config();
        if let Some(t) = cfg.daemon_targets.iter_mut().find(|t| t.id == id) {
            t.enabled = false;
        }
        let _ = state.storage.save_config(&cfg);
        let targets = state.daemon.get_targets().await;
        let _ = app.emit("daemon-targets-updated", &targets);
    }
    Ok(ok)
}

#[tauri::command]
pub async fn check_daemon_targets_now(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Vec<WatchTarget>, String> {
    let save_dir = state.daemon.get_save_dir().await;
    Ok(state.daemon.check_all_targets(&save_dir, Some(&app)).await)
}

