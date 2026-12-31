pub use commands::downloads::run_post_download_script;

pub mod commands;
pub mod engine;
pub mod platforms;
pub mod services;

use engine::{DynamicRateLimiter, FfmpegEngine, HlsDownloader};
use platforms::{
    KickClient, TwitchClient,
};
use services::{
    AccountManager, ChatEngine, DaemonManager, NotificationService, StorageManager, WebEngine,
};

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Manager;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SavedChannelLiveStatus {
    pub platform: String,
    pub name: String,
    pub display_name: String,
    pub avatar_url: String,
    pub is_live: bool,
    pub title: String,
    pub game_name: String,
    pub viewer_count: u64,
    pub followers_count: u64,
    pub live_thumbnail: String,
    pub banner_url: String,
    pub last_broadcast_title: Option<String>,
}

#[derive(Clone)]
pub struct ActiveDownloadHandle {
    pub cancel_token: Arc<AtomicBool>,
    pub stop_and_save_token: Arc<AtomicBool>,
    pub rate_limiter: Arc<DynamicRateLimiter>,
    pub has_custom_limit: Arc<AtomicBool>,
    pub output_path: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemuxedFileResult {
    pub file_path: String,
    pub file_name: String,
    pub duration_seconds: f64,
    pub file_size_bytes: u64,
}

pub struct AppState {
    pub ffmpeg: Arc<FfmpegEngine>,
    pub hls: Arc<HlsDownloader>,
    pub twitch: Arc<Mutex<TwitchClient>>,
    pub kick: Arc<KickClient>,
    pub storage: Arc<StorageManager>,
    pub account: Arc<AccountManager>,
    pub chat: Arc<ChatEngine>,
    pub daemon: Arc<DaemonManager>,
    pub tiktok: Arc<platforms::TikTokClient>,
    pub web: Arc<WebEngine>,
    pub notifications: Arc<NotificationService>,
    pub active_downloads: Arc<Mutex<HashMap<String, ActiveDownloadHandle>>>,
}

pub(crate) fn sync_global_limit_to_active(state: &AppState, limit_mb_s: Option<f64>, force_all: bool) {
    let normalized = match limit_mb_s {
        Some(v) if v > 0.001 => Some(v),
        _ => None,
    };
    {
        let map = state.active_downloads.lock();
        for handle in map.values() {
            if force_all || !handle.has_custom_limit.load(Ordering::Relaxed) {
                if force_all {
                    handle.has_custom_limit.store(false, Ordering::Relaxed);
                }
                handle.rate_limiter.set_limit_mb_s(normalized);
            }
        }
    }
    state.daemon.update_global_speed_limit(normalized);
}

pub(crate) fn graceful_shutdown(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    let has_active_dl = {
        let active = state.active_downloads.lock();
        for handle in active.values() {
            handle.stop_and_save_token.store(true, Ordering::SeqCst);
        }
        !active.is_empty()
    };
    let daemon = state.daemon.clone();
    let app_c = app.clone();
    if !has_active_dl && !daemon.has_active_recordings() {
        app.exit(0);
        return;
    }
    tauri::async_runtime::spawn(async move {
        daemon.stop_all_recordings_gracefully(25).await;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
        while tokio::time::Instant::now() < deadline {
            if app_c.state::<AppState>().active_downloads.lock().is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
        app_c.exit(0);
    });
}


#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    platforms::tiktok::TempCookieFile::cleanup_stale_files();
    let storage = Arc::new(StorageManager::new());
    let active_twitch_token = services::secrets::resolve_and_migrate_twitch_token(&storage);
    let cfg = storage.load_config();

    let ffmpeg = Arc::new(FfmpegEngine::new());
    let hls = Arc::new(HlsDownloader::new(ffmpeg.clone()));
    let twitch = Arc::new(Mutex::new(TwitchClient::new(active_twitch_token)));
    let kick = Arc::new(KickClient::new());
    let ytdlp_bin = WebEngine::find_binary("yt-dlp.exe").unwrap_or_else(|| std::path::PathBuf::from("yt-dlp.exe"));
    let tiktok = Arc::new(platforms::TikTokClient::new(ytdlp_bin, storage.tiktok_cookies_path()));
    let account = Arc::new(AccountManager::new());
    let chat = Arc::new(ChatEngine::new());
    let notifications = Arc::new(NotificationService::new(ffmpeg.clone()));
    let daemon = Arc::new(DaemonManager::new(
        twitch.clone(),
        kick.clone(),
        tiktok.clone(),
        hls.clone(),
        storage.clone(),
        notifications.clone(),
        cfg.daemon_targets.clone(),
        cfg.download_dir.clone(),
    ));
    let web = Arc::new(WebEngine::new(ffmpeg.get_path().to_path_buf(), storage.clone()));

    let active_downloads = Arc::new(Mutex::new(HashMap::new()));

    let daemon_clone = daemon.clone();
    let download_dir = cfg.download_dir.clone();

    let app_state = AppState {
        ffmpeg,
        hls,
        twitch,
        kick,
        storage,
        account,
        chat,
        daemon,
        tiktok,
        web,
        notifications,
        active_downloads,
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(app_state)
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let daemon_for_setup = daemon_clone.clone();
            let d_dir = download_dir.clone();
            tauri::async_runtime::spawn(async move {
                daemon_for_setup.set_app_handle(app_handle.clone()).await;
            });
            daemon_clone.start_loop(d_dir, Some(app.handle().clone()));

            // System Tray setup (allows background Daemon 24/7 & Compressor queue)
            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
            if let (
                Ok(show_item),
                Ok(check_daemon_item),
                Ok(pause_all_item),
                Ok(resume_all_item),
                Ok(quit_item),
            ) = (
                MenuItem::with_id(app, "tray_show", "Abrir TwikHub", true, None::<&str>),
                MenuItem::with_id(app, "tray_check_daemon", "Comprobar Daemon 24/7 ahora", true, None::<&str>),
                MenuItem::with_id(app, "tray_pause_all", "Pausar todo el Radar 24/7", true, None::<&str>),
                MenuItem::with_id(app, "tray_resume_all", "Reanudar todo el Radar 24/7", true, None::<&str>),
                MenuItem::with_id(app, "tray_quit", "Salir completamente", true, None::<&str>),
            ) {
                if let Ok(menu) = Menu::with_items(
                    app,
                    &[&show_item, &check_daemon_item, &pause_all_item, &resume_all_item, &quit_item],
                ) {
                    let mut builder = TrayIconBuilder::new()
                        .menu(&menu)
                        .tooltip("TwikHub • Daemon 24/7 y Descargas");
                    if let Some(icon) = app.default_window_icon().cloned() {
                        builder = builder.icon(icon);
                    }
                    let _ = builder
                        .on_menu_event(|app, event| match event.id().as_ref() {
                            "tray_show" => {
                                if let Some(w) = app.get_webview_window("main") {
                                    let _ = w.show();
                                    let _ = w.unminimize();
                                    let _ = w.set_focus();
                                }
                            }
                            "tray_check_daemon" => {
                                let state = app.state::<AppState>();
                                let daemon = state.daemon.clone();
                                let app_c = app.clone();
                                tauri::async_runtime::spawn(async move {
                                    let dir = daemon.get_save_dir().await;
                                    daemon.check_all_targets(&dir, Some(&app_c)).await;
                                });
                            }
                            "tray_pause_all" | "tray_resume_all" => {
                                use tauri::Emitter;
                                let enable = event.id().as_ref() == "tray_resume_all";
                                let state = app.state::<AppState>();
                                let daemon = state.daemon.clone();
                                let storage = state.storage.clone();
                                let app_c = app.clone();
                                tauri::async_runtime::spawn(async move {
                                    let updated = daemon.set_all_enabled(enable).await;
                                    let mut cfg = storage.load_config();
                                    for t in &mut cfg.daemon_targets {
                                        if let Some(u) = updated.iter().find(|u| u.id == t.id) {
                                            t.enabled = u.enabled;
                                        }
                                    }
                                    let _ = storage.save_config(&cfg);
                                    let _ = app_c.emit("daemon-targets-updated", &updated);
                                });
                            }
                            "tray_quit" => {
                                graceful_shutdown(app);
                            }
                            _ => {}
                        })
                        .on_tray_icon_event(|tray, event| {
                            if let TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            } = event
                            {
                                let app = tray.app_handle();
                                if let Some(w) = app.get_webview_window("main") {
                                    let _ = w.show();
                                    let _ = w.unminimize();
                                    let _ = w.set_focus();
                                }
                            }
                        })
                        .build(app);
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let state = window.state::<AppState>();
                    let cfg = state.storage.load_config();
                    if cfg.close_to_tray {
                        api.prevent_close();
                        let _ = window.hide();
                    } else if !state.active_downloads.lock().is_empty() || state.daemon.has_active_recordings() {
                        api.prevent_close();
                        let _ = window.hide();
                        graceful_shutdown(window.app_handle());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::config::check_ffmpeg,
            commands::config::get_config,
            commands::config::save_config,
            commands::auth::login_twitch_token,
            commands::auth::auto_detect_twitch_cookie,
            commands::auth::detect_browser_twitch_cookie,
            commands::auth::open_twitch_internal_login,
            commands::auth::launch_external_browser_login,
            commands::auth::logout_twitch,
            commands::auth::get_tiktok_auth_status,
            commands::auth::logout_tiktok,
            commands::auth::open_tiktok_internal_login,
            commands::auth::get_web_accounts_status,
            commands::auth::open_web_account_login,
            commands::auth::test_web_account_session,
            commands::auth::logout_web_account,
            commands::platforms::get_twitch_channel,
            commands::platforms::get_live_m3u8_links,
            commands::platforms::get_twitch_qualities,
            commands::platforms::get_twitch_channel_videos,
            commands::platforms::get_twitch_channel_clips,
            commands::platforms::get_twitch_vod_info,
            commands::platforms::get_twitch_vod_qualities,
            commands::platforms::get_twitch_clip_qualities,
            commands::platforms::get_twitch_clip_info,
            commands::platforms::get_kick_channel,
            commands::platforms::get_kick_videos,
            commands::platforms::get_kick_clips,
            commands::platforms::get_kick_qualities,
            commands::platforms::get_kick_video_info,
            commands::platforms::get_kick_clip_info,
            commands::platforms::get_kick_video_qualities,
            commands::platforms::get_tiktok_channel,
            commands::platforms::get_tiktok_qualities,
            commands::web::proxy_media_bytes,
            commands::web::download_thumbnail,
            commands::platforms::get_twitch_vod_chat,
            commands::platforms::analyze_chat_hype,
            commands::platforms::export_chat_srt,
            commands::daemon::get_daemon_targets,
            commands::daemon::add_daemon_target,
            commands::daemon::update_daemon_target,
            commands::daemon::remove_daemon_target,
            commands::daemon::toggle_daemon_target,
            commands::daemon::stop_and_save_daemon_target,
            commands::daemon::cancel_daemon_target,
            commands::daemon::check_daemon_targets_now,
            commands::daemon::reorder_daemon_targets,
            commands::studio::export_vertical_video,
            commands::downloads::start_download,
            commands::downloads::stop_and_save_download,
            commands::downloads::remux_convert_video,
            commands::downloads::enqueue_convert_video,
            commands::downloads::scan_orphan_captures,
            commands::downloads::rescue_orphan_capture,
            commands::downloads::delete_orphan_capture,
            commands::downloads::set_download_speed_limit,
            commands::downloads::set_global_speed_limit,
            commands::downloads::cancel_download,
            commands::studio::lossless_cut,
            commands::downloads::generate_file_name,
            commands::dialogs::open_video_file_dialog,
            commands::dialogs::open_multiple_videos_dialog,
            commands::dialogs::open_folder_dialog,
            commands::dialogs::open_subtitle_path_dialog,
            commands::dialogs::open_cookie_file_dialog,
            commands::dialogs::open_script_file_dialog,
            commands::dialogs::open_image_file_dialog,
            commands::dialogs::open_file_dialog,
            commands::dialogs::open_subtitle_file_dialog_and_read,
            commands::downloads::execute_post_download_script,
            commands::system::open_in_file_manager,
            commands::system::open_media_file,
            commands::system::get_local_transmux_url,
            commands::system::get_local_transmux_info,
            commands::system::generate_seek_sprite,
            commands::system::open_in_browser,
            commands::platforms::check_saved_channels_status,
            commands::web::extract_web_media,
            commands::web::download_web_video,
            commands::web::download_web_video_advanced,
            commands::web::download_web_gallery,
            commands::web::download_direct_image,
            commands::studio::get_video_metadata,
            commands::studio::extract_video_frame,
            commands::studio::detect_video_hype,
            commands::studio::export_pro_framed_clip,
            commands::studio::export_studio_composition,
            commands::studio::cancel_studio_export,
            commands::compressor::compress_video_file,
            commands::compressor::pause_compress_job,
            commands::compressor::resume_compress_job,
            commands::compressor::preview_compress_sample,
            commands::compressor::scan_folder_videos,
            commands::compressor::analyze_video_compression,
            commands::compressor::plan_smart_2gb_compression,
            commands::studio::generate_ai_subtitles,
            commands::studio::get_whisper_status,
            commands::studio::export_subtitles_to_file,
            commands::studio::export_subtitles_alpha_clip,
            commands::studio::cancel_subtitles_alpha_export,
            commands::studio::render_subtitle_preview_frame,
            commands::studio::extract_video_thumbnail,
            commands::studio::extract_video_audio,
            commands::studio::generate_filmstrip_thumbnails,
            commands::system::set_system_wake_lock,
            commands::system::hide_to_tray,
            commands::system::trigger_system_action,
            commands::system::get_app_statistics,
            commands::system::record_app_statistic,
            commands::system::send_windows_notification,
            commands::system::check_disk_space,
            commands::system::get_system_diagnostics,
            commands::web::update_ytdlp_engine,
            commands::web::update_gallerydl_engine,
            commands::web::download_selected_web_images,
            commands::web::download_web_subtitles_only,
            commands::web::fetch_web_channel_feed,
            commands::compressor::get_video_encoder_info,
            commands::studio::verify_media_integrity,
            commands::studio::repair_media_file,
            commands::studio::extract_audio_to_format,
            commands::studio::capture_video_frame_png,
            commands::studio::capture_sharp_thumbnail_png,
            commands::studio::save_base64_png_frame,
            commands::studio::detect_audio_silences,
            commands::studio::process_audio_pro,
            commands::studio::export_davinci_resolve_pack,
            commands::studio::search_local_subtitles_index,
            commands::studio::triage_library_file,
            commands::studio::separate_audio_stems,
            commands::config::export_app_config_file,
            commands::config::import_app_config_file,
            commands::config::get_ai_api_keys,
            commands::config::set_ai_api_key
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
