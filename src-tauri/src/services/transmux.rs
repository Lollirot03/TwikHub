use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::aead::OsRng;
use parking_lot::RwLock;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command;

const MAX_REGISTRY_ENTRIES: usize = 64;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MediaProbeInfo {
    pub duration_seconds: f64,
    pub video_codec: String,
    pub is_10bit: bool,
    pub audio_codec: Option<String>,
    pub audio_channels: u32,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct TransmuxInfo {
    pub url: String,
    pub duration_seconds: f64,
    pub video_codec: String,
    pub audio_codec: Option<String>,
}

#[derive(Clone, Debug)]
struct RegisteredMedia {
    path: PathBuf,
    ffmpeg_path: PathBuf,
    force_transcode: bool,
    probe: MediaProbeInfo,
    encoder_args: Vec<String>,
    created_seq: u64,
    active_streams: Arc<AtomicUsize>,
}

struct ActiveStreamGuard(Arc<AtomicUsize>);

impl ActiveStreamGuard {
    fn new(counter: Arc<AtomicUsize>) -> Self {
        counter.fetch_add(1, Ordering::SeqCst);
        Self(counter)
    }
}

impl Drop for ActiveStreamGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

static TRANSMUX_PORT: OnceLock<u16> = OnceLock::new();
static SEQ_COUNTER: AtomicU64 = AtomicU64::new(1);

fn registry() -> &'static Arc<RwLock<HashMap<String, RegisteredMedia>>> {
    static REGISTRY: OnceLock<Arc<RwLock<HashMap<String, RegisteredMedia>>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Arc::new(RwLock::new(HashMap::new())))
}

fn generate_random_token() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    let mut out = String::with_capacity(32);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

async fn ensure_server_port() -> Result<u16, String> {
    if let Some(&port) = TRANSMUX_PORT.get() {
        return Ok(port);
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("No se pudo iniciar servidor local de transmux: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("No se pudo leer puerto local: {}", e))?
        .port();

    if TRANSMUX_PORT.set(port).is_ok() {
        tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((socket, _)) => {
                        tokio::spawn(async move {
                            let _ = handle_connection(socket).await;
                        });
                    }
                    Err(_) => break,
                }
            }
        });
    }

    Ok(*TRANSMUX_PORT.get().unwrap_or(&port))
}

fn parse_stream_request(request_line: &str) -> Option<(String, bool, Option<f64>)> {
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?;
    if method != "GET" && method != "HEAD" {
        return None;
    }
    let target = parts.next()?;
    let (path_part, query_part) = match target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (target, None),
    };
    let token = path_part.strip_prefix("/stream/")?.trim();
    if token.is_empty() || token.contains('/') || token.contains("..") {
        return None;
    }
    let mut transcode = false;
    let mut start_sec: Option<f64> = None;
    if let Some(q) = query_part {
        for kv in q.split('&') {
            if let Some((k, v)) = kv.split_once('=') {
                if k == "transcode" && (v == "1" || v == "true") {
                    transcode = true;
                } else if k == "ss" {
                    if let Ok(sec) = v.parse::<f64>() {
                        if sec.is_finite() && sec >= 0.0 {
                            start_sec = Some(sec);
                        }
                    }
                }
            }
        }
    }
    Some((token.to_string(), transcode, start_sec))
}

fn extract_allowed_origin(req_str: &str) -> Option<String> {
    for line in req_str.lines().skip(1) {
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("origin") {
                let origin = val.trim();
                let allowed = matches!(
                    origin,
                    "http://tauri.localhost"
                        | "https://tauri.localhost"
                        | "tauri://localhost"
                        | "http://127.0.0.1:1420"
                        | "http://localhost:1420"
                );
                if allowed {
                    return Some(origin.to_string());
                }
                return None;
            }
        }
    }
    None
}

fn parse_duration_hms(s: &str) -> f64 {
    let parts: Vec<&str> = s.trim().split(':').collect();
    if parts.len() != 3 {
        return 0.0;
    }
    let h = parts[0].parse::<f64>().unwrap_or(0.0);
    let m = parts[1].parse::<f64>().unwrap_or(0.0);
    let sec = parts[2].parse::<f64>().unwrap_or(0.0);
    let total = h * 3600.0 + m * 60.0 + sec;
    if total.is_finite() && total > 0.0 {
        total
    } else {
        0.0
    }
}

pub fn parse_probe_stderr(stderr: &str) -> MediaProbeInfo {
    let mut info = MediaProbeInfo::default();
    let lower = stderr.to_lowercase();
    for line in lower.lines() {
        let trimmed = line.trim();
        if info.duration_seconds == 0.0 {
            if let Some(pos) = trimmed.find("duration:") {
                let after = &trimmed[pos + 9..];
                if let Some(tok) = after.split(',').next() {
                    info.duration_seconds = parse_duration_hms(tok);
                }
            }
        }
        if trimmed.starts_with("stream #") && trimmed.contains("video:") && info.video_codec.is_empty() {
            if let Some(after) = trimmed.split("video:").nth(1) {
                if let Some(tok) = after.trim().split([',', ' ']).next() {
                    info.video_codec = tok.to_string();
                }
            }
            info.is_10bit = trimmed.contains("10le") || trimmed.contains("main 10");
        }
        if trimmed.starts_with("stream #") && trimmed.contains("audio:") && info.audio_codec.is_none() {
            if let Some(after) = trimmed.split("audio:").nth(1) {
                let tokens: Vec<&str> = after.split(',').map(|s| s.trim()).collect();
                if let Some(first) = tokens.first() {
                    if let Some(codec) = first.split_whitespace().next() {
                        info.audio_codec = Some(codec.to_string());
                    }
                }
                for tok in &tokens {
                    if tok.contains("mono") || *tok == "1 channels" {
                        info.audio_channels = 1;
                        break;
                    } else if tok.contains("stereo") || *tok == "2 channels" {
                        info.audio_channels = 2;
                        break;
                    } else if tok.contains("5.1") || tok.contains("6 channels") {
                        info.audio_channels = 6;
                        break;
                    }
                }
            }
        }
    }
    info
}

async fn probe_media_once(
    ffmpeg_path: &Path,
    input_path: &Path,
    probe_counter: Option<&AtomicUsize>,
) -> MediaProbeInfo {
    if let Some(c) = probe_counter {
        c.fetch_add(1, Ordering::SeqCst);
    }
    let mut cmd = Command::new(ffmpeg_path);
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd.args(["-hide_banner", "-i"]).arg(input_path);
    cmd.stdout(Stdio::null()).stderr(Stdio::piped());

    let out = match tokio::time::timeout(std::time::Duration::from_secs(6), cmd.output()).await {
        Ok(Ok(o)) => o,
        _ => return MediaProbeInfo::default(),
    };

    let stderr = String::from_utf8_lossy(&out.stderr);
    parse_probe_stderr(&stderr)
}

pub fn should_transcode_video(probe: &MediaProbeInfo, force_transcode: bool) -> bool {
    if force_transcode {
        return true;
    }
    let c = probe.video_codec.as_str();
    if c.is_empty() {
        return false;
    }
    if c == "hevc" || c == "h265" {
        return true;
    }
    if c == "h264" && probe.is_10bit {
        return true;
    }
    // H.264 8-bit, VP9, AV1 copy cleanly into fragmented MP4
    !(c == "h264" || c == "vp9" || c == "av1")
}

pub fn is_compatible_audio_codec(audio_codec: Option<&str>) -> bool {
    matches!(
        audio_codec.unwrap_or(""),
        "aac" | "opus" | "mp3" | "vorbis"
    )
}

fn build_ffmpeg_pipe_args(
    input_path: &Path,
    probe: &MediaProbeInfo,
    transcode_video: bool,
    encoder_args: &[String],
    start_sec: Option<f64>,
) -> Vec<String> {
    let mut args = vec!["-hide_banner".to_string(), "-loglevel".to_string(), "error".to_string()];
    if let Some(sec) = start_sec {
        if sec > 0.1 {
            args.push("-ss".to_string());
            args.push(format!("{:.2}", sec));
        }
    }
    args.push("-i".to_string());
    args.push(input_path.to_string_lossy().to_string());
    args.extend([
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        "0:a:0?".to_string(),
    ]);
    if transcode_video {
        if !encoder_args.is_empty() {
            args.extend(encoder_args.iter().cloned());
        } else {
            args.extend([
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "ultrafast".to_string(),
                "-crf".to_string(),
                "22".to_string(),
            ]);
        }
        args.extend(["-pix_fmt".to_string(), "yuv420p".to_string()]);
    } else {
        args.extend(["-c:v".to_string(), "copy".to_string()]);
    }

    if is_compatible_audio_codec(probe.audio_codec.as_deref()) {
        args.extend(["-c:a".to_string(), "copy".to_string()]);
    } else {
        args.extend(["-c:a".to_string(), "aac".to_string(), "-b:a".to_string(), "192k".to_string()]);
        if probe.audio_channels > 2 {
            args.extend(["-ac".to_string(), "2".to_string()]);
        }
    }

    args.extend([
        "-avoid_negative_ts".to_string(),
        "make_zero".to_string(),
        "-movflags".to_string(),
        "frag_keyframe+empty_moov+default_base_moof".to_string(),
        "-f".to_string(),
        "mp4".to_string(),
        "pipe:1".to_string(),
    ]);
    args
}

async fn handle_connection(mut socket: TcpStream) -> std::io::Result<()> {
    let mut buf = [0u8; 4096];
    let n = socket.read(&mut buf).await?;
    if n == 0 {
        return Ok(());
    }
    let req_str = String::from_utf8_lossy(&buf[..n]);
    let first_line = req_str.lines().next().unwrap_or("");
    let is_head = first_line.starts_with("HEAD ");
    let allowed_origin = extract_allowed_origin(&req_str);

    let Some((token, query_transcode, start_sec)) = parse_stream_request(first_line) else {
        socket
            .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    };

    let media_opt = registry().read().get(&token).cloned();
    let Some(media) = media_opt else {
        socket
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    };

    let _guard = ActiveStreamGuard::new(media.active_streams.clone());

    if !media.path.is_file() {
        socket
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }

    let cors_headers = match allowed_origin {
        Some(origin) => format!("Access-Control-Allow-Origin: {}\r\nVary: Origin\r\n", origin),
        None => String::new(),
    };

    let headers = format!(
        "HTTP/1.1 200 OK\r\n\
        Content-Type: video/mp4\r\n\
        {}\
        Cache-Control: no-store\r\n\
        Connection: close\r\n\r\n",
        cors_headers
    );
    socket.write_all(headers.as_bytes()).await?;

    if is_head {
        return Ok(());
    }

    let transcode_video = should_transcode_video(&media.probe, media.force_transcode || query_transcode);
    let args = build_ffmpeg_pipe_args(
        &media.path,
        &media.probe,
        transcode_video,
        &media.encoder_args,
        start_sec,
    );
    let mut cmd = Command::new(&media.ffmpeg_path);
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => return Ok(()),
    };

    if let Some(mut stdout) = child.stdout.take() {
        let mut chunk = vec![0u8; 64 * 1024];
        loop {
            match stdout.read(&mut chunk).await {
                Ok(0) => break,
                Ok(read_n) => {
                    if socket.write_all(&chunk[..read_n]).await.is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    }
    let _ = child.kill().await;
    Ok(())
}

fn insert_with_eviction(
    map: &mut HashMap<String, RegisteredMedia>,
    token: String,
    entry: RegisteredMedia,
    max_entries: usize,
) {
    while map.len() >= max_entries {
        let oldest_inactive_key = map
            .iter()
            .filter(|(_, v)| v.active_streams.load(Ordering::SeqCst) == 0)
            .min_by_key(|(_, v)| v.created_seq)
            .map(|(k, _)| k.clone());
        match oldest_inactive_key {
            Some(k) => {
                map.remove(&k);
            }
            None => break, // All entries are currently in use; never cut active streams
        }
    }
    map.insert(token, entry);
}

/// Registers a local media file (probing once) and returns full transmux info + localhost streaming URL.
pub async fn register_transmux_media(
    input_path: &Path,
    ffmpeg_path: &Path,
    force_transcode: bool,
    encoder_args: Vec<String>,
) -> Result<TransmuxInfo, String> {
    register_transmux_media_with_counter(input_path, ffmpeg_path, force_transcode, encoder_args, None).await
}

async fn register_transmux_media_with_counter(
    input_path: &Path,
    ffmpeg_path: &Path,
    force_transcode: bool,
    encoder_args: Vec<String>,
    probe_counter: Option<&AtomicUsize>,
) -> Result<TransmuxInfo, String> {
    if !input_path.is_file() {
        return Err("El archivo multimedia no existe".to_string());
    }
    let port = ensure_server_port().await?;
    let probe = probe_media_once(ffmpeg_path, input_path, probe_counter).await;
    let token = generate_random_token();
    let seq = SEQ_COUNTER.fetch_add(1, Ordering::Relaxed);

    let entry = RegisteredMedia {
        path: input_path.to_path_buf(),
        ffmpeg_path: ffmpeg_path.to_path_buf(),
        force_transcode,
        probe: probe.clone(),
        encoder_args,
        created_seq: seq,
        active_streams: Arc::new(AtomicUsize::new(0)),
    };

    {
        let mut map = registry().write();
        insert_with_eviction(&mut map, token.clone(), entry, MAX_REGISTRY_ENTRIES);
    }

    let suffix = if force_transcode { "?transcode=1" } else { "" };
    let url = format!("http://127.0.0.1:{}/stream/{}{}", port, token, suffix);
    Ok(TransmuxInfo {
        url,
        duration_seconds: probe.duration_seconds,
        video_codec: probe.video_codec,
        audio_codec: probe.audio_codec,
    })
}

/// Backward-compatible helper returning only the streaming URL.
pub async fn register_transmux_url(
    input_path: &Path,
    ffmpeg_path: &Path,
    force_transcode: bool,
) -> Result<String, String> {
    let info = register_transmux_media(input_path, ffmpeg_path, force_transcode, Vec::new()).await?;
    Ok(info.url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csp_allows_127_0_0_1_media_src_and_keeps_script_src_self() {
        let conf_raw = include_str!("../../tauri.conf.json");
        let v: serde_json::Value = serde_json::from_str(conf_raw).expect("valid tauri.conf.json");
        let csp = v["app"]["security"]["csp"].as_str().expect("csp string");
        let directives: HashMap<&str, &str> = csp
            .split(';')
            .filter_map(|d| {
                let mut it = d.trim().splitn(2, ' ');
                Some((it.next()?, it.next().unwrap_or("")))
            })
            .collect();
        let media_src = directives.get("media-src").copied().unwrap_or("");
        let script_src = directives.get("script-src").copied().unwrap_or("");
        assert!(media_src.contains("http://127.0.0.1:*"), "media-src was: {}", media_src);
        assert_eq!(script_src.trim(), "'self'", "script-src must remain 'self'");
    }

    #[test]
    fn parses_valid_stream_requests_and_rejects_traversal() {
        assert_eq!(
            parse_stream_request("GET /stream/abc_123 HTTP/1.1"),
            Some(("abc_123".to_string(), false, None))
        );
        assert_eq!(
            parse_stream_request("GET /stream/abc_123?transcode=1&ss=42.5 HTTP/1.1"),
            Some(("abc_123".to_string(), true, Some(42.5)))
        );
        assert_eq!(parse_stream_request("GET /stream/../secret HTTP/1.1"), None);
        assert_eq!(parse_stream_request("POST /stream/abc HTTP/1.1"), None);
    }

    #[test]
    fn generates_distinct_unpredictable_tokens() {
        let t1 = generate_random_token();
        let t2 = generate_random_token();
        assert_eq!(t1.len(), 32);
        assert_eq!(t2.len(), 32);
        assert_ne!(t1, t2);
        assert!(t1.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn preserves_active_entry_when_evicting_over_64() {
        let mut map = HashMap::new();
        let active_counter = Arc::new(AtomicUsize::new(1));
        insert_with_eviction(
            &mut map,
            "first_active".to_string(),
            RegisteredMedia {
                path: PathBuf::from("a.mkv"),
                ffmpeg_path: PathBuf::from("ffmpeg"),
                force_transcode: false,
                probe: MediaProbeInfo::default(),
                encoder_args: Vec::new(),
                created_seq: 1,
                active_streams: active_counter,
            },
            64,
        );
        for i in 2..=70u64 {
            insert_with_eviction(
                &mut map,
                format!("idle_{}", i),
                RegisteredMedia {
                    path: PathBuf::from("b.mkv"),
                    ffmpeg_path: PathBuf::from("ffmpeg"),
                    force_transcode: false,
                    probe: MediaProbeInfo::default(),
                    encoder_args: Vec::new(),
                    created_seq: i,
                    active_streams: Arc::new(AtomicUsize::new(0)),
                },
                64,
            );
        }
        assert!(map.contains_key("first_active"), "active entry must not be evicted");
        assert!(map.len() <= 64);
    }

    #[test]
    fn copies_compatible_video_and_audio_and_transcodes_only_when_needed() {
        let p_h264_aac = MediaProbeInfo {
            duration_seconds: 60.0,
            video_codec: "h264".into(),
            is_10bit: false,
            audio_codec: Some("aac".into()),
            audio_channels: 2,
        };
        assert!(!should_transcode_video(&p_h264_aac, false));
        let args = build_ffmpeg_pipe_args(Path::new("v.mkv"), &p_h264_aac, false, &[], None);
        assert!(args.windows(2).any(|w| w == ["-c:v", "copy"]));
        assert!(args.windows(2).any(|w| w == ["-c:a", "copy"]));

        let p_vp9_opus = MediaProbeInfo {
            duration_seconds: 60.0,
            video_codec: "vp9".into(),
            is_10bit: false,
            audio_codec: Some("opus".into()),
            audio_channels: 2,
        };
        assert!(!should_transcode_video(&p_vp9_opus, false));

        let p_hevc_pcm = MediaProbeInfo {
            duration_seconds: 60.0,
            video_codec: "hevc".into(),
            is_10bit: true,
            audio_codec: Some("pcm_s16le".into()),
            audio_channels: 2,
        };
        assert!(should_transcode_video(&p_hevc_pcm, false));
        let hw_args = vec!["-c:v".into(), "h264_nvenc".into(), "-cq".into(), "21".into()];
        let tc_args = build_ffmpeg_pipe_args(Path::new("v.mov"), &p_hevc_pcm, true, &hw_args, Some(30.0));
        assert!(tc_args.windows(2).any(|w| w == ["-c:v", "h264_nvenc"]));
        assert!(tc_args.windows(2).any(|w| w == ["-c:a", "aac"]));
        assert!(tc_args.windows(2).any(|w| w == ["-ss", "30.00"]));
    }

    #[tokio::test]
    async fn server_probes_once_handles_404_400_and_seeks_to_30s_valid_mp4() {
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

        let tmp_dir = std::env::temp_dir().join("twikhub_transmux_int_test");
        let _ = std::fs::create_dir_all(&tmp_dir);
        let src_mkv = tmp_dir.join("seek_60s.mkv");
        let gen_status = Command::new(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
                "-t", "60", "-c:v", "libx264", "-preset", "ultrafast",
                "-pix_fmt", "yuv420p", "-c:a", "aac",
            ])
            .arg(&src_mkv)
            .status()
            .await
            .expect("ffmpeg generate 60s");
        assert!(gen_status.success());

        let probe_counter = AtomicUsize::new(0);
        let info = register_transmux_media_with_counter(
            &src_mkv,
            &ffmpeg,
            false,
            Vec::new(),
            Some(&probe_counter),
        )
        .await
        .expect("register");
        assert_eq!(probe_counter.load(Ordering::SeqCst), 1);
        assert!(info.duration_seconds >= 59.0 && info.duration_seconds <= 61.0);

        let url_parsed = url::Url::parse(&info.url).unwrap();
        let addr = format!("127.0.0.1:{}", url_parsed.port().unwrap());

        // 1) Non-existent token -> 404
        {
            let mut s = TcpStream::connect(&addr).await.unwrap();
            s.write_all(b"GET /stream/nonexistent_token HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .unwrap();
            let mut resp = [0u8; 256];
            let n = s.read(&mut resp).await.unwrap();
            assert!(String::from_utf8_lossy(&resp[..n]).starts_with("HTTP/1.1 404"));
        }

        // 2) Path traversal ".." -> 400
        {
            let mut s = TcpStream::connect(&addr).await.unwrap();
            s.write_all(b"GET /stream/../secret HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .unwrap();
            let mut resp = [0u8; 256];
            let n = s.read(&mut resp).await.unwrap();
            assert!(String::from_utf8_lossy(&resp[..n]).starts_with("HTTP/1.1 400"));
        }

        // 3) Two consecutive requests (?ss=0 and ?ss=30) -> probe count remains 1, ?ss=30 yields valid MP4
        let out_mp4 = tmp_dir.join("out_ss30.mp4");
        for (idx, ss) in ["0", "30"].iter().enumerate() {
            let mut s = TcpStream::connect(&addr).await.unwrap();
            let req = format!(
                "GET {}?ss={} HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://tauri.localhost\r\n\r\n",
                url_parsed.path(),
                ss
            );
            s.write_all(req.as_bytes()).await.unwrap();
            let mut raw = Vec::new();
            let mut chunk = [0u8; 16384];
            let max_bytes = if idx == 0 { 128 * 1024 } else { 1024 * 1024 };
            while raw.len() < max_bytes {
                match tokio::time::timeout(std::time::Duration::from_secs(5), s.read(&mut chunk)).await {
                    Ok(Ok(0)) | Err(_) => break,
                    Ok(Ok(n)) => raw.extend_from_slice(&chunk[..n]),
                    Ok(Err(_)) => break,
                }
            }
            if idx == 1 {
                let hdr_end = raw.windows(4).position(|w| w == b"\r\n\r\n").expect("http headers");
                let hdrs = String::from_utf8_lossy(&raw[..hdr_end]);
                assert!(hdrs.contains("200 OK"));
                assert!(hdrs.contains("Access-Control-Allow-Origin: http://tauri.localhost"));
                std::fs::write(&out_mp4, &raw[hdr_end + 4..]).unwrap();
            }
        }
        assert_eq!(probe_counter.load(Ordering::SeqCst), 1, "probe must execute only once");

        let ffprobe_out = Command::new(&ffprobe)
            .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1"])
            .arg(&out_mp4)
            .output()
            .await
            .expect("ffprobe");
        assert!(ffprobe_out.status.success(), "ffprobe failed: {}", String::from_utf8_lossy(&ffprobe_out.stderr));
        let partial_dur: f64 = String::from_utf8_lossy(&ffprobe_out.stdout).trim().parse().unwrap_or(0.0);
        assert!(partial_dur > 0.5 && partial_dur <= 32.0, "expected <=32s remaining from ?ss=30, got {}", partial_dur);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
