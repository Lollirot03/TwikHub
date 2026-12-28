use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};

use super::ffmpeg::{FfmpegEngine, ProClipProgress};

fn default_half() -> f64 {
    0.5
}
fn default_one() -> f64 {
    1.0
}
fn default_bg_crop() -> StudioSourceCrop {
    StudioSourceCrop {
        left: 0.0,
        right: 0.0,
        top: 0.0,
        bottom: 0.0,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioBackground {
    pub kind: String, // "black" | "color" | "gradient" | "blur" | "image"
    pub color: String,
    pub gradient_color_1: String,
    pub gradient_color_2: String,
    pub gradient_angle: f64,
    pub blur_intensity: u32,
    pub blur_dimming: f64,
    pub blur_zoom: f64,
    pub image_path: Option<String>,
    pub image_fit: String, // "cover" | "contain"
    pub image_blur: u32,
    pub image_dimming: f64,
    pub image_opacity: f64,
    #[serde(default = "default_one")]
    pub image_zoom: f64,
    #[serde(default = "default_half")]
    pub bg_x: f64,
    #[serde(default = "default_half")]
    pub bg_y: f64,
    #[serde(default)]
    pub bg_locked: bool,
    #[serde(default)]
    pub bg_flip_h: bool,
    #[serde(default)]
    pub bg_flip_v: bool,
    #[serde(default)]
    pub bg_rotation: f64,
    #[serde(default = "default_bg_crop")]
    pub source_crop: StudioSourceCrop,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioSourceCrop {
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioVideoLayer {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub locked: bool,
    pub source_crop: StudioSourceCrop,
    pub x: f64,
    pub y: f64,
    pub width_pct: f64,
    pub animate_enabled: bool,
    pub end_x: f64,
    pub end_y: f64,
    pub end_width_pct: f64,
    pub rotation: f64,
    pub flip_h: bool,
    pub flip_v: bool,
    pub mask_shape: String, // "rect" | "circle"
    pub border_radius: u32,
    pub border_width: u32,
    pub border_color: String,
    pub opacity: f64,
    pub shadow: bool,
    pub brightness: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub sharpness: f64,
    pub vignette: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioImageLayer {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub locked: bool,
    pub image_path: String,
    pub x: f64,
    pub y: f64,
    pub width_pct: f64,
    pub rotation: f64,
    pub flip_h: bool,
    pub border_radius: u32,
    pub opacity: f64,
    pub start_time: Option<f64>,
    pub end_time: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioTextLayer {
    pub id: String,
    pub text: String,
    pub visible: bool,
    pub locked: bool,
    pub x: f64,
    pub y: f64,
    pub font_family: String,
    pub font_size: u32,
    pub bold: bool,
    pub color: String,
    pub border_color: String,
    pub border_width: u32,
    pub bg_color: String,
    pub bg_opacity: f64,
    pub bg_padding: u32,
    pub shadow: bool,
    pub rotation: f64,
    pub start_time: Option<f64>,
    pub end_time: Option<f64>,
    #[serde(default)]
    pub animation: Option<String>,
    #[serde(default)]
    pub rendered_png_base64: Option<String>,
}

fn decode_base64_bytes(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return None,
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioClipSegment {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioComposition {
    pub aspect_ratio: String, // "9:16" | "16:9" | "4:5" | "1:1"
    pub background: StudioBackground,
    pub video_layers: Vec<StudioVideoLayer>,
    pub image_layers: Vec<StudioImageLayer>,
    pub text_layers: Vec<StudioTextLayer>,
    #[serde(default)]
    pub normalize_audio_lufs: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioExportParams {
    pub input_path: String,
    pub output_path: String,
    pub segments: Vec<StudioClipSegment>,
    pub composition: StudioComposition,
    pub subtitle_ass_path: Option<String>,
    pub subtitle_text: Option<String>,
    pub subtitle_style: Option<String>,
    pub subtitle_y: Option<u32>,
    #[serde(default)]
    pub output_format: Option<String>,
    #[serde(default)]
    pub video_codec: Option<String>,
    #[serde(default)]
    pub compression_crf: Option<u32>,
}

fn parse_hex_rgb(hex: &str) -> (u8, u8, u8) {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 {
        let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(0);
        let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(0);
        let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(0);
        return (r, g, b);
    }
    (0, 0, 0)
}

fn format_hex_0x(hex: &str) -> String {
    let (r, g, b) = parse_hex_rgb(hex);
    format!("0x{:02X}{:02X}{:02X}", r, g, b)
}

fn canvas_size_for_aspect(aspect: &str) -> (u32, u32) {
    match aspect {
        "16:9" => (1920, 1080),
        "4:5" => (1080, 1350),
        "1:1" => (1080, 1080),
        _ => (1080, 1920),
    }
}

fn even_dim(val: f64, min_val: u32) -> u32 {
    let mut v = (val.round() as i64).max(min_val as i64) as u32;
    if !v.is_multiple_of(2) {
        v += 1;
    }
    v
}

/// Generates a crisp RGB PPM (P6) gradient file in %TEMP%
fn write_gradient_ppm(
    path: &Path,
    width: u32,
    height: u32,
    c1: (u8, u8, u8),
    c2: (u8, u8, u8),
    angle_deg: f64,
) -> Result<()> {
    let mut data = Vec::with_capacity((width * height * 3) as usize + 32);
    let header = format!("P6\n{} {}\n255\n", width, height);
    data.extend_from_slice(header.as_bytes());

    let rad = angle_deg.to_radians();
    let dx = rad.sin();
    let dy = -rad.cos();
    let max_proj = (dx.abs() + dy.abs()) * 0.5;

    for y in 0..height {
        let ny = (y as f64 / height.max(1) as f64) - 0.5;
        for x in 0..width {
            let nx = (x as f64 / width.max(1) as f64) - 0.5;
            let t = if max_proj > 0.0001 {
                ((nx * dx + ny * dy) / (2.0 * max_proj) + 0.5).clamp(0.0, 1.0)
            } else {
                0.5
            };
            let r = (c1.0 as f64 + (c2.0 as f64 - c1.0 as f64) * t).round() as u8;
            let g = (c1.1 as f64 + (c2.1 as f64 - c1.1 as f64) * t).round() as u8;
            let b = (c1.2 as f64 + (c2.2 as f64 - c1.2 as f64) * t).round() as u8;
            data.push(r);
            data.push(g);
            data.push(b);
        }
    }
    std::fs::write(path, data)?;
    Ok(())
}

/// Distance from pixel (px, py) to rounded rectangle [0..w, 0..h] with corner radius r.
/// Negative = inside, Positive = outside.
fn rounded_rect_sdf(px: f64, py: f64, w: f64, h: f64, r: f64) -> f64 {
    let half_w = w * 0.5;
    let half_h = h * 0.5;
    let clamped_r = r.min(half_w).min(half_h).max(0.0);
    let qx = (px - half_w).abs() - (half_w - clamped_r);
    let qy = (py - half_h).abs() - (half_h - clamped_r);
    let out_dist = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
    let in_dist = qx.max(qy).min(0.0);
    out_dist + in_dist - clamped_r
}

/// Generates an anti-aliased grayscale PGM (P5) alpha mask for rounded rect or circle.
fn write_alpha_mask_pgm(
    path: &Path,
    width: u32,
    height: u32,
    is_circle: bool,
    radius: f64,
) -> Result<()> {
    let mut data = Vec::with_capacity((width * height) as usize + 32);
    let header = format!("P5\n{} {}\n255\n", width, height);
    data.extend_from_slice(header.as_bytes());

    let w = width as f64;
    let h = height as f64;
    let eff_r = if is_circle { w.min(h) * 0.5 } else { radius };

    for y in 0..height {
        let py = y as f64 + 0.5;
        for x in 0..width {
            let px = x as f64 + 0.5;
            let sdf = rounded_rect_sdf(px, py, w, h, eff_r);
            let alpha = (0.5 - sdf).clamp(0.0, 1.0);
            data.push((alpha * 255.0).round() as u8);
        }
    }
    std::fs::write(path, data)?;
    Ok(())
}

/// Generates an anti-aliased RGBA PAM (P7) overlay for borders & drop shadow.
#[allow(clippy::too_many_arguments)]
fn write_frame_effect_pam(
    path: &Path,
    content_w: u32,
    content_h: u32,
    pad: u32,
    is_circle: bool,
    radius: f64,
    border_width: f64,
    border_rgb: (u8, u8, u8),
    has_shadow: bool,
    layer_opacity: f64,
) -> Result<()> {
    let total_w = content_w + pad * 2;
    let total_h = content_h + pad * 2;
    let mut data = Vec::with_capacity((total_w * total_h * 4) as usize + 128);
    let header = format!(
        "P7\nWIDTH {}\nHEIGHT {}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n",
        total_w, total_h
    );
    data.extend_from_slice(header.as_bytes());

    let w = content_w as f64;
    let h = content_h as f64;
    let pad_f = pad as f64;
    let eff_r = if is_circle { w.min(h) * 0.5 } else { radius };
    let shadow_offset_y = 8.0;
    let shadow_blur = 16.0;

    for y in 0..total_h {
        let py = (y as f64 + 0.5) - pad_f;
        for x in 0..total_w {
            let px = (x as f64 + 0.5) - pad_f;

            let sdf = rounded_rect_sdf(px, py, w, h, eff_r);

            // Border stroke (centered on outer edge or slightly inside/outside)
            let mut border_a = 0.0f64;
            if border_width > 0.0 {
                // Draw border from sdf = -border_width..0
                let inner = sdf + border_width;
                let outer = sdf;
                let in_cov = (inner + 0.5).clamp(0.0, 1.0);
                let out_cov = (0.5 - outer).clamp(0.0, 1.0);
                border_a = in_cov.min(out_cov);
            }

            // Soft drop shadow outside the shape
            let mut shadow_a = 0.0f64;
            if has_shadow && sdf > 0.0 {
                let s_sdf = rounded_rect_sdf(px, py - shadow_offset_y, w, h, eff_r);
                if s_sdf > 0.0 {
                    shadow_a = (1.0 - (s_sdf / shadow_blur)).clamp(0.0, 1.0).powi(2) * 0.55;
                }
            }

            // Composite border over shadow
            let out_a = border_a + shadow_a * (1.0 - border_a);
            let final_a = (out_a * layer_opacity).clamp(0.0, 1.0);
            if final_a <= 0.002 {
                data.extend_from_slice(&[0, 0, 0, 0]);
            } else {
                // Straight RGB: border color weighted by border_a / out_a, shadow is black
                let b_weight = if out_a > 0.0001 { (border_a / out_a).clamp(0.0, 1.0) } else { 0.0 };
                let r = (border_rgb.0 as f64 * b_weight).round() as u8;
                let g = (border_rgb.1 as f64 * b_weight).round() as u8;
                let b = (border_rgb.2 as f64 * b_weight).round() as u8;
                data.extend_from_slice(&[r, g, b, (final_a * 255.0).round() as u8]);
            }
        }
    }

    std::fs::write(path, data)?;
    Ok(())
}

fn resolve_windows_font_arg(font_family: &str, bold: bool) -> String {
    let lower = font_family.trim().to_lowercase();
    let candidates: Vec<&str> = match lower.as_str() {
        "impact" => vec!["impact.ttf"],
        "arial" => {
            if bold {
                vec!["arialbd.ttf", "arial.ttf"]
            } else {
                vec!["arial.ttf"]
            }
        }
        "segoe ui" => {
            if bold {
                vec!["segoeuib.ttf", "segoeui.ttf"]
            } else {
                vec!["segoeui.ttf"]
            }
        }
        "verdana" => {
            if bold {
                vec!["verdanab.ttf", "verdana.ttf"]
            } else {
                vec!["verdana.ttf"]
            }
        }
        "tahoma" => {
            if bold {
                vec!["tahomabd.ttf", "tahoma.ttf"]
            } else {
                vec!["tahoma.ttf"]
            }
        }
        "trebuchet ms" => {
            if bold {
                vec!["trebucbd.ttf", "trebuc.ttf"]
            } else {
                vec!["trebuc.ttf"]
            }
        }
        "georgia" => {
            if bold {
                vec!["georgiab.ttf", "georgia.ttf"]
            } else {
                vec!["georgia.ttf"]
            }
        }
        "consolas" => {
            if bold {
                vec!["consolab.ttf", "consola.ttf"]
            } else {
                vec!["consola.ttf"]
            }
        }
        _ => vec![],
    };

    for c in candidates {
        let p = Path::new("C:\\Windows\\Fonts").join(c);
        if p.exists() {
            let escaped = p
                .to_string_lossy()
                .replace('\\', "/")
                .replace(':', "\\:");
            return format!("fontfile='{}'", escaped);
        }
    }

    let safe_font = font_family.replace('\'', "");
    format!("font='{}'", safe_font)
}

fn escape_drawtext(text: &str) -> String {
    FfmpegEngine::escape_drawtext_value(text)
}

#[allow(clippy::too_many_arguments)]
fn append_rounded_mask_filter(
    cmd: &mut tokio::process::Command,
    filter_parts: &mut Vec<String>,
    temp_files: &mut Vec<PathBuf>,
    next_input_idx: &mut usize,
    mask_path: PathBuf,
    w: u32,
    h: u32,
    is_circle: bool,
    scaled_radius: f64,
    total_duration: f64,
    source_tag: &str,
    masked_tag: String,
) -> Result<String> {
    write_alpha_mask_pgm(&mask_path, w, h, is_circle, scaled_radius)?;
    temp_files.push(mask_path.clone());

    let mask_idx = *next_input_idx;
    *next_input_idx += 1;
    cmd.arg("-loop")
        .arg("1")
        .arg("-t")
        .arg(format!("{:.3}", total_duration))
        .arg("-i")
        .arg(&mask_path);

    filter_parts.push(format!("[{}][{}:v]alphamerge[{}]", source_tag, mask_idx, masked_tag));
    Ok(masked_tag)
}

impl FfmpegEngine {
    async fn probe_has_audio(&self, input_path: &str) -> bool {
        let mut cmd = self.create_command();
        cmd.arg("-i").arg(input_path);
        if let Ok(out) = cmd.output().await {
            let stderr = String::from_utf8_lossy(&out.stderr);
            return stderr
                .lines()
                .any(|l| {
                    let t = l.trim();
                    t.starts_with("Stream #") && t.contains("Audio:")
                });
        }
        false
    }

    pub async fn export_studio_composition(
        &self,
        p: StudioExportParams,
        app_handle: Option<&tauri::AppHandle>,
    ) -> Result<()> {
        let resolved = self.resolve_video_path(&p.input_path);
        if !Path::new(&resolved).exists() {
            return Err(anyhow!("No se encontró el archivo de vídeo: {}", resolved));
        }

        let valid_segments: Vec<StudioClipSegment> = p
            .segments
            .iter()
            .filter_map(|s| {
                let st = s.start.max(0.0);
                if s.end > st + 0.05 {
                    Some(StudioClipSegment { start: st, end: s.end })
                } else {
                    None
                }
            })
            .collect();
        if valid_segments.is_empty() {
            return Err(anyhow!("No hay tramos de tiempo válidos para exportar"));
        }

        let total_duration: f64 = valid_segments.iter().map(|s| s.end - s.start).sum();
        let meta = self.get_video_metadata(&resolved).await.unwrap_or(super::ffmpeg::VideoMetadata {
            duration_seconds: total_duration,
            width: 1920,
            height: 1080,
            fps: 60.0,
            resolved_path: resolved.clone(),
        });
        let video_w = meta.width.max(16) as f64;
        let video_h = meta.height.max(16) as f64;
        let fps_int = meta.fps.round().clamp(24.0, 60.0) as u32;
        let has_audio = self.probe_has_audio(&resolved).await;

        let (cw, ch) = canvas_size_for_aspect(&p.composition.aspect_ratio);

        if let Some(parent) = Path::new(&p.output_path).parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let temp_dir = std::env::temp_dir();
        let mut temp_files: Vec<PathBuf> = Vec::new();

        let mut cmd = self.create_command();
        cmd.arg("-y");

        // Inputs 0..K-1: video segments
        for seg in &valid_segments {
            cmd.arg("-ss")
                .arg(format!("{:.3}", seg.start.max(0.0)))
                .arg("-to")
                .arg(format!("{:.3}", seg.end))
                .arg("-i")
                .arg(&resolved);
        }
        let mut next_input_idx: usize = valid_segments.len();

        let mut filter_parts: Vec<String> = Vec::new();

        // 1. Concatenate segments if multi-cut
        let seg_count = valid_segments.len();
        let audio_tag: Option<String>;
        if seg_count > 1 {
            let mut concat_inputs = String::new();
            for i in 0..seg_count {
                if has_audio {
                    concat_inputs.push_str(&format!("[{}:v][{}:a]", i, i));
                } else {
                    concat_inputs.push_str(&format!("[{}:v]", i));
                }
            }
            if has_audio {
                filter_parts.push(format!(
                    "{}concat=n={}:v=1:a=1[src_v][src_a]",
                    concat_inputs, seg_count
                ));
                audio_tag = Some("[src_a]".to_string());
            } else {
                filter_parts.push(format!(
                    "{}concat=n={}:v=1:a=0[src_v]",
                    concat_inputs, seg_count
                ));
                audio_tag = None;
            }
        } else {
            filter_parts.push("[0:v]null[src_v]".to_string());
            audio_tag = if has_audio { Some("0:a?".to_string()) } else { None };
        }

        // 2. Split [src_v] for blur background (if needed) + each visible video layer
        let visible_video_layers: Vec<&StudioVideoLayer> = p
            .composition
            .video_layers
            .iter()
            .filter(|l| l.visible)
            .collect();
        let need_bg_blur = p.composition.background.kind == "blur";
        let split_count = (if need_bg_blur { 1 } else { 0 }) + visible_video_layers.len();

        if split_count > 1 {
            let mut split_labels = String::new();
            if need_bg_blur {
                split_labels.push_str("[src_bg]");
            }
            for idx in 0..visible_video_layers.len() {
                split_labels.push_str(&format!("[src_vl_{}]", idx));
            }
            filter_parts.push(format!("[src_v]split={}{}", split_count, split_labels));
        } else if split_count == 1 {
            if need_bg_blur {
                filter_parts.push("[src_v]null[src_bg]".to_string());
            } else {
                filter_parts.push("[src_v]null[src_vl_0]".to_string());
            }
        } else {
            // Avoid FFmpeg "unconnected output" error when all video layers are hidden/empty
            filter_parts.push("[src_v]nullsink".to_string());
        }

        // 3. Build Background -> [comp_0]
        let bg = &p.composition.background;
        match bg.kind.as_str() {
            "color" => {
                let c_hex = format_hex_0x(&bg.color);
                filter_parts.push(format!(
                    "color=c={}:s={}x{}:d={:.3}:r={}[comp_0]",
                    c_hex, cw, ch, total_duration, fps_int
                ));
            }
            "gradient" => {
                let ppm_path = temp_dir.join(format!("twik_grad_{}.ppm", stamp));
                write_gradient_ppm(
                    &ppm_path,
                    cw,
                    ch,
                    parse_hex_rgb(&bg.gradient_color_1),
                    parse_hex_rgb(&bg.gradient_color_2),
                    bg.gradient_angle,
                )?;
                temp_files.push(ppm_path.clone());
                let in_idx = next_input_idx;
                next_input_idx += 1;
                cmd.arg("-loop")
                    .arg("1")
                    .arg("-t")
                    .arg(format!("{:.3}", total_duration))
                    .arg("-i")
                    .arg(&ppm_path);
                filter_parts.push(format!("[{}:v]setsar=1,fps={}[comp_0]", in_idx, fps_int));
            }
            "blur" => {
                let crop_l = bg.source_crop.left.clamp(0.0, 0.90);
                let crop_r = bg.source_crop.right.clamp(0.0, 0.90 - crop_l);
                let crop_t = bg.source_crop.top.clamp(0.0, 0.90);
                let crop_b = bg.source_crop.bottom.clamp(0.0, 0.90 - crop_t);
                let crop_w_frac = (1.0 - crop_l - crop_r).max(0.05);
                let crop_h_frac = (1.0 - crop_t - crop_b).max(0.05);

                let crop_asp = (crop_w_frac * video_w) / (crop_h_frac * video_h);
                let can_asp = cw as f64 / ch as f64;
                let (base_w, base_h) = if crop_asp > can_asp {
                    (ch as f64 * crop_asp, ch as f64)
                } else {
                    (cw as f64, cw as f64 / crop_asp)
                };
                let zoom = bg.blur_zoom.clamp(0.2, 4.5);
                let bw = even_dim((base_w * zoom).max(32.0), 32);
                let bh = even_dim((base_h * zoom).max(32.0), 32);
                let max_r = (bw.min(bh) / 2).saturating_sub(1).max(1);
                let blur_r = bg.blur_intensity.clamp(2, 60).min(max_r);
                let dim = (bg.blur_dimming / 100.0).clamp(0.0, 0.90);
                let dim_str = if dim > 0.01 {
                    format!(",drawbox=color=black@{:.2}:t=fill", dim)
                } else {
                    String::new()
                };
                let mut extra_bg_fx = String::new();
                if bg.bg_flip_h {
                    extra_bg_fx.push_str(",hflip");
                }
                if bg.bg_flip_v {
                    extra_bg_fx.push_str(",vflip");
                }
                if bg.bg_rotation.abs() > 0.1 {
                    extra_bg_fx.push_str(&format!(
                        ",format=rgba,rotate={:.5}:c=none:ow=rotw(iw):oh=roth(ih)",
                        bg.bg_rotation.to_radians()
                    ));
                }

                filter_parts.push(format!(
                    "color=c=black:s={}x{}:d={:.3}:r={}[bg_black]",
                    cw, ch, total_duration, fps_int
                ));
                let bw_half = (((bw as f64 / 2.0).round() as u32).max(16) / 2) * 2;
                let bh_half = (((bh as f64 / 2.0).round() as u32).max(16) / 2) * 2;
                let blur_r_half = (blur_r / 2).max(1);
                filter_parts.push(format!(
                    "[src_bg]crop=iw*{:.5}:ih*{:.5}:iw*{:.5}:ih*{:.5},scale={}:{}:flags=bilinear,boxblur={}:4,scale={}:{}:flags=bicubic{}{},setsar=1[bg_layer]",
                    crop_w_frac, crop_h_frac, crop_l, crop_t, bw_half, bh_half, blur_r_half, bw, bh, dim_str, extra_bg_fx
                ));
                filter_parts.push(format!(
                    "[bg_black][bg_layer]overlay=x='{:.5}*W-w/2':y='{:.5}*H-h/2':shortest=1:format=auto[comp_0]",
                    bg.bg_x, bg.bg_y
                ));
            }
            "image" => {
                if let Some(ref img_path) = bg.image_path {
                    if !img_path.trim().is_empty() && Path::new(img_path).exists() {
                        let in_idx = next_input_idx;
                        next_input_idx += 1;
                        cmd.arg("-loop")
                            .arg("1")
                            .arg("-t")
                            .arg(format!("{:.3}", total_duration))
                            .arg("-i")
                            .arg(img_path);

                        let zoom = bg.image_zoom.clamp(0.2, 4.5);
                        let can_asp = cw as f64 / ch as f64;
                        let fit_chain = if bg.image_fit == "contain" {
                            format!(
                                "scale=w='max(16,2*trunc((if(gt(a,{:.6}),{},{}*a)*{:.4})/2))':h='max(16,2*trunc((if(gt(a,{:.6}),{}/a,{})*{:.4})/2))':flags=bicubic",
                                can_asp, cw, ch, zoom, can_asp, cw, ch, zoom
                            )
                        } else {
                            format!(
                                "scale=w='max(16,2*trunc((if(gt(a,{:.6}),{}*a,{})*{:.4})/2))':h='max(16,2*trunc((if(gt(a,{:.6}),{},{}/a)*{:.4})/2))':flags=bicubic",
                                can_asp, ch, cw, zoom, can_asp, ch, cw, zoom
                            )
                        };
                        let blur_str = if bg.image_blur > 0 {
                            format!(",boxblur={}:5", bg.image_blur.min(60))
                        } else {
                            String::new()
                        };
                        let dim = (bg.image_dimming / 100.0).clamp(0.0, 0.90);
                        let dim_str = if dim > 0.01 {
                            format!(",drawbox=color=black@{:.2}:t=fill", dim)
                        } else {
                            String::new()
                        };
                        let mut extra_img_fx = String::new();
                        if bg.bg_flip_h {
                            extra_img_fx.push_str(",hflip");
                        }
                        if bg.bg_flip_v {
                            extra_img_fx.push_str(",vflip");
                        }
                        if bg.bg_rotation.abs() > 0.1 {
                            extra_img_fx.push_str(&format!(
                                ",rotate={:.5}:c=none:ow=rotw(iw):oh=roth(ih)",
                                bg.bg_rotation.to_radians()
                            ));
                        }
                        let op = bg.image_opacity.clamp(0.0, 1.0);
                        filter_parts.push(format!(
                            "color=c=black:s={}x{}:d={:.3}:r={}[bg_black]",
                            cw, ch, total_duration, fps_int
                        ));
                        filter_parts.push(format!(
                            "[{}:v]{},setsar=1,format=rgba{}{}{},colorchannelmixer=aa={:.3},fps={}[bg_img]",
                            in_idx, fit_chain, blur_str, dim_str, extra_img_fx, op, fps_int
                        ));
                        filter_parts.push(format!(
                            "[bg_black][bg_img]overlay=x='{:.5}*W-w/2':y='{:.5}*H-h/2':format=auto[comp_0]",
                            bg.bg_x, bg.bg_y
                        ));
                    } else {
                        filter_parts.push(format!(
                            "color=c=black:s={}x{}:d={:.3}:r={}[comp_0]",
                            cw, ch, total_duration, fps_int
                        ));
                    }
                } else {
                    filter_parts.push(format!(
                        "color=c=black:s={}x{}:d={:.3}:r={}[comp_0]",
                        cw, ch, total_duration, fps_int
                    ));
                }
            }
            _ => {
                filter_parts.push(format!(
                    "color=c=black:s={}x{}:d={:.3}:r={}[comp_0]",
                    cw, ch, total_duration, fps_int
                ));
            }
        }

        let mut cur_tag = "comp_0".to_string();
        let mut step_counter = 1usize;

        // 4. Composite each visible video layer bottom-to-top
        for (idx, layer) in visible_video_layers.iter().enumerate() {
            let crop_l = layer.source_crop.left.clamp(0.0, 0.90);
            let crop_r = layer.source_crop.right.clamp(0.0, 0.90 - crop_l);
            let crop_t = layer.source_crop.top.clamp(0.0, 0.90);
            let crop_b = layer.source_crop.bottom.clamp(0.0, 0.90 - crop_t);
            let crop_w_frac = (1.0 - crop_l - crop_r).max(0.05);
            let crop_h_frac = (1.0 - crop_t - crop_b).max(0.05);

            let src_aspect = (crop_w_frac * video_w) / (crop_h_frac * video_h);
            let is_circle = layer.mask_shape == "circle";
            let w0 = even_dim((layer.width_pct * cw as f64).max(16.0), 16);
            let h0 = if is_circle {
                w0
            } else {
                even_dim((w0 as f64 / src_aspect).max(16.0), 16)
            };

            let mut chain = vec![format!(
                "crop=iw*{:.5}:ih*{:.5}:iw*{:.5}:ih*{:.5}",
                crop_w_frac, crop_h_frac, crop_l, crop_t
            )];
            if layer.flip_h {
                chain.push("hflip".to_string());
            }
            if layer.flip_v {
                chain.push("vflip".to_string());
            }
            if layer.brightness.abs() > 0.005
                || (layer.contrast - 1.0).abs() > 0.005
                || (layer.saturation - 1.0).abs() > 0.005
            {
                chain.push(format!(
                    "eq=brightness={:.3}:contrast={:.3}:saturation={:.3}",
                    layer.brightness.clamp(-0.5, 0.5),
                    layer.contrast.clamp(0.5, 2.0),
                    layer.saturation.clamp(0.0, 2.5)
                ));
            }
            if layer.sharpness > 0.02 {
                chain.push(format!(
                    "unsharp=5:5:{:.2}:5:5:0",
                    layer.sharpness.clamp(0.0, 2.0)
                ));
            }
            if layer.vignette {
                chain.push("vignette=PI/4".to_string());
            }

            chain.push(format!(
                "scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},setsar=1",
                w0, h0, w0, h0
            ));

            let vl_base_tag = format!("vl_base_{}", idx);
            filter_parts.push(format!(
                "[src_vl_{}]{}[{}]",
                idx,
                chain.join(","),
                vl_base_tag
            ));

            let mut vl_ready_tag = vl_base_tag.clone();

            // Apply alpha mask for circle / rounded corners
            let needs_mask = is_circle || layer.border_radius > 0;
            if needs_mask {
                let mask_path = temp_dir.join(format!("twik_mask_{}_{}.pgm", stamp, idx));
                let scaled_radius = (layer.border_radius as f64) * (cw as f64 / 1080.0);
                vl_ready_tag = append_rounded_mask_filter(
                    &mut cmd,
                    &mut filter_parts,
                    &mut temp_files,
                    &mut next_input_idx,
                    mask_path,
                    w0,
                    h0,
                    is_circle,
                    scaled_radius,
                    total_duration,
                    &vl_ready_tag,
                    format!("vl_masked_{}", idx),
                )?;
            }

            // Optional border / drop shadow overlay via PAM (for static size or base size)
            let has_frame_fx = layer.border_width > 0 || layer.shadow;
            if has_frame_fx {
                let pad: u32 = if layer.shadow { 28 } else { layer.border_width + 2 };
                let pam_path = temp_dir.join(format!("twik_fx_{}_{}.pam", stamp, idx));
                let scaled_radius = (layer.border_radius as f64) * (cw as f64 / 1080.0);
                let scaled_bw = (layer.border_width as f64) * (cw as f64 / 1080.0);
                write_frame_effect_pam(
                    &pam_path,
                    w0,
                    h0,
                    pad,
                    is_circle,
                    scaled_radius,
                    scaled_bw,
                    parse_hex_rgb(&layer.border_color),
                    layer.shadow,
                    1.0,
                )?;
                temp_files.push(pam_path.clone());

                let fx_idx = next_input_idx;
                next_input_idx += 1;
                cmd.arg("-loop")
                    .arg("1")
                    .arg("-t")
                    .arg(format!("{:.3}", total_duration))
                    .arg("-i")
                    .arg(&pam_path);

                let pw = w0 + pad * 2;
                let ph = h0 + pad * 2;
                let framed_tag = format!("vl_framed_{}", idx);
                filter_parts.push(format!(
                    "[{}]format=rgba,pad={}:{}:{}:{}:black@0.0[vl_mid_{}];\
                    [vl_mid_{}][{}:v]overlay=0:0:format=auto[{}]",
                    vl_ready_tag, pw, ph, pad, pad, idx,
                    idx, fx_idx, framed_tag
                ));
                vl_ready_tag = framed_tag;
            }

            // Opacity
            let mut post_fx: Vec<String> = Vec::new();
            if layer.opacity < 0.999 {
                post_fx.push("format=rgba".to_string());
                post_fx.push(format!("colorchannelmixer=aa={:.3}", layer.opacity.clamp(0.0, 1.0)));
            }

            // Keyframe scale animation is applied once below via `vl_anim_{idx}` after rotation/post_fx.
            if layer.rotation.abs() > 0.1 {
                let rad = layer.rotation.to_radians();
                post_fx.push(format!(
                    "format=rgba,rotate={:.5}:c=none:ow=rotw(iw):oh=roth(ih)",
                    rad
                ));
            }

            if !post_fx.is_empty() {
                let post_tag = format!("vl_post_{}", idx);
                filter_parts.push(format!("[{}]{}[{}]", vl_ready_tag, post_fx.join(","), post_tag));
                vl_ready_tag = post_tag;
            }

            let next_comp = format!("comp_{}", step_counter);
            step_counter += 1;

            if layer.animate_enabled {
                if (layer.end_width_pct - layer.width_pct).abs() > 0.005 {
                    let w1 = even_dim((layer.end_width_pct * cw as f64).max(16.0), 16);
                    let h1 = if is_circle {
                        w1
                    } else {
                        even_dim((w1 as f64 / src_aspect).max(16.0), 16)
                    };
                    let zoom_tag = format!("vl_anim_{}", idx);
                    filter_parts.push(format!(
                        "[{}]scale=w='max(16,2*trunc(({}+({})*min(1,t/{:.3}))/2))':h='max(16,2*trunc(({}+({})*min(1,t/{:.3}))/2))':eval=frame[{}]",
                        vl_ready_tag,
                        w0,
                        w1 as i64 - w0 as i64,
                        total_duration,
                        h0,
                        h1 as i64 - h0 as i64,
                        total_duration,
                        zoom_tag
                    ));
                    vl_ready_tag = zoom_tag;
                }
                filter_parts.push(format!(
                    "[{}][{}]overlay=x='({:.5}+({:.5}-{:.5})*min(1,t/{:.3}))*W-w/2':y='({:.5}+({:.5}-{:.5})*min(1,t/{:.3}))*H-h/2':format=auto[{}]",
                    cur_tag, vl_ready_tag,
                    layer.x, layer.end_x, layer.x, total_duration,
                    layer.y, layer.end_y, layer.y, total_duration,
                    next_comp
                ));
            } else {
                filter_parts.push(format!(
                    "[{}][{}]overlay=x='{:.5}*W-w/2':y='{:.5}*H-h/2':format=auto[{}]",
                    cur_tag, vl_ready_tag, layer.x, layer.y, next_comp
                ));
            }
            cur_tag = next_comp;
        }

        // 5. Composite Image / Logo Overlay Layers
        for (idx, img_layer) in p.composition.image_layers.iter().filter(|l| l.visible).enumerate() {
            if img_layer.image_path.trim().is_empty() || !Path::new(&img_layer.image_path).exists() {
                continue;
            }
            let in_idx = next_input_idx;
            next_input_idx += 1;
            cmd.arg("-loop")
                .arg("1")
                .arg("-t")
                .arg(format!("{:.3}", total_duration))
                .arg("-i")
                .arg(&img_layer.image_path);

            let target_w = even_dim((img_layer.width_pct * cw as f64).max(16.0), 16);
            let mut img_h_opt: Option<u32> = None;
            if img_layer.border_radius > 0 {
                if let Ok(img_meta) = self.get_video_metadata(&img_layer.image_path).await {
                    if img_meta.width > 0 && img_meta.height > 0 {
                        let aspect = img_meta.height as f64 / img_meta.width as f64;
                        img_h_opt = Some(even_dim((target_w as f64 * aspect).max(16.0), 16));
                    }
                }
            }

            let scale_filter = if let Some(th) = img_h_opt {
                format!("scale={}:{}", target_w, th)
            } else {
                format!("scale={}:-2", target_w)
            };
            let mut pre_mask_chain = vec![scale_filter, "format=rgba".to_string()];
            if img_layer.flip_h {
                pre_mask_chain.push("hflip".to_string());
            }

            let mut img_tag = format!("img_base_{}", idx);
            filter_parts.push(format!("[{}:v]{}[{}]", in_idx, pre_mask_chain.join(","), img_tag));

            if let Some(th) = img_h_opt {
                if img_layer.border_radius > 0 {
                    let mask_path = temp_dir.join(format!("twik_img_mask_{}_{}.pgm", stamp, idx));
                    let scaled_radius = (img_layer.border_radius as f64) * (cw as f64 / 1080.0);
                    img_tag = append_rounded_mask_filter(
                        &mut cmd,
                        &mut filter_parts,
                        &mut temp_files,
                        &mut next_input_idx,
                        mask_path,
                        target_w,
                        th,
                        false,
                        scaled_radius,
                        total_duration,
                        &img_tag,
                        format!("img_masked_{}", idx),
                    )?;
                }
            }

            let mut post_img_chain: Vec<String> = Vec::new();
            if img_layer.opacity < 0.999 {
                post_img_chain.push(format!(
                    "colorchannelmixer=aa={:.3}",
                    img_layer.opacity.clamp(0.0, 1.0)
                ));
            }
            if img_layer.rotation.abs() > 0.1 {
                post_img_chain.push(format!(
                    "rotate={:.5}:c=none:ow=rotw(iw):oh=roth(ih)",
                    img_layer.rotation.to_radians()
                ));
            }
            if !post_img_chain.is_empty() {
                let post_tag = format!("img_ov_{}", idx);
                filter_parts.push(format!("[{}]{}[{}]", img_tag, post_img_chain.join(","), post_tag));
                img_tag = post_tag;
            }

            let enable_expr = match (img_layer.start_time, img_layer.end_time) {
                (Some(s), Some(e)) => format!(":enable='between(t,{:.3},{:.3})'", s.max(0.0), e),
                (Some(s), None) => format!(":enable='gte(t,{:.3})'", s.max(0.0)),
                (None, Some(e)) => format!(":enable='lte(t,{:.3})'", e),
                (None, None) => String::new(),
            };

            let next_comp = format!("comp_{}", step_counter);
            step_counter += 1;
            filter_parts.push(format!(
                "[{}][{}]overlay=x='{:.5}*W-w/2':y='{:.5}*H-h/2'{}:format=auto[{}]",
                cur_tag, img_tag, img_layer.x, img_layer.y, enable_expr, next_comp
            ));
            cur_tag = next_comp;
        }

        // 6. Composite Text Layers (1:1 pre-rendered transparent PNG overlay when supplied, else drawtext fallback)
        for (idx, tlayer) in p
            .composition
            .text_layers
            .iter()
            .filter(|t| t.visible && !t.text.trim().is_empty())
            .enumerate()
        {
            if let Some(png_bytes) = tlayer
                .rendered_png_base64
                .as_deref()
                .and_then(decode_base64_bytes)
            {
                let png_path = temp_dir.join(format!("twik_txt_{}_{}.png", idx, stamp));
                tokio::fs::write(&png_path, &png_bytes).await?;
                temp_files.push(png_path.clone());

                let in_idx = next_input_idx;
                next_input_idx += 1;
                cmd.arg("-loop")
                    .arg("1")
                    .arg("-t")
                    .arg(format!("{:.3}", total_duration))
                    .arg("-i")
                    .arg(&png_path);

                let t0 = tlayer.start_time.unwrap_or(0.0).max(0.0);
                let mut txt_chain = vec![format!("fps={}", fps_int), "format=rgba".to_string()];
                match tlayer.animation.as_deref() {
                    Some("fade") => {
                        txt_chain.push(format!("fade=t=in:st={:.3}:d=0.28:alpha=1", t0));
                    }
                    Some("pop") => {
                        txt_chain.push(format!("fade=t=in:st={:.3}:d=0.14:alpha=1", t0));
                        let scale_expr = format!(
                            "if(lt(t-{t0:.3},0.156),0.55+0.57*min(1,max(0,t-{t0:.3})/0.156),if(lt(t-{t0:.3},0.24),1.12-0.12*((t-{t0:.3}-0.156)/0.084),1))",
                            t0 = t0
                        );
                        txt_chain.push(format!(
                            "scale=w='max(4,2*trunc(iw*({expr})/2))':h='max(4,2*trunc(ih*({expr})/2))':eval=frame",
                            expr = scale_expr
                        ));
                    }
                    _ => {}
                }

                let txt_tag = format!("txt_ov_{}", idx);
                filter_parts.push(format!("[{}:v]{}[{}]", in_idx, txt_chain.join(","), txt_tag));

                let enable_expr = match (tlayer.start_time, tlayer.end_time) {
                    (Some(s), Some(e)) => format!(":enable='between(t,{:.3},{:.3})'", s.max(0.0), e),
                    (Some(s), None) => format!(":enable='gte(t,{:.3})'", s.max(0.0)),
                    (None, Some(e)) => format!(":enable='lte(t,{:.3})'", e),
                    (None, None) => String::new(),
                };

                let next_comp = format!("comp_{}", step_counter);
                step_counter += 1;
                filter_parts.push(format!(
                    "[{}][{}]overlay=x='{:.5}*W-w/2':y='{:.5}*H-h/2'{}:format=auto[{}]",
                    cur_tag, txt_tag, tlayer.x, tlayer.y, enable_expr, next_comp
                ));
                cur_tag = next_comp;
                continue;
            }

            let safe_text = escape_drawtext(&tlayer.text);
            let font_arg = resolve_windows_font_arg(&tlayer.font_family, tlayer.bold);
            let scaled_fs = ((tlayer.font_size as f64) * (cw as f64 / 1080.0)).round().max(12.0) as u32;
            let font_col = format_hex_0x(&tlayer.color);
            let border_col = format_hex_0x(&tlayer.border_color);
            let border_w = ((tlayer.border_width as f64) * (cw as f64 / 1080.0)).round() as u32;

            let mut dt_opts = vec![
                format!("text={}:expansion=none", safe_text),
                font_arg,
                format!("fontcolor={}", font_col),
                format!("fontsize={}", scaled_fs),
                format!("x='{:.5}*w-text_w/2'", tlayer.x),
                format!("y='{:.5}*h-text_h/2'", tlayer.y),
            ];

            if border_w > 0 {
                dt_opts.push(format!("borderw={}", border_w));
                dt_opts.push(format!("bordercolor={}", border_col));
            }
            if tlayer.bg_opacity > 0.01 {
                let bg_col = format_hex_0x(&tlayer.bg_color);
                let pad = ((tlayer.bg_padding as f64) * (cw as f64 / 1080.0)).round() as u32;
                dt_opts.push("box=1".to_string());
                dt_opts.push(format!("boxcolor={}@{:.2}", bg_col, tlayer.bg_opacity.clamp(0.0, 1.0)));
                dt_opts.push(format!("boxborderw={}", pad));
            }
            if tlayer.shadow {
                dt_opts.push("shadowx=3:shadowy=3:shadowcolor=black@0.75".to_string());
            }
            match (tlayer.start_time, tlayer.end_time) {
                (Some(s), Some(e)) => dt_opts.push(format!("enable='between(t,{:.3},{:.3})'", s.max(0.0), e)),
                (Some(s), None) => dt_opts.push(format!("enable='gte(t,{:.3})'", s.max(0.0))),
                (None, Some(e)) => dt_opts.push(format!("enable='lte(t,{:.3})'", e)),
                (None, None) => {}
            }

            let next_comp = format!("comp_{}", step_counter);
            step_counter += 1;
            filter_parts.push(format!("[{}]drawtext={}[{}]", cur_tag, dt_opts.join(":"), next_comp));
            cur_tag = next_comp;
        }

        // 7. Subtitles Overlay (AI Whisper ASS or static fallback)
        if let Some(ref ass_path) = p.subtitle_ass_path {
            if !ass_path.trim().is_empty() && Path::new(ass_path).exists() {
                let effective_ass = if let Ok(adapted) = Self::adapt_ass_for_resolution(ass_path, cw, ch) {
                    if adapted != *ass_path {
                        temp_files.push(adapted.clone());
                    }
                    adapted.to_string_lossy().to_string()
                } else {
                    ass_path.clone()
                };
                let escaped_ass = Self::escape_filter_path(&effective_ass);
                let next_comp = format!("comp_{}", step_counter);
                filter_parts.push(format!("[{}]subtitles={}[{}]", cur_tag, escaped_ass, next_comp));
                cur_tag = next_comp;
            }
        } else if let Some(ref sub) = p.subtitle_text {
            if !sub.trim().is_empty() {
                let safe_sub = escape_drawtext(sub);
                let sub_y = p.subtitle_y.unwrap_or((ch as f64 * 0.74) as u32);
                let font_col = match p.subtitle_style.as_deref() {
                    Some("mrbeast") => "0x00f0ff",
                    Some("minimal") => "white",
                    Some("kick") => "0x53fc18",
                    _ => "0xffd700",
                };
                let next_comp = format!("comp_{}", step_counter);
                filter_parts.push(format!(
                    "[{}]drawtext=text={}:expansion=none:fontcolor={}:fontsize=44:borderw=5:bordercolor=black:x=(w-text_w)/2:y={}[{}]",
                    cur_tag, safe_sub, font_col, sub_y, next_comp
                ));
                cur_tag = next_comp;
            }
        }

        // Ensure final output pixel format is yuv420p for universal playback compatibility
        filter_parts.push(format!("[{}]format=yuv420p[out_v]", cur_tag));

        let mut final_audio_tag = audio_tag;
        if p.composition.normalize_audio_lufs {
            if let Some(ref atag) = final_audio_tag {
                let norm_src = if atag == "0:a?" {
                    "[0:a]".to_string()
                } else {
                    atag.clone()
                };
                filter_parts.push(format!(
                    "{}loudnorm=I=-14:TP=-1.5:LRA=11[out_a_norm]",
                    norm_src
                ));
                final_audio_tag = Some("[out_a_norm]".to_string());
            }
        }
        let audio_tag = final_audio_tag;

        let filter_complex = filter_parts.join(";");
        cmd.arg("-filter_complex")
            .arg(&filter_complex)
            .arg("-map")
            .arg("[out_v]");

        if let Some(ref atag) = audio_tag {
            cmd.arg("-map").arg(atag);
        }

        let (_enc_name, enc_args) = self
            .detect_video_encoder_with_options(
                p.video_codec.as_deref().unwrap_or("h264"),
                p.compression_crf.unwrap_or(21),
            )
            .await;
        for arg in enc_args {
            cmd.arg(arg);
        }

        let out_fmt = p
            .output_format
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let lower_studio_out = p.output_path.to_lowercase();
        let is_mov_out =
            matches!(out_fmt.as_str(), "mov" | "mov_pcm" | "mov_pcm24") || lower_studio_out.ends_with(".mov");

        if audio_tag.is_some() {
            if out_fmt == "mov_pcm24" {
                cmd.arg("-c:a")
                    .arg("pcm_s24le")
                    .arg("-ar")
                    .arg("48000")
                    .arg("-ac")
                    .arg("2");
            } else if out_fmt == "mov_pcm" {
                cmd.arg("-c:a")
                    .arg("pcm_s16le")
                    .arg("-ar")
                    .arg("48000")
                    .arg("-ac")
                    .arg("2");
            } else {
                cmd.arg("-c:a").arg("aac").arg("-b:a").arg("192k");
            }
        }

        cmd.arg("-t").arg(format!("{:.3}", total_duration));
        let is_mp4_out = out_fmt == "mp4" || lower_studio_out.ends_with(".mp4") || lower_studio_out.ends_with(".m4v");
        if is_mp4_out || is_mov_out {
            cmd.arg("-movflags").arg("+faststart");
        }
        if is_mov_out {
            cmd.arg("-f").arg("mov");
        } else if out_fmt == "mkv" || lower_studio_out.ends_with(".mkv") {
            cmd.arg("-f").arg("matroska");
        }
        cmd.arg("-progress")
            .arg("pipe:1")
            .arg(&p.output_path);

        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        if let Some(app) = app_handle {
            let _ = app.emit(
                "pro-clip-progress",
                ProClipProgress {
                    percent: 0.0,
                    current_seconds: 0.0,
                    total_seconds: total_duration,
                    fps: 0.0,
                    status: "Iniciando renderizado de Clip Pro...".to_string(),
                },
            );
        }

        self.studio_cancelled.store(false, Ordering::SeqCst);

        let spawn_res = cmd.spawn();
        let mut child = match spawn_res {
            Ok(c) => c,
            Err(e) => {
                for tmp in temp_files {
                    let _ = std::fs::remove_file(tmp);
                }
                return Err(anyhow!("No se pudo iniciar FFmpeg: {}", e));
            }
        };

        if let Some(pid) = child.id() {
            *self.active_studio_pid.lock() = Some(pid);
        }

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("Failed to capture stdout"))?;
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
                    if let Some(fps_str) = trimmed.strip_prefix("fps=") {
                        if let Ok(f) = fps_str.trim().parse::<f64>() {
                            cur_fps = f;
                        }
                    } else if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
                        if let Ok(us) = us_str.trim().parse::<f64>() {
                            let cur_sec = (us / 1_000_000.0).max(0.0);
                            let pct = ((cur_sec / total_duration) * 100.0).clamp(0.0, 99.5);
                            if pct - last_reported_pct >= 0.5 || pct >= 99.0 {
                                last_reported_pct = pct;
                                if let Some(app) = app_handle {
                                    let _ = app.emit(
                                        "pro-clip-progress",
                                        ProClipProgress {
                                            percent: pct,
                                            current_seconds: cur_sec.min(total_duration),
                                            total_seconds: total_duration,
                                            fps: cur_fps,
                                            status: format!("Exportando Clip ({:.1}% • {:.1} fps)...", pct, cur_fps),
                                        },
                                    );
                                }
                            }
                        }
                    } else if trimmed == "progress=end" {
                        break;
                    }
                }
                Ok(Ok(None)) | Ok(Err(_)) => break,
                Err(_) => {
                    // Timeout tick allows prompt cancellation check
                }
            }
        }

        if self.studio_cancelled.load(Ordering::SeqCst) {
            was_cancelled = true;
            let _ = child.kill().await;
        }

        let status = child.wait().await?;
        *self.active_studio_pid.lock() = None;
        let err_output = err_task.await.unwrap_or_default();

        for tmp in temp_files {
            let _ = std::fs::remove_file(tmp);
        }

        if was_cancelled {
            let _ = std::fs::remove_file(&p.output_path);
            return Err(anyhow!("Exportación cancelada por el usuario"));
        }

        if !status.success() {
            let sample = err_output
                .lines()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join(" ");
            return Err(anyhow!("FFmpeg falló al exportar el clip: {}", sample));
        }

        if let Some(app) = app_handle {
            let _ = app.emit(
                "pro-clip-progress",
                ProClipProgress {
                    percent: 100.0,
                    current_seconds: total_duration,
                    total_seconds: total_duration,
                    fps: cur_fps,
                    status: "¡Clip exportado con éxito!".to_string(),
                },
            );
        }

        Ok(())
    }
}
