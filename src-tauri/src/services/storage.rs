use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

use crate::services::daemon::WatchTarget;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedChannel {
    pub platform: String, // "twitch" | "kick"
    pub name: String,
    pub display_name: String,
    pub avatar_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryItem {
    pub id: String,
    pub title: String,
    pub file_path: String,
    pub date: String,
    pub duration_seconds: u64,
    pub file_size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnabledModules {
    #[serde(default = "default_true")]
    pub web_downloader: bool,
    #[serde(default = "default_true")]
    pub batch_downloader: bool,
    #[serde(default = "default_true")]
    pub radar_24_7: bool,
    #[serde(default = "default_true")]
    pub clip_studio: bool,
    #[serde(default = "default_true")]
    pub subtitles_studio: bool,
    #[serde(default = "default_true")]
    pub compressor: bool,
}

impl Default for EnabledModules {
    fn default() -> Self {
        Self {
            web_downloader: true,
            batch_downloader: true,
            radar_24_7: true,
            clip_studio: true,
            subtitles_studio: true,
            compressor: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default = "default_download_dir")]
    pub download_dir: String,
    #[serde(default)]
    pub vod_download_dir: Option<String>,
    #[serde(default)]
    pub clip_download_dir: Option<String>,
    #[serde(default)]
    pub stream_download_dir: Option<String>,
    #[serde(default)]
    pub chat_download_dir: Option<String>,
    #[serde(default)]
    pub web_download_dir: Option<String>,
    #[serde(default)]
    pub studio_download_dir: Option<String>,
    #[serde(default = "default_ad_handling")]
    pub ad_handling: String, // "skip" | "alternative"
    #[serde(default = "default_filename_template")]
    pub filename_template: String,
    #[serde(default = "default_true")]
    pub unmute_vods: bool,
    #[serde(default)]
    pub twitch_token: Option<String>,
    #[serde(default)]
    pub twitch_username: Option<String>,
    #[serde(default)]
    pub twitch_avatar: Option<String>,
    #[serde(default = "default_quality")]
    pub default_quality: String,
    #[serde(default)]
    pub discord_webhook: Option<String>,
    #[serde(default)]
    pub saved_channels: Vec<SavedChannel>,
    #[serde(default)]
    pub history: Vec<HistoryItem>,
    #[serde(default = "default_on_queue_complete")]
    pub on_queue_complete: String,
    #[serde(default = "default_accent_theme")]
    pub accent_theme: String,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default)]
    pub daemon_targets: Vec<WatchTarget>,
    #[serde(default)]
    pub post_download_script: Option<String>,
    #[serde(default)]
    pub speed_limit_mbps: Option<f64>,
    #[serde(default = "default_true")]
    pub win_notifications_enabled: bool,
    #[serde(default = "default_true")]
    pub notify_live_streams: bool,
    #[serde(default = "default_true")]
    pub notify_daemon_events: bool,
    #[serde(default = "default_true")]
    pub notify_download_complete: bool,
    #[serde(default = "default_true")]
    pub notify_studio_exports: bool,
    #[serde(default = "default_true")]
    pub notify_errors: bool,
    #[serde(default = "default_true")]
    pub notify_sound: bool,
    #[serde(default)]
    pub studio_presets: Vec<serde_json::Value>,
    #[serde(default)]
    pub studio_shortcuts: Option<serde_json::Value>,
    #[serde(default = "default_output_format")]
    pub default_output_format: String,
    #[serde(default)]
    pub stable_edit_sync: bool,
    #[serde(default = "default_video_codec")]
    pub video_codec_preference: String, // "h264" | "hevc"
    #[serde(default = "default_compression_crf")]
    pub compression_crf: u32,
    #[serde(default)]
    pub auto_compress_downloads: bool,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String, // "omni_dark" | "midnight" | "light" | "solarized" | "tonho"
    #[serde(default)]
    pub clipboard_watcher: bool,
    #[serde(default)]
    pub min_free_disk_gb: Option<f64>,
    #[serde(default = "default_true")]
    pub use_web_account_cookies: bool,
    #[serde(default)]
    pub enabled_modules: EnabledModules,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppStats {
    pub total_downloads: u64,
    pub total_bytes_downloaded: u64,
    pub total_clips_exported: u64,
    pub total_seconds_recorded: u64,
    pub twitch_downloads: u64,
    pub kick_downloads: u64,
    pub web_downloads: u64,
}

fn default_download_dir() -> String {
    dirs::video_dir()
        .or_else(dirs::download_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .to_string_lossy()
        .to_string()
}
fn default_ad_handling() -> String { "skip".to_string() }
fn default_filename_template() -> String { "[{channel}] {date} - {title} [{resolution}]".to_string() }
fn default_true() -> bool { true }
fn default_quality() -> String { "source".to_string() }
fn default_on_queue_complete() -> String { "none".to_string() }
fn default_accent_theme() -> String { "amber".to_string() }
fn default_output_format() -> String { "mp4".to_string() }
fn default_video_codec() -> String { "h264".to_string() }
fn default_compression_crf() -> u32 { 21 }
fn default_theme_mode() -> String { "omni_dark".to_string() }

impl Default for AppConfig {
    fn default() -> Self {
        let base = default_download_dir();
        Self {
            download_dir: base.clone(),
            vod_download_dir: Some(base.clone()),
            clip_download_dir: Some(base.clone()),
            stream_download_dir: Some(base.clone()),
            chat_download_dir: Some(base.clone()),
            web_download_dir: Some(base.clone()),
            studio_download_dir: Some(base),
            ad_handling: default_ad_handling(),
            filename_template: default_filename_template(),
            unmute_vods: true,
            twitch_token: None,
            twitch_username: None,
            twitch_avatar: None,
            default_quality: default_quality(),
            discord_webhook: None,
            saved_channels: Vec::new(),
            history: Vec::new(),
            on_queue_complete: default_on_queue_complete(),
            accent_theme: default_accent_theme(),
            sidebar_collapsed: false,
            daemon_targets: Vec::new(),
            post_download_script: None,
            speed_limit_mbps: None,
            win_notifications_enabled: true,
            notify_live_streams: true,
            notify_daemon_events: true,
            notify_download_complete: true,
            notify_studio_exports: true,
            notify_errors: true,
            notify_sound: true,
            studio_presets: Vec::new(),
            studio_shortcuts: None,
            default_output_format: default_output_format(),
            stable_edit_sync: false,
            video_codec_preference: default_video_codec(),
            compression_crf: default_compression_crf(),
            auto_compress_downloads: false,
            close_to_tray: true,
            theme_mode: default_theme_mode(),
            clipboard_watcher: false,
            min_free_disk_gb: None,
            use_web_account_cookies: true,
            enabled_modules: EnabledModules::default(),
        }
    }
}

pub struct StorageManager {
    config_path: PathBuf,
    stats_path: PathBuf,
    db_path: PathBuf,
    config_lock: parking_lot::Mutex<()>,
    stats_lock: parking_lot::Mutex<()>,
    history_db_load_failed: std::sync::atomic::AtomicBool,
}

impl StorageManager {
    pub fn new() -> Self {
        let app_dir = dirs::config_dir()
            .or_else(dirs::data_local_dir)
            .unwrap_or_else(|| PathBuf::from("."))
            .join("TwikHub");

        Self::with_dir(app_dir)
    }

    pub fn with_dir(app_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&app_dir);
        let config_path = app_dir.join("config.json");
        let stats_path = app_dir.join("download_stats.json");
        let db_path = app_dir.join("twikhub.db");

        let mgr = Self {
            config_path,
            stats_path,
            db_path,
            config_lock: parking_lot::Mutex::new(()),
            stats_lock: parking_lot::Mutex::new(()),
            history_db_load_failed: std::sync::atomic::AtomicBool::new(false),
        };
        let _ = mgr.init_history_db();
        mgr.migrate_legacy_history_if_needed();
        mgr
    }

    pub fn tiktok_cookies_path(&self) -> PathBuf {
        self.config_path
            .parent()
            .unwrap_or_else(|| std::path::Path::new("."))
            .join("tiktok_cookies.txt")
    }

    pub fn web_cookies_path(&self, platform: &str) -> PathBuf {
        let safe: String = platform
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        self.config_path
            .parent()
            .unwrap_or_else(|| std::path::Path::new("."))
            .join(format!("web_cookies_{}.dat", safe))
    }

    fn init_history_db(&self) -> Result<()> {
        let conn = rusqlite::Connection::open(&self.db_path)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS history (
                position INTEGER NOT NULL,
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                file_path TEXT NOT NULL,
                date TEXT NOT NULL,
                duration_seconds INTEGER NOT NULL,
                file_size_bytes INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_history_position ON history(position);",
        )?;
        Ok(())
    }

    fn migrate_legacy_history_if_needed(&self) {
        let _guard = self.config_lock.lock();
        if let Ok(data) = fs::read_to_string(&self.config_path) {
            if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&data) {
                if !cfg.history.is_empty()
                    && self.replace_history_in_db(&cfg.history).is_ok() {
                        cfg.history.clear();
                        if let Ok(cleaned) = serde_json::to_string_pretty(&cfg) {
                            let _ = Self::write_atomic(&self.config_path, &cleaned);
                        }
                    }
            }
        }
    }

    fn load_history_from_db(&self) -> Result<Vec<HistoryItem>> {
        let conn = rusqlite::Connection::open(&self.db_path)?;
        let mut stmt = conn.prepare(
            "SELECT id, title, file_path, date, duration_seconds, file_size_bytes FROM history ORDER BY position ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(HistoryItem {
                id: row.get(0)?,
                title: row.get(1)?,
                file_path: row.get(2)?,
                date: row.get(3)?,
                duration_seconds: row.get::<_, i64>(4).unwrap_or(0).max(0) as u64,
                file_size_bytes: row.get::<_, i64>(5).unwrap_or(0).max(0) as u64,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    fn replace_history_in_db(&self, items: &[HistoryItem]) -> Result<()> {
        let mut conn = rusqlite::Connection::open(&self.db_path)?;
        let tx = conn.transaction()?;

        let mut existing_ids = std::collections::HashSet::new();
        {
            let mut stmt = tx.prepare("SELECT id FROM history")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            for id in rows.flatten() {
                existing_ids.insert(id);
            }
        }

        let new_ids: std::collections::HashSet<&str> = items.iter().map(|i| i.id.as_str()).collect();
        {
            let mut del_stmt = tx.prepare("DELETE FROM history WHERE id = ?1")?;
            for old_id in existing_ids {
                if !new_ids.contains(old_id.as_str()) {
                    del_stmt.execute(rusqlite::params![old_id])?;
                }
            }
        }

        {
            let mut stmt = tx.prepare(
                "INSERT OR REPLACE INTO history (position, id, title, file_path, date, duration_seconds, file_size_bytes)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            for (idx, item) in items.iter().enumerate() {
                stmt.execute(rusqlite::params![
                    idx as i64,
                    item.id,
                    item.title,
                    item.file_path,
                    item.date,
                    item.duration_seconds as i64,
                    item.file_size_bytes as i64,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    fn upsert_history_in_db(&self, items: &[HistoryItem]) -> Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        let mut conn = rusqlite::Connection::open(&self.db_path)?;
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT OR REPLACE INTO history (position, id, title, file_path, date, duration_seconds, file_size_bytes)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            for (idx, item) in items.iter().enumerate() {
                stmt.execute(rusqlite::params![
                    -(items.len() as i64) + (idx as i64),
                    item.id,
                    item.title,
                    item.file_path,
                    item.date,
                    item.duration_seconds as i64,
                    item.file_size_bytes as i64,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    fn write_atomic(path: &PathBuf, data: &str) -> Result<()> {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let tmp_path = path.with_extension("json.tmp");
        fs::write(&tmp_path, data)?;
        if let Err(_e) = fs::rename(&tmp_path, path) {
            // Fallback on Windows if target exists and filesystem refuses atomic rename over open target
            fs::write(path, data)?;
            let _ = fs::remove_file(&tmp_path);
        }
        Ok(())
    }

    pub fn load_config(&self) -> AppConfig {
        let _guard = self.config_lock.lock();
        self.load_config_unlocked()
    }

    fn load_config_unlocked(&self) -> AppConfig {
        let mut cfg = if let Ok(data) = fs::read_to_string(&self.config_path) {
            match serde_json::from_str::<AppConfig>(&data) {
                Ok(parsed) => parsed,
                Err(e) => {
                    eprintln!("[Storage] Error leyendo config.json ({}): respaldando antes de usar default", e);
                    let ts = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let backup = self.config_path.with_extension(format!("corrupt.{}.json", ts));
                    let _ = fs::copy(&self.config_path, backup);
                    AppConfig::default()
                }
            }
        } else {
            AppConfig::default()
        };
        if cfg.history.is_empty() {
            match self.load_history_from_db() {
                Ok(items) => {
                    self.history_db_load_failed.store(false, std::sync::atomic::Ordering::SeqCst);
                    cfg.history = items;
                }
                Err(e) => {
                    self.history_db_load_failed.store(true, std::sync::atomic::Ordering::SeqCst);
                    eprintln!("[Storage] Error leyendo historial desde SQLite: {}", e);
                }
            }
        }
        cfg
    }

    pub fn save_config(&self, config: &AppConfig) -> Result<()> {
        let _guard = self.config_lock.lock();
        if self.history_db_load_failed.load(std::sync::atomic::Ordering::SeqCst) {
            self.upsert_history_in_db(&config.history)?;
        } else {
            self.replace_history_in_db(&config.history)?;
        }
        let mut disk_cfg = config.clone();
        disk_cfg.history.clear();
        let data = serde_json::to_string_pretty(&disk_cfg)?;
        Self::write_atomic(&self.config_path, &data)
    }

    pub fn update_config<F>(&self, f: F) -> Result<AppConfig>
    where
        F: FnOnce(&mut AppConfig),
    {
        let _guard = self.config_lock.lock();
        let mut cfg = self.load_config_unlocked();
        f(&mut cfg);
        if self.history_db_load_failed.load(std::sync::atomic::Ordering::SeqCst) {
            self.upsert_history_in_db(&cfg.history)?;
        } else {
            self.replace_history_in_db(&cfg.history)?;
        }
        let mut disk_cfg = cfg.clone();
        disk_cfg.history.clear();
        let data = serde_json::to_string_pretty(&disk_cfg)?;
        Self::write_atomic(&self.config_path, &data)?;
        Ok(cfg)
    }

    pub fn load_stats(&self) -> AppStats {
        let _guard = self.stats_lock.lock();
        self.load_stats_unlocked()
    }

    fn load_stats_unlocked(&self) -> AppStats {
        if let Ok(data) = fs::read_to_string(&self.stats_path) {
            if let Ok(stats) = serde_json::from_str::<AppStats>(&data) {
                return stats;
            }
        }
        AppStats::default()
    }

    pub fn save_stats(&self, stats: &AppStats) -> Result<()> {
        let _guard = self.stats_lock.lock();
        self.save_stats_unlocked(stats)
    }

    fn save_stats_unlocked(&self, stats: &AppStats) -> Result<()> {
        let data = serde_json::to_string_pretty(stats)?;
        Self::write_atomic(&self.stats_path, &data)
    }

    pub fn record_stat(&self, platform: &str, bytes: u64, is_clip: bool) -> Result<AppStats> {
        let _guard = self.stats_lock.lock();
        let mut stats = self.load_stats_unlocked();
        stats.total_downloads += 1;
        stats.total_bytes_downloaded += bytes;
        if is_clip {
            stats.total_clips_exported += 1;
        }
        match platform.to_lowercase().as_str() {
            "twitch" => stats.twitch_downloads += 1,
            "kick" => stats.kick_downloads += 1,
            _ => stats.web_downloads += 1,
        }
        self.save_stats_unlocked(&stats)?;
        Ok(stats)
    }

    pub fn get_free_disk_bytes(path: &str) -> Option<u64> {
        #[cfg(target_os = "windows")]
        {
            use std::ffi::OsStr;
            use std::os::windows::ffi::OsStrExt;
            #[link(name = "kernel32")]
            extern "system" {
                fn GetDiskFreeSpaceExW(
                    lpDirectoryName: *const u16,
                    lpFreeBytesAvailableToCaller: *mut u64,
                    lpTotalNumberOfBytes: *mut u64,
                    lpTotalNumberOfFreeBytes: *mut u64,
                ) -> i32;
            }
            let p = std::path::Path::new(path);
            let probe_path = if p.exists() {
                p.to_path_buf()
            } else {
                p.parent().filter(|par| par.exists()).map(|par| par.to_path_buf()).unwrap_or_else(|| p.to_path_buf())
            };
            let wide: Vec<u16> = OsStr::new(probe_path.as_os_str())
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let mut free_avail: u64 = 0;
            let mut total_bytes: u64 = 0;
            let mut total_free: u64 = 0;
            let ok = unsafe {
                GetDiskFreeSpaceExW(
                    wide.as_ptr(),
                    &mut free_avail,
                    &mut total_bytes,
                    &mut total_free,
                )
            };
            if ok != 0 {
                return Some(free_avail);
            }
            None
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = path;
            None
        }
    }
}

impl Default for StorageManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corrupt_or_unreadable_db_does_not_wipe_history_on_save() {
        let dir = std::env::temp_dir().join(format!(
            "twikhub_storage_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let mgr = StorageManager::with_dir(dir.clone());
        let mut cfg = mgr.load_config();
        cfg.history.push(HistoryItem {
            id: "hist_1".to_string(),
            title: "Test Stream".to_string(),
            file_path: "D:\\Videos\\test.mp4".to_string(),
            date: "2026-12-21".to_string(),
            duration_seconds: 120,
            file_size_bytes: 1024,
        });
        mgr.save_config(&cfg).unwrap();

        // Corrupt/replace DB temporarily to simulate read failure
        let db_backup = dir.join("twikhub.db.bak");
        fs::rename(&mgr.db_path, &db_backup).unwrap();
        fs::write(&mgr.db_path, b"not a sqlite database").unwrap();

        let degraded = mgr.load_config();
        assert!(degraded.history.is_empty());
        assert!(mgr.history_db_load_failed.load(std::sync::atomic::Ordering::SeqCst));

        // Saving config while DB read failed must NOT wipe the restored DB
        let _ = mgr.save_config(&degraded);

        // Restore real DB and verify row is still intact
        fs::remove_file(&mgr.db_path).unwrap();
        fs::rename(&db_backup, &mgr.db_path).unwrap();
        let recovered = mgr.load_config();
        assert_eq!(recovered.history.len(), 1);
        assert_eq!(recovered.history[0].id, "hist_1");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn exclusive_db_lock_upserts_new_items_without_wiping_50_rows_and_allows_normal_delete() {
        let dir = std::env::temp_dir().join(format!(
            "twikhub_storage_lock_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let mgr = StorageManager::with_dir(dir.clone());
        let mut cfg = mgr.load_config();
        for i in 1..=50 {
            cfg.history.push(HistoryItem {
                id: format!("hist_{}", i),
                title: format!("Stream {}", i),
                file_path: format!("D:\\Videos\\stream_{}.mp4", i),
                date: "2026-12-28".to_string(),
                duration_seconds: 100,
                file_size_bytes: 2048,
            });
        }
        mgr.save_config(&cfg).unwrap();

        // Acquire real exclusive SQLite lock so load_history_from_db fails
        let lock_conn = rusqlite::Connection::open(&mgr.db_path).unwrap();
        lock_conn.execute_batch("BEGIN EXCLUSIVE;").unwrap();

        let mut degraded = mgr.load_config();
        assert!(degraded.history.is_empty());
        assert!(mgr.history_db_load_failed.load(std::sync::atomic::Ordering::SeqCst));

        // Add 1 new item while flag is true, then release lock and save
        degraded.history.push(HistoryItem {
            id: "hist_51".to_string(),
            title: "Stream 51".to_string(),
            file_path: "D:\\Videos\\stream_51.mp4".to_string(),
            date: "2026-12-28".to_string(),
            duration_seconds: 120,
            file_size_bytes: 4096,
        });
        drop(lock_conn);

        mgr.save_config(&degraded).unwrap();
        // Flag stays true until a successful load clears it
        assert!(mgr.history_db_load_failed.load(std::sync::atomic::Ordering::SeqCst));

        // a) & c) Reload clears flag and preserves all 51 rows
        let mut reloaded = mgr.load_config();
        assert!(!mgr.history_db_load_failed.load(std::sync::atomic::Ordering::SeqCst));
        assert_eq!(reloaded.history.len(), 51);
        assert!(reloaded.history.iter().any(|h| h.id == "hist_51"));

        // b) Normal flow (flag == false): deleting 2 items leaves 49
        reloaded.history.retain(|h| h.id != "hist_1" && h.id != "hist_51");
        mgr.save_config(&reloaded).unwrap();
        let after_delete = mgr.load_config();
        assert_eq!(after_delete.history.len(), 49);

        let _ = fs::remove_dir_all(&dir);
    }
}
