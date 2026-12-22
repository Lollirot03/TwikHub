use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};

const KICK_V1_BASE: &str = "https://kick.com/api/v1/";
const KICK_V2_BASE: &str = "https://kick.com/api/v2/";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KickChannel {
    pub id: u64,
    pub slug: String,
    pub username: String,
    pub profile_pic: String,
    pub bio: String,
    pub followers_count: u64,
    pub banner_image: Option<String>,
    pub offline_banner_image: Option<String>,
    pub is_live: bool,
    pub title: String,
    pub category: String,
    pub category_icon: Option<String>,
    pub playback_url: Option<String>,
    pub viewers: u64,
    pub is_verified: bool,
    pub is_affiliate: bool,
    pub thumbnail: Option<String>,
    pub last_broadcast_title: Option<String>,
    pub last_broadcast_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KickVideo {
    pub id: u64,
    pub uuid: Option<String>,
    pub title: String,
    pub duration: u64,
    pub thumbnail: String,
    pub created_at: String,
    pub views: u64,
    pub source_m3u8: Option<String>,
    #[serde(default)]
    pub is_live: bool,
    #[serde(default)]
    pub game_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KickVideoDetail {
    pub id: String,
    pub uuid: String,
    pub title: String,
    pub channel_slug: String,
    pub channel_display_name: String,
    pub channel_avatar: String,
    pub game_name: String,
    pub thumbnail_url: String,
    pub duration_seconds: f64,
    pub created_at: String,
    pub source_m3u8: String,
    #[serde(default)]
    pub is_live: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KickClip {
    pub id: String,
    pub title: String,
    pub duration: f64,
    pub thumbnail: String,
    pub created_at: String,
    pub views: u64,
    pub clip_url: String,
    pub vod_id: Option<String>,
    pub vod_offset_seconds: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KickClipsResponse {
    pub clips: Vec<KickClip>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KickClipDetail {
    pub id: String,
    pub title: String,
    pub duration: f64,
    pub thumbnail: String,
    pub created_at: String,
    pub views: u64,
    pub clip_url: String,
    pub channel_slug: String,
    pub channel_display_name: String,
    pub game_name: String,
    pub vod_id: Option<String>,
    pub vod_offset_seconds: Option<u64>,
}

#[derive(Clone, Default)]
pub struct KickClient;

impl KickClient {
    pub fn new() -> Self {
        Self
    }

    /// Extracts VOD ID and start offset (seconds) from a Kick clip JSON object when available
    fn extract_clip_vod(item: &serde_json::Value) -> (Option<String>, Option<u64>) {
        let vod_id = item
            .get("vod")
            .and_then(|v| v.get("id"))
            .and_then(|id| {
                id.as_str()
                    .map(|s| s.trim().to_string())
                    .or_else(|| id.as_u64().map(|n| n.to_string()))
            })
            .filter(|s| !s.is_empty());

        let vod_offset_seconds = item
            .get("vod_starts_at")
            .or_else(|| item.get("vod").and_then(|v| v.get("starts_at")))
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_f64().map(|f| f.max(0.0).round() as u64))
            });

        (vod_id, vod_offset_seconds)
    }

    /// Extracts thumbnail or image URL whether returned as a string, {"src": "..."}, or {"url": "..."}
    pub fn extract_thumbnail_value(val: Option<&serde_json::Value>) -> Option<String> {
        let v = val?;
        if let Some(s) = v.as_str() {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        if let Some(obj) = v.as_object() {
            if let Some(src) = obj.get("src").and_then(|s| s.as_str()) {
                let trimmed = src.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
            if let Some(url) = obj.get("url").and_then(|u| u.as_str()) {
                let trimmed = url.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        None
    }

    /// Extracts thumbnail checking multiple common field names ("thumbnail", "thumbnail_url", etc.)
    pub fn extract_thumbnail(item: &serde_json::Value) -> Option<String> {
        Self::extract_thumbnail_value(item.get("thumbnail"))
            .or_else(|| Self::extract_thumbnail_value(item.get("thumbnail_url")))
    }

    fn is_broken_stream_thumb(url: &str) -> bool {
        url.contains("stream.kick.com/thumbnails/")
    }

    async fn fetch_livestream_thumbnail(&self, clean_slug: &str) -> Option<String> {
        let url = format!("{}channels/{}/livestream", KICK_V2_BASE, clean_slug);
        let resp = Self::fetch_json(&url).await.ok()?;
        let data = resp.get("data")?;
        Self::extract_thumbnail(data).filter(|u| !Self::is_broken_stream_thumb(u))
    }

    /// Invokes the native Windows curl.exe using SChannel TLS to seamlessly bypass Cloudflare bot checks
    async fn fetch_text(url: &str) -> Result<String> {
        let trimmed = url.trim();
        let parsed = url::Url::parse(trimmed).map_err(|_| anyhow!("URL de Kick inválida"))?;
        if parsed.scheme() != "https" {
            return Err(anyhow!("Solo se permiten peticiones HTTPS a Kick"));
        }
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        if host != "kick.com" && !host.ends_with(".kick.com") {
            return Err(anyhow!("Host no permitido para petición Kick: {}", host));
        }

        let mut cmd = tokio::process::Command::new("curl.exe");
        cmd.kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);

        let output = cmd
            .arg("-4")
            .arg("-s")
            .arg("-L")
            .arg("--max-redirs").arg("5")
            .arg("--connect-timeout").arg("4")
            .arg("--max-time").arg("10")
            .arg("-w").arg("\n__TWIK_HTTP_STATUS__:%{http_code}")
            .arg("-H").arg("User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")
            .arg("-H").arg("Accept: application/json, text/plain, */*")
            .arg("-H").arg("Referer: https://kick.com/")
            .arg("-H").arg("Origin: https://kick.com")
            .arg("--")
            .arg(parsed.as_str())
            .output()
            .await
            .map_err(|e| anyhow!("Error al ejecutar curl para Kick: {}", e))?;

        if !output.status.success() {
            return Err(anyhow!("curl finalizó con error"));
        }

        let raw = String::from_utf8_lossy(&output.stdout).into_owned();
        let (body, status_code) = if let Some(pos) = raw.rfind("\n__TWIK_HTTP_STATUS__:") {
            let code_str = raw[pos + "\n__TWIK_HTTP_STATUS__:".len()..].trim();
            let code = code_str.parse::<u16>().unwrap_or(0);
            (&raw[..pos], code)
        } else {
            (raw.as_str(), 200u16)
        };

        if status_code == 404 {
            return Err(anyhow!("Recurso no encontrado en Kick (HTTP 404)"));
        } else if status_code == 403 || status_code == 429 {
            return Err(anyhow!("Kick bloqueó o limitó temporalmente la consulta (HTTP {})", status_code));
        } else if status_code >= 400 {
            return Err(anyhow!("Error HTTP {} desde Kick", status_code));
        }

        if body.trim().is_empty() {
            return Err(anyhow!("Respuesta vacía de Kick"));
        }

        Ok(body.to_string())
    }

    async fn fetch_json(url: &str) -> Result<serde_json::Value> {
        let text = Self::fetch_text(url).await?;
        serde_json::from_str(&text).map_err(|e| anyhow!("Error al decodificar respuesta de Kick: {}", e))
    }

    fn elapsed_seconds_since(start_time: &str) -> u64 {
        let trimmed = start_time.trim();
        if trimmed.is_empty() {
            return 0;
        }
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
            let secs = (chrono::Utc::now() - dt.with_timezone(&chrono::Utc)).num_seconds();
            return secs.max(0) as u64;
        }
        if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
            let dt = chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(naive, chrono::Utc);
            let secs = (chrono::Utc::now() - dt).num_seconds();
            return secs.max(0) as u64;
        }
        0
    }

    async fn fetch_vod_m3u8_from_page(&self, slug: &str, video_id: &str) -> Option<String> {
        let clean_slug = slug.trim().trim_start_matches('@').to_lowercase();
        let clean_id = video_id.trim();
        if clean_slug.is_empty() || clean_id.is_empty() {
            return None;
        }
        let page_url = format!("https://kick.com/{}/videos/{}", clean_slug, clean_id);
        let html = Self::fetch_text(&page_url).await.ok()?;
        let normalized = html
            .replace("\\/", "/")
            .replace("\\u002F", "/")
            .replace("\\u002f", "/")
            .replace("\\u0026", "&")
            .replace("&amp;", "&");
        let re = regex::Regex::new(r#"https?://stream\.kick\.com/[^"'\s<>\\]+?\.m3u8(?:\?[^"'\s<>\\]*)?"#).ok()?;
        let mut best: Option<String> = None;
        for m in re.find_iter(&normalized) {
            let candidate = m.as_str().to_string();
            if candidate.contains("master.m3u8") {
                return Some(candidate);
            }
            if best.is_none() {
                best = Some(candidate);
            }
        }
        best
    }

    /// Fetches channel metadata, livestream status, bio, follower count, and banners
    pub async fn get_channel(&self, slug: &str) -> Result<KickChannel> {
        let clean_slug: String = slug
            .trim()
            .trim_start_matches('@')
            .to_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if clean_slug.is_empty() {
            return Err(anyhow!("Nombre de canal de Kick inválido"));
        }
        let v1_url = format!("{}channels/{}", KICK_V1_BASE, clean_slug);
        let resp = match Self::fetch_json(&v1_url).await {
            Ok(val) if val.get("user").map_or(false, |u| u.is_object()) || val.get("message").and_then(|m| m.as_str()) == Some("Not found") => val,
            _ => {
                let v2_url = format!("{}channels/{}", KICK_V2_BASE, clean_slug);
                Self::fetch_json(&v2_url).await?
            }
        };

        if resp.get("message").and_then(|m| m.as_str()) == Some("Not found") {
            return Err(anyhow!("Canal de Kick '{}' no encontrado", clean_slug));
        }

        let user = resp.get("user").ok_or_else(|| anyhow!("Respuesta inválida de Kick"))?;
        let livestream = resp.get("livestream").and_then(|l| l.as_object());
        let prev_stream = resp
            .get("previous_livestreams")
            .and_then(|p| p.as_array())
            .and_then(|arr| arr.first())
            .and_then(|v| v.as_object());

        let is_live = livestream.is_some();
        let title = livestream
            .and_then(|l| l.get("session_title"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();

        let category = livestream
            .and_then(|l| l.get("categories"))
            .or_else(|| prev_stream.and_then(|p| p.get("categories")))
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|cat| cat.get("name"))
            .and_then(|n| n.as_str())
            .unwrap_or("")
            .to_string();

        let category_icon = livestream
            .and_then(|l| l.get("categories"))
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|cat| cat.get("category"))
            .and_then(|c| c.get("icon"))
            .and_then(|i| i.as_str())
            .map(|s| s.to_string());

        let playback_url = resp
            .get("playback_url")
            .and_then(|p| p.as_str())
            .or_else(|| livestream.and_then(|l| l.get("playback_url")).and_then(|p| p.as_str()))
            .map(|s| s.to_string());

        let viewers = livestream
            .and_then(|l| l.get("viewer_count"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);

        let bio = user.get("bio").and_then(|b| b.as_str()).unwrap_or("").to_string();

        let followers_count = resp
            .get("followers_count")
            .or_else(|| resp.get("followersCount"))
            .and_then(|f| {
                f.as_u64()
                    .or_else(|| f.as_str().and_then(|s| s.parse().ok()))
            })
            .unwrap_or(0);

        let banner_image = Self::extract_thumbnail_value(resp.get("banner_image"));
        let offline_banner_image = Self::extract_thumbnail_value(resp.get("offline_banner_image"));

        let is_verified = resp
            .get("verified")
            .map(|v| v.as_bool().unwrap_or_else(|| v.is_object()))
            .unwrap_or(false);
        let is_affiliate = resp.get("is_affiliate").and_then(|v| v.as_bool()).unwrap_or(false);

        let mut thumbnail = Self::extract_thumbnail_value(livestream.and_then(|l| l.get("thumbnail")))
            .or_else(|| Self::extract_thumbnail_value(resp.get("thumbnail")))
            .filter(|u| !Self::is_broken_stream_thumb(u));

        if is_live && thumbnail.is_none() {
            thumbnail = self.fetch_livestream_thumbnail(&clean_slug).await;
        }

        // Previous stream info (read from livestream if live, else from previous_livestreams[0])
        let last_broadcast_title = livestream
            .and_then(|l| l.get("session_title"))
            .or_else(|| prev_stream.and_then(|p| p.get("session_title")))
            .and_then(|t| t.as_str())
            .map(|s| s.to_string());

        let last_broadcast_time = livestream
            .and_then(|l| l.get("start_time"))
            .or_else(|| prev_stream.and_then(|p| p.get("start_time")))
            .or_else(|| prev_stream.and_then(|p| p.get("created_at")))
            .and_then(|t| t.as_str())
            .map(|s| s.to_string());

        Ok(KickChannel {
            id: resp.get("id").and_then(|i| i.as_u64()).unwrap_or(0),
            slug: clean_slug,
            username: user.get("username").and_then(|u| u.as_str()).unwrap_or(slug).to_string(),
            profile_pic: user.get("profile_pic").and_then(|p| p.as_str()).unwrap_or("").to_string(),
            bio,
            followers_count,
            banner_image,
            offline_banner_image,
            is_live,
            title,
            category,
            category_icon,
            playback_url,
            viewers,
            is_verified,
            is_affiliate,
            thumbnail,
            last_broadcast_title,
            last_broadcast_time,
        })
    }

    /// Fetches list of VODs/recordings with thumbnails for a Kick channel
    pub async fn get_channel_videos(&self, slug: &str) -> Result<Vec<KickVideo>> {
        let clean_slug = slug.trim().trim_start_matches('@').to_lowercase();

        // Try the modern web.kick.com endpoint first (returns real per-VOD thumbnails and UUIDv7 IDs)
        if let Ok(chan) = self.get_channel(&clean_slug).await {
            if chan.id > 0 {
                let web_url = format!("https://web.kick.com/api/v1/channels/{}/videos", chan.id);
                if let Ok(resp) = Self::fetch_json(&web_url).await {
                    if let Some(items) = resp.get("data").and_then(|d| d.as_array()) {
                        let mut videos = Vec::new();
                        for item in items.iter() {
                            let uuid_str = item
                                .get("id")
                                .and_then(|i| i.as_str())
                                .unwrap_or("")
                                .to_string();
                            if uuid_str.is_empty() {
                                continue;
                            }
                            let title = item
                                .get("title")
                                .and_then(|t| t.as_str())
                                .unwrap_or("Directo")
                                .to_string();
                            let is_live = item
                                .get("is_live")
                                .and_then(|b| b.as_bool())
                                .unwrap_or(false);
                            let start_time = item
                                .get("start_time")
                                .and_then(|c| c.as_str())
                                .unwrap_or("")
                                .to_string();
                            let raw_duration = item
                                .get("duration")
                                .and_then(|d| d.as_u64())
                                .unwrap_or(0);
                            let duration = if raw_duration == 0 && is_live {
                                Self::elapsed_seconds_since(&start_time)
                            } else {
                                raw_duration
                            };
                            let thumbnail = Self::extract_thumbnail(item).unwrap_or_default();
                            let views = item
                                .get("viewer_count")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0);
                            let source_m3u8 = item
                                .get("recording_url")
                                .and_then(|s| s.as_str())
                                .map(|s| s.trim())
                                .filter(|s| !s.is_empty())
                                .map(|s| s.to_string());
                            let game_name = item
                                .get("category")
                                .and_then(|c| c.get("name"))
                                .and_then(|n| n.as_str())
                                .map(|s| s.to_string());

                            videos.push(KickVideo {
                                id: item
                                    .get("livestream_id")
                                    .or_else(|| item.get("legacy_id"))
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                                uuid: Some(uuid_str),
                                title,
                                duration,
                                thumbnail,
                                created_at: start_time,
                                views,
                                source_m3u8,
                                is_live,
                                game_name,
                            });
                        }
                        return Ok(videos);
                    }
                }
            }
        }

        // Legacy v2 fallback
        let url = format!("{}channels/{}/videos", KICK_V2_BASE, clean_slug);
        let resp = Self::fetch_json(&url).await?;

        let empty_vec = Vec::new();
        let items = resp.as_array().unwrap_or(&empty_vec);

        let mut videos = Vec::new();
        for item in items {
            let id = item.get("id").and_then(|i| i.as_u64()).unwrap_or(0);
            let uuid = item
                .get("video")
                .and_then(|v| v.get("uuid"))
                .and_then(|u| u.as_str())
                .map(|s| s.to_string());
            let title = item.get("session_title").and_then(|t| t.as_str()).unwrap_or("Directo").to_string();
            let is_live = item.get("is_live").and_then(|b| b.as_bool()).unwrap_or(false);
            let start_time = item
                .get("start_time")
                .or_else(|| item.get("created_at"))
                .and_then(|c| c.as_str())
                .unwrap_or("")
                .to_string();
            let duration_ms = item.get("duration").and_then(|d| d.as_u64()).unwrap_or(0);
            let mut duration = duration_ms / 1000;
            if duration == 0 && is_live {
                duration = Self::elapsed_seconds_since(&start_time);
            }
            let thumbnail = Self::extract_thumbnail(item).unwrap_or_default();
            let created_at = item.get("created_at").and_then(|c| c.as_str()).unwrap_or(&start_time).to_string();
            let views = item.get("views").and_then(|v| v.as_u64()).unwrap_or(0);
            let source_m3u8 = item
                .get("source")
                .and_then(|s| s.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());
            let game_name = item
                .get("categories")
                .and_then(|c| c.as_array())
                .and_then(|arr| arr.first())
                .and_then(|cat| cat.get("name"))
                .and_then(|n| n.as_str())
                .map(|s| s.to_string());

            videos.push(KickVideo {
                id,
                uuid,
                title,
                duration,
                thumbnail,
                created_at,
                views,
                source_m3u8,
                is_live,
                game_name,
            });
        }

        Ok(videos)
    }

    /// Fetches list of clips with thumbnails, filter, sort and cursor pagination for a Kick channel
    pub async fn get_channel_clips(
        &self,
        slug: &str,
        time: Option<&str>,
        sort: Option<&str>,
        cursor: Option<&str>,
    ) -> Result<KickClipsResponse> {
        let clean_slug = slug.trim().trim_start_matches('@').to_lowercase();
        
        let time_param = match time.unwrap_or("all") {
            "24h" | "day" => "day",
            "7d" | "week" => "week",
            "30d" | "month" => "month",
            _ => "all",
        };

        let sort_param = match sort.unwrap_or("view") {
            "recent" | "date" => "date",
            _ => "view",
        };

        let mut url = format!(
            "{}channels/{}/clips?sort={}&time={}",
            KICK_V2_BASE, clean_slug, sort_param, time_param
        );

        if let Some(c) = cursor {
            let trimmed = c.trim();
            if !trimmed.is_empty() {
                let encoded = urlencoding::encode(trimmed);
                url.push_str(&format!("&cursor={}", encoded));
            }
        }

        let resp = Self::fetch_json(&url).await?;

        let empty_vec = Vec::new();
        let items = resp.get("clips").and_then(|c| c.as_array()).unwrap_or(&empty_vec);

        let mut clips = Vec::new();
        for item in items {
            let id = item.get("id").and_then(|i| i.as_str()).unwrap_or("").to_string();
            let title = item.get("title").and_then(|t| t.as_str()).unwrap_or("Clip").to_string();
            let duration = item.get("duration").and_then(|d| d.as_f64()).unwrap_or(0.0);
            let thumbnail = Self::extract_thumbnail(item).unwrap_or_default();
            let created_at = item.get("created_at").and_then(|c| c.as_str()).unwrap_or("").to_string();
            let views = item.get("views").and_then(|v| v.as_u64()).unwrap_or(0);
            let clip_url = item.get("clip_url").and_then(|u| u.as_str()).unwrap_or("").to_string();
            let (vod_id, vod_offset_seconds) = Self::extract_clip_vod(item);

            clips.push(KickClip {
                id,
                title,
                duration,
                thumbnail,
                created_at,
                views,
                clip_url,
                vod_id,
                vod_offset_seconds,
            });
        }

        let next_cursor = resp.get("nextCursor").and_then(|c| c.as_str()).map(|s| s.to_string());

        Ok(KickClipsResponse {
            clips,
            next_cursor,
        })
    }

    pub async fn get_video_info(&self, video_id: &str, channel_slug: Option<&str>) -> Result<KickVideoDetail> {
        let clean_id = video_id.trim();

        if let Some(slug) = channel_slug.map(|s| s.trim().trim_start_matches('@').to_lowercase()).filter(|s| !s.is_empty()) {
            let m3u8_opt = self.fetch_vod_m3u8_from_page(&slug, clean_id).await;
            let chan_opt = self.get_channel(&slug).await.ok();
            let videos_opt = self.get_channel_videos(&slug).await.ok();
            let matched = videos_opt.as_ref().and_then(|list| {
                list.iter().find(|v| {
                    v.uuid.as_deref() == Some(clean_id) || v.id.to_string() == clean_id
                })
            });

            let source_m3u8 = m3u8_opt
                .or_else(|| matched.and_then(|m| m.source_m3u8.clone()))
                .unwrap_or_default();

            if !source_m3u8.is_empty() {
                let title = matched
                    .map(|m| m.title.clone())
                    .filter(|t| !t.is_empty())
                    .or_else(|| chan_opt.as_ref().map(|c| c.title.clone()).filter(|t| !t.is_empty()))
                    .unwrap_or_else(|| "Directo de Kick".to_string());
                let is_live = matched.map(|m| m.is_live).unwrap_or(false);
                let duration_seconds = matched.map(|m| m.duration as f64).unwrap_or(0.0);
                let created_at = matched.map(|m| m.created_at.clone()).unwrap_or_default();
                let thumbnail_url = matched
                    .map(|m| m.thumbnail.clone())
                    .filter(|t| !t.is_empty())
                    .or_else(|| chan_opt.as_ref().and_then(|c| c.thumbnail.clone()))
                    .unwrap_or_default();
                let game_name = matched
                    .and_then(|m| m.game_name.clone())
                    .or_else(|| chan_opt.as_ref().map(|c| c.category.clone()).filter(|g| !g.is_empty()))
                    .unwrap_or_else(|| "Kick".to_string());
                let channel_display_name = chan_opt
                    .as_ref()
                    .map(|c| c.username.clone())
                    .unwrap_or_else(|| slug.clone());
                let channel_avatar = chan_opt
                    .as_ref()
                    .map(|c| c.profile_pic.clone())
                    .unwrap_or_default();

                return Ok(KickVideoDetail {
                    id: clean_id.to_string(),
                    uuid: clean_id.to_string(),
                    title,
                    channel_slug: slug,
                    channel_display_name,
                    channel_avatar,
                    game_name,
                    thumbnail_url,
                    duration_seconds,
                    created_at,
                    source_m3u8,
                    is_live,
                });
            }
        }

        let url = format!("https://kick.com/api/v1/video/{}", clean_id);
        let resp = Self::fetch_json(&url).await?;

        let uuid = resp.get("uuid").and_then(|u| u.as_str()).unwrap_or(clean_id).to_string();
        let id_val = resp.get("id").and_then(|i| i.as_u64()).map(|i| i.to_string()).unwrap_or_else(|| uuid.clone());
        let source_m3u8 = resp.get("source").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
        if source_m3u8.is_empty() {
            return Err(anyhow!("No se pudo obtener la URL de reproducción del vídeo de Kick (indica el canal o abre desde la lista de emisiones)"));
        }

        let livestream = resp.get("livestream");
        let title = livestream.and_then(|l| l.get("session_title")).and_then(|t| t.as_str()).unwrap_or("Directo de Kick").to_string();
        let is_live = livestream.and_then(|l| l.get("is_live")).and_then(|b| b.as_bool()).unwrap_or(false);
        let duration_ms = livestream.and_then(|l| l.get("duration")).and_then(|d| d.as_f64()).unwrap_or(0.0);
        let created_at = livestream.and_then(|l| l.get("created_at")).and_then(|c| c.as_str()).unwrap_or("").to_string();
        let mut duration_seconds = duration_ms / 1000.0;
        if duration_seconds <= 0.0 && is_live {
            duration_seconds = Self::elapsed_seconds_since(&created_at) as f64;
        }
        let thumbnail_url = Self::extract_thumbnail_value(livestream.and_then(|l| l.get("thumbnail")))
            .or_else(|| Self::extract_thumbnail_value(resp.get("thumbnail")))
            .or_else(|| Self::extract_thumbnail_value(livestream.and_then(|l| l.get("thumbnail_url"))))
            .unwrap_or_default();

        let channel = livestream.and_then(|l| l.get("channel"));
        let channel_slug_val = channel.and_then(|c| c.get("slug")).and_then(|s| s.as_str()).unwrap_or("").to_string();
        let user = channel.and_then(|c| c.get("user"));
        let channel_display_name = user.and_then(|u| u.get("username")).and_then(|un| un.as_str()).unwrap_or(&channel_slug_val).to_string();
        let channel_avatar = user
            .and_then(|u| u.get("profilepic").or_else(|| u.get("profile_pic")))
            .and_then(|p| p.as_str())
            .unwrap_or("")
            .to_string();

        let categories = livestream.and_then(|l| l.get("categories")).and_then(|c| c.as_array());
        let game_name = categories.and_then(|arr| arr.first()).and_then(|cat| cat.get("name")).and_then(|n| n.as_str()).unwrap_or("Kick").to_string();

        Ok(KickVideoDetail {
            id: id_val,
            uuid,
            title,
            channel_slug: channel_slug_val,
            channel_display_name,
            channel_avatar,
            game_name,
            thumbnail_url,
            duration_seconds,
            created_at,
            source_m3u8,
            is_live,
        })
    }

    /// Fetches metadata and playable URL for a single Kick clip (e.g. from direct clip URL)
    pub async fn get_clip_info(&self, clip_id: &str, channel_slug: Option<&str>) -> Result<KickClipDetail> {
        let clean_id = clip_id.trim();
        let url = format!("{}clips/{}", KICK_V2_BASE, clean_id);
        if let Ok(resp) = Self::fetch_json(&url).await {
            let clip_obj = resp.get("clip").unwrap_or(&resp);
            let clip_url = clip_obj
                .get("clip_url")
                .or_else(|| clip_obj.get("video_url"))
                .and_then(|u| u.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if !clip_url.is_empty() {
                let id = clip_obj.get("id").and_then(|i| i.as_str()).unwrap_or(clean_id).to_string();
                let title = clip_obj.get("title").and_then(|t| t.as_str()).unwrap_or("Clip de Kick").to_string();
                let duration = clip_obj.get("duration").and_then(|d| d.as_f64()).unwrap_or(30.0);
                let thumbnail = Self::extract_thumbnail(clip_obj).unwrap_or_default();
                let created_at = clip_obj.get("created_at").and_then(|c| c.as_str()).unwrap_or("").to_string();
                let views = clip_obj.get("views").or_else(|| clip_obj.get("view_count")).and_then(|v| v.as_u64()).unwrap_or(0);
                let chan = clip_obj.get("channel");
                let slug_val = chan
                    .and_then(|c| c.get("slug"))
                    .and_then(|s| s.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| channel_slug.map(|s| s.trim().trim_start_matches('@').to_lowercase()))
                    .unwrap_or_default();
                let disp = chan
                    .and_then(|c| c.get("username"))
                    .and_then(|u| u.as_str())
                    .unwrap_or(&slug_val)
                    .to_string();
                let game_name = clip_obj
                    .get("category")
                    .and_then(|c| c.get("name"))
                    .and_then(|n| n.as_str())
                    .unwrap_or("Kick")
                    .to_string();
                let (vod_id, vod_offset_seconds) = Self::extract_clip_vod(clip_obj);

                return Ok(KickClipDetail {
                    id,
                    title,
                    duration,
                    thumbnail,
                    created_at,
                    views,
                    clip_url,
                    channel_slug: slug_val,
                    channel_display_name: disp,
                    game_name,
                    vod_id,
                    vod_offset_seconds,
                });
            }
        }

        if let Some(slug) = channel_slug.map(|s| s.trim().trim_start_matches('@').to_lowercase()).filter(|s| !s.is_empty()) {
            let mut cursor: Option<String> = None;
            for _ in 0..3 {
                if let Ok(page) = self.get_channel_clips(&slug, Some("all"), Some("date"), cursor.as_deref()).await {
                    if let Some(found) = page.clips.into_iter().find(|c| c.id == clean_id) {
                        return Ok(KickClipDetail {
                            id: found.id,
                            title: found.title,
                            duration: found.duration,
                            thumbnail: found.thumbnail,
                            created_at: found.created_at,
                            views: found.views,
                            clip_url: found.clip_url,
                            channel_slug: slug.clone(),
                            channel_display_name: slug,
                            game_name: "Kick".to_string(),
                            vod_id: found.vod_id,
                            vod_offset_seconds: found.vod_offset_seconds,
                        });
                    }
                    if page.next_cursor.is_none() {
                        break;
                    }
                    cursor = page.next_cursor;
                } else {
                    break;
                }
            }
        }

        Err(anyhow!("No se pudo obtener la información o URL del clip '{}' en Kick", clean_id))
    }
}
