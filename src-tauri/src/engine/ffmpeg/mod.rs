mod compressor;
mod remux;
mod sprites;
mod studio;
mod subtitles;
pub use sprites::SeekSpriteResult;

use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::process::Command;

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

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SmartCompressProgress {
    pub job_id: String,
    pub step: usize,
    pub total_steps: usize,
    pub percent: f64,
    pub stage: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SmartCompress2GbPlan {
    pub analysis: VideoCompressionAnalysis,
    pub codec: String,
    pub bit_depth: String,
    pub target_mb: f64,
    pub target_bitrate_kbps: f64,
    pub max_height: Option<u32>,
    pub max_fps: Option<u32>,
    pub audio_mode: String,
    pub complexity_factor: f64,
    pub complexity_label: String,
    pub samples_analyzed: usize,
    pub kept_original_res_fps: bool,
    pub fallback_reason: Option<String>,
    pub quality_zone: String, // "green" | "yellow" | "red"
    pub summary_label: String,
}

pub(super) fn base64_encode(data: &[u8]) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut result = String::with_capacity(data.len().div_ceil(3) * 4);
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
pub(super) const CREATE_NO_WINDOW: u32 = 0x08000000;

type ActiveCompressJobsMap =
    Arc<parking_lot::Mutex<std::collections::HashMap<String, (Arc<AtomicBool>, Option<u32>)>>>;

pub struct FfmpegEngine {
    pub(super) binary_path: PathBuf,
    pub(super) active_subtitle_pid: Arc<parking_lot::Mutex<Option<u32>>>,
    pub(super) subtitle_cancelled: Arc<AtomicBool>,
    pub(crate) active_studio_pid: Arc<parking_lot::Mutex<Option<u32>>>,
    pub(crate) studio_cancelled: Arc<AtomicBool>,
    pub(super) active_compress_jobs: ActiveCompressJobsMap,
    pub(super) cached_encoder: Arc<parking_lot::RwLock<Option<String>>>,
    pub(super) cached_hevc_encoder: Arc<parking_lot::RwLock<Option<String>>>,
    pub(super) cached_av1_encoder: Arc<parking_lot::RwLock<Option<String>>>,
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

    pub(super) fn build_encoder_args_with_preset_pro(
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

    pub(super) fn build_encoder_args_with_preset(encoder: &str, crf: u32, speed_preset: &str) -> Vec<String> {
        Self::build_encoder_args_with_preset_pro(encoder, crf, speed_preset, None, false)
    }

    #[allow(dead_code)]
    pub(super) fn build_encoder_args(encoder: &str, crf: u32) -> Vec<String> {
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

        #[cfg(debug_assertions)]
        {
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

}

impl Default for FfmpegEngine {
    fn default() -> Self {
        Self::new()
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
        let opts = super::CompressAdvancedOptions {
            audio_mode: Some("copy".to_string()),
            normalize_lufs: Some(-14.0),
            ..Default::default()
        };
        let args = FfmpegEngine::build_compress_audio_args(&opts, 128, false);
        assert!(args.contains(&"-af".to_string()));
        assert!(args.iter().any(|a| a.contains("loudnorm=I=-14.0")));
        assert!(args.contains(&"aac".to_string()));
        assert!(!args.contains(&"copy".to_string()));
    }

    #[test]
    fn real_ffmpeg_handles_all_special_subtitle_paths_and_drawtext() {
        let engine = FfmpegEngine::new();
        let ffmpeg_path = engine.get_path();
        assert!(
            ffmpeg_path.exists(),
            "FFmpeg binary not found at {:?}; CI and local tests require ffmpeg.exe",
            ffmpeg_path
        );

        let base = std::env::temp_dir().join(format!(
            "twikhub_ff_esc_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&base).unwrap();

        let ass_content = "[Script Info]\nScriptType: v4.00+\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,24,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,Test";

        let path_cases = [
            ("with spaces", "sub file.ass"),
            ("O'Brien", "sub's.ass"),
            ("dir[1]", "clip[0].ass"),
            ("a,b;c", "sub,1;2.ass"),
            ("O'Brien [1], a;b", "test's [2],3;4.ass"),
        ];

        for (sub_dir, file_name) in path_cases {
            let d = base.join(sub_dir);
            std::fs::create_dir_all(&d).unwrap();
            let fp = d.join(file_name);
            std::fs::write(&fp, ass_content).unwrap();
            let escaped = FfmpegEngine::escape_filter_path(&fp.to_string_lossy());

            for filter_name in ["subtitles", "ass"] {
                let mut cmd = std::process::Command::new(ffmpeg_path);
                cmd.args([
                    "-v",
                    "error",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=black:s=320x240:d=0.1",
                    "-vf",
                    &format!("{}={}", filter_name, escaped),
                    "-f",
                    "null",
                    if cfg!(windows) { "NUL" } else { "/dev/null" },
                ]);
                let out = cmd.output().unwrap();
                assert!(
                    out.status.success(),
                    "FFmpeg {} failed for path {:?} (escaped: {}): {}",
                    filter_name,
                    fp,
                    escaped,
                    String::from_utf8_lossy(&out.stderr)
                );
            }
        }

        // Pixel-for-pixel drawtext verification against textfile= reference
        let ref_txt_path = base.join("ref.txt");
        let ref_txt_escaped = FfmpegEngine::escape_filter_path(&ref_txt_path.to_string_lossy());
        for (idx, text) in [
            "O'Brien 100%: live",
            "[clip], a;b \\ c",
            "O'Brien 100%: [clip], a;b \\ c",
            "Hola\nMundo 🔥",
        ]
        .iter()
        .enumerate()
        {
            let normalized_expected = text.replace('\r', "").replace('\n', " ");
            std::fs::write(&ref_txt_path, normalized_expected.as_bytes()).unwrap();

            let ref_png = base.join(format!("ref_{}.png", idx));
            let tst_png = base.join(format!("tst_{}.png", idx));

            let ref_out = std::process::Command::new(ffmpeg_path)
                .args([
                    "-v",
                    "error",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=black:s=480x120:d=0.1",
                    "-vf",
                    &format!(
                        "drawtext=textfile={}:expansion=none:fontcolor=white:fontsize=24:x=10:y=40",
                        ref_txt_escaped
                    ),
                    "-vframes",
                    "1",
                    ref_png.to_str().unwrap(),
                ])
                .output()
                .unwrap();
            assert!(
                ref_out.status.success(),
                "FFmpeg reference drawtext failed for {:?}: {}",
                text,
                String::from_utf8_lossy(&ref_out.stderr)
            );

            let safe = FfmpegEngine::escape_drawtext_value(text);
            let tst_out = std::process::Command::new(ffmpeg_path)
                .args([
                    "-v",
                    "error",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=black:s=480x120:d=0.1",
                    "-vf",
                    &format!(
                        "drawtext=text={}:expansion=none:fontcolor=white:fontsize=24:x=10:y=40",
                        safe
                    ),
                    "-vframes",
                    "1",
                    tst_png.to_str().unwrap(),
                ])
                .output()
                .unwrap();
            assert!(
                tst_out.status.success(),
                "FFmpeg drawtext failed for {:?} (escaped: {}): {}",
                text,
                safe,
                String::from_utf8_lossy(&tst_out.stderr)
            );

            let ref_bytes = std::fs::read(&ref_png).unwrap();
            let tst_bytes = std::fs::read(&tst_png).unwrap();
            assert_eq!(
                ref_bytes, tst_bytes,
                "Rendered drawtext frame did not match textfile= reference pixel-for-pixel for {:?} (escaped: {})",
                text, safe
            );
        }

        let _ = std::fs::remove_dir_all(&base);
    }
}
