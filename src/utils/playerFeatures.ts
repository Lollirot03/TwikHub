import type { StreamQuality } from "../types/twikhub";

/**
 * Pure decision: whether the PiP button should be visible on the player bar.
 */
export function shouldShowPipButton(
  pipEnabled: boolean,
  isAudioOnly: boolean,
  hasActiveUrl: boolean
): boolean {
  return Boolean(pipEnabled) && !isAudioOnly && Boolean(hasActiveUrl);
}

export interface AudioLevelCandidate {
  id?: string | number;
  name?: string;
  resolution?: string;
  videoCodec?: string;
  audioCodec?: string;
  url?: string;
  hasVideo?: boolean;
}

/**
 * Pure detector for an audio-only level in an HLS master playlist or StreamQuality list.
 * Detects by explicit absence of video (no resolution / no videoCodec) or localized name.
 */
export function pickAudioOnlyLevel<T extends AudioLevelCandidate>(levels: T[]): T | null {
  if (!Array.isArray(levels) || levels.length === 0) return null;

  // 1) Structural detection: explicit hasVideo === false, or no resolution & no videoCodec
  const structural = levels.find((lvl) => {
    if (lvl.hasVideo === false) return true;
    const res = (lvl.resolution || "").trim().toLowerCase();
    const hasDims = /\d+x\d+/.test(res) || /\d{3,4}p/.test(res);
    const hasVCodec = Boolean((lvl.videoCodec || "").trim());
    if (!hasDims && !hasVCodec && res === "audio_only") return true;
    return !hasDims && !hasVCodec && Boolean((lvl.audioCodec || "").trim());
  });
  if (structural) return structural;

  // 2) Name/resolution heuristic across languages (Twitch "audio_only", "Solo audio", "Audio only", "Nur Audio")
  const nameMatch = levels.find((lvl) => {
    const label = `${lvl.name || ""} ${lvl.resolution || ""}`.toLowerCase();
    const hasDims = /\d+x\d+/.test(label);
    if (hasDims) return false;
    return (
      label.includes("audio_only") ||
      label.includes("audio only") ||
      label.includes("solo audio") ||
      label.includes("audio / alternativo") ||
      label.includes("nur audio") ||
      label.includes("uniquement audio") ||
      label.trim() === "audio"
    );
  });
  return nameMatch || null;
}

/**
 * Pure calculation for seek-bar preview sprite grid and sampling interval.
 * Targets ~100 thumbnails with a minimum 5-second interval between frames.
 */
export function computeSpriteGrid(durationSec: number): {
  intervalSec: number;
  count: number;
  cols: number;
  rows: number;
} {
  const dur = Math.max(1, Number.isFinite(durationSec) ? durationSec : 1);
  const intervalSec = Math.max(5, Math.ceil(dur / 100));
  const count = Math.max(1, Math.min(120, Math.ceil(dur / intervalSec)));
  const cols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(count))));
  const rows = Math.max(1, Math.ceil(count / cols));
  return { intervalSec, count, cols, rows };
}

/**
 * Pure calculation for MultiView grid layout (1, 2, 1+2, 2x2).
 */
export function computeMultiViewGrid(
  count: number,
  containerWidth: number,
  containerHeight: number
): { cols: number; rows: number; layout: "1" | "2" | "1+2" | "2x2" } {
  const c = Math.max(1, Math.min(4, Math.floor(count)));
  if (c === 1) return { cols: 1, rows: 1, layout: "1" };
  if (c === 2) {
    return containerWidth >= containerHeight
      ? { cols: 2, rows: 1, layout: "2" }
      : { cols: 1, rows: 2, layout: "2" };
  }
  if (c === 3) return { cols: 2, rows: 2, layout: "1+2" };
  return { cols: 2, rows: 2, layout: "2x2" };
}

export function isAudioOnlyQuality(q: StreamQuality): boolean {
  return pickAudioOnlyLevel([q]) !== null;
}
