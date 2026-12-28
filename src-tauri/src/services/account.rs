use crate::platforms::twitch::post_gql_curl_raw;
use anyhow::{anyhow, Result};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchUserAccount {
    pub id: String,
    pub login: String,
    pub display_name: String,
    pub profile_image_url: String,
    pub token: String,
}

pub struct AccountManager {
    client: reqwest::Client,
}

impl AccountManager {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
            .connect_timeout(std::time::Duration::from_secs(4))
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap_or_default();
        Self { client }
    }

    /// Validates an OAuth token directly against Twitch GQL and retrieves current user details
    pub async fn validate_token(&self, raw_token: &str) -> Result<TwitchUserAccount> {
        let clean_token = raw_token.trim().trim_start_matches("OAuth ").to_string();
        let auth_header = format!("OAuth {}", clean_token);

        let mut headers = HeaderMap::new();
        headers.insert(
            HeaderName::from_static("client-id"),
            HeaderValue::from_static("kimne78kx3ncx6brgo4mv6wki5h1ko"),
        );
        headers.insert(
            HeaderName::from_static("authorization"),
            HeaderValue::from_str(&auth_header)?,
        );

        let query = r#"
            query {
              currentUser {
                id
                login
                displayName
                profileImageURL(width: 300)
              }
            }
        "#;

        let payload = serde_json::json!({ "query": query });

        let resp = match post_gql_curl_raw(&payload, &headers).await {
            Ok(json) if json.get("data").and_then(|d| d.get("currentUser")).is_some() => json,
            _ => {
                self.client
                    .post("https://gql.twitch.tv/gql")
                    .headers(headers)
                    .json(&payload)
                    .send()
                    .await?
                    .json::<serde_json::Value>()
                    .await?
            }
        };

        let user = resp["data"]["currentUser"]
            .as_object()
            .ok_or_else(|| anyhow!("El token de Twitch es inválido o ha caducado"))?;

        let id = user.get("id").and_then(|i| i.as_str()).unwrap_or("").to_string();
        let login = user.get("login").and_then(|l| l.as_str()).unwrap_or("").to_string();
        let display_name = user.get("displayName").and_then(|d| d.as_str()).unwrap_or(&login).to_string();
        let profile_image_url = user.get("profileImageURL").and_then(|p| p.as_str()).unwrap_or("").to_string();

        Ok(TwitchUserAccount {
            id,
            login,
            display_name,
            profile_image_url,
            token: clean_token,
        })
    }

    /// Automatically scans Firefox profiles for twitch.tv auth-token cookie
    pub fn detect_firefox_cookie() -> Option<String> {
        let roaming = dirs::config_dir()?;
        let profiles_dir = roaming.join("Mozilla").join("Firefox").join("Profiles");
        if !profiles_dir.exists() {
            return None;
        }

        if let Ok(entries) = std::fs::read_dir(profiles_dir) {
            for entry in entries.flatten() {
                let cookies_db = entry.path().join("cookies.sqlite");
                if cookies_db.exists() {
                    // Try to extract auth-token from SQLite database
                    if let Ok(token) = extract_cookie_from_sqlite(&cookies_db, ".twitch.tv", "auth-token") {
                        if !token.is_empty() {
                            return Some(token);
                        }
                    }
                }
            }
        }
        None
    }
}

impl Default for AccountManager {
    fn default() -> Self {
        Self::new()
    }
}

fn scan_sqlite_bytes_for_cookie(bytes: &[u8], target_domain: &str, target_name: &str) -> Option<String> {
    let target_needle = target_name.as_bytes();
    let domain_needle = target_domain.trim_start_matches('.').as_bytes();
    let mut offset = 0;

    while let Some(rel_pos) = bytes[offset..].windows(target_needle.len()).position(|w| w == target_needle) {
        let pos = offset + rel_pos;
        let ctx_start = pos.saturating_sub(80);
        let ctx_end = std::cmp::min(bytes.len(), pos + target_needle.len() + 140);
        let context = &bytes[ctx_start..ctx_end];

        let domain_nearby = context.windows(domain_needle.len()).any(|w| w == domain_needle);
        if domain_nearby {
            let slice = &bytes[pos + target_needle.len()..ctx_end];
            let mut token = String::new();
            for &b in slice {
                if b.is_ascii_lowercase() || b.is_ascii_digit() {
                    token.push(b as char);
                } else if token.len() == 30 {
                    return Some(token);
                } else {
                    token.clear();
                }
            }
            if token.len() == 30 {
                return Some(token);
            }
        }
        offset = pos + target_needle.len();
    }
    None
}

/// Helper function to search for cookie value in an unencrypted SQLite database (+ optional WAL journal)
fn extract_cookie_from_sqlite(db_path: &PathBuf, target_domain: &str, target_name: &str) -> Result<String> {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();

    // Check WAL file first (most recent Firefox cookies before SQLite checkpoint)
    let wal_path = PathBuf::from(format!("{}-wal", db_path.display()));
    if wal_path.exists() {
        let temp_wal = std::env::temp_dir().join(format!("twikhub_cookie_wal_{}_{}.sqlite-wal", pid, ts));
        if std::fs::copy(&wal_path, &temp_wal).is_ok() {
            let wal_bytes = std::fs::read(&temp_wal);
            let _ = std::fs::remove_file(&temp_wal);
            if let Ok(wb) = wal_bytes {
                if let Some(tok) = scan_sqlite_bytes_for_cookie(&wb, target_domain, target_name) {
                    return Ok(tok);
                }
            }
        }
    }

    let temp_copy = std::env::temp_dir().join(format!("twikhub_cookie_temp_{}_{}.sqlite", pid, ts));
    std::fs::copy(db_path, &temp_copy)?;
    let read_res = std::fs::read(&temp_copy);
    let _ = std::fs::remove_file(&temp_copy);
    let bytes = read_res?;

    scan_sqlite_bytes_for_cookie(&bytes, target_domain, target_name)
        .ok_or_else(|| anyhow!("Cookie no encontrada en este perfil"))
}
