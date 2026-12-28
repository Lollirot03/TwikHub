use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::time::Duration;
use tokio::process::Command;

use crate::engine::StreamQuality;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize)]
pub struct TikTokLiveStatus {
    pub username: String,
    pub display_name: String,
    pub bio: String,
    pub followers_count: u64,
    pub is_verified: bool,
    pub is_live: bool,
    pub needs_auth: bool,
    pub title: String,
    pub viewers: u64,
    pub avatar_url: Option<String>,
    pub thumbnail_url: Option<String>,
    pub master_m3u8: Option<String>,
    pub qualities: Vec<StreamQuality>,
}

#[derive(Clone)]
pub struct TikTokClient {
    client: reqwest::Client,
    ytdlp_path: PathBuf,
    cookies_path: PathBuf,
}

impl TikTokClient {
    pub fn new(ytdlp_path: PathBuf, cookies_path: PathBuf) -> Self {
        let client = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_default();
        Self {
            client,
            ytdlp_path,
            cookies_path,
        }
    }

    pub fn has_session_cookies(&self) -> bool {
        let Ok(raw) = std::fs::read_to_string(&self.cookies_path) else {
            return false;
        };
        raw.lines().any(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                return false;
            }
            let parts: Vec<&str> = trimmed.split('\t').collect();
            parts.len() >= 7 && matches!(parts[5], "sessionid" | "sessionid_ss" | "sid_tt") && !parts[6].is_empty()
        })
    }

    fn load_cookie_header(&self) -> Option<String> {
        let raw = std::fs::read_to_string(&self.cookies_path).ok()?;
        let mut pairs = Vec::new();
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let parts: Vec<&str> = trimmed.split('\t').collect();
            if parts.len() >= 7 && !parts[5].is_empty() && !parts[6].is_empty() {
                pairs.push(format!("{}={}", parts[5], parts[6]));
            }
        }
        if pairs.is_empty() {
            None
        } else {
            Some(pairs.join("; "))
        }
    }

    pub fn normalize_username(raw: &str) -> String {
        let trimmed = raw.trim();
        if let Some(at_pos) = trimmed.find('@') {
            let after = &trimmed[at_pos + 1..];
            return after
                .split(['/', '?', '#', '&'])
                .next()
                .unwrap_or(after)
                .trim()
                .to_lowercase();
        }
        trimmed
            .trim_start_matches('@')
            .split(['/', '?', '#'])
            .next()
            .unwrap_or(trimmed)
            .trim()
            .to_lowercase()
    }

    /// Probes whether a TikTok user is currently live and resolves HLS/FLV stream URLs.
    /// When session cookies exist, fetches `/@username/live` HTML (`SIGI_STATE`) first,
    /// then falls back to TikTok's public `api-live` endpoint and `yt-dlp`.
    pub async fn probe_live(&self, raw_username: &str) -> Result<TikTokLiveStatus> {
        let username = Self::normalize_username(raw_username);
        if username.is_empty() {
            return Err(anyhow!("Nombre de usuario de TikTok vacío"));
        }

        if self.cookies_path.exists() {
            if let Ok(html_status) = self.probe_via_live_html(&username).await {
                if !html_status.is_live || !html_status.qualities.is_empty() {
                    return Ok(html_status);
                }
            }
        }

        let web_status = self.probe_via_web_api(&username).await.ok();
        if let Some(ref status) = web_status {
            if !status.is_live || !status.qualities.is_empty() {
                return Ok(status.clone());
            }
        }

        match self.probe_via_ytdlp(&username).await {
            Ok(yt_status) if yt_status.is_live && !yt_status.qualities.is_empty() => Ok(yt_status),
            _ => {
                if let Some(mut status) = web_status {
                    status.needs_auth = true;
                    Ok(status)
                } else {
                    self.probe_via_ytdlp(&username).await
                }
            }
        }
    }

    async fn probe_via_live_html(&self, username: &str) -> Result<TikTokLiveStatus> {
        let cookie_hdr = self
            .load_cookie_header()
            .ok_or_else(|| anyhow!("Sin cookies de sesión de TikTok"))?;
        let url = format!("https://www.tiktok.com/@{}/live", username);
        let resp = self
            .client
            .get(&url)
            .header("Cookie", cookie_hdr)
            .header("Referer", "https://www.tiktok.com/")
            .send()
            .await?;

        if !resp.status().is_success() {
            return Err(anyhow!("HTTP {} en página live de TikTok", resp.status()));
        }

        let html = resp.text().await?;
        let marker = "<script id=\"SIGI_STATE\"";
        let start_tag = html
            .find(marker)
            .ok_or_else(|| anyhow!("Sin SIGI_STATE en HTML de TikTok"))?;
        let json_start = html[start_tag..]
            .find('>')
            .map(|i| start_tag + i + 1)
            .ok_or_else(|| anyhow!("Tag SIGI_STATE malformado"))?;
        let json_end = html[json_start..]
            .find("</script>")
            .map(|i| json_start + i)
            .ok_or_else(|| anyhow!("Cierre SIGI_STATE no encontrado"))?;

        let sigi: Value = serde_json::from_str(&html[json_start..json_end])?;
        let info = sigi
            .get("LiveRoom")
            .and_then(|lr| lr.get("liveRoomUserInfo"))
            .ok_or_else(|| anyhow!("Sin LiveRoom.liveRoomUserInfo en SIGI_STATE"))?;

        Self::parse_live_room_info(username, info)
    }

    async fn probe_via_web_api(&self, username: &str) -> Result<TikTokLiveStatus> {
        let url = format!(
            "https://www.tiktok.com/api-live/user/room/?aid=1988&sourceType=54&uniqueId={}",
            urlencoding::encode(username)
        );
        let resp = self
            .client
            .get(&url)
            .header("Referer", format!("https://www.tiktok.com/@{}/live", username))
            .send()
            .await?;

        if !resp.status().is_success() {
            return Err(anyhow!("HTTP {} en api-live de TikTok", resp.status()));
        }

        let json: Value = resp.json().await?;
        let data = json.get("data").ok_or_else(|| anyhow!("Sin campo data en respuesta de TikTok"))?;
        Self::parse_live_room_info(username, data)
    }

    fn parse_live_room_info(username: &str, data: &Value) -> Result<TikTokLiveStatus> {
        let user = data.get("user");
        let stats = data.get("stats");
        let live_room = data.get("liveRoom");

        let display_name = user
            .and_then(|u| u.get("nickname"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(username)
            .to_string();
        let bio = user
            .and_then(|u| u.get("signature"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let is_verified = user
            .and_then(|u| u.get("verified"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let followers_count = stats
            .and_then(|s| s.get("followerCount"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);

        let avatar_url = user
            .and_then(|u| {
                u.get("avatarLarger")
                    .or_else(|| u.get("avatarMedium"))
                    .or_else(|| u.get("avatarThumb"))
            })
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let status_code = live_room
            .and_then(|r| r.get("status"))
            .and_then(|v| v.as_i64())
            .unwrap_or(4);

        if status_code != 2 {
            return Ok(TikTokLiveStatus {
                username: username.to_string(),
                display_name,
                bio,
                followers_count,
                is_verified,
                is_live: false,
                needs_auth: false,
                title: String::new(),
                viewers: 0,
                avatar_url,
                thumbnail_url: None,
                master_m3u8: None,
                qualities: Vec::new(),
            });
        }

        let title = live_room
            .and_then(|r| r.get("title"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let viewers = live_room
            .and_then(|r| {
                r.get("liveRoomStats")
                    .and_then(|s| s.get("userCount"))
                    .or_else(|| r.get("userCount"))
            })
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let thumbnail_url = live_room
            .and_then(|r| r.get("cover").and_then(|c| c.get("url_list")).and_then(|l| l.get(0)))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| avatar_url.clone());

        let mut qualities: Vec<StreamQuality> = Vec::new();
        let stream_data = live_room.and_then(|r| r.get("streamData"));

        // 1. Try pull_data.stream_data (embedded JSON string with origin/uhd/hd/sd/ld HLS & FLV)
        if let Some(raw_pull) = stream_data
            .and_then(|sd| sd.get("pull_data"))
            .and_then(|pd| pd.get("stream_data"))
            .and_then(|v| v.as_str())
        {
            if let Ok(parsed_pull) = serde_json::from_str::<Value>(raw_pull) {
                if let Some(data_map) = parsed_pull.get("data").and_then(|d| d.as_object()) {
                    for (key, entry) in data_map {
                        let main = entry.get("main");
                        let hls = main
                            .and_then(|m| m.get("hls"))
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty());
                        let flv = main
                            .and_then(|m| m.get("flv"))
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty());

                        let (res, bw) = match key.as_str() {
                            "origin" => ("Original".to_string(), 8_000_000),
                            "uhd" => ("1920x1080".to_string(), 6_000_000),
                            "hd" => ("1280x720".to_string(), 3_500_000),
                            "sd" => ("854x480".to_string(), 1_800_000),
                            "ld" => ("640x360".to_string(), 900_000),
                            other => (other.to_string(), 1_000_000),
                        };

                        if let Some(url) = hls.or(flv) {
                            let label = if key == "origin" {
                                "Source (Original)".to_string()
                            } else {
                                key.to_uppercase()
                            };
                            qualities.push(StreamQuality {
                                name: label,
                                resolution: res,
                                fps: 60,
                                bandwidth: bw,
                                url: url.to_string(),
                            });
                        }
                    }
                }
            }
        }

        // 2. Fallback to stream_url.hls_pull_url / flv_pull_url
        if qualities.is_empty() {
            if let Some(stream_url) = live_room.and_then(|r| r.get("stream_url")) {
                if let Some(hls) = stream_url
                    .get("hls_pull_url")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                {
                    qualities.push(StreamQuality {
                        name: "Source (HLS)".to_string(),
                        resolution: "Original".to_string(),
                        fps: 60,
                        bandwidth: 6_000_000,
                        url: hls.to_string(),
                    });
                } else if let Some(flv) = stream_url
                    .get("flv_pull_url")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                {
                    qualities.push(StreamQuality {
                        name: "Source (FLV)".to_string(),
                        resolution: "Original".to_string(),
                        fps: 60,
                        bandwidth: 6_000_000,
                        url: flv.to_string(),
                    });
                }
            }
        }

        qualities.sort_by_key(|q| std::cmp::Reverse(q.bandwidth));
        let master_m3u8 = qualities.first().map(|q| q.url.clone());

        Ok(TikTokLiveStatus {
            username: username.to_string(),
            display_name,
            bio,
            followers_count,
            is_verified,
            is_live: true,
            needs_auth: qualities.is_empty(),
            title,
            viewers,
            avatar_url,
            thumbnail_url,
            master_m3u8,
            qualities,
        })
    }

    async fn probe_via_ytdlp(&self, username: &str) -> Result<TikTokLiveStatus> {
        let live_url = format!("https://www.tiktok.com/@{}/live", username);
        let mut cmd = Command::new(&self.ytdlp_path);
        cmd.args([
            "--ignore-config",
            "--no-warnings",
            "--skip-download",
            "--dump-single-json",
        ]);
        if self.cookies_path.exists() {
            cmd.arg("--cookies").arg(&self.cookies_path);
        }
        cmd.arg(&live_url);
        cmd.kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let output = tokio::time::timeout(Duration::from_secs(20), cmd.output())
            .await
            .map_err(|_| anyhow!("Timeout consultando TikTok Live con yt-dlp"))?
            .map_err(|e| anyhow!("Error ejecutando yt-dlp para TikTok: {}", e))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).to_lowercase();
            if stderr.contains("offline")
                || stderr.contains("not live")
                || stderr.contains("currently not live")
                || stderr.contains("room_id")
            {
                return Ok(TikTokLiveStatus {
                    username: username.to_string(),
                    display_name: username.to_string(),
                    bio: String::new(),
                    followers_count: 0,
                    is_verified: false,
                    is_live: false,
                    needs_auth: false,
                    title: String::new(),
                    viewers: 0,
                    avatar_url: None,
                    thumbnail_url: None,
                    master_m3u8: None,
                    qualities: Vec::new(),
                });
            }
            return Err(anyhow!("yt-dlp no pudo consultar el directo de TikTok"));
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let json: Value = serde_json::from_str(stdout.trim())
            .map_err(|e| anyhow!("JSON inválido de yt-dlp para TikTok: {}", e))?;

        let is_live = json.get("is_live").and_then(|v| v.as_bool()).unwrap_or(true);
        let title = json
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let viewers = json
            .get("concurrent_view_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let thumbnail_url = json
            .get("thumbnail")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let mut qualities: Vec<StreamQuality> = Vec::new();
        if let Some(formats) = json.get("formats").and_then(|v| v.as_array()) {
            for f in formats {
                let Some(f_url) = f.get("url").and_then(|v| v.as_str()) else {
                    continue;
                };
                if f_url.is_empty() {
                    continue;
                }
                let proto = f.get("protocol").and_then(|v| v.as_str()).unwrap_or("");
                let ext = f.get("ext").and_then(|v| v.as_str()).unwrap_or("");
                let is_hls = proto.contains("m3u8") || f_url.contains(".m3u8");
                if !is_hls && ext != "flv" && ext != "mp4" {
                    continue;
                }
                let w = f.get("width").and_then(|v| v.as_u64()).unwrap_or(0);
                let h = f.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
                let fps = f.get("fps").and_then(|v| v.as_u64()).unwrap_or(30) as u32;
                let tbr = f.get("tbr").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let format_id = f
                    .get("format_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Stream");
                let res = if w > 0 && h > 0 {
                    format!("{}x{}", w, h)
                } else {
                    "Original".to_string()
                };
                let bw = ((tbr * 1000.0) as u64).saturating_add(if is_hls { 10_000_000 } else { 0 });
                qualities.push(StreamQuality {
                    name: format!("{} ({})", format_id, if is_hls { "HLS" } else { ext }),
                    resolution: res,
                    fps,
                    bandwidth: bw,
                    url: f_url.to_string(),
                });
            }
        }

        if qualities.is_empty() {
            if let Some(direct_url) = json.get("url").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                qualities.push(StreamQuality {
                    name: "Source".to_string(),
                    resolution: "Original".to_string(),
                    fps: 60,
                    bandwidth: 5_000_000,
                    url: direct_url.to_string(),
                });
            }
        }

        qualities.sort_by_key(|q| std::cmp::Reverse(q.bandwidth));
        let master_m3u8 = qualities.first().map(|q| q.url.clone());

        Ok(TikTokLiveStatus {
            username: username.to_string(),
            display_name: username.to_string(),
            bio: String::new(),
            followers_count: 0,
            is_verified: false,
            is_live: is_live && master_m3u8.is_some(),
            needs_auth: false,
            title,
            viewers,
            avatar_url: thumbnail_url.clone(),
            thumbnail_url,
            master_m3u8,
            qualities,
        })
    }
}
