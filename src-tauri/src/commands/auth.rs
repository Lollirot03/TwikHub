use crate::commands::downloads::{find_python_binary, find_script_path};
use crate::platforms::TwitchClient;
use crate::services::{
    self, AccountManager,
    TwitchUserAccount,
};
use crate::AppState;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
pub async fn login_twitch_token(
    token: String,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<TwitchUserAccount, String> {
    let mut account = state.account.validate_token(&token).await.map_err(|e| e.to_string())?;

    // Store token securely in Windows Credential Manager (never in config.json)
    services::secrets::set_twitch_token(&account.token)?;

    // Update TwitchClient with active token
    {
        let mut tw = state.twitch.lock();
        *tw = TwitchClient::new(Some(account.token.clone()));
    }

    // Save public account metadata to persistent config atomically (without token)
    let _ = state.storage.update_config(|cfg| {
        cfg.twitch_token = None;
        cfg.twitch_username = Some(account.display_name.clone());
        cfg.twitch_avatar = Some(account.profile_image_url.clone());
    });

    // Redact token before returning/emitting to frontend
    account.token = String::new();

    // If dedicated login window is open, close it
    if let Some(w) = app_handle.get_webview_window("twitch-login") {
        let _ = w.close();
    }
    let _ = app_handle.emit("twitch-login-success", &account);

    Ok(account)
}

#[tauri::command]
pub async fn auto_detect_twitch_cookie(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<TwitchUserAccount, String> {
    let token = AccountManager::detect_firefox_cookie()
        .ok_or_else(|| "No se encontró cookie de Twitch en Firefox. Inicia sesión con el navegador interno.".to_string())?;

    login_twitch_token(token, app_handle, state).await
}

#[tauri::command]
pub async fn open_twitch_internal_login(app_handle: AppHandle) -> Result<(), String> {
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

#[tauri::command]
pub async fn detect_browser_twitch_cookie(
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
pub async fn launch_external_browser_login(browser: String) -> Result<(), String> {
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

#[tauri::command]
pub fn logout_twitch(state: State<'_, AppState>) -> Result<(), String> {
    services::secrets::delete_twitch_token();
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

