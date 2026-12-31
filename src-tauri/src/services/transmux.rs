use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, OnceLock};

use parking_lot::RwLock;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command;

#[derive(Clone, Debug)]
struct RegisteredMedia {
    path: PathBuf,
    ffmpeg_path: PathBuf,
    force_transcode: bool,
}

static TRANSMUX_PORT: OnceLock<u16> = OnceLock::new();
static TOKEN_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn registry() -> &'static Arc<RwLock<HashMap<String, RegisteredMedia>>> {
    static REGISTRY: OnceLock<Arc<RwLock<HashMap<String, RegisteredMedia>>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Arc::new(RwLock::new(HashMap::new())))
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

async fn probe_needs_video_transcode(ffmpeg_path: &Path, input_path: &Path) -> bool {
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
        _ => return false,
    };

    let stderr = String::from_utf8_lossy(&out.stderr).to_lowercase();
    for line in stderr.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("stream #") && trimmed.contains("video:") {
            // H.264 8-bit can be remuxed instantaneously with -c:v copy
            let is_h264 = trimmed.contains("video: h264");
            let is_10bit = trimmed.contains("10le") || trimmed.contains("main 10");
            return !is_h264 || is_10bit;
        }
    }
    false
}

fn build_ffmpeg_pipe_args(
    input_path: &Path,
    transcode_video: bool,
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
        args.extend([
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "ultrafast".to_string(),
            "-crf".to_string(),
            "22".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
        ]);
    } else {
        args.extend(["-c:v".to_string(), "copy".to_string()]);
    }
    args.extend([
        "-c:a".to_string(),
        "aac".to_string(),
        "-b:a".to_string(),
        "192k".to_string(),
        "-ac".to_string(),
        "2".to_string(),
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

    if !media.path.is_file() {
        socket
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }

    let headers = "HTTP/1.1 200 OK\r\n\
        Content-Type: video/mp4\r\n\
        Access-Control-Allow-Origin: *\r\n\
        Cache-Control: no-store\r\n\
        Connection: close\r\n\r\n";
    socket.write_all(headers.as_bytes()).await?;

    if is_head {
        return Ok(());
    }

    let transcode_video = if media.force_transcode || query_transcode {
        true
    } else {
        probe_needs_video_transcode(&media.ffmpeg_path, &media.path).await
    };

    let args = build_ffmpeg_pipe_args(&media.path, transcode_video, start_sec);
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

/// Registers a local media file and returns a localhost streaming URL that remuxes/transmuxes via FFmpeg.
pub async fn register_transmux_url(
    input_path: &Path,
    ffmpeg_path: &Path,
    force_transcode: bool,
) -> Result<String, String> {
    if !input_path.is_file() {
        return Err("El archivo multimedia no existe".to_string());
    }
    let port = ensure_server_port().await?;
    let seq = TOKEN_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let now_nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let token = format!("m{:x}_{}", now_nanos, seq);

    {
        let mut map = registry().write();
        if map.len() > 64 {
            map.clear();
        }
        map.insert(
            token.clone(),
            RegisteredMedia {
                path: input_path.to_path_buf(),
                ffmpeg_path: ffmpeg_path.to_path_buf(),
                force_transcode,
            },
        );
    }

    let suffix = if force_transcode { "?transcode=1" } else { "" };
    Ok(format!("http://127.0.0.1:{}/stream/{}{}", port, token, suffix))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_stream_requests() {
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
    fn builds_copy_and_transcode_args() {
        let p = Path::new("video.mkv");
        let copy_args = build_ffmpeg_pipe_args(p, false, None);
        assert!(copy_args.windows(2).any(|w| w == ["-c:v", "copy"]));
        assert!(copy_args.contains(&"frag_keyframe+empty_moov+default_base_moof".to_string()));

        let tc_args = build_ffmpeg_pipe_args(p, true, Some(15.0));
        assert!(tc_args.windows(2).any(|w| w == ["-c:v", "libx264"]));
        assert!(tc_args.windows(2).any(|w| w == ["-ss", "15.00"]));
    }
}
