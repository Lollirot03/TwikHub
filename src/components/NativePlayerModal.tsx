import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CornerUpLeft, Download, ExternalLink, Film, FolderOpen, Play, Scissors } from "lucide-react";
import { StreamQuality } from "../types/twikhub";
import { CustomVideoSurface, sortQualitiesDesc } from "./CustomVideoSurface";

export type NativeMediaKind = "local" | "stream" | "vod" | "clip" | "web";

export interface NativeMediaEntry {
  kind: NativeMediaKind;
  id: string;
  title: string;
  subtitle?: string;
  platform?: "twitch" | "kick" | "web";
  thumbnailUrl?: string;
  browserUrl?: string;
  localPath?: string;
  vodId?: string | null;
  vodOffsetSeconds?: number | null;
  returnToClip?: {
    entry: NativeMediaEntry;
    items?: NativeMediaEntry[];
    index?: number;
  };
  rawItem?: any;
}

export interface NativePlayerState {
  entry: NativeMediaEntry;
  items?: NativeMediaEntry[];
  index?: number;
  loading: boolean;
  error: string | null;
  videoUrl: string | null;
  isHls: boolean;
  qualities: StreamQuality[];
  selectedQualityUrl: string;
  initialTimeSeconds?: number;
  mode: "modal" | "theater" | "mini";
}

interface NativePlayerModalProps {
  player: NativePlayerState | null;
  onClose: () => void;
  onToggleMode: () => void;
  onToggleTheater: () => void;
  onSelectQuality: (url: string) => void;
  onNavigate?: (entry: NativeMediaEntry, index: number) => void;
  onOpenBrowserUrl: (url: string) => void;
  onDownload?: (entry: NativeMediaEntry) => void;
  onOpenFullVod?: (entry: NativeMediaEntry) => void;
  onReturnToClip?: () => void;
  onEditInStudio?: (path: string) => void;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function NativePlayerModal({
  player,
  onClose,
  onToggleMode,
  onToggleTheater,
  onSelectQuality,
  onNavigate,
  onOpenBrowserUrl,
  onDownload,
  onOpenFullVod,
  onReturnToClip,
  onEditInStudio,
}: NativePlayerModalProps) {
  const [speed, setSpeed] = useState<number>(1);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [miniPos, setMiniPos] = useState<{ left: number; top: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setStreamError(null);
  }, [player?.entry.id, player?.selectedQualityUrl]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!miniPos) return;
    const onResize = () => {
      setMiniPos((prev) => {
        if (!prev) return null;
        return {
          left: Math.max(8, Math.min(window.innerWidth - 360, prev.left)),
          top: Math.max(8, Math.min(window.innerHeight - 240, prev.top)),
        };
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [miniPos !== null]);

  if (!player) return null;

  const isMini = player.mode === "mini";
  const isTheater = player.mode === "theater";
  const sortedQualities = sortQualitiesDesc(player.qualities);
  const activeUrl = !player.loading && !player.error ? player.selectedQualityUrl || player.videoUrl : null;
  const items = player.items || [];
  const curIdx = player.index ?? -1;
  const hasPrev = items.length > 1 && curIdx > 0;
  const hasNext = items.length > 1 && curIdx >= 0 && curIdx < items.length - 1;
  const effectiveError = player.error || streamError;

  const backdropClass = isMini ? "native-player-mini-backdrop" : "video-preview-modal-backdrop";
  const dialogClass = isMini
    ? "native-player-mini-dialog"
    : `video-preview-modal-dialog${isTheater ? " is-theater" : ""}`;

  const handleMiniDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isMini) return;
    if ((e.target as HTMLElement).closest("button, select, input")) return;
    e.preventDefault();
    const wrap = e.currentTarget.closest(".native-player-mini-backdrop") as HTMLElement | null;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const initLeft = rect.left;
    const initTop = rect.top;

    dragCleanupRef.current?.();
    const onMove = (ev: MouseEvent) => {
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
      setMiniPos({
        left: Math.max(8, Math.min(maxLeft, initLeft + (ev.clientX - startX))),
        top: Math.max(8, Math.min(maxTop, initTop + (ev.clientY - startY))),
      });
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  return (
    <div
      className={backdropClass}
      style={
        isMini && miniPos
          ? { left: `${miniPos.left}px`, top: `${miniPos.top}px`, right: "auto", bottom: "auto" }
          : undefined
      }
      onClick={!isMini ? onClose : undefined}
    >
      <div className={dialogClass} onClick={(e) => e.stopPropagation()}>
        <div
          className="video-preview-header"
          onMouseDown={handleMiniDragStart}
          style={isMini ? { cursor: "grab" } : undefined}
          title={isMini ? "Arrastra para mover el Mini-Reproductor a cualquier lugar" : undefined}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flex: 1 }}>
            {player.entry.kind === "stream" && (
              <span
                style={{
                  background: "rgba(239, 68, 68, 0.85)",
                  color: "#fff",
                  fontSize: "10px",
                  fontWeight: 800,
                  padding: "2px 6px",
                  borderRadius: "4px",
                  flexShrink: 0,
                }}
              >
                EN VIVO
              </span>
            )}
            <div className="video-preview-title" title={player.entry.title}>
              {player.entry.title}
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
            {!isMini && sortedQualities.length > 1 && (
              <select
                className="platform-select"
                style={{ padding: "3px 7px", fontSize: "11.5px" }}
                value={player.selectedQualityUrl}
                onChange={(e) => {
                  setStreamError(null);
                  onSelectQuality(e.target.value);
                }}
                title="Calidad de reproducción"
              >
                {sortedQualities.map((q, qIdx) => (
                  <option key={`${q.name}_${qIdx}`} value={q.url}>
                    {q.name || q.resolution}
                  </option>
                ))}
              </select>
            )}

            {!isMini && (
              <select
                className="platform-select"
                style={{ padding: "3px 6px", fontSize: "11.5px" }}
                value={speed}
                onChange={(e) => setSpeed(parseFloat(e.target.value) || 1)}
                title="Velocidad de reproducción"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp}x
                  </option>
                ))}
              </select>
            )}

            {!isMini && (
              <button
                type="button"
                className={`tool-action-btn ${isTheater ? "active" : ""}`}
                style={{ padding: "3px 8px", fontSize: "11.5px" }}
                onClick={onToggleTheater}
                title={isTheater ? "Tamaño normal" : "Modo Teatro (expandir dentro de TwikHub)"}
              >
                ▭ Teatro
              </button>
            )}

            <button
              type="button"
              className="tool-action-btn"
              style={{ padding: "3px 8px", fontSize: "11.5px" }}
              onClick={onToggleMode}
              title={isMini ? "Expandir reproductor" : "Minimizar a Mini-Reproductor arrastrable"}
            >
              {isMini ? "🗖" : "🗕 Mini"}
            </button>

            <button
              type="button"
              className="modal-close-btn"
              onClick={onClose}
              title="Cerrar reproductor (Esc)"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="video-preview-body">
          {player.loading ? (
            <div style={{ textAlign: "center", padding: isMini ? "20px" : "40px", color: "var(--text-muted)" }}>
              <div className="clips-spinner" style={{ marginBottom: "10px" }}></div>
              <div style={{ fontSize: "12.5px" }}>Cargando stream nativo...</div>
            </div>
          ) : effectiveError ? (
            <div style={{ textAlign: "center", padding: "20px", color: "var(--text-main)", maxWidth: "460px" }}>
              {!isMini && player.entry.thumbnailUrl && (
                <img
                  src={player.entry.thumbnailUrl}
                  alt={player.entry.title}
                  style={{
                    width: "100%",
                    maxHeight: "180px",
                    objectFit: "cover",
                    borderRadius: "8px",
                    marginBottom: "10px",
                    opacity: 0.7,
                  }}
                />
              )}
              <div style={{ fontSize: "12.5px", color: "#fbbf24", marginBottom: "12px" }}>
                {effectiveError}
              </div>
              {player.entry.browserUrl && (
                <button
                  type="button"
                  className="ai-btn-primary"
                  style={{ padding: "7px 14px", fontSize: "12px" }}
                  onClick={() => onOpenBrowserUrl(player.entry.browserUrl!)}
                >
                  🌐 Abrir en Navegador ↗
                </button>
              )}
            </div>
          ) : (
            <CustomVideoSurface
              url={activeUrl}
              isHls={player.isHls}
              posterUrl={player.entry.thumbnailUrl}
              playbackRate={speed}
              initialTimeSeconds={player.initialTimeSeconds}
              isLive={player.entry.kind === "stream"}
              compact={isMini}
              enableGlobalKeyboard={!isMini}
              onError={(msg) => setStreamError(msg)}
            />
          )}
        </div>

        {!isMini && (
          <div className="video-preview-footer" style={{ flexWrap: "wrap", gap: "8px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, maxWidth: "52%" }}>
              {items.length > 1 && onNavigate && (
                <>
                  <span style={{ fontSize: "11.5px", whiteSpace: "nowrap" }}>
                    {curIdx + 1} / {items.length}
                  </span>
                  <button
                    type="button"
                    className="ai-btn-secondary"
                    style={{ padding: "4px 9px", fontSize: "11.5px" }}
                    disabled={!hasPrev}
                    onClick={() => {
                      setStreamError(null);
                      onNavigate(items[curIdx - 1], curIdx - 1);
                    }}
                  >
                    ⏮
                  </button>
                  <button
                    type="button"
                    className="ai-btn-secondary"
                    style={{ padding: "4px 9px", fontSize: "11.5px" }}
                    disabled={!hasNext}
                    onClick={() => {
                      setStreamError(null);
                      onNavigate(items[curIdx + 1], curIdx + 1);
                    }}
                  >
                    ⏭
                  </button>
                </>
              )}
              <span
                style={{
                  fontSize: "11.5px",
                  color: "#64748b",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={player.entry.subtitle || player.entry.localPath}
              >
                {player.entry.localPath
                  ? `📁 ${player.entry.localPath}`
                  : player.entry.subtitle || ""}
              </span>
            </div>

            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginLeft: "auto" }}>
              {player.entry.kind === "local" && player.entry.localPath && (
                <>
                  <button
                    type="button"
                    className="ai-btn-secondary"
                    style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                    onClick={() => invoke("open_media_file", { path: player.entry.localPath }).catch(console.warn)}
                  >
                    <Play size={13} />
                    <span>Sistema</span>
                  </button>
                  <button
                    type="button"
                    className="ai-btn-secondary"
                    style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                    onClick={() => invoke("open_in_file_manager", { path: player.entry.localPath }).catch(console.warn)}
                  >
                    <FolderOpen size={13} />
                    <span>Carpeta</span>
                  </button>
                  {onEditInStudio && (
                    <button
                      type="button"
                      className="ai-btn-primary"
                      style={{ padding: "5px 12px", fontSize: "12px" }}
                      onClick={() => {
                        onEditInStudio(player.entry.localPath!);
                        onClose();
                      }}
                    >
                      <Scissors size={13} />
                      <span>Clip Studio</span>
                    </button>
                  )}
                </>
              )}

              {player.entry.returnToClip && onReturnToClip && (
                <button
                  type="button"
                  className="ai-btn-secondary"
                  style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                  onClick={onReturnToClip}
                >
                  <CornerUpLeft size={13} />
                  <span>Volver al clip</span>
                </button>
              )}

              {player.entry.kind === "clip" && onOpenFullVod && (() => {
                const clipVodId = player.entry.vodId || player.entry.rawItem?.vod_id;
                if (clipVodId) {
                  return (
                    <button
                      type="button"
                      className="ai-btn-secondary"
                      style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                      onClick={() => onOpenFullVod(player.entry)}
                      title="Abrir el VOD completo en el segundo exacto de este clip"
                    >
                      <Film size={13} />
                      <span>Ver video completo</span>
                    </button>
                  );
                }
                if (!player.loading) {
                  return (
                    <button
                      type="button"
                      className="ai-btn-secondary"
                      style={{ padding: "5px 10px", fontSize: "12px", opacity: 0.5, cursor: "not-allowed", display: "inline-flex", alignItems: "center", gap: "5px" }}
                      disabled
                      title="El VOD completo de este clip no está disponible (borrado o sin archivo)"
                    >
                      <Film size={13} />
                      <span>VOD no disponible</span>
                    </button>
                  );
                }
                return null;
              })()}

              {player.entry.kind !== "local" && onDownload && (
                <button
                  type="button"
                  className="ai-btn-primary"
                  style={{ padding: "5px 12px", fontSize: "12px" }}
                  onClick={() => onDownload(player.entry)}
                >
                  <Download size={13} />
                  <span>Descargar</span>
                </button>
              )}

              {player.entry.browserUrl && (
                <button
                  type="button"
                  className="ai-btn-secondary"
                  style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                  onClick={() => onOpenBrowserUrl(player.entry.browserUrl!)}
                >
                  <ExternalLink size={13} />
                  <span>Navegador</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
