import { useEffect, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";

interface PreviewModalProps {
  media: { path: string; title: string } | null;
  onClose: () => void;
  onEditInStudio: (path: string) => void;
}

export function PreviewModal({ media, onClose, onEditInStudio }: PreviewModalProps) {
  const [videoError, setVideoError] = useState(false);
  const [toolBusy, setToolBusy] = useState<string | null>(null);
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setVideoError(false);
    setToolStatus(null);
  }, [media?.path]);

  if (!media) return null;

  return (
    <div className="video-preview-modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="video-preview-modal-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="video-preview-header">
          <div className="video-preview-title" title={media.title}>
            🎬 {media.title}
          </div>
          <button
            className="modal-close-btn"
            onClick={onClose}
            title="Cerrar reproductor (Esc)"
          >
            ✕
          </button>
        </div>
        <div className="video-preview-body">
          {videoError ? (
            <div style={{ textAlign: "center", padding: "32px", color: "#fbbf24", fontSize: "13px" }}>
              No se pudo reproducir este archivo en el visor interno (códec no compatible o archivo movido). Usa "▶ Abrir en Sistema".
            </div>
          ) : (
            <video ref={videoRef} controls autoPlay src={convertFileSrc(media.path)} onError={() => setVideoError(true)} />
          )}
        </div>
        {toolStatus && (
          <div style={{ padding: "6px 16px", fontSize: "12px", color: "var(--accent-theme)", background: "var(--bg-secondary)", borderTop: "1px solid var(--border-color)" }}>
            {toolStatus}
          </div>
        )}
        <div className="video-preview-footer">
          <span
            style={{
              fontSize: "11.5px",
              color: "var(--text-muted)",
              maxWidth: "40%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={media.path}
          >
            📁 {media.path}
          </span>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "flex-end" }}>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "6px 10px", fontSize: "11.5px" }}
              disabled={Boolean(toolBusy)}
              onClick={async () => {
                setToolBusy("frame");
                try {
                  const ts = videoRef.current?.currentTime ?? 0;
                  const out = await invoke<string>("capture_video_frame_png", {
                    inputPath: media.path,
                    timestampSec: ts,
                  });
                  setToolStatus(`📸 Fotograma guardado: ${out}`);
                } catch (e) {
                  setToolStatus(`⚠️ Error al capturar fotograma: ${e}`);
                } finally {
                  setToolBusy(null);
                }
              }}
              title="Guardar fotograma actual como imagen PNG"
            >
              {toolBusy === "frame" ? "⏳..." : "📸 Capturar PNG"}
            </button>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "6px 10px", fontSize: "11.5px" }}
              disabled={Boolean(toolBusy)}
              onClick={async () => {
                setToolBusy("audio");
                try {
                  const out = await invoke<string>("extract_audio_to_format", {
                    inputPath: media.path,
                    format: "mp3",
                  });
                  setToolStatus(`🎵 Audio MP3 extraído: ${out}`);
                } catch (e) {
                  setToolStatus(`⚠️ Error al extraer audio: ${e}`);
                } finally {
                  setToolBusy(null);
                }
              }}
              title="Extraer pista de audio en MP3 320 kbps"
            >
              {toolBusy === "audio" ? "⏳..." : "🎵 Extraer MP3"}
            </button>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "6px 12px", fontSize: "11.5px" }}
              onClick={() => invoke("open_media_file", { path: media.path }).catch(console.warn)}
              title="Abrir en reproductor del sistema de Windows"
            >
              ▶ Abrir en Sistema
            </button>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "6px 12px", fontSize: "11.5px" }}
              onClick={() => invoke("open_in_file_manager", { path: media.path }).catch(console.warn)}
              title="Abrir carpeta contenedora en el explorador"
            >
              📂 Abrir Carpeta
            </button>
            <button
              type="button"
              className="ai-btn-primary"
              style={{ padding: "6px 14px", fontSize: "11.5px" }}
              onClick={() => {
                onEditInStudio(media.path);
                onClose();
              }}
              title="Abrir directamente en el editor 9:16 de TwikHub"
            >
              ✂️ Editar en Clip Studio
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
