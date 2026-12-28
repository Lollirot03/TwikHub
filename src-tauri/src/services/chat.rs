use crate::platforms::twitch::post_gql_curl_raw;
use anyhow::Result;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub offset_seconds: f64,
    pub author: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HypeMoment {
    pub start_seconds: f64,
    pub end_seconds: f64,
    pub message_count: usize,
    pub top_emotes: Vec<String>,
    pub intensity_score: f64,
}

pub struct ChatEngine {
    client: reqwest::Client,
}

impl ChatEngine {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
            .connect_timeout(std::time::Duration::from_secs(4))
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .unwrap_or_default();
        Self { client }
    }

    /// Fetches chat comments for a Twitch VOD via GQL with cursor pagination
    pub async fn fetch_twitch_vod_chat(&self, vod_id: &str, limit: usize) -> Result<Vec<ChatMessage>> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        let query = r#"
            query($videoID: ID!, $cursor: String) {
              video(id: $videoID) {
                comments(after: $cursor) {
                  pageInfo {
                    hasNextPage
                  }
                  edges {
                    cursor
                    node {
                      commenter {
                        displayName
                      }
                      contentOffsetSeconds
                      message {
                        fragments {
                          text
                        }
                      }
                    }
                  }
                }
              }
            }
        "#;

        let clean_vod_id = vod_id.trim().trim_start_matches('v');
        let mut messages = Vec::new();
        let mut cursor: Option<String> = None;
        let max_pages = limit.div_ceil(20).clamp(1, 200);

        let mut hdrs = HeaderMap::new();
        hdrs.insert(
            HeaderName::from_static("client-id"),
            HeaderValue::from_static("kimne78kx3ncx6brgo4mv6wki5h1ko"),
        );

        for _ in 0..max_pages {
            let mut variables = serde_json::json!({ "videoID": clean_vod_id });
            if let Some(ref c) = cursor {
                variables["cursor"] = serde_json::json!(c);
            }
            let payload = serde_json::json!({
                "query": query,
                "variables": variables
            });

            let resp = match post_gql_curl_raw(&payload, &hdrs).await {
                Ok(json) if json.get("data").and_then(|d| d.get("video")).is_some() => json,
                _ => {
                    self.client
                        .post("https://gql.twitch.tv/gql")
                        .headers(hdrs.clone())
                        .json(&payload)
                        .send()
                        .await?
                        .json::<serde_json::Value>()
                        .await?
                }
            };

            let comments = &resp["data"]["video"]["comments"];
            let empty = Vec::new();
            let edges = comments["edges"].as_array().unwrap_or(&empty);
            if edges.is_empty() {
                break;
            }

            let mut last_cursor: Option<String> = None;
            for edge in edges {
                if let Some(c) = edge["cursor"].as_str() {
                    if !c.is_empty() {
                        last_cursor = Some(c.to_string());
                    }
                }
                if messages.len() >= limit {
                    break;
                }
                let node = &edge["node"];
                let author = node["commenter"]["displayName"].as_str().unwrap_or("anon").to_string();
                let offset_seconds = node["contentOffsetSeconds"].as_f64().unwrap_or(0.0);

                let mut text = String::new();
                if let Some(fragments) = node["message"]["fragments"].as_array() {
                    for frag in fragments {
                        if let Some(t) = frag["text"].as_str() {
                            text.push_str(t);
                        }
                    }
                }

                messages.push(ChatMessage {
                    offset_seconds,
                    author,
                    message: text,
                });
            }

            let has_next_page = comments["pageInfo"]["hasNextPage"].as_bool().unwrap_or(false);
            if messages.len() >= limit || !has_next_page || last_cursor.is_none() || last_cursor == cursor {
                break;
            }
            cursor = last_cursor;
        }

        Ok(messages)
    }

    /// Formats chat messages as an SRT subtitle file
    pub fn export_to_srt(messages: &[ChatMessage]) -> String {
        let mut srt = String::new();
        for (i, msg) in messages.iter().enumerate() {
            let start = format_srt_time(msg.offset_seconds);
            let end = format_srt_time(msg.offset_seconds + 3.0);
            srt.push_str(&format!("{}\n{} --> {}\n{}: {}\n\n", i + 1, start, end, msg.author, msg.message));
        }
        srt
    }

    /// High-speed Hype Analyzer: detects spikes in chat velocity and emotivity
    pub fn analyze_hype(messages: &[ChatMessage]) -> Vec<HypeMoment> {
        if messages.is_empty() {
            return Vec::new();
        }

        // Group into 15-second windows
        let mut buckets: HashMap<usize, Vec<&ChatMessage>> = HashMap::new();
        for msg in messages {
            let bucket_idx = (msg.offset_seconds / 15.0) as usize;
            buckets.entry(bucket_idx).or_default().push(msg);
        }

        let mut moments = Vec::new();
        let hype_keywords = ["kekw", "lul", "jaja", "omg", "pog", "clip", "gg", "wtf", "rip", "xdd"];

        for (bucket_idx, msgs) in buckets {
            let count = msgs.len();
            if count < 5 {
                continue;
            }

            let mut keyword_hits = 0;
            for m in &msgs {
                let lower = m.message.to_lowercase();
                for kw in &hype_keywords {
                    if lower.contains(kw) {
                        keyword_hits += 1;
                    }
                }
            }

            let score = (count as f64) * 1.0 + (keyword_hits as f64) * 2.5;
            let start_sec = (bucket_idx as f64) * 15.0;
            let end_sec = start_sec + 15.0;

            moments.push(HypeMoment {
                start_seconds: start_sec,
                end_seconds: end_sec,
                message_count: count,
                top_emotes: vec!["🔥 Hype".to_string(), format!("{} msgs/15s", count)],
                intensity_score: score,
            });
        }

        moments.sort_by(|a, b| b.intensity_score.total_cmp(&a.intensity_score));
        moments.truncate(10);
        moments
    }

    /// Saves any remote thumbnail image directly to disk
    pub async fn save_thumbnail(image_url: &str, output_path: &str) -> Result<()> {
        static THUMB_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
        let client = THUMB_CLIENT.get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(std::time::Duration::from_secs(5))
                .timeout(std::time::Duration::from_secs(20))
                .build()
                .unwrap_or_default()
        });
        let resp = client.get(image_url).send().await?.error_for_status()?;
        let bytes = resp.bytes().await?;
        tokio::fs::write(output_path, &bytes).await?;
        Ok(())
    }
}

impl Default for ChatEngine {
    fn default() -> Self {
        Self::new()
    }
}

fn format_srt_time(seconds: f64) -> String {
    let secs = seconds.max(0.0);
    let h = (secs / 3600.0) as u64;
    let m = ((secs % 3600.0) / 60.0) as u64;
    let s = (secs % 60.0) as u64;
    let ms = ((secs - secs.floor()) * 1000.0) as u64;
    format!("{:02}:{:02}:{:02},{:03}", h, m, s, ms)
}
