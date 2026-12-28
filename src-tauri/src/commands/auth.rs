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
    let _window = WebviewWindowBuilder::new(&app_handle, "twitch-login", login_url)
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
                    tokio::time::sleep(tokio::time::Duration::from_millis(900)).await;
                    if let Some(w) = app.get_webview_window("twitch-login") {
                        if let Ok(parsed_url) = "https://www.twitch.tv".parse() {
                            if let Ok(cookies) = w.cookies_for_url(parsed_url) {
                                if let Some(auth_cookie) = cookies.into_iter().find(|c| c.name() == "auth-token" && c.value().len() >= 20) {
                                    let token = auth_cookie.value().to_string();
                                    let state = app.state::<AppState>();
                                    if let Ok(account) = login_twitch_token(token, app.clone(), state).await {
                                        let _ = app.emit("twitch-login-success", &account);
                                        let _ = w.close();
                                    }
                                }
                            }
                        }
                    }
                });
            }
            true
        })
        .build()
        .map_err(|e| e.to_string())?;

    let app_poll = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        let parsed_url: url::Url = match "https://www.twitch.tv".parse() {
            Ok(u) => u,
            Err(_) => return,
        };
        for _ in 0..120 {
            tokio::time::sleep(tokio::time::Duration::from_millis(1500)).await;
            let Some(w) = app_poll.get_webview_window("twitch-login") else {
                break;
            };
            if let Ok(cookies) = w.cookies_for_url(parsed_url.clone()) {
                if let Some(auth_cookie) = cookies.into_iter().find(|c| c.name() == "auth-token" && c.value().len() >= 20) {
                    let token = auth_cookie.value().to_string();
                    let state = app_poll.state::<AppState>();
                    if let Ok(account) = login_twitch_token(token, app_poll.clone(), state).await {
                        let _ = app_poll.emit("twitch-login-success", &account);
                        let _ = w.close();
                        break;
                    }
                }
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

    let b_clone = b.clone();
    let token = tokio::task::spawn_blocking(move || {
        crate::services::browser_cookies::extract_chromium_twitch_token(&b_clone)
    })
    .await
    .map_err(|e| format!("Error interno al extraer cookie: {}", e))??;

    login_twitch_token(token, app_handle, state).await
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

#[tauri::command]
pub fn get_tiktok_auth_status(state: State<'_, AppState>) -> bool {
    state.tiktok.has_session_cookies()
}

#[tauri::command]
pub fn logout_tiktok(state: State<'_, AppState>) -> Result<(), String> {
    let path = state.storage.tiktok_cookies_path();
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct WebAccountStatusItem {
    pub platform: String,
    pub label: String,
    pub connected: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct WebAccountTestResult {
    pub platform: String,
    pub valid: bool,
    pub message: String,
}

struct WebPlatformSpec {
    id: &'static str,
    label: &'static str,
    login_url: &'static str,
    cookie_urls: &'static [&'static str],
    test_url: &'static str,
    session_markers: &'static [&'static str],
    allowed_cookies: &'static [&'static str],
}

const WEB_PLATFORM_SPECS: &[WebPlatformSpec] = &[
    WebPlatformSpec {
        id: "instagram",
        label: "Instagram",
        login_url: "https://www.instagram.com/accounts/login/",
        cookie_urls: &["https://www.instagram.com", "https://i.instagram.com"],
        test_url: "https://www.instagram.com/accounts/edit/",
        session_markers: &["sessionid"],
        allowed_cookies: &["sessionid", "ds_user_id", "csrftoken", "mid", "ig_did", "rur"],
    },
    WebPlatformSpec {
        id: "facebook",
        label: "Facebook",
        login_url: "https://www.facebook.com/login",
        cookie_urls: &["https://www.facebook.com", "https://m.facebook.com"],
        test_url: "https://www.facebook.com/me",
        session_markers: &["c_user", "xs"],
        allowed_cookies: &["c_user", "xs", "datr", "sb", "fr"],
    },
    WebPlatformSpec {
        id: "x",
        label: "X (Twitter)",
        login_url: "https://x.com/i/flow/login",
        cookie_urls: &["https://x.com", "https://twitter.com"],
        test_url: "https://x.com/home",
        session_markers: &["auth_token"],
        allowed_cookies: &["auth_token", "ct0", "twid", "kdt"],
    },
    WebPlatformSpec {
        id: "youtube",
        label: "YouTube",
        login_url: "https://accounts.google.com/ServiceLogin?service=youtube",
        cookie_urls: &["https://www.youtube.com", "https://accounts.google.com"],
        test_url: "https://www.youtube.com/account",
        session_markers: &["SAPISID", "__Secure-3PAPISID", "SID"],
        allowed_cookies: &[
            "SAPISID",
            "__Secure-3PAPISID",
            "__Secure-1PAPISID",
            "SID",
            "HSID",
            "SSID",
            "APISID",
            "__Secure-1PSID",
            "__Secure-3PSID",
            "LOGIN_INFO",
            "PREF",
        ],
    },
    WebPlatformSpec {
        id: "reddit",
        label: "Reddit",
        login_url: "https://www.reddit.com/login/",
        cookie_urls: &["https://www.reddit.com", "https://old.reddit.com"],
        test_url: "https://www.reddit.com/settings",
        session_markers: &["reddit_session", "token_v2"],
        allowed_cookies: &["reddit_session", "token_v2", "loid", "edgebucket", "csrf_token"],
    },
];

fn find_web_platform_spec(platform: &str) -> Option<&'static WebPlatformSpec> {
    let p = platform.trim().to_ascii_lowercase();
    WEB_PLATFORM_SPECS.iter().find(|s| s.id == p)
}

fn has_valid_web_cookies(raw: &str, spec: &WebPlatformSpec) -> bool {
    raw.lines().any(|line| {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            return false;
        }
        let parts: Vec<&str> = trimmed.split('\t').collect();
        parts.len() >= 7 && spec.session_markers.contains(&parts[5]) && !parts[6].is_empty()
    })
}

#[tauri::command]
pub fn get_web_accounts_status(state: State<'_, AppState>) -> Vec<WebAccountStatusItem> {
    WEB_PLATFORM_SPECS
        .iter()
        .map(|spec| {
            let path = state.storage.web_cookies_path(spec.id);
            let connected = crate::platforms::tiktok::read_protected_cookies(&path)
                .map(|raw| has_valid_web_cookies(&raw, spec))
                .unwrap_or(false);
            WebAccountStatusItem {
                platform: spec.id.to_string(),
                label: spec.label.to_string(),
                connected,
            }
        })
        .collect()
}

#[tauri::command]
pub fn logout_web_account(platform: String, state: State<'_, AppState>) -> Result<(), String> {
    let spec = find_web_platform_spec(&platform)
        .ok_or_else(|| format!("Plataforma no soportada: {}", platform))?;
    let path = state.storage.web_cookies_path(spec.id);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn test_web_account_session(
    platform: String,
    state: State<'_, AppState>,
) -> Result<WebAccountTestResult, String> {
    let spec = find_web_platform_spec(&platform)
        .ok_or_else(|| format!("Plataforma no soportada: {}", platform))?;
    let path = state.storage.web_cookies_path(spec.id);
    let Some(raw) = crate::platforms::tiktok::read_protected_cookies(&path) else {
        return Ok(WebAccountTestResult {
            platform: spec.id.to_string(),
            valid: false,
            message: format!("No hay sesión guardada para {}.", spec.label),
        });
    };

    if !has_valid_web_cookies(&raw, spec) {
        return Ok(WebAccountTestResult {
            platform: spec.id.to_string(),
            valid: false,
            message: "Faltan cookies esenciales de sesión. Vuelve a conectar.".to_string(),
        });
    }

    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let mut pairs = Vec::new();
    let mut expired_marker = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let parts: Vec<&str> = trimmed.split('\t').collect();
        if parts.len() >= 7 && !parts[5].is_empty() && !parts[6].is_empty() {
            if let Ok(exp) = parts[4].parse::<i64>() {
                if exp > 0 && exp < now_secs && spec.session_markers.contains(&parts[5]) {
                    expired_marker = true;
                }
            }
            pairs.push(format!("{}={}", parts[5], parts[6]));
        }
    }

    if expired_marker {
        return Ok(WebAccountTestResult {
            platform: spec.id.to_string(),
            valid: false,
            message: "La cookie de sesión expiró. Vuelve a iniciar sesión.".to_string(),
        });
    }

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(5))
        .timeout(std::time::Duration::from_secs(10))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| e.to_string())?;

    match client
        .get(spec.test_url)
        .header("Cookie", pairs.join("; "))
        .send()
        .await
    {
        Ok(resp) => {
            let final_url = resp.url().as_str().to_ascii_lowercase();
            let redirected_to_login = final_url.contains("/login") || final_url.contains("accounts.google.com/servicelogin");
            let ok = resp.status().is_success() && !redirected_to_login;
            Ok(WebAccountTestResult {
                platform: spec.id.to_string(),
                valid: ok,
                message: if ok {
                    format!("Sesión de {} activa y cifrada con DPAPI.", spec.label)
                } else {
                    format!("{} devolvió HTTP {} (posible sesión caducada).", spec.label, resp.status().as_u16())
                },
            })
        }
        Err(e) => Ok(WebAccountTestResult {
            platform: spec.id.to_string(),
            valid: false,
            message: format!("No se pudo verificar {}: {}", spec.label, e),
        }),
    }
}

#[tauri::command]
pub async fn open_web_account_login(
    platform: String,
    app_handle: AppHandle,
) -> Result<(), String> {
    let spec = find_web_platform_spec(&platform)
        .ok_or_else(|| format!("Plataforma no soportada: {}", platform))?;
    let win_label = format!("web-login-{}", spec.id);
    if let Some(w) = app_handle.get_webview_window(&win_label) {
        let _ = w.set_focus();
        return Ok(());
    }

    let login_url = WebviewUrl::External(
        spec.login_url
            .parse()
            .map_err(|e: url::ParseError| e.to_string())?,
    );

    let banner_script = format!(
        r#"(function() {{
            function injectBanner() {{
                if (document.getElementById("twikhub-web-auth-banner")) return;
                var banner = document.createElement("div");
                banner.id = "twikhub-web-auth-banner";
                banner.innerHTML = "🔐 <b>TwikHub</b>: Inicia sesión en {label}. Las cookies esenciales se cifrarán con DPAPI automáticamente.";
                banner.setAttribute("style", "position:fixed;top:0;left:0;right:0;height:34px;background:#18181b;border-bottom:2px solid #f5a524;color:#fff;z-index:9999999;display:flex;align-items:center;justify-content:center;font-family:Segoe UI,sans-serif;font-size:12.5px;pointer-events:none;");
                if (document.body) {{ document.body.prepend(banner); }}
                else if (document.documentElement) {{ document.documentElement.appendChild(banner); }}
            }}
            setInterval(injectBanner, 800);
            if (document.readyState === "loading") {{ document.addEventListener("DOMContentLoaded", injectBanner); }}
            else {{ injectBanner(); }}
        }})();"#,
        label = spec.label
    );

    let _window = WebviewWindowBuilder::new(&app_handle, &win_label, login_url)
        .title(format!("Conectar {} - TwikHub", spec.label))
        .inner_size(520.0, 740.0)
        .center()
        .resizable(true)
        .initialization_script(&banner_script)
        .build()
        .map_err(|e| e.to_string())?;

    let app_poll = app_handle.clone();
    let plat_id = spec.id.to_string();
    tauri::async_runtime::spawn(async move {
        let Some(spec) = find_web_platform_spec(&plat_id) else {
            return;
        };
        let parsed_urls: Vec<url::Url> = spec
            .cookie_urls
            .iter()
            .filter_map(|u| u.parse::<url::Url>().ok())
            .collect();

        for _ in 0..200 {
            tokio::time::sleep(tokio::time::Duration::from_millis(1500)).await;
            let Some(w) = app_poll.get_webview_window(&win_label) else {
                break;
            };
            let mut all_cookies = Vec::new();
            for u in &parsed_urls {
                if let Ok(c) = w.cookies_for_url(u.clone()) {
                    all_cookies.extend(c);
                }
            }
            let has_session = all_cookies.iter().any(|c| {
                spec.session_markers.contains(&c.name()) && !c.value().is_empty()
            });
            if has_session {
                let mut seen = std::collections::HashSet::new();
                let mut netscape = String::from("# Netscape HTTP Cookie File\n");
                for c in all_cookies {
                    if !spec.allowed_cookies.contains(&c.name()) {
                        continue;
                    }
                    let domain = c.domain().unwrap_or(".example.com");
                    let normalized_domain = if domain.starts_with('.') {
                        domain.to_string()
                    } else {
                        format!(".{}", domain)
                    };
                    let key = format!("{}\t{}", normalized_domain, c.name());
                    if !seen.insert(key) {
                        continue;
                    }
                    let path = c.path().unwrap_or("/");
                    let secure = if c.secure().unwrap_or(true) { "TRUE" } else { "FALSE" };
                    let exp = c
                        .expires()
                        .and_then(|e| match e {
                            tauri::webview::cookie::Expiration::DateTime(dt) => Some(dt.unix_timestamp()),
                            _ => None,
                        })
                        .unwrap_or(0);
                    netscape.push_str(&format!(
                        "{}\tTRUE\t{}\t{}\t{}\t{}\t{}\n",
                        normalized_domain,
                        path,
                        secure,
                        exp,
                        c.name(),
                        c.value()
                    ));
                }

                let state = app_poll.state::<AppState>();
                let cookies_path = state.storage.web_cookies_path(spec.id);
                if crate::platforms::tiktok::save_protected_cookies(&cookies_path, &netscape).is_ok() {
                    let _ = app_poll.emit("web-account-login-success", spec.id);
                    let _ = w.close();
                    break;
                }
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn open_tiktok_internal_login(app_handle: AppHandle) -> Result<(), String> {
    if let Some(w) = app_handle.get_webview_window("tiktok-login") {
        let _ = w.set_focus();
        return Ok(());
    }

    let login_url = WebviewUrl::External(
        "https://www.tiktok.com/login"
            .parse()
            .map_err(|e: url::ParseError| e.to_string())?,
    );

    let script = r#"
        (function() {
            function injectBanner() {
                if (document.getElementById("twikhub-tiktok-auth-banner")) return;
                var banner = document.createElement("div");
                banner.id = "twikhub-tiktok-auth-banner";
                banner.innerHTML = "🔐 <b>TwikHub</b>: Inicia sesión en TikTok para grabar Lives. Se guardará automáticamente al entrar.";
                banner.setAttribute("style", "position:fixed;top:0;left:0;right:0;height:34px;background:linear-gradient(90deg,#fe2c55,#25f4ee);color:#fff;text-shadow:0 1px 2px rgba(0,0,0,0.6);z-index:9999999;display:flex;align-items:center;justify-content:center;font-family:Segoe UI,sans-serif;font-size:12.5px;box-shadow:0 2px 8px rgba(0,0,0,0.5);pointer-events:none;");
                if (document.body) {
                    document.body.prepend(banner);
                } else if (document.documentElement) {
                    document.documentElement.appendChild(banner);
                }
            }
            setInterval(injectBanner, 800);
            if (document.readyState === "loading") {
                document.addEventListener("DOMContentLoaded", injectBanner);
            } else {
                injectBanner();
            }
        })();
    "#;

    let _window = WebviewWindowBuilder::new(&app_handle, "tiktok-login", login_url)
        .title("Iniciar sesión en TikTok - TwikHub")
        .inner_size(520.0, 740.0)
        .center()
        .resizable(true)
        .initialization_script(script)
        .build()
        .map_err(|e| e.to_string())?;

    let app_poll = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(url_main) = "https://www.tiktok.com".parse::<url::Url>() else {
            return;
        };
        let Ok(url_webcast) = "https://webcast.tiktok.com".parse::<url::Url>() else {
            return;
        };
        for _ in 0..180 {
            tokio::time::sleep(tokio::time::Duration::from_millis(1500)).await;
            let Some(w) = app_poll.get_webview_window("tiktok-login") else {
                break;
            };
            let mut all_cookies = Vec::new();
            if let Ok(c1) = w.cookies_for_url(url_main.clone()) {
                all_cookies.extend(c1);
            }
            if let Ok(c2) = w.cookies_for_url(url_webcast.clone()) {
                all_cookies.extend(c2);
            }
            let has_session = all_cookies.iter().any(|c| {
                let n = c.name();
                (n == "sessionid" || n == "sessionid_ss" || n == "sid_tt") && !c.value().is_empty()
            });
            if has_session {
                let mut seen = std::collections::HashSet::new();
                let mut netscape = String::from("# Netscape HTTP Cookie File\n");
                for c in all_cookies {
                    if !crate::platforms::tiktok::is_essential_tiktok_cookie(c.name()) {
                        continue;
                    }
                    let domain = c.domain().unwrap_or(".tiktok.com");
                    let normalized_domain = if domain.starts_with('.') {
                        domain.to_string()
                    } else {
                        format!(".{}", domain)
                    };
                    let key = format!("{}\t{}", normalized_domain, c.name());
                    if !seen.insert(key) {
                        continue;
                    }
                    let path = c.path().unwrap_or("/");
                    let secure = if c.secure().unwrap_or(true) { "TRUE" } else { "FALSE" };
                    let exp = c
                        .expires()
                        .and_then(|e| match e {
                            tauri::webview::cookie::Expiration::DateTime(dt) => Some(dt.unix_timestamp()),
                            _ => None,
                        })
                        .unwrap_or(0);
                    netscape.push_str(&format!(
                        "{}\tTRUE\t{}\t{}\t{}\t{}\t{}\n",
                        normalized_domain,
                        path,
                        secure,
                        exp,
                        c.name(),
                        c.value()
                    ));
                }
                let state = app_poll.state::<AppState>();
                let cookies_path = state.storage.tiktok_cookies_path();
                if crate::platforms::tiktok::save_protected_cookies(&cookies_path, &netscape).is_ok() {
                    let _ = app_poll.emit("tiktok-login-success", true);
                    let _ = w.close();
                    break;
                }
            }
        }
    });

    Ok(())
}

