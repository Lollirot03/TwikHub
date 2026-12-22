import React, { useCallback, useEffect, useRef, useState } from "react";
import { useHlsVideo } from "../hooks/useHlsVideo";
import { formatSeconds } from "../utils/formatters";
import { StreamQuality } from "../types/twikhub";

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

interface CustomVideoSurfaceProps {
  url: string | null;
  isHls: boolean;
  posterUrl?: string;
  playbackRate?: number;
  initialTimeSeconds?: number;
  isLive?: boolean;
  compact?: boolean;
  enableGlobalKeyboard?: boolean;
  onError?: (msg: string) => void;
}

export function CustomVideoSurface({
  url,
  isHls,
  posterUrl,
  playbackRate = 1,
  initialTimeSeconds,
  isLive = false,
  compact = false,
  enableGlobalKeyboard = false,
  onError,
}: CustomVideoSurfaceProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const osdTimerRef = useRef<number | null>(null);
  const hideBarTimerRef = useRef<number | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const appliedInitialSeekRef = useRef<boolean>(false);

  const [volume, setVolume] = useState<number>(() => loadStoredVolume().volume);
  const [muted, setMuted] = useState<boolean>(() => loadStoredVolume().muted);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [bufferedEnd, setBufferedEnd] = useState<number>(0);
  const [controlsVisible, setControlsVisible] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isDraggingVol, setIsDraggingVol] = useState<boolean>(false);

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
    if (!url) appliedInitialSeekRef.current = false;
  }, [url]);

  useHlsVideo({
    videoRef,
    url,
    isHls,
    playbackRate,
    onError,
  });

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
      if (!vid || isLive) return;
      const maxD = Number.isFinite(vid.duration) ? vid.duration : 999999;
      vid.currentTime = Math.max(0, Math.min(maxD, vid.currentTime + delta));
      flashOsd(delta < 0 ? "⏪" : "⏩", `${delta > 0 ? "+" : ""}${delta}s`);
      showControlsTemporarily();
    },
    [isLive, flashOsd, showControlsTemporarily]
  );

  const jumpToLiveEdge = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.seekable && vid.seekable.length > 0) {
      const end = vid.seekable.end(vid.seekable.length - 1);
      vid.currentTime = Math.max(0, end - 0.6);
    }
    if (vid.paused) vid.play().catch(() => {});
    flashOsd("🔴", "En Directo");
  }, [flashOsd]);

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
        const vid = videoRef.current;
        if (vid && vid.paused) {
          e.preventDefault();
          const step = e.key === "." ? 1 / 30 : -1 / 30;
          vid.currentTime = Math.max(0, vid.currentTime + step);
          flashOsd(e.key === "." ? "⏭" : "⏮", "1 fotograma");
        }
      }
    },
    [url, togglePlay, toggleMute, toggleFullscreen, applyVolume, muted, volume, seekBy, isLive, flashOsd]
  );

  useEffect(() => {
    if (!enableGlobalKeyboard) return;
    window.addEventListener("keydown", handleKeyCommand);
    return () => window.removeEventListener("keydown", handleKeyCommand);
  }, [enableGlobalKeyboard, handleKeyCommand]);

  const handleVideoClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.detail >= 2) {
      if (clickTimerRef.current) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      if (!isLive && relX < 0.38) {
        seekBy(-10);
      } else if (!isLive && relX > 0.62) {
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
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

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
      <div className="custom-player-stage" onClick={handleVideoClick}>
        <video
          ref={videoRef}
          autoPlay
          playsInline
          poster={posterUrl}
          onPlay={() => setIsPlaying(true)}
          onPause={() => {
            setIsPlaying(false);
            setControlsVisible(true);
          }}
          onError={() => {
            if (!isHls && url && onError) {
              onError("No se pudo reproducir el flujo de vídeo directo en el visor interno.");
            }
          }}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            v.volume = volume;
            v.muted = muted;
            const dur = Number.isFinite(v.duration) ? v.duration : 0;
            setDuration(dur);
            if (!appliedInitialSeekRef.current && !isLive && initialTimeSeconds && initialTimeSeconds > 0) {
              const target = dur > 0 ? Math.min(initialTimeSeconds, Math.max(0, dur - 0.5)) : initialTimeSeconds;
              v.currentTime = target;
              setCurrentTime(target);
              appliedInitialSeekRef.current = true;
            }
          }}
          onCanPlay={(e) => {
            const v = e.currentTarget;
            if (!appliedInitialSeekRef.current && !isLive && initialTimeSeconds && initialTimeSeconds > 0) {
              const dur = Number.isFinite(v.duration) ? v.duration : 0;
              const target = dur > 0 ? Math.min(initialTimeSeconds, Math.max(0, dur - 0.5)) : initialTimeSeconds;
              v.currentTime = target;
              setCurrentTime(target);
              appliedInitialSeekRef.current = true;
            }
          }}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            setCurrentTime(v.currentTime);
            if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration);
            if (v.buffered && v.buffered.length > 0) {
              setBufferedEnd(v.buffered.end(v.buffered.length - 1));
            }
          }}
        />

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
        {/* Seek / Scrub Bar (for VODs, Clips, Local, Web) */}
        {!isLive && duration > 0 && (
          <div
            className="custom-player-progress-wrap"
            onClick={(e) => {
              const vid = videoRef.current;
              if (!vid || !duration) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              vid.currentTime = pct * duration;
              setCurrentTime(pct * duration);
            }}
          >
            <div className="custom-player-progress-track">
              <div className="custom-player-progress-buf" style={{ width: `${bufferedPct}%` }} />
              <div className="custom-player-progress-fill" style={{ width: `${progressPct}%` }} />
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
            {isPlaying ? "⏸" : "▶"}
          </button>

          {!isLive && !compact && (
            <>
              <button type="button" className="cp-btn cp-seek" onClick={() => seekBy(-5)} title="Retroceder 5s (←)">
                -5s
              </button>
              <button type="button" className="cp-btn cp-seek" onClick={() => seekBy(5)} title="Adelantar 5s (→)">
                +5s
              </button>
            </>
          )}

          {isLive ? (
            <button
              type="button"
              className="cp-live-pill"
              onClick={jumpToLiveEdge}
              title="Saltar al punto más reciente del directo"
            >
              <span className="cp-live-dot" /> EN DIRECTO
            </button>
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
              {effectiveVolPct === 0 ? "🔇" : effectiveVolPct < 45 ? "🔉" : "🔊"}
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

          <button
            type="button"
            className="cp-btn"
            onClick={toggleFullscreen}
            title={isFullscreen ? "Salir de pantalla completa (F)" : "Pantalla completa (F)"}
          >
            {isFullscreen ? "🗗" : "⛶"}
          </button>
        </div>
      </div>
    </div>
  );
}
