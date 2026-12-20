use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration as StdDuration, SystemTime};

use serde::{Deserialize, Serialize};

use crate::engine::FfmpegEngine;
use crate::services::AppConfig;

pub const TWIKHUB_AUMID: &str = "com.devlollirot.twikhub";
const BUNDLED_ICON_PNG: &[u8] = include_bytes!("../../icons/128x128.png");

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NotificationCategory {
    LiveStream,
    Daemon,
    DownloadComplete,
    StudioExport,
    Error,
    Test,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowsNotificationRequest {
    pub category: NotificationCategory,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub subtext: Option<String>,
    #[serde(default)]
    pub icon_url: Option<String>,
    #[serde(default)]
    pub hero_url: Option<String>,
    #[serde(default)]
    pub force: bool,
}

pub struct NotificationService {
    cache_dir: PathBuf,
    default_icon_path: PathBuf,
    client: reqwest::Client,
    ffmpeg: Arc<FfmpegEngine>,
}

impl NotificationService {
    pub fn new(ffmpeg: Arc<FfmpegEngine>) -> Self {
        let base_dir = dirs::data_local_dir()
            .or_else(dirs::config_dir)
            .unwrap_or_else(std::env::temp_dir)
            .join("TwikHub")
            .join("notif_cache");

        let _ = std::fs::create_dir_all(&base_dir);

        let default_icon_path = base_dir.join("twikhub_icon.png");
        if !default_icon_path.exists() {
            let _ = std::fs::write(&default_icon_path, BUNDLED_ICON_PNG);
        }

        let client = reqwest::Client::builder()
            .timeout(StdDuration::from_secs(5))
            .build()
            .unwrap_or_default();

        let service = Self {
            cache_dir: base_dir,
            default_icon_path,
            client,
            ffmpeg,
        };

        #[cfg(windows)]
        service.ensure_aumid_registered();

        service
    }

    #[cfg(windows)]
    fn ensure_aumid_registered(&self) {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let reg_key = format!(r"HKCU\Software\Classes\AppUserModelId\{}", TWIKHUB_AUMID);
        let icon_str = Self::strip_unc_prefix(&self.default_icon_path);

        let mut cmd1 = std::process::Command::new("reg.exe");
        cmd1.args(["add", &reg_key, "/v", "DisplayName", "/t", "REG_SZ", "/d", "TwikHub", "/f"]);
        cmd1.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd1.output();

        let mut cmd2 = std::process::Command::new("reg.exe");
        cmd2.args(["add", &reg_key, "/v", "IconUri", "/t", "REG_SZ", "/d", &icon_str, "/f"]);
        cmd2.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd2.output();
    }

    fn strip_unc_prefix(path: &Path) -> String {
        let s = path.to_string_lossy().to_string();
        s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
    }

    fn is_enabled_for(cfg: &AppConfig, category: &NotificationCategory, force: bool) -> bool {
        if force || *category == NotificationCategory::Test {
            return true;
        }
        if !cfg.win_notifications_enabled {
            return false;
        }
        match category {
            NotificationCategory::LiveStream => cfg.notify_live_streams,
            NotificationCategory::Daemon => cfg.notify_daemon_events,
            NotificationCategory::DownloadComplete => cfg.notify_download_complete,
            NotificationCategory::StudioExport => cfg.notify_studio_exports,
            NotificationCategory::Error => cfg.notify_errors,
            NotificationCategory::Test => true,
        }
    }

    fn prune_old_cache(&self) {
        let Ok(entries) = std::fs::read_dir(&self.cache_dir) else {
            return;
        };
        let cutoff = SystemTime::now() - StdDuration::from_secs(6 * 3600);
        for entry in entries.flatten() {
            let path = entry.path();
            if path == self.default_icon_path {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                if let Ok(modified) = meta.modified() {
                    if modified < cutoff {
                        let _ = std::fs::remove_file(path);
                    }
                }
            }
        }
    }

    async fn fetch_image_for_toast(&self, url: &str, prefix: &str) -> Option<PathBuf> {
        let trimmed = url.trim();
        if trimmed.is_empty() || (!trimmed.starts_with("https://") && !trimmed.starts_with("http://")) {
            return None;
        }

        let mut hasher = DefaultHasher::new();
        trimmed.hash(&mut hasher);
        let hash = hasher.finish();
        let target_jpg = self.cache_dir.join(format!("{}_{:x}.jpg", prefix, hash));
        let target_png = self.cache_dir.join(format!("{}_{:x}.png", prefix, hash));

        // Reuse fresh cached file (< 15s) to avoid duplicate downloads
        for candidate in [&target_png, &target_jpg] {
            if let Ok(meta) = std::fs::metadata(candidate) {
                if let Ok(mod_time) = meta.modified() {
                    if mod_time.elapsed().unwrap_or(StdDuration::from_secs(999)) < StdDuration::from_secs(15) {
                        return Some(candidate.clone());
                    }
                }
            }
        }

        let mut req = self.client.get(trimmed).header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        );
        if trimmed.contains("kick.com") {
            req = req
                .header(reqwest::header::REFERER, "https://kick.com/")
                .header(reqwest::header::ORIGIN, "https://kick.com");
        }

        let bytes = match req.send().await {
            Ok(resp) if resp.status().is_success() => resp.bytes().await.ok()?.to_vec(),
            _ => return None,
        };

        if bytes.is_empty() {
            return None;
        }

        // Windows Toast Shell does not reliably decode WebP images; transcode WebP -> JPEG via FFmpeg
        let is_webp = bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP";
        if is_webp {
            let unique_ns = SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let temp_webp = self
                .cache_dir
                .join(format!("{}_{:x}_{}_{}.webp", prefix, hash, std::process::id(), unique_ns));
            if tokio::fs::write(&temp_webp, &bytes).await.is_ok() {
                let mut cmd = tokio::process::Command::new(self.ffmpeg.get_path());
                #[cfg(windows)]
                cmd.creation_flags(0x08000000);
                cmd.arg("-y")
                    .arg("-loglevel")
                    .arg("error")
                    .arg("-i")
                    .arg(&temp_webp)
                    .arg("-frames:v")
                    .arg("1")
                    .arg(&target_jpg);

                let ok = cmd.output().await.map(|o| o.status.success()).unwrap_or(false);
                let _ = tokio::fs::remove_file(&temp_webp).await;
                if ok && target_jpg.exists() {
                    return Some(target_jpg);
                }
            }
            return None;
        }

        let is_png = bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n";
        let final_path = if is_png {
            self.cache_dir.join(format!("{}_{:x}.png", prefix, hash))
        } else {
            target_jpg
        };

        if tokio::fs::write(&final_path, &bytes).await.is_ok() {
            Some(final_path)
        } else {
            None
        }
    }

    pub async fn notify(&self, cfg: &AppConfig, req: WindowsNotificationRequest) -> Result<(), String> {
        if !Self::is_enabled_for(cfg, &req.category, req.force) {
            return Ok(());
        }

        self.prune_old_cache();

        let icon_future = async {
            match req.icon_url.as_deref() {
                Some(u) if !u.trim().is_empty() => self.fetch_image_for_toast(u, "avatar").await,
                _ => None,
            }
        };
        let hero_future = async {
            match req.hero_url.as_deref() {
                Some(u) if !u.trim().is_empty() => self.fetch_image_for_toast(u, "hero").await,
                _ => None,
            }
        };

        let (icon_path_opt, hero_path_opt) = tokio::join!(icon_future, hero_future);
        let default_icon = self.default_icon_path.clone();
        let with_sound = cfg.notify_sound;
        let is_long = matches!(req.category, NotificationCategory::Error | NotificationCategory::Daemon);

        #[cfg(windows)]
        {
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                use tauri_winrt_notification::{Duration, IconCrop, Sound, Toast};

                let icon_file = icon_path_opt.unwrap_or(default_icon);
                let icon_clean = PathBuf::from(Self::strip_unc_prefix(&icon_file));
                let hero_clean = hero_path_opt.map(|p| PathBuf::from(Self::strip_unc_prefix(&p)));

                let build_and_show = |app_id: &str| {
                    let mut toast = Toast::new(app_id)
                        .title(&req.title)
                        .text1(&req.body)
                        .duration(if is_long { Duration::Long } else { Duration::Short })
                        .sound(if with_sound { Some(Sound::Default) } else { None });

                    if let Some(ref sub) = req.subtext {
                        if !sub.trim().is_empty() {
                            toast = toast.text2(sub);
                        }
                    }
                    if icon_clean.exists() {
                        toast = toast.icon(&icon_clean, IconCrop::Circular, "TwikHub");
                    }
                    if let Some(ref h) = hero_clean {
                        if h.exists() {
                            toast = toast.hero(h, "Vista previa");
                        }
                    }

                    toast.show()
                };

                if let Err(primary_err) = build_and_show(TWIKHUB_AUMID) {
                    build_and_show(Toast::POWERSHELL_APP_ID)
                        .map_err(|e| format!("Error WinRT Toast ({:?}): {:?}", primary_err, e))?;
                }
                Ok(())
            })
            .await
            .map_err(|e| format!("Join error: {}", e))??;
        }

        #[cfg(not(windows))]
        let _ = (icon_path_opt, hero_path_opt, with_sound, is_long, req);

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_notification_toggles_and_unc_strip() {
        let mut cfg = AppConfig::default();
        assert!(NotificationService::is_enabled_for(&cfg, &NotificationCategory::LiveStream, false));
        assert!(NotificationService::is_enabled_for(&cfg, &NotificationCategory::Daemon, false));

        cfg.notify_live_streams = false;
        assert!(!NotificationService::is_enabled_for(&cfg, &NotificationCategory::LiveStream, false));
        assert!(NotificationService::is_enabled_for(&cfg, &NotificationCategory::Daemon, false));

        cfg.win_notifications_enabled = false;
        assert!(!NotificationService::is_enabled_for(&cfg, &NotificationCategory::Daemon, false));
        assert!(NotificationService::is_enabled_for(&cfg, &NotificationCategory::Test, false));
        assert!(NotificationService::is_enabled_for(&cfg, &NotificationCategory::Daemon, true));

        assert_eq!(
            NotificationService::strip_unc_prefix(Path::new(r"\\?\C:\Users\test\icon.png")),
            r"C:\Users\test\icon.png"
        );
    }
}
