use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

use crate::engine::{DynamicRateLimiter, HlsDownloadOptions, HlsDownloader, StreamQuality};
use crate::platforms::{KickClient, TikTokClient, TwitchClient};
use crate::services::{FileNameGenerator, NotificationCategory, NotificationService, StorageManager, WindowsNotificationRequest};

static WHISPER_SEMAPHORE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

async fn run_with_whisper_slot<F, Fut, T>(
    sem: &tokio::sync::Semaphore,
    label: &str,
    timeout_dur: Duration,
    task: F,
) -> std::result::Result<T, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = std::result::Result<T, String>>,
{
    let _permit = match sem.try_acquire() {
        Ok(permit) => permit,
        Err(_) => {
            eprintln!("[Daemon] Whisper en espera de turno para: {}", label);
            sem.acquire()
                .await
                .map_err(|_| "Semáforo de Whisper cerrado".to_string())?
        }
    };

    match tokio::time::timeout(timeout_dur, task()).await {
        Ok(res) => res,
        Err(_) => {
            eprintln!(
                "[Daemon] Whisper expiró tras {}s para: {}",
                timeout_dur.as_secs(),
                label
            );
            Err(format!("Timeout de Whisper ({}s)", timeout_dur.as_secs()))
        }
    }
}

pub fn organize_recording_by_category(path: &str, category: &str) -> String {
    let trimmed_cat = category.trim();
    if trimmed_cat.is_empty() {
        return path.to_string();
    }
    let safe_cat: String = trimmed_cat
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == ' ' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cat_dir_name = safe_cat.trim();
    if cat_dir_name.is_empty() {
        return path.to_string();
    }
    let src_p = std::path::Path::new(path);
    let Some(parent) = src_p.parent() else {
        return path.to_string();
    };
    let Some(fname) = src_p.file_name() else {
        return path.to_string();
    };
    let dest_dir = parent.join(cat_dir_name);
    if std::fs::create_dir_all(&dest_dir).is_err() {
        return path.to_string();
    }
    let dest_p = FileNameGenerator::resolve_unique_path(&dest_dir.join(fname));
    if std::fs::rename(src_p, &dest_p).is_ok() {
        dest_p.to_string_lossy().to_string()
    } else {
        path.to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchTarget {
    pub id: String,
    pub platform: String, // "twitch" | "kick"
    pub channel: String,
    pub enabled: bool,
    pub quality: String, // "source" | "720p" | "audio_only"
    pub category_filter: Option<String>,
    pub title_regex: Option<String>,
    #[serde(default)]
    pub exclude_title_regex: Option<String>,
    pub discord_webhook: Option<String>,
    pub is_recording: bool,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub ad_handling: Option<String>, // "global" | "skip" | "keep"
    #[serde(default)]
    pub use_filename_template: bool,
    #[serde(default)]
    pub filename_template: Option<String>,
    #[serde(default)]
    pub last_checked: Option<String>,
    #[serde(default)]
    pub last_status: Option<String>,
    #[serde(default)]
    pub stream_title: Option<String>,
    #[serde(default)]
    pub stream_category: Option<String>,
    #[serde(default)]
    pub viewer_count: Option<u64>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub output_format: Option<String>, // "global" | "mp4" | "mov" | "mov_pcm" | "mkv" | "ts"
    #[serde(default)]
    pub stable_sync: Option<bool>,
    #[serde(default)]
    pub record_mode: Option<String>, // "live" | "dvr_from_start" | "notify_only"
    #[serde(default)]
    pub auto_organize_by_category: Option<bool>,
    #[serde(default)]
    pub auto_transcribe_srt: Option<bool>,
    #[serde(default)]
    pub auto_compress_preset: Option<String>,
    #[serde(default)]
    pub youtube_seen_ids: Vec<String>,
    #[serde(default)]
    pub min_duration_secs: Option<u64>,
    #[serde(default)]
    pub group_tag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaemonAutoCompressEvent {
    pub file_path: String,
    pub title: String,
    pub preset: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveM3u8DetectedEvent {
    pub target_id: String,
    pub platform: String,
    pub channel: String,
    pub title: String,
    pub category: String,
    pub detected_at: String,
    pub mode: String,
    pub master_m3u8: Option<String>,
    pub source_m3u8: Option<String>,
    pub dvr_master_m3u8: Option<String>,
    pub dvr_source_m3u8: Option<String>,
    pub dvr_vod_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaemonRecordingProgressEvent {
    pub target_id: String,
    pub downloaded_bytes: u64,
    pub speed_mbps: f64,
    pub downloaded_segments: usize,
    pub total_segments: usize,
    pub downloaded_seconds: f64,
    pub status: String,
}

#[derive(Clone)]
struct RecordingControls {
    cancel_token: Arc<AtomicBool>,
    stop_and_save_token: Arc<AtomicBool>,
    channel_key: String,
}

#[derive(Clone)]
struct FinishedRecordingGuard {
    finished_at: std::time::Instant,
    dvr_vod_id: Option<String>,
}

pub struct DaemonManager {
    targets: Arc<Mutex<Vec<WatchTarget>>>,
    is_running: Arc<AtomicBool>,
    twitch: Arc<parking_lot::Mutex<TwitchClient>>,
    kick: Arc<KickClient>,
    tiktok: Arc<TikTokClient>,
    hls: Arc<HlsDownloader>,
    storage: Arc<StorageManager>,
    notifications: Arc<NotificationService>,
    app_handle: Arc<Mutex<Option<AppHandle>>>,
    default_save_dir: Arc<Mutex<String>>,
    active_limiters: Arc<parking_lot::Mutex<Vec<Arc<DynamicRateLimiter>>>>,
    active_cancellations: Arc<parking_lot::Mutex<HashMap<String, RecordingControls>>>,
    notified_live_targets: Arc<parking_lot::Mutex<std::collections::HashSet<String>>>,
    check_lock: Arc<Mutex<()>>,
    recent_finished_recordings: Arc<parking_lot::Mutex<HashMap<String, FinishedRecordingGuard>>>,
    youtube_channel_ids: Arc<parking_lot::Mutex<HashMap<String, String>>>,
    youtube_last_polled: Arc<parking_lot::Mutex<HashMap<String, std::time::Instant>>>,
    youtube_http: reqwest::Client,
    consecutive_failures: Arc<parking_lot::Mutex<HashMap<String, u32>>>,
    tray_paused_rule_ids: Arc<parking_lot::Mutex<Option<Vec<String>>>>,
}

impl DaemonManager {
    pub fn new(
        twitch: Arc<parking_lot::Mutex<TwitchClient>>,
        kick: Arc<KickClient>,
        tiktok: Arc<TikTokClient>,
        hls: Arc<HlsDownloader>,
        storage: Arc<StorageManager>,
        notifications: Arc<NotificationService>,
        mut initial_targets: Vec<WatchTarget>,
        default_save_dir: String,
    ) -> Self {
        // Never restore stale in-progress recording flags across app restarts
        for target in &mut initial_targets {
            target.is_recording = false;
        }
        Self {
            targets: Arc::new(Mutex::new(initial_targets)),
            is_running: Arc::new(AtomicBool::new(true)),
            twitch,
            kick,
            tiktok,
            hls,
            storage,
            notifications,
            app_handle: Arc::new(Mutex::new(None)),
            default_save_dir: Arc::new(Mutex::new(default_save_dir)),
            active_limiters: Arc::new(parking_lot::Mutex::new(Vec::new())),
            active_cancellations: Arc::new(parking_lot::Mutex::new(HashMap::new())),
            notified_live_targets: Arc::new(parking_lot::Mutex::new(std::collections::HashSet::new())),
            check_lock: Arc::new(Mutex::new(())),
            recent_finished_recordings: Arc::new(parking_lot::Mutex::new(HashMap::new())),
            youtube_channel_ids: Arc::new(parking_lot::Mutex::new(HashMap::new())),
            youtube_last_polled: Arc::new(parking_lot::Mutex::new(HashMap::new())),
            youtube_http: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(12))
                .build()
                .unwrap_or_default(),
            consecutive_failures: Arc::new(parking_lot::Mutex::new(HashMap::new())),
            tray_paused_rule_ids: Arc::new(parking_lot::Mutex::new(None)),
        }
    }

    pub async fn set_all_enabled(&self, enabled: bool) -> Vec<WatchTarget> {
        if !enabled {
            let active_ctrls: Vec<_> = self.active_cancellations.lock().values().cloned().collect();
            for ctrl in active_ctrls {
                ctrl.stop_and_save_token.store(true, Ordering::Relaxed);
            }
        }
        let mut t = self.targets.lock().await;
        if !enabled {
            let previously_enabled: Vec<String> = t
                .iter()
                .filter(|target| target.enabled)
                .map(|target| target.id.clone())
                .collect();
            *self.tray_paused_rule_ids.lock() = Some(previously_enabled);
            for target in t.iter_mut() {
                if target.enabled {
                    target.enabled = false;
                    target.last_status = Some("⚪ Pausado desde la bandeja".to_string());
                }
            }
        } else {
            let saved_ids = self.tray_paused_rule_ids.lock().take();
            for target in t.iter_mut() {
                let should_enable = match saved_ids {
                    Some(ref ids) => ids.contains(&target.id),
                    None => true,
                };
                if should_enable {
                    target.enabled = true;
                    target.last_status = Some("🔄 Vigilancia reanudada...".to_string());
                }
            }
        }
        t.clone()
    }

    pub fn reset_youtube_poll_cooldowns(&self) {
        self.youtube_last_polled.lock().clear();
    }

    pub fn update_global_speed_limit(&self, limit_mb_s: Option<f64>) {
        let limiters = self.active_limiters.lock();
        for lim in limiters.iter() {
            lim.set_limit_mb_s(limit_mb_s);
        }
    }

    pub async fn set_save_dir(&self, dir: String) {
        let mut d = self.default_save_dir.lock().await;
        *d = dir;
    }

    pub async fn get_save_dir(&self) -> String {
        self.default_save_dir.lock().await.clone()
    }

    fn channel_key(platform: &str, channel: &str) -> String {
        format!(
            "{}:{}",
            platform.trim().to_lowercase(),
            channel.trim().trim_start_matches('@').to_lowercase()
        )
    }

    pub async fn replace_targets(&self, mut new_targets: Vec<WatchTarget>) {
        {
            let active = self.active_cancellations.lock();
            for target in &mut new_targets {
                target.is_recording = active.contains_key(&target.id);
            }
        }
        let mut t = self.targets.lock().await;
        *t = new_targets;
    }

    pub async fn set_app_handle(&self, handle: AppHandle) {
        let mut h = self.app_handle.lock().await;
        *h = Some(handle);
    }

    pub async fn set_targets(&self, new_targets: Vec<WatchTarget>) {
        let mut t = self.targets.lock().await;
        *t = new_targets;
    }

    pub async fn add_target(&self, target: WatchTarget) {
        let mut t = self.targets.lock().await;
        t.push(target);
    }

    pub async fn reorder_targets(&self, ordered_ids: &[String]) -> Vec<WatchTarget> {
        let mut t = self.targets.lock().await;
        let mut remaining: Vec<WatchTarget> = std::mem::take(&mut *t);
        let mut reordered = Vec::with_capacity(remaining.len());
        for id in ordered_ids {
            if let Some(pos) = remaining.iter().position(|item| &item.id == id) {
                reordered.push(remaining.remove(pos));
            }
        }
        reordered.extend(remaining);
        *t = reordered.clone();
        reordered
    }

    pub async fn update_target(&self, updated: WatchTarget) -> bool {
        let mut should_cancel = false;
        let found = {
            let mut t = self.targets.lock().await;
            if let Some(existing) = t.iter_mut().find(|i| i.id == updated.id) {
                let channel_changed = existing.channel != updated.channel || existing.platform != updated.platform;
                if !updated.enabled || channel_changed {
                    should_cancel = true;
                }
                existing.platform = updated.platform;
                existing.channel = updated.channel;
                existing.quality = updated.quality;
                existing.category_filter = updated.category_filter;
                existing.title_regex = updated.title_regex;
                existing.exclude_title_regex = updated.exclude_title_regex;
                existing.discord_webhook = updated.discord_webhook;
                existing.output_dir = updated.output_dir;
                existing.ad_handling = updated.ad_handling;
                existing.use_filename_template = updated.use_filename_template;
                existing.filename_template = updated.filename_template;
                existing.output_format = updated.output_format;
                existing.stable_sync = updated.stable_sync;
                existing.record_mode = updated.record_mode;
                existing.auto_organize_by_category = updated.auto_organize_by_category;
                existing.auto_transcribe_srt = updated.auto_transcribe_srt;
                existing.auto_compress_preset = updated.auto_compress_preset;
                existing.min_duration_secs = updated.min_duration_secs;
                existing.group_tag = updated.group_tag;
                existing.enabled = updated.enabled;
                if channel_changed {
                    existing.thumbnail_url = None;
                    existing.avatar_url = None;
                    existing.stream_title = None;
                    existing.stream_category = None;
                    existing.viewer_count = None;
                    existing.last_status = Some("🔄 Canal actualizado, esperando comprobación...".to_string());
                }
                true
            } else {
                false
            }
        };
        if should_cancel {
            if let Some(ctrl) = self.active_cancellations.lock().remove(&updated.id) {
                ctrl.stop_and_save_token.store(true, Ordering::Relaxed);
            }
        }
        found
    }

    pub async fn remove_target(&self, id: &str) {
        if let Some(ctrl) = self.active_cancellations.lock().remove(id) {
            ctrl.stop_and_save_token.store(true, Ordering::Relaxed);
        }
        let mut t = self.targets.lock().await;
        t.retain(|item| item.id != id);
    }

    pub async fn toggle_target(&self, id: &str, enabled: bool) {
        if !enabled {
            if let Some(ctrl) = self.active_cancellations.lock().get(id).cloned() {
                ctrl.stop_and_save_token.store(true, Ordering::Relaxed);
            }
        }
        let mut t = self.targets.lock().await;
        if let Some(target) = t.iter_mut().find(|i| i.id == id) {
            target.enabled = enabled;
            if !enabled {
                target.last_status = Some("⚪ Pausado por el usuario".to_string());
            }
        }
    }

    pub async fn stop_and_save_target(&self, id: &str) -> bool {
        let triggered = if let Some(ctrl) = self.active_cancellations.lock().get(id).cloned() {
            ctrl.stop_and_save_token.store(true, Ordering::Relaxed);
            true
        } else {
            false
        };
        if triggered {
            let mut t = self.targets.lock().await;
            if let Some(target) = t.iter_mut().find(|i| i.id == id) {
                target.last_status = Some("⏹ Finalizando y guardando grabación...".to_string());
            }
        }
        triggered
    }

    /// Cancels an active recording immediately without saving/remuxing the partial file,
    /// and pauses the surveillance rule so the radar does not immediately re-record it.
    pub async fn cancel_recording_target(&self, id: &str) -> bool {
        let triggered = if let Some(ctrl) = self.active_cancellations.lock().get(id).cloned() {
            ctrl.cancel_token.store(true, Ordering::Relaxed);
            true
        } else {
            false
        };
        if triggered {
            let mut t = self.targets.lock().await;
            if let Some(target) = t.iter_mut().find(|i| i.id == id) {
                target.enabled = false;
                target.is_recording = false;
                target.last_status = Some("✕ Grabación cancelada • Regla pausada".to_string());
            }
        }
        triggered
    }

    pub async fn get_targets(&self) -> Vec<WatchTarget> {
        self.targets.lock().await.clone()
    }

    pub fn has_active_recordings(&self) -> bool {
        !self.active_cancellations.lock().is_empty()
    }

    /// Signals all active daemon recordings to stop cleanly and save, blocks new recordings,
    /// and waits up to `timeout_secs` for FFmpeg/HLS pipelines to finalize before process exit.
    pub async fn stop_all_recordings_gracefully(&self, timeout_secs: u64) {
        self.is_running.store(false, Ordering::SeqCst);
        let has_active = {
            let map = self.active_cancellations.lock();
            if map.is_empty() {
                false
            } else {
                for ctrl in map.values() {
                    ctrl.stop_and_save_token.store(true, Ordering::SeqCst);
                }
                true
            }
        };
        if !has_active {
            return;
        }
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(timeout_secs);
        while tokio::time::Instant::now() < deadline {
            if self.active_cancellations.lock().is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
    }

    /// Sends rich embeds to Discord Webhooks with bounded timeout
    pub async fn send_discord_notification(
        webhook_url: &str,
        title: &str,
        description: &str,
        color: u32,
    ) {
        static DISCORD_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
        let client = DISCORD_CLIENT.get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(8))
                .build()
                .unwrap_or_default()
        });
        let payload = serde_json::json!({
            "embeds": [{
                "title": title,
                "description": description,
                "color": color,
                "footer": { "text": "TwikHub 24/7 Daemon • Motor Rust" },
                "timestamp": chrono::Utc::now().to_rfc3339()
            }]
        });

        let _ = client.post(webhook_url).json(&payload).send().await;
    }

    /// Spawns recording for a live stream target
    #[allow(clippy::too_many_arguments)]
    async fn spawn_recording(
        &self,
        target: WatchTarget,
        title: String,
        category: String,
        m3u8: String,
        dvr_vod_id: Option<String>,
        avatar_url: Option<String>,
        thumb_url: Option<String>,
        default_save_dir: &str,
    ) {
        if target.platform == "youtube" {
            self.spawn_youtube_download(
                target,
                title,
                category,
                m3u8,
                avatar_url,
                thumb_url,
                None,
                Vec::new(),
                default_save_dir,
            )
            .await;
            return;
        }
        let cancel_token = Arc::new(AtomicBool::new(false));
        let stop_and_save_token = Arc::new(AtomicBool::new(false));
        let ch_key = Self::channel_key(&target.platform, &target.channel);
        {
            let mut active = self.active_cancellations.lock();
            if active.contains_key(&target.id)
                || active.values().any(|ctrl| ctrl.channel_key == ch_key)
            {
                return;
            }
            // Al pausar o eliminar un canal en plena grabación, detenemos limpiamente guardando lo ya descargado.
            // Al cancelar explícitamente, abortamos sin guardar y pausamos la regla.
            active.insert(
                target.id.clone(),
                RecordingControls {
                    cancel_token: cancel_token.clone(),
                    stop_and_save_token: stop_and_save_token.clone(),
                    channel_key: ch_key,
                },
            );
        }
        if let Some(ref wh) = target.discord_webhook {
            let wh_url = wh.clone();
            let desc = format!(
                "🔴 **{}** ha iniciado directo!\n**Título:** {}\n**Categoría:** {}\n*Iniciando grabación automática...*",
                target.channel, title, category
            );
            tokio::spawn(async move {
                Self::send_discord_notification(&wh_url, "Grabación Automática Iniciada", &desc, 0xef4444).await;
            });
        }

        {
            let notif = self.notifications.clone();
            let cfg = self.storage.load_config();
            let ch_disp = target.channel.clone();
            let t_disp = if title.is_empty() { "Transmisión en directo".to_string() } else { title.clone() };
            let c_disp = if category.is_empty() { "Directo".to_string() } else { format!("🎮 {}", category) };
            let av = avatar_url.clone();
            let th = thumb_url.clone();
            tokio::spawn(async move {
                let _ = notif
                    .notify(
                        &cfg,
                        WindowsNotificationRequest {
                            category: NotificationCategory::Daemon,
                            title: format!("🔴 Daemon grabando: {}", ch_disp),
                            body: t_disp,
                            subtext: Some(c_disp),
                            icon_url: av,
                            hero_url: th,
                            force: false,
                        },
                    )
                    .await;
            });
        }

        let cfg = self.storage.load_config();
        let ad_skip = match target.ad_handling.as_deref() {
            Some("skip") => true,
            Some("keep") | Some("alternative") => false,
            _ => cfg.ad_handling != "alternative",
        };
        let is_audio = target.quality.to_lowercase() == "audio_only";
        let resolved_format = match target.output_format.as_deref() {
            Some("global") | None => cfg.default_output_format.clone(),
            Some(other) if !other.trim().is_empty() => other.trim().to_lowercase(),
            _ => cfg.default_output_format.clone(),
        };
        let resolved_stable_sync = target.stable_sync.unwrap_or(cfg.stable_edit_sync);
        let ext = if is_audio {
            "m4a"
        } else {
            match resolved_format.as_str() {
                "mov" | "mov_pcm" | "mov_pcm24" => "mov",
                "mkv" => "mkv",
                "ts" => "ts",
                _ => "mp4",
            }
        };

        let filename = if target.use_filename_template {
            let tmpl = target
                .filename_template
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or(&cfg.filename_template);
            let mut vars = FileNameGenerator::create_date_vars(None);
            vars.insert("channel", target.channel.clone());
            vars.insert(
                "title",
                if title.is_empty() {
                    "Directo".to_string()
                } else {
                    title.clone()
                },
            );
            vars.insert("resolution", target.quality.clone());
            vars.insert("type", "stream".to_string());
            FileNameGenerator::generate(tmpl, &vars, ext)
        } else {
            format!(
                "{}_{}_{}.{}",
                target.channel,
                chrono::Local::now().format("%Y%m%d_%H%M%S"),
                target.quality,
                ext
            )
        };
        let save_dir = target
            .output_dir
            .as_ref()
            .filter(|d| !d.is_empty())
            .map(|s| s.as_str())
            .unwrap_or(default_save_dir);
        let desired_path = std::path::Path::new(save_dir).join(&filename);
        let output_path = FileNameGenerator::resolve_unique_path(&desired_path)
            .to_string_lossy()
            .to_string();
        let cancel_token_c = cancel_token.clone();
        let active_cancellations_c = self.active_cancellations.clone();
        let recent_finished_c = self.recent_finished_recordings.clone();
        let hls_c = self.hls.clone();
        let storage_c = self.storage.clone();
        let notif_c = self.notifications.clone();
        let target_id = target.id.clone();
        let targets_arc = self.targets.clone();
        let webhook_finish = target.discord_webhook.clone();
        let channel_name = target.channel.clone();
        let title_c = title.clone();
        let category_c = category.clone();
        let auto_org_cat = target.auto_organize_by_category.unwrap_or(false);
        let auto_srt = target.auto_transcribe_srt.unwrap_or(false);
        let auto_comp_preset = target.auto_compress_preset.clone().unwrap_or_default();
        let avatar_c = avatar_url;
        let thumb_c = thumb_url;
        let filename_c = filename.clone();
        let app_handle_opt = self.app_handle.lock().await.clone();
        let daemon_limiter = Arc::new(DynamicRateLimiter::new(cfg.speed_limit_mbps));
        {
            self.active_limiters.lock().push(daemon_limiter.clone());
        }
        let active_limiters_c = self.active_limiters.clone();

        // Mark as currently recording
        {
            let mut list = targets_arc.lock().await;
            if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                item.is_recording = true;
                item.last_status = Some("🔴 En directo • Grabando emisión".to_string());
            }
        }
        if let Some(ref app) = app_handle_opt {
            let list = targets_arc.lock().await.clone();
            let _ = app.emit("daemon-targets-updated", &list);
        }

        tokio::spawn(async move {
            let app_prog = app_handle_opt.clone();
            let target_id_prog = target_id.clone();
            let last_prog_emit = std::sync::Mutex::new(
                std::time::Instant::now()
                    .checked_sub(std::time::Duration::from_secs(2))
                    .unwrap_or_else(std::time::Instant::now),
            );
            let dl_res = hls_c
                .download_stream_with_controls(
                    &target_id,
                    &m3u8,
                    &output_path,
                    None,
                    None,
                    ad_skip,
                    is_audio,
                    true, // unmute vods
                    true, // update_track (continuous live tracking)
                    HlsDownloadOptions {
                        output_format: resolved_format,
                        stable_sync: resolved_stable_sync,
                    },
                    daemon_limiter.clone(),
                    cancel_token,
                    stop_and_save_token,
                    move |prog| {
                        if let Some(ref app) = app_prog {
                            let should_emit = if let Ok(mut guard) = last_prog_emit.lock() {
                                if prog.is_finished || guard.elapsed() >= std::time::Duration::from_millis(700) {
                                    *guard = std::time::Instant::now();
                                    true
                                } else {
                                    false
                                }
                            } else {
                                false
                            };
                            if should_emit {
                                let _ = app.emit(
                                    "daemon-recording-progress",
                                    DaemonRecordingProgressEvent {
                                        target_id: target_id_prog.clone(),
                                        downloaded_bytes: prog.downloaded_bytes,
                                        speed_mbps: prog.speed_mbps,
                                        downloaded_segments: prog.downloaded_segments,
                                        total_segments: prog.total_segments,
                                        downloaded_seconds: prog.downloaded_seconds,
                                        status: prog.status.clone(),
                                    },
                                );
                            }
                        }
                    },
                )
                .await;

            {
                let mut limiters = active_limiters_c.lock();
                limiters.retain(|l| !Arc::ptr_eq(l, &daemon_limiter));
                active_cancellations_c.lock().remove(&target_id);
            }

            let was_cancelled = cancel_token_c.load(Ordering::Relaxed);
            let cfg = storage_c.load_config();
            if was_cancelled {
                let mut list = targets_arc.lock().await;
                if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                    item.is_recording = false;
                    item.enabled = false;
                    item.last_status = Some("✕ Grabación cancelada • Regla pausada".to_string());
                }
            } else if let Err(ref e) = dl_res {
                eprintln!("[Daemon] Error grabando canal {} ({}): {}", channel_name, target_id, e);
                let _ = notif_c
                    .notify(
                        &cfg,
                        WindowsNotificationRequest {
                            category: NotificationCategory::Error,
                            title: format!("⚠️ Error en Daemon: {}", channel_name),
                            body: format!("{}", e),
                            subtext: Some("Grabación automática interrumpida".to_string()),
                            icon_url: avatar_c.clone(),
                            hero_url: None,
                            force: false,
                        },
                    )
                    .await;
                let mut list = targets_arc.lock().await;
                if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                    item.is_recording = false;
                    item.last_status = Some("⚠️ Grabación interrumpida • Esperando nuevo directo".to_string());
                }
            } else {
                // Re-read post-processing flags from the live target so edits made while recording take effect
                let (eff_org_cat, eff_auto_srt, eff_comp_preset) = {
                    let list = targets_arc.lock().await;
                    if let Some(item) = list.iter().find(|t| t.id == target_id) {
                        (
                            item.auto_organize_by_category.unwrap_or(auto_org_cat),
                            item.auto_transcribe_srt.unwrap_or(auto_srt),
                            item.auto_compress_preset.clone().unwrap_or_else(|| auto_comp_preset.clone()),
                        )
                    } else {
                        (auto_org_cat, auto_srt, auto_comp_preset.clone())
                    }
                };
                // Move by category FIRST so post-script, notification, Discord, Whisper, and Compressor all receive final_output_path
                let final_output_path = if eff_org_cat && !category_c.trim().is_empty() {
                    organize_recording_by_category(&output_path, &category_c)
                } else {
                    output_path.clone()
                };
                let final_filename = std::path::Path::new(&final_output_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| filename_c.clone());

                if let Some(ref script) = cfg.post_download_script {
                    if !script.trim().is_empty() {
                        crate::run_post_download_script(
                            script,
                            &final_output_path,
                            Some(&title_c),
                            Some(&channel_name),
                            Some("stream"),
                        );
                    }
                }
                let _ = notif_c
                    .notify(
                        &cfg,
                        WindowsNotificationRequest {
                            category: NotificationCategory::Daemon,
                            title: format!("✅ Grabación Daemon finalizada: {}", channel_name),
                            body: if title_c.is_empty() { final_filename.clone() } else { title_c.clone() },
                            subtext: Some(format!("Guardado: {}", final_filename)),
                            icon_url: avatar_c.clone(),
                            hero_url: thumb_c.clone(),
                            force: false,
                        },
                    )
                    .await;

                // Mark finished and arm post-recording cooldown so cached live API responses don't re-trigger
                recent_finished_c.lock().insert(
                    target_id.clone(),
                    FinishedRecordingGuard {
                        finished_at: std::time::Instant::now(),
                        dvr_vod_id: dvr_vod_id.clone(),
                    },
                );
                {
                    let mut list = targets_arc.lock().await;
                    if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                        item.is_recording = false;
                        item.last_status = Some("✅ Emisión finalizada • Esperando nuevo directo".to_string());
                    }
                }

                if let Some(ref wh) = webhook_finish {
                    let desc = format!("✅ Grabación de **{}** finalizada.\nArchivo: `{}`", channel_name, final_output_path);
                    Self::send_discord_notification(wh, "Grabación Finalizada con Éxito", &desc, 0x22c55e).await;
                }

                if eff_auto_srt {
                    let video_for_srt = final_output_path.clone();
                    tokio::spawn(async move {
                        let _ = run_with_whisper_slot(
                            &WHISPER_SEMAPHORE,
                            &video_for_srt,
                            Duration::from_secs(4 * 3600),
                            || async {
                                let py_bin = crate::commands::downloads::find_python_binary().await;
                                let Some(script_path) = crate::commands::downloads::find_script_path("whisper_transcribe.py") else {
                                    return Err("Script whisper_transcribe.py no encontrado".to_string());
                                };
                                let vp = std::path::Path::new(&video_for_srt);
                                let stem = vp.file_stem().and_then(|s| s.to_str()).unwrap_or("stream");
                                let parent = vp.parent().unwrap_or_else(|| std::path::Path::new("."));
                                let out_json = parent.join(format!("{}_auto_subs.json", stem));
                                let out_ass = parent.join(format!("{}_auto_subs.ass", stem));
                                let mut cmd = tokio::process::Command::new(&py_bin);
                                cmd.kill_on_drop(true);
                                #[cfg(windows)]
                                cmd.creation_flags(0x08000000);
                                let script_str = script_path.to_string_lossy().to_string();
                                cmd.args([
                                    script_str.as_str(),
                                    "--video",
                                    &video_for_srt,
                                    "--output-json",
                                    &out_json.to_string_lossy(),
                                    "--output-ass",
                                    &out_ass.to_string_lossy(),
                                    "--model",
                                    "base",
                                ]);
                                cmd.output()
                                    .await
                                    .map(|_| ())
                                    .map_err(|e| format!("Error ejecutando Whisper: {}", e))
                            },
                        )
                        .await;
                    });
                }

                if !eff_comp_preset.trim().is_empty() {
                    if let Some(ref app) = app_handle_opt {
                        let _ = app.emit(
                            "daemon-auto-compress",
                            DaemonAutoCompressEvent {
                                file_path: final_output_path,
                                title: if title_c.is_empty() { final_filename } else { title_c.clone() },
                                preset: eff_comp_preset,
                            },
                        );
                    }
                }
            }

            if let Some(ref app) = app_handle_opt {
                let list = targets_arc.lock().await.clone();
                let _ = app.emit("daemon-targets-updated", &list);
            }
        });
    }

    /// Downloads a newly detected YouTube video using `yt-dlp.exe` and runs Radar post-processing.
    #[allow(clippy::too_many_arguments)]
    async fn spawn_youtube_download(
        &self,
        target: WatchTarget,
        title: String,
        category: String,
        video_url: String,
        avatar_url: Option<String>,
        thumb_url: Option<String>,
        published_at: Option<String>,
        extra_videos: Vec<(String, String, Option<String>, Option<String>)>,
        default_save_dir: &str,
    ) {
        let mut batch = Vec::with_capacity(1 + extra_videos.len());
        batch.push((title.clone(), video_url.clone(), thumb_url.clone(), published_at));
        batch.extend(extra_videos);
        let batch_len = batch.len();

        let cancel_token = Arc::new(AtomicBool::new(false));
        let stop_and_save_token = Arc::new(AtomicBool::new(false));
        let ch_key = Self::channel_key(&target.platform, &target.channel);
        {
            let mut active = self.active_cancellations.lock();
            if active.contains_key(&target.id)
                || active.values().any(|ctrl| ctrl.channel_key == ch_key)
            {
                return;
            }
            active.insert(
                target.id.clone(),
                RecordingControls {
                    cancel_token: cancel_token.clone(),
                    stop_and_save_token,
                    channel_key: ch_key,
                },
            );
        }

        if let Some(ref wh) = target.discord_webhook {
            let wh_url = wh.clone();
            let desc = if batch_len > 1 {
                format!(
                    "📺 **{}** subió {} nuevos videos en YouTube!\n**Último:** {}\n**Enlace:** {}\n*Iniciando descargas en cola...*",
                    target.channel, batch_len, title, video_url
                )
            } else {
                format!(
                    "📺 **{}** subió un nuevo video en YouTube!\n**Título:** {}\n**Enlace:** {}\n*Iniciando descarga automática...*",
                    target.channel, title, video_url
                )
            };
            tokio::spawn(async move {
                Self::send_discord_notification(&wh_url, "Nuevo Video YouTube Detectado", &desc, 0xef4444).await;
            });
        }

        {
            let notif = self.notifications.clone();
            let cfg = self.storage.load_config();
            let ch_disp = target.channel.clone();
            let t_disp = if title.is_empty() { "Nuevo video de YouTube".to_string() } else { title.clone() };
            let av = avatar_url.clone();
            let th = thumb_url.clone();
            tokio::spawn(async move {
                let _ = notif
                    .notify(
                        &cfg,
                        WindowsNotificationRequest {
                            category: NotificationCategory::Daemon,
                            title: format!("📺 Nuevo video YouTube: {}", ch_disp),
                            body: t_disp,
                            subtext: Some(if batch_len > 1 {
                                format!("Descargando {} videos en cola...", batch_len)
                            } else {
                                "Descargando automáticamente...".to_string()
                            }),
                            icon_url: av,
                            hero_url: th,
                            force: false,
                        },
                    )
                    .await;
            });
        }

        let is_audio = target.quality.to_lowercase() == "audio_only";
        let resolved_format = match target.output_format.as_deref() {
            Some("global") | None => "mp4".to_string(),
            Some(other) if !other.trim().is_empty() => other.trim().to_lowercase(),
            _ => "mp4".to_string(),
        };
        let ext = if is_audio {
            "m4a"
        } else {
            match resolved_format.as_str() {
                "mov" | "mov_pcm" | "mov_pcm24" => "mov",
                "mkv" => "mkv",
                _ => "mp4",
            }
        };

        let save_dir = target
            .output_dir
            .as_ref()
            .filter(|d| !d.is_empty())
            .map(|s| s.as_str())
            .unwrap_or(default_save_dir)
            .to_string();
        if let Err(e) = std::fs::create_dir_all(&save_dir) {
            eprintln!("[Daemon/YouTube] No se pudo crear carpeta {}: {}", save_dir, e);
        }

        let target_id = target.id.clone();
        let targets_arc = self.targets.clone();
        let active_cancellations_c = self.active_cancellations.clone();
        let storage_c = self.storage.clone();
        let notif_c = self.notifications.clone();
        let webhook_finish = target.discord_webhook.clone();
        let channel_name = target.channel.clone();
        let category_c = category.clone();
        let auto_org_cat = target.auto_organize_by_category.unwrap_or(false);
        let auto_srt = target.auto_transcribe_srt.unwrap_or(false);
        let auto_comp_preset = target.auto_compress_preset.clone().unwrap_or_default();
        let avatar_c = avatar_url;
        let quality_c = target.quality.clone();
        let use_template = target.use_filename_template;
        let tmpl_opt = target.filename_template.clone();
        let app_handle_opt = self.app_handle.lock().await.clone();

        {
            let mut list = targets_arc.lock().await;
            if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                item.is_recording = true;
                item.last_status = Some(if batch_len > 1 {
                    format!("📺 YouTube • Descargando {} videos nuevos...", batch_len)
                } else {
                    "📺 YouTube • Descargando video nuevo...".to_string()
                });
            }
        }
        if let Some(ref app) = app_handle_opt {
            let list = targets_arc.lock().await.clone();
            let _ = app.emit("daemon-targets-updated", &list);
        }

        tokio::spawn(async move {
            let ytdlp = crate::services::web::WebEngine::find_binary("yt-dlp.exe")
                .unwrap_or_else(|| std::path::PathBuf::from("yt-dlp.exe"));
            let ffmpeg_path = crate::services::web::WebEngine::find_binary("ffmpeg.exe");

            for (idx, (title_c, video_url, thumb_c, pub_at)) in batch.into_iter().enumerate() {
                if cancel_token.load(Ordering::Relaxed) {
                    break;
                }
                if batch_len > 1 {
                    let mut list = targets_arc.lock().await;
                    if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                        item.last_status = Some(format!(
                            "📺 YouTube • Descargando {}/{}: {}",
                            idx + 1,
                            batch_len,
                            title_c
                        ));
                    }
                    if let Some(ref app) = app_handle_opt {
                        let _ = app.emit("daemon-targets-updated", &list.clone());
                    }
                }

                let cfg = storage_c.load_config();
                let filename = if use_template {
                    let tmpl = tmpl_opt
                        .as_deref()
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&cfg.filename_template);
                    let parsed_dt = FileNameGenerator::parse_rfc3339_utc(pub_at.as_deref());
                    let mut vars = FileNameGenerator::create_date_vars(parsed_dt);
                    vars.insert("channel", channel_name.clone());
                    vars.insert(
                        "title",
                        if title_c.is_empty() { "YouTube".to_string() } else { title_c.clone() },
                    );
                    vars.insert("resolution", quality_c.clone());
                    vars.insert("type", "youtube".to_string());
                    FileNameGenerator::generate(tmpl, &vars, ext)
                } else {
                    let safe_title: String = FileNameGenerator::sanitize_filename(if title_c.is_empty() { "video" } else { &title_c })
                        .chars()
                        .take(80)
                        .collect();
                    let safe_ch: String = FileNameGenerator::sanitize_filename(&channel_name)
                        .chars()
                        .take(40)
                        .collect();
                    format!(
                        "{}_{}_{}.{}",
                        safe_ch,
                        chrono::Local::now().format("%Y%m%d_%H%M%S"),
                        safe_title,
                        ext
                    )
                };
                let desired_path = std::path::Path::new(&save_dir).join(&filename);
                let output_path = FileNameGenerator::resolve_unique_path(&desired_path)
                    .to_string_lossy()
                    .to_string();

                let mut cmd = tokio::process::Command::new(&ytdlp);
                cmd.kill_on_drop(true);
                #[cfg(windows)]
                cmd.creation_flags(0x08000000);

                cmd.arg("--no-playlist")
                    .arg("--no-warnings")
                    .arg("--newline");

                if let Some(ff_dir) = ffmpeg_path.as_ref().and_then(|p| p.parent()) {
                    if !ff_dir.as_os_str().is_empty() {
                        cmd.arg("--ffmpeg-location").arg(ff_dir);
                    }
                }

                let _cookie_guard = if cfg.use_web_account_cookies {
                    let cpath = storage_c.web_cookies_path("youtube");
                    if let Some(plain) = crate::platforms::tiktok::read_protected_cookies(&cpath) {
                        if let Ok(guard) = crate::platforms::tiktok::TempCookieFile::create(&plain) {
                            cmd.arg("--cookies").arg(guard.path());
                            Some(guard)
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                };

                if is_audio {
                    cmd.arg("-x").arg("--audio-format").arg("m4a");
                } else {
                    let fmt = match quality_c.to_lowercase().as_str() {
                        "1080p" => "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best",
                        "720p" => "bestvideo[height<=720]+bestaudio/best[height<=720]/best",
                        "480p" => "bestvideo[height<=480]+bestaudio/best[height<=480]/best",
                        "360p" => "bestvideo[height<=360]+bestaudio/best[height<=360]/best",
                        _ => "bestvideo+bestaudio/best",
                    };
                    cmd.arg("-f").arg(fmt);
                    cmd.arg("--merge-output-format").arg(ext);
                }

                cmd.arg("-o").arg(&output_path).arg(&video_url);
                cmd.stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::piped());

                let dl_res: Result<(), String> = match cmd.spawn() {
                    Ok(mut child) => {
                        let mut cancelled = false;
                        let mut wait_err: Option<String> = None;
                        loop {
                            if cancel_token.load(Ordering::Relaxed) {
                                let _ = child.kill().await;
                                cancelled = true;
                                break;
                            }
                            match child.try_wait() {
                                Ok(Some(status)) => {
                                    if status.success() {
                                        break;
                                    } else {
                                        let _ = child.wait_with_output().await;
                                        break;
                                    }
                                }
                                Ok(None) => tokio::time::sleep(Duration::from_millis(300)).await,
                                Err(e) => {
                                    wait_err = Some(format!("Error yt-dlp: {}", e));
                                    break;
                                }
                            }
                        }
                        if let Some(we) = wait_err {
                            Err(we)
                        } else if cancelled {
                            Err("Descarga cancelada por el usuario".to_string())
                        } else if std::path::Path::new(&output_path).exists() {
                            Ok(())
                        } else {
                            Err("yt-dlp terminó sin generar el archivo de salida".to_string())
                        }
                    }
                    Err(e) => Err(format!("No se pudo iniciar yt-dlp.exe: {}", e)),
                };

                drop(_cookie_guard);

                let was_cancelled = cancel_token.load(Ordering::Relaxed);
                let cfg = storage_c.load_config();
                if was_cancelled {
                    let mut list = targets_arc.lock().await;
                    if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                        item.enabled = false;
                        item.last_status = Some("✕ Descarga YouTube cancelada • Regla pausada".to_string());
                    }
                    break;
                } else if let Err(ref e) = dl_res {
                    eprintln!("[Daemon/YouTube] Error descargando {} ({}): {}", channel_name, target_id, e);
                    let _ = notif_c
                        .notify(
                            &cfg,
                            WindowsNotificationRequest {
                                category: NotificationCategory::Error,
                                title: format!("⚠️ Error YouTube Daemon: {}", channel_name),
                                body: e.clone(),
                                subtext: Some("No se pudo descargar el nuevo video".to_string()),
                                icon_url: avatar_c.clone(),
                                hero_url: None,
                                force: false,
                            },
                        )
                        .await;
                    let mut list = targets_arc.lock().await;
                    if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                        item.last_status = Some(format!("⚠️ Error descarga YouTube • {}", e));
                    }
                } else {
                    let (eff_org_cat, eff_auto_srt, eff_comp_preset) = {
                        let list = targets_arc.lock().await;
                        if let Some(item) = list.iter().find(|t| t.id == target_id) {
                            (
                                item.auto_organize_by_category.unwrap_or(auto_org_cat),
                                item.auto_transcribe_srt.unwrap_or(auto_srt),
                                item.auto_compress_preset.clone().unwrap_or_else(|| auto_comp_preset.clone()),
                            )
                        } else {
                            (auto_org_cat, auto_srt, auto_comp_preset.clone())
                        }
                    };
                    let final_output_path = if eff_org_cat && !category_c.trim().is_empty() {
                        organize_recording_by_category(&output_path, &category_c)
                    } else {
                        output_path.clone()
                    };
                    let final_filename = std::path::Path::new(&final_output_path)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| filename.clone());

                    if let Some(ref script) = cfg.post_download_script {
                        if !script.trim().is_empty() {
                            crate::run_post_download_script(
                                script,
                                &final_output_path,
                                Some(&title_c),
                                Some(&channel_name),
                                Some("youtube"),
                            );
                        }
                    }
                    let _ = notif_c
                        .notify(
                            &cfg,
                            WindowsNotificationRequest {
                                category: NotificationCategory::Daemon,
                                title: format!("✅ Video YouTube descargado: {}", channel_name),
                                body: if title_c.is_empty() { final_filename.clone() } else { title_c.clone() },
                                subtext: Some(format!("Guardado: {}", final_filename)),
                                icon_url: avatar_c.clone(),
                                hero_url: thumb_c.clone(),
                                force: false,
                            },
                        )
                        .await;

                    if let Some(ref wh) = webhook_finish {
                        let desc = format!(
                            "✅ Nuevo video de **{}** descargado.\n**Título:** {}\nArchivo: `{}`",
                            channel_name, title_c, final_output_path
                        );
                        Self::send_discord_notification(wh, "Video YouTube Descargado", &desc, 0x22c55e).await;
                    }

                    if eff_auto_srt {
                        let video_for_srt = final_output_path.clone();
                        tokio::spawn(async move {
                            let _ = run_with_whisper_slot(
                                &WHISPER_SEMAPHORE,
                                &video_for_srt,
                                Duration::from_secs(4 * 3600),
                                || async {
                                    let py_bin = crate::commands::downloads::find_python_binary().await;
                                    let Some(script_path) = crate::commands::downloads::find_script_path("whisper_transcribe.py") else {
                                        return Err("Script whisper_transcribe.py no encontrado".to_string());
                                    };
                                    let vp = std::path::Path::new(&video_for_srt);
                                    let stem = vp.file_stem().and_then(|s| s.to_str()).unwrap_or("video");
                                    let parent = vp.parent().unwrap_or_else(|| std::path::Path::new("."));
                                    let out_json = parent.join(format!("{}_auto_subs.json", stem));
                                    let out_ass = parent.join(format!("{}_auto_subs.ass", stem));
                                    let mut cmd = tokio::process::Command::new(&py_bin);
                                    cmd.kill_on_drop(true);
                                    #[cfg(windows)]
                                    cmd.creation_flags(0x08000000);
                                    let script_str = script_path.to_string_lossy().to_string();
                                    cmd.args([
                                        script_str.as_str(),
                                        "--video",
                                        &video_for_srt,
                                        "--output-json",
                                        &out_json.to_string_lossy(),
                                        "--output-ass",
                                        &out_ass.to_string_lossy(),
                                        "--model",
                                        "base",
                                    ]);
                                    cmd.output()
                                        .await
                                        .map(|_| ())
                                        .map_err(|e| format!("Error ejecutando Whisper: {}", e))
                                },
                            )
                            .await;
                        });
                    }

                    if !eff_comp_preset.trim().is_empty() {
                        if let Some(ref app) = app_handle_opt {
                            let _ = app.emit(
                                "daemon-auto-compress",
                                DaemonAutoCompressEvent {
                                    file_path: final_output_path,
                                    title: if title_c.is_empty() { final_filename } else { title_c.clone() },
                                    preset: eff_comp_preset,
                                },
                            );
                        }
                    }
                }
            }

            active_cancellations_c.lock().remove(&target_id);
            {
                let mut list = targets_arc.lock().await;
                if let Some(item) = list.iter_mut().find(|t| t.id == target_id) {
                    item.is_recording = false;
                    if !cancel_token.load(Ordering::Relaxed)
                        && item
                            .last_status
                            .as_deref()
                            .is_some_and(|s| s.starts_with("📺 YouTube • Descargando"))
                    {
                        item.last_status = Some("✅ Video YouTube descargado • Vigilando nuevos".to_string());
                    }
                }
            }

            if let Some(ref app) = app_handle_opt {
                let list = targets_arc.lock().await.clone();
                let _ = app.emit("daemon-targets-updated", &list);
            }
        });
    }

    fn quality_rank(q: &StreamQuality) -> (u8, u32, u32, u64) {
        let lower_name = q.name.to_lowercase();
        let is_audio_only = lower_name.contains("audio") && !q.resolution.contains('x');
        if is_audio_only {
            return (0, 0, 0, 0);
        }
        let h = q
            .resolution
            .split('x')
            .nth(1)
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        let is_source = if lower_name.contains("source") || q.resolution.eq_ignore_ascii_case("original") {
            2
        } else {
            1
        };
        (is_source, h, q.fps, q.bandwidth)
    }

    fn pick_quality_url(quals: &[StreamQuality], requested: &str) -> Option<String> {
        if quals.is_empty() {
            return None;
        }
        let target_q = requested.trim().to_lowercase();
        if target_q == "audio_only" {
            if let Some(aq) = quals.iter().find(|q| q.name.to_lowercase().contains("audio")) {
                return Some(aq.url.clone());
            }
        }
        if target_q != "source" && !target_q.is_empty() {
            let mut matched: Vec<&StreamQuality> = quals
                .iter()
                .filter(|q| {
                    q.name.to_lowercase().contains(&target_q)
                        || q.resolution.to_lowercase().contains(&target_q)
                })
                .collect();
            if !matched.is_empty() {
                matched.sort_by_key(|q| std::cmp::Reverse(Self::quality_rank(q)));
                return Some(matched[0].url.clone());
            }
        }
        quals
            .iter()
            .max_by_key(|q| Self::quality_rank(q))
            .map(|q| q.url.clone())
    }

    /// Checks all watch targets, updating last_checked, thumbnail, live stream info, and triggering downloads
    pub async fn check_all_targets(
        &self,
        default_save_dir: &str,
        app_handle: Option<&AppHandle>,
    ) -> Vec<WatchTarget> {
        let _check_guard = self.check_lock.lock().await;
        let targets_snapshot = { self.targets.lock().await.clone() };
        if !self.is_running.load(Ordering::Relaxed) {
            return targets_snapshot;
        }
        let now_str = chrono::Local::now().format("%H:%M:%S").to_string();
        let now_epoch = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        #[derive(Default)]
        struct ProbeOutcome {
            is_live: bool,
            needs_auth: bool,
            title: String,
            category: String,
            viewers: u64,
            avatar_url: Option<String>,
            thumb_url: Option<String>,
            master_m3u8: Option<String>,
            source_m3u8: Option<String>,
            dvr_vod_id: Option<String>,
            dvr_master_m3u8: Option<String>,
            dvr_source_m3u8: Option<String>,
            youtube_new_seen_ids: Option<Vec<String>>,
            youtube_error: Option<String>,
            youtube_skipped_cooldown: bool,
            youtube_skipped_duration: Option<(u64, u64)>,
            youtube_published_at: Option<String>,
            youtube_extra_videos: Vec<(String, String, Option<String>, Option<String>)>,
        }

        let mut to_start_recording = Vec::new();
        let mut queued_channel_keys: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut live_m3u8_events: Vec<(LiveM3u8DetectedEvent, Option<String>)> = Vec::new();
        let mut check_handles = Vec::new();
        let semaphore = Arc::new(tokio::sync::Semaphore::new(6));

        let twitch_logins: Vec<String> = targets_snapshot
            .iter()
            .filter(|t| t.enabled && !t.is_recording && t.platform == "twitch")
            .map(|t| t.channel.clone())
            .collect();
        let twitch_batch_map = if !twitch_logins.is_empty() {
            let tw_client = self.twitch.lock().clone();
            Arc::new(tw_client.get_channels_live_batch(&twitch_logins).await)
        } else {
            Arc::new(HashMap::new())
        };

        for target in targets_snapshot {
            if !target.enabled {
                let mut list = self.targets.lock().await;
                if let Some(item) = list.iter_mut().find(|t| t.id == target.id) {
                    item.last_checked = Some(now_str.clone());
                    item.last_status = Some("⚪ En pausa (Vigilancia desactivada)".to_string());
                }
                continue;
            }
            if target.is_recording {
                let mut list = self.targets.lock().await;
                if let Some(item) = list.iter_mut().find(|t| t.id == target.id) {
                    item.last_checked = Some(now_str.clone());
                }
                continue;
            }

            let sem = semaphore.clone();
            let tw_client = self.twitch.lock().clone();
            let kick_client = self.kick.clone();
            let tiktok_client = self.tiktok.clone();
            let hls_client = self.hls.clone();
            let tw_batch = twitch_batch_map.clone();
            let yt_http = self.youtube_http.clone();
            let yt_ids_cache = self.youtube_channel_ids.clone();
            let yt_poll_cache = self.youtube_last_polled.clone();

            check_handles.push(tokio::spawn(async move {
                let _permit = sem.acquire_owned().await;
                let probe = if target.platform == "twitch" {
                    let clean_login = target.channel.trim().trim_start_matches('@').to_lowercase();
                    let ch_res = match tw_batch.get(&clean_login).cloned() {
                        Some(ch) => Ok(ch),
                        None => tw_client.get_channel(&target.channel).await,
                    };
                    if let Ok(ch) = ch_res {
                        let avatar = ch.profile_image_url.clone();
                        if ch.is_live {
                            let master_url = tw_client.get_stream_m3u8(&target.channel).await.ok();
                            let source_m3u8 = if let Some(ref m_url) = master_url {
                                if let Ok(quals) = hls_client.fetch_qualities(m_url).await {
                                    Self::pick_quality_url(&quals, &target.quality)
                                } else {
                                    Some(m_url.clone())
                                }
                            } else {
                                None
                            };

                            // Resolve DVR VOD M3U8 (from minute 0) if available
                            let mut dvr_vod_id = tw_client.get_live_archive_vod_id(&target.channel).await.ok().flatten();
                            if dvr_vod_id.is_none() && target.record_mode.as_deref() == Some("dvr_from_start") {
                                // Brief retry in case Twitch just started archiving the broadcast
                                tokio::time::sleep(Duration::from_secs(4)).await;
                                dvr_vod_id = tw_client.get_live_archive_vod_id(&target.channel).await.ok().flatten();
                            }
                            let dvr_master_m3u8 = if let Some(ref vid) = dvr_vod_id {
                                tw_client.get_vod_m3u8(vid).await.ok()
                            } else {
                                None
                            };
                            let mut dvr_source_m3u8 = if let Some(ref dm) = dvr_master_m3u8 {
                                if let Ok(quals) = hls_client.fetch_qualities(dm).await {
                                    Self::pick_quality_url(&quals, &target.quality)
                                } else {
                                    Some(dm.clone())
                                }
                            } else {
                                None
                            };
                            if dvr_source_m3u8.is_none() {
                                dvr_source_m3u8 = tw_client.get_live_cloudfront_dvr_m3u8(&target.channel).await;
                            }

                            let live_thumb = format!(
                                "https://static-cdn.jtvnw.net/previews-ttv/live_user_{}-640x360.jpg?t={}",
                                target.channel.trim().to_lowercase(),
                                now_epoch
                            );
                            ProbeOutcome {
                                is_live: true,
                                needs_auth: false,
                                title: ch.title,
                                category: ch.game_name,
                                viewers: ch.viewer_count,
                                avatar_url: Some(avatar),
                                thumb_url: Some(live_thumb),
                                master_m3u8: master_url,
                                source_m3u8,
                                dvr_vod_id,
                                dvr_master_m3u8,
                                dvr_source_m3u8,
                                ..Default::default()
                            }
                        } else {
                            ProbeOutcome {
                                is_live: false,
                                needs_auth: false,
                                title: ch.last_broadcast_title.unwrap_or_default(),
                                category: ch.last_broadcast_game.unwrap_or_default(),
                                viewers: 0,
                                avatar_url: Some(avatar.clone()),
                                thumb_url: Some(avatar),
                                ..Default::default()
                            }
                        }
                    } else {
                        ProbeOutcome::default()
                    }
                } else if target.platform == "tiktok" {
                    if let Ok(tt) = tiktok_client.probe_live(&target.channel).await {
                        if tt.is_live {
                            let source_m3u8 = Self::pick_quality_url(&tt.qualities, &target.quality)
                                .or_else(|| tt.master_m3u8.clone());
                            ProbeOutcome {
                                is_live: true,
                                needs_auth: tt.needs_auth,
                                title: if tt.title.is_empty() {
                                    format!("TikTok Live @{}", tt.username)
                                } else {
                                    tt.title
                                },
                                category: "TikTok Live".to_string(),
                                viewers: tt.viewers,
                                avatar_url: tt.avatar_url,
                                thumb_url: tt.thumbnail_url,
                                master_m3u8: tt.master_m3u8,
                                source_m3u8,
                                ..Default::default()
                            }
                        } else {
                            ProbeOutcome {
                                is_live: false,
                                category: "TikTok Live".to_string(),
                                avatar_url: tt.avatar_url.clone(),
                                thumb_url: tt.avatar_url,
                                ..Default::default()
                            }
                        }
                    } else {
                        ProbeOutcome {
                            category: "TikTok Live".to_string(),
                            ..Default::default()
                        }
                    }
                } else if let Ok(ch) = kick_client.get_channel(&target.channel).await {
                    let avatar = ch.profile_pic.clone();
                    if ch.is_live {
                        let master_url = ch.playback_url.clone();
                        let source_m3u8 = if let Some(ref pb) = master_url {
                            if let Ok(quals) = hls_client.fetch_qualities(pb).await {
                                Self::pick_quality_url(&quals, &target.quality)
                            } else {
                                Some(pb.clone())
                            }
                        } else {
                            None
                        };
                        let mut dvr_vod_id: Option<String> = None;
                        let mut dvr_master_m3u8: Option<String> = None;
                        let mut dvr_source_m3u8: Option<String> = None;
                        if let Ok(videos) = kick_client.get_channel_videos(&target.channel).await {
                            if let Some(live_vid) = videos.into_iter().find(|v| v.is_live && v.source_m3u8.is_some()) {
                                dvr_vod_id = live_vid.uuid.clone().or_else(|| Some(live_vid.id.to_string()));
                                dvr_master_m3u8 = live_vid.source_m3u8.clone();
                                if let Some(ref dm) = dvr_master_m3u8 {
                                    dvr_source_m3u8 = if let Ok(quals) = hls_client.fetch_qualities(dm).await {
                                        Self::pick_quality_url(&quals, &target.quality)
                                    } else {
                                        Some(dm.clone())
                                    };
                                }
                            }
                        }
                        let raw_thumb = ch.thumbnail.unwrap_or_else(|| avatar.clone());
                        let live_thumb = if raw_thumb.contains('?') {
                            raw_thumb
                        } else {
                            format!("{}?t={}", raw_thumb, now_epoch)
                        };
                        ProbeOutcome {
                            is_live: true,
                            needs_auth: false,
                            title: ch.title,
                            category: ch.category,
                            viewers: ch.viewers,
                            avatar_url: Some(avatar),
                            thumb_url: Some(live_thumb),
                            master_m3u8: master_url,
                            source_m3u8,
                            dvr_vod_id,
                            dvr_master_m3u8,
                            dvr_source_m3u8,
                            ..Default::default()
                        }
                    } else {
                        ProbeOutcome {
                            is_live: false,
                            title: ch.last_broadcast_title.unwrap_or_default(),
                            category: ch.category,
                            avatar_url: Some(avatar.clone()),
                            thumb_url: Some(avatar),
                            ..Default::default()
                        }
                    }
                } else if target.platform == "youtube" {
                    let in_cooldown = yt_poll_cache
                        .lock()
                        .get(&target.id)
                        .is_some_and(|t| t.elapsed() < Duration::from_secs(300));
                    if in_cooldown {
                        ProbeOutcome {
                            youtube_skipped_cooldown: true,
                            ..Default::default()
                        }
                    } else {
                        yt_poll_cache.lock().insert(target.id.clone(), std::time::Instant::now());
                        let cached_cid = yt_ids_cache.lock().get(&target.id).cloned();
                        let cid_res = match cached_cid {
                            Some(cid) => Ok(cid),
                            None => crate::platforms::resolve_youtube_channel_id(&yt_http, &target.channel).await,
                        };
                        match cid_res {
                            Ok(cid) => {
                                yt_ids_cache.lock().insert(target.id.clone(), cid.clone());
                                match crate::platforms::fetch_youtube_rss(&yt_http, &cid).await {
                                    Ok(videos) => {
                                        if target.youtube_seen_ids.is_empty() {
                                            let seen: Vec<String> = videos.iter().take(40).map(|v| v.video_id.clone()).collect();
                                            let latest = videos.first();
                                            ProbeOutcome {
                                                title: latest.map(|v| v.title.clone()).unwrap_or_default(),
                                                category: "YouTube".to_string(),
                                                thumb_url: latest.map(|v| v.thumbnail_url.clone()),
                                                youtube_new_seen_ids: if seen.is_empty() { None } else { Some(seen) },
                                                ..Default::default()
                                            }
                                        } else {
                                            let unseen: Vec<_> = videos
                                                .iter()
                                                .filter(|v| !target.youtube_seen_ids.contains(&v.video_id))
                                                .take(3)
                                                .collect();
                                            if !unseen.is_empty() {
                                                let mut next_seen: Vec<String> =
                                                    unseen.iter().map(|v| v.video_id.clone()).collect();
                                                for old_id in &target.youtube_seen_ids {
                                                    if !next_seen.contains(old_id) && next_seen.len() < 40 {
                                                        next_seen.push(old_id.clone());
                                                    }
                                                }
                                                let min_dur = target.min_duration_secs.unwrap_or(0);
                                                let mut accepted = Vec::new();
                                                let mut last_skipped: Option<(String, Option<String>, u64)> = None;
                                                for vid in unseen {
                                                    let too_short_secs = if min_dur > 0 {
                                                        crate::platforms::fetch_youtube_video_duration_secs(&yt_http, &vid.video_id)
                                                            .await
                                                            .filter(|&secs| secs < min_dur)
                                                    } else {
                                                        None
                                                    };
                                                    if let Some(actual_secs) = too_short_secs {
                                                        last_skipped = Some((
                                                            vid.title.clone(),
                                                            Some(vid.thumbnail_url.clone()),
                                                            actual_secs,
                                                        ));
                                                    } else {
                                                        accepted.push(vid);
                                                    }
                                                }
                                                if let Some(first) = accepted.first() {
                                                    let extras = accepted
                                                        .iter()
                                                        .skip(1)
                                                        .map(|v| (v.title.clone(), v.url.clone(), Some(v.thumbnail_url.clone()), Some(v.published_at.clone())))
                                                        .collect();
                                                    ProbeOutcome {
                                                        is_live: true,
                                                        title: first.title.clone(),
                                                        category: "YouTube".to_string(),
                                                        thumb_url: Some(first.thumbnail_url.clone()),
                                                        source_m3u8: Some(first.url.clone()),
                                                        dvr_vod_id: Some(first.video_id.clone()),
                                                        youtube_new_seen_ids: Some(next_seen),
                                                        youtube_published_at: Some(first.published_at.clone()),
                                                        youtube_extra_videos: extras,
                                                        ..Default::default()
                                                    }
                                                } else if let Some((sk_title, sk_thumb, actual_secs)) = last_skipped {
                                                    ProbeOutcome {
                                                        is_live: false,
                                                        title: sk_title,
                                                        category: "YouTube".to_string(),
                                                        thumb_url: sk_thumb,
                                                        youtube_new_seen_ids: Some(next_seen),
                                                        youtube_skipped_duration: Some((actual_secs, min_dur)),
                                                        ..Default::default()
                                                    }
                                                } else {
                                                    ProbeOutcome::default()
                                                }
                                            } else {
                                                let latest = videos.first();
                                                ProbeOutcome {
                                                    title: latest.map(|v| v.title.clone()).unwrap_or_default(),
                                                    category: "YouTube".to_string(),
                                                    thumb_url: latest.map(|v| v.thumbnail_url.clone()),
                                                    ..Default::default()
                                                }
                                            }
                                        }
                                    }
                                    Err(e) => ProbeOutcome {
                                        youtube_error: Some(e),
                                        ..Default::default()
                                    },
                                }
                            }
                            Err(e) => ProbeOutcome {
                                youtube_error: Some(e),
                                ..Default::default()
                            },
                        }
                    }
                } else {
                    ProbeOutcome::default()
                };

                (target, probe)
            }));
        }

        for handle in check_handles {
            let Ok((target, probe)) = handle.await else {
                continue;
            };
            let is_live = probe.is_live;
            let title = probe.title;
            let category = probe.category;
            let viewers = probe.viewers;
            let avatar_url = probe.avatar_url;
            let thumb_url = probe.thumb_url;

            let mut youtube_seen_updates: Option<(String, Vec<String>)> = None;
            {
                let mut list = self.targets.lock().await;
                if let Some(item) = list.iter_mut().find(|t| t.id == target.id) {
                    if !probe.youtube_skipped_cooldown {
                        item.last_checked = Some(now_str.clone());
                    }
                    if let Some(ref new_seen) = probe.youtube_new_seen_ids {
                        item.youtube_seen_ids = new_seen.clone();
                        youtube_seen_updates = Some((item.id.clone(), new_seen.clone()));
                    }
                    if avatar_url.is_some() {
                        item.avatar_url = avatar_url.clone();
                    }
                    if thumb_url.is_some() {
                        item.thumbnail_url = thumb_url.clone();
                    }
                    if !title.is_empty() {
                        item.stream_title = Some(title.clone());
                    }
                    if !category.is_empty() {
                        item.stream_category = Some(category.clone());
                    }
                    item.viewer_count = Some(viewers);

                    let already_recording = item.is_recording
                        || self.active_cancellations.lock().contains_key(&item.id);
                    if already_recording {
                        item.is_recording = true;
                        item.last_status = Some("🔴 En directo • Grabando emisión".to_string());
                    } else if is_live {
                        // Check category filter (supports multiple comma/pipe-separated categories)
                        let mut filter_ok = true;
                        if let Some(ref cat_filter) = item.category_filter {
                            let clean_cat = cat_filter.trim();
                            if !clean_cat.is_empty() {
                                let cat_lower = category.to_lowercase();
                                let allowed_cats: Vec<String> = clean_cat
                                    .split([',', '|'])
                                    .map(|s| s.trim().to_lowercase())
                                    .filter(|s| !s.is_empty())
                                    .collect();
                                if !allowed_cats.is_empty()
                                    && !allowed_cats.iter().any(|allowed| cat_lower.contains(allowed))
                                {
                                    item.last_status = Some(format!(
                                        "🟡 En directo • Omitido por categoría ('{}' != '{}')",
                                        category, clean_cat
                                    ));
                                    filter_ok = false;
                                }
                            }
                        }
                        // Check title regex filter (case-insensitive, with plain-text fallback)
                        if filter_ok {
                            if let Some(ref regex_str) = item.title_regex {
                                let clean_kw = regex_str.trim();
                                if !clean_kw.is_empty() {
                                    let matched = match regex::RegexBuilder::new(clean_kw).case_insensitive(true).build() {
                                        Ok(re) => re.is_match(&title),
                                        Err(_) => title.to_lowercase().contains(&clean_kw.to_lowercase()),
                                    };
                                    if !matched {
                                        item.last_status = Some("🟡 En directo • Omitido por filtro de título".to_string());
                                        filter_ok = false;
                                    }
                                }
                            }
                        }

                        // Check negative title exclusion filter (comma/pipe-separated or regex)
                        if filter_ok {
                            if let Some(ref excl_str) = item.exclude_title_regex {
                                let clean_excl = excl_str.trim();
                                if !clean_excl.is_empty() {
                                    let excluded = match regex::RegexBuilder::new(clean_excl).case_insensitive(true).build() {
                                        Ok(re) => re.is_match(&title),
                                        Err(_) => clean_excl
                                            .split([',', '|'])
                                            .map(|s| s.trim().to_lowercase())
                                            .filter(|s| !s.is_empty())
                                            .any(|kw| title.to_lowercase().contains(&kw)),
                                    };
                                    if excluded {
                                        item.last_status = Some("🟡 En directo • Omitido por exclusión de título".to_string());
                                        filter_ok = false;
                                    }
                                }
                            }
                        }

                        if filter_ok {
                            let mode = item.record_mode.clone().unwrap_or_else(|| "live".to_string());
                            let is_notify_only = mode == "notify_only";
                            let wants_dvr = mode == "dvr_from_start";
                            let chosen_url = if wants_dvr {
                                probe.dvr_source_m3u8.clone().or_else(|| probe.source_m3u8.clone())
                            } else {
                                probe.source_m3u8.clone()
                            };

                            if !is_notify_only {
                                let cfg = self.storage.load_config();
                                if let Some(min_gb) = cfg.min_free_disk_gb {
                                    if min_gb > 0.0 {
                                        let check_dir = item
                                            .output_dir
                                            .clone()
                                            .or_else(|| cfg.stream_download_dir.clone())
                                            .unwrap_or_else(|| cfg.download_dir.clone());
                                        if let Some(free_bytes) = StorageManager::get_free_disk_bytes(&check_dir) {
                                            let free_gb = (free_bytes as f64) / (1024.0 * 1024.0 * 1024.0);
                                            if free_gb < min_gb {
                                                item.last_status = Some(format!(
                                                    "⚠️ Espacio insuficiente ({:.1} GB libres < {:.1} GB mín.)",
                                                    free_gb, min_gb
                                                ));
                                                filter_ok = false;
                                            }
                                        }
                                    }
                                }
                            }

                            if filter_ok && is_notify_only {
                                let first_seen = self.notified_live_targets.lock().insert(item.id.clone());
                                item.last_status = Some(if probe.dvr_source_m3u8.is_some() {
                                    "🔔 En directo • M3U8 Source + DVR listos".to_string()
                                } else {
                                    "🔔 En directo • M3U8 Source listo".to_string()
                                });
                                if first_seen {
                                    live_m3u8_events.push((
                                        LiveM3u8DetectedEvent {
                                            target_id: item.id.clone(),
                                            platform: item.platform.clone(),
                                            channel: item.channel.clone(),
                                            title: title.clone(),
                                            category: category.clone(),
                                            detected_at: chrono::Local::now().format("%H:%M:%S").to_string(),
                                            mode: mode.clone(),
                                            master_m3u8: probe.master_m3u8.clone(),
                                            source_m3u8: probe.source_m3u8.clone(),
                                            dvr_master_m3u8: probe.dvr_master_m3u8.clone(),
                                            dvr_source_m3u8: probe.dvr_source_m3u8.clone(),
                                            dvr_vod_id: probe.dvr_vod_id.clone(),
                                        },
                                        item.discord_webhook.clone(),
                                    ));
                                }
                            } else if let (true, Some(url)) = (filter_ok, chosen_url) {
                                let ch_key = Self::channel_key(&item.platform, &item.channel);
                                let channel_busy = self
                                    .active_cancellations
                                    .lock()
                                    .values()
                                    .any(|ctrl| ctrl.channel_key == ch_key)
                                    || queued_channel_keys.contains(&ch_key);
                                let cooldown_guard = self.recent_finished_recordings.lock().get(&item.id).cloned();

                                if channel_busy {
                                    item.last_status = Some("🔴 En directo • Canal ya grabándose en otra regla".to_string());
                                } else if let Some(guard) = cooldown_guard.as_ref().filter(|g| g.finished_at.elapsed() < Duration::from_secs(120)) {
                                    let _ = guard;
                                    item.last_status = Some("⏳ Enfriamiento post-grabación • Esperando confirmación offline".to_string());
                                } else if wants_dvr
                                    && probe.dvr_vod_id.is_some()
                                    && cooldown_guard
                                        .as_ref()
                                        .is_some_and(|g| g.dvr_vod_id.as_deref() == probe.dvr_vod_id.as_deref())
                                {
                                    item.last_status = Some("✅ Emisión DVR ya grabada • Esperando nuevo directo".to_string());
                                } else {
                                    queued_channel_keys.insert(ch_key);
                                    item.is_recording = true;
                                    item.last_status = Some(if wants_dvr && probe.dvr_source_m3u8.is_some() {
                                        "⏪ En directo • Grabando desde minuto 0 (DVR)...".to_string()
                                    } else if item.platform == "tiktok" {
                                        "🟢 En directo (TikTok) • Grabando desde detección...".to_string()
                                    } else {
                                        "🟢 En directo • Iniciando descarga...".to_string()
                                    });
                                    live_m3u8_events.push((
                                        LiveM3u8DetectedEvent {
                                            target_id: item.id.clone(),
                                            platform: item.platform.clone(),
                                            channel: item.channel.clone(),
                                            title: title.clone(),
                                            category: category.clone(),
                                            detected_at: chrono::Local::now().format("%H:%M:%S").to_string(),
                                            mode: mode.clone(),
                                            master_m3u8: probe.master_m3u8.clone(),
                                            source_m3u8: probe.source_m3u8.clone(),
                                            dvr_master_m3u8: probe.dvr_master_m3u8.clone(),
                                            dvr_source_m3u8: probe.dvr_source_m3u8.clone(),
                                            dvr_vod_id: probe.dvr_vod_id.clone(),
                                        },
                                        None,
                                    ));
                                    to_start_recording.push((
                                        item.clone(),
                                        title.clone(),
                                        category.clone(),
                                        url,
                                        probe.dvr_vod_id.clone(),
                                        avatar_url.clone(),
                                        thumb_url.clone(),
                                        probe.youtube_published_at.clone(),
                                        probe.youtube_extra_videos.clone(),
                                    ));
                                }
                            } else {
                                item.last_status = Some(if probe.needs_auth {
                                    "🟡 En directo (TikTok) • Conecta tu sesión de TikTok para grabar".to_string()
                                } else {
                                    "🟡 En directo • Obteniendo stream...".to_string()
                                });
                                if probe.needs_auth {
                                    let count = {
                                        let mut map = self.consecutive_failures.lock();
                                        let c = map.entry(item.id.clone()).or_insert(0);
                                        *c += 1;
                                        *c
                                    };
                                    if count == 3 {
                                        let notif = self.notifications.clone();
                                        let cfg = self.storage.load_config();
                                        let ch = item.channel.clone();
                                        let wh_opt = item.discord_webhook.clone();
                                        tokio::spawn(async move {
                                            let _ = notif
                                                .notify(
                                                    &cfg,
                                                    WindowsNotificationRequest {
                                                        category: NotificationCategory::Error,
                                                        title: format!("🔐 Sesión TikTok requerida: {}", ch),
                                                        body: "El canal está en directo pero la sesión caducó o no está conectada.".to_string(),
                                                        subtext: Some("Reconecta TikTok en Ajustes → Cuentas".to_string()),
                                                        icon_url: None,
                                                        hero_url: None,
                                                        force: false,
                                                    },
                                                )
                                                .await;
                                            if let Some(wh) = wh_opt {
                                                Self::send_discord_notification(
                                                    &wh,
                                                    "TwikHub • Alerta de Sesión",
                                                    &format!("🔐 **{}** (TikTok) está en directo pero requiere reconectar la sesión.", ch),
                                                    0xf59e0b,
                                                )
                                                .await;
                                            }
                                        });
                                    }
                                }
                            }
                        }
                    } else if item.platform == "youtube" {
                        if let Some((actual_s, min_s)) = probe.youtube_skipped_duration {
                            self.consecutive_failures.lock().remove(&item.id);
                            let min_label = if min_s >= 60 && min_s % 60 == 0 {
                                format!("{} min", min_s / 60)
                            } else {
                                format!("{}s", min_s)
                            };
                            item.last_status = Some(format!(
                                "📺 YouTube • Omitido por duración ({}s < {})",
                                actual_s, min_label
                            ));
                        } else if let Some(ref yt_err) = probe.youtube_error {
                            item.last_status = Some(format!("⚠️ YouTube RSS • {}", yt_err));
                            let count = {
                                let mut map = self.consecutive_failures.lock();
                                let c = map.entry(item.id.clone()).or_insert(0);
                                *c += 1;
                                *c
                            };
                            if count == 3 {
                                let notif = self.notifications.clone();
                                let cfg = self.storage.load_config();
                                let ch = item.channel.clone();
                                let err_msg = yt_err.clone();
                                tokio::spawn(async move {
                                    let _ = notif
                                        .notify(
                                            &cfg,
                                            WindowsNotificationRequest {
                                                category: NotificationCategory::Error,
                                                title: format!("⚠️ Fallo repetido en YouTube: {}", ch),
                                                body: err_msg,
                                                subtext: Some("Verifica el @handle o URL del canal".to_string()),
                                                icon_url: None,
                                                hero_url: None,
                                                force: false,
                                            },
                                        )
                                        .await;
                                });
                            }
                        } else if !probe.youtube_skipped_cooldown {
                            self.consecutive_failures.lock().remove(&item.id);
                            item.last_status = Some(if probe.youtube_new_seen_ids.is_some() {
                                format!("📺 YouTube listo ({} videos vistos) • Esperando nuevos", item.youtube_seen_ids.len())
                            } else {
                                "📺 YouTube • Esperando nuevos videos".to_string()
                            });
                        } else if item.last_status.is_none() {
                            item.last_status = Some("📺 YouTube • Esperando nuevos videos".to_string());
                        }
                    } else {
                        self.consecutive_failures.lock().remove(&target.id);
                        self.notified_live_targets.lock().remove(&target.id);
                        self.recent_finished_recordings.lock().remove(&target.id);
                        item.last_status = Some("⚪ Desconectado • Esperando emisión".to_string());
                    }
                }
            }
            if let Some((tid, seen)) = youtube_seen_updates {
                let mut cfg = self.storage.load_config();
                if let Some(cfg_target) = cfg.daemon_targets.iter_mut().find(|t| t.id == tid) {
                    cfg_target.youtube_seen_ids = seen;
                    let _ = self.storage.save_config(&cfg);
                }
            }
        }

        for (evt, notify_webhook) in live_m3u8_events {
            if let Some(app) = app_handle {
                let _ = app.emit("daemon-live-m3u8", &evt);
                if evt.mode == "notify_only" {
                    let cfg = self.storage.load_config();
                    let _ = self
                        .notifications
                        .notify(
                            &cfg,
                            WindowsNotificationRequest {
                                title: format!("🔴 {} inició directo", evt.channel),
                                body: format!("{} — M3U8 listo para copiar o descargar en TwikHub.", evt.title),
                                category: NotificationCategory::LiveStream,
                                subtext: None,
                                icon_url: None,
                                hero_url: None,
                                force: false,
                            },
                        )
                        .await;
                }
            }
            if let Some(wh_url) = notify_webhook {
                let desc = format!(
                    "🔴 **{}** inició directo (Modo M3U8)\n**Título:** {}\n**Categoría:** {}",
                    evt.channel, evt.title, evt.category
                );
                tokio::spawn(async move {
                    Self::send_discord_notification(&wh_url, "TwikHub • M3U8 Detectado", &desc, 0xF5A524).await;
                });
            }
        }

        // Trigger any new recordings
        for (target, title, category, m3u8, dvr_vod_id, avatar_url, thumb_url, yt_pub_at, yt_extras) in to_start_recording {
            if target.platform == "youtube" {
                self.spawn_youtube_download(target, title, category, m3u8, avatar_url, thumb_url, yt_pub_at, yt_extras, default_save_dir).await;
            } else {
                self.spawn_recording(target, title, category, m3u8, dvr_vod_id, avatar_url, thumb_url, default_save_dir).await;
            }
        }

        let updated_list = self.targets.lock().await.clone();
        if let Some(app) = app_handle {
            let _ = app.emit("daemon-targets-updated", &updated_list);
        }

        updated_list
    }

    /// Background 24/7 surveillance loop with adaptive polling backoff
    pub fn start_loop(self: Arc<Self>, _default_save_dir: String, app_handle: Option<AppHandle>) {
        let is_running_arc = self.is_running.clone();
        let this = self.clone();

        tauri::async_runtime::spawn(async move {
            if let Some(ref handle) = app_handle {
                this.set_app_handle(handle.clone()).await;
            }
            let mut idle_cycles: u32 = 0;
            while is_running_arc.load(Ordering::Relaxed) {
                let radar_enabled = this.storage.load_config().enabled_modules.radar_24_7;
                if !radar_enabled && !this.has_active_recordings() {
                    idle_cycles = 0;
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    continue;
                }
                let active_dir = this.get_save_dir().await;
                let updated = this.check_all_targets(&active_dir, app_handle.as_ref()).await;
                let any_live_or_recording = updated.iter().any(|t| t.enabled && t.is_recording);
                let has_enabled = updated.iter().any(|t| t.enabled);
                let sleep_secs = if any_live_or_recording {
                    idle_cycles = 0;
                    25
                } else if !has_enabled {
                    idle_cycles = 0;
                    60
                } else {
                    idle_cycles = idle_cycles.saturating_add(1);
                    // Adaptive backoff: 25s for the first 4 idle checks, then 35s max so live starts are caught promptly
                    match idle_cycles {
                        0..=4 => 25,
                        _ => 35,
                    }
                };
                tokio::time::sleep(Duration::from_secs(sleep_secs)).await;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrd};

    #[tokio::test]
    async fn whisper_semaphore_limits_concurrency_to_one_and_enforces_timeout() {
        let sem = Arc::new(tokio::sync::Semaphore::new(1));
        let active = Arc::new(AtomicUsize::new(0));
        let max_active = Arc::new(AtomicUsize::new(0));

        let mut handles = Vec::new();
        for idx in 0..3 {
            let sem_c = sem.clone();
            let active_c = active.clone();
            let max_c = max_active.clone();
            handles.push(tokio::spawn(async move {
                run_with_whisper_slot(&sem_c, &format!("job_{}", idx), Duration::from_secs(2), || async {
                    let cur = active_c.fetch_add(1, AtomicOrd::SeqCst) + 1;
                    max_c.fetch_max(cur, AtomicOrd::SeqCst);
                    tokio::time::sleep(Duration::from_millis(35)).await;
                    active_c.fetch_sub(1, AtomicOrd::SeqCst);
                    Ok(())
                })
                .await
            }));
        }

        for h in handles {
            assert!(h.await.unwrap().is_ok());
        }
        assert_eq!(max_active.load(AtomicOrd::SeqCst), 1);

        let timeout_res = run_with_whisper_slot(&sem, "slow_job", Duration::from_millis(25), || async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            Ok(())
        })
        .await;
        assert!(timeout_res.is_err());
    }

    #[test]
    fn organize_recording_by_category_handles_sanitization_collision_and_rename_failure() {
        let dir = std::env::temp_dir().join(format!(
            "twikhub_daemon_org_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let f1 = dir.join("stream.mp4");
        std::fs::write(&f1, b"first").unwrap();
        let moved1 = organize_recording_by_category(&f1.to_string_lossy(), "Just Chatting: IRL/24h");
        let expected_dir = dir.join("Just Chatting_ IRL_24h");
        assert!(moved1.starts_with(&expected_dir.to_string_lossy().to_string()));
        assert!(std::path::Path::new(&moved1).exists());

        let f2 = dir.join("stream.mp4");
        std::fs::write(&f2, b"second").unwrap();
        let moved2 = organize_recording_by_category(&f2.to_string_lossy(), "Just Chatting: IRL/24h");
        assert_ne!(moved1, moved2);
        assert!(moved2.ends_with("stream (1).mp4"));
        assert!(std::path::Path::new(&moved1).exists());
        assert!(std::path::Path::new(&moved2).exists());

        let missing = dir.join("missing_file.mp4");
        let missing_str = missing.to_string_lossy().to_string();
        assert_eq!(organize_recording_by_category(&missing_str, "IRL"), missing_str);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
