use crate::engine::StreamQuality;
use crate::platforms::{
    self, KickChannel, KickClipsResponse, KickVideo, KickVideoDetail, TwitchChannel,
    TwitchClipsResponse, TwitchVod,
};
use crate::services::{
    self, ChatEngine, ChatMessage, HypeMoment,
};
use crate::{
    AppState,
    SavedChannelLiveStatus,
};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn get_twitch_channel(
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
pub async fn get_live_m3u8_links(
    platform: String,
    channel: String,
    state: State<'_, AppState>,
) -> Result<LiveM3u8Links, String> {
    let plat = platform.trim().to_lowercase();
    let clean = channel.trim().trim_start_matches('@').to_string();

    if plat == "tiktok" {
        let tt = state.tiktok.probe_live(&clean).await.map_err(|e| e.to_string())?;
        if !tt.is_live {
            return Err("El usuario de TikTok está offline".to_string());
        }
        let source_m3u8 = tt.qualities.first().map(|q| q.url.clone()).or_else(|| tt.master_m3u8.clone());
        return Ok(LiveM3u8Links {
            platform: "tiktok".to_string(),
            channel: tt.username,
            master_m3u8: tt.master_m3u8,
            source_m3u8,
            dvr_master_m3u8: None,
            dvr_source_m3u8: None,
            dvr_vod_id: None,
            qualities: tt.qualities,
        });
    }

    if plat == "kick" {
        let (ch_res, videos_res) = tokio::join!(
            state.kick.get_channel(&clean),
            state.kick.get_channel_videos(&clean)
        );
        let ch = ch_res.map_err(|e| e.to_string())?;
        if !ch.is_live {
            return Err("El canal de Kick está offline".to_string());
        }
        let master_m3u8 = ch.playback_url.clone();

        let mut dvr_vod_id: Option<String> = None;
        let mut dvr_master_m3u8: Option<String> = None;
        if let Ok(videos) = videos_res {
            if let Some(live_vid) = videos.into_iter().find(|v| v.is_live && v.source_m3u8.is_some()) {
                dvr_vod_id = live_vid.uuid.clone().or_else(|| Some(live_vid.id.to_string()));
                dvr_master_m3u8 = live_vid.source_m3u8.clone();
            }
        }

        let (qualities, dvr_source_m3u8) = tokio::join!(
            async {
                if let Some(ref pb) = master_m3u8 {
                    state.hls.fetch_qualities(pb).await.unwrap_or_default()
                } else {
                    Vec::new()
                }
            },
            async {
                if let Some(ref dm) = dvr_master_m3u8 {
                    if let Ok(dquals) = state.hls.fetch_qualities(dm).await {
                        dquals.first().map(|q| q.url.clone()).or_else(|| Some(dm.clone()))
                    } else {
                        Some(dm.clone())
                    }
                } else {
                    None
                }
            }
        );

        let source_m3u8 = qualities
            .first()
            .map(|q| q.url.clone())
            .or_else(|| master_m3u8.clone());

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
    let (master_res, dvr_vod_res, cloudfront_dvr) = tokio::join!(
        tw.get_stream_m3u8(&clean),
        tw.get_live_archive_vod_id(&clean),
        tw.get_live_cloudfront_dvr_m3u8(&clean)
    );
    let master_m3u8 = master_res.ok();
    let dvr_vod_id = dvr_vod_res.ok().flatten();

    let (qualities, dvr_master_m3u8) = tokio::join!(
        async {
            if let Some(ref m) = master_m3u8 {
                state.hls.fetch_qualities(m).await.unwrap_or_default()
            } else {
                Vec::new()
            }
        },
        async {
            if let Some(ref vid) = dvr_vod_id {
                tw.get_vod_m3u8(vid).await.ok()
            } else {
                None
            }
        }
    );

    let source_m3u8 = qualities
        .first()
        .map(|q| q.url.clone())
        .or_else(|| master_m3u8.clone());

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
        dvr_source_m3u8 = cloudfront_dvr;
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
pub async fn get_twitch_qualities(
    login: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let tw = state.twitch.lock().clone();
    let m3u8_url = tw.get_stream_m3u8(&login).await.map_err(|e| e.to_string())?;
    state.hls.fetch_qualities(&m3u8_url).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_twitch_channel_videos(
    login: String,
    limit: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<TwitchVod>, String> {
    let tw = state.twitch.lock().clone();
    tw.get_channel_videos(&login, limit.unwrap_or(24)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_twitch_channel_clips(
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
pub async fn get_twitch_vod_info(
    vod_id: String,
    state: State<'_, AppState>,
) -> Result<platforms::TwitchVodDetail, String> {
    let tw = state.twitch.lock().clone();
    tw.get_vod_info(&vod_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_twitch_vod_qualities(
    vod_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let tw = state.twitch.lock().clone();
    let m3u8_url = tw.get_vod_m3u8(&vod_id).await.map_err(|e| e.to_string())?;
    state.hls.fetch_qualities(&m3u8_url).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_twitch_clip_qualities(
    slug: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let tw = state.twitch.lock().clone();
    tw.get_clip_qualities(&slug).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_twitch_clip_info(
    slug: String,
    state: State<'_, AppState>,
) -> Result<platforms::twitch::TwitchClipDetail, String> {
    let tw = state.twitch.lock().clone();
    tw.get_clip_info(&slug).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_kick_channel(
    slug: String,
    state: State<'_, AppState>,
) -> Result<KickChannel, String> {
    state.kick.get_channel(&slug).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_kick_videos(
    slug: String,
    state: State<'_, AppState>,
) -> Result<Vec<KickVideo>, String> {
    state.kick.get_channel_videos(&slug).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_kick_clips(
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
pub async fn get_kick_qualities(
    slug: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let channel = state.kick.get_channel(&slug).await.map_err(|e| e.to_string())?;
    let playback_url = channel.playback_url.ok_or_else(|| "El canal de Kick está offline".to_string())?;
    state.hls.fetch_qualities(&playback_url).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_kick_video_info(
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
pub async fn get_kick_clip_info(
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
pub async fn get_kick_video_qualities(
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

#[tauri::command]
pub async fn get_twitch_vod_chat(
    vod_id: String,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<ChatMessage>, String> {
    state
        .chat
        .fetch_twitch_vod_chat(&vod_id, limit.unwrap_or(5000).clamp(100, 12000))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn analyze_chat_hype(messages: Vec<ChatMessage>) -> Vec<HypeMoment> {
    ChatEngine::analyze_hype(&messages)
}

#[tauri::command]
pub async fn export_chat_srt(
    messages: Vec<ChatMessage>,
    output_path: String,
) -> Result<(), String> {
    let srt = ChatEngine::export_to_srt(&messages);
    tokio::fs::write(&output_path, srt).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_tiktok_channel(
    username: String,
    state: State<'_, AppState>,
) -> Result<crate::platforms::TikTokLiveStatus, String> {
    state.tiktok.probe_live(&username).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_tiktok_qualities(
    username: String,
    state: State<'_, AppState>,
) -> Result<Vec<StreamQuality>, String> {
    let status = state.tiktok.probe_live(&username).await.map_err(|e| e.to_string())?;
    Ok(status.qualities)
}

#[tauri::command]
pub async fn check_saved_channels_status(
    channels: Vec<services::SavedChannel>,
    state: State<'_, AppState>,
) -> Result<Vec<SavedChannelLiveStatus>, String> {
    let tw = state.twitch.lock().clone();
    let kick = state.kick.clone();
    let tiktok = state.tiktok.clone();

    let twitch_logins: Vec<String> = channels
        .iter()
        .filter(|c| c.platform.eq_ignore_ascii_case("twitch"))
        .map(|c| c.name.trim().trim_start_matches('@').to_lowercase())
        .filter(|n| !n.is_empty())
        .collect();

    let semaphore = Arc::new(tokio::sync::Semaphore::new(6));
    let tiktok_semaphore = Arc::new(tokio::sync::Semaphore::new(2));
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
            if ch.platform.eq_ignore_ascii_case("kick") {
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

    let tiktok_fut = async {
        let mut tt_handles = Vec::new();
        for (idx, ch) in channels.iter().enumerate() {
            if ch.platform.eq_ignore_ascii_case("tiktok") {
                let sem = tiktok_semaphore.clone();
                let tt_c = tiktok.clone();
                let uname = ch.name.clone();
                tt_handles.push(tokio::spawn(async move {
                    let _permit = sem.acquire_owned().await;
                    let info = tt_c.probe_live(&uname).await.ok();
                    (idx, info)
                }));
            }
        }
        let mut tt_map = std::collections::HashMap::new();
        for handle in tt_handles {
            if let Ok((idx, Some(info))) = handle.await {
                tt_map.insert(idx, info);
            }
        }
        tt_map
    };

    let (twitch_map, kick_map, tiktok_map) = tokio::join!(twitch_fut, kick_fut, tiktok_fut);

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
        } else if ch.platform.eq_ignore_ascii_case("tiktok") {
            if let Some(info) = tiktok_map.get(&idx) {
                status.is_live = info.is_live;
                if !info.display_name.is_empty() {
                    status.display_name = info.display_name.clone();
                }
                if let Some(ref av) = info.avatar_url {
                    if !av.is_empty() {
                        status.avatar_url = av.clone();
                    }
                }
                status.title = if info.is_live {
                    if info.title.is_empty() {
                        format!("TikTok Live @{}", info.username)
                    } else {
                        info.title.clone()
                    }
                } else {
                    String::new()
                };
                status.game_name = "TikTok Live".to_string();
                status.viewer_count = info.viewers;
                status.followers_count = info.followers_count;
                status.live_thumbnail = info
                    .thumbnail_url
                    .clone()
                    .or_else(|| info.avatar_url.clone())
                    .unwrap_or_else(|| ch.avatar_url.clone());
                status.banner_url = info
                    .avatar_url
                    .clone()
                    .unwrap_or_else(|| ch.avatar_url.clone());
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

