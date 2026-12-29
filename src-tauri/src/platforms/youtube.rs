use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct YouTubeRssVideo {
    pub video_id: String,
    pub title: String,
    pub url: String,
    pub thumbnail_url: String,
    pub channel_name: String,
    pub published_at: String,
}

fn unescape_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

/// Extracts a `UC...` channel ID directly if the user provided an ID or `/channel/UC...` URL.
pub fn extract_direct_channel_id(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.starts_with("UC")
        && trimmed.len() >= 22
        && trimmed.len() <= 30
        && trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Some(trimmed.to_string());
    }
    static RE_URL_CHANNEL: OnceLock<Regex> = OnceLock::new();
    let re = RE_URL_CHANNEL.get_or_init(|| {
        Regex::new(r"(?i)youtube\.com/channel/(UC[a-zA-Z0-9_-]{20,28})").unwrap()
    });
    re.captures(trimmed)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

/// Normalizes a user-supplied YouTube handle/URL into an HTTPS channel URL for resolution.
pub fn normalize_youtube_channel_url(input: &str) -> String {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed.to_string();
    }
    if trimmed.starts_with("youtube.com/") || trimmed.starts_with("www.youtube.com/") {
        return format!("https://{}", trimmed);
    }
    let handle = trimmed.trim_start_matches('@');
    format!("https://www.youtube.com/@{}", handle)
}

/// Extracts `UC...` channel ID from YouTube channel HTML.
pub fn extract_channel_id_from_html(html: &str) -> Option<String> {
    static RE_JSON_ID: OnceLock<Regex> = OnceLock::new();
    let re_json = RE_JSON_ID.get_or_init(|| {
        Regex::new(r#"(?:"channelId"|"externalId"|itemprop="identifier"\s+content=)\s*:?\s*"(UC[a-zA-Z0-9_-]{20,28})""#)
            .unwrap()
    });
    if let Some(id) = re_json
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
    {
        return Some(id);
    }

    static RE_CANONICAL: OnceLock<Regex> = OnceLock::new();
    let re_canon = RE_CANONICAL.get_or_init(|| {
        Regex::new(r#"https://www\.youtube\.com/channel/(UC[a-zA-Z0-9_-]{20,28})"#).unwrap()
    });
    re_canon
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

/// Resolves a YouTube `@handle`, channel URL, or `UC...` ID to its canonical `UC...` channel ID.
pub async fn resolve_youtube_channel_id(
    client: &reqwest::Client,
    input: &str,
) -> Result<String, String> {
    if let Some(direct) = extract_direct_channel_id(input) {
        return Ok(direct);
    }
    let url = normalize_youtube_channel_url(input);
    let resp = client
        .get(&url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .header("Accept-Language", "en-US,en;q=0.9")
        .header("Cookie", "CONSENT=YES+cb.20210328-17-p0.en+FX+667")
        .send()
        .await
        .map_err(|e| format!("Error consultando canal de YouTube: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("YouTube devolvió estado HTTP {}", resp.status()));
    }
    let html = resp
        .text()
        .await
        .map_err(|e| format!("Error leyendo respuesta de YouTube: {}", e))?;

    extract_channel_id_from_html(&html)
        .ok_or_else(|| format!("No se pudo resolver el channel_id de YouTube para '{}'", input))
}

/// Parses YouTube's public Atom RSS feed (`https://www.youtube.com/feeds/videos.xml?channel_id=...`).
pub fn parse_youtube_rss_xml(xml: &str) -> Vec<YouTubeRssVideo> {
    static RE_ENTRY: OnceLock<Regex> = OnceLock::new();
    static RE_VIDEO_ID: OnceLock<Regex> = OnceLock::new();
    static RE_TITLE: OnceLock<Regex> = OnceLock::new();
    static RE_PUBLISHED: OnceLock<Regex> = OnceLock::new();
    static RE_AUTHOR: OnceLock<Regex> = OnceLock::new();
    static RE_THUMB: OnceLock<Regex> = OnceLock::new();

    let re_entry = RE_ENTRY.get_or_init(|| Regex::new(r"(?s)<entry>(.*?)</entry>").unwrap());
    let re_vid = RE_VIDEO_ID.get_or_init(|| Regex::new(r"<yt:videoId>([^<]+)</yt:videoId>").unwrap());
    let re_title = RE_TITLE.get_or_init(|| Regex::new(r"(?s)<title>(.*?)</title>").unwrap());
    let re_pub = RE_PUBLISHED.get_or_init(|| Regex::new(r"<published>([^<]+)</published>").unwrap());
    let re_author = RE_AUTHOR.get_or_init(|| Regex::new(r"(?s)<author>\s*<name>(.*?)</name>").unwrap());
    let re_thumb = RE_THUMB.get_or_init(|| Regex::new(r#"<media:thumbnail[^>]+url="([^"]+)""#).unwrap());

    let feed_author = re_author
        .captures(xml)
        .and_then(|c| c.get(1))
        .map(|m| unescape_xml_entities(m.as_str().trim()))
        .unwrap_or_default();

    let mut videos = Vec::new();
    for cap in re_entry.captures_iter(xml) {
        let block = &cap[1];
        let Some(video_id) = re_vid
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim().to_string())
        else {
            continue;
        };
        if video_id.is_empty() {
            continue;
        }
        let title = re_title
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| unescape_xml_entities(m.as_str().trim()))
            .unwrap_or_else(|| format!("YouTube {}", video_id));
        let published_at = re_pub
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim().to_string())
            .unwrap_or_default();
        let channel_name = re_author
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| unescape_xml_entities(m.as_str().trim()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| feed_author.clone());
        let thumbnail_url = re_thumb
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| unescape_xml_entities(m.as_str().trim()))
            .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", video_id));

        videos.push(YouTubeRssVideo {
            url: format!("https://www.youtube.com/watch?v={}", video_id),
            video_id,
            title,
            thumbnail_url,
            channel_name,
            published_at,
        });
    }
    videos
}

/// Fetches the latest videos from a YouTube channel's public Atom RSS feed.
pub async fn fetch_youtube_rss(
    client: &reqwest::Client,
    channel_id: &str,
) -> Result<Vec<YouTubeRssVideo>, String> {
    let rss_url = format!(
        "https://www.youtube.com/feeds/videos.xml?channel_id={}",
        urlencoding::encode(channel_id)
    );
    let resp = client
        .get(&rss_url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .send()
        .await
        .map_err(|e| format!("Error leyendo RSS de YouTube: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("RSS de YouTube devolvió HTTP {}", resp.status()));
    }
    let xml = resp
        .text()
        .await
        .map_err(|e| format!("Error leyendo XML de YouTube: {}", e))?;

    Ok(parse_youtube_rss_xml(&xml))
}

/// Extracts video duration in seconds from a YouTube watch page HTML.
pub fn extract_video_duration_secs_from_html(html: &str) -> Option<u64> {
    static RE_LEN: OnceLock<Regex> = OnceLock::new();
    let re_len = RE_LEN.get_or_init(|| Regex::new(r#""lengthSeconds"\s*:\s*"(\d+)""#).unwrap());
    if let Some(secs) = re_len
        .captures(html)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<u64>().ok())
    {
        return Some(secs);
    }

    static RE_MS: OnceLock<Regex> = OnceLock::new();
    let re_ms = RE_MS.get_or_init(|| Regex::new(r#""approxDurationMs"\s*:\s*"(\d+)""#).unwrap());
    re_ms
        .captures(html)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<u64>().ok())
        .map(|ms| ms / 1000)
}

/// Fetches a YouTube video's duration in seconds using a lightweight HTTP GET (no yt-dlp spawned).
pub async fn fetch_youtube_video_duration_secs(
    client: &reqwest::Client,
    video_id: &str,
) -> Option<u64> {
    let url = format!("https://www.youtube.com/watch?v={}", urlencoding::encode(video_id));
    let resp = client
        .get(&url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .header("Accept-Language", "en-US,en;q=0.9")
        .header("Cookie", "CONSENT=YES+cb.20210328-17-p0.en+FX+667")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let html = resp.text().await.ok()?;
    extract_video_duration_secs_from_html(&html)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_direct_channel_id_and_urls() {
        assert_eq!(
            extract_direct_channel_id("UC_x5XG1OV2P6uZZ5FSM9Ttw").as_deref(),
            Some("UC_x5XG1OV2P6uZZ5FSM9Ttw")
        );
        assert_eq!(
            extract_direct_channel_id("https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw/videos")
                .as_deref(),
            Some("UC_x5XG1OV2P6uZZ5FSM9Ttw")
        );
        assert_eq!(extract_direct_channel_id("@SunnyASMR"), None);
    }

    #[test]
    fn parses_youtube_atom_rss_entries() {
        let sample = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Sunny ASMR</title>
  <entry>
    <yt:videoId>abc123XYZ01</yt:videoId>
    <title>ASMR &amp; Chill &quot;Night&quot;</title>
    <author><name>Sunny ASMR</name></author>
    <published>2026-12-28T10:00:00+00:00</published>
    <media:group>
      <media:thumbnail url="https://i4.ytimg.com/vi/abc123XYZ01/hqdefault.jpg" width="480" height="360"/>
    </media:group>
  </entry>
</feed>"#;
        let parsed = parse_youtube_rss_xml(sample);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].video_id, "abc123XYZ01");
        assert_eq!(parsed[0].title, "ASMR & Chill \"Night\"");
        assert_eq!(parsed[0].channel_name, "Sunny ASMR");
        assert_eq!(parsed[0].url, "https://www.youtube.com/watch?v=abc123XYZ01");
        assert_eq!(
            parsed[0].thumbnail_url,
            "https://i4.ytimg.com/vi/abc123XYZ01/hqdefault.jpg"
        );
    }

    #[test]
    fn extracts_video_duration_secs_from_html() {
        let html_len = r#"{"videoDetails":{"videoId":"abc","lengthSeconds":"185"}}"#;
        assert_eq!(extract_video_duration_secs_from_html(html_len), Some(185));

        let html_ms = r#"{"approxDurationMs":"125000"}"#;
        assert_eq!(extract_video_duration_secs_from_html(html_ms), Some(125));
    }
}
