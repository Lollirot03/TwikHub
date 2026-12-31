import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  SkipBack,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useHlsVideo } from "../hooks/useHlsVideo";
import { formatSeconds } from "../utils/formatters";
import { StreamQuality } from "../types/twikhub";
import { shouldShowPipButton } from "../utils/playerFeatures";

const VOLUME_STORAGE_KEY = "twikhub_player_volume";
const MUTED_STORAGE_KEY = "twikhub_player_muted";
const VOLUME_SYNC_EVENT = "twikhub-player-volume-sync";

function loadStoredVolume(): { volume: number; muted: boolean } {
  try {
    const rawV = localStorage.getItem(VOLUME_STORAGE_KEY);
    const rawM = localStorage.getItem(MUTED_STORAGE_KEY);
    const parsedV = rawV !== null ? parseFloat(rawV) : 0.85;
    return {
      volume: Number.isFinite(parsedV) ? Math.max(0, Math.min(1, parsedV)) : 0.85,
      muted: rawM === "true",
    };
  } catch {
    return { volume: 0.85, muted: false };
  }
}

function saveStoredVolume(volume: number, muted: boolean) {
  try {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(volume));
    localStorage.setItem(MUTED_STORAGE_KEY, String(muted));
    window.dispatchEvent(new CustomEvent(VOLUME_SYNC_EVENT, { detail: { volume, muted } }));
  } catch {
    // ignore storage errors
  }
}

export function sortQualitiesDesc(qualities: StreamQuality[]): StreamQuality[] {
  const score = (q: StreamQuality): number => {
    const isAudioOnly =
      q.name.toLowerCase().includes("audio") && !q.resolution.includes("x");
    if (isAudioOnly) return -1;
    let h = 0;
    const match = q.resolution.match(/(\d+)x(\d+)/);
    if (match) {
      h = parseInt(match[2], 10) || 0;
    } else {
      const pMatch = (q.name || q.resolution).match(/(\d{3,4})p/i);
      if (pMatch) h = parseInt(pMatch[1], 10) || 0;
    }
    const isSource = q.name.toLowerCase().includes("source") || q.resolution.toLowerCase().includes("original") ? 1 : 0;
    return h * 1_000_000 + isSource * 500_000 + (q.fps || 30) * 1_000 + Math.min(999, Math.round((q.bandwidth || 0) / 10000));
  };
  return [...qualities].sort((a, b) => score(b) - score(a));
}

export function pickBestQualityUrl(qualities: StreamQuality[]): string {
  const sorted = sortQualitiesDesc(qualities);
  return sorted[0]?.url || qualities[0]?.url || "";
}

export interface CustomVideoMarker {
  id: string;
  time: number;
  label?: string;
}

export interface CustomVideoControlHandle {
  seekTo: (seconds: number) => void;
  stepFrame: (delta: -1 | 1) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  captureCanvasPng: (aspectMode: "original" | "16:9" | "9:16") => string | null;
}

export function mapTransmuxTime(seekOffsetSec: number, videoCurrentTime: number): number {
  const off = Number.isFinite(seekOffsetSec) ? seekOffsetSec : 0;
  const cur = Number.isFinite(videoCurrentTime) ? videoCurrentTime : 0;
  return Math.max(0, off + cur);
}

export interface SeekSpriteData {
  data_url: string;
  cols: number;
  rows: number;
  thumb_w: number;
  thumb_h: number;
  interval_sec: number;
}

interface CustomVideoSurfaceProps {
  url: string | null;
  isHls: boolean;
  posterUrl?: string;
  playbackRate?: number;
  initialTimeSeconds?: number;
  isLive?: boolean;
  isDvrLive?: boolean;
  compact?: boolean;
  enableGlobalKeyboard?: boolean;
  zoomLevel?: number;
  markers?: CustomVideoMarker[];
  markRange?: { start: number | null; end: number | null };
  knownDurationSeconds?: number;
  transmuxSeekOffsetSeconds?: number;
  onTransmuxSeek?: (targetSeconds: number) => void;
  isAudioOnly?: boolean;
  audioOnlyPosterUrl?: string;
  audioOnlyTitle?: string;
  seekSprite?: SeekSpriteData | null;
  onPipError?: (msg: string) => void;
  playerControlRef?: React.MutableRefObject<CustomVideoControlHandle | null>;
  onTimeUpdateSeconds?: (currentTime: number, duration: number) => void;
  onShortcutAction?: (action: "mark_in" | "mark_out" | "bookmark" | "grab_frame") => void;
  onError?: (msg: string) => void;
  onVideoDimensions?: (width: number, height: number) => void;
}

function formatLagCompact(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `-${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `-${m}m ${remS}s` : `-${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `-${h}h ${remM}m` : `-${h}h`;
}

export function CustomVideoSurface({
  url,
  isHls,
  posterUrl,
  playbackRate = 1,
  initialTimeSeconds,
  isLive = false,
  isDvrLive = false,
  compact = false,
  enableGlobalKeyboard = false,
  zoomLevel = 1,
  markers,
  markRange,
  knownDurationSeconds,
  transmuxSeekOffsetSeconds = 0,
  onTransmuxSeek,
  isAudioOnly = false,
  audioOnlyPosterUrl,
  audioOnlyTitle,
  seekSprite,
  onPipError,
  playerControlRef,
  onTimeUpdateSeconds,
  onShortcutAction,
  onError,
  onVideoDimensions,
}: CustomVideoSurfaceProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const osdTimerRef = useRef<number | null>(null);
  const hideBarTimerRef = useRef<number | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const appliedInitialSeekRef = useRef<boolean>(false);
  const panCleanupRef = useRef<(() => void) | null>(null);
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const isPanningRef = useRef<boolean>(false);

  const [volume, setVolume] = useState<number>(() => loadStoredVolume().volume);
  const [muted, setMuted] = useState<boolean>(() => loadStoredVolume().muted);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [seekStart, setSeekStart] = useState<number>(0);
  const [seekEnd, setSeekEnd] = useState<number>(0);
  const [bufferedEnd, setBufferedEnd] = useState<number>(0);
  const [controlsVisible, setControlsVisible] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isPipActive, setIsPipActive] = useState<boolean>(false);
  const [isDraggingVol, setIsDraggingVol] = useState<boolean>(false);
  const [isScrubbing, setIsScrubbing] = useState<boolean>(false);
  const [hoverInfo, setHoverInfo] = useState<{ pct: number; time: number } | null>(null);

  useEffect(() => {
    if (!isDraggingVol) return;
    const stopDragging = () => setIsDraggingVol(false);
    window.addEventListener("mouseup", stopDragging);
    window.addEventListener("touchend", stopDragging);
    return () => {
      window.removeEventListener("mouseup", stopDragging);
      window.removeEventListener("touchend", stopDragging);
    };
  }, [isDraggingVol]);
  const [osd, setOsd] = useState<{ icon: string; text: string; key: number } | null>(null);

  useEffect(() => {
    appliedInitialSeekRef.current = false;
  }, [initialTimeSeconds]);

  useEffect(() => {
    if (!url) {
      appliedInitialSeekRef.current = false;
      setIsBuffering(false);
      setCurrentTime(0);
      setDuration(0);
      setSeekStart(0);
      setSeekEnd(0);
      setBufferedEnd(0);
    } else {
      setIsBuffering(true);
    }
  }, [url]);

  useHlsVideo({
    videoRef,
    url,
    isHls,
    isLive,
    isDvrLive,
    playbackRate,
    onError,
  });

  const syncTimelineMetrics = useCallback(
    (v: HTMLVideoElement) => {
      const isTransmuxMode = Boolean(onTransmuxSeek);
      const absTime = isTransmuxMode
        ? mapTransmuxTime(transmuxSeekOffsetSeconds, v.currentTime)
        : v.currentTime;
      setCurrentTime(absTime);
      const rawDur = Number.isFinite(v.duration) ? v.duration : 0;
      const dur = isTransmuxMode && knownDurationSeconds && knownDurationSeconds > 0
        ? knownDurationSeconds
        : rawDur;
      if (dur > 0) setDuration(dur);
      onTimeUpdateSeconds?.(absTime, dur);
      if (isTransmuxMode && dur > 0) {
        setSeekStart(0);
        setSeekEnd(dur);
      } else if (v.seekable && v.seekable.length > 0) {
        const sStart = v.seekable.start(0);
        const sEnd = v.seekable.end(v.seekable.length - 1);
        setSeekStart(sStart);
        setSeekEnd(Math.max(sEnd, dur));
      } else {
        setSeekStart(0);
        setSeekEnd(dur);
      }
      if (v.buffered && v.buffered.length > 0) {
        const bufEnd = v.buffered.end(v.buffered.length - 1);
        setBufferedEnd(isTransmuxMode ? mapTransmuxTime(transmuxSeekOffsetSeconds, bufEnd) : bufEnd);
      }
    },
    [onTimeUpdateSeconds, onTransmuxSeek, transmuxSeekOffsetSeconds, knownDurationSeconds]
  );

  useEffect(() => {
    if (zoomLevel <= 1) {
      setPanOffset({ x: 0, y: 0 });
    }
  }, [zoomLevel, url]);

  useEffect(() => {
    if (!isLive || !url) return;
    const timer = window.setInterval(() => {
      const v = videoRef.current;
      if (v) syncTimelineMetrics(v);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isLive, url, syncTimelineMetrics]);

  const flashOsd = useCallback((icon: string, text: string) => {
    setOsd({ icon, text, key: Date.now() });
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => setOsd(null), 900);
  }, []);

  const showControlsTemporarily = useCallback(() => {
    setControlsVisible(true);
    if (hideBarTimerRef.current) window.clearTimeout(hideBarTimerRef.current);
    hideBarTimerRef.current = window.setTimeout(() => {
      const vid = videoRef.current;
      if (vid && !vid.paused) {
        setControlsVisible(false);
      }
    }, 2400);
  }, []);

  // Apply volume & mute to actual <video> element and sync across views
  useEffect(() => {
    const vid = videoRef.current;
    if (vid) {
      vid.volume = volume;
      vid.muted = muted;
    }
  }, [volume, muted, url]);

  useEffect(() => {
    const onSync = (e: Event) => {
      const detail = (e as CustomEvent<{ volume: number; muted: boolean }>).detail;
      if (detail) {
        setVolume(detail.volume);
        setMuted(detail.muted);
      }
    };
    window.addEventListener(VOLUME_SYNC_EVENT, onSync);
    return () => window.removeEventListener(VOLUME_SYNC_EVENT, onSync);
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(document.fullscreenElement === wrapRef.current);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    const onEnterPip = () => setIsPipActive(true);
    const onLeavePip = () => setIsPipActive(false);
    vid.addEventListener("enterpictureinpicture", onEnterPip);
    vid.addEventListener("leavepictureinpicture", onLeavePip);
    return () => {
      vid.removeEventListener("enterpictureinpicture", onEnterPip);
      vid.removeEventListener("leavepictureinpicture", onLeavePip);
      if (document.pictureInPictureElement === vid) {
        document.exitPictureInPicture().catch(() => {});
      }
    };
  }, [url]);

  const togglePip = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (document.pictureInPictureElement === vid) {
      document.exitPictureInPicture().catch(() => {});
      return;
    }
    if (typeof vid.requestPictureInPicture === "function") {
      vid.requestPictureInPicture().catch((err) => {
        onPipError?.(`No se pudo activar PiP: ${String(err?.message || err)}`);
      });
    } else {
      onPipError?.("Picture-in-Picture no está disponible en este visor.");
    }
  }, [onPipError]);

  const applyVolume = useCallback(
    (nextVol: number, nextMuted?: boolean, showOsdMsg = false) => {
      const clamped = Math.max(0, Math.min(1, Number(nextVol.toFixed(2))));
      const finalMuted = nextMuted !== undefined ? nextMuted : clamped === 0;
      setVolume(clamped);
      setMuted(finalMuted);
      saveStoredVolume(clamped, finalMuted);
      if (showOsdMsg) {
        const pct = finalMuted ? 0 : Math.round(clamped * 100);
        flashOsd(pct === 0 ? "🔇" : pct < 45 ? "🔉" : "🔊", `${pct}%`);
      }
    },
    [flashOsd]
  );

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
      flashOsd("▶", "Reproduciendo");
    } else {
      vid.pause();
      flashOsd("⏸", "Pausado");
    }
    showControlsTemporarily();
  }, [flashOsd, showControlsTemporarily]);

  const toggleMute = useCallback(() => {
    if (muted || volume === 0) {
      const restore = volume > 0.02 ? volume : 0.75;
      applyVolume(restore, false, true);
    } else {
      applyVolume(volume, true, true);
    }
  }, [muted, volume, applyVolume]);

  const toggleFullscreen = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen().catch(() => {});
    }
  }, []);

  const seekBy = useCallback(
    (delta: number) => {
      const vid = videoRef.current;
      if (!vid) return;
      if (onTransmuxSeek && knownDurationSeconds && knownDurationSeconds > 0) {
        const curAbs = mapTransmuxTime(transmuxSeekOffsetSeconds, vid.currentTime);
        const next = Math.max(0, Math.min(knownDurationSeconds, curAbs + delta));
        setCurrentTime(next);
        onTransmuxSeek(next);
        flashOsd(delta < 0 ? "⏪" : "⏩", `${delta > 0 ? "+" : ""}${delta}s`);
        showControlsTemporarily();
        return;
      }
      const hasSeekable = vid.seekable && vid.seekable.length > 0;
      const minT = hasSeekable ? vid.seekable.start(0) : 0;
      const maxT = hasSeekable
        ? vid.seekable.end(vid.seekable.length - 1)
        : Number.isFinite(vid.duration)
        ? vid.duration
        : 0;
      if (maxT <= minT + 0.5) return;
      const clampedMax = isLive ? Math.max(minT, maxT - 0.5) : maxT;
      const next = Math.max(minT, Math.min(clampedMax, vid.currentTime + delta));
      vid.currentTime = next;
      setCurrentTime(next);
      flashOsd(delta < 0 ? "⏪" : "⏩", `${delta > 0 ? "+" : ""}${delta}s`);
      showControlsTemporarily();
    },
    [isLive, flashOsd, showControlsTemporarily, onTransmuxSeek, knownDurationSeconds, transmuxSeekOffsetSeconds]
  );

  const jumpToLiveEdge = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.seekable && vid.seekable.length > 0) {
      const start = vid.seekable.start(0);
      const end = vid.seekable.end(vid.seekable.length - 1);
      const target = Math.max(start, end - (isDvrLive ? 2.5 : 0.8));
      vid.currentTime = target;
      setCurrentTime(target);
    }
    if (vid.paused) vid.play().catch(() => {});
    flashOsd("🔴", "En Directo");
  }, [flashOsd, isDvrLive]);

  const jumpToStart = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    const minT = vid.seekable && vid.seekable.length > 0 ? vid.seekable.start(0) : 0;
    vid.currentTime = minT;
    setCurrentTime(minT);
    if (vid.paused) vid.play().catch(() => {});
    flashOsd("⏮", "Inicio (00:00)");
    showControlsTemporarily();
  }, [flashOsd, showControlsTemporarily]);

  const stepFrame = useCallback(
    (delta: -1 | 1) => {
      const vid = videoRef.current;
      if (!vid || isLive) return;
      if (!vid.paused) vid.pause();
      const step = delta > 0 ? 1 / 30 : -1 / 30;
      const dur = Number.isFinite(vid.duration) ? vid.duration : 0;
      const next = dur > 0 ? Math.max(0, Math.min(dur, vid.currentTime + step)) : Math.max(0, vid.currentTime + step);
      vid.currentTime = next;
      setCurrentTime(next);
      onTimeUpdateSeconds?.(next, dur);
      flashOsd(delta > 0 ? "⏭" : "⏮", delta > 0 ? "+1f" : "-1f");
      showControlsTemporarily();
    },
    [isLive, flashOsd, showControlsTemporarily, onTimeUpdateSeconds]
  );

  useEffect(() => {
    if (!playerControlRef) return;
    playerControlRef.current = {
      seekTo: (seconds: number) => {
        const vid = videoRef.current;
        if (!vid) return;
        if (onTransmuxSeek) {
          const maxD = knownDurationSeconds && knownDurationSeconds > 0 ? knownDurationSeconds : 0;
          const safe = maxD > 0 ? Math.max(0, Math.min(maxD, seconds)) : Math.max(0, seconds);
          setCurrentTime(safe);
          onTimeUpdateSeconds?.(safe, maxD);
          onTransmuxSeek(safe);
          showControlsTemporarily();
          return;
        }
        const dur = Number.isFinite(vid.duration) ? vid.duration : 0;
        const safe = dur > 0 ? Math.max(0, Math.min(dur, seconds)) : Math.max(0, seconds);
        vid.currentTime = safe;
        setCurrentTime(safe);
        onTimeUpdateSeconds?.(safe, dur);
        showControlsTemporarily();
      },
      stepFrame,
      getCurrentTime: () => {
        const raw = videoRef.current?.currentTime ?? 0;
        return onTransmuxSeek ? mapTransmuxTime(transmuxSeekOffsetSeconds, raw) : raw;
      },
      getDuration: () => {
        if (onTransmuxSeek && knownDurationSeconds && knownDurationSeconds > 0) {
          return knownDurationSeconds;
        }
        const d = videoRef.current?.duration;
        return d && Number.isFinite(d) ? d : 0;
      },
      captureCanvasPng: (aspectMode: "original" | "16:9" | "9:16") => {
        const vid = videoRef.current;
        if (!vid || vid.videoWidth === 0 || vid.videoHeight === 0) return null;
        try {
          const vw = vid.videoWidth;
          const vh = vid.videoHeight;
          let sx = 0;
          let sy = 0;
          let sw = vw;
          let sh = vh;
          if (aspectMode === "16:9") {
            const targetRatio = 16 / 9;
            if (vw / vh > targetRatio) {
              sw = Math.round(vh * targetRatio);
              sx = Math.round((vw - sw) / 2);
            } else {
              sh = Math.round(vw / targetRatio);
              sy = Math.round((vh - sh) / 2);
            }
          } else if (aspectMode === "9:16") {
            const targetRatio = 9 / 16;
            if (vw / vh > targetRatio) {
              sw = Math.round(vh * targetRatio);
              sx = Math.round((vw - sw) / 2);
            } else {
              sh = Math.round(vw / targetRatio);
              sy = Math.round((vh - sh) / 2);
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = sw;
          canvas.height = sh;
          const ctx = canvas.getContext("2d");
          if (!ctx) return null;
          ctx.drawImage(vid, sx, sy, sw, sh, 0, 0, sw, sh);
          return canvas.toDataURL("image/png");
        } catch {
          return null;
        }
      },
    };
    return () => {
      if (playerControlRef) playerControlRef.current = null;
    };
  }, [playerControlRef, stepFrame, showControlsTemporarily, onTimeUpdateSeconds]);

  const handleKeyCommand = useCallback(
    (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || targetEl?.isContentEditable) return;
      if (!url) return;

      if (e.code === "Space" || e.key === "k" || e.key === "K") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        toggleMute();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === "[" && !isLive && onShortcutAction) {
        e.preventDefault();
        onShortcutAction("mark_in");
      } else if (e.key === "]" && !isLive && onShortcutAction) {
        e.preventDefault();
        onShortcutAction("mark_out");
      } else if ((e.key === "b" || e.key === "B") && !isLive && onShortcutAction) {
        e.preventDefault();
        onShortcutAction("bookmark");
      } else if ((e.key === "g" || e.key === "G") && onShortcutAction) {
        e.preventDefault();
        onShortcutAction("grab_frame");
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        applyVolume((muted ? 0 : volume) + 0.05, false, true);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        const nv = Math.max(0, (muted ? 0 : volume) - 0.05);
        applyVolume(nv, nv <= 0.005, true);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekBy(-5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekBy(5);
      } else if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        seekBy(10);
      } else if ((e.key === "," || e.key === ".") && !isLive) {
        e.preventDefault();
        stepFrame(e.key === "." ? 1 : -1);
      }
    },
    [url, togglePlay, toggleMute, toggleFullscreen, applyVolume, muted, volume, seekBy, isLive, stepFrame, onShortcutAction]
  );

  useEffect(() => {
    if (!enableGlobalKeyboard) return;
    window.addEventListener("keydown", handleKeyCommand);
    return () => window.removeEventListener("keydown", handleKeyCommand);
  }, [enableGlobalKeyboard, handleKeyCommand]);

  const handleVideoClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isPanningRef.current) {
      isPanningRef.current = false;
      return;
    }
    if (e.detail >= 2) {
      if (clickTimerRef.current) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      const canSeekNow = seekEnd > seekStart + 1;
      if (canSeekNow && relX < 0.38) {
        seekBy(-10);
      } else if (canSeekNow && relX > 0.62) {
        seekBy(10);
      } else {
        toggleFullscreen();
      }
      return;
    }

    if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      togglePlay();
      clickTimerRef.current = null;
    }, 180);
  };

  useEffect(() => {
    return () => {
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
      if (hideBarTimerRef.current) window.clearTimeout(hideBarTimerRef.current);
      if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
      panCleanupRef.current?.();
    };
  }, []);

  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  volumeRef.current = volume;
  mutedRef.current = muted;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      const base = mutedRef.current ? 0 : volumeRef.current;
      const next = Math.max(0, Math.min(1, base + delta));
      applyVolume(next, next <= 0.005, true);
      showControlsTemporarily();
    };
    el.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => el.removeEventListener("wheel", onNativeWheel);
  }, [applyVolume, showControlsTemporarily]);

  const effectiveVolPct = muted ? 0 : Math.round(volume * 100);
  const rangeSpan = Math.max(0, seekEnd - seekStart);
  const hasSeekableBar = rangeSpan > 1;
  const progressPct = hasSeekableBar
    ? Math.max(0, Math.min(100, ((currentTime - seekStart) / rangeSpan) * 100))
    : 0;
  const bufferedPct = hasSeekableBar
    ? Math.max(0, Math.min(100, ((bufferedEnd - seekStart) / rangeSpan) * 100))
    : 0;
  const liveLagSeconds = isLive ? Math.max(0, seekEnd - currentTime) : 0;
  const isAtLiveEdge = isLive && isPlaying && liveLagSeconds <= (isDvrLive ? 14 : 8);
  const showDvrTimeline = isLive && (isDvrLive || rangeSpan > 60);

  const seekToClientX = useCallback(
    (clientX: number) => {
      const bar = progressRef.current;
      const vid = videoRef.current;
      if (!bar || !vid || rangeSpan <= 1) return;
      const rect = bar.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const target = seekStart + pct * rangeSpan;
      const safeTarget = isLive ? Math.min(target, Math.max(seekStart, seekEnd - 0.5)) : target;
      if (onTransmuxSeek) {
        setCurrentTime(safeTarget);
        onTransmuxSeek(safeTarget);
        return;
      }
      vid.currentTime = safeTarget;
      setCurrentTime(safeTarget);
    },
    [rangeSpan, seekStart, seekEnd, isLive, onTransmuxSeek]
  );

  useEffect(() => {
    if (!isScrubbing) return;
    const onMove = (e: MouseEvent) => {
      seekToClientX(e.clientX);
      const bar = progressRef.current;
      if (bar && rangeSpan > 1) {
        const rect = bar.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        setHoverInfo({ pct: pct * 100, time: seekStart + pct * rangeSpan });
      }
    };
    const onUp = () => setIsScrubbing(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isScrubbing, seekToClientX, rangeSpan, seekStart]);

  return (
    <div
      ref={wrapRef}
      tabIndex={0}
      className={`custom-player-wrap ${controlsVisible || !isPlaying ? "controls-open" : ""}`}
      onMouseMove={showControlsTemporarily}
      onMouseEnter={showControlsTemporarily}
      onMouseLeave={() => {
        if (isPlaying && !isDraggingVol) setControlsVisible(false);
      }}
      onKeyDown={(e) => {
        if (!enableGlobalKeyboard) handleKeyCommand(e.nativeEvent);
      }}
    >
      <div
        className="custom-player-stage"
        style={{ overflow: "hidden", cursor: zoomLevel > 1 ? "grab" : undefined }}
        onMouseDown={(e) => {
          if (zoomLevel <= 1 || e.button !== 0) return;
          const startX = e.clientX;
          const startY = e.clientY;
          const initPan = panOffset;
          let moved = false;
          panCleanupRef.current?.();
          const onMove = (ev: MouseEvent) => {
            const dx = ev.clientX - startX;
            const dy = ev.clientY - startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
            const maxPan = (zoomLevel - 1) * 180;
            setPanOffset({
              x: Math.max(-maxPan, Math.min(maxPan, initPan.x + dx)),
              y: Math.max(-maxPan, Math.min(maxPan, initPan.y + dy)),
            });
          };
          const cleanup = () => {
            isPanningRef.current = moved;
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", cleanup);
            panCleanupRef.current = null;
          };
          panCleanupRef.current = cleanup;
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", cleanup);
        }}
        onClick={handleVideoClick}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          crossOrigin="anonymous"
          poster={posterUrl}
          style={
            zoomLevel > 1
              ? {
                  transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomLevel})`,
                  transformOrigin: "center center",
                  transition: "transform 0.05s linear",
                }
              : undefined
          }
          onPlay={() => setIsPlaying(true)}
          onPlaying={() => setIsBuffering(false)}
          onWaiting={() => setIsBuffering(true)}
          onPause={() => {
            setIsPlaying(false);
            setIsBuffering(false);
            setControlsVisible(true);
          }}
          onError={() => {
            setIsBuffering(false);
            if (!isHls && url && onError) {
              onError("No se pudo reproducir el flujo de vídeo directo en el visor interno.");
            }
          }}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            v.volume = volume;
            v.muted = muted;
            syncTimelineMetrics(v);
            if (v.videoWidth > 0 && v.videoHeight > 0) {
              onVideoDimensions?.(v.videoWidth, v.videoHeight);
            }
            const dur = Number.isFinite(v.duration) ? v.duration : 0;
            if (!appliedInitialSeekRef.current && !isLive && initialTimeSeconds && initialTimeSeconds > 0) {
              const target = dur > 0 ? Math.min(initialTimeSeconds, Math.max(0, dur - 0.5)) : initialTimeSeconds;
              v.currentTime = target;
              setCurrentTime(target);
              appliedInitialSeekRef.current = true;
            }
          }}
          onResize={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth > 0 && v.videoHeight > 0) {
              onVideoDimensions?.(v.videoWidth, v.videoHeight);
            }
          }}
          onCanPlay={(e) => {
            setIsBuffering(false);
            const v = e.currentTarget;
            syncTimelineMetrics(v);
            if (!appliedInitialSeekRef.current && !isLive && initialTimeSeconds && initialTimeSeconds > 0) {
              const dur = Number.isFinite(v.duration) ? v.duration : 0;
              const target = dur > 0 ? Math.min(initialTimeSeconds, Math.max(0, dur - 0.5)) : initialTimeSeconds;
              v.currentTime = target;
              setCurrentTime(target);
              appliedInitialSeekRef.current = true;
            }
          }}
          onDurationChange={(e) => syncTimelineMetrics(e.currentTarget)}
          onProgress={(e) => syncTimelineMetrics(e.currentTarget)}
          onTimeUpdate={(e) => syncTimelineMetrics(e.currentTarget)}
        />

        {/* Subtle Buffering / Connecting Indicator */}
        {isBuffering && url && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "none",
              zIndex: 4,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "7px 14px",
                borderRadius: "999px",
                background: "rgba(10, 12, 18, 0.72)",
                border: "1px solid rgba(255, 255, 255, 0.14)",
                color: "#e2e8f0",
                fontSize: "12px",
                fontWeight: 600,
                backdropFilter: "blur(6px)",
              }}
            >
              <span className="clips-spinner" style={{ width: "13px", height: "13px", borderWidth: "2px", margin: 0 }} />
              <span>{isLive ? "Conectando flujo..." : "Cargando vídeo..."}</span>
            </div>
          </div>
        )}

        {/* PiP Active Status Overlay */}
        {isPipActive && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "10px",
              background: "rgba(10, 12, 18, 0.85)",
              color: "#e2e8f0",
              zIndex: 5,
            }}
          >
            <PictureInPicture2 size={28} />
            <div style={{ fontSize: "13px", fontWeight: 600 }}>Reproduciendo en PiP</div>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "5px 12px", fontSize: "12px" }}
              onClick={(e) => {
                e.stopPropagation();
                togglePip();
              }}
            >
              Volver aquí
            </button>
          </div>
        )}

        {/* Audio-Only Mode Overlay */}
        {isAudioOnly && !isPipActive && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "10px",
              padding: "16px",
              background: "radial-gradient(circle at center, rgba(145,70,255,0.16), rgba(10,12,18,0.96))",
              color: "#f1f5f9",
              zIndex: 4,
              textAlign: "center",
            }}
          >
            {audioOnlyPosterUrl && (
              <img
                src={audioOnlyPosterUrl}
                alt={audioOnlyTitle || "Solo audio"}
                style={{
                  width: compact ? "56px" : "88px",
                  height: compact ? "56px" : "88px",
                  borderRadius: "50%",
                  objectFit: "cover",
                  border: "2px solid var(--accent-theme, #9146ff)",
                }}
              />
            )}
            <div style={{ fontSize: compact ? "12px" : "14px", fontWeight: 700, maxWidth: "90%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {audioOnlyTitle || "Solo audio"}
            </div>
            <div style={{ fontSize: "11.5px", color: "#94a3b8" }}>
              🎧 Modo Solo Audio activo (ahorro de CPU y datos)
            </div>
          </div>
        )}

        {/* Center OSD Feedback (Volume %, Play/Pause, +/- Seek, Frame Step) */}
        {osd && (
          <div key={osd.key} className="custom-player-osd">
            <span style={{ fontSize: compact ? "16px" : "20px" }}>{osd.icon}</span>
            <span>{osd.text}</span>
          </div>
        )}
      </div>

      {/* Custom Sleek Controls Bar */}
      <div className={`custom-player-controls ${compact ? "is-compact" : ""}`} onClick={(e) => e.stopPropagation()}>
        {/* Seek / Scrub Bar (VODs, Clips, Local, Web, and Live DVR / Buffer) */}
        {hasSeekableBar && (
          <div
            ref={progressRef}
            className={`custom-player-progress-wrap ${isScrubbing ? "is-scrubbing" : ""}`}
            onMouseDown={(e) => {
              e.preventDefault();
              setIsScrubbing(true);
              seekToClientX(e.clientX);
            }}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
              setHoverInfo({ pct: pct * 100, time: seekStart + pct * rangeSpan });
            }}
            onMouseLeave={() => {
              if (!isScrubbing) setHoverInfo(null);
            }}
          >
            {hoverInfo && !compact && (
              <div className="custom-player-seek-tooltip" style={{ left: `${hoverInfo.pct}%`, display: "flex", flexDirection: "column", alignItems: "center", gap: "4px" }}>
                {!isLive && seekSprite && seekSprite.interval_sec > 0 && (() => {
                  const idx = Math.max(0, Math.min(seekSprite.cols * seekSprite.rows - 1, Math.floor(hoverInfo.time / seekSprite.interval_sec)));
                  const col = idx % seekSprite.cols;
                  const row = Math.floor(idx / seekSprite.cols);
                  return (
                    <div
                      style={{
                        width: `${seekSprite.thumb_w}px`,
                        height: `${seekSprite.thumb_h}px`,
                        borderRadius: "4px",
                        border: "1px solid rgba(255,255,255,0.2)",
                        backgroundImage: `url(${seekSprite.data_url})`,
                        backgroundRepeat: "no-repeat",
                        backgroundSize: `${seekSprite.cols * seekSprite.thumb_w}px ${seekSprite.rows * seekSprite.thumb_h}px`,
                        backgroundPosition: `-${col * seekSprite.thumb_w}px -${row * seekSprite.thumb_h}px`,
                      }}
                    />
                  );
                })()}
                <span>
                  {isLive
                    ? `${formatSeconds(hoverInfo.time)} • ${
                        seekEnd - hoverInfo.time <= 10 ? "En vivo" : formatLagCompact(seekEnd - hoverInfo.time)
                      }`
                    : formatSeconds(hoverInfo.time)}
                </span>
              </div>
            )}
            <div className="custom-player-progress-track">
              <div className="custom-player-progress-buf" style={{ width: `${bufferedPct}%` }} />
              {!isLive && markRange && (markRange.start !== null || markRange.end !== null) && (() => {
                const s = markRange.start ?? 0;
                const e = markRange.end ?? s;
                const leftPct = Math.max(0, Math.min(100, ((Math.min(s, e) - seekStart) / rangeSpan) * 100));
                const rightPct = Math.max(0, Math.min(100, ((Math.max(s, e) - seekStart) / rangeSpan) * 100));
                return (
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: `${leftPct}%`,
                      width: `${Math.max(0.8, rightPct - leftPct)}%`,
                      background: "rgba(34, 197, 94, 0.55)",
                      pointerEvents: "none",
                      zIndex: 2,
                    }}
                  />
                );
              })()}
              {!isLive && markers && markers.map((mk) => {
                const mkPct = Math.max(0, Math.min(100, ((mk.time - seekStart) / rangeSpan) * 100));
                return (
                  <div
                    key={mk.id}
                    title={mk.label ? `${formatSeconds(mk.time)} — ${mk.label}` : formatSeconds(mk.time)}
                    style={{
                      position: "absolute",
                      top: "-2px",
                      bottom: "-2px",
                      left: `${mkPct}%`,
                      width: "3px",
                      marginLeft: "-1.5px",
                      background: "#fbbf24",
                      borderRadius: "2px",
                      pointerEvents: "none",
                      zIndex: 3,
                    }}
                  />
                );
              })}
              <div className="custom-player-progress-fill" style={{ width: `${progressPct}%` }}>
                <span className="custom-player-progress-thumb" />
              </div>
            </div>
          </div>
        )}

        <div className="custom-player-row">
          <button
            type="button"
            className="cp-btn"
            onClick={togglePlay}
            title={isPlaying ? "Pausar (Espacio / K)" : "Reproducir (Espacio / K)"}
          >
            {isPlaying ? <Pause size={15} /> : <Play size={15} />}
          </button>

          {!compact && hasSeekableBar && (
            <>
              {isLive && showDvrTimeline && (
                <button
                  type="button"
                  className="cp-btn cp-seek"
                  onClick={jumpToStart}
                  title="Ir al inicio del directo (00:00)"
                >
                  <SkipBack size={13} />
                </button>
              )}
              <button type="button" className="cp-btn cp-seek" onClick={() => seekBy(-5)} title="Retroceder 5s (←)">
                -5s
              </button>
              {!isLive && (
                <>
                  <button type="button" className="cp-btn cp-seek" onClick={() => stepFrame(-1)} title="Retroceder 1 fotograma (,)">
                    -1f
                  </button>
                  <button type="button" className="cp-btn cp-seek" onClick={() => stepFrame(1)} title="Avanzar 1 fotograma (.)">
                    +1f
                  </button>
                </>
              )}
              <button type="button" className="cp-btn cp-seek" onClick={() => seekBy(5)} title="Adelantar 5s (→)">
                +5s
              </button>
            </>
          )}

          {isLive ? (
            <>
              <button
                type="button"
                className={`cp-live-pill ${isAtLiveEdge ? "is-live-edge" : "is-behind"}`}
                onClick={jumpToLiveEdge}
                title={
                  isAtLiveEdge
                    ? "Estás en el punto más reciente del directo"
                    : "Saltar al punto más reciente del directo"
                }
              >
                {isAtLiveEdge ? (
                  <>
                    <span className="cp-live-dot" /> EN VIVO
                  </>
                ) : (
                  <>
                    <RotateCcw size={11} /> Ir a en vivo{" "}
                    {liveLagSeconds > 2 ? `(${formatLagCompact(liveLagSeconds)})` : ""}
                  </>
                )}
              </button>
              {showDvrTimeline && !compact && (
                <span className="cp-time">
                  {formatSeconds(currentTime)} / {formatSeconds(seekEnd)}
                </span>
              )}
            </>
          ) : (
            <span className="cp-time">
              {formatSeconds(currentTime)} / {formatSeconds(duration)}
            </span>
          )}

          {/* Volume Cluster with Real-Time Percentage */}
          <div className="cp-volume-cluster">
            <button
              type="button"
              className="cp-btn"
              onClick={toggleMute}
              title={muted ? "Activar sonido (M)" : "Silenciar (M)"}
            >
              {effectiveVolPct === 0 ? (
                <VolumeX size={15} />
              ) : effectiveVolPct < 45 ? (
                <Volume1 size={15} />
              ) : (
                <Volume2 size={15} />
              )}
            </button>
            <div className="cp-vol-slider-wrap">
              {isDraggingVol && <div className="cp-vol-bubble">{effectiveVolPct}%</div>}
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={effectiveVolPct}
                className="cp-vol-slider"
                onMouseDown={() => setIsDraggingVol(true)}
                onMouseUp={() => setIsDraggingVol(false)}
                onTouchEnd={() => setIsDraggingVol(false)}
                onChange={(e) => {
                  const pct = parseInt(e.target.value, 10);
                  applyVolume(pct / 100, pct === 0, false);
                }}
                title={`Volumen: ${effectiveVolPct}% (rueda del ratón o ↑/↓)`}
              />
            </div>
            <span className="cp-vol-pct">{effectiveVolPct}%</span>
          </div>

          {shouldShowPipButton(Boolean(document.pictureInPictureEnabled), isAudioOnly, Boolean(url)) && (
            <button
              type="button"
              className={`cp-btn ${isPipActive ? "active" : ""}`}
              onClick={togglePip}
              title={isPipActive ? "Salir de Picture-in-Picture" : "Ventana flotante del sistema (PiP)"}
            >
              <PictureInPicture2 size={15} />
            </button>
          )}

          <button
            type="button"
            className="cp-btn"
            onClick={toggleFullscreen}
            title={isFullscreen ? "Salir de pantalla completa (F)" : "Pantalla completa (F)"}
          >
            {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </div>
    </div>
  );
}
