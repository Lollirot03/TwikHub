import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Bookmark,
  Camera,
  CornerUpLeft,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  MessageSquare,
  Play,
  RotateCcw,
  Scissors,
  X,
  ZoomIn,
} from "lucide-react";
import { StreamQuality } from "../types/twikhub";
import {
  CustomVideoControlHandle,
  CustomVideoMarker,
  CustomVideoSurface,
  SeekSpriteData,
  sortQualitiesDesc,
} from "./CustomVideoSurface";
import { VodChatPanel } from "./VodChatPanel";
import { formatSeconds } from "../utils/formatters";
import { pickAudioOnlyLevel } from "../utils/playerFeatures";

const PREFER_AUDIO_ONLY_KEY = "twikhub_player_prefer_audio_only";

function loadPreferAudioOnly(): boolean {
  try {
    return localStorage.getItem(PREFER_AUDIO_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

function savePreferAudioOnly(val: boolean) {
  try {
    localStorage.setItem(PREFER_AUDIO_ONLY_KEY, val ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}

interface PlayerSize {
  width: number;
  height: number;
}

function getSizeStorageKey(isMini: boolean, isVertical: boolean): string {
  return `twikhub_player_size_${isMini ? "mini" : "modal"}_${isVertical ? "v" : "h"}`;
}

function loadSavedPlayerSize(isMini: boolean, isVertical: boolean): PlayerSize | null {
  try {
    const raw = localStorage.getItem(getSizeStorageKey(isMini, isVertical));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.width === "number" &&
      typeof parsed.height === "number" &&
      parsed.width >= 240 &&
      parsed.height >= 200
    ) {
      return {
        width: Math.min(window.innerWidth - 24, parsed.width),
        height: Math.min(window.innerHeight - 24, parsed.height),
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function savePlayerSize(isMini: boolean, isVertical: boolean, size: PlayerSize | null) {
  try {
    const key = getSizeStorageKey(isMini, isVertical);
    if (!size) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(size));
    }
  } catch {
    // ignore storage errors
  }
}

export type NativeMediaKind = "local" | "stream" | "vod" | "clip" | "web";

export interface NativeMediaEntry {
  kind: NativeMediaKind;
  id: string;
  title: string;
  subtitle?: string;
  platform?: "twitch" | "kick" | "tiktok" | "web";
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
  dvrUrl?: string | null;
  initialTimeSeconds?: number;
  mode: "modal" | "theater" | "mini";
}

interface NativePlayerModalProps {
  player: NativePlayerState | null;
  downloadDir?: string;
  showToast?: (title: string, message: string, type?: "success" | "error" | "info") => void;
  onClose: () => void;
  onToggleMode: () => void;
  onToggleTheater: () => void;
  onSelectQuality: (url: string) => void;
  onNavigate?: (entry: NativeMediaEntry, index: number) => void;
  onOpenBrowserUrl: (url: string) => void;
  onDownload?: (entry: NativeMediaEntry) => void;
  onDownloadRange?: (entry: NativeMediaEntry, startSec: number, endSec: number) => void;
  onOpenFullVod?: (entry: NativeMediaEntry) => void;
  onReturnToClip?: () => void;
  onEditInStudio?: (path: string, range?: { start: number; end: number }) => void;
}

const SPEED_OPTIONS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const ZOOM_OPTIONS = [1, 1.5, 2, 3];

function loadBookmarks(entryId: string): CustomVideoMarker[] {
  try {
    const raw = localStorage.getItem(`twikhub_player_bookmarks_${entryId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveBookmarks(entryId: string, list: CustomVideoMarker[]) {
  try {
    if (list.length === 0) {
      localStorage.removeItem(`twikhub_player_bookmarks_${entryId}`);
    } else {
      localStorage.setItem(`twikhub_player_bookmarks_${entryId}`, JSON.stringify(list));
    }
  } catch {
    // ignore storage errors
  }
}

export type LocalPlaybackRoute = "direct" | "remux" | "transcode";

export function decideLocalPlaybackRoute(
  filePath: string,
  directAttemptFailed: boolean,
  currentRoute?: LocalPlaybackRoute
): LocalPlaybackRoute {
  const ext = filePath.split(".").pop()?.toLowerCase() || "";
  if (ext === "ts" || ext === "flv" || ext === "avi") {
    if (currentRoute === "remux" && directAttemptFailed) {
      return "transcode";
    }
    return "remux";
  }
  if (!directAttemptFailed && (!currentRoute || currentRoute === "direct")) {
    return "direct";
  }
  if (currentRoute === "direct" && directAttemptFailed) {
    return "remux";
  }
  return "transcode";
}

function appendSeekParam(baseUrl: string, seekSeconds: number): string {
  const clean = Math.max(0, Number(seekSeconds.toFixed(2)));
  if (clean <= 0.05) return baseUrl;
  const sep = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${sep}ss=${clean}`;
}

interface TransmuxInfoResult {
  url: string;
  duration_seconds: number;
  video_codec: string;
  audio_codec: string | null;
}

export function NativePlayerModal({
  player,
  downloadDir,
  showToast,
  onClose,
  onToggleMode,
  onToggleTheater,
  onSelectQuality,
  onNavigate,
  onOpenBrowserUrl,
  onDownload,
  onDownloadRange,
  onOpenFullVod,
  onReturnToClip,
  onEditInStudio,
}: NativePlayerModalProps) {
  const [speed, setSpeed] = useState<number>(1);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [miniPos, setMiniPos] = useState<{ left: number; top: number } | null>(null);
  const [videoDims, setVideoDims] = useState<{ width: number; height: number } | null>(null);
  const [layoutOverride, setLayoutOverride] = useState<"auto" | "vertical" | "wide">("auto");
  const [customSize, setCustomSize] = useState<PlayerSize | null>(null);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [markStart, setMarkStart] = useState<number | null>(null);
  const [markEnd, setMarkEnd] = useState<number | null>(null);
  const [bookmarks, setBookmarks] = useState<CustomVideoMarker[]>([]);
  const [frameAspect, setFrameAspect] = useState<"original" | "16:9" | "9:16">("16:9");
  const [grabbingFrame, setGrabbingFrame] = useState<boolean>(false);
  const [showVodChat, setShowVodChat] = useState<boolean>(false);
  const [transmuxUrl, setTransmuxUrl] = useState<string | null>(null);
  const [transmuxBaseUrl, setTransmuxBaseUrl] = useState<string | null>(null);
  const [transmuxDuration, setTransmuxDuration] = useState<number>(0);
  const [transmuxSeekOffset, setTransmuxSeekOffset] = useState<number>(0);
  const [transmuxMode, setTransmuxMode] = useState<"none" | "remux" | "transcode">("none");
  const [transmuxLoading, setTransmuxLoading] = useState<boolean>(false);
  const [seekSprite, setSeekSprite] = useState<SeekSpriteData | null>(null);
  const transmuxSeekTimerRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const playerControlRef = useRef<CustomVideoControlHandle | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setStreamError(null);
    setVideoDims(null);
    setLayoutOverride("auto");
    setZoomLevel(1);
    setMarkStart(null);
    setMarkEnd(null);
    setCurrentTime(0);
    setDuration(0);
    setTransmuxUrl(null);
    setTransmuxBaseUrl(null);
    setTransmuxDuration(0);
    setTransmuxSeekOffset(0);
    setTransmuxMode("none");
    setTransmuxLoading(false);
    if (transmuxSeekTimerRef.current) {
      window.clearTimeout(transmuxSeekTimerRef.current);
      transmuxSeekTimerRef.current = null;
    }
    setBookmarks(player?.entry.id ? loadBookmarks(player.entry.id) : []);

    const localPath = player?.entry.kind === "local" ? player.entry.localPath : undefined;
    setSeekSprite(null);
    let spriteCancelled = false;
    let transmuxCancelled = false;

    if (localPath && decideLocalPlaybackRoute(localPath, false) === "remux") {
      setTransmuxLoading(true);
      invoke<TransmuxInfoResult>("get_local_transmux_info", { path: localPath, forceTranscode: false })
        .then((info) => {
          if (!transmuxCancelled) {
            setTransmuxBaseUrl(info.url);
            setTransmuxUrl(info.url);
            setTransmuxDuration(info.duration_seconds || 0);
            setTransmuxMode("remux");
          }
        })
        .catch(() => {
          // Fall back to direct asset URL if transmux registration fails
        })
        .finally(() => {
          if (!transmuxCancelled) setTransmuxLoading(false);
        });
    }

    if (localPath) {
      invoke<SeekSpriteData>("generate_seek_sprite", { path: localPath })
        .then((sprite) => {
          if (!spriteCancelled) setSeekSprite(sprite);
        })
        .catch(() => {});
    }

    return () => {
      transmuxCancelled = true;
      spriteCancelled = true;
    };
  }, [player?.entry.id, player?.entry.localPath, player?.selectedQualityUrl]);

  useEffect(() => {
    return () => {
      if (transmuxSeekTimerRef.current) {
        window.clearTimeout(transmuxSeekTimerRef.current);
      }
    };
  }, []);

  const handleTransmuxSeek = useCallback(
    (targetSeconds: number) => {
      if (!transmuxBaseUrl) return;
      const clamped =
        transmuxDuration > 0
          ? Math.max(0, Math.min(transmuxDuration - 0.5, targetSeconds))
          : Math.max(0, targetSeconds);
      if (transmuxSeekTimerRef.current) {
        window.clearTimeout(transmuxSeekTimerRef.current);
      }
      transmuxSeekTimerRef.current = window.setTimeout(() => {
        setTransmuxSeekOffset(clamped);
        setTransmuxUrl(appendSeekParam(transmuxBaseUrl, clamped));
      }, 250);
    },
    [transmuxBaseUrl, transmuxDuration]
  );

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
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

  const isMini = player?.mode === "mini";
  const isTheater = player?.mode === "theater";

  useEffect(() => {
    if (!player || isMini) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.fullscreenElement) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [Boolean(player), isMini, onClose]);
  const isAutoVertical = videoDims
    ? videoDims.height > videoDims.width
    : player?.entry.platform === "tiktok";
  const isVertical =
    layoutOverride === "vertical"
      ? true
      : layoutOverride === "wide"
      ? false
      : isAutoVertical;

  useEffect(() => {
    if (!player || isTheater) {
      setCustomSize(null);
      return;
    }
    setCustomSize(loadSavedPlayerSize(Boolean(isMini), isVertical));
  }, [Boolean(player), Boolean(isMini), Boolean(isTheater), isVertical]);

  const handleVideoDimensions = useCallback((w: number, h: number) => {
    setVideoDims((prev) => (prev && prev.width === w && prev.height === h ? prev : { width: w, height: h }));
  }, []);

  const handleResizeStart = (e: React.MouseEvent<HTMLDivElement>, edges: "r" | "b" | "br") => {
    if (!dialogRef.current || isTheater) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = dialogRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const initW = rect.width;
    const initH = rect.height;
    const minW = isMini ? 240 : 340;
    const minH = isMini ? 200 : 300;
    const maxW = Math.max(minW, window.innerWidth - 20);
    const maxH = Math.max(minH, window.innerHeight - 20);
    let latestSize: PlayerSize = { width: Math.round(initW), height: Math.round(initH) };

    resizeCleanupRef.current?.();
    const onMove = (ev: MouseEvent) => {
      const nextW =
        edges === "r" || edges === "br"
          ? Math.round(Math.max(minW, Math.min(maxW, initW + (ev.clientX - startX))))
          : Math.round(initW);
      const nextH =
        edges === "b" || edges === "br"
          ? Math.round(Math.max(minH, Math.min(maxH, initH + (ev.clientY - startY))))
          : Math.round(initH);
      latestSize = { width: nextW, height: nextH };
      setCustomSize(latestSize);
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      resizeCleanupRef.current = null;
      savePlayerSize(Boolean(isMini), isVertical, latestSize);
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  const resetCustomSize = () => {
    setCustomSize(null);
    savePlayerSize(Boolean(isMini), isVertical, null);
  };

  const handleTimeUpdateSeconds = useCallback((t: number, d: number) => {
    setCurrentTime(t);
    if (d > 0) setDuration(d);
  }, []);

  const addBookmarkAtCurrent = useCallback(() => {
    if (!player?.entry.id) return;
    const t = playerControlRef.current?.getCurrentTime() ?? currentTime;
    const next: CustomVideoMarker = {
      id: `bm_${Date.now()}`,
      time: t,
      label: `Marca ${formatSeconds(t)}`,
    };
    setBookmarks((prev) => {
      const updated = [...prev, next].sort((a, b) => a.time - b.time);
      saveBookmarks(player.entry.id, updated);
      return updated;
    });
    showToast?.("Marcador guardado", `Punto marcado en ${formatSeconds(t)}`, "info");
  }, [player?.entry.id, currentTime, showToast]);

  const removeBookmark = useCallback(
    (id: string) => {
      if (!player?.entry.id) return;
      setBookmarks((prev) => {
        const updated = prev.filter((b) => b.id !== id);
        saveBookmarks(player.entry.id, updated);
        return updated;
      });
    },
    [player?.entry.id]
  );

  const handleGrabSharpFrame = useCallback(async () => {
    if (!player || grabbingFrame) return;
    const ts = playerControlRef.current?.getCurrentTime() ?? currentTime;
    setGrabbingFrame(true);
    try {
      if (player.entry.kind === "local" && player.entry.localPath) {
        const outPath = await invoke<string>("capture_sharp_thumbnail_png", {
          inputPath: player.entry.localPath,
          timestampSec: ts,
          aspectMode: frameAspect,
          outputDir: downloadDir || null,
        });
        showToast?.("Miniatura nítida guardada", outPath, "success");
      } else {
        const dataUrl = playerControlRef.current?.captureCanvasPng(frameAspect);
        if (!dataUrl) {
          throw new Error("No se pudo capturar el fotograma desde el stream actual.");
        }
        const outDir = downloadDir || "C:\\Downloads";
        const stem = `${player.entry.id || "frame"}_${Math.round(ts)}s_${frameAspect.replace(":", "x")}`;
        const outPath = await invoke<string>("save_base64_png_frame", {
          base64Data: dataUrl,
          fileStem: stem,
          outputDir: outDir,
        });
        showToast?.("Fotograma guardado", outPath, "success");
      }
    } catch (e) {
      showToast?.("Error al capturar miniatura", String(e), "error");
    } finally {
      setGrabbingFrame(false);
    }
  }, [player, grabbingFrame, currentTime, frameAspect, downloadDir, showToast]);

  const handleShortcutAction = useCallback(
    (action: "mark_in" | "mark_out" | "bookmark" | "grab_frame") => {
      const t = playerControlRef.current?.getCurrentTime() ?? currentTime;
      if (action === "mark_in") {
        setMarkStart(t);
        showToast?.("Inicio marcado ([)", formatSeconds(t), "info");
      } else if (action === "mark_out") {
        setMarkEnd(t);
        showToast?.("Fin marcado (])", formatSeconds(t), "info");
      } else if (action === "bookmark") {
        addBookmarkAtCurrent();
      } else if (action === "grab_frame") {
        handleGrabSharpFrame();
      }
    },
    [currentTime, showToast, addBookmarkAtCurrent, handleGrabSharpFrame]
  );

  const audioOnlyQuality = player ? pickAudioOnlyLevel(player.qualities) : null;
  const isAudioOnly = Boolean(
    audioOnlyQuality && (player?.selectedQualityUrl || player?.videoUrl) === audioOnlyQuality.url
  );
  const appliedAudioPrefForEntryRef = useRef<string | null>(null);

  useEffect(() => {
    if (!player || !audioOnlyQuality || player.loading) return;
    if (appliedAudioPrefForEntryRef.current === player.entry.id) return;
    appliedAudioPrefForEntryRef.current = player.entry.id;
    if (loadPreferAudioOnly() && player.selectedQualityUrl !== audioOnlyQuality.url) {
      onSelectQuality(audioOnlyQuality.url);
    }
  }, [player?.entry.id, player?.loading, player?.selectedQualityUrl, audioOnlyQuality, onSelectQuality]);

  if (!player) return null;

  const isTwitchVod = player.entry.kind === "vod" && player.entry.platform === "twitch";
  const effectiveRangeStart = markStart !== null && markEnd !== null ? Math.min(markStart, markEnd) : markStart;
  const effectiveRangeEnd = markStart !== null && markEnd !== null ? Math.max(markStart, markEnd) : markEnd;
  const hasValidRange =
    effectiveRangeStart !== null && effectiveRangeEnd !== null && effectiveRangeEnd > effectiveRangeStart + 0.5;

  const sortedQualities = sortQualitiesDesc(player.qualities);
  const rawActiveUrl = !player.loading && !player.error ? player.selectedQualityUrl || player.videoUrl : null;
  const activeUrl = transmuxUrl || rawActiveUrl;
  const items = player.items || [];
  const curIdx = player.index ?? -1;
  const hasPrev = items.length > 1 && curIdx > 0;
  const hasNext = items.length > 1 && curIdx >= 0 && curIdx < items.length - 1;
  const effectiveError = player.error || streamError;

  const backdropClass = isMini ? "native-player-mini-backdrop" : "video-preview-modal-backdrop";
  const dialogClass = isMini
    ? `native-player-mini-dialog${isVertical ? " is-vertical" : ""}${customSize ? " is-custom-resized" : ""}`
    : `video-preview-modal-dialog${isTheater ? " is-theater" : ""}${isVertical && !isTheater ? " is-vertical" : ""}${customSize && !isTheater ? " is-custom-resized" : ""}`;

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
      <div
        ref={dialogRef}
        className={dialogClass}
        style={
          customSize && !isTheater
            ? {
                width: `${customSize.width}px`,
                maxWidth: "98vw",
                height: `${customSize.height}px`,
                maxHeight: "96vh",
              }
            : undefined
        }
        onClick={(e) => e.stopPropagation()}
      >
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
                  fontSize: "12px",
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
            {!isMini && transmuxMode !== "none" && (
              <span
                style={{
                  fontSize: "11px",
                  color: "#38bdf8",
                  background: "rgba(56, 189, 248, 0.12)",
                  border: "1px solid rgba(56, 189, 248, 0.35)",
                  padding: "2px 6px",
                  borderRadius: "4px",
                  flexShrink: 0,
                  fontWeight: 600,
                }}
                title={
                  transmuxMode === "transcode"
                    ? "Reproducción compatible FFmpeg (10-bit/HEVC → H.264)"
                    : "Remux instantáneo FFmpeg sin pérdida"
                }
              >
                {transmuxMode === "transcode" ? "⚡ FFmpeg Compat" : "⚡ Remux FFmpeg"}
              </span>
            )}
            {!isMini && videoDims && videoDims.width > 0 && videoDims.height > 0 && (
              <span
                style={{
                  fontSize: "11px",
                  fontFamily: "var(--font-mono, monospace)",
                  color: "#94a3b8",
                  background: "rgba(255, 255, 255, 0.06)",
                  border: "1px solid rgba(255, 255, 255, 0.1)",
                  padding: "2px 6px",
                  borderRadius: "4px",
                  flexShrink: 0,
                }}
                title="Resolución activa del vídeo"
              >
                {videoDims.width}×{videoDims.height}
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
            {sortedQualities.length > 1 && (
              <select
                className="platform-select"
                style={{ padding: "3px 7px", fontSize: "12px", maxWidth: isMini ? "105px" : undefined }}
                value={player.selectedQualityUrl}
                onChange={(e) => {
                  const nextUrl = e.target.value;
                  setStreamError(null);
                  if (audioOnlyQuality) {
                    savePreferAudioOnly(nextUrl === audioOnlyQuality.url);
                  }
                  onSelectQuality(nextUrl);
                }}
                title="Calidad de reproducción"
              >
                {sortedQualities.map((q, qIdx) => {
                  const isAudioLvl = audioOnlyQuality && q.url === audioOnlyQuality.url;
                  return (
                    <option key={`${q.name}_${qIdx}`} value={q.url}>
                      {isAudioLvl ? "🎧 Solo audio" : q.name || q.resolution}
                    </option>
                  );
                })}
              </select>
            )}

            {!isMini && (
              <select
                className="platform-select"
                style={{ padding: "3px 6px", fontSize: "12px" }}
                value={speed}
                onChange={(e) => setSpeed(parseFloat(e.target.value) || 1)}
                title="Velocidad de reproducción"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    Vel: {sp}x
                  </option>
                ))}
              </select>
            )}

            {!isMini && (
              <select
                className="platform-select"
                style={{ padding: "3px 6px", fontSize: "12px" }}
                value={zoomLevel}
                onChange={(e) => setZoomLevel(parseFloat(e.target.value) || 1)}
                title="Zoom del reproductor (arrastra el vídeo para mover)"
              >
                {ZOOM_OPTIONS.map((z) => (
                  <option key={z} value={z}>
                    Zoom: {z}x
                  </option>
                ))}
              </select>
            )}

            {!isMini && isTwitchVod && (
              <button
                type="button"
                className={`tool-action-btn ${showVodChat ? "active" : ""}`}
                style={{ padding: "3px 8px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                onClick={() => setShowVodChat((p) => !p)}
                title="Mostrar / ocultar chat sincronizado del VOD"
              >
                <MessageSquare size={13} />
                <span>Chat</span>
              </button>
            )}

            {!isMini && !isTheater && (
              <button
                type="button"
                className={`tool-action-btn ${isVertical ? "active" : ""}`}
                style={{ padding: "3px 8px", fontSize: "12px" }}
                onClick={() => setLayoutOverride(isVertical ? "wide" : "vertical")}
                title={
                  isVertical
                    ? "Cambiar a vista panorámica ancha"
                    : "Cambiar a vista vertical (9:16)"
                }
              >
                {isVertical ? "📱 Vertical" : "▭ Panorámico"}
              </button>
            )}

            {!isTheater && customSize && (
              <button
                type="button"
                className="tool-action-btn"
                style={{ padding: "3px 7px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                onClick={resetCustomSize}
                title="Restaurar tamaño automático del reproductor"
              >
                <RotateCcw size={12} />
              </button>
            )}

            {!isMini && (
              <button
                type="button"
                className={`tool-action-btn ${isTheater ? "active" : ""}`}
                style={{ padding: "3px 8px", fontSize: "12px" }}
                onClick={onToggleTheater}
                title={isTheater ? "Tamaño normal" : "Modo Teatro (expandir dentro de TwikHub)"}
              >
                ▭ Teatro
              </button>
            )}

            <button
              type="button"
              className="tool-action-btn"
              style={{ padding: "3px 8px", fontSize: "12px" }}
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

        {/* Pro Tools Strip: Range Marking, Bookmarks & Sharp Frame Grabber */}
        {!isMini && player.entry.kind !== "stream" && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "6px 12px",
              background: "var(--bg-secondary)",
              borderBottom: "1px solid var(--border-color)",
              flexWrap: "wrap",
              fontSize: "12px",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="tool-action-btn"
                style={{ padding: "3px 8px", fontSize: "12px" }}
                onClick={() => handleShortcutAction("mark_in")}
                title="Marcar inicio de tramo (tecla [)"
              >
                [ Inicio{markStart !== null ? `: ${formatSeconds(markStart)}` : ""}
              </button>
              <button
                type="button"
                className="tool-action-btn"
                style={{ padding: "3px 8px", fontSize: "12px" }}
                onClick={() => handleShortcutAction("mark_out")}
                title="Marcar fin de tramo (tecla ])"
              >
                ] Fin{markEnd !== null ? `: ${formatSeconds(markEnd)}` : ""}
              </button>
              {(markStart !== null || markEnd !== null) && (
                <button
                  type="button"
                  className="tool-action-btn"
                  style={{ padding: "3px 6px", fontSize: "12px" }}
                  onClick={() => {
                    setMarkStart(null);
                    setMarkEnd(null);
                  }}
                  title="Limpiar marcas de tramo"
                >
                  <X size={12} />
                </button>
              )}

              {hasValidRange && player.entry.kind === "local" && player.entry.localPath && onEditInStudio && (
                <button
                  type="button"
                  className="ai-btn-primary"
                  style={{ padding: "3px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                  onClick={() => {
                    onEditInStudio(player.entry.localPath!, {
                      start: effectiveRangeStart!,
                      end: effectiveRangeEnd!,
                    });
                    onClose();
                  }}
                >
                  <Scissors size={12} />
                  <span>Enviar tramo a Estudio</span>
                </button>
              )}

              {hasValidRange && player.entry.kind !== "local" && onDownloadRange && (
                <button
                  type="button"
                  className="ai-btn-primary"
                  style={{ padding: "3px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                  onClick={() => onDownloadRange(player.entry, effectiveRangeStart!, effectiveRangeEnd!)}
                >
                  <Download size={12} />
                  <span>Recortar VOD ({formatSeconds(effectiveRangeEnd! - effectiveRangeStart!)})</span>
                </button>
              )}

              <button
                type="button"
                className="tool-action-btn"
                style={{ padding: "3px 8px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                onClick={addBookmarkAtCurrent}
                title="Añadir marcador rápido en este instante (tecla B)"
              >
                <Bookmark size={12} />
                <span>Marcador</span>
              </button>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              {zoomLevel > 1 && (
                <span style={{ color: "var(--accent-theme)", display: "inline-flex", alignItems: "center", gap: "3px" }}>
                  <ZoomIn size={12} />
                  <span>{zoomLevel}x</span>
                </span>
              )}
              <select
                className="platform-select"
                style={{ padding: "3px 6px", fontSize: "12px" }}
                value={frameAspect}
                onChange={(e) => setFrameAspect(e.target.value as "original" | "16:9" | "9:16")}
                title="Relación de aspecto para la miniatura"
              >
                <option value="16:9">16:9</option>
                <option value="9:16">9:16</option>
                <option value="original">Original</option>
              </select>
              <button
                type="button"
                className="tool-action-btn"
                style={{ padding: "3px 9px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                disabled={grabbingFrame}
                onClick={handleGrabSharpFrame}
                title="Extraer miniatura PNG más nítida alrededor de este frame (tecla G)"
              >
                <Camera size={13} />
                <span>{grabbingFrame ? "Capturando..." : "Miniatura PNG"}</span>
              </button>
            </div>
          </div>
        )}

        {!isMini && bookmarks.length > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "4px 12px",
              background: "var(--bg-primary)",
              borderBottom: "1px solid var(--border-color)",
              overflowX: "auto",
              fontSize: "12px",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <span style={{ color: "var(--text-tertiary)", whiteSpace: "nowrap" }}>Marcas:</span>
            {bookmarks.map((bm) => (
              <div
                key={bm.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  background: "var(--bg-card)",
                  border: "1px solid var(--border-color)",
                  borderRadius: "999px",
                  padding: "2px 8px",
                }}
              >
                <button
                  type="button"
                  onClick={() => playerControlRef.current?.seekTo(bm.time)}
                  style={{ background: "none", border: "none", color: "#fbbf24", cursor: "pointer", padding: 0, fontSize: "12px", fontWeight: 600 }}
                  title="Saltar a este marcador"
                >
                  {formatSeconds(bm.time)}
                </button>
                <button
                  type="button"
                  onClick={() => removeBookmark(bm.id)}
                  style={{ background: "none", border: "none", color: "var(--text-tertiary)", cursor: "pointer", padding: 0, display: "inline-flex" }}
                  title="Eliminar marcador"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="video-preview-body" style={{ display: "flex", flexDirection: "row", minHeight: 0 }}>
          <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", justifyContent: "center", position: "relative", height: "100%" }}>
          {player.loading || transmuxLoading ? (
            <div style={{ textAlign: "center", padding: isMini ? "20px" : "40px", color: "var(--text-muted)" }}>
              <div className="clips-spinner" style={{ marginBottom: "10px" }}></div>
              <div style={{ fontSize: "12.5px" }}>
                {transmuxLoading ? "Preparando stream FFmpeg..." : "Cargando stream nativo..."}
              </div>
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
              <div style={{ display: "flex", gap: "8px", justifyContent: "center", flexWrap: "wrap" }}>
                {player.entry.kind === "local" && player.entry.localPath && (
                  <button
                    type="button"
                    className="ai-btn-primary"
                    style={{ padding: "7px 14px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                    onClick={() => invoke("open_media_file", { path: player.entry.localPath }).catch(console.warn)}
                  >
                    <Play size={13} />
                    <span>Abrir en Reproductor Externo</span>
                  </button>
                )}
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
            </div>
          ) : (
            <CustomVideoSurface
              url={activeUrl}
              isHls={player.isHls}
              posterUrl={player.entry.thumbnailUrl}
              playbackRate={speed}
              initialTimeSeconds={player.initialTimeSeconds}
              isLive={player.entry.kind === "stream"}
              isDvrLive={player.entry.kind === "stream" && Boolean(player.dvrUrl && activeUrl === player.dvrUrl)}
              compact={isMini}
              enableGlobalKeyboard={!isMini}
              zoomLevel={zoomLevel}
              markers={bookmarks}
              markRange={{ start: markStart, end: markEnd }}
              knownDurationSeconds={transmuxMode !== "none" ? transmuxDuration : undefined}
              transmuxSeekOffsetSeconds={transmuxMode !== "none" ? transmuxSeekOffset : 0}
              onTransmuxSeek={transmuxMode !== "none" ? handleTransmuxSeek : undefined}
              isAudioOnly={isAudioOnly}
              audioOnlyPosterUrl={player.entry.thumbnailUrl}
              audioOnlyTitle={player.entry.title}
              seekSprite={
                player.entry.kind === "local" && (transmuxMode === "none" || transmuxDuration > 0)
                  ? seekSprite
                  : null
              }
              onPipError={(msg) => showToast?.("Picture-in-Picture", msg, "info")}
              playerControlRef={playerControlRef}
              onTimeUpdateSeconds={handleTimeUpdateSeconds}
              onShortcutAction={handleShortcutAction}
              onError={(msg) => {
                if (
                  player.entry.kind === "local" &&
                  player.entry.localPath &&
                  transmuxMode !== "transcode"
                ) {
                  const curRoute: LocalPlaybackRoute = transmuxMode === "none" ? "direct" : transmuxMode;
                  const nextRoute = decideLocalPlaybackRoute(player.entry.localPath, true, curRoute);
                  const forceTc = nextRoute === "transcode";
                  setTransmuxLoading(true);
                  invoke<TransmuxInfoResult>("get_local_transmux_info", {
                    path: player.entry.localPath,
                    forceTranscode: forceTc,
                  })
                    .then((info) => {
                      setStreamError(null);
                      setTransmuxBaseUrl(info.url);
                      setTransmuxUrl(appendSeekParam(info.url, transmuxSeekOffset));
                      setTransmuxDuration(info.duration_seconds || 0);
                      setTransmuxMode(nextRoute === "transcode" ? "transcode" : "remux");
                    })
                    .catch(() => setStreamError(msg))
                    .finally(() => setTransmuxLoading(false));
                  return;
                }
                setStreamError(msg);
              }}
              onVideoDimensions={handleVideoDimensions}
            />
          )}
          </div>
          {!isMini && isTwitchVod && showVodChat && (
            <VodChatPanel
              vodId={player.entry.id}
              currentTime={currentTime}
              duration={duration}
              onSeekTo={(sec) => playerControlRef.current?.seekTo(sec)}
              onClose={() => setShowVodChat(false)}
            />
          )}
        </div>

        {!isMini && (
          <div className="video-preview-footer" style={{ flexWrap: "wrap", gap: "8px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, maxWidth: "52%" }}>
              {items.length > 1 && onNavigate && (
                <>
                  <span style={{ fontSize: "12px", whiteSpace: "nowrap" }}>
                    {curIdx + 1} / {items.length}
                  </span>
                  <button
                    type="button"
                    className="ai-btn-secondary"
                    style={{ padding: "4px 9px", fontSize: "12px" }}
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
                    style={{ padding: "4px 9px", fontSize: "12px" }}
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
                  fontSize: "12px",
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

        {!isTheater && (
          <>
            <div
              className="player-resize-handle-r"
              onMouseDown={(e) => handleResizeStart(e, "r")}
              onDoubleClick={resetCustomSize}
              title="Arrastra para ajustar ancho (doble clic para restaurar)"
            />
            <div
              className="player-resize-handle-b"
              onMouseDown={(e) => handleResizeStart(e, "b")}
              onDoubleClick={resetCustomSize}
              title="Arrastra para ajustar alto (doble clic para restaurar)"
            />
            <div
              className="player-resize-handle-br"
              onMouseDown={(e) => handleResizeStart(e, "br")}
              onDoubleClick={resetCustomSize}
              title="Arrastra para redimensionar libremente (doble clic para restaurar)"
            />
          </>
        )}
      </div>
    </div>
  );
}
