export interface SortableChannel {
  platform: string;
  name: string;
  display_name?: string;
  is_live?: boolean;
  viewer_count?: number;
}

/**
 * Case-insensitive A-Z comparator placing Twitch before Kick on identical names.
 */
export function compareChannelNameAZ(a: SortableChannel, b: SortableChannel): number {
  const nameA = (a.display_name || a.name || "").trim();
  const nameB = (b.display_name || b.name || "").trim();
  const nameCmp = nameA.localeCompare(nameB, undefined, { sensitivity: "base" });
  if (nameCmp !== 0) return nameCmp;

  const handleCmp = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  if (handleCmp !== 0) return handleCmp;

  // Deterministic tie-breaker: "twitch" before "kick"
  return b.platform.localeCompare(a.platform);
}

/**
 * Sorts live channels first by viewer count (descending), then offline channels A-Z.
 */
export function compareChannelsLiveViewersThenAZ(a: SortableChannel, b: SortableChannel): number {
  const liveDiff = (b.is_live ? 1 : 0) - (a.is_live ? 1 : 0);
  if (liveDiff !== 0) return liveDiff;

  if (a.is_live && b.is_live) {
    const viewerDiff = (b.viewer_count || 0) - (a.viewer_count || 0);
    if (viewerDiff !== 0) return viewerDiff;
  }

  return compareChannelNameAZ(a, b);
}
