pub mod engine;
pub mod platforms;
pub mod services;

use engine::{DownloadProgress, DynamicRateLimiter, FfmpegEngine, FilmstripFrame, HlsDownloadOptions, HlsDownloader, StreamQuality};
use platforms::{
    KickChannel, KickClient, KickClipsResponse, KickVideo, KickVideoDetail, TwitchChannel, TwitchClient,
    TwitchClipsResponse, TwitchVod,
};
use services::{
    AccountManager, AppConfig, AppStats, ChatEngine, ChatMessage, DaemonManager, FileNameGenerator,
    HypeMoment, NotificationService, StorageManager, TwitchUserAccount, WatchTarget, WebEngine,
    WindowsNotificationRequest,
};

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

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
    pub web: Arc<WebEngine>,
    pub notifications: Arc<NotificationService>,
    pub active_downloads: Arc<Mutex<HashMap<String, ActiveDownloadHandle>>>,
}

fn sync_global_limit_to_active(state: &AppState, limit_mb_s: Option<f64>, force_all: bool) {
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

#[tauri::command]
fn check_ffmpeg(state: State<'_, AppState>) -> Result<String, String> {
    Ok(state.ffmpeg.get_path().to_string_lossy().to_string())
}

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> AppConfig {
    state.storage.load_config()
}

fn allow_config_asset_dirs(app_handle: &AppHandle, cfg: &AppConfig) {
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
async fn save_config(
    config: AppConfig,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let saved = state
        .storage
        .update_config(|existing| {
            *existing = config.clone();
        })
        .map_err(|e| e.to_string())?;
    allow_config_asset_dirs(&app_handle, &saved);
    state.daemon.set_save_dir(saved.download_dir.clone()).await;
    sync_global_limit_to_active(&state, saved.speed_limit_mbps, false);
    Ok(())
}

#[tauri::command]
async fn login_twitch_token(
    token: String,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<TwitchUserAccount, String> {
    let account = state.account.validate_token(&token).await.map_err(|e| e.to_string())?;

    // Update TwitchClient with active token
    {
        let mut tw = state.twitch.lock();
        *tw = TwitchClient::new(Some(account.token.clone()));
    }

    // Save to persistent config atomically
    let _ = state.storage.update_config(|cfg| {
        cfg.twitch_token = Some(account.token.clone());
        cfg.twitch_username = Some(account.display_name.clone());
        cfg.twitch_avatar = Some(account.profile_image_url.clone());
    });

    // If dedicated login window is open, close it
    if let Some(w) = app_handle.get_webview_window("twitch-login") {
        let _ = w.close();
    }
    let _ = app_handle.emit("twitch-login-success", &account);

    Ok(account)
}

#[tauri::command]
async fn auto_detect_twitch_cookie(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<TwitchUserAccount, String> {
    let token = AccountManager::detect_firefox_cookie()
        .ok_or_else(|| "No se encontró cookie de Twitch en Firefox. Inicia sesión con el navegador interno.".to_string())?;

    login_twitch_token(token, app_handle, state).await
}

#[tauri::command]
async fn open_twitch_internal_login(app_handle: AppHandle) -> Result<(), String> {
    if let Some(w) = app_handle.get_webview_window("twitch-login") {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }

    let login_url = WebviewUrl::External(
        "https://www.twitch.tv/login"
            .parse()
            .map_err(|e: url::ParseError| e.to_string())?,
    );

    // Injected script to intercept token via fetch, XHR, cookie and localStorage
    let script = r#"
        (function() {
            var sent = false;
            function sendToken(token) {
                if (sent || !token || token.length < 20) return;
                sent = true;
                window.location.replace("https://twikhub.local/oauth_callback?token=" + encodeURIComponent(token));
            }

            function injectBanner() {
                if (document.getElementById("twikhub-auth-banner")) return;
                var banner = document.createElement("div");
                banner.id = "twikhub-auth-banner";
                banner.innerHTML = "🔐 <b>TwikHub</b>: Inicia sesión con tu cuenta de Twitch. La vinculación se realizará automáticamente al entrar.";
                banner.setAttribute("style", "position:fixed;top:0;left:0;right:0;height:34px;background:linear-gradient(90deg,#9146ff,#772ce8);color:#fff;z-index:9999999;display:flex;align-items:center;justify-content:center;font-family:Segoe UI,sans-serif;font-size:12.5px;box-shadow:0 2px 8px rgba(0,0,0,0.5);pointer-events:none;");
                if (document.body) {
                    document.body.prepend(banner);
                } else if (document.documentElement) {
                    document.documentElement.appendChild(banner);
                }
            }

            try {
                var origFetch = window.fetch;
                if (origFetch) {
                    window.fetch = function() {
                        var args = arguments;
                        try {
                            if (args[1] && args[1].headers) {
                                var h = args[1].headers;
                                var auth = null;
                                if (typeof h.get === "function") {
                                    auth = h.get("Authorization") || h.get("authorization");
                                } else if (typeof h === "object") {
                                    auth = h["Authorization"] || h["authorization"];
                                }
                                if (auth && typeof auth === "string" && auth.indexOf("OAuth ") === 0) {
                                    sendToken(auth.substring(6).trim());
                                }
                            }
                        } catch(e) {}

                        return origFetch.apply(this, args).then(function(res) {
                            try {
                                var clone = res.clone();
                                clone.json().then(function(data) {
                                    if (data && data.access_token) {
                                        sendToken(data.access_token);
                                    } else if (data && data.data && data.data.login && data.data.login.accessToken) {
                                        sendToken(data.data.login.accessToken);
                                    }
                                }).catch(function(){});
                            } catch(e) {}
                            return res;
                        });
                    };
                }
            } catch(e) {}

            try {
                var origSet = XMLHttpRequest.prototype.setRequestHeader;
                XMLHttpRequest.prototype.setRequestHeader = function(header, value) {
                    try {
                        if (header && header.toLowerCase() === "authorization" && value && value.indexOf("OAuth ") === 0) {
                            sendToken(value.substring(6).trim());
                        }
                    } catch(e) {}
                    return origSet.apply(this, arguments);
                };
            } catch(e) {}

            function checkStorage() {
                injectBanner();
                try {
                    var match = document.cookie.match(/(?:^|;\s*)auth-token=([^;]+)/);
                    if (match && match[1]) {
                        sendToken(match[1].trim());
                        return;
                    }
                    if (window.localStorage) {
                        for (var i = 0; i < localStorage.length; i++) {
                            var k = localStorage.key(i);
                            if (k && (k === "twilight.auth.token" || k.indexOf("auth-token") !== -1)) {
                                var val = localStorage.getItem(k);
                                if (val && val.length >= 25) {
                                    sendToken(val.replace(/["']/g, "").trim());
                                    return;
                                }
                            }
                        }
                    }
                } catch(e) {}
            }

            setInterval(checkStorage, 600);
            checkStorage();
            if (document.readyState === "loading") {
                document.addEventListener("DOMContentLoaded", checkStorage);
            }
        })();
    "#;

    let app_handle_nav = app_handle.clone();
    let window = WebviewWindowBuilder::new(&app_handle, "twitch-login", login_url)
        .title("Iniciar sesión en Twitch - TwikHub")
        .inner_size(520.0, 740.0)
        .center()
        .resizable(true)
        .initialization_script(script)
        .on_navigation(move |url| {
            let url_str = url.as_str();
            let app = app_handle_nav.clone();
            if url_str.contains("twikhub.local/oauth_callback") {
                if let Some(token) = url.query_pairs().find(|(k, _)| k == "token").map(|(_, v)| v.to_string()) {
                    tauri::async_runtime::spawn(async move {
                        let state = app.state::<AppState>();
                        if let Ok(account) = login_twitch_token(token, app.clone(), state).await {
                            let _ = app.emit("twitch-login-success", &account);
                            if let Some(w) = app.get_webview_window("twitch-login") {
                                let _ = w.close();
                            }
                        }
                    });
                }
                return false;
            } else if url_str.contains("twitch.tv") && !url_str.contains("/login") && !url_str.contains("/passport") {
                // User may have just logged in and landed on twitch.tv home or channel
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(tokio::time::Duration::from_millis(1200)).await;
                    let state = app.state::<AppState>();
                    if let Ok(account) = detect_browser_twitch_cookie("webview".to_string(), app.clone(), state).await {
                        let _ = app.emit("twitch-login-success", &account);
                        if let Some(w) = app.get_webview_window("twitch-login") {
                            let _ = w.close();
                        }
                    }
                });
            }
            true
        })
        .build()
        .map_err(|e| e.to_string())?;

    let app_close = app_handle.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            let app = app_close.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
                let state = app.state::<AppState>();
                if let Ok(account) = detect_browser_twitch_cookie("webview".to_string(), app.clone(), state).await {
                    let _ = app.emit("twitch-login-success", &account);
                }
            });
        }
    });

    let app_poll = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        for _ in 0..120 {
            tokio::time::sleep(tokio::time::Duration::from_millis(1500)).await;
            if app_poll.get_webview_window("twitch-login").is_none() {
                break;
            }
            let state = app_poll.state::<AppState>();
            if let Ok(account) = detect_browser_twitch_cookie("webview".to_string(), app_poll.clone(), state).await {
                let _ = app_poll.emit("twitch-login-success", &account);
                if let Some(w) = app_poll.get_webview_window("twitch-login") {
                    let _ = w.close();
                }
                break;
            }
        }
    });

    Ok(())
}

fn find_script_path(script_name: &str) -> Option<std::path::PathBuf> {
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
    None
}

static CACHED_PYTHON_BIN: std::sync::OnceLock<String> = std::sync::OnceLock::new();

async fn find_python_binary() -> String {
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

#[tauri::command]
async fn detect_browser_twitch_cookie(
    browser: String,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<TwitchUserAccount, String> {
    let b = browser.to_lowercase();
    if b == "firefox" {
        return auto_detect_twitch_cookie(app_handle, state).await;
    }

    let script_path = find_script_path("extract_browser_cookie.py")
        .ok_or_else(|| "No se encontró el script extract_browser_cookie.py en la aplicación.".to_string())?;

    let python_bin = find_python_binary().await;

    let mut cmd = tokio::process::Command::new(python_bin);
    cmd.kill_on_drop(true);
    cmd.args([script_path.to_string_lossy().to_string(), b.clone()]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd
        .output()
        .await
        .map_err(|e| format!("Error al ejecutar script de extracción para {}: {}", b, e))?;

    let stdout_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let json: serde_json::Value = serde_json::from_str(&stdout_str)
        .map_err(|_| format!("Respuesta no válida del extractor: {}", stdout_str))?;

    if let Some(err) = json.get("error").and_then(|e| e.as_str()) {
        return Err(err.to_string());
    }

    let token = json
        .get("token")
        .and_then(|t| t.as_str())
        .ok_or_else(|| format!("No se encontró token en la respuesta de {}", b))?;

    login_twitch_token(token.to_string(), app_handle, state).await
}

#[tauri::command]
async fn launch_external_browser_login(browser: String) -> Result<(), String> {
    let login_url = "https://www.twitch.tv/login";
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let b = browser.to_lowercase();
        let mut cmd = std::process::Command::new("cmd");
        if b.contains("brave") {
            cmd.args(["/c", "start", "brave", login_url]);
        } else if b.contains("chrome") {
            cmd.args(["/c", "start", "chrome", login_url]);
        } else if b.contains("edge") {
            cmd.args(["/c", "start", "msedge", login_url]);
        } else if b.contains("firefox") {
            cmd.args(["/c", "start", "firefox", login_url]);
        } else {
            cmd.args(["/c", "start", "", login_url]);
        }
        cmd.creation_flags(0x08000000);
        let _ = cmd.spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(login_url).spawn();
        Ok(())
    }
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

    cmd.env("TWIKHUB_FILE", file_path)
        .env("TWIKHUB_TITLE", title.unwrap_or(""))
        .env("TWIKHUB_CHANNEL", channel.unwrap_or(""))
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
async fn execute_post_download_script(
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
async fn open_script_file_dialog() -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Scripts y Ejecutables (*.bat, *.cmd, *.ps1, *.exe)", &["bat", "cmd", "ps1", "exe", "vbs", "sh"])
        .add_filter("Todos los archivos (*.*)", &["*"])
        .set_title("Seleccionar script posterior a la descarga")
        .pick_file()
        .await;
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
async fn open_image_file_dialog(app_handle: AppHandle) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Imágenes (*.png, *.jpg, *.jpeg, *.webp)", &["png", "jpg", "jpeg", "webp"])
        .add_filter("Todos los archivos (*.*)", &["*"])
        .set_title("Seleccionar imagen o logo")
        .pick_file()
        .await;
    if let Some(ref f) = file {
        let _ = app_handle.asset_protocol_scope().allow_file(f.path());
    }
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
async fn open_file_dialog() -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title("Seleccionar archivo")
        .pick_file()
        .await;
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[derive(Debug, Clone, serde::Serialize)]
struct SubtitleFilePayload {
    path: String,
    name: String,
    content: String,
}

#[tauri::command]
async fn open_subtitle_file_dialog_and_read() -> Result<Option<SubtitleFilePayload>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Subtítulos (DaVinci / SRT / VTT / ASS)", &["srt", "vtt", "ass", "ssa", "txt"])
        .add_filter("Todos los archivos (*.*)", &["*"])
        .set_title("Importar subtítulos exportados (DaVinci Resolve / SRT / VTT / ASS)")
        .pick_file()
        .await;

    let Some(file) = file else {
        return Ok(None);
    };

    let path = file.path().to_path_buf();
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "subtitulos.srt".to_string());
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|e| format!("No se pudo leer el archivo de subtítulos: {}", e))?;

    let content = match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(err) => String::from_utf8_lossy(err.as_bytes()).to_string(),
    };

    Ok(Some(SubtitleFilePayload {
        path: path.to_string_lossy().to_string(),
        name,
        content,
    }))
}

#[tauri::command]
fn logout_twitch(state: State<'_, AppState>) -> Result<(), String> {
    {
        let mut tw = state.twitch.lock();
        *tw = TwitchClient::new(None);
    }

    let mut cfg = state.storage.load_config();
    cfg.twitch_token = None;
    cfg.twitch_username = None;
    cfg.twitch_avatar = None;
    state.storage.save_config(&cfg).map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_twitch_channel(
    login: String,
    state: State<'_, AppState>,
) -> Result<TwitchChannel, String> {
    let tw = state.twitch.lock().clone();
    tw.get_channel(&login).await.map_err(|e| e.to_string())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct LiveM3u8Links {
    pub platform: String,
    pub channel: String,
    pub master_m3u8: Option<String>,
    pub source_m3u8: Option<String>,
    pub dvr_master_m3u8: Option<String>,
    pub dvr_source_m3u8: Option<String>,
    pub dvr_vod_id: Option<String>,
    pub qualities: Vec<StreamQuality>,
}

#[tauri::command]
async fn get_live_m3u8_links(
    platform: String,
    channel: String,
    state: State<'_, AppState>,
) -> Result<LiveM3u8Links, String> {
    let plat = platform.trim().to_lowercase();
    let clean = channel.trim().trim_start_matches('@').to_string();

    if plat == "kick" {
        let ch = state.kick.get_channel(&clean).await.map_err(|e| e.to_string())?;
        if !ch.is_live {
            return Err("El canal de Kick está offline".to_string());
        }
        let master_m3u8 = ch.playback_url.clone();
        let qualities = if let Some(ref pb) = master_m3u8 {
            state.hls.fetch_qualities(pb).await.unwrap_or_default()
        } else {
            Vec::new()
        };
        let source_m3u8 = qualities
            .first()
            .map(|q| q.url.clone())
            .or_else(|| master_m3u8.clone());

        let mut dvr_vod_id: Option<String> = None;
        let mut dvr_master_m3u8: Option<String> = None;
        let mut dvr_source_m3u8: Option<String> = None;
        if let Ok(videos) = state.kick.get_channel_videos(&clean).await {
            if let Some(live_vid) = videos.into_iter().find(|v| v.is_live && v.source_m3u8.is_some()) {
                dvr_vod_id = live_vid.uuid.clone().or_else(|| Some(live_vid.id.to_string()));
                dvr_master_m3u8 = live_vid.source_m3u8.clone();
                if let Some(ref dm) = dvr_master_m3u8 {
                    dvr_source_m3u8 = if let Ok(dquals) = state.hls.fetch_qualities(dm).await {
                        dquals.first().map(|q| q.url.clone()).or_else(|| Some(dm.clone()))
                    } else {
                        Some(dm.clone())
                    };
                }
            }
        }

        return Ok(LiveM3u8Links {
            platform: "kick".to_string(),
            channel: clean,
            master_m3u8,
            source_m3u8,
            dvr_master_m3u8,
            dvr_source_m3u8,
            dvr_vod_id,
            qualities,
        });
    }

    let tw = state.twitch.lock().clone();
    let master_m3u8 = tw.get_stream_m3u8(&clean).await.ok();
    let qualities = if let Some(ref m) = master_m3u8 {
        state.hls.fetch_qualities(m).await.unwrap_or_default()
    } else {
        Vec::new()
    };
    let source_m3u8 = qualities
        .first()
        .map(|q| q.url.clone())
        .or_else(|| master_m3u8.clone());

    let dvr_vod_id = tw.get_live_archive_vod_id(&clean).await.ok().flatten();
    let dvr_master_m3u8 = if let Some(ref vid) = dvr_vod_id {
        tw.get_vod_m3u8(vid).await.ok()
    } else {
        None
    };
    let mut dvr_source_m3u8 = if let Some(ref dm) = dvr_master_m3u8 {
        if let Ok(dquals) = state.hls.fetch_qualities(dm).await {
            dquals.first().map(|q| q.url.clone()).or_else(|| Some(dm.clone()))
        } else {
            Some(dm.clone())
        }
    } else {
        None
    };
    if dvr_source_m3u8.is_none() {
        dvr_source_m3u8 = tw.get_live_cloudfront_dvr_m3u8(&clean).await;
    }

    if master_m3u8.is_none() && dvr_master_m3u8.is_none() && dvr_source_m3u8.is_none() {
        return Err("El canal está offline o no devolvió enlace M3U8".to_string());
    }

    Ok(LiveM3u8Links {
        platform: "twitch".to_string(),
        channel: clean,
        master_m3u8,
        source_m3u8,
        dvr_master_m3u8,
        dvr_source_m3u8,
        dvr_vod_id,
        qualities,
    })
}

#[tauri::command]
async fn get_twitch_qualities(
    login: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let tw = state.twitch.lock().clone();
    let m3u8_url = tw.get_stream_m3u8(&login).await.map_err(|e| e.to_string())?;
    state.hls.fetch_qualities(&m3u8_url).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_twitch_channel_videos(
    login: String,
    limit: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<TwitchVod>, String> {
    let tw = state.twitch.lock().clone();
    tw.get_channel_videos(&login, limit.unwrap_or(24)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_twitch_channel_clips(
    login: String,
    limit: Option<u32>,
    filter: Option<String>,
    sort: Option<String>,
    cursor: Option<String>,
    state: State<'_, AppState>,
) -> Result<TwitchClipsResponse, String> {
    let tw = state.twitch.lock().clone();
    tw.get_channel_clips(
        &login,
        limit.unwrap_or(50),
        filter.as_deref(),
        sort.as_deref(),
        cursor.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_twitch_vod_info(
    vod_id: String,
    state: State<'_, AppState>,
) -> Result<platforms::TwitchVodDetail, String> {
    let tw = state.twitch.lock().clone();
    tw.get_vod_info(&vod_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_twitch_vod_qualities(
    vod_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let tw = state.twitch.lock().clone();
    let m3u8_url = tw.get_vod_m3u8(&vod_id).await.map_err(|e| e.to_string())?;
    state.hls.fetch_qualities(&m3u8_url).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_twitch_clip_qualities(
    slug: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let tw = state.twitch.lock().clone();
    tw.get_clip_qualities(&slug).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_twitch_clip_info(
    slug: String,
    state: State<'_, AppState>,
) -> Result<platforms::twitch::TwitchClipDetail, String> {
    let tw = state.twitch.lock().clone();
    tw.get_clip_info(&slug).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_kick_channel(
    slug: String,
    state: State<'_, AppState>,
) -> Result<KickChannel, String> {
    state.kick.get_channel(&slug).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_kick_videos(
    slug: String,
    state: State<'_, AppState>,
) -> Result<Vec<KickVideo>, String> {
    state.kick.get_channel_videos(&slug).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_kick_clips(
    slug: String,
    time: Option<String>,
    sort: Option<String>,
    cursor: Option<String>,
    state: State<'_, AppState>,
) -> Result<KickClipsResponse, String> {
    state
        .kick
        .get_channel_clips(
            &slug,
            time.as_deref(),
            sort.as_deref(),
            cursor.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_kick_qualities(
    slug: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let channel = state.kick.get_channel(&slug).await.map_err(|e| e.to_string())?;
    let playback_url = channel.playback_url.ok_or_else(|| "El canal de Kick está offline".to_string())?;
    state.hls.fetch_qualities(&playback_url).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_kick_video_info(
    video_id: String,
    channel_slug: Option<String>,
    state: State<'_, AppState>,
) -> Result<KickVideoDetail, String> {
    state
        .kick
        .get_video_info(&video_id, channel_slug.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_kick_clip_info(
    clip_id: String,
    channel_slug: Option<String>,
    state: State<'_, AppState>,
) -> Result<platforms::kick::KickClipDetail, String> {
    state
        .kick
        .get_clip_info(&clip_id, channel_slug.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_kick_video_qualities(
    video_id: String,
    channel_slug: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let info = state
        .kick
        .get_video_info(&video_id, channel_slug.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    if info.source_m3u8.is_empty() {
        return Err("No se encontró URL de reproducción M3U8 para este vídeo de Kick".to_string());
    }
    state.hls.fetch_qualities(&info.source_m3u8).await.map_err(|e| e.to_string())
}

fn is_safe_public_http_url(raw: &str) -> Result<url::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err("URL de proxy inválida".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "URL de proxy inválida".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Solo se permiten URLs HTTP/HTTPS".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL sin host válido".to_string())?
        .to_ascii_lowercase();
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err("Acceso a host interno bloqueado".to_string());
    }
    let host_unbracketed = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host_unbracketed.parse::<std::net::IpAddr>() {
        let blocked = match ip {
            std::net::IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_unspecified()
                    || v4.is_broadcast()
            }
            std::net::IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_unique_local()
                    || v6.is_unicast_link_local()
            }
        };
        if blocked {
            return Err("Acceso a IP privada o local bloqueado".to_string());
        }
    }
    Ok(parsed)
}

#[tauri::command]
async fn proxy_media_bytes(
    url: String,
    range_start: Option<u64>,
    range_end: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    let parsed_url = is_safe_public_http_url(&url)?;
    let safe_url = parsed_url.to_string();
    let host = parsed_url
        .host_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let is_kick = host == "kick.com" || host.ends_with(".kick.com");
    let is_twitch = host == "twitch.tv"
        || host.ends_with(".twitch.tv")
        || host == "ttvnw.net"
        || host.ends_with(".ttvnw.net");

    static PROXY_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let client = PROXY_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(20))
            .build()
            .unwrap_or_default()
    });

    let mut req = client
        .get(&safe_url)
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        );

    if is_kick {
        req = req
            .header(reqwest::header::REFERER, "https://kick.com/")
            .header(reqwest::header::ORIGIN, "https://kick.com");
    } else if is_twitch {
        req = req.header(reqwest::header::REFERER, "https://www.twitch.tv/");
    }

    if let (Some(start), Some(end)) = (range_start, range_end) {
        req = req.header(reqwest::header::RANGE, format!("bytes={}-{}", start, end));
    } else if let Some(start) = range_start {
        req = req.header(reqwest::header::RANGE, format!("bytes={}-", start));
    }

    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            if let Ok(bytes) = resp.bytes().await {
                return Ok(tauri::ipc::Response::new(bytes.to_vec()));
            }
        }
    }

    // Fallback to Windows curl.exe (SChannel TLS) for Cloudflare-protected origins such as Kick
    #[cfg(target_os = "windows")]
    {
        let mut cmd = tokio::process::Command::new("curl.exe");
        cmd.kill_on_drop(true);
        cmd.creation_flags(0x08000000);
        cmd.arg("-s")
            .arg("--max-redirs")
            .arg("0")
            .arg("--fail")
            .arg("-H")
            .arg("User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36");

        if is_kick {
            cmd.arg("-H").arg("Referer: https://kick.com/");
            cmd.arg("-H").arg("Origin: https://kick.com");
        } else if is_twitch {
            cmd.arg("-H").arg("Referer: https://www.twitch.tv/");
        }
        if let (Some(start), Some(end)) = (range_start, range_end) {
            cmd.arg("-r").arg(format!("{}-{}", start, end));
        } else if let Some(start) = range_start {
            cmd.arg("-r").arg(format!("{}-", start));
        }

        let output = cmd
            .arg("--")
            .arg(&safe_url)
            .output()
            .await
            .map_err(|e| format!("Error al cargar recurso multimedia: {}", e))?;

        if output.status.success() {
            return Ok(tauri::ipc::Response::new(output.stdout));
        }
    }

    Err("No se pudo cargar el segmento de previsualización".to_string())
}

#[tauri::command]
async fn download_direct_image(
    url: String,
    output_path: String,
) -> Result<String, String> {
    ChatEngine::save_thumbnail(&url, &output_path).await.map_err(|e| e.to_string())?;
    Ok(output_path)
}

#[tauri::command]
async fn download_thumbnail(
    url: String,
    filename: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let cfg = state.storage.load_config();
    let clean_filename = filename.replace(|c: char| !c.is_alphanumeric() && c != '_' && c != '-', "_");
    let output_path = std::path::Path::new(&cfg.download_dir)
        .join(format!("{}.jpg", clean_filename))
        .to_string_lossy()
        .to_string();

    ChatEngine::save_thumbnail(&url, &output_path).await.map_err(|e| e.to_string())?;
    Ok(output_path)
}

#[tauri::command]
async fn get_twitch_vod_chat(
    vod_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<ChatMessage>, String> {
    state.chat.fetch_twitch_vod_chat(&vod_id, 2000).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn analyze_chat_hype(messages: Vec<ChatMessage>) -> Vec<HypeMoment> {
    ChatEngine::analyze_hype(&messages)
}

#[tauri::command]
async fn export_chat_srt(
    messages: Vec<ChatMessage>,
    output_path: String,
) -> Result<(), String> {
    let srt = ChatEngine::export_to_srt(&messages);
    tokio::fs::write(&output_path, srt).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn get_daemon_targets(state: State<'_, AppState>) -> Result<Vec<WatchTarget>, String> {
    Ok(state.daemon.get_targets().await)
}

#[tauri::command]
async fn add_daemon_target(target: WatchTarget, state: State<'_, AppState>) -> Result<(), String> {
    state.daemon.add_target(target.clone()).await;
    let mut cfg = state.storage.load_config();
    cfg.daemon_targets.retain(|t| t.id != target.id);
    cfg.daemon_targets.push(target);
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn update_daemon_target(target: WatchTarget, state: State<'_, AppState>) -> Result<(), String> {
    let found = state.daemon.update_target(target.clone()).await;
    let mut cfg = state.storage.load_config();
    if let Some(existing) = cfg.daemon_targets.iter_mut().find(|t| t.id == target.id) {
        existing.platform = target.platform;
        existing.channel = target.channel;
        existing.quality = target.quality;
        existing.category_filter = target.category_filter;
        existing.title_regex = target.title_regex;
        existing.discord_webhook = target.discord_webhook;
        existing.output_dir = target.output_dir;
        existing.enabled = target.enabled;
        existing.ad_handling = target.ad_handling;
        existing.use_filename_template = target.use_filename_template;
        existing.filename_template = target.filename_template;
        existing.output_format = target.output_format;
        existing.stable_sync = target.stable_sync;
    } else if !found {
        return Err("Regla de vigilancia no encontrada".to_string());
    }
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn remove_daemon_target(id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.daemon.remove_target(&id).await;
    let mut cfg = state.storage.load_config();
    cfg.daemon_targets.retain(|t| t.id != id);
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn toggle_daemon_target(id: String, enabled: bool, state: State<'_, AppState>) -> Result<(), String> {
    state.daemon.toggle_target(&id, enabled).await;
    let mut cfg = state.storage.load_config();
    if let Some(t) = cfg.daemon_targets.iter_mut().find(|t| t.id == id) {
        t.enabled = enabled;
    }
    state.storage.save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn stop_and_save_daemon_target(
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
async fn cancel_daemon_target(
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
async fn check_daemon_targets_now(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Vec<WatchTarget>, String> {
    let save_dir = state.daemon.get_save_dir().await;
    Ok(state.daemon.check_all_targets(&save_dir, Some(&app)).await)
}

#[tauri::command]
async fn export_vertical_video(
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
async fn start_download(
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
fn stop_and_save_download(id: String, state: State<'_, AppState>) -> Result<(), String> {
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
struct QueuedProgressPayload {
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

fn build_converted_output_path(input_path: &str, fmt: &str, stable: bool) -> (std::path::PathBuf, &'static str) {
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
async fn remux_convert_video(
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
async fn enqueue_convert_video(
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

fn infer_orphan_target(path: &std::path::Path) -> Option<(&'static str, String)> {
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
async fn scan_orphan_captures(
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
async fn rescue_orphan_capture(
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
async fn delete_orphan_capture(path: String) -> Result<(), String> {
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
fn set_download_speed_limit(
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
fn set_global_speed_limit(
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
fn cancel_download(id: String, state: State<'_, AppState>) -> Result<(), String> {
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
async fn lossless_cut(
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
fn generate_file_name(
    template: String,
    channel: String,
    title: String,
    resolution: String,
    content_type: String,
) -> String {
    let mut vars = FileNameGenerator::create_date_vars(None);
    vars.insert("channel", channel);
    vars.insert("title", title);
    vars.insert("resolution", resolution);
    vars.insert("type", content_type);
    FileNameGenerator::generate(&template, &vars, "mp4")
}

#[tauri::command]
async fn open_video_file_dialog(app_handle: AppHandle) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Vídeos", &["mp4", "ts", "mkv", "mov", "avi", "webm", "m4v"])
        .set_title("Seleccionar archivo de vídeo")
        .pick_file()
        .await;
    if let Some(ref f) = file {
        let _ = app_handle.asset_protocol_scope().allow_file(f.path());
    }
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
async fn open_multiple_videos_dialog(app_handle: AppHandle) -> Result<Vec<String>, String> {
    let files = rfd::AsyncFileDialog::new()
        .add_filter("Vídeos", &["mp4", "ts", "mkv", "mov", "avi", "webm", "m4v", "flv"])
        .set_title("Seleccionar vídeo(s) para convertir / reparar")
        .pick_files()
        .await;
    let list = files.unwrap_or_default();
    for f in &list {
        let _ = app_handle.asset_protocol_scope().allow_file(f.path());
    }
    Ok(list
        .into_iter()
        .map(|f| f.path().to_string_lossy().to_string())
        .collect())
}

#[tauri::command]
async fn open_folder_dialog(app_handle: AppHandle) -> Result<Option<String>, String> {
    let folder = rfd::AsyncFileDialog::new()
        .set_title("Seleccionar carpeta de descarga")
        .pick_folder()
        .await;
    if let Some(ref f) = folder {
        let _ = app_handle.asset_protocol_scope().allow_directory(f.path(), true);
    }
    Ok(folder.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
async fn open_subtitle_path_dialog(app_handle: AppHandle) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Subtítulos (*.srt, *.ass, *.ssa, *.vtt)", &["srt", "ass", "ssa", "vtt"])
        .set_title("Seleccionar archivo de subtítulos")
        .pick_file()
        .await;
    if let Some(ref f) = file {
        let _ = app_handle.asset_protocol_scope().allow_file(f.path());
    }
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
async fn open_cookie_file_dialog() -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Cookies", &["txt"])
        .set_title("Seleccionar archivo cookies.txt")
        .pick_file()
        .await;
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
fn open_in_file_manager(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let p = std::path::Path::new(&path);
        if p.is_file() {
            let _ = std::process::Command::new("explorer")
                .args(["/select,", &path])
                .spawn();
        } else {
            let _ = std::process::Command::new("explorer")
                .arg(&path)
                .spawn();
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(())
    }
}

#[tauri::command]
fn open_media_file(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("Ruta de archivo inválida".to_string());
    }
    let p = std::path::Path::new(trimmed);
    if !p.is_file() {
        return Err("El archivo especificado no existe".to_string());
    }
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let allowed = ["mp4", "mkv", "ts", "mov", "avi", "webm", "m4v", "mp3", "m4a", "wav", "flac", "aac", "ogg", "jpg", "jpeg", "png", "webp", "gif", "srt", "ass", "vtt"];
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
fn open_in_browser(url: String, app_handle: AppHandle) -> Result<(), String> {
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

#[tauri::command]
async fn check_saved_channels_status(
    channels: Vec<services::SavedChannel>,
    state: State<'_, AppState>,
) -> Result<Vec<SavedChannelLiveStatus>, String> {
    let tw = state.twitch.lock().clone();
    let kick = state.kick.clone();

    let twitch_logins: Vec<String> = channels
        .iter()
        .filter(|c| c.platform.eq_ignore_ascii_case("twitch"))
        .map(|c| c.name.trim().trim_start_matches('@').to_lowercase())
        .filter(|n| !n.is_empty())
        .collect();

    let semaphore = Arc::new(tokio::sync::Semaphore::new(6));
    let total = channels.len();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let twitch_fut = async {
        if twitch_logins.is_empty() {
            std::collections::HashMap::new()
        } else {
            tw.get_channels_live_batch(&twitch_logins).await
        }
    };

    let kick_fut = async {
        let mut kick_handles = Vec::new();
        for (idx, ch) in channels.iter().enumerate() {
            if !ch.platform.eq_ignore_ascii_case("twitch") {
                let sem = semaphore.clone();
                let kick_c = kick.clone();
                let slug = ch.name.clone();
                kick_handles.push(tokio::spawn(async move {
                    let _permit = sem.acquire_owned().await;
                    let info = kick_c.get_channel(&slug).await.ok();
                    (idx, info)
                }));
            }
        }
        let mut kick_map = std::collections::HashMap::new();
        for handle in kick_handles {
            if let Ok((idx, Some(info))) = handle.await {
                kick_map.insert(idx, info);
            }
        }
        kick_map
    };

    let (twitch_map, kick_map) = tokio::join!(twitch_fut, kick_fut);

    let mut statuses = Vec::with_capacity(total);
    for (idx, ch) in channels.into_iter().enumerate() {
        let mut status = SavedChannelLiveStatus {
            platform: ch.platform.clone(),
            name: ch.name.clone(),
            display_name: ch.display_name.clone(),
            avatar_url: ch.avatar_url.clone(),
            is_live: false,
            title: String::new(),
            game_name: String::new(),
            viewer_count: 0,
            followers_count: 0,
            live_thumbnail: String::new(),
            banner_url: String::new(),
            last_broadcast_title: None,
        };

        if ch.platform.eq_ignore_ascii_case("twitch") {
            let key = ch.name.trim().trim_start_matches('@').to_lowercase();
            if let Some(info) = twitch_map.get(&key) {
                status.is_live = info.is_live;
                status.title = if info.is_live {
                    info.title.clone()
                } else {
                    info.last_broadcast_title.clone().unwrap_or_default()
                };
                status.game_name = if info.is_live {
                    info.game_name.clone()
                } else {
                    info.last_broadcast_game.clone().unwrap_or_default()
                };
                status.viewer_count = info.viewer_count;
                status.followers_count = info.followers_count;
                status.live_thumbnail = format!(
                    "https://static-cdn.jtvnw.net/previews-ttv/live_user_{}-640x360.jpg?t={}",
                    key, now
                );
                status.banner_url = info
                    .banner_image_url
                    .clone()
                    .or_else(|| info.offline_image_url.clone())
                    .unwrap_or_else(|| ch.avatar_url.clone());
                status.last_broadcast_title = info.last_broadcast_title.clone();
            }
        } else if let Some(info) = kick_map.get(&idx) {
            status.is_live = info.is_live;
            status.title = if info.is_live {
                info.title.clone()
            } else {
                info.last_broadcast_title.clone().unwrap_or_default()
            };
            status.game_name = info.category.clone();
            status.viewer_count = info.viewers;
            status.followers_count = info.followers_count;
            status.live_thumbnail = info
                .thumbnail
                .clone()
                .unwrap_or_else(|| info.banner_image.clone().unwrap_or_default());
            status.banner_url = info
                .banner_image
                .clone()
                .or_else(|| info.offline_banner_image.clone())
                .unwrap_or_else(|| ch.avatar_url.clone());
            status.last_broadcast_title = info.last_broadcast_title.clone();
        }

        statuses.push(status);
    }

    Ok(statuses)
}

#[tauri::command]
async fn extract_web_media(
    url: String,
    state: State<'_, AppState>,
) -> Result<services::WebMediaItem, String> {
    state.web.extract_info(&url).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn download_web_video(
    url: String,
    output_path: String,
    format_id: Option<String>,
    is_audio_only: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let speed_limit = state.storage.load_config().speed_limit_mbps;
    state
        .web
        .download_video(&url, &output_path, format_id, is_audio_only, speed_limit)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn download_web_video_advanced(
    opts: services::WebAdvancedOptions,
    download_id: Option<String>,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let speed_limit = state.storage.load_config().speed_limit_mbps;
    let cancel_token = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    if let Some(ref id) = download_id {
        let rate_limiter = std::sync::Arc::new(engine::DynamicRateLimiter::new(speed_limit));
        state.active_downloads.lock().insert(
            id.clone(),
            ActiveDownloadHandle {
                cancel_token: cancel_token.clone(),
                stop_and_save_token: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
                rate_limiter,
                has_custom_limit: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
                output_path: opts.output_path.clone(),
            },
        );
    }

    let res = state
        .web
        .download_video_advanced(
            &opts,
            speed_limit,
            download_id.as_deref(),
            Some(cancel_token),
            Some(app_handle),
        )
        .await
        .map_err(|e| e.to_string());

    if let Some(ref id) = download_id {
        state.active_downloads.lock().remove(id);
    }

    res
}

#[tauri::command]
async fn download_web_gallery(
    url: String,
    output_dir: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .web
        .download_gallery(&url, &output_dir)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_video_metadata(
    path: String,
    state: State<'_, AppState>,
) -> Result<engine::VideoMetadata, String> {
    state.ffmpeg.get_video_metadata(&path).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn extract_video_frame(
    path: String,
    time_seconds: f64,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.ffmpeg.extract_video_frame(&path, time_seconds).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn detect_video_hype(
    app_handle: AppHandle,
    path: String,
    duration_seconds: f64,
    state: State<'_, AppState>,
) -> Result<engine::HypeDetectionResult, String> {
    state.ffmpeg.detect_audio_hype_peaks(Some(&app_handle), &path, duration_seconds).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn export_pro_framed_clip(
    app: tauri::AppHandle,
    params: engine::ProFramingParams,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.ffmpeg.export_pro_framed_clip(params, Some(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn export_studio_composition(
    app: tauri::AppHandle,
    params: engine::StudioExportParams,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.ffmpeg.export_studio_composition(params, Some(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn cancel_studio_export(state: State<'_, AppState>) -> Result<(), String> {
    state.ffmpeg.cancel_studio_export().await;
    Ok(())
}

#[tauri::command]
async fn compress_video_file(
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
fn pause_compress_job(job_id: String, state: State<'_, AppState>) -> bool {
    state.ffmpeg.pause_compress_job(&job_id)
}

#[tauri::command]
fn resume_compress_job(job_id: String, state: State<'_, AppState>) -> bool {
    state.ffmpeg.resume_compress_job(&job_id)
}

#[tauri::command]
async fn preview_compress_sample(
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
async fn scan_folder_videos(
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
async fn analyze_video_compression(
    input_path: String,
    state: State<'_, AppState>,
) -> Result<engine::ffmpeg::VideoCompressionAnalysis, String> {
    state
        .ffmpeg
        .analyze_video_for_compression(&input_path)
        .await
        .map_err(|e| e.to_string())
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
async fn get_whisper_status() -> Result<WhisperHardwareStatus, String> {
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

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DiskSpaceCheck {
    pub has_space: bool,
    pub free_mb: u64,
    pub total_mb: u64,
}

#[tauri::command]
async fn check_disk_space(path: String, required_mb: Option<u64>) -> Result<DiskSpaceCheck, String> {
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
async fn update_ytdlp_engine(state: State<'_, AppState>) -> Result<String, String> {
    state.web.update_ytdlp().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn download_selected_web_images(
    state: State<'_, AppState>,
    images: Vec<String>,
    output_dir: String,
) -> Result<usize, String> {
    state.web.download_selected_images(images, &output_dir).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_video_encoder_info(state: State<'_, AppState>) -> Result<String, String> {
    let (name, _) = state.ffmpeg.detect_best_video_encoder().await;
    Ok(name)
}

#[tauri::command]
async fn export_subtitles_to_file(source_path: String, target_path: String) -> Result<String, String> {
    let src = std::path::Path::new(&source_path);
    if !src.exists() {
        return Err("El archivo de subtítulos no existe.".to_string());
    }
    let target = std::path::Path::new(&target_path);
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::copy(src, target).map_err(|e| format!("Error al exportar subtítulos: {}", e))?;
    Ok(target_path)
}

#[tauri::command]
async fn export_subtitles_alpha_clip(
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
async fn cancel_subtitles_alpha_export(
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.ffmpeg.cancel_subtitle_export().await;
    Ok(())
}

#[tauri::command]
async fn render_subtitle_preview_frame(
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
async fn generate_ai_subtitles(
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

    if let Some(ref key) = gemini_api_key {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            cmd.env("TWIKHUB_GEMINI_API_KEY", trimmed);
        }
    }

    if let Some(ref key) = groq_api_key {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            cmd.env("TWIKHUB_GROQ_API_KEY", trimmed);
        }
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
async fn extract_video_thumbnail(
    path: String,
    time_seconds: Option<f64>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.ffmpeg.extract_video_thumbnail(&path, time_seconds).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn extract_video_audio(
    input_path: String,
    output_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.ffmpeg.extract_audio_track(&input_path, &output_path).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn generate_filmstrip_thumbnails(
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
fn set_system_wake_lock(prevent_sleep: bool) -> Result<(), String> {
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
fn hide_to_tray(app_handle: AppHandle) -> Result<(), String> {
    if let Some(win) = app_handle.get_webview_window("main") {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
async fn trigger_system_action(
    action: String,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    match action.as_str() {
        "shutdown" => {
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
            {
                let active = state.active_downloads.lock();
                for handle in active.values() {
                    handle.cancel_token.store(true, std::sync::atomic::Ordering::SeqCst);
                }
            }
            state.ffmpeg.cancel_studio_export().await;
            app_handle.exit(0);
            Ok("Cerrando aplicación...".to_string())
        }
        _ => Ok("Acción no reconocida".to_string()),
    }
}

#[tauri::command]
fn get_app_statistics(state: State<'_, AppState>) -> Result<AppStats, String> {
    Ok(state.storage.load_stats())
}

#[tauri::command]
fn record_app_statistic(
    platform: String,
    bytes: u64,
    is_clip: bool,
    state: State<'_, AppState>,
) -> Result<AppStats, String> {
    state.storage.record_stat(&platform, bytes, is_clip).map_err(|e| e.to_string())
}

#[tauri::command]
async fn send_windows_notification(
    req: WindowsNotificationRequest,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let cfg = state.storage.load_config();
    state.notifications.notify(&cfg, req).await
}

#[tauri::command]
async fn verify_media_integrity(
    path: String,
    state: State<'_, AppState>,
) -> Result<engine::ffmpeg::MediaIntegrityResult, String> {
    state.ffmpeg.verify_media_integrity(&path).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn extract_audio_to_format(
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
async fn capture_video_frame_png(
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
async fn detect_audio_silences(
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

#[tauri::command]
async fn export_app_config_file(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let cfg = state.storage.load_config();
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
async fn import_app_config_file(state: State<'_, AppState>) -> Result<Option<AppConfig>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title("Importar configuración de TwikHub (.json)")
        .add_filter("JSON Config", &["json"])
        .pick_file()
        .await;
    if let Some(handle) = file {
        let raw = std::fs::read_to_string(handle.path()).map_err(|e| e.to_string())?;
        let parsed: AppConfig = serde_json::from_str(&raw).map_err(|e| format!("Archivo JSON inválido: {}", e))?;
        state.storage.save_config(&parsed).map_err(|e| e.to_string())?;
        state.daemon.replace_targets(parsed.daemon_targets.clone()).await;
        Ok(Some(parsed))
    } else {
        Ok(None)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let storage = Arc::new(StorageManager::new());
    let cfg = storage.load_config();

    let ffmpeg = Arc::new(FfmpegEngine::new());
    let hls = Arc::new(HlsDownloader::new(ffmpeg.clone()));
    let twitch = Arc::new(Mutex::new(TwitchClient::new(cfg.twitch_token.clone())));
    let kick = Arc::new(KickClient::new());
    let account = Arc::new(AccountManager::new());
    let chat = Arc::new(ChatEngine::new());
    let notifications = Arc::new(NotificationService::new(ffmpeg.clone()));
    let daemon = Arc::new(DaemonManager::new(
        twitch.clone(),
        kick.clone(),
        hls.clone(),
        storage.clone(),
        notifications.clone(),
        cfg.daemon_targets.clone(),
        cfg.download_dir.clone(),
    ));
    let web = Arc::new(WebEngine::new(ffmpeg.get_path().to_path_buf()));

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
            if let (Ok(show_item), Ok(check_daemon_item), Ok(quit_item)) = (
                MenuItem::with_id(app, "tray_show", "Abrir TwikHub", true, None::<&str>),
                MenuItem::with_id(app, "tray_check_daemon", "Comprobar Daemon 24/7 ahora", true, None::<&str>),
                MenuItem::with_id(app, "tray_quit", "Salir completamente", true, None::<&str>),
            ) {
                if let Ok(menu) = Menu::with_items(app, &[&show_item, &check_daemon_item, &quit_item]) {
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
                            "tray_quit" => {
                                let state = app.state::<AppState>();
                                {
                                    let active = state.active_downloads.lock();
                                    for handle in active.values() {
                                        handle.cancel_token.store(true, std::sync::atomic::Ordering::SeqCst);
                                    }
                                }
                                app.exit(0);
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
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            check_ffmpeg,
            get_config,
            save_config,
            login_twitch_token,
            auto_detect_twitch_cookie,
            detect_browser_twitch_cookie,
            open_twitch_internal_login,
            launch_external_browser_login,
            logout_twitch,
            get_twitch_channel,
            get_live_m3u8_links,
            get_twitch_qualities,
            get_twitch_channel_videos,
            get_twitch_channel_clips,
            get_twitch_vod_info,
            get_twitch_vod_qualities,
            get_twitch_clip_qualities,
            get_twitch_clip_info,
            get_kick_channel,
            get_kick_videos,
            get_kick_clips,
            get_kick_qualities,
            get_kick_video_info,
            get_kick_clip_info,
            get_kick_video_qualities,
            proxy_media_bytes,
            download_thumbnail,
            get_twitch_vod_chat,
            analyze_chat_hype,
            export_chat_srt,
            get_daemon_targets,
            add_daemon_target,
            update_daemon_target,
            remove_daemon_target,
            toggle_daemon_target,
            stop_and_save_daemon_target,
            cancel_daemon_target,
            check_daemon_targets_now,
            export_vertical_video,
            start_download,
            stop_and_save_download,
            remux_convert_video,
            enqueue_convert_video,
            scan_orphan_captures,
            rescue_orphan_capture,
            delete_orphan_capture,
            set_download_speed_limit,
            set_global_speed_limit,
            cancel_download,
            lossless_cut,
            generate_file_name,
            open_video_file_dialog,
            open_multiple_videos_dialog,
            open_folder_dialog,
            open_subtitle_path_dialog,
            open_cookie_file_dialog,
            open_script_file_dialog,
            open_image_file_dialog,
            open_file_dialog,
            open_subtitle_file_dialog_and_read,
            execute_post_download_script,
            open_in_file_manager,
            open_media_file,
            open_in_browser,
            check_saved_channels_status,
            extract_web_media,
            download_web_video,
            download_web_video_advanced,
            download_web_gallery,
            download_direct_image,
            get_video_metadata,
            extract_video_frame,
            detect_video_hype,
            export_pro_framed_clip,
            export_studio_composition,
            cancel_studio_export,
            compress_video_file,
            pause_compress_job,
            resume_compress_job,
            preview_compress_sample,
            scan_folder_videos,
            analyze_video_compression,
            generate_ai_subtitles,
            get_whisper_status,
            export_subtitles_to_file,
            export_subtitles_alpha_clip,
            cancel_subtitles_alpha_export,
            render_subtitle_preview_frame,
            extract_video_thumbnail,
            extract_video_audio,
            generate_filmstrip_thumbnails,
            set_system_wake_lock,
            hide_to_tray,
            trigger_system_action,
            get_app_statistics,
            record_app_statistic,
            send_windows_notification,
            check_disk_space,
            update_ytdlp_engine,
            download_selected_web_images,
            get_video_encoder_info,
            verify_media_integrity,
            extract_audio_to_format,
            capture_video_frame_png,
            detect_audio_silences,
            export_app_config_file,
            import_app_config_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
