import { invoke } from "@tauri-apps/api/core";
import type { StreamQuality } from "../types/twikhub";
import { pickBestQualityUrl, sortQualitiesDesc } from "../components/CustomVideoSurface";

export const PRELOAD_TTL_MS = 30_000;
export const PRELOAD_COOLDOWN_MS = 10_000;
export const PRELOAD_MAX_ENTRIES = 3;
export const PRELOAD_MAX_TOTAL_BYTES = 8 * 1024 * 1024; // 8 MB

interface CachedByteEntry {
  url: string;
  bytes: ArrayBuffer;
  createdAt: number;
}

interface CachedChannelEntry {
  key: string;
  qualities: StreamQuality[];
  urls: string[];
  createdAt: number;
}

const channelCache = new Map<string, CachedChannelEntry>();
const byteCache = new Map<string, CachedByteEntry>();
const lastChannelPreloadAt = new Map<string, number>();

let activePreloadAbort: AbortController | null = null;
let hoverTimer: number | null = null;

export interface PreloadGuardInput {
  enabled: boolean;
  isPlayerOpen: boolean;
  visibilityState: DocumentVisibilityState | string;
  inFlight: boolean;
  lastAttemptAt: number | undefined;
  now: number;
}

/**
 * Pure rate-limit and safety guard for hover preloading.
 */
export function canStartPreload(input: PreloadGuardInput): boolean {
  if (!input.enabled) return false;
  if (input.isPlayerOpen) return false;
  if (input.visibilityState !== "visible") return false;
  if (input.inFlight) return false;
  if (input.lastAttemptAt !== undefined && input.now - input.lastAttemptAt < PRELOAD_COOLDOWN_MS) {
    return false;
  }
  return true;
}

function getTotalCachedBytes(): number {
  let total = 0;
  for (const v of byteCache.values()) {
    total += v.bytes.byteLength;
  }
  return total;
}

function evictByteCacheIfNeeded(incomingBytes: number) {
  const now = Date.now();
  for (const [k, v] of byteCache.entries()) {
    if (now - v.createdAt > PRELOAD_TTL_MS) {
      byteCache.delete(k);
    }
  }
  while (
    byteCache.size > 0 &&
    (byteCache.size >= PRELOAD_MAX_ENTRIES * 3 || getTotalCachedBytes() + incomingBytes > PRELOAD_MAX_TOTAL_BYTES)
  ) {
    const oldestKey = byteCache.keys().next().value;
    if (!oldestKey) break;
    byteCache.delete(oldestKey);
  }
}

export function putPreloadedChannel(
  channelKey: string,
  qualities: StreamQuality[],
  now = Date.now()
) {
  for (const [k, v] of channelCache.entries()) {
    if (now - v.createdAt > PRELOAD_TTL_MS) {
      channelCache.delete(k);
    }
  }
  while (channelCache.size >= PRELOAD_MAX_ENTRIES) {
    const oldest = channelCache.keys().next().value;
    if (!oldest) break;
    channelCache.delete(oldest);
  }
  channelCache.set(channelKey, {
    key: channelKey,
    qualities,
    urls: [],
    createdAt: now,
  });
}

export function putPreloadedBytes(url: string, bytes: ArrayBuffer, now = Date.now()) {
  if (bytes.byteLength > PRELOAD_MAX_TOTAL_BYTES) return;
  evictByteCacheIfNeeded(bytes.byteLength);
  byteCache.set(url, { url, bytes, createdAt: now });
}

/**
 * Single-use consume for preloaded channel qualities (returns null if missing or expired).
 */
export function consumePreloadedChannel(
  channelKey: string,
  now = Date.now()
): StreamQuality[] | null {
  const entry = channelCache.get(channelKey);
  if (!entry) return null;
  channelCache.delete(channelKey);
  if (now - entry.createdAt > PRELOAD_TTL_MS) {
    return null;
  }
  return entry.qualities;
}

/**
 * Single-use consume for preloaded playlist/segment bytes (returns null if missing or expired).
 */
export function consumePreloadedBytes(url: string, now = Date.now()): ArrayBuffer | null {
  const entry = byteCache.get(url);
  if (!entry) return null;
  byteCache.delete(url);
  if (now - entry.createdAt > PRELOAD_TTL_MS) {
    return null;
  }
  return entry.bytes;
}

export function clearPreloadCacheForTests() {
  channelCache.clear();
  byteCache.clear();
  lastChannelPreloadAt.clear();
}

export function cancelHoverPreload() {
  if (hoverTimer !== null) {
    window.clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  if (activePreloadAbort) {
    activePreloadAbort.abort();
    activePreloadAbort = null;
  }
}

export function scheduleHoverPreload(
  platform: "twitch" | "kick" | "tiktok",
  login: string,
  opts: { enabled: boolean; isPlayerOpen: boolean }
) {
  if (platform === "tiktok") return;
  cancelHoverPreload();
  const key = `${platform}:${login.toLowerCase()}`;
  const now = Date.now();
  if (
    !canStartPreload({
      enabled: opts.enabled,
      isPlayerOpen: opts.isPlayerOpen,
      visibilityState: document.visibilityState,
      inFlight: activePreloadAbort !== null,
      lastAttemptAt: lastChannelPreloadAt.get(key),
      now,
    })
  ) {
    return;
  }

  hoverTimer = window.setTimeout(async () => {
    hoverTimer = null;
    const tNow = Date.now();
    if (
      !canStartPreload({
        enabled: opts.enabled,
        isPlayerOpen: opts.isPlayerOpen,
        visibilityState: document.visibilityState,
        inFlight: activePreloadAbort !== null,
        lastAttemptAt: lastChannelPreloadAt.get(key),
        now: tNow,
      })
    ) {
      return;
    }

    const ctrl = new AbortController();
    activePreloadAbort = ctrl;
    lastChannelPreloadAt.set(key, tNow);

    try {
      const cmd = platform === "twitch" ? "get_twitch_qualities" : "get_kick_qualities";
      const arg = platform === "twitch" ? { login } : { slug: login };
      const quals = await invoke<StreamQuality[]>(cmd, arg).catch(() => []);
      if (ctrl.signal.aborted || !quals || quals.length === 0) return;

      const sorted = sortQualitiesDesc(quals);
      putPreloadedChannel(key, sorted);
      const bestUrl = pickBestQualityUrl(sorted);
      if (!bestUrl || !bestUrl.includes(".m3u8")) return;

      const playlistBuf = await invoke<ArrayBuffer>("proxy_media_bytes", {
        url: bestUrl,
        rangeStart: null,
        rangeEnd: null,
      });
      if (ctrl.signal.aborted) return;
      putPreloadedBytes(bestUrl, playlistBuf);

      // Prefetch first segment only if small/cheap and playlist is readable
      const text = new TextDecoder("utf-8").decode(playlistBuf);
      const segLine = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("#"));
      if (segLine && !ctrl.signal.aborted) {
        try {
          const segUrl = new URL(segLine, bestUrl).toString();
          const segBuf = await invoke<ArrayBuffer>("proxy_media_bytes", {
            url: segUrl,
            rangeStart: null,
            rangeEnd: null,
          });
          if (!ctrl.signal.aborted && segBuf.byteLength <= 4 * 1024 * 1024) {
            putPreloadedBytes(segUrl, segBuf);
          }
        } catch {
          // ignore segment prefetch errors
        }
      }
    } finally {
      if (activePreloadAbort === ctrl) {
        activePreloadAbort = null;
      }
    }
  }, 200);
}
