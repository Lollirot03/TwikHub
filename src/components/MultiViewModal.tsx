import { useEffect, useRef, useState } from "react";
import { LayoutGrid, Maximize2, Plus, Volume2, VolumeX, X } from "lucide-react";
import { SavedChannelLiveStatus, StreamQuality } from "../types/twikhub";
import { CustomVideoSurface, pickBestQualityUrl, sortQualitiesDesc } from "./CustomVideoSurface";
import { computeMultiViewGrid, pickAudioOnlyLevel } from "../utils/playerFeatures";
import type { NativeMediaEntry } from "./NativePlayerModal";

export interface MultiViewTile {
  id: string;
  entry: NativeMediaEntry;
  qualities: StreamQuality[];
  loading?: boolean;
  error?: string | null;
}

interface MultiViewModalProps {
  tiles: MultiViewTile[];
  maxTiles: number;
  liveChannels?: SavedChannelLiveStatus[];
  onAddChannel?: (c: {
    name: string;
    display_name: string;
    platform: string;
    title?: string;
    live_thumbnail?: string;
    avatar_url?: string;
  }) => void;
  onClose: () => void;
  onRemoveTile: (id: string) => void;
  onOpenInSinglePlayer: (tile: MultiViewTile) => void;
}

/**
 * Pure helper: selects the best quality URL for a MultiView tile.
 * Focused tile gets highest quality; unfocused tiles get lowest video quality (excluding audio_only).
 */
export function selectMultiViewTileUrl(
  qualities: StreamQuality[],
  isFocused: boolean
): string {
  if (!qualities || qualities.length === 0) return "";
  const sorted = sortQualitiesDesc(qualities);
  if (isFocused) {
    return pickBestQualityUrl(sorted);
  }
  const audioOnly = pickAudioOnlyLevel(sorted);
  const videoOnly = audioOnly ? sorted.filter((q) => q.url !== audioOnly.url) : sorted;
  const pool = videoOnly.length > 0 ? videoOnly : sorted;
  return pool[pool.length - 1]?.url || pool[0]?.url || "";
}

export function MultiViewModal({
  tiles,
  maxTiles,
  liveChannels = [],
  onAddChannel,
  onClose,
  onRemoveTile,
  onOpenInSinglePlayer,
}: MultiViewModalProps) {
  const [focusedId, setFocusedId] = useState<string>(() => tiles[0]?.id || "");
  const [showAddPicker, setShowAddPicker] = useState<boolean>(false);
  const [customChannel, setCustomChannel] = useState<string>("");
  const [customPlatform, setCustomPlatform] = useState<"twitch" | "kick">("twitch");
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({
    width: typeof window !== "undefined" ? window.innerWidth - 60 : 1000,
    height: typeof window !== "undefined" ? window.innerHeight - 110 : 620,
  });
  const gridRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (tiles.length > 0 && !tiles.some((t) => t.id === focusedId)) {
      setFocusedId(tiles[0].id);
    }
  }, [tiles, focusedId]);

  useEffect(() => {
    const updateSize = () => {
      if (gridRef.current) {
        const r = gridRef.current.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          setContainerSize({ width: r.width, height: r.height });
        }
      }
    };
    updateSize();
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, [tiles.length]);

  // Keyboard shortcuts: 1-4 to focus tile, Esc to close
  useEffect(() => {
    if (tiles.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      const idx = parseInt(e.key, 10);
      if (idx >= 1 && idx <= 4 && tiles[idx - 1]) {
        e.preventDefault();
        setFocusedId(tiles[idx - 1].id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tiles, onClose]);

  // Pause/resume all <video> elements inside MultiView when window is hidden/minimized (without unloading hls.js)
  useEffect(() => {
    const onVis = () => {
      const root = gridRef.current;
      if (!root) return;
      const vids = Array.from(root.querySelectorAll("video"));
      for (const v of vids) {
        if (document.hidden) {
          v.pause();
        } else {
          v.play().catch(() => {});
        }
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // Mute unfocused video elements and unmute the focused tile
  useEffect(() => {
    const root = gridRef.current;
    if (!root) return;
    const wrappers = Array.from(root.querySelectorAll("[data-multiview-tile-id]"));
    for (const el of wrappers) {
      const tid = el.getAttribute("data-multiview-tile-id");
      const v = el.querySelector("video");
      if (v) {
        v.muted = tid !== focusedId;
      }
    }
  }, [focusedId, tiles]);

  if (tiles.length === 0) return null;

  const visibleTiles = tiles.slice(0, Math.max(2, Math.min(4, maxTiles)));
  const grid = computeMultiViewGrid(visibleTiles.length, containerSize.width, containerSize.height);

  return (
    <div className="video-preview-modal-backdrop" onClick={onClose}>
      <div
        className="video-preview-modal-dialog is-theater"
        style={{ width: "96vw", height: "90vh", maxWidth: "1600px", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="video-preview-header" style={{ position: "relative" }}>
          <div className="video-preview-title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <LayoutGrid size={16} />
            <span>Vista Múltiple ({visibleTiles.length}/{maxTiles})</span>
            <span style={{ fontSize: "11.5px", color: "var(--text-muted)", fontWeight: 400 }}>
              • Clic o teclas 1–4 para pasar audio • Doble clic para abrir en reproductor
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            {onAddChannel && visibleTiles.length < maxTiles && (
              <button
                type="button"
                className="ai-btn-primary"
                style={{ padding: "4px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                onClick={() => setShowAddPicker((v) => !v)}
              >
                <Plus size={14} />
                <span>Añadir directo</span>
              </button>
            )}
            <button className="modal-close-btn" onClick={onClose} title="Cerrar Vista Múltiple (Esc)">
              <X size={16} />
            </button>
          </div>

          {showAddPicker && onAddChannel && (
            <div
              style={{
                position: "absolute",
                top: "100%",
                right: "14px",
                marginTop: "6px",
                width: "310px",
                maxHeight: "360px",
                overflowY: "auto",
                background: "var(--bg-secondary)",
                border: "1px solid var(--border-strong)",
                borderRadius: "10px",
                padding: "10px",
                boxShadow: "0 16px 36px rgba(0,0,0,0.6)",
                zIndex: 30,
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ fontSize: "11.5px", fontWeight: 700, color: "var(--text-main)" }}>
                Canales seguidos en vivo
              </div>
              {(() => {
                const avail = liveChannels.filter(
                  (c) =>
                    c.is_live &&
                    c.platform !== "tiktok" &&
                    !tiles.some((t) => t.id === `${c.platform}:${c.name.toLowerCase()}`)
                );
                if (avail.length === 0) {
                  return (
                    <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      No hay otros canales seguidos transmitiendo ahora.
                    </div>
                  );
                }
                return avail.map((c) => (
                  <button
                    key={`${c.platform}-${c.name}`}
                    type="button"
                    className="profile-menu-item"
                    style={{ justifyContent: "space-between", padding: "6px 8px" }}
                    onClick={() => {
                      onAddChannel(c);
                      setShowAddPicker(false);
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{c.display_name}</span>
                    <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      {c.platform === "twitch" ? "Twitch" : "Kick"} • {(c.viewer_count || 0).toLocaleString()}
                    </span>
                  </button>
                ));
              })()}

              <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "8px", display: "flex", gap: "6px" }}>
                <select
                  className="platform-select"
                  style={{ padding: "4px 6px", fontSize: "11.5px" }}
                  value={customPlatform}
                  onChange={(e) => setCustomPlatform(e.target.value as "twitch" | "kick")}
                >
                  <option value="twitch">Twitch</option>
                  <option value="kick">Kick</option>
                </select>
                <input
                  type="text"
                  className="search-input"
                  style={{ flex: 1, padding: "4px 8px", fontSize: "12px", minWidth: 0 }}
                  placeholder="Nombre del canal..."
                  value={customChannel}
                  onChange={(e) => setCustomChannel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && customChannel.trim()) {
                      const ch = customChannel.trim();
                      onAddChannel({ name: ch, display_name: ch, platform: customPlatform });
                      setCustomChannel("");
                      setShowAddPicker(false);
                    }
                  }}
                />
                <button
                  type="button"
                  className="ai-btn-primary"
                  style={{ padding: "4px 9px", fontSize: "11.5px" }}
                  disabled={!customChannel.trim()}
                  onClick={() => {
                    const ch = customChannel.trim();
                    if (!ch) return;
                    onAddChannel({ name: ch, display_name: ch, platform: customPlatform });
                    setCustomChannel("");
                    setShowAddPicker(false);
                  }}
                >
                  +
                </button>
              </div>
            </div>
          )}
        </div>

        <div
          ref={gridRef}
          style={{
            flex: 1,
            minHeight: 0,
            padding: "10px",
            display: "grid",
            gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
            gap: "10px",
            background: "#05070b",
          }}
        >
          {visibleTiles.map((tile, idx) => {
            const isFocused = tile.id === focusedId;
            const spanFullRow = grid.layout === "1+2" && idx === 0;
            const tileUrl = selectMultiViewTileUrl(tile.qualities, isFocused);
            return (
              <div
                key={tile.id}
                className="multiview-tile"
                data-multiview-tile-id={tile.id}
                onClick={() => setFocusedId(tile.id)}
                onDoubleClick={() => onOpenInSinglePlayer(tile)}
                style={{
                  position: "relative",
                  borderRadius: "10px",
                  overflow: "hidden",
                  border: isFocused ? "2px solid var(--accent-theme, #9146ff)" : "1px solid var(--border-color)",
                  background: "#0b0e14",
                  gridColumn: spanFullRow ? "1 / -1" : undefined,
                  display: "flex",
                  flexDirection: "column",
                  minHeight: 0,
                }}
              >
                <div
                  className="multiview-tile-overlay"
                  style={{
                    position: "absolute",
                    top: "8px",
                    left: "8px",
                    right: "8px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "6px",
                    zIndex: 6,
                    pointerEvents: "none",
                  }}
                >
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "3px 8px",
                      borderRadius: "999px",
                      background: "rgba(10, 12, 18, 0.78)",
                      border: "1px solid rgba(255,255,255,0.14)",
                      color: "#f8fafc",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      pointerEvents: "auto",
                    }}
                  >
                    <span>[{idx + 1}]</span>
                    {isFocused ? <Volume2 size={12} color="#4ade80" /> : <VolumeX size={12} color="#94a3b8" />}
                    <span>{tile.entry.title}</span>
                  </div>
                  <div style={{ display: "inline-flex", gap: "4px", pointerEvents: "auto" }}>
                    <button
                      type="button"
                      className="modal-close-btn"
                      style={{ width: "24px", height: "24px", background: "rgba(10,12,18,0.78)" }}
                      title="Abrir en reproductor normal"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenInSinglePlayer(tile);
                      }}
                    >
                      <Maximize2 size={12} />
                    </button>
                    <button
                      type="button"
                      className="modal-close-btn"
                      style={{ width: "24px", height: "24px", background: "rgba(10,12,18,0.78)" }}
                      title="Quitar de Vista Múltiple"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveTile(tile.id);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>

                {tile.loading ? (
                  <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: "12px" }}>
                    Cargando {tile.entry.title}...
                  </div>
                ) : tile.error ? (
                  <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "#fbbf24", fontSize: "12px", padding: "12px", textAlign: "center" }}>
                    {tile.error}
                  </div>
                ) : (
                  <CustomVideoSurface
                    url={tileUrl}
                    isHls={tileUrl.includes(".m3u8")}
                    posterUrl={tile.entry.thumbnailUrl}
                    isLive
                    compact
                    enableGlobalKeyboard={false}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
