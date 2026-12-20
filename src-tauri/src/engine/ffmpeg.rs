use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};
use tokio::process::{Child, ChildStdin, Command};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SubtitleAlphaProgress {
    pub percent: f64,
    pub current_seconds: f64,
    pub total_seconds: f64,
    pub fps: f64,
    pub status: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ProClipProgress {
    pub percent: f64,
    pub current_seconds: f64,
    pub total_seconds: f64,
    pub fps: f64,
    pub status: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CompressVideoResult {
    pub output_path: String,
    pub original_bytes: u64,
    pub compressed_bytes: u64,
    pub saved_percent: f64,
    pub kept_original: bool,
    pub encoder_used: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CompressProgress {
    pub job_id: String,
    pub percent: f64,
    pub current_seconds: f64,
    pub total_seconds: f64,
    pub fps: f64,
    #[serde(default)]
    pub speed: f64,
    #[serde(default)]
    pub eta_seconds: f64,
    pub output_bytes: u64,
    pub status: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct CompressAdvancedOptions {
    #[serde(default)]
    pub encoder_preset: Option<String>, // "ultrafast" | "fast" | "medium" | "slow" | "veryslow"
    #[serde(default)]
    pub encoder_mode: Option<String>,   // "auto" | "gpu" | "cpu"
    #[serde(default)]
    pub bit_depth: Option<String>,      // "8bit" | "10bit"
    #[serde(default)]
    pub encoder_tune: Option<String>,   // "none" | "film" | "animation" | "grain" | "fastdecode" | "zerolatency"
    #[serde(default)]
    pub max_height: Option<u32>,        // 2160 | 1440 | 1080 | 720 | 480
    #[serde(default)]
    pub max_fps: Option<u32>,           // 60 | 30 | 24
    #[serde(default)]
    pub fps_mode: Option<String>,       // "source" | "peak" | "cfr"
    #[serde(default)]
    pub scale_algorithm: Option<String>, // "bicubic" | "lanczos"
    #[serde(default)]
    pub crop: Option<String>,           // "top:bottom:left:right" or "16:9" | "9:16" | "1:1" | "4:3"
    #[serde(default)]
    pub rotate: Option<u32>,            // 0 | 90 | 180 | 270
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default)]
    pub sharpen: Option<String>,        // "none" | "light" | "medium" | "strong"
    #[serde(default)]
    pub denoise_level: Option<String>,  // "none" | "light" | "medium" | "strong"
    #[serde(default)]
    pub deinterlace_mode: Option<String>, // "none" | "decomb" | "yadif"
    #[serde(default)]
    pub force_bt709: bool,
    #[serde(default)]
    pub brightness: Option<f64>,        // -0.3 .. 0.3
    #[serde(default)]
    pub contrast: Option<f64>,          // 0.5 .. 1.5
    #[serde(default)]
    pub saturation: Option<f64>,        // 0.0 .. 2.0
    #[serde(default)]
    pub audio_mode: Option<String>,     // "aac_auto" | "copy" | "aac_320" | "aac_256" | "aac_192" | "aac_128" | "aac_96" | "opus_128" | "opus_96" | "opus_64" | "ac3_384" | "flac" | "none"
    #[serde(default)]
    pub audio_channels: Option<String>, // "original" | "stereo" | "mono"
    #[serde(default)]
    pub container: Option<String>,      // "mp4" | "mkv" | "webm"
    #[serde(default)]
    pub subtitle_path: Option<String>,
    #[serde(default)]
    pub subtitle_mode: Option<String>,  // "none" | "burn" | "embed"
    #[serde(default)]
    pub denoise: bool,
    #[serde(default)]
    pub deinterlace: bool,
    #[serde(default)]
    pub strip_metadata: bool,
    #[serde(default = "default_true")]
    pub keep_chapters: bool,
    #[serde(default = "default_true")]
    pub low_priority: bool,
    #[serde(default)]
    pub preview_start_sec: Option<f64>,
    #[serde(default)]
    pub trim_start: Option<f64>,
    #[serde(default)]
    pub trim_end: Option<f64>,
    #[serde(default)]
    pub replace_original: bool,
    #[serde(default)]
    pub normalize_lufs: Option<f64>, // e.g. -14.0 or -16.0 or -23.0
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SilenceSegment {
    pub start_seconds: f64,
    pub end_seconds: f64,
    pub duration_seconds: f64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct MediaIntegrityResult {
    pub valid: bool,
    pub file_size_bytes: u64,
    pub duration_seconds: f64,
    pub width: u32,
    pub height: u32,
    pub message: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CompressPreviewResult {
    pub sample_path: String,
    pub sample_bytes: u64,
    pub sample_duration: f64,
    pub estimated_total_bytes: u64,
    pub encoder_used: String,
    #[serde(default)]
    pub original_sample_path: String,
    #[serde(default)]
    pub original_sample_bytes: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct VideoCompressionAnalysis {
    pub file_path: String,
    pub file_size_bytes: u64,
    pub duration_seconds: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_codec: String,
    pub current_bitrate_kbps: f64,
    pub recommended_h264_min_kbps: f64,
    pub recommended_hevc_min_kbps: f64,
    pub max_lossless_save_h264_pct: f64,
    pub max_lossless_save_hevc_pct: f64,
    pub already_highly_compressed: bool,
}

fn base64_encode(data: &[u8]) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut result = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        result.push(CHARS[((triple >> 18) & 0x3F) as usize] as char);
        result.push(CHARS[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            result.push(CHARS[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            result.push('=');
        }
        if chunk.len() > 2 {
            result.push(CHARS[(triple & 0x3F) as usize] as char);
        } else {
            result.push('=');
        }
    }
    result
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoMetadata {
    pub duration_seconds: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub resolved_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeadlineParams {
    pub enabled: bool,
    pub text: String,
    pub font_size: u32,
    pub text_color: String,
    pub bg_color: String,
    pub bg_opacity: f64,
    pub position_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalHypeMoment {
    pub start_seconds: f64,
    pub end_seconds: f64,
    pub intensity: u32,
    pub label: String,
    #[serde(default)]
    pub score: f64,
    #[serde(default)]
    pub peak_seconds: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HypeDetectionResult {
    pub waveform: Vec<f64>,
    pub moments: Vec<LocalHypeMoment>,
    pub bucket_interval_seconds: f64,
    pub total_duration_seconds: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilmstripFrame {
    pub timestamp: f64,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProFramingParams {
    pub input_path: String,
    pub output_path: String,
    pub start_seconds: f64,
    pub end_seconds: f64,
    pub mode: String,
    pub cam_box: Option<NormalizedBox>,
    pub game_box: Option<NormalizedBox>,
    pub single_box: Option<NormalizedBox>,
    pub blur_fg_box: Option<NormalizedBox>,
    pub box_16_9: Option<NormalizedBox>,
    pub split_ratio: Option<f64>,
    pub swap_split: Option<bool>,
    pub pip_corner: Option<String>,
    pub blur_intensity: Option<u32>,
    pub blur_dimming: Option<f64>,
    pub divider_thickness: Option<u32>,
    pub divider_color: Option<String>,
    pub headline: Option<HeadlineParams>,
    pub subtitle_text: Option<String>,
    pub subtitle_style: Option<String>,
    pub subtitle_y: Option<u32>,
    pub subtitle_ass_path: Option<String>,
    // NexusClips Zoom & Framing Freedom
    pub cam_zoom: Option<f64>,
    pub game_zoom: Option<f64>,
    pub single_zoom: Option<f64>,
    pub blur_fg_zoom: Option<f64>,
    pub blur_bg_zoom: Option<f64>,
    pub blur_width_pct: Option<f64>,
    pub blur_pos_y: Option<f64>,
    pub pip_x: Option<f64>,
    pub pip_y: Option<f64>,
    pub pip_size: Option<f64>,
    pub pip_shape: Option<String>,
    pub border_radius: Option<u32>,
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub struct FfmpegEngine {
    binary_path: PathBuf,
    active_subtitle_pid: Arc<parking_lot::Mutex<Option<u32>>>,
    subtitle_cancelled: Arc<AtomicBool>,
    pub(crate) active_studio_pid: Arc<parking_lot::Mutex<Option<u32>>>,
    pub(crate) studio_cancelled: Arc<AtomicBool>,
    active_compress_jobs: Arc<parking_lot::Mutex<std::collections::HashMap<String, (Arc<AtomicBool>, Option<u32>)>>>,
    cached_encoder: Arc<parking_lot::RwLock<Option<String>>>,
    cached_hevc_encoder: Arc<parking_lot::RwLock<Option<String>>>,
    cached_av1_encoder: Arc<parking_lot::RwLock<Option<String>>>,
}

impl FfmpegEngine {
    pub fn new() -> Self {
        let binary_path = Self::find_ffmpeg().unwrap_or_else(|_| PathBuf::from("ffmpeg.exe"));
        Self {
            binary_path,
            active_subtitle_pid: Arc::new(parking_lot::Mutex::new(None)),
            subtitle_cancelled: Arc::new(AtomicBool::new(false)),
            active_studio_pid: Arc::new(parking_lot::Mutex::new(None)),
            studio_cancelled: Arc::new(AtomicBool::new(false)),
            active_compress_jobs: Arc::new(parking_lot::Mutex::new(std::collections::HashMap::new())),
            cached_encoder: Arc::new(parking_lot::RwLock::new(None)),
            cached_hevc_encoder: Arc::new(parking_lot::RwLock::new(None)),
            cached_av1_encoder: Arc::new(parking_lot::RwLock::new(None)),
        }
    }

    #[cfg(windows)]
    fn set_pid_suspended(pid: u32, suspend: bool) -> bool {
        type Handle = *mut std::ffi::c_void;
        const PROCESS_SUSPEND_RESUME: u32 = 0x0800;
        extern "system" {
            fn OpenProcess(dwDesiredAccess: u32, bInheritHandle: i32, dwProcessId: u32) -> Handle;
            fn CloseHandle(hObject: Handle) -> i32;
        }
        #[link(name = "ntdll")]
        extern "system" {
            fn NtSuspendProcess(ProcessHandle: Handle) -> i32;
            fn NtResumeProcess(ProcessHandle: Handle) -> i32;
        }
        unsafe {
            let h = OpenProcess(PROCESS_SUSPEND_RESUME, 0, pid);
            if h.is_null() {
                return false;
            }
            let status = if suspend {
                NtSuspendProcess(h)
            } else {
                NtResumeProcess(h)
            };
            CloseHandle(h);
            status == 0
        }
    }

    #[cfg(not(windows))]
    fn set_pid_suspended(_pid: u32, _suspend: bool) -> bool {
        false
    }

    pub fn pause_compress_job(&self, job_id: &str) -> bool {
        let pid_opt = {
            let jobs = self.active_compress_jobs.lock();
            jobs.get(job_id).and_then(|(_, pid)| *pid)
        };
        if let Some(pid) = pid_opt {
            Self::set_pid_suspended(pid, true)
        } else {
            false
        }
    }

    pub fn resume_compress_job(&self, job_id: &str) -> bool {
        let pid_opt = {
            let jobs = self.active_compress_jobs.lock();
            jobs.get(job_id).and_then(|(_, pid)| *pid)
        };
        if let Some(pid) = pid_opt {
            Self::set_pid_suspended(pid, false)
        } else {
            false
        }
    }

    pub fn cancel_compress_job(&self, job_id: &str) -> bool {
        let pid_opt = {
            let jobs = self.active_compress_jobs.lock();
            if let Some((flag, pid)) = jobs.get(job_id) {
                flag.store(true, Ordering::SeqCst);
                *pid
            } else {
                return false;
            }
        };
        if let Some(pid) = pid_opt {
            // Ensure suspended processes are resumed before termination
            let _ = Self::set_pid_suspended(pid, false);
            Self::terminate_process_tree(pid);
        }
        true
    }

    async fn probe_encoder_family(&self, candidates: &[&str], fallback: &str, cache: &Arc<parking_lot::RwLock<Option<String>>>) -> String {
        {
            let read = cache.read();
            if let Some(ref enc) = *read {
                return enc.clone();
            }
        }
        let mut chosen = fallback.to_string();
        for &cand in candidates {
            let mut cmd = self.create_command();
            cmd.args(["-f", "lavfi", "-i", "nullsrc=s=256x256:d=0.04", "-c:v", cand, "-f", "null", "-"]);
            if let Ok(Ok(status)) = tokio::time::timeout(std::time::Duration::from_secs(6), cmd.status()).await {
                if status.success() {
                    chosen = cand.to_string();
                    break;
                }
            }
        }
        let mut write = cache.write();
        *write = Some(chosen.clone());
        chosen
    }

    fn build_encoder_args_with_preset_pro(
        encoder: &str,
        crf: u32,
        speed_preset: &str,
        encoder_tune: Option<&str>,
        use_10bit: bool,
    ) -> Vec<String> {
        let q = crf.clamp(14, 38).to_string();
        let nv_preset = match speed_preset {
            "ultrafast" => "p2",
            "fast" => "p4",
            "slow" | "veryslow" => "p7",
            _ => "p5",
        };
        let sw_preset = match speed_preset {
            "ultrafast" => "veryfast",
            "fast" => "fast",
            "slow" => "slow",
            "veryslow" => "veryslow",
            _ => "medium",
        };
        let svt_preset = match speed_preset {
            "ultrafast" => "10",
            "fast" => "8",
            "slow" => "4",
            "veryslow" => "3",
            _ => "6",
        };
        let amf_quality = match speed_preset {
            "ultrafast" | "fast" => "speed",
            "slow" | "veryslow" => "quality",
            _ => "balanced",
        };

        let mut args = match encoder {
            "h264_nvenc" => vec![
                "-c:v".into(), "h264_nvenc".into(),
                "-preset".into(), nv_preset.into(),
                "-rc".into(), "vbr".into(),
                "-cq".into(), q,
                "-b:v".into(), "0".into(),
                "-rc-lookahead".into(), "32".into(),
                "-spatial-aq".into(), "1".into(),
                "-temporal-aq".into(), "1".into(),
            ],
            "h264_qsv" => vec![
                "-c:v".into(), "h264_qsv".into(),
                "-preset".into(), sw_preset.into(),
                "-global_quality".into(), q,
            ],
            "h264_amf" => vec![
                "-c:v".into(), "h264_amf".into(),
                "-quality".into(), amf_quality.into(),
                "-rc".into(), "cqp".into(),
                "-qp_i".into(), q.clone(),
                "-qp_p".into(), q,
            ],
            "hevc_nvenc" => {
                let mut v = vec![
                    "-c:v".into(), "hevc_nvenc".into(),
                    "-preset".into(), nv_preset.into(),
                    "-rc".into(), "vbr".into(),
                    "-cq".into(), q,
                    "-b:v".into(), "0".into(),
                    "-rc-lookahead".into(), "32".into(),
                    "-spatial-aq".into(), "1".into(),
                    "-temporal-aq".into(), "1".into(),
                    "-tag:v".into(), "hvc1".into(),
                ];
                if use_10bit {
                    v.extend(["-profile:v".into(), "main10".into()]);
                }
                v
            }
            "hevc_qsv" => {
                let mut v = vec![
                    "-c:v".into(), "hevc_qsv".into(),
                    "-preset".into(), sw_preset.into(),
                    "-global_quality".into(), q,
                    "-tag:v".into(), "hvc1".into(),
                ];
                if use_10bit {
                    v.extend(["-profile:v".into(), "main10".into()]);
                }
                v
            }
            "hevc_amf" => {
                let mut v = vec![
                    "-c:v".into(), "hevc_amf".into(),
                    "-quality".into(), amf_quality.into(),
                    "-rc".into(), "cqp".into(),
                    "-qp_i".into(), q.clone(),
                    "-qp_p".into(), q,
                    "-tag:v".into(), "hvc1".into(),
                ];
                if use_10bit {
                    v.extend(["-profile:v".into(), "main10".into()]);
                }
                v
            }
            "av1_nvenc" => vec![
                "-c:v".into(), "av1_nvenc".into(),
                "-preset".into(), nv_preset.into(),
                "-rc".into(), "vbr".into(),
                "-cq".into(), q,
                "-b:v".into(), "0".into(),
                "-rc-lookahead".into(), "32".into(),
                "-spatial-aq".into(), "1".into(),
            ],
            "av1_qsv" => vec![
                "-c:v".into(), "av1_qsv".into(),
                "-preset".into(), sw_preset.into(),
                "-global_quality".into(), q,
            ],
            "av1_amf" => vec![
                "-c:v".into(), "av1_amf".into(),
                "-quality".into(), amf_quality.into(),
                "-rc".into(), "cqp".into(),
                "-qp_i".into(), q.clone(),
                "-qp_p".into(), q,
            ],
            "libsvtav1" => vec![
                "-c:v".into(), "libsvtav1".into(),
                "-preset".into(), svt_preset.into(),
                "-crf".into(), q,
            ],
            "av1_mf" => vec![
                "-c:v".into(), "av1_mf".into(),
                "-q:v".into(), q,
            ],
            "libaom-av1" => {
                let cpu_used = match speed_preset {
                    "ultrafast" => "8",
                    "fast" => "6",
                    "slow" | "veryslow" => "4",
                    _ => "5",
                };
                vec![
                    "-c:v".into(), "libaom-av1".into(),
                    "-crf".into(), q,
                    "-b:v".into(), "0".into(),
                    "-cpu-used".into(), cpu_used.into(),
                    "-row-mt".into(), "1".into(),
                ]
            }
            "libx265" => {
                let mut v = vec![
                    "-c:v".into(), "libx265".into(),
                    "-preset".into(), sw_preset.into(),
                    "-crf".into(), q,
                    "-tag:v".into(), "hvc1".into(),
                ];
                if use_10bit {
                    v.extend(["-profile:v".into(), "main10".into()]);
                }
                v
            }
            _ => vec![
                "-c:v".into(), "libx264".into(),
                "-preset".into(), sw_preset.into(),
                "-crf".into(), q,
            ],
        };

        if let Some(tune) = encoder_tune {
            let valid_tune = match encoder {
                "libx264" => matches!(tune, "film" | "animation" | "grain" | "stillimage" | "fastdecode" | "zerolatency"),
                "libx265" => matches!(tune, "grain" | "fastdecode" | "zerolatency" | "animation"),
                _ => false,
            };
            if valid_tune {
                args.extend(["-tune".into(), tune.into()]);
            }
        }

        args
    }

    fn build_encoder_args_with_preset(encoder: &str, crf: u32, speed_preset: &str) -> Vec<String> {
        Self::build_encoder_args_with_preset_pro(encoder, crf, speed_preset, None, false)
    }

    #[allow(dead_code)]
    fn build_encoder_args(encoder: &str, crf: u32) -> Vec<String> {
        Self::build_encoder_args_with_preset(encoder, crf, "medium")
    }

    pub async fn detect_video_encoder_pro(
        &self,
        codec: &str,
        crf: u32,
        speed_preset: &str,
        encoder_mode: &str,
        encoder_tune: Option<&str>,
        use_10bit: bool,
    ) -> (String, Vec<String>) {
        let enc = if encoder_mode.eq_ignore_ascii_case("cpu") {
            if codec.eq_ignore_ascii_case("av1") {
                self.probe_encoder_family(&["libsvtav1"], "libaom-av1", &Arc::new(parking_lot::RwLock::new(None))).await
            } else if codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265") {
                "libx265".to_string()
            } else {
                "libx264".to_string()
            }
        } else if codec.eq_ignore_ascii_case("av1") {
            self.probe_encoder_family(
                &["av1_nvenc", "av1_qsv", "av1_amf", "av1_mf", "libsvtav1"],
                "libaom-av1",
                &self.cached_av1_encoder,
            ).await
        } else if codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265") {
            self.probe_encoder_family(&["hevc_nvenc", "hevc_qsv", "hevc_amf"], "libx265", &self.cached_hevc_encoder).await
        } else {
            self.probe_encoder_family(&["h264_nvenc", "h264_qsv", "h264_amf"], "libx264", &self.cached_encoder).await
        };
        let args = Self::build_encoder_args_with_preset_pro(&enc, crf, speed_preset, encoder_tune, use_10bit);
        (enc, args)
    }

    pub async fn detect_video_encoder_with_preset(&self, codec: &str, crf: u32, speed_preset: &str) -> (String, Vec<String>) {
        self.detect_video_encoder_pro(codec, crf, speed_preset, "auto", None, false).await
    }

    pub async fn detect_video_encoder_with_options(&self, codec: &str, crf: u32) -> (String, Vec<String>) {
        self.detect_video_encoder_with_preset(codec, crf, "medium").await
    }

    /// Automatically detects the fastest available video encoder on this hardware:
    /// Probes NVIDIA NVENC -> Intel QSV -> AMD AMF -> CPU libx264.
    pub async fn detect_best_video_encoder(&self) -> (String, Vec<String>) {
        self.detect_video_encoder_with_options("h264", 21).await
    }

    pub(crate) fn terminate_process_tree(pid: u32) {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut k = std::process::Command::new("taskkill");
            k.args(["/PID", &pid.to_string(), "/F", "/T"]);
            k.creation_flags(CREATE_NO_WINDOW);
            let _ = k.output();
        }
        #[cfg(not(windows))]
        {
            let _ = std::process::Command::new("kill")
                .args(["-9", &pid.to_string()])
                .output();
        }
    }

    pub async fn cancel_subtitle_export(&self) {
        self.subtitle_cancelled.store(true, Ordering::SeqCst);
        let pid_opt = *self.active_subtitle_pid.lock();
        if let Some(pid) = pid_opt {
            Self::terminate_process_tree(pid);
        }
        *self.active_subtitle_pid.lock() = None;
    }

    pub async fn cancel_studio_export(&self) {
        self.studio_cancelled.store(true, Ordering::SeqCst);
        let pid_opt = *self.active_studio_pid.lock();
        if let Some(pid) = pid_opt {
            Self::terminate_process_tree(pid);
        }
        *self.active_studio_pid.lock() = None;
    }

    pub fn get_path(&self) -> &Path {
        &self.binary_path
    }

    pub fn create_command(&self) -> Command {
        self.create_command_with_priority(false)
    }

    pub fn create_command_with_priority(&self, low_priority: bool) -> Command {
        let mut cmd = Command::new(&self.binary_path);
        cmd.kill_on_drop(true);
        #[cfg(windows)]
        {
            const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x00004000;
            let flags = if low_priority {
                CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
            } else {
                CREATE_NO_WINDOW
            };
            cmd.creation_flags(flags);
        }
        let _ = low_priority;
        cmd
    }

    fn find_ffmpeg() -> Result<PathBuf> {
        if let Ok(exe_dir) = std::env::current_exe() {
            if let Some(parent) = exe_dir.parent() {
                let candidates = [
                    parent.join("resources").join("bin").join("ffmpeg.exe"),
                    parent.join("_up_").join("resources").join("bin").join("ffmpeg.exe"),
                    parent.join("bin").join("ffmpeg.exe"),
                    parent.join("ffmpeg.exe"),
                ];
                for c in &candidates {
                    if c.exists() {
                        return Ok(c.clone());
                    }
                }
            }
        }

        let cwd_candidates = [
            PathBuf::from("resources/bin/ffmpeg.exe"),
            PathBuf::from("../resources/bin/ffmpeg.exe"),
            PathBuf::from("bin/ffmpeg.exe"),
        ];
        for c in &cwd_candidates {
            if c.exists() {
                return Ok(c.clone());
            }
        }

        let mut where_cmd = std::process::Command::new("where");
        where_cmd.arg("ffmpeg");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            where_cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if let Ok(output) = where_cmd.output() {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                if let Some(first_line) = stdout.lines().next() {
                    let p = PathBuf::from(first_line.trim());
                    if p.exists() {
                        return Ok(p);
                    }
                }
            }
        }

        Err(anyhow!(
            "No se encontró el ejecutable de FFmpeg en resources/bin ni en el PATH del sistema."
        ))
    }

    /// Spawns FFmpeg configured to receive raw video chunks (MPEG-TS or fMP4) through stdin pipe
    /// and remux directly to an MP4/M4A file using fragmented MP4 keyframe indexing in memory.
    pub fn spawn_hls_muxer(
        &self,
        output_path: &str,
        _crop_start: Option<f64>,
        _crop_end: Option<f64>,
        audio_only: bool,
        is_fmp4_input: bool,
    ) -> Result<(Child, ChildStdin)> {
        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error");

        // Flags para el stream pipe:0:
        // -fflags +discardcorrupt descarta paquetes dañados sin regenerar DTS erróneos (+genpts puede invertir/duplicar DTS con B-frames).
        // Solo aplicamos -avoid_negative_ts make_zero en contenedores TS/MKV donde no existe el átomo edit-list (elst) de MP4/MOV;
        // en MP4/MOV make_zero desplaza los B-frames a PTS > 0 creando frames negros vacíos (media_time = -1) al inicio.
        let lower_out = output_path.to_lowercase();
        let is_mp4_or_mov_mux = !audio_only
            && (is_fmp4_input
                || lower_out.ends_with(".mp4")
                || lower_out.ends_with(".m4v")
                || lower_out.ends_with(".mov"));
        cmd.arg("-fflags").arg("+discardcorrupt");
        if !is_mp4_or_mov_mux {
            cmd.arg("-avoid_negative_ts").arg("make_zero");
        }
        cmd.arg("-i").arg("pipe:0");

        if audio_only {
            let lower = output_path.to_lowercase();
            if lower.ends_with(".mp3") {
                cmd.arg("-vn").arg("-c:a").arg("libmp3lame").arg("-b:a").arg("320k");
            } else if lower.ends_with(".aac") || lower.ends_with(".m4a") {
                cmd.arg("-vn").arg("-c:a").arg("aac").arg("-b:a").arg("256k");
            } else {
                cmd.arg("-vn").arg("-c:a").arg("copy");
            }
        } else {
            cmd.arg("-c").arg("copy");
            let lower = output_path.to_lowercase();
            if lower.ends_with(".ts") {
                // Captura nativa en MPEG-TS sin muxdelay artificial (evita el desfase de 1.4s por defecto de FFmpeg)
                cmd.arg("-muxdelay")
                    .arg("0")
                    .arg("-muxpreload")
                    .arg("0")
                    .arg("-f")
                    .arg("mpegts");
            } else if lower.ends_with(".mp4") || lower.ends_with(".m4v") || lower.ends_with(".mov") {
                // Solo convertir cabeceras ADTS->ASC cuando la entrada es MPEG-TS (los fragmentos fMP4 ya vienen en ASC)
                if !is_fmp4_input {
                    cmd.arg("-bsf:a").arg("aac_adtstoasc");
                }
                // Fragmented MP4 (+frag_keyframe+empty_moov+default_base_moof):
                // Escribe átomos de índice en cada keyframe, permitiendo streaming directo por pipe
                // sin requerir segunda pasada (evita fallos de pipe y archivos corruptos al detenerse).
                cmd.arg("-movflags").arg("+frag_keyframe+empty_moov+default_base_moof");
            }
        }

        if let Some(parent) = std::path::Path::new(output_path).parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        cmd.arg(output_path);

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("No se pudo abrir el stream stdin para FFmpeg"))?;

        Ok((child, stdin))
    }

    /// Parses video start time, audio start time, and total duration from `ffmpeg -i` stderr.
    pub async fn probe_stream_start_times(&self, input_path: &str) -> (Option<f64>, Option<f64>, f64) {
        let mut cmd = self.create_command();
        cmd.arg("-hide_banner")
            .arg("-analyzeduration")
            .arg("10M")
            .arg("-probesize")
            .arg("10M");
        if input_path.to_lowercase().ends_with(".concat.txt") {
            cmd.arg("-f").arg("concat").arg("-safe").arg("0");
        }
        cmd.arg("-i").arg(input_path);
        let Ok(out) = cmd.output().await else {
            return (None, None, 0.0);
        };
        let text = String::from_utf8_lossy(&out.stderr);
        let mut duration_secs = 0.0;
        let mut video_start: Option<f64> = None;
        let mut audio_start: Option<f64> = None;

        let parse_start = |line: &str| -> Option<f64> {
            let idx = line.find("start ")?;
            let rest = &line[idx + 6..];
            let token = rest
                .split(|c: char| c.is_whitespace() || c == ',')
                .next()?;
            token.parse::<f64>().ok()
        };

        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("Duration:") {
                if let Some(rest) = trimmed.strip_prefix("Duration:") {
                    if let Some(time_part) = rest.split(',').next() {
                        let parts: Vec<&str> = time_part.trim().split(':').collect();
                        if parts.len() == 3 {
                            let h: f64 = parts[0].parse().unwrap_or(0.0);
                            let m: f64 = parts[1].parse().unwrap_or(0.0);
                            let s: f64 = parts[2].parse().unwrap_or(0.0);
                            duration_secs = h * 3600.0 + m * 60.0 + s;
                        }
                    }
                }
            } else if trimmed.starts_with("Stream #") && trimmed.contains("Video:") {
                if video_start.is_none() {
                    video_start = Some(parse_start(trimmed).unwrap_or(0.0));
                }
            } else if trimmed.starts_with("Stream #") && trimmed.contains("Audio:") {
                if audio_start.is_none() {
                    audio_start = Some(parse_start(trimmed).unwrap_or(0.0));
                }
            }
        }

        (video_start, audio_start, duration_secs)
    }

    /// Builds an audio filtergraph that aligns audio start to frame 0 of the video stream
    /// without relying on `-avoid_negative_ts make_zero` (which creates blank `elst` frames on B-frame H.264).
    pub fn build_audio_sync_filter(video_start: Option<f64>, audio_start: Option<f64>) -> String {
        if let (Some(vs), Some(as_)) = (video_start, audio_start) {
            let delta = vs - as_;
            if delta > 0.005 {
                return format!(
                    "asetpts=PTS-STARTPTS,atrim=start={:.6},asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0",
                    delta
                );
            } else if delta < -0.005 {
                let delay_ms = ((-delta) * 1000.0).round() as u64;
                if delay_ms > 0 {
                    return format!(
                        "asetpts=PTS-STARTPTS,adelay={}:all=1,aresample=async=1:first_pts=0",
                        delay_ms
                    );
                }
            }
        }
        "aresample=async=1:first_pts=0".to_string()
    }

    /// Finalizes a captured stream/video file into a fast-opening standard container
    /// (`+faststart` for MP4/MOV, optional 16/24-bit uncompressed PCM audio for DaVinci Resolve,
    /// zero empty-edit `elst` alignment, and optional stable CFR + audio resample sync).
    pub async fn finalize_container(
        &self,
        input_path: &str,
        output_path: &str,
        output_format: &str,
        stable_sync: bool,
    ) -> Result<()> {
        self.finalize_container_with_progress(
            input_path,
            output_path,
            output_format,
            stable_sync,
            0.0,
            None,
            |_, _, _| {},
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn finalize_container_with_progress<F>(
        &self,
        input_path: &str,
        output_path: &str,
        output_format: &str,
        stable_sync: bool,
        known_duration_sec: f64,
        cancel_token: Option<&AtomicBool>,
        mut on_progress: F,
    ) -> Result<()>
    where
        F: FnMut(f64, f64, String) + Send,
    {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

        let fmt = output_format.trim().to_lowercase();
        let in_place = input_path.eq_ignore_ascii_case(output_path);
        let target_path = if in_place {
            format!("{}.final_tmp", output_path)
        } else {
            output_path.to_string()
        };

        if let Some(parent) = std::path::Path::new(&target_path).parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let (video_start_opt, audio_start_opt, probed_dur) =
            self.probe_stream_start_times(input_path).await;
        let total_dur = if probed_dur > 0.1 {
            probed_dur
        } else {
            known_duration_sec.max(0.0)
        };
        let has_audio = audio_start_opt.is_some();

        let lower_in = input_path.to_lowercase();
        let is_concat_input = lower_in.ends_with(".concat.txt");
        let is_ts_input = is_concat_input
            || lower_in.ends_with(".ts")
            || lower_in.ends_with(".mts")
            || lower_in.ends_with(".m2ts");

        // Omit +faststart on files > 4 GB to avoid a full second-pass disk rewrite on long recordings
        const FASTSTART_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;
        let input_size_bytes: u64 = if is_concat_input {
            let parent = std::path::Path::new(input_path)
                .parent()
                .unwrap_or_else(|| std::path::Path::new("."));
            if let Ok(manifest_txt) = tokio::fs::read_to_string(input_path).await {
                manifest_txt
                    .lines()
                    .filter_map(|l| l.trim().strip_prefix("file '").and_then(|r| r.strip_suffix('\'')))
                    .map(|rel| std::fs::metadata(parent.join(rel)).map(|m| m.len()).unwrap_or(0))
                    .sum()
            } else {
                0
            }
        } else {
            tokio::fs::metadata(input_path).await.map(|m| m.len()).unwrap_or(0)
        };
        let use_faststart = input_size_bytes <= FASTSTART_MAX_BYTES;

        let lower_out = output_path.to_lowercase();
        let is_mp4_or_mov_out = matches!(fmt.as_str(), "mp4" | "mov" | "mov_pcm" | "mov_pcm24")
            || (fmt.is_empty()
                && (lower_out.ends_with(".mp4")
                    || lower_out.ends_with(".mov")
                    || lower_out.ends_with(".m4v")))
            || (!matches!(fmt.as_str(), "mkv" | "ts")
                && (lower_out.ends_with(".mp4")
                    || lower_out.ends_with(".mov")
                    || lower_out.ends_with(".m4v")));

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-threads")
            .arg("0")
            .arg("-analyzeduration")
            .arg("10M")
            .arg("-probesize")
            .arg("10M");

        let audio_filter = Self::build_audio_sync_filter(video_start_opt, audio_start_opt);

        // Omitimos +genpts porque altera los DTS negativos de H.264 con B-frames y produce start_time > 0 / elst(-1).
        // En entradas TS/concat conservamos +discardcorrupt para descartar paquetes rotos limpiamente.
        if stable_sync || is_ts_input {
            cmd.arg("-fflags").arg("+discardcorrupt");
        }
        if is_concat_input {
            cmd.arg("-f").arg("concat").arg("-safe").arg("0");
        }
        cmd.arg("-i").arg(input_path);

        if has_audio {
            cmd.arg("-map").arg("0:v:0").arg("-map").arg("0:a:0");
        } else {
            cmd.arg("-map").arg("0:v:0").arg("-map").arg("0:a?");
        }

        if stable_sync {
            let (_, enc_args) = self.detect_best_video_encoder().await;
            for arg in enc_args {
                cmd.arg(arg);
            }
            cmd.arg("-fps_mode").arg("cfr");
            if has_audio {
                cmd.arg("-af").arg(&audio_filter);
                if fmt == "mov_pcm24" {
                    cmd.arg("-c:a").arg("pcm_s24le").arg("-ar").arg("48000").arg("-ac").arg("2");
                } else if fmt == "mov_pcm" {
                    cmd.arg("-c:a").arg("pcm_s16le").arg("-ar").arg("48000").arg("-ac").arg("2");
                } else {
                    cmd.arg("-c:a").arg("aac").arg("-b:a").arg("256k").arg("-ar").arg("48000");
                }
            }
            if !is_mp4_or_mov_out {
                cmd.arg("-avoid_negative_ts").arg("make_zero");
            }
        } else {
            cmd.arg("-c:v").arg("copy");
            // Si la fuente es MPEG-TS o tiene un start_time > 5ms (p.ej. captura en vivo/recorte mid-stream),
            // restamos STARTPTS a video (PTS y DTS) para empezar exactamente en PTS 0.000s sin crear edit-list vacío (-1).
            let video_needs_shift = is_ts_input || video_start_opt.unwrap_or(0.0) > 0.005;
            if video_needs_shift {
                cmd.arg("-bsf:v").arg("setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS");
            }
            if has_audio {
                if fmt == "mov_pcm24" {
                    cmd.arg("-af")
                        .arg(&audio_filter)
                        .arg("-c:a")
                        .arg("pcm_s24le")
                        .arg("-ar")
                        .arg("48000")
                        .arg("-ac")
                        .arg("2");
                } else if fmt == "mov_pcm" {
                    cmd.arg("-af")
                        .arg(&audio_filter)
                        .arg("-c:a")
                        .arg("pcm_s16le")
                        .arg("-ar")
                        .arg("48000")
                        .arg("-ac")
                        .arg("2");
                } else {
                    cmd.arg("-c:a").arg("copy");
                    let audio_needs_shift = is_ts_input || audio_start_opt.unwrap_or(0.0) > 0.005;
                    if is_ts_input && matches!(fmt.as_str(), "mp4" | "mov") {
                        cmd.arg("-bsf:a")
                            .arg("aac_adtstoasc,setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS");
                    } else if audio_needs_shift && is_mp4_or_mov_out {
                        cmd.arg("-bsf:a").arg("setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS");
                    }
                }
            }
            if !is_mp4_or_mov_out {
                cmd.arg("-avoid_negative_ts").arg("make_zero");
            }
        }

        match fmt.as_str() {
            "mp4" | "mov" | "mov_pcm" | "mov_pcm24" => {
                if use_faststart {
                    cmd.arg("-movflags").arg("+faststart");
                }
                if fmt == "mov" || fmt == "mov_pcm" || fmt == "mov_pcm24" {
                    cmd.arg("-f").arg("mov");
                } else {
                    cmd.arg("-f").arg("mp4");
                }
            }
            "mkv" => {
                cmd.arg("-f").arg("matroska");
            }
            "ts" => {
                cmd.arg("-f").arg("mpegts");
            }
            _ => {
                if lower_out.ends_with(".mov") {
                    if use_faststart {
                        cmd.arg("-movflags").arg("+faststart");
                    }
                    cmd.arg("-f").arg("mov");
                } else if lower_out.ends_with(".mkv") {
                    cmd.arg("-f").arg("matroska");
                } else if lower_out.ends_with(".ts") {
                    cmd.arg("-f").arg("mpegts");
                } else if lower_out.ends_with(".webm") {
                    cmd.arg("-f").arg("webm");
                } else {
                    if use_faststart {
                        cmd.arg("-movflags").arg("+faststart");
                    }
                    cmd.arg("-f").arg("mp4");
                }
            }
        }

        cmd.arg("-progress")
            .arg("pipe:1")
            .arg("-nostats")
            .arg(&target_path);

        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("No se pudo leer progreso de FFmpeg"))?;
        let stderr = child.stderr.take();

        let err_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(mut stream) = stderr {
                let _ = stream.read_to_end(&mut buf).await;
            }
            String::from_utf8_lossy(&buf).trim().to_string()
        });

        let mut reader = BufReader::new(stdout).lines();
        let mut cur_speed = String::new();
        let mut last_emit = std::time::Instant::now();

        loop {
            if let Some(tok) = cancel_token {
                if tok.load(Ordering::Relaxed) {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    let _ = tokio::fs::remove_file(&target_path).await;
                    return Err(anyhow!("Conversión cancelada por el usuario"));
                }
            }

            match tokio::time::timeout(std::time::Duration::from_millis(150), reader.next_line()).await {
                Ok(Ok(Some(line))) => {
                    let trimmed = line.trim();
                    if let Some(val) = trimmed.strip_prefix("speed=") {
                        let s = val.trim();
                        if !s.is_empty() && s != "N/A" {
                            cur_speed = s.to_string();
                        }
                    } else if let Some(val) = trimmed.strip_prefix("out_time_us=") {
                        if let Ok(us) = val.trim().parse::<f64>() {
                            let cur_sec = (us / 1_000_000.0).max(0.0);
                            if last_emit.elapsed() >= std::time::Duration::from_millis(220) {
                                let pct = if total_dur > 0.1 {
                                    (cur_sec / total_dur * 100.0).clamp(0.0, 99.9)
                                } else {
                                    0.0
                                };
                                on_progress(pct, cur_sec, cur_speed.clone());
                                last_emit = std::time::Instant::now();
                            }
                        }
                    } else if trimmed == "progress=end" {
                        break;
                    }
                }
                Ok(Ok(None)) => break,
                Ok(Err(_)) => break,
                Err(_) => continue,
            }
        }

        let status = child.wait().await?;
        let err_detail = err_task.await.unwrap_or_default();

        if !status.success() {
            let _ = tokio::fs::remove_file(&target_path).await;
            return Err(anyhow!(
                "FFmpeg falló al finalizar el contenedor ({}){}",
                fmt,
                if err_detail.is_empty() {
                    String::new()
                } else {
                    format!(": {}", err_detail)
                }
            ));
        }

        let meta = tokio::fs::metadata(&target_path).await;
        if meta.map(|m| m.len()).unwrap_or(0) == 0 {
            let _ = tokio::fs::remove_file(&target_path).await;
            return Err(anyhow!("El archivo finalizado quedó vacío"));
        }

        if in_place {
            tokio::fs::rename(&target_path, output_path).await?;
        }

        Ok(())
    }

    /// Lossless cut for local files using keyframes (-c copy)
    pub async fn lossless_cut(
        &self,
        input: &str,
        output: &str,
        start_seconds: f64,
        end_seconds: f64,
    ) -> Result<()> {
        if end_seconds <= start_seconds {
            return Err(anyhow!(
                "El intervalo de corte no es válido ({:.2}s - {:.2}s)",
                start_seconds,
                end_seconds
            ));
        }
        let duration_seconds = end_seconds - start_seconds;
        let mut cmd = self.create_command();
        cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");
        if start_seconds > 0.0 {
            cmd.arg("-ss").arg(format!("{:.3}", start_seconds));
        }
        cmd.arg("-i")
            .arg(input)
            .arg("-t")
            .arg(format!("{:.3}", duration_seconds));
        let lower_out = output.to_lowercase();
        let is_mp4_or_mov =
            lower_out.ends_with(".mp4") || lower_out.ends_with(".mov") || lower_out.ends_with(".m4v");
        cmd.arg("-map")
            .arg("0:v:0")
            .arg("-map")
            .arg("0:a?")
            .arg("-c")
            .arg("copy");
        if is_mp4_or_mov {
            cmd.arg("-movflags").arg("+faststart");
        } else {
            cmd.arg("-avoid_negative_ts").arg("make_zero");
        }
        cmd.arg(output);

        let out = cmd.output().await?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(anyhow!("FFmpeg falló al realizar el corte sin pérdida: {}", err.trim()));
        }
        Ok(())
    }

    /// Exports vertical 9:16 (1080x1920) for TikTok, YouTube Shorts and Instagram Reels
    pub async fn export_vertical_9_16(
        &self,
        input: &str,
        output: &str,
        start_seconds: f64,
        end_seconds: f64,
        split_screen: bool,
    ) -> Result<()> {
        if end_seconds <= start_seconds {
            return Err(anyhow!(
                "El intervalo de exportación 9:16 no es válido ({:.2}s - {:.2}s)",
                start_seconds,
                end_seconds
            ));
        }
        let duration_seconds = end_seconds - start_seconds;
        let mut cmd = self.create_command();
        cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");
        if start_seconds > 0.0 {
            cmd.arg("-ss").arg(format!("{:.3}", start_seconds));
        }
        cmd.arg("-i")
            .arg(input)
            .arg("-t")
            .arg(format!("{:.3}", duration_seconds));

        if split_screen {
            let filter = "[0:v]split=2[cam][game];\
                [cam]crop=w=iw/3:h=ih/3:x=iw*2/3:y=0,scale=1080:720[top];\
                [game]crop=w=iw:h=ih:x=0:y=0,scale=1080:1200[bottom];\
                [top][bottom]vstack=inputs=2[v]";
            cmd.arg("-filter_complex").arg(filter).arg("-map").arg("[v]").arg("-map").arg("0:a?");
        } else {
            let filter = "[0:v]split=2[bg][fg];\
                [bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:20[blurred];\
                [fg]scale=1080:-1[sharp];\
                [blurred][sharp]overlay=(W-w)/2:(H-h)/2[v]";
            cmd.arg("-filter_complex").arg(filter).arg("-map").arg("[v]").arg("-map").arg("0:a?");
        }

        let (_enc_name, enc_args) = self.detect_best_video_encoder().await;
        for arg in enc_args {
            cmd.arg(arg);
        }

        cmd.arg("-c:a")
            .arg("aac")
            .arg("-b:a")
            .arg("192k")
            .arg("-movflags")
            .arg("+faststart")
            .arg(output);

        let status = cmd.status().await?;
        if !status.success() {
            return Err(anyhow!("FFmpeg falló al generar el formato vertical 9:16"));
        }
        Ok(())
    }

    /// Superimposes (burn-in) subtitle chat over video
    pub async fn burn_chat_subtitles(&self, input: &str, subtitle_path: &str, output: &str) -> Result<()> {
        let sub_escaped = subtitle_path.replace('\\', "/").replace(':', "\\:");
        let vf = format!("subtitles='{}'", sub_escaped);

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-i")
            .arg(input)
            .arg("-vf")
            .arg(vf)
            .arg("-c:a")
            .arg("copy")
            .arg(output);

        let status = cmd.status().await?;
        if !status.success() {
            return Err(anyhow!("FFmpeg falló al incrustar el chat en el vídeo"));
        }
        Ok(())
    }

    /// Extracts audio track from video file, transcoding automatically when the container requires it (e.g. PCM MOV -> MP3/AAC/M4A)
    pub async fn extract_audio(&self, input: &str, output: &str) -> Result<()> {
        let lower_out = output.to_lowercase();
        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-i")
            .arg(input)
            .arg("-vn");

        if lower_out.ends_with(".mp3") {
            cmd.arg("-c:a").arg("libmp3lame").arg("-b:a").arg("320k");
        } else if lower_out.ends_with(".aac") || lower_out.ends_with(".m4a") {
            cmd.arg("-c:a").arg("aac").arg("-b:a").arg("256k").arg("-ar").arg("48000");
        } else if lower_out.ends_with(".wav") {
            cmd.arg("-c:a").arg("pcm_s16le");
        } else if lower_out.ends_with(".flac") {
            cmd.arg("-c:a").arg("flac");
        } else if lower_out.ends_with(".ogg") || lower_out.ends_with(".opus") {
            cmd.arg("-c:a").arg("libopus").arg("-b:a").arg("192k");
        } else {
            cmd.arg("-c:a").arg("copy");
        }

        cmd.arg(output);

        let out = cmd.output().await?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(anyhow!("FFmpeg falló al extraer el audio: {}", err.trim()));
        }
        Ok(())
    }

    pub fn resolve_video_path(&self, input: &str) -> String {
        let p = std::path::Path::new(input);
        if p.exists() {
            return input.to_string();
        }
        for ext in &["mp4", "mkv", "ts", "mov", "avi", "webm", "m4v"] {
            let with_ext = format!("{}.{}", input, ext);
            if std::path::Path::new(&with_ext).exists() {
                return with_ext;
            }
        }
        if let (Some(parent), Some(file_prefix)) = (p.parent(), p.file_name()) {
            if let Ok(entries) = std::fs::read_dir(parent) {
                let prefix_lower = file_prefix.to_string_lossy().to_lowercase();
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.to_lowercase().starts_with(&prefix_lower) {
                        return entry.path().to_string_lossy().to_string();
                    }
                }
            }
        }
        input.to_string()
    }

    /// Fetches video duration, resolution and fps using FFmpeg
    pub async fn get_video_metadata(&self, input: &str) -> Result<VideoMetadata> {
        let resolved = self.resolve_video_path(input);
        let mut cmd = self.create_command();
        cmd.arg("-i").arg(&resolved);

        let output = cmd.output().await?;
        let stderr = String::from_utf8_lossy(&output.stderr);

        Ok(Self::parse_video_metadata_from_stderr(&stderr, resolved))
    }

    fn parse_video_metadata_from_stderr(stderr: &str, resolved: String) -> VideoMetadata {
        let mut duration_seconds = 0.0;
        let mut width = 1920;
        let mut height = 1080;
        let mut fps = 60.0;

        // Parse Duration: 00:01:23.45
        if let Some(pos) = stderr.find("Duration: ") {
            let dur_str = &stderr[pos + 10..];
            if let Some(end) = dur_str.find(',') {
                let parts: Vec<&str> = dur_str[..end].trim().split(':').collect();
                if parts.len() == 3 {
                    let h: f64 = parts[0].parse().unwrap_or(0.0);
                    let m: f64 = parts[1].parse().unwrap_or(0.0);
                    let s: f64 = parts[2].parse().unwrap_or(0.0);
                    duration_seconds = h * 3600.0 + m * 60.0 + s;
                }
            }
        }

        // Parse resolution like 1920x1080 strictly on Stream #...Video: lines (ignoring filenames)
        let re_res = regex::Regex::new(r"\b(\d{2,5})x(\d{2,5})\b").ok();
        if let Some(re) = re_res {
            for line in stderr.lines() {
                let trimmed = line.trim();
                if !(trimmed.starts_with("Stream #") && trimmed.contains("Video:")) {
                    continue;
                }
                for cap in re.captures_iter(trimmed) {
                    if let (Some(w), Some(h)) = (cap.get(1), cap.get(2)) {
                        let pw: u32 = w.as_str().parse().unwrap_or(0);
                        let ph: u32 = h.as_str().parse().unwrap_or(0);
                        if pw >= 8 && ph >= 8 {
                            width = pw;
                            height = ph;
                            break;
                        }
                    }
                }
                break;
            }
        }

        // Parse fps
        let re_fps = regex::Regex::new(r"(\d+(?:\.\d+)?)\s*fps").ok();
        if let Some(re) = re_fps {
            if let Some(cap) = re.captures(stderr) {
                if let Some(f) = cap.get(1) {
                    fps = f.as_str().parse().unwrap_or(60.0);
                }
            }
        }

        VideoMetadata {
            duration_seconds,
            width,
            height,
            fps,
            resolved_path: resolved,
        }
    }

    /// Analyzes a local video file and estimates the perceptual lossless compression floor for H.264 and HEVC.
    pub async fn analyze_video_for_compression(&self, input: &str) -> Result<VideoCompressionAnalysis> {
        let resolved = self.resolve_video_path(input);
        let file_size_bytes = tokio::fs::metadata(&resolved)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if file_size_bytes == 0 {
            return Err(anyhow!("El archivo no existe o está vacío"));
        }

        let mut cmd = self.create_command();
        cmd.arg("-i").arg(&resolved);
        let output = cmd.output().await?;
        let stderr = String::from_utf8_lossy(&output.stderr);

        let meta = Self::parse_video_metadata_from_stderr(&stderr, resolved.clone());
        let duration = meta.duration_seconds.max(1.0);
        let current_bitrate_kbps = (file_size_bytes as f64 * 8.0) / (duration * 1000.0);

        let mut video_codec = "unknown".to_string();
        for line in stderr.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("Stream #") && trimmed.contains("Video:") {
                if let Some(after) = trimmed.split("Video:").nth(1) {
                    if let Some(first_token) = after.trim().split([',', ' ']).next() {
                        if !first_token.is_empty() {
                            video_codec = first_token.to_lowercase();
                        }
                    }
                }
                break;
            }
        }

        let eff_pixels_sec = (meta.width.max(16) as f64)
            * (meta.height.max(16) as f64)
            * meta.fps.clamp(15.0, 120.0).powf(0.75);
        let audio_overhead_kbps = 160.0;
        let recommended_h264_min_kbps = (eff_pixels_sec * 0.075 / 1000.0) + audio_overhead_kbps;
        let recommended_hevc_min_kbps = (eff_pixels_sec * 0.045 / 1000.0) + audio_overhead_kbps;

        let max_lossless_save_h264_pct = if current_bitrate_kbps > 1.0 {
            ((1.0 - (recommended_h264_min_kbps / current_bitrate_kbps)) * 100.0).clamp(0.0, 75.0)
        } else {
            0.0
        };
        let max_lossless_save_hevc_pct = if current_bitrate_kbps > 1.0 {
            ((1.0 - (recommended_hevc_min_kbps / current_bitrate_kbps)) * 100.0).clamp(0.0, 82.0)
        } else {
            0.0
        };
        let already_highly_compressed = current_bitrate_kbps <= recommended_h264_min_kbps * 1.08;

        Ok(VideoCompressionAnalysis {
            file_path: resolved,
            file_size_bytes,
            duration_seconds: meta.duration_seconds,
            width: meta.width,
            height: meta.height,
            fps: meta.fps,
            video_codec,
            current_bitrate_kbps,
            recommended_h264_min_kbps,
            recommended_hevc_min_kbps,
            max_lossless_save_h264_pct,
            max_lossless_save_hevc_pct,
            already_highly_compressed,
        })
    }

    /// Extracts video frame at specific timestamp as base64 JPEG
    pub async fn extract_video_frame(&self, input: &str, time_seconds: f64) -> Result<String> {
        let resolved = self.resolve_video_path(input);
        let mut cmd = self.create_command();
        cmd.arg("-ss")
            .arg(format!("{:.3}", time_seconds))
            .arg("-i")
            .arg(&resolved)
            .arg("-vframes")
            .arg("1")
            .arg("-q:v")
            .arg("2")
            .arg("-f")
            .arg("image2pipe")
            .arg("-vcodec")
            .arg("mjpeg")
            .arg("pipe:1");

        let output = cmd.output().await?;
        if output.stdout.is_empty() {
            return Err(anyhow!("No se pudo extraer el fotograma del vídeo"));
        }

        let b64 = base64_encode(&output.stdout);
        Ok(format!("data:image/jpeg;base64,{}", b64))
    }

    /// Extracts video thumbnail at specified timestamp or 10% of duration, scaled for quick preview
    pub async fn extract_video_thumbnail(&self, input: &str, time_seconds: Option<f64>) -> Result<String> {
        let ts = time_seconds.unwrap_or(5.0);
        let resolved = self.resolve_video_path(input);
        let mut cmd = self.create_command();
        cmd.arg("-ss")
            .arg(format!("{:.3}", ts))
            .arg("-i")
            .arg(&resolved)
            .arg("-vf")
            .arg("scale=320:-1")
            .arg("-vframes")
            .arg("1")
            .arg("-q:v")
            .arg("4")
            .arg("-f")
            .arg("image2pipe")
            .arg("-vcodec")
            .arg("mjpeg")
            .arg("pipe:1");

        let mut output = cmd.output().await?;
        if output.stdout.is_empty() && ts > 0.5 {
            // Fallback for short clips / videos shorter than requested timestamp
            let mut fallback_cmd = self.create_command();
            fallback_cmd.arg("-ss")
                .arg("0.5")
                .arg("-i")
                .arg(&resolved)
                .arg("-vf")
                .arg("scale=320:-1")
                .arg("-vframes")
                .arg("1")
                .arg("-q:v")
                .arg("4")
                .arg("-f")
                .arg("image2pipe")
                .arg("-vcodec")
                .arg("mjpeg")
                .arg("pipe:1");
            output = fallback_cmd.output().await?;

            if output.stdout.is_empty() {
                let mut zero_cmd = self.create_command();
                zero_cmd.arg("-ss")
                    .arg("0.0")
                    .arg("-i")
                    .arg(&resolved)
                    .arg("-vf")
                    .arg("scale=320:-1")
                    .arg("-vframes")
                    .arg("1")
                    .arg("-q:v")
                    .arg("4")
                    .arg("-f")
                    .arg("image2pipe")
                    .arg("-vcodec")
                    .arg("mjpeg")
                    .arg("pipe:1");
                output = zero_cmd.output().await?;
            }
        }

        if output.stdout.is_empty() {
            return Err(anyhow!("No se pudo extraer la miniatura del vídeo"));
        }

        let b64 = base64_encode(&output.stdout);
        Ok(format!("data:image/jpeg;base64,{}", b64))
    }

    /// Generates a filmstrip of multiple evenly-spaced preview thumbnails across video duration
    pub async fn generate_filmstrip(&self, input: &str, count: usize, duration: f64) -> Result<Vec<FilmstripFrame>> {
        let count = count.clamp(2, 16);
        let duration = if duration <= 0.0 {
            let meta = self.get_video_metadata(input).await.unwrap_or(VideoMetadata {
                duration_seconds: 60.0,
                width: 1920,
                height: 1080,
                fps: 30.0,
                resolved_path: input.to_string(),
            });
            meta.duration_seconds
        } else {
            duration
        };

        if duration <= 0.5 {
            return Ok(Vec::new());
        }

        let step = duration / (count as f64);
        let semaphore = Arc::new(tokio::sync::Semaphore::new(4));
        let mut tasks = Vec::new();

        for i in 0..count {
            let ts = (i as f64 * step).min(duration - 0.1).max(0.05);
            let binary = self.binary_path.clone();
            let resolved = self.resolve_video_path(input);
            let sem = semaphore.clone();

            tasks.push(tokio::spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let mut cmd = Command::new(&binary);
                #[cfg(windows)]
                cmd.creation_flags(CREATE_NO_WINDOW);
                cmd.arg("-ss")
                    .arg(format!("{:.3}", ts))
                    .arg("-i")
                    .arg(&resolved)
                    .arg("-vf")
                    .arg("scale=160:90")
                    .arg("-vframes")
                    .arg("1")
                    .arg("-q:v")
                    .arg("5")
                    .arg("-f")
                    .arg("image2pipe")
                    .arg("-vcodec")
                    .arg("mjpeg")
                    .arg("pipe:1");

                if let Ok(output) = cmd.output().await {
                    if !output.stdout.is_empty() {
                        let b64 = base64_encode(&output.stdout);
                        return Some(FilmstripFrame {
                            timestamp: ts,
                            data_url: format!("data:image/jpeg;base64,{}", b64),
                        });
                    }
                }
                None
            }));
        }

        let mut frames = Vec::new();
        for task in tasks {
            if let Ok(Some(f)) = task.await {
                frames.push(f);
            }
        }

        // Sort by timestamp
        frames.sort_by(|a, b| a.timestamp.partial_cmp(&b.timestamp).unwrap_or(std::cmp::Ordering::Equal));
        Ok(frames)
    }

    pub fn format_hype_timestamp(sec: f64) -> String {
        let total_s = sec.max(0.0) as u64;
        let h = total_s / 3600;
        let m = (total_s % 3600) / 60;
        let s = total_s % 60;
        if h > 0 {
            format!("{:02}:{:02}:{:02}", h, m, s)
        } else {
            format!("{:02}:{:02}", m, s)
        }
    }

    pub fn parse_srt_subtitles(content: &str) -> Vec<(f64, String)> {
        let mut messages = Vec::new();
        let mut current_time: Option<f64> = None;
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.contains("-->") {
                let parts: Vec<&str> = trimmed.split("-->").collect();
                if let Some(start_str) = parts.first() {
                    let s = start_str.trim().replace(',', ".");
                    let time_parts: Vec<&str> = s.split(':').collect();
                    if time_parts.len() == 3 {
                        let h: f64 = time_parts[0].parse().unwrap_or(0.0);
                        let m: f64 = time_parts[1].parse().unwrap_or(0.0);
                        let sec: f64 = time_parts[2].parse().unwrap_or(0.0);
                        current_time = Some(h * 3600.0 + m * 60.0 + sec);
                    }
                }
            } else if let Some(t) = current_time {
                if !trimmed.is_empty() && !trimmed.chars().all(|c| c.is_ascii_digit()) {
                    messages.push((t, trimmed.to_string()));
                    current_time = None;
                }
            }
        }
        messages
    }

    /// Ultrarrápido, 100% continuo (sin puntos ciegos) análisis de audio RMS y fusión de chat
    pub async fn detect_audio_hype_peaks(
        &self,
        app_handle: Option<&tauri::AppHandle>,
        input: &str,
        duration_seconds: f64,
    ) -> Result<HypeDetectionResult> {
        let resolved = self.resolve_video_path(input);
        if duration_seconds <= 1.0 {
            return Ok(HypeDetectionResult {
                waveform: Vec::new(),
                moments: Vec::new(),
                bucket_interval_seconds: 10.0,
                total_duration_seconds: duration_seconds,
            });
        }

        // Intervalo de bucket adaptativo según duración:
        let bucket_interval_seconds = if duration_seconds > 3600.0 {
            10.0
        } else if duration_seconds > 600.0 {
            5.0
        } else {
            2.0
        };

        let sample_rate: usize = 1000; // 1000 Hz mono = 1 muestra cada 1 milisegundo
        let bytes_per_sample = 2usize; // 16-bit PCM little endian
        let samples_per_bucket = (sample_rate as f64 * bucket_interval_seconds) as usize;
        let bytes_per_bucket = samples_per_bucket * bytes_per_sample;

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-i")
            .arg(&resolved)
            .arg("-vn")
            .arg("-ac")
            .arg("1")
            .arg("-ar")
            .arg(sample_rate.to_string())
            .arg("-f")
            .arg("s16le")
            .arg("-")
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        let mut child = cmd.spawn()?;
        let mut stdout = child.stdout.take().ok_or_else(|| anyhow!("No se pudo capturar la salida de FFmpeg"))?;

        let mut bucket_buf = vec![0u8; bytes_per_bucket];
        let mut raw_rms_values: Vec<f64> = Vec::new();
        let mut last_reported_pct = 0u32;

        loop {
            let mut total_read = 0usize;
            while total_read < bytes_per_bucket {
                match stdout.read(&mut bucket_buf[total_read..]).await {
                    Ok(0) => break,
                    Ok(n) => total_read += n,
                    Err(_) => break,
                }
            }

            if total_read < bytes_per_sample {
                break;
            }

            let valid_samples = total_read / bytes_per_sample;
            let mut sum_sq: f64 = 0.0;
            for i in 0..valid_samples {
                let sample = i16::from_le_bytes([bucket_buf[i * 2], bucket_buf[i * 2 + 1]]) as f64;
                sum_sq += sample * sample;
            }
            let rms = if valid_samples > 0 { (sum_sq / valid_samples as f64).sqrt() } else { 0.0 };
            raw_rms_values.push(rms);

            if duration_seconds > 0.0 {
                let current_sec = raw_rms_values.len() as f64 * bucket_interval_seconds;
                let pct = ((current_sec / duration_seconds) * 100.0).clamp(1.0, 99.0) as u32;
                if pct > last_reported_pct {
                    last_reported_pct = pct;
                    if let Some(app) = app_handle {
                        let _ = app.emit("hype_detect_progress", pct);
                    }
                }
            }
        }

        let status = child.wait().await?;
        if let Some(app) = app_handle {
            let _ = app.emit("hype_detect_progress", 100u32);
        }
        if !status.success() && raw_rms_values.is_empty() {
            return Err(anyhow!("FFmpeg falló al analizar el audio del vídeo (código {:?})", status.code()));
        }

        let max_rms = raw_rms_values.iter().cloned().fold(0.0_f64, f64::max);
        let eff_max = if max_rms > 0.0 { max_rms } else { 1.0 };
        let audio_waveform: Vec<f64> = raw_rms_values
            .iter()
            .map(|&v| (v / eff_max).clamp(0.0, 1.0))
            .collect();

        // -------------------------------------------------------------
        // Detección y Fusión de Chat acompañante (.chat.json, .json, .srt)
        // -------------------------------------------------------------
        let resolved_path = PathBuf::from(&resolved);
        let stem = resolved_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let parent = resolved_path.parent().unwrap_or_else(|| Path::new(""));

        let candidate_chat_paths = [
            parent.join(format!("{}.chat.json", stem)),
            parent.join(format!("{}.json", stem)),
            parent.join(format!("{}.chat.srt", stem)),
            parent.join(format!("{}.srt", stem)),
        ];

        let mut chat_messages: Vec<(f64, String)> = Vec::new();
        for cand in &candidate_chat_paths {
            if cand.is_file() {
                if cand.extension().and_then(|e| e.to_str()) == Some("json") {
                    if let Ok(content) = std::fs::read_to_string(cand) {
                        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                            if let Some(arr) = val.as_array() {
                                for item in arr {
                                    let offset = item.get("offset")
                                        .or_else(|| item.get("time"))
                                        .or_else(|| item.get("timestamp"))
                                        .or_else(|| item.get("content_offset_seconds"))
                                        .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok())))
                                        .unwrap_or(0.0);
                                    let msg = item.get("message")
                                        .or_else(|| item.get("text"))
                                        .or_else(|| item.get("body"))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    if !msg.is_empty() {
                                        chat_messages.push((offset, msg.to_string()));
                                    }
                                }
                            }
                        }
                    }
                } else if cand.extension().and_then(|e| e.to_str()) == Some("srt") {
                    if let Ok(content) = std::fs::read_to_string(cand) {
                        chat_messages.extend(Self::parse_srt_subtitles(&content));
                    }
                }
                if !chat_messages.is_empty() {
                    break;
                }
            }
        }

        let total_buckets = audio_waveform.len().max(
            if duration_seconds > 0.0 { (duration_seconds / bucket_interval_seconds).ceil() as usize } else { 0 }
        );

        let mut chat_scores = vec![0.0_f64; total_buckets];
        for (t, msg) in &chat_messages {
            let b = (*t / bucket_interval_seconds) as usize;
            if b < total_buckets {
                let lower = msg.to_lowercase();
                let mut weight = 1.0_f64;
                if lower.contains("jaja") || lower.contains("xd") || lower.contains("kekw") || lower.contains("lul") || lower.contains("lmao") {
                    weight += 2.5;
                }
                if lower.contains("pog") || lower.contains("clip") || lower.contains("omg") || lower.contains("wtf") || lower.contains("hype") {
                    weight += 3.0;
                }
                if msg.chars().any(|c| c == '!') {
                    weight += 1.0;
                }
                chat_scores[b] += weight;
            }
        }

        let max_chat = chat_scores.iter().cloned().fold(0.0_f64, f64::max);
        let eff_chat_max = if max_chat > 0.0 { max_chat } else { 1.0 };
        let chat_waveform: Vec<f64> = chat_scores.iter().map(|&s| if max_chat > 0.0 { (s / eff_chat_max).clamp(0.0, 1.0) } else { 0.0 }).collect();

        let has_chat = chat_waveform.iter().any(|&v| v > 0.05);
        let has_audio = audio_waveform.iter().any(|&v| v > 0.05);
        if raw_rms_values.is_empty() && !has_chat {
            return Err(anyhow!("No se pudieron extraer muestras de audio ni chat para detectar momentos"));
        }

        let (chat_weight, audio_weight) = if has_chat && !has_audio {
            (1.0, 0.0)
        } else if has_audio && !has_chat {
            (0.0, 1.0)
        } else {
            (0.55, 0.45)
        };

        let mut combined_scores = Vec::with_capacity(total_buckets);
        let mut raw_peaks: Vec<(f64, f64, f64, f64)> = Vec::new(); // (time_sec, score, chat_val, audio_val)

        let avg_audio = if !audio_waveform.is_empty() {
            audio_waveform.iter().sum::<f64>() / audio_waveform.len() as f64
        } else {
            0.0
        };
        let audio_std_dev = if !audio_waveform.is_empty() {
            let variance = audio_waveform.iter().map(|v| (v - avg_audio).powi(2)).sum::<f64>() / audio_waveform.len() as f64;
            variance.sqrt()
        } else {
            0.0
        };
        let audio_peak_threshold = (avg_audio + audio_std_dev * 0.75).clamp(0.38, 0.85);

        for i in 0..total_buckets {
            let c_val = chat_waveform.get(i).copied().unwrap_or(0.0);
            let a_val = audio_waveform.get(i).copied().unwrap_or(0.0);
            let mut score = c_val * chat_weight + a_val * audio_weight;
            if c_val >= 0.4 && a_val >= 0.4 {
                score *= 1.45;
            }
            combined_scores.push(score);

            let is_peak = if has_chat {
                score >= 0.35 || (c_val >= 0.5) || (a_val >= audio_peak_threshold)
            } else {
                a_val >= audio_peak_threshold || a_val >= 0.45
            };

            if is_peak {
                let t = i as f64 * bucket_interval_seconds;
                raw_peaks.push((t, score, c_val, a_val));
            }
        }

        raw_peaks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

        // Generar candidatos de clips [pico - 18s, pico + 14s] (32 segundos de duración estándar)
        let mut moments: Vec<LocalHypeMoment> = Vec::new();
        for (peak_t, score, c_val, a_val) in raw_peaks {
            let start = (peak_t - 18.0).max(0.0);
            let end = (peak_t + 14.0).min(duration_seconds);

            let overlapping = moments.iter().any(|m| !(end < m.start_seconds || start > m.end_seconds));
            if !overlapping && (end - start) >= 8.0 {
                let formatted_time = Self::format_hype_timestamp(peak_t);
                let formatted_start = Self::format_hype_timestamp(start);
                let formatted_end = Self::format_hype_timestamp(end);

                let label = if c_val >= 0.5 && a_val >= 0.5 {
                    format!("🔥 Hype Épico (Voz + Chat) @ {} [{} - {}]", formatted_time, formatted_start, formatted_end)
                } else if c_val >= 0.5 {
                    format!("😂 Momento Chat @ {} [{} - {}]", formatted_time, formatted_start, formatted_end)
                } else if a_val >= 0.5 {
                    format!("🎙️ Grito / Reacción @ {} [{} - {}]", formatted_time, formatted_start, formatted_end)
                } else {
                    format!("Highlight @ {} [{} - {}]", formatted_time, formatted_start, formatted_end)
                };

                let intensity = if score >= 0.75 {
                    5
                } else if score >= 0.55 {
                    4
                } else if score >= 0.40 {
                    3
                } else {
                    2
                };

                moments.push(LocalHypeMoment {
                    start_seconds: start,
                    end_seconds: end,
                    intensity,
                    label,
                    score,
                    peak_seconds: peak_t,
                });
            }

            if moments.len() >= 24 {
                break;
            }
        }

        // Si no se detectaron picos suficientes, generar distribuidos
        if moments.is_empty() && duration_seconds > 10.0 {
            let count = if duration_seconds > 3600.0 { 12 } else { 8 };
            let step = duration_seconds / (count as f64 + 1.0);
            for i in 1..=count {
                let peak_t = step * i as f64;
                let start = (peak_t - 18.0).max(0.0);
                let end = (peak_t + 14.0).min(duration_seconds);
                let formatted_time = Self::format_hype_timestamp(peak_t);
                let formatted_start = Self::format_hype_timestamp(start);
                let formatted_end = Self::format_hype_timestamp(end);
                moments.push(LocalHypeMoment {
                    start_seconds: start,
                    end_seconds: end,
                    intensity: 3,
                    label: format!("Highlight @ {} [{} - {}]", formatted_time, formatted_start, formatted_end),
                    score: 0.5,
                    peak_seconds: peak_t,
                });
            }
        }

        // Ordenar cronológicamente
        moments.sort_by(|a, b| a.start_seconds.partial_cmp(&b.start_seconds).unwrap_or(std::cmp::Ordering::Equal));

        let final_waveform = if has_chat && has_audio {
            let max_c = combined_scores.iter().cloned().fold(0.0_f64, f64::max).max(0.001);
            combined_scores.iter().map(|&s| (s / max_c).clamp(0.0, 1.0)).collect()
        } else if has_audio {
            audio_waveform
        } else {
            chat_waveform
        };

        Ok(HypeDetectionResult {
            waveform: final_waveform,
            moments,
            bucket_interval_seconds,
            total_duration_seconds: duration_seconds,
        })
    }

    pub async fn extract_audio_track(&self, input: &str, output: &str) -> Result<()> {
        let resolved = self.resolve_video_path(input);
        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-i")
            .arg(&resolved)
            .arg("-vn")
            .arg("-c:a")
            .arg("copy")
            .arg(output);
        let out = cmd.output().await?;
        if !out.status.success() {
            let mut cmd2 = self.create_command();
            cmd2.arg("-y")
                .arg("-i")
                .arg(&resolved)
                .arg("-vn")
                .arg("-c:a")
                .arg("libmp3lame")
                .arg("-q:a")
                .arg("2")
                .arg(output);
            let out2 = cmd2.output().await?;
            if !out2.status.success() {
                return Err(anyhow!("Error extrayendo pista de audio con FFmpeg"));
            }
        }
        Ok(())
    }

    pub fn apply_box_zoom(b: &NormalizedBox, zoom: f64) -> NormalizedBox {
        let z = zoom.clamp(1.0, 4.0);
        if z <= 1.001 {
            return b.clone();
        }
        let eff_w = (b.w / z).min(b.w);
        let eff_h = (b.h / z).min(b.h);
        let eff_x = (b.x + (b.w - eff_w) / 2.0).clamp(0.0, (1.0 - eff_w).max(0.0));
        let eff_y = (b.y + (b.h - eff_h) / 2.0).clamp(0.0, (1.0 - eff_h).max(0.0));
        NormalizedBox {
            x: eff_x,
            y: eff_y,
            w: eff_w,
            h: eff_h,
        }
    }

    pub fn escape_drawtext_value(text: &str) -> String {
        text.replace('\\', "\\\\")
            .replace('\'', "'\\''")
            .replace(':', "\\:")
            .replace('%', "%%")
            .replace('[', "\\[")
            .replace(']', "\\]")
            .replace(',', "\\,")
            .replace(';', "\\;")
            .replace('\r', "")
            .replace('\n', " ")
    }

    pub fn escape_filter_path(path: &str) -> String {
        path.replace('\\', "/")
            .replace(':', "\\:")
            .replace('\'', "'\\''")
            .replace('[', "\\[")
            .replace(']', "\\]")
            .replace(',', "\\,")
            .replace(';', "\\;")
    }

    pub fn resolve_fonts_dir() -> Option<String> {
        let mut candidates: Vec<std::path::PathBuf> = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                candidates.push(parent.join("resources").join("fonts"));
                candidates.push(parent.join("_up_").join("resources").join("fonts"));
            }
        }
        candidates.push(std::path::PathBuf::from("resources/fonts"));
        candidates.push(std::path::PathBuf::from("../resources/fonts"));
        candidates.push(std::path::PathBuf::from("src/assets/fonts"));
        candidates.push(std::path::PathBuf::from("../src/assets/fonts"));

        for c in candidates {
            if c.is_dir() {
                if let Ok(canon) = std::fs::canonicalize(&c) {
                    let s = canon.to_string_lossy().to_string();
                    let cleaned = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                    return Some(Self::escape_filter_path(&cleaned));
                }
                return Some(Self::escape_filter_path(&c.to_string_lossy()));
            }
        }
        None
    }

    /// Full professional framing exporter (Split, PiP, Single 9:16, Blur, 16:9, Divider, Headline & Subtitles)
    pub async fn export_pro_framed_clip(
        &self,
        p: ProFramingParams,
        app_handle: Option<&tauri::AppHandle>,
    ) -> Result<()> {
        if p.end_seconds <= p.start_seconds + 0.05 {
            return Err(anyhow!(
                "El intervalo del clip no es válido ({:.2}s - {:.2}s)",
                p.start_seconds,
                p.end_seconds
            ));
        }
        let duration = p.end_seconds - p.start_seconds.max(0.0);
        let resolved = self.resolve_video_path(&p.input_path);
        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-ss")
            .arg(format!("{:.3}", p.start_seconds.max(0.0)))
            .arg("-to")
            .arg(format!("{:.3}", p.end_seconds))
            .arg("-i")
            .arg(&resolved);

        let clamp_box = |b: NormalizedBox| -> NormalizedBox {
            let x = b.x.clamp(0.0, 0.95);
            let y = b.y.clamp(0.0, 0.95);
            let w = b.w.clamp(0.05, 1.0 - x);
            let h = b.h.clamp(0.05, 1.0 - y);
            NormalizedBox { x, y, w, h }
        };

        let mut filter_complex;
        let mut current_tag = "base".to_string();

        match p.mode.as_str() {
            "pip" => {
                let raw_cam = clamp_box(p.cam_box.unwrap_or(NormalizedBox { x: 0.68, y: 0.04, w: 0.28, h: 0.34 }));
                let raw_game = clamp_box(p.game_box.unwrap_or(NormalizedBox { x: 0.08, y: 0.12, w: 0.84, h: 0.78 }));
                let cam = Self::apply_box_zoom(&raw_cam, p.cam_zoom.unwrap_or(1.0));
                let game = Self::apply_box_zoom(&raw_game, p.game_zoom.unwrap_or(1.0));

                let cam_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", cam.w, cam.h, cam.x, cam.y);
                let game_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", game.w, game.h, game.x, game.y);

                let mut pip_size_px = (1080.0 * p.pip_size.unwrap_or(0.35).clamp(0.15, 0.60)).round() as u32;
                if pip_size_px % 2 != 0 { pip_size_px += 1; }
                let pip_pos = if let (Some(px), Some(py)) = (p.pip_x, p.pip_y) {
                    let x_px = (1080.0 * px).round() as i64;
                    let y_px = (1920.0 * py).round() as i64;
                    format!("{}:{}", x_px.max(0), y_px.max(0))
                } else {
                    let corner = p.pip_corner.as_deref().unwrap_or("top_right");
                    match corner {
                        "top_left" => "36:72".to_string(),
                        "bottom_right" => "W-w-36:H-h-160".to_string(),
                        "bottom_left" => "36:H-h-160".to_string(),
                        _ => "W-w-36:72".to_string(),
                    }
                };

                filter_complex = format!(
                    "[0:v]split=2[in_game][in_cam];\
                    [in_game]{},scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[bg];\
                    [in_cam]{},scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},setsar=1[cam];\
                    [bg][cam]overlay={}[base]",
                    game_crop, cam_crop, pip_size_px, pip_size_px, pip_size_px, pip_size_px, pip_pos
                );
            }
            "split" => {
                let raw_cam = clamp_box(p.cam_box.unwrap_or(NormalizedBox { x: 0.68, y: 0.04, w: 0.28, h: 0.34 }));
                let raw_game = clamp_box(p.game_box.unwrap_or(NormalizedBox { x: 0.08, y: 0.12, w: 0.84, h: 0.78 }));
                let cam = Self::apply_box_zoom(&raw_cam, p.cam_zoom.unwrap_or(1.0));
                let game = Self::apply_box_zoom(&raw_game, p.game_zoom.unwrap_or(1.0));

                let cam_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", cam.w, cam.h, cam.x, cam.y);
                let game_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", game.w, game.h, game.x, game.y);

                let ratio = p.split_ratio.unwrap_or(0.38).clamp(0.20, 0.60);
                let mut cam_h = (1920.0 * ratio).round() as u32;
                if cam_h % 2 != 0 { cam_h += 1; }
                let game_h = 1920 - cam_h;

                let swap = p.swap_split.unwrap_or(false);
                if !swap {
                    filter_complex = format!(
                        "[0:v]split=2[in1][in2];\
                        [in1]{},scale=1080:{}:force_original_aspect_ratio=increase,crop=1080:{},setsar=1[top];\
                        [in2]{},scale=1080:{}:force_original_aspect_ratio=increase,crop=1080:{},setsar=1[bottom];\
                        [top][bottom]vstack=inputs=2[base]",
                        cam_crop, cam_h, cam_h, game_crop, game_h, game_h
                    );
                } else {
                    filter_complex = format!(
                        "[0:v]split=2[in1][in2];\
                        [in1]{},scale=1080:{}:force_original_aspect_ratio=increase,crop=1080:{},setsar=1[top];\
                        [in2]{},scale=1080:{}:force_original_aspect_ratio=increase,crop=1080:{},setsar=1[bottom];\
                        [top][bottom]vstack=inputs=2[base]",
                        game_crop, game_h, game_h, cam_crop, cam_h, cam_h
                    );
                }

                let div_thick = p.divider_thickness.unwrap_or(0);
                if div_thick > 0 {
                    let div_color = p.divider_color.as_deref().unwrap_or("f5a524").trim_start_matches('#');
                    let div_y = if !swap { cam_h as i64 - (div_thick as i64 / 2) } else { game_h as i64 - (div_thick as i64 / 2) };
                    filter_complex.push_str(&format!(
                        ";[base]drawbox=x=0:y={}:w=1080:h={}:color=0x{}@1:t=fill[divided]",
                        div_y.max(0), div_thick, div_color
                    ));
                    current_tag = "divided".to_string();
                }
            }
            "blur" => {
                let raw_fg = clamp_box(p.blur_fg_box.unwrap_or(NormalizedBox { x: 0.08, y: 0.15, w: 0.84, h: 0.70 }));
                let fg = Self::apply_box_zoom(&raw_fg, p.blur_fg_zoom.unwrap_or(1.0));
                let fg_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}", fg.w, fg.h, fg.x, fg.y);

                let bg_zoom = p.blur_bg_zoom.unwrap_or(1.25).clamp(1.0, 2.0);
                let blur_val = p.blur_intensity.unwrap_or(25).clamp(2, 60);
                let dim_pct = (p.blur_dimming.unwrap_or(40.0) / 100.0).clamp(0.0, 0.90);
                let dim_filter = if dim_pct > 0.05 {
                    format!(",drawbox=color=black@{:.2}:t=fill", dim_pct)
                } else {
                    String::new()
                };

                let mut fg_w = (1080.0 * p.blur_width_pct.unwrap_or(0.92).clamp(0.50, 1.0)).round() as u32;
                if fg_w % 2 != 0 { fg_w += 1; }
                let pos_y_pct = p.blur_pos_y.unwrap_or(0.25).clamp(0.02, 0.75);
                let fg_y = (1920.0 * pos_y_pct).round() as i64;

                filter_complex = format!(
                    "[0:v]split=2[bg][fg];\
                    [bg]scale=1080*{:.2}:1920*{:.2}:force_original_aspect_ratio=increase,crop=1080:1920,boxblur={}:5{},setsar=1[blurred];\
                    [fg]{},scale={}:-2,setsar=1[scaled];\
                    [blurred][scaled]overlay=(W-w)/2:{}[base]",
                    bg_zoom, bg_zoom, blur_val, dim_filter, fg_crop, fg_w, fg_y
                );
            }
            "single" => {
                let raw_s = clamp_box(p.single_box.unwrap_or(NormalizedBox { x: 0.35, y: 0.0, w: 0.30, h: 1.0 }));
                let s = Self::apply_box_zoom(&raw_s, p.single_zoom.unwrap_or(1.0));
                let single_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4},scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1", s.w, s.h, s.x, s.y);
                filter_complex = format!("[0:v]{}[base]", single_crop);
            }
            _ => {
                // crop_16_9
                let raw_b = clamp_box(p.box_16_9.unwrap_or(NormalizedBox { x: 0.10, y: 0.10, w: 0.80, h: 0.80 }));
                let b = Self::apply_box_zoom(&raw_b, p.single_zoom.unwrap_or(1.0));
                let box_crop = format!("crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4},scale=1920:1080,setsar=1", b.w, b.h, b.x, b.y);
                filter_complex = format!("[0:v]{}[base]", box_crop);
            }
        }

        // Headline Banner (Hook Title at top)
        if let Some(h) = p.headline {
            if h.enabled && !h.text.trim().is_empty() {
                let safe_text = Self::escape_drawtext_value(&h.text);
                let font_size = if h.font_size > 0 { h.font_size } else { 38 };
                let y_pct = if h.position_y > 0.0 { h.position_y } else { 0.08 };
                let y_px = (1920.0 * y_pct) as u32;
                let bg_col = h.bg_color.trim_start_matches('#');
                let txt_col = h.text_color.trim_start_matches('#');
                let opacity = h.bg_opacity.clamp(0.0, 1.0);

                let draw = format!(
                    ";[{}]drawtext=text='{}':fontcolor=0x{}:fontsize={}:box=1:boxcolor=0x{}@{:.2}:boxborderw=12:x=(w-text_w)/2:y={}[with_head]",
                    current_tag, safe_text, txt_col, font_size, bg_col, opacity, y_px
                );
                filter_complex.push_str(&draw);
                current_tag = "with_head".to_string();
            }
        }

        let (target_w, target_h) = if p.mode == "crop_16_9" { (1920, 1080) } else { (1080, 1920) };
        let mut temp_ass_file: Option<std::path::PathBuf> = None;

        // Subtitles Overlay (Dynamic AI Whisper ASS Karaoke or static fallback)
        if let Some(ass_path) = &p.subtitle_ass_path {
            if !ass_path.trim().is_empty() && std::path::Path::new(ass_path).exists() {
                let eff_ass = if let Ok(adapted) = Self::adapt_ass_for_resolution(ass_path, target_w, target_h) {
                    if adapted != std::path::PathBuf::from(ass_path) {
                        temp_ass_file = Some(adapted.clone());
                    }
                    adapted.to_string_lossy().to_string()
                } else {
                    ass_path.clone()
                };
                let escaped_ass = Self::escape_filter_path(&eff_ass);
                let fonts_opt = Self::resolve_fonts_dir()
                    .map(|f| format!(":fontsdir='{}'", f))
                    .unwrap_or_default();
                let draw = format!(";[{}]subtitles='{}'{}[with_sub]", current_tag, escaped_ass, fonts_opt);
                filter_complex.push_str(&draw);
                current_tag = "with_sub".to_string();
            }
        } else if let Some(sub) = p.subtitle_text {
            if !sub.trim().is_empty() {
                let safe_sub = Self::escape_drawtext_value(&sub);
                let sub_y = p.subtitle_y.unwrap_or(1400);
                let (font_col, border_col) = match p.subtitle_style.as_deref() {
                    Some("mrbeast") => ("0x00f0ff", "black"),
                    Some("minimal") => ("white", "black"),
                    Some("kick") => ("0x53fc18", "black"),
                    _ => ("0xffd700", "black"),
                };

                let draw = format!(
                    ";[{}]drawtext=text='{}':fontcolor={}:fontsize=44:borderw=5:bordercolor={}:x=(w-text_w)/2:y={}[with_sub]",
                    current_tag, safe_sub, font_col, border_col, sub_y
                );
                filter_complex.push_str(&draw);
                current_tag = "with_sub".to_string();
            }
        }

        cmd.arg("-filter_complex")
            .arg(&filter_complex)
            .arg("-map")
            .arg(format!("[{}]", current_tag))
            .arg("-map")
            .arg("0:a?");

        let (_enc_name, enc_args) = self.detect_best_video_encoder().await;
        for arg in enc_args {
            cmd.arg(arg);
        }

        cmd.arg("-c:a")
            .arg("aac")
            .arg("-b:a")
            .arg("192k");
        let lower_pro_out = p.output_path.to_lowercase();
        if lower_pro_out.ends_with(".mp4") || lower_pro_out.ends_with(".mov") || lower_pro_out.ends_with(".m4v") {
            cmd.arg("-movflags").arg("+faststart");
        }
        cmd.arg("-progress")
            .arg("pipe:1")
            .arg(&p.output_path);

        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        if let Some(app) = app_handle {
            let _ = app.emit("pro-clip-progress", ProClipProgress {
                percent: 0.0,
                current_seconds: 0.0,
                total_seconds: duration,
                fps: 0.0,
                status: "Iniciando renderizado de Clip Pro...".to_string(),
            });
        }

        self.studio_cancelled.store(false, Ordering::SeqCst);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                if let Some(ref tmp) = temp_ass_file {
                    let _ = std::fs::remove_file(tmp);
                }
                return Err(anyhow!("No se pudo iniciar FFmpeg: {}", e));
            }
        };
        if let Some(pid) = child.id() {
            *self.active_studio_pid.lock() = Some(pid);
        }
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("Failed to capture stdout"))?;
        let stderr = child.stderr.take();

        let err_task = tokio::spawn(async move {
            let mut err_buf = Vec::new();
            if let Some(mut err_stream) = stderr {
                let _ = err_stream.read_to_end(&mut err_buf).await;
            }
            String::from_utf8_lossy(&err_buf).to_string()
        });

        let mut reader = tokio::io::BufReader::new(stdout).lines();
        let mut last_reported_pct = 0.0f64;
        let mut cur_fps = 0.0f64;
        let mut was_cancelled = false;

        loop {
            if self.studio_cancelled.load(Ordering::SeqCst) {
                was_cancelled = true;
                let _ = child.kill().await;
                break;
            }
            match tokio::time::timeout(std::time::Duration::from_millis(250), reader.next_line()).await {
                Ok(Ok(Some(line))) => {
                    let trimmed = line.trim();
                    if trimmed.starts_with("fps=") {
                        if let Ok(f) = trimmed["fps=".len()..].trim().parse::<f64>() {
                            cur_fps = f;
                        }
                    } else if trimmed.starts_with("out_time_us=") {
                        if let Ok(us) = trimmed["out_time_us=".len()..].trim().parse::<f64>() {
                            let cur_sec = (us / 1_000_000.0).max(0.0);
                            let pct = ((cur_sec / duration) * 100.0).clamp(0.0, 99.5);
                            if pct - last_reported_pct >= 0.5 || pct >= 99.0 {
                                last_reported_pct = pct;
                                if let Some(app) = app_handle {
                                    let _ = app.emit("pro-clip-progress", ProClipProgress {
                                        percent: pct,
                                        current_seconds: cur_sec.min(duration),
                                        total_seconds: duration,
                                        fps: cur_fps,
                                        status: format!("Exportando Clip Pro ({:.1}% • {:.1} fps)...", pct, cur_fps),
                                    });
                                }
                            }
                        }
                    } else if trimmed == "progress=end" {
                        break;
                    }
                }
                Ok(Ok(None)) | Ok(Err(_)) => break,
                Err(_) => continue,
            }
        }

        if self.studio_cancelled.load(Ordering::SeqCst) {
            was_cancelled = true;
            let _ = child.kill().await;
        }
        let status = child.wait().await?;
        *self.active_studio_pid.lock() = None;
        let err_output = err_task.await.unwrap_or_default();
        if let Some(ref tmp) = temp_ass_file {
            let _ = std::fs::remove_file(tmp);
        }

        if was_cancelled {
            let _ = std::fs::remove_file(&p.output_path);
            return Err(anyhow!("Exportación cancelada por el usuario"));
        }

        if !status.success() {
            let sample = err_output.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" ");
            return Err(anyhow!("FFmpeg falló al exportar el clip pro: {}", sample));
        }

        if let Some(app) = app_handle {
            let _ = app.emit("pro-clip-progress", ProClipProgress {
                percent: 100.0,
                current_seconds: duration,
                total_seconds: duration,
                fps: cur_fps,
                status: "¡Clip Pro exportado con éxito!".to_string(),
            });
        }

        Ok(())
    }

    /// Adapt ASS subtitle file PlayRes and positions to match target canvas dimensions (e.g. 16:9 vs 9:16)
    pub(crate) fn adapt_ass_for_resolution(ass_path: &str, target_w: u32, target_h: u32) -> Result<std::path::PathBuf> {
        let content = std::fs::read_to_string(ass_path)?;

        let mut orig_w = 1080f64;
        let mut orig_h = 1920f64;

        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("PlayResX:") {
                if let Some(val) = trimmed.strip_prefix("PlayResX:") {
                    if let Ok(v) = val.trim().parse::<f64>() {
                        if v > 0.0 { orig_w = v; }
                    }
                }
            } else if trimmed.starts_with("PlayResY:") {
                if let Some(val) = trimmed.strip_prefix("PlayResY:") {
                    if let Ok(v) = val.trim().parse::<f64>() {
                        if v > 0.0 { orig_h = v; }
                    }
                }
            }
        }

        // If dimensions already match target, return original path
        if (orig_w.round() as u32) == target_w && (orig_h.round() as u32) == target_h {
            return Ok(std::path::PathBuf::from(ass_path));
        }

        let scale_x = target_w as f64 / orig_w;
        let scale_y = target_h as f64 / orig_h;
        let font_scale = (scale_y * 1.12).clamp(0.40, 2.0);

        let re_pos = regex::Regex::new(r"\\pos\((\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\)")
            .map_err(|e| anyhow!("Regex error: {}", e))?;
        let re_org = regex::Regex::new(r"\\org\((\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\)")
            .map_err(|e| anyhow!("Regex error: {}", e))?;

        let mut new_lines = Vec::new();

        for line in content.lines() {
            let trimmed = line.trim();

            if trimmed.starts_with("PlayResX:") {
                new_lines.push(format!("PlayResX: {}", target_w));
                continue;
            }
            if trimmed.starts_with("PlayResY:") {
                new_lines.push(format!("PlayResY: {}", target_h));
                continue;
            }

            // Adjust Style definitions (Default and BoxBg font sizes & outline widths)
            if trimmed.starts_with("Style:") {
                let mut new_parts: Vec<String> = line.split(',').map(|s| s.to_string()).collect();
                if new_parts.len() >= 17 {
                    // Part 2 is Fontsize
                    if let Ok(fs) = new_parts[2].trim().parse::<f64>() {
                        new_parts[2] = format!("{}", (fs * font_scale).round() as u32);
                    }
                    // Part 16 is Outline width
                    if let Ok(ow) = new_parts[16].trim().parse::<f64>() {
                        new_parts[16] = format!("{:.1}", (ow * font_scale).max(1.5));
                    }
                    new_lines.push(new_parts.join(","));
                    continue;
                }
            }

            // Adjust position coordinates \pos(x, y)
            let mut modified_line = line.to_string();
            if modified_line.contains(r"\pos(") {
                modified_line = re_pos.replace_all(&modified_line, |caps: &regex::Captures| {
                    let x: f64 = caps[1].parse().unwrap_or(orig_w * 0.5);
                    let y: f64 = caps[2].parse().unwrap_or(orig_h * 0.8);
                    let new_x = (x * scale_x).round();
                    let new_y = (y * scale_y).round();
                    format!(r"\pos({},{})", new_x, new_y)
                }).to_string();
            }

            // Adjust animation origin coordinates \org(x, y)
            if modified_line.contains(r"\org(") {
                modified_line = re_org.replace_all(&modified_line, |caps: &regex::Captures| {
                    let x: f64 = caps[1].parse().unwrap_or(orig_w * 0.5);
                    let y: f64 = caps[2].parse().unwrap_or(orig_h * 0.8);
                    let new_x = (x * scale_x).round();
                    let new_y = (y * scale_y).round();
                    format!(r"\org({},{})", new_x, new_y)
                }).to_string();
            }

            // If line contains vector drawing {\p1}...{\p0}, scale the drawing offsets
            if modified_line.contains(r"{\p1}") && modified_line.contains(r"{\p0}") {
                if let (Some(p1_idx), Some(p0_idx)) = (modified_line.find(r"{\p1}"), modified_line.find(r"{\p0}")) {
                    if p0_idx > p1_idx + 5 {
                        let prefix = &modified_line[..p1_idx + 5];
                        let vec_body = &modified_line[p1_idx + 5..p0_idx];
                        let suffix = &modified_line[p0_idx..];

                        let mut scaled_tokens = Vec::new();
                        for token in vec_body.split_whitespace() {
                            if let Ok(val) = token.parse::<f64>() {
                                scaled_tokens.push(format!("{:.1}", val * font_scale));
                            } else {
                                scaled_tokens.push(token.to_string());
                            }
                        }
                        modified_line = format!("{}{}{}", prefix, scaled_tokens.join(" "), suffix);
                    }
                }
            }

            new_lines.push(modified_line);
        }

        let temp_dir = std::env::temp_dir();
        let temp_path = temp_dir.join(format!(
            "twik_adapted_{}x{}_{}.ass",
            target_w,
            target_h,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));

        std::fs::write(&temp_path, new_lines.join("\n"))?;
        Ok(temp_path)
    }

    /// Export subtitles on a pure transparent background (ProRes 4444 MOV with Alpha Channel)
    /// Perfect for overlaying directly in DaVinci Resolve, Premiere Pro, Final Cut, etc.
    pub async fn export_subtitles_alpha(
        &self,
        app_handle: Option<&tauri::AppHandle>,
        subtitle_ass_path: Option<&str>,
        subtitle_text: Option<&str>,
        start_seconds: f64,
        end_seconds: f64,
        width: u32,
        height: u32,
        fps: Option<f64>,
        output_path: &str,
    ) -> Result<()> {
        let duration = (end_seconds - start_seconds).max(0.1);
        let target = std::path::Path::new(output_path);
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        // Target framerate defaults to 60fps for maximum animation smoothness, matching 60fps streams
        let target_fps = fps.unwrap_or(60.0).round().clamp(24.0, 60.0) as u32;

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-threads")
            .arg("0")
            .arg("-f")
            .arg("lavfi")
            .arg("-i")
            .arg(format!("color=c=black@0.0:s={}x{}:r={}:d={:.3},format=yuva444p10le", width, height, target_fps, duration));

        let mut temp_ass_file: Option<std::path::PathBuf> = None;
        let mut effective_ass_path: Option<String> = None;

        if let Some(ass_path) = subtitle_ass_path {
            if !ass_path.trim().is_empty() && std::path::Path::new(ass_path).exists() {
                // Adapt ASS coordinates/PlayRes to target canvas resolution (e.g. 1920x1080 vs 1080x1920)
                if let Ok(adapted) = Self::adapt_ass_for_resolution(ass_path, width, height) {
                    if adapted != std::path::PathBuf::from(ass_path) {
                        temp_ass_file = Some(adapted.clone());
                    }
                    effective_ass_path = Some(adapted.to_string_lossy().to_string());
                } else {
                    effective_ass_path = Some(ass_path.to_string());
                }
            }
        }

        if let Some(ref ass_path) = effective_ass_path {
            let escaped_ass = Self::escape_filter_path(ass_path);
            let fonts_opt = Self::resolve_fonts_dir()
                .map(|f| format!(":fontsdir='{}'", f))
                .unwrap_or_default();
            cmd.arg("-vf").arg(format!("subtitles='{}'{}:alpha=1,format=yuva444p10le", escaped_ass, fonts_opt));
        } else if let Some(txt) = subtitle_text {
            let safe_sub = Self::escape_drawtext_value(txt);
            let font_sz = if height <= 1080 { 46 } else { 68 };
            cmd.arg("-vf").arg(format!(
                "drawtext=text='{}':fontcolor=0xffd700:fontsize={}:borderw=5:bordercolor=black:x=(w-text_w)/2:y=(h-text_h)/2,format=yuva444p10le",
                safe_sub, font_sz
            ));
        }

        cmd.arg("-c:v")
            .arg("prores_ks")
            .arg("-profile:v")
            .arg("4444")
            .arg("-vendor")
            .arg("appl")
            .arg("-pix_fmt")
            .arg("yuva444p10le")
            .arg("-progress")
            .arg("pipe:1")
            .arg(output_path);

        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        self.subtitle_cancelled.store(false, Ordering::SeqCst);

        let mut child = cmd.spawn()?;
        *self.active_subtitle_pid.lock() = child.id();
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("No se pudo capturar stdout de FFmpeg"))?;
        let mut reader = tokio::io::BufReader::new(stdout).lines();

        let stderr = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut err_buf = Vec::new();
            if let Some(mut err_stream) = stderr {
                let _ = err_stream.read_to_end(&mut err_buf).await;
            }
            String::from_utf8_lossy(&err_buf).to_string()
        });

        if let Some(app) = app_handle {
            let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                percent: 0.0,
                current_seconds: 0.0,
                total_seconds: duration,
                fps: 0.0,
                status: "Iniciando renderizado ProRes 4444...".to_string(),
            });
        }

        let mut last_reported_pct = 0.0f64;
        let mut cur_fps = 0.0f64;

        while let Ok(Some(line)) = reader.next_line().await {
            if self.subtitle_cancelled.load(Ordering::SeqCst) {
                break;
            }
            let trimmed = line.trim();
            if trimmed.starts_with("fps=") {
                if let Ok(f) = trimmed["fps=".len()..].trim().parse::<f64>() {
                    cur_fps = f;
                }
            } else if trimmed.starts_with("out_time_us=") {
                if let Ok(us) = trimmed["out_time_us=".len()..].trim().parse::<f64>() {
                    let cur_sec = (us / 1_000_000.0).max(0.0);
                    let pct = ((cur_sec / duration) * 100.0).clamp(0.0, 99.5);
                    if pct - last_reported_pct >= 0.5 || pct >= 99.0 {
                        last_reported_pct = pct;
                        if let Some(app) = app_handle {
                            let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                                percent: pct,
                                current_seconds: cur_sec.min(duration),
                                total_seconds: duration,
                                fps: cur_fps,
                                status: format!("Exportando ProRes 4444 @ {}fps (Velocidad: {:.1} fps)...", target_fps, cur_fps),
                            });
                        }
                    }
                }
            } else if trimmed == "progress=end" {
                break;
            }
        }

        let is_cancelled = self.subtitle_cancelled.load(Ordering::SeqCst);
        if is_cancelled {
            let _ = child.kill().await;
        }

        let wait_res = child.wait().await;
        *self.active_subtitle_pid.lock() = None;

        // Cleanup temporary adapted ASS file if created
        if let Some(tmp) = temp_ass_file {
            let _ = std::fs::remove_file(tmp);
        }

        if is_cancelled {
            let _ = std::fs::remove_file(output_path);
            if let Some(app) = app_handle {
                let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                    percent: 0.0,
                    current_seconds: 0.0,
                    total_seconds: duration,
                    fps: 0.0,
                    status: "Exportación cancelada".to_string(),
                });
            }
            return Err(anyhow!("Exportación cancelada por el usuario"));
        }

        let status = wait_res?;
        let err_output = stderr_task.await.unwrap_or_default();

        if !status.success() {
            if let Some(app) = app_handle {
                let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                    percent: 0.0,
                    current_seconds: 0.0,
                    total_seconds: duration,
                    fps: 0.0,
                    status: "Error al exportar".to_string(),
                });
            }
            return Err(anyhow!("FFmpeg falló al exportar los subtítulos con canal alfa transparente: {}", err_output.trim()));
        }

        if let Some(app) = app_handle {
            let _ = app.emit("subtitle-alpha-progress", SubtitleAlphaProgress {
                percent: 100.0,
                current_seconds: duration,
                total_seconds: duration,
                fps: cur_fps,
                status: "¡Exportación completada con éxito!".to_string(),
            });
        }

        Ok(())
    }

    /// Renders a single transparent PNG frame of the ASS subtitles using FFmpeg + libass
    /// so the live/detailed preview matches the exact ProRes 4444 DaVinci Resolve output.
    pub async fn render_subtitle_preview_frame(
        &self,
        ass_path: &str,
        time_seconds: f64,
        width: u32,
        height: u32,
    ) -> Result<String> {
        if ass_path.trim().is_empty() || !std::path::Path::new(ass_path).exists() {
            return Err(anyhow!("No se encontró el archivo .ass para previsualizar"));
        }

        let mut temp_ass_file: Option<std::path::PathBuf> = None;
        let effective_ass_path = match Self::adapt_ass_for_resolution(ass_path, width, height) {
            Ok(adapted) => {
                if adapted != std::path::PathBuf::from(ass_path) {
                    temp_ass_file = Some(adapted.clone());
                }
                adapted.to_string_lossy().to_string()
            }
            Err(_) => ass_path.to_string(),
        };

        let escaped_ass = Self::escape_filter_path(&effective_ass_path);
        let fonts_opt = Self::resolve_fonts_dir()
            .map(|f| format!(":fontsdir='{}'", f))
            .unwrap_or_default();
        let ts = time_seconds.max(0.0);

        let mut cmd = self.create_command();
        cmd.arg("-y")
            .arg("-f")
            .arg("lavfi")
            .arg("-i")
            .arg(format!("color=c=black@0.0:s={}x{}:r=30:d=0.1,format=rgba", width, height))
            .arg("-vf")
            .arg(format!(
                "setpts=PTS+{:.3}/TB,subtitles='{}'{}:alpha=1,format=rgba",
                ts, escaped_ass, fonts_opt
            ))
            .arg("-vframes")
            .arg("1")
            .arg("-f")
            .arg("image2pipe")
            .arg("-vcodec")
            .arg("png")
            .arg("pipe:1");

        let output = cmd.output().await;

        if let Some(tmp) = temp_ass_file {
            let _ = std::fs::remove_file(tmp);
        }

        let output = output?;
        if !output.status.success() || output.stdout.is_empty() {
            let err_msg = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("Error al renderizar vista previa con FFmpeg: {}", err_msg.trim()));
        }

        let b64 = base64_encode(&output.stdout);
        Ok(format!("data:image/png;base64,{}", b64))
    }

    fn escape_ffmpeg_filter_path(path: &str) -> String {
        path.replace('\\', "/")
            .replace(':', "\\:")
            .replace('\'', "\\'")
            .replace('[', "\\[")
            .replace(']', "\\]")
    }

    fn build_compress_vf_with_fps(opts: &CompressAdvancedOptions, source_fps: f64) -> Option<String> {
        let mut filters: Vec<String> = Vec::new();

        // 1. Deinterlace / Decomb
        let deint = opts.deinterlace_mode.as_deref().unwrap_or(if opts.deinterlace { "yadif" } else { "none" });
        match deint {
            "decomb" => filters.push("yadif=mode=0:deint=interlaced".to_string()),
            "yadif" => filters.push("yadif=mode=0".to_string()),
            _ => {}
        }

        // 2. Crop (manual top:bottom:left:right or aspect ratio preset)
        if let Some(ref crop_str) = opts.crop {
            let trimmed = crop_str.trim();
            if !trimmed.is_empty() && trimmed != "none" {
                match trimmed {
                    "16:9" => filters.push("crop='min(iw,ih*16/9)':'min(ih,iw*9/16)'".to_string()),
                    "9:16" => filters.push("crop='min(iw,ih*9/16)':'min(ih,iw*16/9)'".to_string()),
                    "1:1" => filters.push("crop='min(iw,ih)':'min(iw,ih)'".to_string()),
                    "4:3" => filters.push("crop='min(iw,ih*4/3)':'min(ih,iw*3/4)'".to_string()),
                    other => {
                        let parts: Vec<u32> = other
                            .split(':')
                            .filter_map(|p| p.trim().parse::<u32>().ok())
                            .collect();
                        if parts.len() == 4 && parts.iter().any(|&v| v > 0) {
                            let (top, bottom, left, right) = (parts[0], parts[1], parts[2], parts[3]);
                            filters.push(format!(
                                "crop=iw-{}-{}:ih-{}-{}:{}:{}",
                                left, right, top, bottom, left, top
                            ));
                        }
                    }
                }
            }
        }

        // 3. Rotate & Flip
        match opts.rotate.unwrap_or(0) {
            90 => filters.push("transpose=1".to_string()),
            180 => filters.push("transpose=1,transpose=1".to_string()),
            270 => filters.push("transpose=2".to_string()),
            _ => {}
        }
        if opts.flip_h {
            filters.push("hflip".to_string());
        }
        if opts.flip_v {
            filters.push("vflip".to_string());
        }

        // 4. Denoise
        let denoise_lvl = opts.denoise_level.as_deref().unwrap_or(if opts.denoise { "light" } else { "none" });
        match denoise_lvl {
            "light" => filters.push("hqdn3d=1.5:1.5:6:6".to_string()),
            "medium" => filters.push("hqdn3d=3.0:3.0:8:8".to_string()),
            "strong" => filters.push("hqdn3d=6.0:6.0:12:12".to_string()),
            _ => {}
        }

        // 5. Scale (with Lanczos or Bicubic)
        if let Some(max_h) = opts.max_height {
            if (240..=2160).contains(&max_h) {
                let algo = if opts.scale_algorithm.as_deref() == Some("lanczos") {
                    ":flags=lanczos"
                } else {
                    ":flags=bicubic"
                };
                filters.push(format!("scale=-2:'min(ih,{})'{}", max_h, algo));
            }
        }

        // 6. Sharpen (CAS)
        match opts.sharpen.as_deref().unwrap_or("none") {
            "light" => filters.push("cas=0.25".to_string()),
            "medium" => filters.push("cas=0.5".to_string()),
            "strong" => filters.push("cas=0.8".to_string()),
            _ => {}
        }

        // 7. Color adjustments & BT.709
        let br = opts.brightness.unwrap_or(0.0).clamp(-0.3, 0.3);
        let ct = opts.contrast.unwrap_or(1.0).clamp(0.5, 1.5);
        let sat = opts.saturation.unwrap_or(1.0).clamp(0.0, 2.0);
        if br.abs() > 0.005 || (ct - 1.0).abs() > 0.005 || (sat - 1.0).abs() > 0.005 {
            filters.push(format!("eq=brightness={:.3}:contrast={:.3}:saturation={:.3}", br, ct, sat));
        }
        if opts.force_bt709 {
            filters.push("colorspace=all=bt709:iall=bt601-6-625:fast=1".to_string());
        }

        // 8. FPS control (Source vs Peak Framerate vs CFR)
        if let Some(max_fps) = opts.max_fps {
            if (12..=120).contains(&max_fps) {
                let fps_mode = opts.fps_mode.as_deref().unwrap_or("peak");
                let src = if source_fps > 1.0 { source_fps } else { 60.0 };
                match fps_mode {
                    "source" => {}
                    "peak" => {
                        if src > (max_fps as f64) + 0.5 {
                            filters.push(format!("fps={}", max_fps));
                        }
                    }
                    _ => {
                        // "cfr"
                        filters.push(format!("fps={}", max_fps));
                    }
                }
            }
        }

        // 9. Subtitle Burn-in (.srt / .ass)
        if opts.subtitle_mode.as_deref() == Some("burn") {
            if let Some(ref sub_p) = opts.subtitle_path {
                let trimmed = sub_p.trim();
                if !trimmed.is_empty() && std::path::Path::new(trimmed).exists() {
                    let escaped = Self::escape_ffmpeg_filter_path(trimmed);
                    if trimmed.to_lowercase().ends_with(".ass") || trimmed.to_lowercase().ends_with(".ssa") {
                        filters.push(format!("ass='{}'", escaped));
                    } else {
                        filters.push(format!("subtitles='{}'", escaped));
                    }
                }
            }
        }

        if filters.is_empty() {
            None
        } else {
            Some(filters.join(","))
        }
    }

    fn build_compress_audio_args(
        opts: &CompressAdvancedOptions,
        fallback_aac_kbps: u32,
        is_webm: bool,
    ) -> Vec<String> {
        let mode = opts.audio_mode.as_deref().unwrap_or("aac_auto");
        if mode == "none" {
            return vec!["-an".into()];
        }
        let mut args: Vec<String> = Vec::new();
        if let Some(lufs) = opts.normalize_lufs {
            if (-30.0..=-5.0).contains(&lufs) {
                args.push("-af".into());
                args.push(format!("loudnorm=I={:.1}:TP=-1.5:LRA=11", lufs));
            }
        }
        let ch = match opts.audio_channels.as_deref().unwrap_or("original") {
            "stereo" => Some("2"),
            "mono" => Some("1"),
            _ => None,
        };
        let needs_reencode = !args.is_empty() || ch.is_some();

        if is_webm {
            if let Some(c) = ch {
                args.extend(["-ac".into(), c.into()]);
            }
            let opus_b = match mode {
                "opus_128" => "128k",
                "opus_64" => "64k",
                _ => "96k",
            };
            args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), opus_b.into()]);
            return args;
        }

        match mode {
            "copy" if !needs_reencode => {
                args.extend(["-c:a".into(), "copy".into()]);
                return args;
            }
            "copy" | "aac_192" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]),
            "aac_320" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "320k".into()]),
            "aac_256" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "256k".into()]),
            "aac_128" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "128k".into()]),
            "aac_96" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "96k".into()]),
            "opus_128" => args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "128k".into()]),
            "opus_96" => args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "96k".into()]),
            "opus_64" => args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "64k".into()]),
            "ac3_384" => args.extend(["-c:a".into(), "ac3".into(), "-b:a".into(), "384k".into()]),
            "flac" => args.extend(["-c:a".into(), "flac".into()]),
            _ => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), format!("{}k", fallback_aac_kbps)]),
        }
        if let Some(c) = ch {
            args.extend(["-ac".into(), c.into()]);
        }
        args
    }

    fn estimate_audio_kbps_for_target(opts: &CompressAdvancedOptions, total_kbps: f64) -> f64 {
        match opts.audio_mode.as_deref().unwrap_or("aac_auto") {
            "none" => 0.0,
            "copy" => 128.0,
            "aac_320" => 320.0,
            "aac_256" => 256.0,
            "aac_192" => 192.0,
            "aac_128" | "opus_128" => 128.0,
            "aac_96" | "opus_96" => 96.0,
            "opus_64" => 64.0,
            "ac3_384" => 384.0,
            "flac" => 700.0,
            _ => {
                if total_kbps > 500.0 {
                    128.0
                } else if total_kbps > 220.0 {
                    96.0
                } else {
                    64.0
                }
            }
        }
    }

    fn resolve_unique_output_path(desired: &str) -> String {
        let p = std::path::Path::new(desired);
        if !p.exists() {
            return desired.to_string();
        }
        let parent = p.parent().unwrap_or_else(|| std::path::Path::new(""));
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("video");
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("mp4");
        for i in 1..1000 {
            let candidate = parent.join(format!("{} ({}).{}", stem, i, ext));
            if !candidate.exists() {
                return candidate.to_string_lossy().to_string();
            }
        }
        desired.to_string()
    }

    fn parse_ffmpeg_speed(trimmed: &str) -> Option<f64> {
        trimmed
            .strip_prefix("speed=")
            .and_then(|s| s.trim().trim_end_matches('x').parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0)
    }

    fn build_vbr_video_args(
        enc: &str,
        codec: &str,
        video_kbps: u32,
        speed_preset: &str,
        use_10bit: bool,
        encoder_tune: Option<&str>,
    ) -> Vec<String> {
        let maxrate_kbps = ((video_kbps as f64) * 1.25).round() as u32;
        let bufsize_kbps = (video_kbps * 2).max(500);
        let nv_preset = match speed_preset {
            "ultrafast" => "p2",
            "fast" => "p4",
            "slow" | "veryslow" => "p6",
            _ => "p5",
        };
        let sw_preset = match speed_preset {
            "ultrafast" | "fast" | "medium" | "slow" => speed_preset,
            "veryslow" => "slow",
            _ => "medium",
        };
        let svt_preset = match speed_preset {
            "ultrafast" => "10",
            "fast" => "8",
            "slow" | "veryslow" => "5",
            _ => "6",
        };
        let amf_quality = match speed_preset {
            "ultrafast" | "fast" => "speed",
            "slow" | "veryslow" => "quality",
            _ => "balanced",
        };
        let use_hevc = codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265");

        let mut args = vec!["-c:v".into(), enc.to_string()];
        if enc.ends_with("_nvenc") {
            args.extend([
                "-preset".into(), nv_preset.into(),
                "-rc".into(), "vbr".into(),
                "-multipass".into(), "qres".into(),
                "-rc-lookahead".into(), "32".into(),
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
                "-spatial-aq".into(), "1".into(),
            ]);
            if use_hevc && use_10bit {
                args.extend(["-profile:v".into(), "main10".into()]);
            }
        } else if enc.ends_with("_qsv") {
            args.extend([
                "-preset".into(), sw_preset.into(),
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
            ]);
            if use_hevc && use_10bit {
                args.extend(["-profile:v".into(), "main10".into()]);
            }
        } else if enc.ends_with("_amf") {
            args.extend([
                "-quality".into(), amf_quality.into(),
                "-rc".into(), "vbr_peak".into(),
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
            ]);
            if use_hevc && use_10bit {
                args.extend(["-profile:v".into(), "main10".into()]);
            }
        } else if enc == "libsvtav1" {
            args.extend([
                "-preset".into(), svt_preset.into(),
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
                "-svtav1-params".into(), "rc=1".into(),
            ]);
        } else if enc == "libaom-av1" {
            args.extend([
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
                "-cpu-used".into(), "6".into(),
                "-row-mt".into(), "1".into(),
            ]);
        } else {
            args.extend([
                "-b:v".into(), format!("{}k", video_kbps),
                "-maxrate".into(), format!("{}k", maxrate_kbps),
                "-bufsize".into(), format!("{}k", bufsize_kbps),
            ]);
        }
        if use_hevc {
            args.extend(["-tag:v".into(), "hvc1".into()]);
        }
        if let Some(tune) = encoder_tune {
            if (enc == "libx264" && matches!(tune, "film" | "animation" | "grain" | "stillimage" | "fastdecode" | "zerolatency"))
                || (enc == "libx265" && matches!(tune, "grain" | "fastdecode" | "zerolatency" | "animation"))
            {
                args.extend(["-tune".into(), tune.into()]);
            }
        }
        args
    }

    /// Compresses a video using either CRF/CQ or 2-pass target MB with HandBrake-style controls.
    pub async fn compress_video(
        &self,
        app_handle: Option<&tauri::AppHandle>,
        job_id: &str,
        input_path: &str,
        output_path: &str,
        mode: &str,
        codec: &str,
        crf: u32,
        target_mb: Option<f64>,
        options: Option<CompressAdvancedOptions>,
    ) -> Result<CompressVideoResult> {
        let opts = options.unwrap_or_default();
        let speed_preset = opts.encoder_preset.as_deref().unwrap_or("medium");
        let encoder_mode = opts.encoder_mode.as_deref().unwrap_or("auto");
        let encoder_tune = opts.encoder_tune.as_deref().filter(|t| *t != "none" && !t.is_empty());
        let use_hevc = codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265");
        let use_av1 = codec.eq_ignore_ascii_case("av1");
        let use_10bit = opts.bit_depth.as_deref() == Some("10bit") && (use_hevc || use_av1);
        let pix_fmt = if use_10bit { "yuv420p10le" } else { "yuv420p" };

        let container = opts.container.as_deref().unwrap_or("mp4").to_lowercase();
        let is_mp4 = container == "mp4";
        let is_webm = container == "webm";
        let trim_start = opts.trim_start.filter(|t| *t > 0.05);
        let trim_end = opts.trim_end.filter(|t| *t > 0.1);
        let cancel_flag = Arc::new(AtomicBool::new(false));
        {
            let mut jobs = self.active_compress_jobs.lock();
            jobs.insert(job_id.to_string(), (cancel_flag.clone(), None));
        }

        let set_job_pid = |pid: Option<u32>| {
            let mut jobs = self.active_compress_jobs.lock();
            if let Some(entry) = jobs.get_mut(job_id) {
                entry.1 = pid;
            }
        };

        let resolved = self.resolve_video_path(input_path);
        let original_bytes = tokio::fs::metadata(&resolved)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if original_bytes == 0 {
            self.active_compress_jobs.lock().remove(job_id);
            return Err(anyhow!("El archivo de origen no existe o está vacío"));
        }

        let unique_out_path = Self::resolve_unique_output_path(output_path);
        let output_path = unique_out_path.as_str();

        if let Some(parent) = std::path::Path::new(output_path).parent() {
            if !parent.as_os_str().is_empty() {
                if let Err(e) = tokio::fs::create_dir_all(parent).await {
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("No se pudo crear la carpeta de destino: {}", e));
                }
            }
        }

        let meta = self.get_video_metadata(&resolved).await.ok();
        let source_fps = meta.as_ref().map(|m| m.fps).unwrap_or(60.0);
        let vf_opt = Self::build_compress_vf_with_fps(&opts, source_fps);
        let raw_duration = meta.as_ref().map(|m| m.duration_seconds).unwrap_or(0.0).max(1.0);
        let duration = match (trim_start, trim_end) {
            (Some(s), Some(e)) if e > s => (e - s).max(1.0),
            (Some(s), None) if raw_duration > s => (raw_duration - s).max(1.0),
            (None, Some(e)) => e.min(raw_duration).max(1.0),
            _ => raw_duration,
        };

        let is_target_mb = mode == "target_mb" && target_mb.unwrap_or(0.0) > 0.5;
        let allow_faststart = is_mp4
            && if is_target_mb {
                target_mb.unwrap_or(0.0) <= 4096.0
            } else {
                original_bytes <= 4 * 1024 * 1024 * 1024
            };
        let embed_sub_path = if opts.subtitle_mode.as_deref() == Some("embed") && !is_webm {
            opts.subtitle_path
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty() && std::path::Path::new(s).exists())
                .map(|s| s.to_string())
        } else {
            None
        };
        let encoder_used: String;

        let apply_input_trim = |c: &mut Command| {
            if let Some(s) = trim_start {
                c.args(["-ss", &format!("{:.3}", s)]);
            }
            if let Some(e) = trim_end {
                let start_base = trim_start.unwrap_or(0.0);
                if e > start_base {
                    c.args(["-t", &format!("{:.3}", e - start_base)]);
                }
            }
        };

        let drain_stderr = |child: &mut Child| -> tokio::task::JoinHandle<String> {
            let stderr = child.stderr.take();
            tokio::spawn(async move {
                let mut buf = String::new();
                if let Some(mut s) = stderr {
                    let _ = s.read_to_string(&mut buf).await;
                }
                buf
            })
        };

        if is_target_mb {
            let mb = target_mb.unwrap_or(24.0).clamp(1.0, 40000.0);
            let total_kbps = (mb * 8192.0 * 0.92) / duration;
            let audio_kbps = Self::estimate_audio_kbps_for_target(&opts, total_kbps);
            let video_kbps = (total_kbps - audio_kbps).max(120.0).round() as u32;
            let (hw_enc, _) = self
                .detect_video_encoder_pro(codec, crf, speed_preset, encoder_mode, encoder_tune, use_10bit)
                .await;
            let is_hw = hw_enc.ends_with("_nvenc") || hw_enc.ends_with("_qsv") || hw_enc.ends_with("_amf");

            if is_hw || use_av1 {
                encoder_used = format!("{} (VBR{})", hw_enc, if use_10bit { " 10-bit" } else { "" });
                let mut cmd = self.create_command_with_priority(opts.low_priority);
                cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-threads", "0"]);
                apply_input_trim(&mut cmd);
                cmd.args(["-i", &resolved]);
                if let Some(ref sub_p) = embed_sub_path {
                    cmd.args(["-i", sub_p]);
                }
                for a in Self::build_vbr_video_args(&hw_enc, codec, video_kbps, speed_preset, use_10bit, encoder_tune) {
                    cmd.arg(a);
                }
                if let Some(ref vf) = vf_opt {
                    cmd.args(["-vf", vf]);
                }
                if opts.strip_metadata {
                    cmd.args(["-map_metadata", "-1"]);
                }
                if !opts.keep_chapters {
                    cmd.args(["-map_chapters", "-1"]);
                }
                cmd.args(["-pix_fmt", pix_fmt]);
                for a in Self::build_compress_audio_args(&opts, audio_kbps as u32, is_webm) {
                    cmd.arg(a);
                }
                if embed_sub_path.is_some() {
                    cmd.args(["-map", "0:v:0", "-map", "0:a?", "-map", "1:0"]);
                    cmd.args(["-c:s", if is_mp4 { "mov_text" } else { "srt" }]);
                }
                if allow_faststart {
                    cmd.args(["-movflags", "+faststart"]);
                }
                cmd.args(["-progress", "pipe:1", output_path])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

                let mut child = match cmd.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        self.active_compress_jobs.lock().remove(job_id);
                        return Err(e.into());
                    }
                };
                set_job_pid(child.id());
                let stderr_task = drain_stderr(&mut child);

                if let Some(stdout) = child.stdout.take() {
                    let mut reader = tokio::io::BufReader::new(stdout).lines();
                    let mut cur_fps = 0.0_f64;
                    let mut cur_speed = 0.0_f64;
                    let mut cur_size = 0_u64;
                    while let Ok(Some(line)) = reader.next_line().await {
                        if cancel_flag.load(Ordering::SeqCst) {
                            let _ = child.kill().await;
                            break;
                        }
                        let trimmed = line.trim();
                        if let Some(f_str) = trimmed.strip_prefix("fps=") {
                            if let Ok(f) = f_str.trim().parse::<f64>() {
                                cur_fps = f;
                            }
                        } else if let Some(sp) = Self::parse_ffmpeg_speed(trimmed) {
                            cur_speed = sp;
                        } else if let Some(sz_str) = trimmed.strip_prefix("total_size=") {
                            if let Ok(sz) = sz_str.trim().parse::<u64>() {
                                cur_size = sz;
                            }
                        } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                            if let Ok(us) = us_str.parse::<f64>() {
                                let cur = (us / 1_000_000.0).max(0.0);
                                let pct = ((cur / duration) * 100.0).clamp(0.5, 99.5);
                                let eta = if cur_speed > 0.05 { ((duration - cur).max(0.0)) / cur_speed } else { 0.0 };
                                if let Some(app) = app_handle {
                                    let _ = app.emit("video-compress-progress", CompressProgress {
                                        job_id: job_id.to_string(),
                                        percent: pct,
                                        current_seconds: cur.min(duration),
                                        total_seconds: duration,
                                        fps: cur_fps,
                                        speed: cur_speed,
                                        eta_seconds: eta,
                                        output_bytes: cur_size,
                                        status: format!("Comprimiendo a {:.0} MB ({:.1} fps)...", mb, cur_fps),
                                    });
                                }
                            }
                        } else if trimmed == "progress=end" {
                            break;
                        }
                    }
                }
                let status = child.wait().await;
                let err_detail = stderr_task.await.unwrap_or_default();
                set_job_pid(None);

                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = tokio::fs::remove_file(output_path).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Compresión cancelada por el usuario"));
                }
                if !status.map(|s| s.success()).unwrap_or(false) {
                    let _ = tokio::fs::remove_file(output_path).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("FFmpeg falló ({}): {}", encoder_used, err_detail.trim()));
                }
            } else {
                let pass_log = std::env::temp_dir().join(format!("twikhub_2pass_{}_{}", std::process::id(), job_id.replace(|c: char| !c.is_ascii_alphanumeric(), "_")));
                let pass_log_str = pass_log.to_string_lossy().to_string();
                encoder_used = if use_hevc {
                    "libx265 (2-Pass)".to_string()
                } else {
                    "libx264 (2-Pass)".to_string()
                };

                let sw_preset = match speed_preset {
                    "ultrafast" | "fast" | "medium" | "slow" => speed_preset,
                    _ => "fast",
                };

                // Pass 1 (honors trim, vf filters, and preset)
                let mut p1 = self.create_command_with_priority(opts.low_priority);
                p1.args(["-y", "-hide_banner", "-loglevel", "error", "-threads", "0"]);
                apply_input_trim(&mut p1);
                p1.args(["-i", &resolved]);
                if use_hevc {
                    let stats_path = format!("{}_x265.log", pass_log_str);
                    p1.args([
                        "-c:v", "libx265", "-preset", sw_preset,
                        "-b:v", &format!("{}k", video_kbps),
                        "-x265-params", &format!("pass=1:stats={}:no-info=1", stats_path.replace('\\', "/").replace(':', "\\:")),
                    ]);
                    if use_10bit {
                        p1.args(["-profile:v", "main10"]);
                    }
                } else {
                    p1.args([
                        "-c:v", "libx264", "-preset", sw_preset,
                        "-b:v", &format!("{}k", video_kbps),
                        "-pass", "1", "-passlogfile", &pass_log_str,
                    ]);
                }
                if let Some(tune) = encoder_tune {
                    if (!use_hevc && matches!(tune, "film" | "animation" | "grain" | "stillimage" | "fastdecode" | "zerolatency"))
                        || (use_hevc && matches!(tune, "grain" | "fastdecode" | "zerolatency" | "animation"))
                    {
                        p1.args(["-tune", tune]);
                    }
                }
                if let Some(ref vf) = vf_opt {
                    p1.args(["-vf", vf]);
                }
                p1.args(["-pix_fmt", pix_fmt, "-an", "-f", "mp4", "-progress", "pipe:1"]);
                #[cfg(windows)]
                p1.arg("NUL");
                #[cfg(not(windows))]
                p1.arg("/dev/null");
                p1.stdout(Stdio::piped()).stderr(Stdio::piped());

                let mut p1_child = match p1.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        self.active_compress_jobs.lock().remove(job_id);
                        return Err(e.into());
                    }
                };
                set_job_pid(p1_child.id());
                let p1_err_task = drain_stderr(&mut p1_child);

                if let Some(stdout) = p1_child.stdout.take() {
                    let mut reader = tokio::io::BufReader::new(stdout).lines();
                    let mut cur_fps = 0.0_f64;
                    let mut cur_speed = 0.0_f64;
                    while let Ok(Some(line)) = reader.next_line().await {
                        if cancel_flag.load(Ordering::SeqCst) {
                            let _ = p1_child.kill().await;
                            break;
                        }
                        let trimmed = line.trim();
                        if let Some(f_str) = trimmed.strip_prefix("fps=") {
                            if let Ok(f) = f_str.trim().parse::<f64>() {
                                cur_fps = f;
                            }
                        } else if let Some(sp) = Self::parse_ffmpeg_speed(trimmed) {
                            cur_speed = sp;
                        } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                            if let Ok(us) = us_str.parse::<f64>() {
                                let cur = (us / 1_000_000.0).max(0.0);
                                let pct = ((cur / duration) * 50.0).clamp(0.5, 49.5);
                                let eta = if cur_speed > 0.05 { ((duration - cur).max(0.0) + duration) / cur_speed } else { 0.0 };
                                if let Some(app) = app_handle {
                                    let _ = app.emit("video-compress-progress", CompressProgress {
                                        job_id: job_id.to_string(),
                                        percent: pct,
                                        current_seconds: cur.min(duration),
                                        total_seconds: duration,
                                        fps: cur_fps,
                                        speed: cur_speed,
                                        eta_seconds: eta,
                                        output_bytes: 0,
                                        status: format!("Comprimiendo a {:.0} MB (Pasada 1/2 • {:.1} fps)...", mb, cur_fps),
                                    });
                                }
                            }
                        } else if trimmed == "progress=end" {
                            break;
                        }
                    }
                }
                let p1_status = p1_child.wait().await;
                let p1_err = p1_err_task.await.unwrap_or_default();
                set_job_pid(None);

                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = tokio::fs::remove_file(format!("{}-0.log", pass_log_str)).await;
                    let _ = tokio::fs::remove_file(format!("{}-0.log.mbtree", pass_log_str)).await;
                    let _ = tokio::fs::remove_file(format!("{}_x265.log", pass_log_str)).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Compresión cancelada por el usuario"));
                }
                if !p1_status.map(|s| s.success()).unwrap_or(false) {
                    let _ = tokio::fs::remove_file(format!("{}-0.log", pass_log_str)).await;
                    let _ = tokio::fs::remove_file(format!("{}-0.log.mbtree", pass_log_str)).await;
                    let _ = tokio::fs::remove_file(format!("{}_x265.log", pass_log_str)).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Falló la primera pasada 2-pass: {}", p1_err.trim()));
                }

                // Pass 2 (honors trim, vf filters, audio options, metadata, and preset)
                let mut p2 = self.create_command_with_priority(opts.low_priority);
                p2.args(["-y", "-hide_banner", "-loglevel", "error", "-threads", "0"]);
                apply_input_trim(&mut p2);
                p2.args(["-i", &resolved]);
                if let Some(ref sub_p) = embed_sub_path {
                    p2.args(["-i", sub_p]);
                }
                if use_hevc {
                    let stats_path = format!("{}_x265.log", pass_log_str);
                    p2.args([
                        "-c:v", "libx265", "-preset", sw_preset,
                        "-b:v", &format!("{}k", video_kbps),
                        "-x265-params", &format!("pass=2:stats={}:no-info=1", stats_path.replace('\\', "/").replace(':', "\\:")),
                        "-tag:v", "hvc1",
                    ]);
                    if use_10bit {
                        p2.args(["-profile:v", "main10"]);
                    }
                } else {
                    p2.args([
                        "-c:v", "libx264", "-preset", sw_preset,
                        "-b:v", &format!("{}k", video_kbps),
                        "-pass", "2", "-passlogfile", &pass_log_str,
                    ]);
                }
                if let Some(tune) = encoder_tune {
                    if (!use_hevc && matches!(tune, "film" | "animation" | "grain" | "stillimage" | "fastdecode" | "zerolatency"))
                        || (use_hevc && matches!(tune, "grain" | "fastdecode" | "zerolatency" | "animation"))
                    {
                        p2.args(["-tune", tune]);
                    }
                }
                if let Some(ref vf) = vf_opt {
                    p2.args(["-vf", vf]);
                }
                if opts.strip_metadata {
                    p2.args(["-map_metadata", "-1"]);
                }
                if !opts.keep_chapters {
                    p2.args(["-map_chapters", "-1"]);
                }
                p2.args(["-pix_fmt", pix_fmt]);
                for a in Self::build_compress_audio_args(&opts, audio_kbps as u32, is_webm) {
                    p2.arg(a);
                }
                if embed_sub_path.is_some() {
                    p2.args(["-map", "0:v:0", "-map", "0:a?", "-map", "1:0"]);
                    p2.args(["-c:s", if is_mp4 { "mov_text" } else { "srt" }]);
                }
                if allow_faststart {
                    p2.args(["-movflags", "+faststart"]);
                }
                p2.args(["-progress", "pipe:1", output_path]);
                p2.stdout(Stdio::piped()).stderr(Stdio::piped());

                let mut child = match p2.spawn() {
                    Ok(c) => c,
                    Err(e) => {
                        let _ = tokio::fs::remove_file(format!("{}-0.log", pass_log_str)).await;
                        let _ = tokio::fs::remove_file(format!("{}-0.log.mbtree", pass_log_str)).await;
                        let _ = tokio::fs::remove_file(format!("{}_x265.log", pass_log_str)).await;
                        self.active_compress_jobs.lock().remove(job_id);
                        return Err(e.into());
                    }
                };
                set_job_pid(child.id());
                let p2_err_task = drain_stderr(&mut child);

                if let Some(stdout) = child.stdout.take() {
                    let mut reader = tokio::io::BufReader::new(stdout).lines();
                    let mut cur_fps = 0.0_f64;
                    let mut cur_speed = 0.0_f64;
                    let mut cur_size = 0_u64;
                    while let Ok(Some(line)) = reader.next_line().await {
                        if cancel_flag.load(Ordering::SeqCst) {
                            let _ = child.kill().await;
                            break;
                        }
                        let trimmed = line.trim();
                        if let Some(f_str) = trimmed.strip_prefix("fps=") {
                            if let Ok(f) = f_str.trim().parse::<f64>() {
                                cur_fps = f;
                            }
                        } else if let Some(sp) = Self::parse_ffmpeg_speed(trimmed) {
                            cur_speed = sp;
                        } else if let Some(sz_str) = trimmed.strip_prefix("total_size=") {
                            if let Ok(sz) = sz_str.trim().parse::<u64>() {
                                cur_size = sz;
                            }
                        } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                            if let Ok(us) = us_str.parse::<f64>() {
                                let cur = (us / 1_000_000.0).max(0.0);
                                let pct = (50.0 + (cur / duration) * 50.0).clamp(50.0, 99.5);
                                let eta = if cur_speed > 0.05 { ((duration - cur).max(0.0)) / cur_speed } else { 0.0 };
                                if let Some(app) = app_handle {
                                    let _ = app.emit("video-compress-progress", CompressProgress {
                                        job_id: job_id.to_string(),
                                        percent: pct,
                                        current_seconds: cur.min(duration),
                                        total_seconds: duration,
                                        fps: cur_fps,
                                        speed: cur_speed,
                                        eta_seconds: eta,
                                        output_bytes: cur_size,
                                        status: format!("Comprimiendo a {:.0} MB (Pasada 2/2 • {:.1} fps)...", mb, cur_fps),
                                    });
                                }
                            }
                        } else if trimmed == "progress=end" {
                            break;
                        }
                    }
                }
                let status = child.wait().await;
                let p2_err = p2_err_task.await.unwrap_or_default();
                set_job_pid(None);
                let _ = tokio::fs::remove_file(format!("{}-0.log", pass_log_str)).await;
                let _ = tokio::fs::remove_file(format!("{}-0.log.mbtree", pass_log_str)).await;
                let _ = tokio::fs::remove_file(format!("{}_x265.log", pass_log_str)).await;

                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = tokio::fs::remove_file(output_path).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Compresión cancelada por el usuario"));
                }
                if !status.map(|s| s.success()).unwrap_or(false) {
                    let _ = tokio::fs::remove_file(output_path).await;
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(anyhow!("Falló la segunda pasada 2-pass: {}", p2_err.trim()));
                }
            }
        } else {
            let (enc_name, enc_args) = self
                .detect_video_encoder_pro(codec, crf, speed_preset, encoder_mode, encoder_tune, use_10bit)
                .await;
            encoder_used = if use_10bit {
                format!("{} (10-bit)", enc_name)
            } else {
                enc_name
            };

            if cancel_flag.load(Ordering::SeqCst) {
                self.active_compress_jobs.lock().remove(job_id);
                return Err(anyhow!("Compresión cancelada por el usuario"));
            }

            let mut cmd = self.create_command_with_priority(opts.low_priority);
            cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
            apply_input_trim(&mut cmd);
            cmd.args(["-i", &resolved]);
            if let Some(ref sub_p) = embed_sub_path {
                cmd.args(["-i", sub_p]);
            }
            for arg in enc_args {
                cmd.arg(arg);
            }
            if let Some(ref vf) = vf_opt {
                cmd.args(["-vf", vf]);
            }
            if opts.strip_metadata {
                cmd.args(["-map_metadata", "-1"]);
            }
            if !opts.keep_chapters {
                cmd.args(["-map_chapters", "-1"]);
            }
            cmd.args(["-pix_fmt", pix_fmt]);
            for a in Self::build_compress_audio_args(&opts, 192, is_webm) {
                cmd.arg(a);
            }
            if embed_sub_path.is_some() {
                cmd.args(["-map", "0:v:0", "-map", "0:a?", "-map", "1:0"]);
                cmd.args(["-c:s", if is_mp4 { "mov_text" } else { "srt" }]);
            }
            if allow_faststart {
                cmd.args(["-movflags", "+faststart"]);
            }
            cmd.args(["-progress", "pipe:1", output_path])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    self.active_compress_jobs.lock().remove(job_id);
                    return Err(e.into());
                }
            };
            set_job_pid(child.id());
            let err_task = drain_stderr(&mut child);

            if let Some(stdout) = child.stdout.take() {
                let mut reader = tokio::io::BufReader::new(stdout).lines();
                let mut cur_fps = 0.0_f64;
                let mut cur_speed = 0.0_f64;
                let mut cur_size = 0_u64;
                while let Ok(Some(line)) = reader.next_line().await {
                    if cancel_flag.load(Ordering::SeqCst) {
                        let _ = child.kill().await;
                        break;
                    }
                    let trimmed = line.trim();
                    if let Some(f_str) = trimmed.strip_prefix("fps=") {
                        if let Ok(f) = f_str.trim().parse::<f64>() {
                            cur_fps = f;
                        }
                    } else if let Some(sp) = Self::parse_ffmpeg_speed(trimmed) {
                        cur_speed = sp;
                    } else if let Some(sz_str) = trimmed.strip_prefix("total_size=") {
                        if let Ok(sz) = sz_str.trim().parse::<u64>() {
                            cur_size = sz;
                        }
                    } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                        if let Ok(us) = us_str.parse::<f64>() {
                            let cur = (us / 1_000_000.0).max(0.0);
                            let pct = ((cur / duration) * 100.0).clamp(0.5, 99.5);
                            let eta = if cur_speed > 0.05 { ((duration - cur).max(0.0)) / cur_speed } else { 0.0 };
                            if let Some(app) = app_handle {
                                let _ = app.emit("video-compress-progress", CompressProgress {
                                    job_id: job_id.to_string(),
                                    percent: pct,
                                    current_seconds: cur.min(duration),
                                    total_seconds: duration,
                                    fps: cur_fps,
                                    speed: cur_speed,
                                    eta_seconds: eta,
                                    output_bytes: cur_size,
                                    status: format!("Optimizando peso ({} • {:.1} fps)...", encoder_used, cur_fps),
                                });
                            }
                        }
                    } else if trimmed == "progress=end" {
                        break;
                    }
                }
            }
            let status = child.wait().await;
            let err_detail = err_task.await.unwrap_or_default();
            set_job_pid(None);

            if cancel_flag.load(Ordering::SeqCst) {
                let _ = tokio::fs::remove_file(output_path).await;
                self.active_compress_jobs.lock().remove(job_id);
                return Err(anyhow!("Compresión cancelada por el usuario"));
            }
            if !status.map(|s| s.success()).unwrap_or(false) {
                let _ = tokio::fs::remove_file(output_path).await;
                self.active_compress_jobs.lock().remove(job_id);
                return Err(anyhow!("FFmpeg falló al comprimir con {}: {}", encoder_used, err_detail.trim()));
            }
        }

        self.active_compress_jobs.lock().remove(job_id);

        let compressed_bytes = tokio::fs::metadata(output_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);

        if compressed_bytes == 0 {
            let _ = tokio::fs::remove_file(output_path).await;
            return Err(anyhow!(
                "FFmpeg finalizó sin generar el archivo de salida en {}",
                output_path
            ));
        }

        let mut final_output_path = output_path.to_string();
        if opts.replace_original && compressed_bytes > 0 && (compressed_bytes < original_bytes || is_target_mb) {
            let in_p = std::path::Path::new(&resolved);
            let out_p = std::path::Path::new(output_path);
            if in_p != out_p {
                let same_ext = in_p
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case(&container))
                    .unwrap_or(false);
                if same_ext {
                    if tokio::fs::remove_file(in_p).await.is_ok() {
                        if tokio::fs::rename(out_p, in_p).await.is_ok() {
                            final_output_path = resolved.clone();
                        }
                    }
                } else {
                    let _ = tokio::fs::remove_file(in_p).await;
                }
            }
        }

        let saved_percent = if original_bytes > 0 {
            ((original_bytes as f64 - compressed_bytes as f64) / original_bytes as f64) * 100.0
        } else {
            0.0
        };

        if let Some(app) = app_handle {
            let _ = app.emit("video-compress-progress", CompressProgress {
                job_id: job_id.to_string(),
                percent: 100.0,
                current_seconds: duration,
                total_seconds: duration,
                fps: 0.0,
                speed: 0.0,
                eta_seconds: 0.0,
                output_bytes: compressed_bytes,
                status: format!("Compresión completada ({:.1}% ahorro)", saved_percent),
            });
        }

        Ok(CompressVideoResult {
            output_path: final_output_path,
            original_bytes,
            compressed_bytes,
            saved_percent,
            kept_original: false,
            encoder_used,
        })
    }

    /// Encodes a fast 5-second preview clip with the chosen compression settings to estimate final quality and size,
    /// plus an untouched 5-second original clip for A/B comparison.
    pub async fn preview_compress_sample(
        &self,
        input_path: &str,
        mode: &str,
        codec: &str,
        crf: u32,
        target_mb: Option<f64>,
        options: Option<CompressAdvancedOptions>,
    ) -> Result<CompressPreviewResult> {
        let opts = options.unwrap_or_default();
        let speed_preset = opts.encoder_preset.as_deref().unwrap_or("medium");
        let encoder_mode = opts.encoder_mode.as_deref().unwrap_or("auto");
        let encoder_tune = opts.encoder_tune.as_deref().filter(|t| *t != "none" && !t.is_empty());
        let use_hevc = codec.eq_ignore_ascii_case("hevc") || codec.eq_ignore_ascii_case("h265");
        let use_av1 = codec.eq_ignore_ascii_case("av1");
        let use_10bit = opts.bit_depth.as_deref() == Some("10bit") && (use_hevc || use_av1);
        let pix_fmt = if use_10bit { "yuv420p10le" } else { "yuv420p" };
        let container = opts.container.as_deref().unwrap_or("mp4").to_lowercase();
        let is_webm = container == "webm";
        let resolved = self.resolve_video_path(input_path);
        let meta = self.get_video_metadata(&resolved).await?;
        let total_dur = meta.duration_seconds.max(1.0);
        let default_start = if total_dur > 15.0 { total_dur * 0.2 } else { 0.0 };
        let start_sec = opts
            .preview_start_sec
            .or(opts.trim_start)
            .filter(|t| *t >= 0.0 && *t < total_dur)
            .unwrap_or(default_start);
        let sample_dur = (total_dur - start_sec).clamp(1.0, 5.0);

        let ts = chrono::Utc::now().timestamp_millis();
        let ext = if is_webm { "webm" } else if container == "mkv" { "mkv" } else { "mp4" };
        let sample_path = std::env::temp_dir()
            .join(format!("twikhub_preview_{}_{}.{}", std::process::id(), ts, ext));
        let sample_path_str = sample_path.to_string_lossy().to_string();

        let orig_sample_path = std::env::temp_dir()
            .join(format!("twikhub_preview_orig_{}_{}.mp4", std::process::id(), ts));
        let orig_sample_path_str = orig_sample_path.to_string_lossy().to_string();

        // Extract fast untouched original 5s clip for A/B comparison
        let mut orig_cmd = self.create_command();
        orig_cmd.args([
            "-y", "-hide_banner", "-loglevel", "error",
            "-ss", &format!("{:.3}", start_sec),
            "-t", &format!("{:.3}", sample_dur),
            "-i", &resolved,
            "-c", "copy",
            &orig_sample_path_str,
        ]);
        let orig_ok = orig_cmd.output().await.map(|o| o.status.success()).unwrap_or(false);
        let original_sample_bytes = if orig_ok {
            tokio::fs::metadata(&orig_sample_path).await.map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };

        let (enc_name, enc_args) = self
            .detect_video_encoder_pro(codec, crf, speed_preset, encoder_mode, encoder_tune, use_10bit)
            .await;
        let mut cmd = self.create_command();
        cmd.args([
            "-y", "-hide_banner", "-loglevel", "error",
            "-ss", &format!("{:.3}", start_sec),
            "-t", &format!("{:.3}", sample_dur),
            "-i", &resolved,
        ]);

        let is_target_mb = mode == "target_mb" && target_mb.unwrap_or(0.0) > 0.5;
        if is_target_mb {
            let mb = target_mb.unwrap_or(24.0).clamp(1.0, 40000.0);
            let total_kbps = (mb * 8192.0 * 0.92) / total_dur;
            let audio_kbps = Self::estimate_audio_kbps_for_target(&opts, total_kbps);
            let video_kbps = (total_kbps - audio_kbps).max(120.0).round() as u32;
            for a in Self::build_vbr_video_args(&enc_name, codec, video_kbps, speed_preset, use_10bit, encoder_tune) {
                cmd.arg(a);
            }
            for a in Self::build_compress_audio_args(&opts, audio_kbps as u32, is_webm) {
                cmd.arg(a);
            }
        } else {
            for a in enc_args {
                cmd.arg(a);
            }
            for a in Self::build_compress_audio_args(&opts, 192, is_webm) {
                cmd.arg(a);
            }
        }

        if let Some(vf) = Self::build_compress_vf_with_fps(&opts, meta.fps) {
            cmd.args(["-vf", &vf]);
        }
        if opts.strip_metadata {
            cmd.args(["-map_metadata", "-1"]);
        }
        cmd.args(["-pix_fmt", pix_fmt, &sample_path_str]);

        let output = cmd.output().await?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            let _ = tokio::fs::remove_file(&sample_path).await;
            let _ = tokio::fs::remove_file(&orig_sample_path).await;
            return Err(anyhow!("Error al generar vista previa: {}", err.trim()));
        }

        let sample_bytes = tokio::fs::metadata(&sample_path).await.map(|m| m.len()).unwrap_or(0);
        let eff_total = match (opts.trim_start, opts.trim_end) {
            (Some(s), Some(e)) if e > s => (e - s).max(1.0),
            (Some(s), None) if total_dur > s => (total_dur - s).max(1.0),
            (None, Some(e)) => e.min(total_dur).max(1.0),
            _ => total_dur,
        };
        let estimated_total_bytes = ((sample_bytes as f64 / sample_dur.max(0.5)) * eff_total).round() as u64;

        Ok(CompressPreviewResult {
            sample_path: sample_path_str,
            sample_bytes,
            sample_duration: sample_dur,
            estimated_total_bytes,
            encoder_used: if use_10bit { format!("{} (10-bit)", enc_name) } else { enc_name },
            original_sample_path: if orig_ok { orig_sample_path_str } else { String::new() },
            original_sample_bytes,
        })
    }

    pub async fn verify_media_integrity(&self, input_path: &str) -> Result<MediaIntegrityResult> {
        let resolved = self.resolve_video_path(input_path);
        let size = tokio::fs::metadata(&resolved)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if size == 0 {
            return Ok(MediaIntegrityResult {
                valid: false,
                file_size_bytes: 0,
                duration_seconds: 0.0,
                width: 0,
                height: 0,
                message: "El archivo no existe o está vacío (0 bytes).".to_string(),
            });
        }
        match self.get_video_metadata(&resolved).await {
            Ok(meta) => {
                let valid = meta.duration_seconds > 0.1 && (meta.width > 0 || meta.height > 0 || size > 1024);
                let message = if valid {
                    format!(
                        "Archivo íntegro ({}x{}, {:.1}s, {:.1} fps).",
                        meta.width, meta.height, meta.duration_seconds, meta.fps
                    )
                } else {
                    "El archivo no contiene pistas multimedia válidas o tiene duración 0.".to_string()
                };
                Ok(MediaIntegrityResult {
                    valid,
                    file_size_bytes: size,
                    duration_seconds: meta.duration_seconds,
                    width: meta.width,
                    height: meta.height,
                    message,
                })
            }
            Err(e) => Ok(MediaIntegrityResult {
                valid: false,
                file_size_bytes: size,
                duration_seconds: 0.0,
                width: 0,
                height: 0,
                message: format!("Error inspeccionando archivo: {}", e),
            }),
        }
    }

    pub async fn extract_audio_from_video(&self, input_path: &str, output_path: &str, format: &str) -> Result<String> {
        let resolved = self.resolve_video_path(input_path);
        let fmt = format.trim().to_lowercase();
        let mut cmd = self.create_command();
        cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-i", &resolved, "-vn"]);
        match fmt.as_str() {
            "wav" => {
                cmd.args(["-c:a", "pcm_s24le", "-ar", "48000"]);
            }
            "flac" => {
                cmd.args(["-c:a", "flac"]);
            }
            _ => {
                cmd.args(["-c:a", "libmp3lame", "-b:a", "320k"]);
            }
        }
        cmd.arg(output_path);
        let output = cmd.output().await?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("Error extrayendo audio: {}", err.trim()));
        }
        Ok(output_path.to_string())
    }

    pub async fn capture_video_frame(&self, input_path: &str, output_path: &str, timestamp_sec: f64) -> Result<String> {
        let resolved = self.resolve_video_path(input_path);
        let ts = timestamp_sec.max(0.0);
        let mut cmd = self.create_command();
        cmd.args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{:.3}", ts),
            "-i",
            &resolved,
            "-frames:v",
            "1",
            "-q:v",
            "2",
            output_path,
        ]);
        let output = cmd.output().await?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("Error capturando fotograma: {}", err.trim()));
        }
        Ok(output_path.to_string())
    }

    pub fn parse_silencedetect_output(stderr: &str) -> Vec<SilenceSegment> {
        let mut segments = Vec::new();
        let mut pending_start: Option<f64> = None;
        for line in stderr.lines() {
            if let Some(pos) = line.find("silence_start:") {
                let rest = line[pos + "silence_start:".len()..].trim();
                if let Some(tok) = rest.split_whitespace().next() {
                    if let Ok(val) = tok.parse::<f64>() {
                        pending_start = Some(val);
                    }
                }
            } else if let Some(pos) = line.find("silence_end:") {
                let rest = &line[pos + "silence_end:".len()..];
                let end_val = rest
                    .split('|')
                    .next()
                    .and_then(|s| s.trim().split_whitespace().next())
                    .and_then(|tok| tok.parse::<f64>().ok());
                let dur_val = line
                    .find("silence_duration:")
                    .and_then(|dpos| line[dpos + "silence_duration:".len()..].trim().split_whitespace().next())
                    .and_then(|tok| tok.parse::<f64>().ok());
                if let Some(end_s) = end_val {
                    let start_s = pending_start.take().unwrap_or_else(|| (end_s - dur_val.unwrap_or(0.0)).max(0.0));
                    let dur_s = dur_val.unwrap_or_else(|| (end_s - start_s).max(0.0));
                    segments.push(SilenceSegment {
                        start_seconds: start_s,
                        end_seconds: end_s,
                        duration_seconds: dur_s,
                    });
                }
            }
        }
        segments
    }

    pub async fn detect_audio_silences(
        &self,
        input_path: &str,
        noise_db: f64,
        min_duration_sec: f64,
    ) -> Result<Vec<SilenceSegment>> {
        let resolved = self.resolve_video_path(input_path);
        let db = noise_db.clamp(-80.0, -5.0);
        let min_d = min_duration_sec.clamp(0.3, 60.0);
        let mut cmd = self.create_command();
        cmd.args([
            "-hide_banner",
            "-i",
            &resolved,
            "-vn",
            "-af",
            &format!("silencedetect=noise={:.1}dB:d={:.2}", db, min_d),
            "-f",
            "null",
        ]);
        #[cfg(windows)]
        cmd.arg("NUL");
        #[cfg(not(windows))]
        cmd.arg("/dev/null");
        let output = cmd.output().await?;
        let stderr = String::from_utf8_lossy(&output.stderr);
        Ok(Self::parse_silencedetect_output(&stderr))
    }
}

#[cfg(test)]
mod tests {
    use super::FfmpegEngine;

    #[test]
    fn audio_sync_filter_trims_when_audio_leads_video() {
        let f = FfmpegEngine::build_audio_sync_filter(Some(16.400), Some(16.378667));
        assert!(f.contains("atrim=start=0.021333"));
        assert!(f.starts_with("asetpts=PTS-STARTPTS,atrim="));
        assert!(f.ends_with("aresample=async=1:first_pts=0"));
    }

    #[test]
    fn audio_sync_filter_delays_when_audio_lags_video() {
        let f = FfmpegEngine::build_audio_sync_filter(Some(10.0), Some(10.030));
        assert_eq!(
            f,
            "asetpts=PTS-STARTPTS,adelay=30:all=1,aresample=async=1:first_pts=0"
        );
    }

    #[test]
    fn audio_sync_filter_noop_when_aligned_or_missing() {
        assert_eq!(
            FfmpegEngine::build_audio_sync_filter(Some(0.0), Some(0.002)),
            "aresample=async=1:first_pts=0"
        );
        assert_eq!(
            FfmpegEngine::build_audio_sync_filter(None, Some(0.0)),
            "aresample=async=1:first_pts=0"
        );
    }

    #[test]
    fn parses_silencedetect_stderr_lines() {
        let sample = "[silencedetect @ 000] silence_start: 12.500\n[silencedetect @ 000] silence_end: 18.250 | silence_duration: 5.750\n";
        let segs = FfmpegEngine::parse_silencedetect_output(sample);
        assert_eq!(segs.len(), 1);
        assert!((segs[0].start_seconds - 12.5).abs() < 0.001);
        assert!((segs[0].end_seconds - 18.25).abs() < 0.001);
        assert!((segs[0].duration_seconds - 5.75).abs() < 0.001);
    }

    #[test]
    fn compress_audio_args_adds_loudnorm_and_overrides_copy() {
        let mut opts = super::CompressAdvancedOptions::default();
        opts.audio_mode = Some("copy".to_string());
        opts.normalize_lufs = Some(-14.0);
        let args = FfmpegEngine::build_compress_audio_args(&opts, 128, false);
        assert!(args.contains(&"-af".to_string()));
        assert!(args.iter().any(|a| a.contains("loudnorm=I=-14.0")));
        assert!(args.contains(&"aac".to_string()));
        assert!(!args.contains(&"copy".to_string()));
    }
}
