use super::*;
use anyhow::{anyhow, Result};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tokio::sync::Semaphore;

const MAX_SPRITE_CACHE_ENTRIES: usize = 200;

static SPRITE_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

fn sprite_semaphore() -> &'static Semaphore {
    SPRITE_SEMAPHORE.get_or_init(|| Semaphore::new(1))
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SeekSpriteResult {
    pub data_url: String,
    pub cols: u32,
    pub rows: u32,
    pub thumb_w: u32,
    pub thumb_h: u32,
    pub interval_sec: u32,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct CachedSpriteMeta {
    cols: u32,
    rows: u32,
    thumb_w: u32,
    thumb_h: u32,
    interval_sec: u32,
}

pub fn compute_sprite_layout(duration_sec: f64, src_w: u32, src_h: u32) -> (u32, u32, u32, u32, u32) {
    let dur = duration_sec.max(1.0);
    let interval_sec = ((dur / 100.0).ceil() as u32).max(5);
    let count = ((dur / (interval_sec as f64)).ceil() as u32).clamp(1, 120);
    let cols = ((count as f64).sqrt().ceil() as u32).clamp(1, 10);
    let rows = count.div_ceil(cols).max(1);
    let thumb_w = 160u32;
    let sw = src_w.max(16) as f64;
    let sh = src_h.max(16) as f64;
    let mut thumb_h = ((thumb_w as f64) * sh / sw).round() as u32;
    if thumb_h % 2 != 0 {
        thumb_h += 1;
    }
    thumb_h = thumb_h.clamp(60, 320);
    (interval_sec, cols, rows, thumb_w, thumb_h)
}

fn sprite_cache_dir() -> PathBuf {
    let dir = dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("TwikHub")
        .join("sprite_cache");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn sprite_cache_key(resolved: &str) -> Option<String> {
    let meta = std::fs::metadata(resolved).ok()?;
    let size = meta.len();
    let mtime_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let key_input = format!("{}|{}|{}", resolved, size, mtime_nanos);
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in key_input.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    Some(format!("{:016x}", hash))
}

fn is_valid_jpeg(bytes: &[u8]) -> bool {
    bytes.len() >= 4
        && bytes[0] == 0xFF
        && bytes[1] == 0xD8
        && bytes[bytes.len() - 2] == 0xFF
        && bytes[bytes.len() - 1] == 0xD9
}

fn prune_sprite_cache(cache_dir: &Path, max_entries: usize) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, std::time::SystemTime)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) != Some("jpg") {
                return None;
            }
            let mtime = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .unwrap_or(std::time::UNIX_EPOCH);
            Some((p, mtime))
        })
        .collect();
    if files.len() <= max_entries {
        return;
    }
    files.sort_by_key(|(_, mtime)| *mtime);
    let to_remove = files.len() - max_entries;
    for (old_jpg, _) in files.into_iter().take(to_remove) {
        let _ = std::fs::remove_file(&old_jpg);
        let old_json = old_jpg.with_extension("json");
        let _ = std::fs::remove_file(&old_json);
    }
}

impl FfmpegEngine {
    pub async fn generate_seek_sprite_in_dir(
        &self,
        input: &str,
        cache_dir: &Path,
        max_cache_entries: usize,
    ) -> Result<SeekSpriteResult> {
        let resolved = self.resolve_video_path(input);
        if !Path::new(&resolved).is_file() {
            return Err(anyhow!("El archivo multimedia no existe"));
        }

        let cache_key = sprite_cache_key(&resolved);
        if let Some(ref key) = cache_key {
            let jpg_path = cache_dir.join(format!("{}.jpg", key));
            let json_path = cache_dir.join(format!("{}.json", key));
            if let (Ok(jpg_bytes), Ok(meta_str)) = (std::fs::read(&jpg_path), std::fs::read_to_string(&json_path)) {
                if is_valid_jpeg(&jpg_bytes) {
                    if let Ok(meta) = serde_json::from_str::<CachedSpriteMeta>(&meta_str) {
                        return Ok(SeekSpriteResult {
                            data_url: format!("data:image/jpeg;base64,{}", base64_encode(&jpg_bytes)),
                            cols: meta.cols,
                            rows: meta.rows,
                            thumb_w: meta.thumb_w,
                            thumb_h: meta.thumb_h,
                            interval_sec: meta.interval_sec,
                        });
                    }
                }
            }
        }

        let _permit = sprite_semaphore()
            .acquire()
            .await
            .map_err(|_| anyhow!("Semáforo de sprites cerrado"))?;

        // Probe duration & dimensions once via ffmpeg -i
        let mut probe_cmd = self.create_command_with_priority(true);
        probe_cmd.args(["-hide_banner", "-i", &resolved]);
        let probe_out = probe_cmd.output().await?;
        let stderr = String::from_utf8_lossy(&probe_out.stderr);
        let meta = Self::parse_video_metadata_from_stderr(&stderr, resolved.clone());
        if meta.duration_seconds <= 0.5 {
            return Err(anyhow!("No se pudo determinar la duración del vídeo"));
        }

        let (interval_sec, cols, rows, thumb_w, thumb_h) =
            compute_sprite_layout(meta.duration_seconds, meta.width, meta.height);

        let vf = format!(
            "fps=1/{},scale={}:{}:flags=fast_bilinear,tile={}x{}",
            interval_sec, thumb_w, thumb_h, cols, rows
        );

        let tmp_jpg = std::env::temp_dir().join(format!(
            "twikhub_sprite_{}_{}.jpg",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));

        let mut cmd = self.create_command_with_priority(true);
        cmd.args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-skip_frame",
            "nokey",
            "-i",
            &resolved,
            "-vf",
            &vf,
            "-frames:v",
            "1",
            "-q:v",
            "5",
        ])
        .arg(&tmp_jpg);

        let out = cmd.output().await?;
        let bytes = std::fs::read(&tmp_jpg).unwrap_or_default();
        let _ = std::fs::remove_file(&tmp_jpg);

        if !out.status.success() || !is_valid_jpeg(&bytes) {
            return Err(anyhow!("No se pudo generar el sprite de previsualización"));
        }

        if let Some(ref key) = cache_key {
            let _ = std::fs::create_dir_all(cache_dir);
            let final_jpg = cache_dir.join(format!("{}.jpg", key));
            let final_json = cache_dir.join(format!("{}.json", key));
            let tmp_cache_jpg = cache_dir.join(format!("{}.jpg.tmp", key));
            let tmp_cache_json = cache_dir.join(format!("{}.json.tmp", key));

            let meta_json = CachedSpriteMeta {
                cols,
                rows,
                thumb_w,
                thumb_h,
                interval_sec,
            };
            if let Ok(json_str) = serde_json::to_string(&meta_json) {
                if std::fs::write(&tmp_cache_jpg, &bytes).is_ok()
                    && std::fs::write(&tmp_cache_json, json_str).is_ok()
                {
                    let _ = std::fs::rename(&tmp_cache_jpg, &final_jpg);
                    let _ = std::fs::rename(&tmp_cache_json, &final_json);
                    prune_sprite_cache(cache_dir, max_cache_entries);
                } else {
                    let _ = std::fs::remove_file(&tmp_cache_jpg);
                    let _ = std::fs::remove_file(&tmp_cache_json);
                }
            }
        }

        Ok(SeekSpriteResult {
            data_url: format!("data:image/jpeg;base64,{}", base64_encode(&bytes)),
            cols,
            rows,
            thumb_w,
            thumb_h,
            interval_sec,
        })
    }

    pub async fn generate_seek_sprite(&self, input: &str) -> Result<SeekSpriteResult> {
        let dir = sprite_cache_dir();
        self.generate_seek_sprite_in_dir(input, &dir, MAX_SPRITE_CACHE_ENTRIES)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_grid_and_interval_properly() {
        // 60s -> 5s min interval -> 12 thumbs -> 4x3 grid
        let (int60, c60, r60, w60, h60) = compute_sprite_layout(60.0, 1280, 720);
        assert_eq!(int60, 5);
        assert_eq!(w60, 160);
        assert_eq!(h60, 90);
        assert!(c60 * r60 >= 12);

        // 4h (14400s) -> 144s interval -> <=100 thumbs -> 10x10 grid
        let (int4h, c4h, r4h, _, _) = compute_sprite_layout(14400.0, 1920, 1080);
        assert_eq!(int4h, 144);
        assert_eq!(c4h, 10);
        assert_eq!(r4h, 10);
    }

    #[tokio::test]
    async fn generates_valid_jpeg_sprite_and_tests_cache_hit_invalidation_prune() {
        let ffmpeg = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("ffmpeg.exe");
        let ffprobe = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("ffprobe.exe");
        if !ffmpeg.is_file() || !ffprobe.is_file() {
            return;
        }

        let tmp = std::env::temp_dir().join("twikhub_sprite_test");
        let cache_dir = tmp.join("cache");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&cache_dir).unwrap();

        let vid = tmp.join("test_60s.mp4");
        let gen = tokio::process::Command::new(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30",
                "-t", "60", "-g", "30", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            ])
            .arg(&vid)
            .status()
            .await
            .unwrap();
        assert!(gen.success());

        let engine = FfmpegEngine::new();
        let res1 = engine
            .generate_seek_sprite_in_dir(vid.to_str().unwrap(), &cache_dir, 2)
            .await
            .expect("sprite 1");
        assert!(res1.data_url.starts_with("data:image/jpeg;base64,"));
        assert_eq!(res1.interval_sec, 5);

        // Verify JPEG dimensions via ffprobe
        let b64_part = res1.data_url.trim_start_matches("data:image/jpeg;base64,");
        use base64::Engine as _;
        let raw_jpg = base64::engine::general_purpose::STANDARD.decode(b64_part).unwrap();
        assert!(is_valid_jpeg(&raw_jpg));
        let check_jpg = tmp.join("check.jpg");
        std::fs::write(&check_jpg, &raw_jpg).unwrap();
        let probe = tokio::process::Command::new(&ffprobe)
            .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x"])
            .arg(&check_jpg)
            .output()
            .await
            .unwrap();
        assert!(probe.status.success());
        let dims = String::from_utf8_lossy(&probe.stdout).trim().to_string();
        assert_eq!(dims, format!("{}x{}", res1.cols * res1.thumb_w, res1.rows * res1.thumb_h));

        // Cache hit: same key exists
        let cached_files_before: Vec<_> = std::fs::read_dir(&cache_dir)
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("jpg"))
            .collect();
        assert_eq!(cached_files_before.len(), 1);
        let key_before = cached_files_before[0].file_name();

        let res2 = engine
            .generate_seek_sprite_in_dir(vid.to_str().unwrap(), &cache_dir, 2)
            .await
            .expect("sprite cache hit");
        assert_eq!(res2.data_url, res1.data_url);

        // Invalidation when file mtime/size changes (touch/append)
        std::thread::sleep(std::time::Duration::from_millis(50));
        let vid2 = tmp.join("test_60s_b.mp4");
        std::fs::copy(&vid, &vid2).unwrap();
        let _ = engine
            .generate_seek_sprite_in_dir(vid2.to_str().unwrap(), &cache_dir, 1)
            .await
            .expect("sprite prune");
        let cached_files_after: Vec<_> = std::fs::read_dir(&cache_dir)
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("jpg"))
            .collect();
        assert_eq!(cached_files_after.len(), 1, "prune must enforce max_cache_entries=1");
        assert_ne!(cached_files_after[0].file_name(), key_before);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
