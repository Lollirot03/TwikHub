use crate::engine::{self};
use crate::services::{
    self, ChatEngine,
};
use crate::{
    ActiveDownloadHandle, AppState,
};
use tauri::{AppHandle, State};

fn is_blocked_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ip(std::net::IpAddr::V4(mapped));
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
                || v6.is_multicast()
        }
    }
}

pub fn is_safe_public_http_url(raw: &str) -> Result<url::Url, String> {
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
        if is_blocked_ip(ip) {
            return Err("Acceso a IP privada o local bloqueado".to_string());
        }
    }
    Ok(parsed)
}

pub async fn is_safe_public_http_url_async(raw: &str) -> Result<url::Url, String> {
    let parsed = is_safe_public_http_url(raw)?;
    if let Some(host) = parsed.host_str() {
        let port = parsed.port_or_known_default().unwrap_or(443);
        let host_unbracketed = host.trim_start_matches('[').trim_end_matches(']');
        if host_unbracketed.parse::<std::net::IpAddr>().is_err() {
            if let Ok(addrs) = tokio::net::lookup_host((host_unbracketed, port)).await {
                for addr in addrs {
                    if is_blocked_ip(addr.ip()) {
                        return Err("Acceso a IP privada o local resuelta por DNS bloqueado".to_string());
                    }
                }
            }
        }
    }
    Ok(parsed)
}

#[tauri::command]
pub async fn proxy_media_bytes(
    url: String,
    range_start: Option<u64>,
    range_end: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    let parsed_url = is_safe_public_http_url_async(&url).await?;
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
pub async fn download_direct_image(
    url: String,
    output_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let parsed_url = is_safe_public_http_url_async(&url).await?;
    let trimmed_out = output_path.trim();
    if trimmed_out.is_empty() || trimmed_out.chars().any(|c| c.is_control()) {
        return Err("Ruta de salida inválida".to_string());
    }
    let out_p = std::path::Path::new(trimmed_out);
    if out_p
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Ruta de salida no permitida".to_string());
    }
    let ext = out_p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif") {
        return Err("Solo se permiten extensiones de imagen (jpg, jpeg, png, webp, gif)".to_string());
    }
    let cfg = state.storage.load_config();
    let allowed_roots: Vec<std::path::PathBuf> = [
        Some(&cfg.download_dir),
        cfg.web_download_dir.as_ref(),
        cfg.vod_download_dir.as_ref(),
        cfg.clip_download_dir.as_ref(),
        cfg.stream_download_dir.as_ref(),
    ]
    .into_iter()
    .flatten()
    .filter(|d| !d.trim().is_empty())
    .filter_map(|d| std::fs::canonicalize(d).ok())
    .collect();
    let out_parent = out_p
        .parent()
        .and_then(|p| std::fs::canonicalize(p).ok())
        .ok_or_else(|| "La carpeta de salida no existe".to_string())?;
    if !allowed_roots.iter().any(|root| out_parent.starts_with(root)) {
        return Err("La ruta de salida debe estar dentro de una carpeta de descargas configurada".to_string());
    }
    ChatEngine::save_thumbnail(parsed_url.as_str(), trimmed_out)
        .await
        .map_err(|e| e.to_string())?;
    Ok(trimmed_out.to_string())
}

#[tauri::command]
pub async fn download_thumbnail(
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
pub async fn extract_web_media(
    url: String,
    state: State<'_, AppState>,
) -> Result<services::WebMediaItem, String> {
    state.web.extract_info(&url).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn download_web_video(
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
pub async fn download_web_video_advanced(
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
pub async fn download_web_gallery(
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
pub async fn update_ytdlp_engine(state: State<'_, AppState>) -> Result<String, String> {
    state.web.update_ytdlp().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_gallerydl_engine(state: State<'_, AppState>) -> Result<String, String> {
    state.web.update_gallerydl().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn download_selected_web_images(
    state: State<'_, AppState>,
    images: Vec<String>,
    output_dir: String,
) -> Result<usize, String> {
    state.web.download_selected_images(images, &output_dir).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn download_web_subtitles_only(
    state: State<'_, AppState>,
    url: String,
    output_dir: String,
    lang: Option<String>,
) -> Result<String, String> {
    state
        .web
        .download_subtitles_only(&url, &output_dir, lang.as_deref().unwrap_or("es"))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fetch_web_channel_feed(
    state: State<'_, AppState>,
    url: String,
    limit: Option<usize>,
) -> Result<Vec<services::web::WebFeedItem>, String> {
    state
        .web
        .fetch_channel_feed(&url, limit.unwrap_or(12))
        .await
        .map_err(|e| e.to_string())
}

