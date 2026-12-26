use anyhow::{anyhow, Result};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;

use crate::engine::StreamQuality;

const TWITCH_CLIENT_ID: &str = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const GQL_ENDPOINT: &str = "https://gql.twitch.tv/gql";
const PLAYBACK_ACCESS_TOKEN_HASH: &str = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
const CLIP_ACCESS_TOKEN_HASH: &str = "4f35f1ac933d76b1da008c806cd5546a7534dfaff83e033a422a81f24e5991b3";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchChannel {
    pub id: String,
    pub login: String,
    pub display_name: String,
    pub description: String,
    pub profile_image_url: String,
    pub banner_image_url: Option<String>,
    pub offline_image_url: Option<String>,
    pub followers_count: u64,
    pub is_partner: bool,
    pub is_affiliate: bool,
    pub is_live: bool,
    pub title: String,
    pub game_name: String,
    pub viewer_count: u64,
    pub last_broadcast_title: Option<String>,
    pub last_broadcast_time: Option<String>,
    pub last_broadcast_game: Option<String>,
    pub last_broadcast_boxart: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchVod {
    pub id: String,
    pub title: String,
    pub duration_seconds: u64,
    pub thumbnail_url: String,
    pub created_at: String,
    pub view_count: u64,
    pub game_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchVodDetail {
    pub id: String,
    pub title: String,
    pub duration_seconds: u64,
    pub thumbnail_url: String,
    pub created_at: String,
    pub view_count: u64,
    pub game_name: String,
    pub channel_login: String,
    pub channel_display_name: String,
    pub channel_avatar: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchClip {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub duration_seconds: f64,
    pub thumbnail_url: String,
    pub created_at: String,
    pub view_count: u64,
    pub curator_name: String,
    pub vod_id: Option<String>,
    pub vod_offset_seconds: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchClipsResponse {
    pub clips: Vec<TwitchClip>,
    pub has_next_page: bool,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchClipDetail {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub duration_seconds: f64,
    pub thumbnail_url: String,
    pub created_at: String,
    pub view_count: u64,
    pub curator_name: String,
    pub channel_login: String,
    pub channel_display_name: String,
    pub game_name: String,
    pub vod_id: Option<String>,
    pub vod_offset_seconds: Option<u64>,
    pub qualities: Vec<StreamQuality>,
}

/// Shared IPv4 SChannel `curl.exe` helper for Twitch GQL requests (bypasses Windows IPv6 stalls).
/// Authenticated requests (containing `Authorization`) are routed through `reqwest` so OAuth
/// tokens are never exposed in process command-line arguments.
pub async fn post_gql_curl_raw(payload: &serde_json::Value, hdrs: &HeaderMap) -> Result<serde_json::Value> {
    if hdrs.contains_key(reqwest::header::AUTHORIZATION) {
        static AUTH_GQL_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
        let client = AUTH_GQL_CLIENT.get_or_init(|| {
            reqwest::Client::builder()
                .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
                .connect_timeout(std::time::Duration::from_secs(4))
                .timeout(std::time::Duration::from_secs(8))
                .build()
                .unwrap_or_default()
        });
        let resp = client.post(GQL_ENDPOINT).headers(hdrs.clone()).json(payload).send().await?;
        let json: serde_json::Value = resp.json().await?;
        return Ok(json);
    }

    let body_str = serde_json::to_string(payload)?;
    let mut cmd = tokio::process::Command::new("curl.exe");
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    cmd.arg("-4")
        .arg("-s")
        .arg("--connect-timeout")
        .arg("4")
        .arg("--max-time")
        .arg("8")
        .arg("-X")
        .arg("POST");

    for (k, v) in hdrs.iter() {
        if let Ok(val) = v.to_str() {
            cmd.arg("-H").arg(format!("{}: {}", k.as_str(), val));
        }
    }
    cmd.arg("-H")
        .arg("Content-Type: application/json")
        .arg("-d")
        .arg(&body_str)
        .arg(GQL_ENDPOINT);

    let output = cmd.output().await?;
    if !output.status.success() {
        return Err(anyhow!("curl GQL finalizó con error"));
    }
    let json: serde_json::Value = serde_json::from_slice(&output.stdout)?;
    Ok(json)
}

#[derive(Clone)]
pub struct TwitchClient {
    client: reqwest::Client,
    ipv4_client: reqwest::Client,
    oauth_token: Option<String>,
}

impl TwitchClient {
    pub fn new(oauth_token: Option<String>) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(4))
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap_or_default();
        let ipv4_client = reqwest::Client::builder()
            .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
            .connect_timeout(std::time::Duration::from_secs(2))
            .timeout(std::time::Duration::from_secs(4))
            .build()
            .unwrap_or_else(|_| client.clone());
        Self {
            client,
            ipv4_client,
            oauth_token,
        }
    }

    /// Invokes system curl.exe over IPv4 (SChannel TLS) for Twitch GQL when reqwest is slow or tarpitted.
    async fn post_gql_via_curl(&self, payload: &serde_json::Value, hdrs: &HeaderMap) -> Result<serde_json::Value> {
        post_gql_curl_raw(payload, hdrs).await
    }

    fn headers(&self) -> HeaderMap {
        let mut map = HeaderMap::new();
        map.insert(
            HeaderName::from_static("client-id"),
            HeaderValue::from_static(TWITCH_CLIENT_ID),
        );
        map.insert(
            HeaderName::from_static("user-agent"),
            HeaderValue::from_static("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"),
        );
        if let Some(ref token) = self.oauth_token {
            let auth = if token.starts_with("OAuth ") {
                token.clone()
            } else {
                format!("OAuth {}", token)
            };
            if let Ok(val) = HeaderValue::from_str(&auth) {
                map.insert(HeaderName::from_static("authorization"), val);
            }
        }
        map
    }

    fn public_headers(&self) -> HeaderMap {
        let mut map = HeaderMap::new();
        map.insert(
            HeaderName::from_static("client-id"),
            HeaderValue::from_static(TWITCH_CLIENT_ID),
        );
        map.insert(
            HeaderName::from_static("user-agent"),
            HeaderValue::from_static("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"),
        );
        map
    }

    /// Posts a GQL payload using fast IPv4 SChannel (`curl.exe`) first and reqwest fallback,
    /// retrying when Twitch returns empty `{"data":{}}` responses.
    async fn post_gql_resilient<F>(
        &self,
        payload: &serde_json::Value,
        prefer_public: bool,
        is_valid: F,
    ) -> Result<serde_json::Value>
    where
        F: Fn(&serde_json::Value) -> bool,
    {
        let mut last_json: Option<serde_json::Value> = None;
        let mut last_err: Option<anyhow::Error> = None;

        // 1. Fast IPv4 SChannel path via curl.exe (~0.25s on Windows, avoids reqwest/IPv6 tarpit)
        let curl_hdrs = if !prefer_public && self.oauth_token.is_some() {
            vec![self.headers(), self.public_headers()]
        } else {
            vec![self.public_headers(), self.public_headers()]
        };
        for hdrs in curl_hdrs {
            match self.post_gql_via_curl(payload, &hdrs).await {
                Ok(json) => {
                    if is_valid(&json) {
                        return Ok(json);
                    }
                    last_json = Some(json);
                }
                Err(e) => last_err = Some(e),
            }
        }

        // 2. Reqwest fallback (handles environments without curl.exe or IPv6-only networks)
        let reqwest_hdrs = if !prefer_public && self.oauth_token.is_some() {
            vec![
                (&self.ipv4_client, self.headers()),
                (&self.ipv4_client, self.public_headers()),
                (&self.client, self.public_headers()),
            ]
        } else {
            vec![
                (&self.ipv4_client, self.public_headers()),
                (&self.client, self.public_headers()),
            ]
        };
        for (cli, hdrs) in reqwest_hdrs {
            match cli.post(GQL_ENDPOINT).headers(hdrs).json(payload).send().await {
                Ok(resp) => match resp.json::<serde_json::Value>().await {
                    Ok(json) => {
                        if is_valid(&json) {
                            return Ok(json);
                        }
                        last_json = Some(json);
                    }
                    Err(e) => last_err = Some(e.into()),
                },
                Err(e) => last_err = Some(e.into()),
            }
        }

        if let Some(err) = last_err {
            Err(err)
        } else if last_json.is_some() {
            Err(anyhow!("Twitch GQL devolvió una respuesta vacía o incompleta"))
        } else {
            Err(anyhow!("No se pudo consultar Twitch GQL"))
        }
    }

    fn parse_gql_user_object(
        user: &serde_json::Map<String, serde_json::Value>,
        fallback_login: &str,
    ) -> TwitchChannel {
        let stream = user.get("stream").and_then(|s| s.as_object());
        let is_live = stream.is_some();
        let title = stream
            .and_then(|s| s.get("title"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();
        let game_name = stream
            .and_then(|s| s.get("game"))
            .and_then(|g| g.get("name"))
            .and_then(|n| n.as_str())
            .unwrap_or("")
            .to_string();
        let viewer_count = stream
            .and_then(|s| s.get("viewersCount"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);

        let followers_count = user
            .get("followers")
            .and_then(|f| f.get("totalCount"))
            .and_then(|tc| tc.as_u64())
            .unwrap_or(0);

        let is_partner = user
            .get("roles")
            .and_then(|r| r.get("isPartner"))
            .and_then(|p| p.as_bool())
            .unwrap_or(false);

        let is_affiliate = user
            .get("roles")
            .and_then(|r| r.get("isAffiliate"))
            .and_then(|a| a.as_bool())
            .unwrap_or(false);

        let banner_image_url = user
            .get("bannerImageURL")
            .and_then(|b| b.as_str())
            .map(|s| s.to_string());

        let offline_image_url = user
            .get("offlineImageURL")
            .and_then(|o| o.as_str())
            .map(|s| s.to_string());

        let last_broadcast = user.get("lastBroadcast").and_then(|b| b.as_object());
        let last_broadcast_title = last_broadcast
            .and_then(|b| b.get("title"))
            .and_then(|t| t.as_str())
            .map(|s| s.to_string());
        let last_broadcast_time = last_broadcast
            .and_then(|b| b.get("startedAt"))
            .and_then(|s| s.as_str())
            .map(|s| s.to_string());
        let last_broadcast_game = last_broadcast
            .and_then(|b| b.get("game"))
            .and_then(|g| g.get("name"))
            .and_then(|n| n.as_str())
            .map(|s| s.to_string());
        let last_broadcast_boxart = last_broadcast
            .and_then(|b| b.get("game"))
            .and_then(|g| g.get("boxArtURL"))
            .and_then(|u| u.as_str())
            .map(|s| s.to_string());

        TwitchChannel {
            id: user.get("id").and_then(|i| i.as_str()).unwrap_or("").to_string(),
            login: user
                .get("login")
                .and_then(|l| l.as_str())
                .unwrap_or(fallback_login)
                .to_string(),
            display_name: user
                .get("displayName")
                .and_then(|d| d.as_str())
                .unwrap_or(fallback_login)
                .to_string(),
            description: user
                .get("description")
                .and_then(|d| d.as_str())
                .unwrap_or("")
                .to_string(),
            profile_image_url: user
                .get("profileImageURL")
                .and_then(|p| p.as_str())
                .unwrap_or("")
                .to_string(),
            banner_image_url,
            offline_image_url,
            followers_count,
            is_partner,
            is_affiliate,
            is_live,
            title,
            game_name,
            viewer_count,
            last_broadcast_title,
            last_broadcast_time,
            last_broadcast_game,
            last_broadcast_boxart,
        }
    }

    /// Queries Twitch GQL to obtain channel details, followers, banners, and live status
    pub async fn get_channel(&self, login: &str) -> Result<TwitchChannel> {
        let clean_login = login.trim().trim_start_matches('@').to_lowercase();
        let query = r#"
            query($login: String!) {
              user(login: $login) {
                id
                login
                displayName
                description
                profileImageURL(width: 300)
                bannerImageURL
                offlineImageURL
                followers {
                  totalCount
                }
                roles {
                  isPartner
                  isAffiliate
                }
                lastBroadcast {
                  id
                  title
                  startedAt
                  game {
                    name
                    boxArtURL(width: 144, height: 192)
                  }
                }
                stream {
                  id
                  title
                  viewersCount
                  game {
                    name
                  }
                }
              }
            }
        "#;

        let payload = json!({
            "query": query,
            "variables": { "login": &clean_login }
        });

        let resp = self
            .post_gql_resilient(&payload, false, |j| j["data"].get("user").is_some())
            .await?;

        let user = resp["data"]["user"]
            .as_object()
            .ok_or_else(|| anyhow!("Canal de Twitch '{}' no encontrado", clean_login))?;

        Ok(Self::parse_gql_user_object(user, login))
    }

    /// Fetches live stream status for many Twitch channels in lightweight aliased batches,
    /// avoiding Twitch GQL IPv6 stalls and rate drops, with a single-GET IVR fallback if any remain missing.
    pub async fn get_channels_live_batch(&self, logins: &[String]) -> HashMap<String, TwitchChannel> {
        let mut results: HashMap<String, TwitchChannel> = HashMap::with_capacity(logins.len());
        let mut clean_unique: Vec<String> = Vec::with_capacity(logins.len());

        for raw in logins {
            let clean = raw.trim().trim_start_matches('@').to_lowercase();
            if clean.is_empty() {
                continue;
            }
            if clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                && !clean_unique.contains(&clean)
            {
                clean_unique.push(clean);
            }
        }

        for chunk in clean_unique.chunks(12) {
            let mut fields = String::new();
            for (idx, login) in chunk.iter().enumerate() {
                fields.push_str(&format!(
                    "u{}: user(login: \"{}\") {{ id login displayName stream {{ id title viewersCount game {{ name }} }} }} ",
                    idx, login
                ));
            }
            let payload = json!({ "query": format!("query {{ {} }}", fields) });
            if let Ok(resp) = self
                .post_gql_resilient(&payload, true, |j| {
                    j["data"].as_object().is_some_and(|d| !d.is_empty())
                })
                .await
            {
                if let Some(data) = resp["data"].as_object() {
                    for (idx, login) in chunk.iter().enumerate() {
                        let key = format!("u{}", idx);
                        if let Some(user) = data.get(&key).and_then(|u| u.as_object()) {
                            results.insert(login.clone(), Self::parse_gql_user_object(user, login));
                        }
                    }
                }
            }
        }

        let missing: Vec<String> = clean_unique
            .iter()
            .filter(|l| !results.contains_key(*l))
            .cloned()
            .collect();
        if !missing.is_empty() {
            for chunk in missing.chunks(20) {
                let url = format!(
                    "https://api.ivr.fi/v2/twitch/user?login={}",
                    chunk.join(",")
                );
                if let Ok(resp) = self
                    .ipv4_client
                    .get(&url)
                    .timeout(std::time::Duration::from_secs(4))
                    .send()
                    .await
                {
                    if let Ok(arr) = resp.json::<Vec<serde_json::Value>>().await {
                        for item in arr {
                            let login = item["login"].as_str().unwrap_or("").to_lowercase();
                            if login.is_empty() {
                                continue;
                            }
                            let stream = item.get("stream").and_then(|s| s.as_object());
                            let is_live = stream.is_some();
                            let title = stream
                                .and_then(|s| s.get("title"))
                                .and_then(|t| t.as_str())
                                .unwrap_or("")
                                .to_string();
                            let game_name = stream
                                .and_then(|s| s.get("game"))
                                .and_then(|g| g.get("displayName"))
                                .and_then(|n| n.as_str())
                                .unwrap_or("")
                                .to_string();
                            let viewer_count = stream
                                .and_then(|s| s.get("viewersCount"))
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0);
                            let last_broadcast = item.get("lastBroadcast").and_then(|b| b.as_object());

                            results.insert(
                                login.clone(),
                                TwitchChannel {
                                    id: item["id"].as_str().unwrap_or("").to_string(),
                                    login: login.clone(),
                                    display_name: item["displayName"].as_str().unwrap_or(&login).to_string(),
                                    description: item["bio"].as_str().unwrap_or("").to_string(),
                                    profile_image_url: item["logo"].as_str().unwrap_or("").to_string(),
                                    banner_image_url: item["banner"].as_str().map(|s| s.to_string()),
                                    offline_image_url: None,
                                    followers_count: item["followers"].as_u64().unwrap_or(0),
                                    is_partner: item["roles"]["isPartner"].as_bool().unwrap_or(false),
                                    is_affiliate: item["roles"]["isAffiliate"].as_bool().unwrap_or(false),
                                    is_live,
                                    title,
                                    game_name,
                                    viewer_count,
                                    last_broadcast_title: last_broadcast
                                        .and_then(|b| b.get("title"))
                                        .and_then(|t| t.as_str())
                                        .map(|s| s.to_string()),
                                    last_broadcast_time: last_broadcast
                                        .and_then(|b| b.get("startedAt"))
                                        .and_then(|s| s.as_str())
                                        .map(|s| s.to_string()),
                                    last_broadcast_game: None,
                                    last_broadcast_boxart: None,
                                },
                            );
                        }
                    }
                }
            }
        }

        results
    }

    /// Fetches past broadcasts (VODs) with thumbnails for a Twitch channel
    pub async fn get_channel_videos(&self, login: &str, limit: u32) -> Result<Vec<TwitchVod>> {
        let clean_login = login.trim().trim_start_matches('@').to_lowercase();
        let query = r#"
            query($login: String!, $limit: Int!) {
              user(login: $login) {
                videos(first: $limit, type: ARCHIVE, sort: TIME) {
                  edges {
                    node {
                      id
                      title
                      lengthSeconds
                      previewThumbnailURL(width: 640, height: 360)
                      createdAt
                      viewCount
                      game {
                        name
                      }
                    }
                  }
                }
              }
            }
        "#;

        let payload = json!({
            "query": query,
            "variables": { "login": &clean_login, "limit": limit }
        });

        let resp = self
            .post_gql_resilient(&payload, false, |j| {
                j["data"]["user"]["videos"]["edges"].is_array()
                    || j.get("data").and_then(|d| d.get("user")).is_some_and(|u| u.is_null())
            })
            .await?;

        let edges = resp["data"]["user"]["videos"]["edges"]
            .as_array()
            .ok_or_else(|| anyhow!("No se pudieron cargar los VODs"))?;

        let mut vods = Vec::new();
        for edge in edges {
            let node = &edge["node"];
            let id = node["id"].as_str().unwrap_or("").to_string();
            let title = node["title"].as_str().unwrap_or("Emisión pasada").to_string();
            let length_seconds = node["lengthSeconds"].as_u64().unwrap_or(0);
            let thumbnail_url = node["previewThumbnailURL"].as_str().unwrap_or("").to_string();
            let created_at = node["createdAt"].as_str().unwrap_or("").to_string();
            let view_count = node["viewCount"].as_u64().unwrap_or(0);
            let game_name = node["game"]["name"].as_str().unwrap_or("").to_string();

            vods.push(TwitchVod {
                id,
                title,
                duration_seconds: length_seconds,
                thumbnail_url,
                created_at,
                view_count,
                game_name,
            });
        }

        Ok(vods)
    }

    /// Fetches clips with thumbnails, filter, sort and pagination for a Twitch channel
    pub async fn get_channel_clips(
        &self,
        login: &str,
        limit: u32,
        filter: Option<&str>,
        sort: Option<&str>,
        cursor: Option<&str>,
    ) -> Result<TwitchClipsResponse> {
        let clean_login = login.trim().trim_start_matches('@').to_lowercase();
        
        let filter_str = match filter.unwrap_or("ALL_TIME") {
            "24h" | "LAST_DAY" => "LAST_DAY",
            "7d" | "LAST_WEEK" => "LAST_WEEK",
            "30d" | "LAST_MONTH" => "LAST_MONTH",
            _ => "ALL_TIME",
        };

        let sort_str = match sort.unwrap_or("VIEWS_DESC") {
            "recent" | "CREATED_AT_DESC" => "CREATED_AT_DESC",
            _ => "VIEWS_DESC",
        };

        let safe_limit = if sort_str == "CREATED_AT_DESC" && cursor.map(str::trim).filter(|c| !c.is_empty()).is_none() {
            limit.max(100).clamp(1, 100)
        } else {
            limit.clamp(1, 100)
        };
        let clean_cursor = cursor.map(str::trim).filter(|c| !c.is_empty());

        // Try persisted query ClipsCards__User first
        let mut persisted_vars = json!({
            "login": &clean_login,
            "limit": safe_limit,
            "criteria": {
                "filter": filter_str,
                "sort": sort_str
            }
        });
        if let Some(c) = clean_cursor {
            persisted_vars["cursor"] = json!(c);
        }

        let payload_persisted = json!({
            "operationName": "ClipsCards__User",
            "variables": persisted_vars,
            "extensions": {
                "persistedQuery": {
                    "version": 1,
                    "sha256Hash": "90c33f5e6465122fba8f9371e2a97076f9ed06c6fed3788d002ab9eba8f91d88"
                }
            }
        });

        let resp_opt = self
            .post_gql_resilient(&payload_persisted, false, |j| {
                j["data"]["user"]["clips"]["edges"].is_array()
                    || j.get("data").and_then(|d| d.get("user")).is_some_and(|u| u.is_null())
            })
            .await
            .ok()
            .filter(|j| {
                j["data"]["user"]["clips"]["edges"].is_array()
                    || j.get("data").and_then(|d| d.get("user")).is_some_and(|u| u.is_null())
            });

        // Fallback to raw GQL query if persisted query fails or hash changes
        let resp = match resp_opt {
            Some(j) => j,
            None => {
                let raw_query = format!(
                    r#"
                    query($login: String!, $limit: Int!, $cursor: Cursor) {{
                      user(login: $login) {{
                        clips(first: $limit, after: $cursor, criteria: {{ filter: {}, sort: {} }}) {{
                          pageInfo {{
                            hasNextPage
                          }}
                          edges {{
                            cursor
                            node {{
                              id
                              slug
                              title
                              durationSeconds
                              thumbnailURL
                              createdAt
                              viewCount
                              curator {{
                                displayName
                              }}
                              video {{
                                id
                              }}
                              videoOffsetSeconds
                            }}
                          }}
                        }}
                      }}
                    }}
                    "#,
                    filter_str, sort_str
                );
                let fallback_payload = json!({
                    "query": raw_query,
                    "variables": {
                        "login": &clean_login,
                        "limit": safe_limit,
                        "cursor": clean_cursor
                    }
                });

                self.post_gql_resilient(&fallback_payload, true, |j| {
                    j["data"]["user"]["clips"]["edges"].is_array()
                        || j.get("data").and_then(|d| d.get("user")).is_some_and(|u| u.is_null())
                })
                .await?
            }
        };

        let clips_data = &resp["data"]["user"]["clips"];
        let edges = clips_data["edges"]
            .as_array()
            .ok_or_else(|| anyhow!("No se pudieron cargar los clips"))?;

        let has_next_page = clips_data["pageInfo"]["hasNextPage"].as_bool().unwrap_or(false);
        let mut last_cursor = None;

        let mut clips = Vec::new();
        for edge in edges {
            if let Some(c) = edge["cursor"].as_str() {
                if !c.is_empty() {
                    last_cursor = Some(c.to_string());
                }
            }
            let node = &edge["node"];
            let id = node["id"].as_str().unwrap_or("").to_string();
            let slug = node["slug"].as_str().unwrap_or("").to_string();
            let title = node["title"].as_str().unwrap_or("Clip").to_string();
            let duration_seconds = node["durationSeconds"].as_f64().unwrap_or(0.0);
            let thumbnail_url = node["thumbnailURL"].as_str().unwrap_or("").to_string();
            let created_at = node["createdAt"].as_str().unwrap_or("").to_string();
            let view_count = node["viewCount"].as_u64().unwrap_or(0);
            let curator_name = node["curator"]["displayName"].as_str().unwrap_or("").to_string();
            let vod_id = node["video"]["id"]
                .as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let vod_offset_seconds = node["videoOffsetSeconds"].as_u64();

            clips.push(TwitchClip {
                id,
                slug,
                title,
                duration_seconds,
                thumbnail_url,
                created_at,
                view_count,
                curator_name,
                vod_id,
                vod_offset_seconds,
            });
        }

        if sort_str == "CREATED_AT_DESC" {
            clips.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.view_count.cmp(&a.view_count)));
        } else {
            clips.sort_by(|a, b| b.view_count.cmp(&a.view_count).then_with(|| b.created_at.cmp(&a.created_at)));
        }

        Ok(TwitchClipsResponse {
            clips,
            has_next_page,
            next_cursor: last_cursor,
        })
    }

    /// Obtains live stream Usher master M3U8 URL for a channel
    pub async fn get_stream_m3u8(&self, login: &str) -> Result<String> {
        let clean_login = login.trim().trim_start_matches('@').to_lowercase();
        let payload = json!({
            "operationName": "PlaybackAccessToken",
            "extensions": {
                "persistedQuery": {
                    "version": 1,
                    "sha256Hash": PLAYBACK_ACCESS_TOKEN_HASH
                }
            },
            "variables": {
                "login": &clean_login,
                "isLive": true,
                "vodID": "",
                "isVod": false,
                "playerType": "embed",
                "platform": "web"
            }
        });

        let resp = self
            .post_gql_resilient(&payload, false, |j| {
                j["data"]["streamPlaybackAccessToken"]["value"].is_string()
                    || j.get("data").and_then(|d| d.get("streamPlaybackAccessToken")).is_some_and(|t| t.is_null())
            })
            .await?;

        let token_obj = &resp["data"]["streamPlaybackAccessToken"];
        let sig = token_obj["signature"].as_str().ok_or_else(|| anyhow!("El canal está offline o no se pudo generar token"))?;
        let token = token_obj["value"].as_str().ok_or_else(|| anyhow!("Token inválido"))?;

        let m3u8_url = format!(
            "https://usher.ttvnw.net/api/channel/hls/{}.m3u8?allow_source=true&allow_audio_only=true&fast_bread=true&sig={}&token={}&supported_codecs=av1,h265,h264",
            clean_login, sig, urlencoding::encode(token)
        );

        Ok(m3u8_url)
    }

    /// Queries Twitch GQL for the currently-recording archive VOD ID (`archiveVideo.id`) of a live channel.
    /// Returns `Ok(Some(vod_id))` when the streamer has VOD archiving enabled and the archive is created.
    pub async fn get_live_archive_vod_id(&self, login: &str) -> Result<Option<String>> {
        let clean_login = login.trim().trim_start_matches('@').to_lowercase();
        let query = r#"
            query($login: String!) {
              user(login: $login) {
                stream {
                  id
                  archiveVideo {
                    id
                  }
                }
              }
            }
        "#;
        let payload = json!({
            "query": query,
            "variables": { "login": clean_login }
        });
        let resp = self
            .post_gql_resilient(&payload, false, |j| j["data"]["user"].is_object())
            .await?;

        let vod_id = resp["data"]["user"]["stream"]["archiveVideo"]["id"]
            .as_str()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        Ok(vod_id)
    }

    /// Computes the first 20 lowercase hex characters of SHA-1 (used by Twitch CloudFront DVR paths).
    pub fn sha1_prefix_20(input: &str) -> String {
        let mut msg = input.as_bytes().to_vec();
        let bit_len = (msg.len() as u64).wrapping_mul(8);
        msg.push(0x80);
        while msg.len() % 64 != 56 {
            msg.push(0);
        }
        msg.extend_from_slice(&bit_len.to_be_bytes());

        let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
        for chunk in msg.as_chunks::<64>().0 {
            let mut w = [0u32; 80];
            for i in 0..16 {
                w[i] = u32::from_be_bytes([
                    chunk[i * 4],
                    chunk[i * 4 + 1],
                    chunk[i * 4 + 2],
                    chunk[i * 4 + 3],
                ]);
            }
            for i in 16..80 {
                w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
            }
            let [mut a, mut b, mut c, mut d, mut e] = h;
            for (i, &wi) in w.iter().enumerate() {
                let (f, k) = match i {
                    0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                    20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                    40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                    _ => (b ^ c ^ d, 0xCA62C1D6u32),
                };
                let temp = a
                    .rotate_left(5)
                    .wrapping_add(f)
                    .wrapping_add(e)
                    .wrapping_add(k)
                    .wrapping_add(wi);
                e = d;
                d = c;
                c = b.rotate_left(30);
                b = a;
                a = temp;
            }
            h[0] = h[0].wrapping_add(a);
            h[1] = h[1].wrapping_add(b);
            h[2] = h[2].wrapping_add(c);
            h[3] = h[3].wrapping_add(d);
            h[4] = h[4].wrapping_add(e);
        }
        let full = format!("{:08x}{:08x}{:08x}{:08x}{:08x}", h[0], h[1], h[2], h[3], h[4]);
        full[..20].to_string()
    }

    /// Resolves the CloudFront `chunked/index-dvr.m3u8` URL for a live Twitch stream
    /// even when `archiveVideo` is not yet published or VODs are hidden.
    pub async fn get_live_cloudfront_dvr_m3u8(&self, login: &str) -> Option<String> {
        let clean_login = login.trim().trim_start_matches('@').to_lowercase();
        let query = r#"
            query($login: String!) {
              user(login: $login) {
                stream {
                  id
                  createdAt
                }
              }
            }
        "#;
        let payload = json!({
            "query": query,
            "variables": { "login": clean_login }
        });
        let resp = self
            .post_gql_resilient(&payload, false, |j| j["data"]["user"].is_object())
            .await
            .ok()?;

        let stream_obj = resp["data"]["user"]["stream"].as_object()?;
        let stream_id = stream_obj.get("id")?.as_str()?.trim().to_string();
        let created_at = stream_obj.get("createdAt")?.as_str()?.trim();
        let base_ts = chrono::DateTime::parse_from_rfc3339(created_at)
            .ok()?
            .timestamp();

        const TWITCH_DVR_DOMAINS: &[&str] = &[
            "d2vi6trrdongqn.cloudfront.net",
            "d2e2de1etea730.cloudfront.net",
            "dqrpb9wgowsf5.cloudfront.net",
            "ds0h3roq6wcgc.cloudfront.net",
            "d2nvs31859zcd8.cloudfront.net",
            "d2aba26381cm82.cloudfront.net",
            "d3c27h4odz752x.cloudfront.net",
            "dgeft87wbj63p.cloudfront.net",
            "d1m7jfoe9zdc1j.cloudfront.net",
            "d3vd9lfkzbru3h.cloudfront.net",
            "d1mhjrowxxagfy.cloudfront.net",
            "ddacn6pr5v0tl.cloudfront.net",
            "d3aqoihi2n8ty8.cloudfront.net",
        ];

        // Twitch GQL `createdAt` can differ by ±1..5s from the ingest timestamp used in the CloudFront hash.
        // Probe exact timestamp first, then small offsets in parallel batches using GET+Range.
        let offset_batches: &[&[i64]] = &[&[0], &[-1, 1, -2, 2], &[-3, 3, -4, 4, -5, 5]];
        for batch in offset_batches {
            let mut join_set = tokio::task::JoinSet::new();
            for &offset in *batch {
                let ts = base_ts + offset;
                let base_key = format!("{}_{}_{}", clean_login, stream_id, ts);
                let hash_prefix = Self::sha1_prefix_20(&base_key);
                let path_suffix = format!("{}_{}/chunked/index-dvr.m3u8", hash_prefix, base_key);

                for &domain in TWITCH_DVR_DOMAINS {
                    let client = self.client.clone();
                    let candidate = format!("https://{}/{}", domain, path_suffix);
                    join_set.spawn(async move {
                        let res = tokio::time::timeout(
                            std::time::Duration::from_secs(4),
                            client
                                .get(&candidate)
                                .header("Range", "bytes=0-255")
                                .send(),
                        )
                        .await;
                        match res {
                            Ok(Ok(r))
                                if r.status().is_success()
                                    || r.status() == reqwest::StatusCode::PARTIAL_CONTENT =>
                            {
                                Some(candidate)
                            }
                            _ => None,
                        }
                    });
                }
            }

            while let Some(joined) = join_set.join_next().await {
                if let Ok(Some(found_url)) = joined {
                    join_set.abort_all();
                    return Some(found_url);
                }
            }
        }
        None
    }

    /// Obtains VOD Usher master M3U8 URL for a VOD ID
    pub async fn get_vod_m3u8(&self, vod_id: &str) -> Result<String> {
        let clean_id = vod_id.trim().trim_start_matches('v');
        let payload = json!({
            "operationName": "PlaybackAccessToken",
            "extensions": {
                "persistedQuery": {
                    "version": 1,
                    "sha256Hash": PLAYBACK_ACCESS_TOKEN_HASH
                }
            },
            "variables": {
                "login": "",
                "isLive": false,
                "vodID": clean_id,
                "isVod": true,
                "playerType": "embed",
                "platform": "web"
            }
        });

        let resp = self
            .post_gql_resilient(&payload, false, |j| {
                j.get("data")
                    .and_then(|d| d.get("videoPlaybackAccessToken").or_else(|| d.get("playbackAccessToken")))
                    .is_some()
            })
            .await?;

        let token_obj = resp
            .get("data")
            .and_then(|d| d.get("videoPlaybackAccessToken").or_else(|| d.get("playbackAccessToken")))
            .ok_or_else(|| anyhow!("No se pudo obtener el token para el VOD {}", clean_id))?;

        let sig = token_obj
            .get("signature")
            .and_then(|s| s.as_str())
            .ok_or_else(|| anyhow!("No se pudo obtener signature para el VOD {}", clean_id))?;

        let token = token_obj
            .get("value")
            .and_then(|v| v.as_str())
            .ok_or_else(|| anyhow!("Token de VOD inválido para {}", clean_id))?;

        let m3u8_url = format!(
            "https://usher.ttvnw.net/vod/{}.m3u8?allow_source=true&allow_audio_only=true&sig={}&token={}",
            clean_id, sig, urlencoding::encode(token)
        );

        Ok(m3u8_url)
    }

    /// Fetches details for a single VOD/video by ID
    pub async fn get_vod_info(&self, vod_id: &str) -> Result<TwitchVodDetail> {
        let clean_id = vod_id.trim().trim_start_matches('v');
        let query = r#"
            query($id: ID!) {
              video(id: $id) {
                id
                title
                lengthSeconds
                previewThumbnailURL(width: 640, height: 360)
                createdAt
                viewCount
                game {
                  name
                }
                owner {
                  login
                  displayName
                  profileImageURL(width: 150)
                  stream {
                    game {
                      name
                    }
                  }
                }
              }
            }
        "#;
        let payload = json!({
            "query": query,
            "variables": { "id": clean_id }
        });

        let resp = self
            .post_gql_resilient(&payload, true, |j| {
                j.get("data").and_then(|d| d.get("video")).is_some()
            })
            .await?;

        let vid = resp
            .get("data")
            .and_then(|d| d.get("video"))
            .ok_or_else(|| anyhow!("Vídeo no encontrado"))?;

        if vid.is_null() {
            return Err(anyhow!("El vídeo #{} no existe o fue eliminado de Twitch", clean_id));
        }

        let id = vid.get("id").and_then(|i| i.as_str()).unwrap_or(clean_id).to_string();
        let title = vid.get("title").and_then(|t| t.as_str()).unwrap_or("Vídeo de Twitch").to_string();
        let length_seconds = vid.get("lengthSeconds").and_then(|l| l.as_u64()).unwrap_or(0);
        let preview = vid.get("previewThumbnailURL").and_then(|p| p.as_str()).unwrap_or("").to_string();
        let created_at = vid.get("createdAt").and_then(|c| c.as_str()).unwrap_or("").to_string();
        let view_count = vid.get("viewCount").and_then(|v| v.as_u64()).unwrap_or(0);
        let vod_game_name = vid.get("game").and_then(|g| g.get("name")).and_then(|n| n.as_str()).unwrap_or("").to_string();
        let owner = vid.get("owner");
        let channel_login = owner.and_then(|o| o.get("login")).and_then(|l| l.as_str()).unwrap_or("").to_string();
        let channel_display_name = owner.and_then(|o| o.get("displayName")).and_then(|d| d.as_str()).unwrap_or(&channel_login).to_string();
        let channel_avatar = owner.and_then(|o| o.get("profileImageURL")).and_then(|a| a.as_str()).unwrap_or("").to_string();

        // Si el canal está actualmente en vivo, su categoría en directo prevalece sobre la del inicio del VOD
        let live_game = owner
            .and_then(|o| o.get("stream"))
            .and_then(|s| s.get("game"))
            .and_then(|g| g.get("name"))
            .and_then(|n| n.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string());

        let game_name = live_game.unwrap_or(vod_game_name);

        Ok(TwitchVodDetail {
            id,
            title,
            duration_seconds: length_seconds,
            thumbnail_url: preview,
            created_at,
            view_count,
            game_name,
            channel_login,
            channel_display_name,
            channel_avatar,
        })
    }

    /// Obtains direct MP4 qualities for a Twitch Clip
    pub async fn get_clip_qualities(&self, slug: &str) -> Result<Vec<StreamQuality>> {
        let clean_slug = slug.trim();
        let payload = json!({
            "operationName": "VideoAccessToken_Clip",
            "extensions": {
                "persistedQuery": {
                    "version": 1,
                    "sha256Hash": CLIP_ACCESS_TOKEN_HASH
                }
            },
            "variables": {
                "slug": clean_slug,
                "platform": "web"
            }
        });

        let resp_opt = self
            .post_gql_resilient(&payload, false, |j| {
                j["data"]["clip"]["playbackAccessToken"]["value"].is_string()
                    || j.get("data").and_then(|d| d.get("clip")).is_some_and(|c| c.is_null())
            })
            .await
            .ok()
            .filter(|j| j["data"]["clip"]["playbackAccessToken"]["value"].is_string());

        let resp = match resp_opt {
            Some(j) => j,
            None => {
                let raw_query = r#"
                    query($slug: ID!) {
                      clip(slug: $slug) {
                        id
                        slug
                        playbackAccessToken(params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }) {
                          signature
                          value
                        }
                        videoQualities {
                          frameRate
                          quality
                          sourceURL
                        }
                      }
                    }
                "#;
                let fallback_payload = json!({
                    "query": raw_query,
                    "variables": { "slug": clean_slug }
                });
                self.post_gql_resilient(&fallback_payload, true, |j| {
                    j["data"]["clip"]["playbackAccessToken"]["value"].is_string()
                        || j.get("data").and_then(|d| d.get("clip")).is_some_and(|c| c.is_null())
                })
                .await?
            }
        };

        let clip = &resp["data"]["clip"];
        let token = clip["playbackAccessToken"]["value"].as_str().ok_or_else(|| anyhow!("Clip no encontrado"))?;
        let sig = clip["playbackAccessToken"]["signature"].as_str().ok_or_else(|| anyhow!("Token de clip inválido"))?;
        let qualities_array = clip["videoQualities"].as_array().ok_or_else(|| anyhow!("Calidades no encontradas"))?;

        let mut res = Vec::new();
        for q in qualities_array {
            let quality = q["quality"].as_str().unwrap_or("1080");
            let frame_rate = q["frameRate"].as_f64().unwrap_or(60.0).round().max(0.0) as u32;
            let source_url = q["sourceURL"].as_str().unwrap_or("");
            if source_url.is_empty() {
                continue;
            }
            let sep = if source_url.contains('?') { '&' } else { '?' };
            let direct_url = format!("{}{}sig={}&token={}", source_url, sep, sig, urlencoding::encode(token));
            let name = if frame_rate > 0 {
                format!("{}p{}", quality, frame_rate)
            } else {
                format!("{}p", quality)
            };
            let height_val: u32 = quality.parse().unwrap_or(0);

            res.push(StreamQuality {
                name,
                resolution: format!("{}p", quality),
                fps: frame_rate,
                bandwidth: (height_val as u64) * 10_000 + (frame_rate as u64),
                url: direct_url,
            });
        }

        res.sort_by(|a, b| {
            let ah: u32 = a.resolution.trim_end_matches('p').parse().unwrap_or(0);
            let bh: u32 = b.resolution.trim_end_matches('p').parse().unwrap_or(0);
            bh.cmp(&ah).then_with(|| b.fps.cmp(&a.fps))
        });

        Ok(res)
    }

    /// Fetches complete metadata and playable MP4 qualities for a single Twitch clip slug
    pub async fn get_clip_info(&self, slug: &str) -> Result<TwitchClipDetail> {
        let clean_slug = slug.trim();
        let query = r#"
            query($slug: ID!) {
              clip(slug: $slug) {
                id
                slug
                title
                durationSeconds
                thumbnailURL
                createdAt
                viewCount
                curator {
                  displayName
                }
                broadcaster {
                  login
                  displayName
                }
                game {
                  name
                }
                video {
                  id
                }
                videoOffsetSeconds
                playbackAccessToken(params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }) {
                  signature
                  value
                }
                videoQualities {
                  frameRate
                  quality
                  sourceURL
                }
              }
            }
        "#;
        let payload = json!({
            "query": query,
            "variables": { "slug": clean_slug }
        });

        let resp = self
            .post_gql_resilient(&payload, true, |j| {
                j.get("data").and_then(|d| d.get("clip")).is_some()
            })
            .await?;

        let clip = &resp["data"]["clip"];
        if clip.is_null() {
            return Err(anyhow!("El clip '{}' no existe o fue eliminado", clean_slug));
        }

        let id = clip["id"].as_str().unwrap_or(clean_slug).to_string();
        let slug_val = clip["slug"].as_str().unwrap_or(clean_slug).to_string();
        let title = clip["title"].as_str().unwrap_or("Twitch Clip").to_string();
        let duration_seconds = clip["durationSeconds"].as_f64().unwrap_or(30.0);
        let thumbnail_url = clip["thumbnailURL"].as_str().unwrap_or("").to_string();
        let created_at = clip["createdAt"].as_str().unwrap_or("").to_string();
        let view_count = clip["viewCount"].as_u64().unwrap_or(0);
        let curator_name = clip["curator"]["displayName"].as_str().unwrap_or("").to_string();
        let channel_login = clip["broadcaster"]["login"].as_str().unwrap_or("TwitchClip").to_string();
        let channel_display_name = clip["broadcaster"]["displayName"].as_str().unwrap_or(&channel_login).to_string();
        let game_name = clip["game"]["name"].as_str().unwrap_or("Twitch").to_string();
        let vod_id = clip["video"]["id"]
            .as_str()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let vod_offset_seconds = clip["videoOffsetSeconds"].as_u64();

        let token = clip["playbackAccessToken"]["value"].as_str().unwrap_or("");
        let sig = clip["playbackAccessToken"]["signature"].as_str().unwrap_or("");
        let mut qualities = Vec::new();
        if let Some(arr) = clip["videoQualities"].as_array() {
            for q in arr {
                let quality = q["quality"].as_str().unwrap_or("1080");
                let frame_rate = q["frameRate"].as_f64().unwrap_or(60.0).round().max(0.0) as u32;
                let source_url = q["sourceURL"].as_str().unwrap_or("");
                if source_url.is_empty() {
                    continue;
                }
                let direct_url = if !token.is_empty() && !sig.is_empty() {
                    let sep = if source_url.contains('?') { '&' } else { '?' };
                    format!("{}{}sig={}&token={}", source_url, sep, sig, urlencoding::encode(token))
                } else {
                    source_url.to_string()
                };
                let height_val: u32 = quality.parse().unwrap_or(0);
                qualities.push(StreamQuality {
                    name: if frame_rate > 0 { format!("{}p{}", quality, frame_rate) } else { format!("{}p", quality) },
                    resolution: format!("{}p", quality),
                    fps: frame_rate,
                    bandwidth: (height_val as u64) * 10_000 + (frame_rate as u64),
                    url: direct_url,
                });
            }
        }
        qualities.sort_by(|a, b| {
            let ah: u32 = a.resolution.trim_end_matches('p').parse().unwrap_or(0);
            let bh: u32 = b.resolution.trim_end_matches('p').parse().unwrap_or(0);
            bh.cmp(&ah).then_with(|| b.fps.cmp(&a.fps))
        });

        Ok(TwitchClipDetail {
            id,
            slug: slug_val,
            title,
            duration_seconds,
            thumbnail_url,
            created_at,
            view_count,
            curator_name,
            channel_login,
            channel_display_name,
            game_name,
            vod_id,
            vod_offset_seconds,
            qualities,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::TwitchClient;
    use serde_json::json;

    #[test]
    fn parses_batch_and_full_user_objects_cleanly() {
        let live_json = json!({
            "id": "121510236",
            "login": "juansguarnizo",
            "displayName": "juansguarnizo",
            "stream": {
                "id": "321463243996",
                "title": "DEDSAFIO MUERTES",
                "viewersCount": 4788,
                "game": { "name": "Minecraft" }
            }
        });
        let ch = TwitchClient::parse_gql_user_object(live_json.as_object().unwrap(), "juansguarnizo");
        assert!(ch.is_live);
        assert_eq!(ch.viewer_count, 4788);
        assert_eq!(ch.title, "DEDSAFIO MUERTES");
        assert_eq!(ch.game_name, "Minecraft");

        let offline_json = json!({
            "id": "211121982",
            "login": "vickypalami",
            "displayName": "vickypalami",
            "stream": null
        });
        let off = TwitchClient::parse_gql_user_object(offline_json.as_object().unwrap(), "vickypalami");
        assert!(!off.is_live);
        assert_eq!(off.viewer_count, 0);
    }

    #[tokio::test]
    #[ignore]
    async fn live_batch_smoke_test() {
        let client = TwitchClient::new(None);
        let logins: Vec<String> = [
            "maryblog", "mumusiraneitor", "girlofnox", "renrize",
            "arigameplays", "rivers_gg", "juansguarnizo", "sunny",
            "vickypalami", "ansichan", "nuvia_ouo", "elded",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let t0 = std::time::Instant::now();
        let res = client.get_channels_live_batch(&logins).await;
        eprintln!("get_channels_live_batch elapsed={:?} count={}", t0.elapsed(), res.len());
        for (k, v) in &res {
            if v.is_live {
                eprintln!("LIVE: {} viewers={} title={}", k, v.viewer_count, v.title);
            }
        }
        assert_eq!(res.len(), logins.len());
    }

    #[test]
    fn sha1_prefix_matches_twitch_cloudfront_dvr_format() {
        assert_eq!(
            TwitchClient::sha1_prefix_20("mumusiraneitor_321954580064_1797571431"),
            "c033bfdd13f0c73a38f2"
        );
    }

    #[tokio::test]
    #[ignore]
    async fn live_cloudfront_dvr_smoke_test() {
        let client = TwitchClient::new(None);
        let dvr_url = client.get_live_cloudfront_dvr_m3u8("mumusiraneitor").await;
        println!("DVR_URL={:?}", dvr_url);
        if let Some(ref url) = dvr_url {
            if let Ok(resp) = client.client.get(url).send().await {
                if let Ok(body) = resp.text().await {
                    let seg_count = body.lines().filter(|l| !l.is_empty() && !l.starts_with('#')).count();
                    let first_lines: Vec<&str> = body.lines().take(12).collect();
                    println!("SEGMENTS={} FIRST_LINES:\n{}", seg_count, first_lines.join("\n"));
                }
            }
        }
        assert!(dvr_url.is_some());
    }
}
