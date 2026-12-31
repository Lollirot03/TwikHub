import { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  Activity,
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpCircle,
  BarChart3,
  Captions,
  ChevronDown,
  ChevronsUp,
  Crown,
  FolderOpen,
  Globe,
  GripVertical,
  Home,
  KeyRound,
  Layers,
  Minimize2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Radio,
  Scissors,
  Search,
  Settings,
  Square,
  Star,
  Trash2,
  User,
  X,
  Edit3,
  Sparkles,
  Download,
} from "lucide-react";
import "./App.css";
import appLogo from "./assets/app-logo.png";
import { PRESET_STYLES, type SubtitleStyleConfig } from "./types/subtitles";
const AiSubtitleModal = lazy(() =>
  import("./components/AiSubtitleModal").then((m) => ({ default: m.AiSubtitleModal }))
);
import type { BatchPreviewState } from "./components/BatchPreviewModal";
import { ContextMenu } from "./components/ContextMenu";
import type {
  CustomCompressRequest,
  SmartCompress2GbPlan,
  SmartCompressProgress,
  VideoCompressionAnalysis,
} from "./components/CompressModal";
import type {
  CompressCustomPreset,
  CompressOutputNameTemplate,
  CompressQueueJob,
  QuickPresetId,
} from "./components/CompressorTab";
import { CommandPalette, CommandPaletteItem } from "./components/CommandPalette";
import { HomeDashboard } from "./components/HomeDashboard";
import { KickLiveThumb } from "./components/KickLiveThumb";
import type { NativeMediaEntry, NativePlayerState } from "./components/NativePlayerModal";
import type { MultiViewTile } from "./components/MultiViewModal";
import { InlineLivePlayer } from "./components/InlineLivePlayer";
import { pickBestQualityUrl, sortQualitiesDesc } from "./components/CustomVideoSurface";
import {
  cancelHoverPreload,
  consumePreloadedChannel,
  scheduleHoverPreload,
} from "./utils/livePreloadCache";
import { ToastContainer } from "./components/ToastContainer";
import { useToast } from "./hooks/useToast";

const MultiViewModal = lazy(() =>
  import("./components/MultiViewModal").then((m) => ({ default: m.MultiViewModal }))
);

const CompressorTab = lazy(() =>
  import("./components/CompressorTab").then((m) => ({ default: m.CompressorTab }))
);
const FollowingTab = lazy(() =>
  import("./components/FollowingTab").then((m) => ({ default: m.FollowingTab }))
);
const SettingsTab = lazy(() =>
  import("./components/SettingsTab").then((m) => ({ default: m.SettingsTab }))
);
const QueueTab = lazy(() =>
  import("./components/QueueTab").then((m) => ({ default: m.QueueTab }))
);
const DownloadModal = lazy(() =>
  import("./components/DownloadModal").then((m) => ({ default: m.DownloadModal }))
);
const WebDownloadModal = lazy(() =>
  import("./components/WebDownloadModal").then((m) => ({ default: m.WebDownloadModal }))
);
const BatchPreviewModal = lazy(() =>
  import("./components/BatchPreviewModal").then((m) => ({ default: m.BatchPreviewModal }))
);
const CompressModal = lazy(() =>
  import("./components/CompressModal").then((m) => ({ default: m.CompressModal }))
);
const DaemonEditModal = lazy(() =>
  import("./components/DaemonEditModal").then((m) => ({ default: m.DaemonEditModal }))
);
const NativePlayerModal = lazy(() =>
  import("./components/NativePlayerModal").then((m) => ({ default: m.NativePlayerModal }))
);
const StatsModal = lazy(() =>
  import("./components/StatsModal").then((m) => ({ default: m.StatsModal }))
);
const StudioProToolsBar = lazy(() =>
  import("./components/StudioProToolsBar").then((m) => ({ default: m.StudioProToolsBar }))
);
const WebDownloaderTab = lazy(() =>
  import("./components/WebDownloaderTab").then((m) => ({ default: m.WebDownloaderTab }))
);
const BatchTab = lazy(() =>
  import("./components/BatchTab").then((m) => ({ default: m.BatchTab }))
);
import type { StudioSelection } from "./components/studio/StudioCanvas";
const StudioCanvas = lazy(() =>
  import("./components/studio/StudioCanvas").then((m) => ({ default: m.StudioCanvas }))
);
const StudioInspector = lazy(() =>
  import("./components/studio/StudioInspector").then((m) => ({ default: m.StudioInspector }))
);
import { renderTextLayerExportPngBase64 } from "./components/studio/textRenderer";
import {
  buildPresetComposition,
  createImageLayer,
  createTextLayer,
  createVideoLayer,
  DEFAULT_STUDIO_SHORTCUTS,
  formatShortcutCombo,
  getCanvasDimensions,
  matchesShortcut,
  QuickLayoutId,
  StudioAspectRatio,
  StudioBackground,
  StudioClipSegment,
  StudioComposition,
  StudioImageLayer,
  StudioPreset,
  StudioShortcutsConfig,
  StudioTextLayer,
  StudioVideoLayer,
} from "./types/studio";
import {
  AppConfig,
  AppStats,
  ChannelInfo,
  ClipItem,
  DownloadProgress,
  FilmstripFrame,
  HistoryItem,
  LiveM3u8DetectedEvent,
  LiveM3u8Links,
  OrphanCaptureItem,
  OutputFormatOption,
  SavedChannelLiveStatus,
  StreamQuality,
  DownloadModalState,
  VodItem,
  WatchTarget,
  WebMediaItem,
} from "./types/twikhub";
import { compareChannelNameAZ, compareChannelsLiveViewersThenAZ } from "./utils/channelSort";
import {
  formatOutputLabel,
  formatSeconds,
  getFormatFileExt,
} from "./utils/formatters";

let lastDownloadOrderTs = 0;
function nextDownloadOrderTimestamp(): number {
  const now = Date.now();
  lastDownloadOrderTs = now > lastDownloadOrderTs ? now : lastDownloadOrderTs + 1;
  return lastDownloadOrderTs;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<
    "discover" | "saved" | "batch" | "daemon" | "web_downloader" | "clip_studio" | "subtitles_studio" | "compressor" | "library" | "queue" | "settings"
  >("discover");
  const [channelSubTab, setChannelSubTab] = useState<"live" | "vods" | "clips">("live");
  const [platform, setPlatform] = useState<"twitch" | "kick" | "tiktok" | "web">("twitch");
  const [searchQuery, setSearchQuery] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // UI Modernization State
  const [accentTheme, setAccentTheme] = useState<"amber" | "purple" | "green" | "cyan" | "red">("amber");
  const [themeMode, setThemeMode] = useState<"omni_dark" | "midnight" | "light" | "solarized" | "tonho">("omni_dark");
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const [isSearchStripOpen, setIsSearchStripOpen] = useState(false);
  const [isRailCollapsed, setIsRailCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("twikhub_rail_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [openRowMenuKey, setOpenRowMenuKey] = useState<string | null>(null);
  const [isSearchHistoryOpen, setIsSearchHistoryOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("twikhub_recent_searches");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(0, 5) : [];
    } catch {
      return [];
    }
  });
  const [detectingSilences, setDetectingSilences] = useState(false);
  const [updateCheckState, setUpdateCheckState] = useState<"idle" | "checking" | "available" | "downloading" | "uptodate" | "error">("idle");
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [updateProgressPct, setUpdateProgressPct] = useState<number>(0);
  const [updateMessage, setUpdateMessage] = useState<string>("");
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState<boolean>(false);

  const pushRecentSearch = useCallback((term: string) => {
    const clean = term.trim();
    if (!clean) return;
    setRecentSearches((prev) => {
      const next = [clean, ...prev.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 5);
      try {
        localStorage.setItem("twikhub_recent_searches", JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  useEffect(() => {
    if (!openRowMenuKey && !isProfileMenuOpen) return;
    const handleCloseMenus = () => {
      setOpenRowMenuKey(null);
      setIsProfileMenuOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleCloseMenus();
    };
    window.addEventListener("click", handleCloseMenus);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("click", handleCloseMenus);
      window.removeEventListener("keydown", handleKey);
    };
  }, [openRowMenuKey, isProfileMenuOpen]);
  const [settingsSearch, setSettingsSearch] = useState("");
  const [m3u8PanelOpen, setM3u8PanelOpen] = useState(false);
  const [daemonProgressMap, setDaemonProgressMap] = useState<
    Record<
      string,
      {
        downloaded_bytes: number;
        speed_mbps: number;
        downloaded_segments: number;
        total_segments: number;
        downloaded_seconds: number;
        status: string;
        updatedAt?: number;
      }
    >
  >({});
  const [clipboardPrompt, setClipboardPrompt] = useState<{ url: string; platform: "twitch" | "kick" | "web" } | null>(null);
  const [autoSendToCompressor, setAutoSendToCompressor] = useState(false);
  const autoSendToCompressorRef = useRef(false);
  const lastClipboardUrlRef = useRef<string>("");
  const { toasts, showToast, dismissToast } = useToast();
  const [isStatsModalOpen, setIsStatsModalOpen] = useState(false);
  const [appStats, setAppStats] = useState<AppStats | null>(null);

  // Queue & Media Library View Mode & Context Menu
  const [queueViewMode, setQueueViewMode] = useState<"list" | "grid">("grid");
  const [queueFilterType, setQueueFilterType] = useState<"all" | "video" | "vod" | "clip" | "audio" | "web">("all");
  const [queueFilterStatus, setQueueFilterStatus] = useState<"all" | "active" | "paused" | "finished" | "error">("all");
  const [savedFilesThumbnails, setSavedFilesThumbnails] = useState<Record<string, string>>({});
  const [onQueueComplete, setOnQueueComplete] = useState<string>("none");
  const [contextMenu, setContextMenu] = useState<{ visible: boolean; x: number; y: number; item: any } | null>(null);

  // Filmstrip & Scrubber Preview
  const [filmstripFrames, setFilmstripFrames] = useState<FilmstripFrame[]>([]);
  const [hoveredFilmstripTime, setHoveredFilmstripTime] = useState<number | null>(null);
  const [hoveredFilmstripX, setHoveredFilmstripX] = useState<number | null>(null);
  const [hoveredFilmstripImg, setHoveredFilmstripImg] = useState<string | null>(null);

  // Stats modal opener

  const openStatsModal = async () => {
    try {
      const stats = await invoke<AppStats>("get_app_statistics");
      setAppStats(stats);
      setIsStatsModalOpen(true);
    } catch (e) {
      console.warn("Stats error:", e);
    }
  };

  const [channel, setChannel] = useState<ChannelInfo | null>(null);
  const [qualities, setQualities] = useState<StreamQuality[]>([]);
  const [vods, setVods] = useState<VodItem[]>([]);
  const [clips, setClips] = useState<ClipItem[]>([]);

  // Carousel ref and smooth navigation for "Transmitiendo ahora"
  const carouselRef = useRef<HTMLDivElement>(null);
  const scrollCarousel = (direction: "left" | "right") => {
    if (carouselRef.current) {
      const scrollAmount = 290;
      carouselRef.current.scrollBy({
        left: direction === "left" ? -scrollAmount : scrollAmount,
        behavior: "smooth",
      });
    }
  };

  // Advanced Clips Filters & Dynamic Infinite Scroll
  const [clipFilterPeriod, setClipFilterPeriod] = useState<"24h" | "7d" | "30d" | "all">("all");
  const [clipSortOrder, setClipSortOrder] = useState<"views" | "recent">("views");
  const [clipSearchText, setClipSearchText] = useState("");
  const [clipsLoading, setClipsLoading] = useState(false);
  const [clipsLoadingMore, setClipsLoadingMore] = useState(false);
  const clipsCursorRef = useRef<string | null>(null);
  const [hasMoreClips, setHasMoreClips] = useState(true);
  const clipsSentinelRef = useRef<HTMLDivElement>(null);

  const updateClipsCursor = (cursor: string | null) => {
    clipsCursorRef.current = cursor;
  };

  const fetchChannelClips = useCallback(
    async (
      targetLogin: string,
      targetPlatform: "twitch" | "kick",
      period: "24h" | "7d" | "30d" | "all",
      sort: "views" | "recent",
      isLoadMore: boolean = false
    ) => {
      const cleanLogin = targetLogin.trim().replace(/^@/, "");
      if (!cleanLogin) return;

      if (isLoadMore) {
        setClipsLoadingMore(true);
      } else {
        setClipsLoading(true);
        setHasMoreClips(true);
        updateClipsCursor(null);
      }

      const activeCursor = isLoadMore ? clipsCursorRef.current : null;

      try {
        if (targetPlatform === "twitch") {
          const filterParam =
    period === "24h"
              ? "LAST_DAY"
              : period === "7d"
              ? "LAST_WEEK"
              : period === "30d"
              ? "LAST_MONTH"
              : "ALL_TIME";
          const sortParam = sort === "recent" ? "CREATED_AT_DESC" : "VIEWS_DESC";

          const res = await invoke<{
            clips: any[];
            has_next_page: boolean;
            next_cursor?: string | null;
          }>("get_twitch_channel_clips", {
            login: cleanLogin,
            limit: sort === "recent" && !isLoadMore ? 100 : 50,
            filter: filterParam,
            sort: sortParam,
            cursor: activeCursor || null,
          });

          const newClips: ClipItem[] = (res.clips || []).map((c: any) => ({
            id: c.id,
            slug: c.slug,
            title: c.title,
            duration_seconds: c.duration_seconds,
            thumbnail_url: c.thumbnail_url,
            created_at: new Date(c.created_at).toLocaleDateString(),
            raw_date: c.created_at,
            view_count: c.view_count,
            curator_name: c.curator_name,
          }));

          setClips((prev) => {
            if (!isLoadMore) return newClips;
            const seen = new Set(prev.map((item) => item.id));
            const merged = [...prev];
            for (const nc of newClips) {
              if (!seen.has(nc.id)) {
                seen.add(nc.id);
                merged.push(nc);
              }
            }
            return merged;
          });

          setHasMoreClips(res.has_next_page && !!res.next_cursor);
          updateClipsCursor(res.next_cursor || null);
        } else {
          // Kick platform
          const timeParam =
    period === "24h"
              ? "day"
              : period === "7d"
              ? "week"
              : period === "30d"
              ? "month"
              : "all";
          const sortParam = sort === "recent" ? "date" : "view";

          const res = await invoke<{
            clips: any[];
            next_cursor?: string | null;
          }>("get_kick_clips", {
            slug: cleanLogin,
            time: timeParam,
            sort: sortParam,
            cursor: activeCursor || null,
          });

          const newClips: ClipItem[] = (res.clips || []).map((c: any) => ({
            id: c.id,
            title: c.title,
            duration_seconds: c.duration,
            thumbnail_url: c.thumbnail,
            created_at: new Date(c.created_at).toLocaleDateString(),
            raw_date: c.created_at,
            view_count: c.views,
            clip_url: c.clip_url,
          }));

          setClips((prev) => {
            if (!isLoadMore) return newClips;
            const seen = new Set(prev.map((item) => item.id));
            const merged = [...prev];
            for (const nc of newClips) {
              if (!seen.has(nc.id)) {
                seen.add(nc.id);
                merged.push(nc);
              }
            }
            return merged;
          });

          setHasMoreClips(!!res.next_cursor && newClips.length > 0);
          updateClipsCursor(res.next_cursor || null);
        }
      } catch (err) {
        console.warn("Error cargando clips:", err);
        if (!isLoadMore) {
          showToast(
            `Error cargando clips (${targetPlatform === "kick" ? "Kick" : "Twitch"})`,
            typeof err === "string" ? err : String(err),
            "error"
          );
        }
      } finally {
        if (isLoadMore) {
          setClipsLoadingMore(false);
        } else {
          setClipsLoading(false);
        }
      }
    },
    []
  );

  const filteredClips = useMemo(() => {
    let result = [...clips];
    if (clipSearchText.trim()) {
      const low = clipSearchText.toLowerCase();
      result = result.filter(
        (c) =>
          c.title.toLowerCase().includes(low) ||
          (c.curator_name && c.curator_name.toLowerCase().includes(low))
      );
    }
    if (clipSortOrder === "recent") {
      result.sort((a, b) => {
        const ta = Date.parse(a.raw_date || "") || 0;
        const tb = Date.parse(b.raw_date || "") || 0;
        if (tb !== ta) return tb - ta;
        return (b.view_count || 0) - (a.view_count || 0);
      });
    } else {
      result.sort((a, b) => {
        const va = a.view_count || 0;
        const vb = b.view_count || 0;
        if (vb !== va) return vb - va;
        const ta = Date.parse(a.raw_date || "") || 0;
        const tb = Date.parse(b.raw_date || "") || 0;
        return tb - ta;
      });
    }
    return result;
  }, [clips, clipSearchText, clipSortOrder]);

  // Infinite Scroll Trigger for Clips
  useEffect(() => {
    const sentinel = clipsSentinelRef.current;
    if (!sentinel || !hasMoreClips || clipsLoading || clipsLoadingMore || !channel || channelSubTab !== "clips") {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMoreClips && !clipsLoading && !clipsLoadingMore) {
          fetchChannelClips(
            channel.login,
    platform === "kick" ? "kick" : "twitch",
            clipFilterPeriod,
            clipSortOrder,
            true
          );
        }
      },
      { rootMargin: "300px", threshold: 0.1 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreClips, clipsLoading, clipsLoadingMore, channel, platform, clipFilterPeriod, clipSortOrder, channelSubTab, fetchChannelClips]);

  // Following / Saved Channels Filter Bar (matching image 4)
  const [followingSearch, setFollowingSearch] = useState("");
  const [followingPlatform, setFollowingPlatform] = useState<"all" | "twitch" | "kick" | "tiktok">("all");
  const [followingStatus, setFollowingStatus] = useState<"all" | "live" | "offline">("all");
  const [followingSort, setFollowingSort] = useState<"live_first" | "az" | "followers">("live_first");
  const [savedStatusList, setSavedStatusList] = useState<SavedChannelLiveStatus[]>([]);
  const [savedLoading, setSavedLoading] = useState(false);

  // 24/7 Daemon Watch Rules
  const [daemonTargets, setDaemonTargets] = useState<WatchTarget[]>([]);
  const [newRuleChannel, setNewRuleChannel] = useState("");
  const [newRulePlatform, setNewRulePlatform] = useState<"twitch" | "kick" | "tiktok" | "youtube">("twitch");
  const [newRuleQuality, setNewRuleQuality] = useState("source");
  const [newRuleGame, setNewRuleGame] = useState("");
  const [newRuleTitleFilter, setNewRuleTitleFilter] = useState("");
  const [newRuleAdHandling, setNewRuleAdHandling] = useState<"global" | "skip" | "keep">("global");
  const [newRuleRecordMode, setNewRuleRecordMode] = useState<"live" | "dvr_from_start" | "notify_only">("live");
  const [newRuleFormat, setNewRuleFormat] = useState<"global" | OutputFormatOption>("global");
  const [newRuleStableSync, setNewRuleStableSync] = useState(false);
  const [newRuleUseTemplate, setNewRuleUseTemplate] = useState(true);
  const [newRuleTemplate, setNewRuleTemplate] = useState("");
  const [newRuleWebhook, setNewRuleWebhook] = useState("");
  const [newRuleSaveDir, setNewRuleSaveDir] = useState("");
  const [newRuleMinDurationSecs, setNewRuleMinDurationSecs] = useState<number>(180);
  const [daemonMessage, setDaemonMessage] = useState<string | null>(null);
  const [daemonChecking, setDaemonChecking] = useState(false);
  const [daemonAdvancedOpen, setDaemonAdvancedOpen] = useState(false);
  const [editingDaemonRule, setEditingDaemonRule] = useState<WatchTarget | null>(null);
  const [daemonSortMode, setDaemonSortMode] = useState<"manual" | "active_first">(() => {
    try {
      return localStorage.getItem("twikhub_daemon_sort_mode") === "active_first" ? "active_first" : "manual";
    } catch {
      return "manual";
    }
  });
  const [draggingDaemonId, setDraggingDaemonId] = useState<string | null>(null);
  const [dragOverDaemonId, setDragOverDaemonId] = useState<string | null>(null);
  const [daemonGroupFilter, setDaemonGroupFilter] = useState<string>("all");
  const [tiktokConnected, setTiktokConnected] = useState(false);
  const [detectedM3u8History, setDetectedM3u8History] = useState<LiveM3u8DetectedEvent[]>(() => {
    try {
      const raw = localStorage.getItem("twikhub_detected_m3u8_v1");
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [manualM3u8Url, setManualM3u8Url] = useState("");
  const [manualM3u8Title, setManualM3u8Title] = useState("");
  const [manualM3u8LiveTrack, setManualM3u8LiveTrack] = useState(true);
  const [discoverM3u8State, setDiscoverM3u8State] = useState<{
    loading: boolean;
    links: LiveM3u8Links | null;
    error: string | null;
  } | null>(null);
  const [liveTick, setLiveTick] = useState<number>(Date.now());
  const [speedDrafts, setSpeedDrafts] = useState<Record<string, string>>({});
  const [orphanCaptures, setOrphanCaptures] = useState<OrphanCaptureItem[]>([]);
  const [scanningOrphans, setScanningOrphans] = useState(false);
  const [orphanBannerDismissed, setOrphanBannerDismissed] = useState(false);
  const [selectedLibraryPaths, setSelectedLibraryPaths] = useState<Record<string, boolean>>({});
  const [libraryTargetFormat, setLibraryTargetFormat] = useState<OutputFormatOption>("mov_pcm");
  const [libraryStableSync, setLibraryStableSync] = useState(false);
  const [studioExportFormat, setStudioExportFormat] = useState<"mp4" | "mov_pcm" | "mov_pcm24">("mp4");

  useEffect(() => {
    const needsLiveTick =
      activeTab === "discover" ||
      activeTab === "saved" ||
      activeTab === "daemon" ||
      activeTab === "queue";
    if (!needsLiveTick) return;

    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        setLiveTick(Date.now());
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [activeTab]);

  // Estudio de Encuadre Pro (Lienzo DaVinci Multi-Capa, Multi-Corte & Diseños)
  const [clipInput, setClipInput] = useState("");
  const [clipStart, setClipStart] = useState(0);
  const [clipEnd, setClipEnd] = useState(30);
  const [clipSegments, setClipSegments] = useState<StudioClipSegment[]>([
    { id: "seg_0", start: 0, end: 30 },
  ]);
  const [isClipping, setIsClipping] = useState(false);
  const [clipMessage, setClipMessage] = useState("");
  const loadedStudioPathRef = useRef<string>("");
  const [showSafeZones, setShowSafeZones] = useState(true);
  const [showCenterGuides, setShowCenterGuides] = useState(true);
  const [showThirdsGuides, setShowThirdsGuides] = useState(false);

  const [activeLayoutId, setActiveLayoutId] = useState<QuickLayoutId>("davinci_fit");
  const [studioComp, setStudioCompRaw] = useState<StudioComposition>(() =>
    buildPresetComposition("davinci_fit")
  );
  const studioPastRef = useRef<StudioComposition[]>([]);
  const studioFutureRef = useRef<StudioComposition[]>([]);
  const studioLastPushMsRef = useRef<number>(0);

  const setStudioComp = useCallback(
    (updater: StudioComposition | ((prev: StudioComposition) => StudioComposition)) => {
      setStudioCompRaw((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (next === prev) return prev;
        const now = Date.now();
        if (now - studioLastPushMsRef.current > 350 || studioPastRef.current.length === 0) {
          studioPastRef.current = [...studioPastRef.current.slice(-39), prev];
        }
        studioLastPushMsRef.current = now;
        studioFutureRef.current = [];
        return next;
      });
    },
    []
  );

  const handleStudioUndo = useCallback(() => {
    const past = studioPastRef.current;
    if (past.length === 0) return;
    const prevState = past[past.length - 1];
    studioPastRef.current = past.slice(0, -1);
    setStudioCompRaw((curr) => {
      studioFutureRef.current = [curr, ...studioFutureRef.current.slice(0, 39)];
      return prevState;
    });
    showToast("Deshacer", "Cambio revertido en Clip Studio", "info");
  }, []);

  const handleStudioRedo = useCallback(() => {
    const future = studioFutureRef.current;
    if (future.length === 0) return;
    const nextState = future[0];
    studioFutureRef.current = future.slice(1);
    setStudioCompRaw((curr) => {
      studioPastRef.current = [...studioPastRef.current.slice(-39), curr];
      return nextState;
    });
    showToast("Rehacer", "Cambio restaurado en Clip Studio", "info");
  }, []);
  const [studioSelected, setStudioSelected] = useState<StudioSelection>({
    kind: "video",
    id: "base_full",
  });
  const [sourcePickLayerId, setSourcePickLayerId] = useState<string | null>(null);

  // Subtitles (Whisper AI + static fallback)
  const [subtitleText, setSubtitleText] = useState("ESTE CLIP ES ÉPICO");
  const [subtitleStyle, setSubtitleStyle] = useState<"hormozi" | "mrbeast" | "kick" | "purple_badge" | "minimal">("hormozi");
  const [subtitleY, setSubtitleY] = useState(1400);

  // AI Subtitles (Whisper & Dynamic Karaoke)
  const [aiSubsPhrases, setAiSubsPhrases] = useState<any[]>([]);
  const [aiSubsAssPath, setAiSubsAssPath] = useState<string | null>(null);
  const [aiSubsSrtPath, setAiSubsSrtPath] = useState<string | null>(null);
  const [isAiSubModalOpen, setIsAiSubModalOpen] = useState<boolean>(false);
  const [videoModalSnapshot, setVideoModalSnapshot] = useState<string | null>(null);
  const [activeSubConfig, setActiveSubConfig] = useState<SubtitleStyleConfig>(PRESET_STYLES.hormozi);

  const captureCurrentVideoSnapshot = (): string | null => {
    if (!videoPlayerRef.current) return null;
    try {
      const video = videoPlayerRef.current;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        const canvas = document.createElement("canvas");
        canvas.width = Math.min(540, video.videoWidth);
        canvas.height = Math.round(canvas.width * (video.videoHeight / video.videoWidth));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL("image/jpeg", 0.75);
        }
      }
    } catch (e) {
      // CORS or canvas error fallback
    }
    return null;
  };

  // Video Media, Player & Hype Highlights
  const [videoMeta, setVideoMeta] = useState<{ duration_seconds: number; width: number; height: number; fps: number } | null>(null);
  const [currentFrameBase64, setCurrentFrameBase64] = useState<string | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playOnlyRange, setPlayOnlyRange] = useState(false);
  const [videoAssetUrl, setVideoAssetUrl] = useState("");
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);
  const [localHypeMoments, setLocalHypeMoments] = useState<Array<{ start_seconds: number; end_seconds: number; intensity: number; label: string }>>([]);
  const [selectedMomentIndex, setSelectedMomentIndex] = useState<number>(-1);
  const [timelineZoom, setTimelineZoom] = useState<number>(1);
  const [viewCenterSec, setViewCenterSec] = useState<number>(0);
  const [hypeDetectProgress, setHypeDetectProgress] = useState<number>(0);
  const [waveformData, setWaveformData] = useState<number[]>([]);
  const [maxClipsFilter, setMaxClipsFilter] = useState<number>(8);
  const [manualInText, setManualInText] = useState("");
  const [manualOutText, setManualOutText] = useState("");
  const [isEditingIn, setIsEditingIn] = useState(false);
  const [isEditingOut, setIsEditingOut] = useState(false);
  const [timelineDrag, setTimelineDrag] = useState<{
    type: "start" | "end" | "body" | "seek" | "minimap" | "playhead";
    startX: number;
    initialStart: number;
    initialEnd: number;
    initialCenter: number;
  } | null>(null);
  const timelineTrackRef = useRef<HTMLDivElement>(null);
  const timelineScrollRef = useRef<HTMLDivElement>(null);
  const [isDetectingHype, setIsDetectingHype] = useState(false);
  const [hypeElapsedSec, setHypeElapsedSec] = useState(0);
  const [config, setConfig] = useState<AppConfig | null>(null);

  const studioShortcuts: StudioShortcutsConfig = useMemo(
    () => ({
      ...DEFAULT_STUDIO_SHORTCUTS,
      ...(config?.studio_shortcuts || {}),
    }),
    [config?.studio_shortcuts]
  );

  const totalClipDuration = useMemo(
    () => clipSegments.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0),
    [clipSegments]
  );

  const clipElapsedSec = useMemo(() => {
    let acc = 0;
    for (const seg of clipSegments) {
      if (currentTimeSec >= seg.end) {
        acc += Math.max(0, seg.end - seg.start);
      } else if (currentTimeSec > seg.start) {
        acc += currentTimeSec - seg.start;
        break;
      } else {
        break;
      }
    }
    return acc;
  }, [clipSegments, currentTimeSec]);

  // Progreso de exportación de subtítulos alfa (ProRes 4444)
  const [isExportingAlpha, setIsExportingAlpha] = useState(false);
  const [standaloneAlphaExporting, setStandaloneAlphaExporting] = useState(false);
  const [hasOpenedSubtitlesStudio, setHasOpenedSubtitlesStudio] = useState(false);
  const [subtitleFps, setSubtitleFps] = useState<number | "auto">("auto");
  const [alphaProgress, setAlphaProgress] = useState<{
    percent: number;
    current_seconds: number;
    total_seconds: number;
    fps: number;
    status: string;
  } | null>(null);

  // Progreso en tiempo real de Encuadre Pro (FFmpeg pipe)
  const [proClipProgress, setProClipProgress] = useState<{
    percent: number;
    current_seconds: number;
    total_seconds: number;
    fps: number;
    status: string;
  } | null>(null);

  const effectiveMoments = useMemo(() => {
    if (maxClipsFilter > 0) {
      return localHypeMoments.slice(0, maxClipsFilter);
    }
    return localHypeMoments;
  }, [localHypeMoments, maxClipsFilter]);

  // Ajustes SubTabs & Extended Config
  const [settingsSubTab, setSettingsSubTab] = useState<"general" | "accounts" | "modules" | "storage" | "templates" | "advanced" | "web">("general");
  const [speedLimitMbps, setSpeedLimitMbps] = useState("0");
  const [postDownloadScript, setPostDownloadScript] = useState("");
  const prevLiveMapRef = useRef<Map<string, boolean> | null>(null);
  const notifiedDlIdsRef = useRef<Set<string>>(new Set());
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const requestAppConfirm = useCallback(
    (title: string, message: string, confirmLabel = "Continuar"): Promise<boolean> => {
      return new Promise((resolve) => {
        setConfirmDialog({ title, message, confirmLabel, resolve });
      });
    },
    []
  );

  const handleUpdateGlobalSpeedLimit = useCallback(
    async (rawVal: string | number, applyToAllActive = false) => {
      const strVal = typeof rawVal === "number" ? String(rawVal) : rawVal;
      setSpeedLimitMbps(strVal);
      const parsed = parseFloat(strVal);
      const limit = isNaN(parsed) || parsed <= 0 ? 0 : parsed;
      if (config) {
        setConfig({ ...config, speed_limit_mbps: limit });
      }
      try {
        await invoke("set_global_speed_limit", {
          speedLimitMbS: limit,
          applyToAllActive,
        });
      } catch (err) {
        console.warn("Error actualizando límite global de velocidad:", err);
      }
    },
    [config]
  );

  const [compressModalItem, setCompressModalItem] = useState<{ title?: string; file_path: string } | null>(null);
  const [editingCompressJobId, setEditingCompressJobId] = useState<string | null>(null);
  const [compressQueue, setCompressQueue] = useState<CompressQueueJob[]>(() => {
    try {
      const raw = localStorage.getItem("twikhub_compress_queue_v1");
      if (!raw) return [];
      const parsed = JSON.parse(raw) as CompressQueueJob[];
      if (!Array.isArray(parsed)) return [];
      return parsed.map((j) =>
        j.status === "compressing" || j.status === "paused"
          ? { ...j, status: "pending", progressPercent: 0, statusText: `En espera · ${j.filePath}` }
          : j
      );
    } catch {
      return [];
    }
  });
  const [compressCustomPresets, setCompressCustomPresets] = useState<CompressCustomPreset[]>(() => {
    try {
      const raw = localStorage.getItem("twikhub_compress_presets_v1");
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [isCompressQueueRunning, setIsCompressQueueRunning] = useState(false);
  const [isCompressPaused, setIsCompressPaused] = useState(false);
  const [pauseAfterCurrent, setPauseAfterCurrent] = useState(false);
  const [compressQueueOutputDir, setCompressQueueOutputDir] = useState("");
  const [compressQueueOnComplete, setCompressQueueOnComplete] = useState<"none" | "notify" | "sleep">("notify");
  const [compressLowPriority, setCompressLowPriority] = useState<boolean>(true);
  const [compressOutputNameTemplate, setCompressOutputNameTemplate] = useState<CompressOutputNameTemplate>("codec");
  const compressQueueStopRef = useRef(false);
  const compressPauseAfterCurrentRef = useRef(false);
  compressPauseAfterCurrentRef.current = pauseAfterCurrent;
  const compressQueueRef = useRef<CompressQueueJob[]>([]);
  compressQueueRef.current = compressQueue;
  const compressQueueOutputDirRef = useRef("");
  compressQueueOutputDirRef.current = compressQueueOutputDir;
  const compressQueueOnCompleteRef = useRef<"none" | "notify" | "sleep">("notify");
  compressQueueOnCompleteRef.current = compressQueueOnComplete;
  const compressLowPriorityRef = useRef(true);
  compressLowPriorityRef.current = compressLowPriority;
  const compressOutputNameTemplateRef = useRef<CompressOutputNameTemplate>("codec");
  compressOutputNameTemplateRef.current = compressOutputNameTemplate;

  const buildQuickCompressRequest = useCallback(
    (preset: QuickPresetId, durationSeconds?: number): CustomCompressRequest => {
      const baseCrf = configRef.current?.compression_crf ?? 21;
      switch (preset) {
        case "smart_2gb":
          return {
            mode: "target_mb",
            codec: "hevc",
            targetMb: 1950,
            label: "🧠 Inteligente <2GB (Auto)",
            smart2gb: true,
            options: { encoder_preset: "medium", bit_depth: "10bit", audio_mode: "aac_192", container: "mp4" },
          };
        case "telegram_2gb": {
          const isLong = (durationSeconds || 0) > 10800;
          return {
            mode: "target_mb",
            codec: "hevc",
            targetMb: 1950,
            label: isLong ? "Telegram <2GB (720p30 10-bit)" : "Telegram <2GB (HEVC 10-bit)",
            options: isLong
              ? { encoder_preset: "medium", bit_depth: "10bit", max_height: 720, max_fps: 30, fps_mode: "peak", audio_mode: "aac_128", container: "mp4" }
              : { encoder_preset: "medium", bit_depth: "10bit", audio_mode: "aac_192", container: "mp4" },
          };
        }
        case "discord_10mb":
          return {
            mode: "target_mb",
            codec: "hevc",
            targetMb: 9.5,
            label: "Discord (< 10 MB • HEVC 10-bit)",
            options: { encoder_preset: "slow", bit_depth: "10bit", max_height: 720, max_fps: 30, fps_mode: "peak", audio_mode: "aac_96", audio_channels: "stereo", container: "mp4" },
          };
        case "discord_25mb":
          return {
            mode: "target_mb",
            codec: "h264",
            targetMb: 24.0,
            label: "Discord (< 25 MB • H.264)",
            options: { encoder_preset: "medium", audio_mode: "aac_128", container: "mp4" },
          };
        case "whatsapp_16mb":
          return {
            mode: "target_mb",
            codec: "h264",
            targetMb: 15.5,
            label: "WhatsApp (< 16 MB • 720p)",
            options: { encoder_preset: "medium", max_height: 720, max_fps: 30, fps_mode: "peak", audio_mode: "aac_96", audio_channels: "stereo", container: "mp4" },
          };
        case "master_hevc_10bit":
          return {
            mode: "quality",
            codec: "hevc",
            crf: 20,
            label: "Maestro HEVC 10-bit (RF 20)",
            options: { encoder_preset: "slow", bit_depth: "10bit", scale_algorithm: "lanczos", audio_mode: "aac_192", container: "mp4" },
          };
        case "web_1080p30":
          return {
            mode: "quality",
            codec: "h264",
            crf: 22,
            label: "Web 1080p30 (H.264 RF 22)",
            options: { encoder_preset: "medium", max_height: 1080, max_fps: 30, fps_mode: "peak", scale_algorithm: "lanczos", audio_mode: "aac_128", container: "mp4" },
          };
        case "av1_10bit":
        case "av1":
          return {
            mode: "quality",
            codec: "av1",
            crf: 24,
            label: "AV1 10-bit (Ultra ahorro)",
            options: { encoder_preset: "medium", bit_depth: "10bit", scale_algorithm: "lanczos", audio_mode: "opus_96", container: "mp4" },
          };
        case "hevc":
          return { mode: "quality", codec: "hevc", crf: baseCrf, label: `HEVC · RF ${baseCrf}` };
        default:
          return { mode: "quality", codec: "h264", crf: baseCrf, label: `H.264 · RF ${baseCrf}` };
      }
    },
    []
  );

  useEffect(() => {
    try {
      localStorage.setItem("twikhub_compress_queue_v1", JSON.stringify(compressQueue));
    } catch {
      // ignore quota errors
    }
  }, [compressQueue]);

  useEffect(() => {
    try {
      localStorage.setItem("twikhub_compress_presets_v1", JSON.stringify(compressCustomPresets));
    } catch {
      // ignore quota errors
    }
  }, [compressCustomPresets]);

  const handleCompressLibraryVideo = useCallback(
    async (
      item: { title?: string; file_path: string },
      preset: "h264" | "hevc" | "discord_25mb" | CustomCompressRequest
    ) => {
      if (!item?.file_path) return;
      const inputPath = item.file_path;
      const baseTitle = item.title || inputPath.split(/[\\/]/).pop() || "Vídeo";
      const isCustom = typeof preset === "object";
      const ext = isCustom && preset.options?.container ? preset.options.container : "mp4";
      const suffix = isCustom
        ? `_${preset.codec}_${preset.targetMb ? Math.round(preset.targetMb) + "mb" : "custom"}`
        : preset === "discord_25mb"
        ? "_discord25mb"
        : preset === "hevc"
        ? "_hevc"
        : "_opt";
      const replaced = inputPath.replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, `${suffix}.${ext}`);
      const outputPath = replaced !== inputPath ? replaced : `${inputPath}${suffix}.${ext}`;
      const mode = isCustom ? preset.mode : preset === "discord_25mb" ? "target_mb" : "quality";
      const codec = isCustom ? preset.codec : preset === "hevc" ? "hevc" : "h264";
      const activeCfg = configRef.current || config;
      const crf = isCustom ? (preset.crf ?? activeCfg?.compression_crf ?? 21) : (activeCfg?.compression_crf ?? 21);
      const targetMb = isCustom ? (preset.targetMb ?? null) : preset === "discord_25mb" ? 24.0 : null;
      const label = isCustom
        ? preset.label
        : preset === "discord_25mb"
        ? "Discord <25MB"
        : preset === "hevc"
        ? "H.265/HEVC"
        : "H.264 Opt.";
      const jobId = `comp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      setDownloads((prev) => ({
        ...prev,
        [jobId]: {
          id: jobId,
          downloaded_bytes: 0,
          total_bytes: 0,
          downloaded_segments: 0,
          total_segments: 1,
          speed_mbps: 0,
  percentage: 5,
          status: `Comprimiendo (${label})...`,
          is_finished: false,
          title: `${baseTitle} [${label}]`,
          channel_name: "Compresor FFmpeg",
          content_type: "Compresión",
          resolution: label,
          added_at: nextDownloadOrderTimestamp(),
        },
      }));

      showToast("Compresión Iniciada", `Optimizando "${baseTitle}" (${label})...`, "info");
      let unlisten: (() => void) | undefined;
      try {
        unlisten = await listen<{ job_id?: string; percent: number; output_bytes?: number; status: string }>("video-compress-progress", (ev) => {
          if (ev.payload.job_id && ev.payload.job_id !== jobId) return;
          setDownloads((prev) => {
            const cur = prev[jobId];
            if (!cur || cur.is_finished) return prev;
            return {
              ...prev,
              [jobId]: {
                ...cur,
        percentage: Math.max(1, Math.min(99, ev.payload.percent || cur.percentage)),
                downloaded_bytes: ev.payload.output_bytes ?? cur.downloaded_bytes,
                status: ev.payload.status || cur.status,
              },
            };
          });
        });

        const res = await invoke<{
          output_path: string;
          original_bytes: number;
          compressed_bytes: number;
          saved_percent: number;
          kept_original: boolean;
          encoder_used: string;
        }>("compress_video_file", {
          jobId,
          inputPath,
          outputPath,
          mode,
          codec,
          crf,
          targetMb,
          options: isCustom ? preset.options ?? null : null,
        });

        if (res.kept_original) {
          setDownloads((prev) => ({
            ...prev,
            [jobId]: {
              ...prev[jobId],
      percentage: 100,
              is_finished: true,
              file_path: res.output_path,
              status: "Original conservado (ya está muy comprimido)",
            },
          }));
          showToast(
            "Original Conservado",
            "El vídeo original ya estaba muy optimizado; no se guardó copia más grande.",
            "info"
          );
        } else {
          const origMb = (res.original_bytes / (1024 * 1024)).toFixed(1);
          const newMb = (res.compressed_bytes / (1024 * 1024)).toFixed(1);
          setDownloads((prev) => ({
            ...prev,
            [jobId]: {
              ...prev[jobId],
      percentage: 100,
              is_finished: true,
              file_path: res.output_path,
              downloaded_bytes: res.compressed_bytes,
              total_bytes: res.compressed_bytes,
              status: `✅ ${origMb} MB → ${newMb} MB (-${res.saved_percent.toFixed(1)}%) [${res.encoder_used}]`,
            },
          }));
          showToast(
            "Vídeo Comprimido",
            `${origMb} MB → ${newMb} MB (${res.saved_percent.toFixed(1)}% menos) con ${res.encoder_used}`,
            "success"
          );
        }
      } catch (err: any) {
        const msg = String(err || "");
        const wasCancelled = msg.toLowerCase().includes("cancelad");
        setDownloads((prev) => ({
          ...prev,
          [jobId]: {
            ...prev[jobId],
            is_finished: true,
            is_error: !wasCancelled,
            status: wasCancelled ? "Compresión cancelada" : `Error al comprimir: ${msg}`,
          },
        }));
        if (wasCancelled) {
          showToast("Compresión Cancelada", `Se detuvo la compresión de "${baseTitle}".`, "info");
        } else {
          showToast("Error al Comprimir", msg, "error");
        }
      } finally {
        if (unlisten) unlisten();
      }
    },
    [config]
  );

  const enqueueCompressItem = useCallback(
    (
      item: { title?: string; file_path: string },
      customReq?: CustomCompressRequest,
      analysis?: VideoCompressionAnalysis
    ) => {
      if (!item?.file_path) return;
      const defaultCodec: "h264" | "hevc" =
        configRef.current?.video_codec_preference === "h264" ? "h264" : "hevc";
      const crf = configRef.current?.compression_crf ?? 21;
      const req: CustomCompressRequest = customReq || {
        mode: "quality",
        codec: defaultCodec,
        crf,
        label: `${defaultCodec.toUpperCase()} · Calidad CRF ${crf}`,
      };
      const title = item.title || item.file_path.split(/[\\/]/).pop() || "Vídeo";
      const newJob: CompressQueueJob = {
        id: `cq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title,
        filePath: item.file_path,
        request: req,
        configured: Boolean(customReq),
        status: "pending",
progressPercent: 0,
        statusText: `En espera · ${item.file_path}`,
        originalBytes: analysis?.file_size_bytes,
        durationSeconds: analysis?.duration_seconds,
        resolution: analysis ? `${analysis.width}×${analysis.height}` : undefined,
      };
      setCompressQueue((prev) => [...prev, newJob]);
      showToast("Añadido a Cola de Compresión", `"${title}" listo para configurar o iniciar.`, "success");
    },
    []
  );

  const handleAddLocalVideosToCompressQueue = useCallback(async () => {
    try {
      const files = await invoke<string[]>("open_multiple_videos_dialog");
      if (!files || files.length === 0) return;
      const defaultCodec: "h264" | "hevc" =
        configRef.current?.video_codec_preference === "h264" ? "h264" : "hevc";
      const crf = configRef.current?.compression_crf ?? 21;
      const newJobs: CompressQueueJob[] = files.map((filePath, idx) => {
        const title = filePath.split(/[\\/]/).pop() || `Vídeo ${idx + 1}`;
        return {
          id: `cq_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
          title,
          filePath,
          request: {
            mode: "quality",
            codec: defaultCodec,
            crf,
            label: `${defaultCodec.toUpperCase()} · Calidad CRF ${crf}`,
          },
          configured: false,
          status: "pending",
  progressPercent: 0,
          statusText: `En espera · ${filePath}`,
        };
      });
      setCompressQueue((prev) => [...prev, ...newJobs]);
      showToast("Vídeos Agregados", `${newJobs.length} vídeo(s) agregados a la cola de compresión.`, "success");
    } catch (e) {
      showToast("Error", `No se pudieron seleccionar vídeos: ${e}`, "error");
    }
  }, []);

  const handleAddPathsToCompressQueue = useCallback(async (rawPaths: string[]) => {
    try {
      const files = await invoke<string[]>("scan_folder_videos", { paths: rawPaths });
      if (!files || files.length === 0) {
        showToast("Sin vídeos", "No se encontraron archivos de vídeo compatibles en la selección.", "info");
        return;
      }
      const defaultCodec: "h264" | "hevc" =
        configRef.current?.video_codec_preference === "h264" ? "h264" : "hevc";
      const crf = configRef.current?.compression_crf ?? 21;
      const existingPaths = new Set(compressQueueRef.current.map((j) => j.filePath.toLowerCase()));
      const uniqueFiles = files.filter((f) => !existingPaths.has(f.toLowerCase()));
      if (uniqueFiles.length === 0) {
        showToast("Ya en cola", "Los vídeos seleccionados ya están en la cola de compresión.", "info");
        return;
      }
      const newJobs: CompressQueueJob[] = uniqueFiles.map((filePath, idx) => {
        const title = filePath.split(/[\\/]/).pop() || `Vídeo ${idx + 1}`;
        return {
          id: `cq_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
          title,
          filePath,
          request: {
            mode: "quality",
            codec: defaultCodec,
            crf,
            label: `${defaultCodec.toUpperCase()} · Calidad CRF ${crf}`,
          },
          configured: false,
          status: "pending",
  progressPercent: 0,
          statusText: `En espera · ${filePath}`,
        };
      });
      setCompressQueue((prev) => [...prev, ...newJobs]);
      showToast("Vídeos Agregados", `${newJobs.length} vídeo(s) agregados a la cola.`, "success");
    } catch (e) {
      showToast("Error", `No se pudieron escanear los archivos: ${e}`, "error");
    }
  }, []);

  const handleStartCompressQueue = useCallback(async () => {
    if (isCompressQueueRunning) return;
    compressQueueStopRef.current = false;
    setIsCompressPaused(false);
    setIsCompressQueueRunning(true);

    try {
      while (!compressQueueStopRef.current) {
        const nextJob = compressQueueRef.current.find((j) => j.status === "pending");
        if (!nextJob) break;

        const jobId = nextJob.id;
        const inputPath = nextJob.filePath;
        let req = nextJob.request;
        let effectiveOptions = {
          ...(req.options || {}),
          low_priority: req.options?.low_priority ?? compressLowPriorityRef.current,
        };

        if (req.smart2gb) {
          setCompressQueue((prev) =>
            prev.map((j) =>
              j.id === jobId
                ? {
                    ...j,
                    status: "compressing",
                    progressPercent: 1,
                    speed: 0,
                    etaSeconds: 0,
                    statusText: "🧠 Iniciando análisis inteligente en todo el vídeo...",
                  }
                : j
            )
          );
          let unlistenSmart: (() => void) | null = null;
          try {
            unlistenSmart = await listen<SmartCompressProgress>("smart-compress-progress", (ev) => {
              if (ev.payload?.job_id !== jobId) return;
              const scaledPct = Math.max(1, Math.min(12, Math.round((ev.payload.percent || 0) * 0.12)));
              setCompressQueue((prev) =>
                prev.map((j) =>
                  j.id === jobId
                    ? {
                        ...j,
                        progressPercent: scaledPct,
                        statusText: `🧠 ${ev.payload.stage} (${Math.round(ev.payload.percent)}%)`,
                      }
                    : j
                )
              );
            });
            const plan = await invoke<SmartCompress2GbPlan>("plan_smart_2gb_compression", {
              jobId,
              inputPath,
            });
            effectiveOptions = {
              ...effectiveOptions,
              encoder_preset: effectiveOptions.encoder_preset || "medium",
              bit_depth: plan.bit_depth,
              max_height: plan.max_height,
              max_fps: plan.max_fps,
              fps_mode: "peak",
              audio_mode: plan.audio_mode as typeof effectiveOptions.audio_mode,
              container: "mp4",
            };
            req = {
              mode: "target_mb",
              codec: plan.codec,
              targetMb: plan.target_mb,
              label: plan.summary_label,
              smart2gb: false,
              options: effectiveOptions,
            };
            setCompressQueue((prev) =>
              prev.map((j) =>
                j.id === jobId
                  ? {
                      ...j,
                      request: req,
                      statusText: `${plan.summary_label} • ${plan.complexity_label}`,
                    }
                  : j
              )
            );
          } catch (smartErr) {
            console.warn("Smart 2GB analysis failed, falling back to default <2GB:", smartErr);
          } finally {
            if (unlistenSmart) unlistenSmart();
          }
        }

        const ext = req.options?.container || "mp4";
        const customDir = compressQueueOutputDirRef.current.trim();
        const nameTpl = compressOutputNameTemplateRef.current;
        const suffix =
          nameTpl === "clean" && customDir
            ? ""
            : nameTpl === "compressed"
            ? "_compressed"
            : `_${req.codec}_${req.targetMb ? Math.round(req.targetMb) + "mb" : "opt"}`;
        const fileNameOnly = inputPath.split(/[\\/]/).pop() || "video.mp4";
        const baseOutName = fileNameOnly.replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, `${suffix}.${ext}`);
        const sep = inputPath.includes("\\") ? "\\" : "/";
        const outPath = customDir
          ? `${customDir.replace(/[\\/]+$/, "")}${sep}${baseOutName === fileNameOnly ? `${fileNameOnly}${suffix}.${ext}` : baseOutName}`
          : (() => {
              const replaced = inputPath.replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, `${suffix}.${ext}`);
              return replaced !== inputPath ? replaced : `${inputPath}${suffix}.${ext}`;
            })();

        setCompressQueue((prev) =>
  prev.map((j) =>
            j.id === jobId
              ? { ...j, status: "compressing", progressPercent: Math.max(2, j.progressPercent || 0), speed: 0, etaSeconds: 0, statusText: `Comprimiendo (${req.label})...` }
              : j
          )
        );

        let unlisten: (() => void) | null = null;
        try {
          unlisten = await listen<{
            job_id: string;
    percent: number;
            fps: number;
            speed?: number;
            eta_seconds?: number;
            output_bytes: number;
            status: string;
          }>("video-compress-progress", (ev) => {
            if (ev.payload?.job_id !== jobId) return;
            setCompressQueue((prev) =>
      prev.map((j) =>
                j.id === jobId
                  ? {
                      ...j,
              progressPercent: Math.min(99, ev.payload.percent || j.progressPercent),
                      speed: ev.payload.speed ?? j.speed,
                      etaSeconds: ev.payload.eta_seconds ?? j.etaSeconds,
                      statusText: `${ev.payload.status}${ev.payload.fps > 0 ? ` • ${ev.payload.fps.toFixed(0)} fps` : ""}`,
                    }
                  : j
              )
            );
          });

          const res = await invoke<{
            output_path: string;
            original_bytes: number;
            compressed_bytes: number;
            saved_percent: number;
            kept_original: boolean;
            encoder_used: string;
          }>("compress_video_file", {
            jobId,
            inputPath,
            outputPath: outPath,
            mode: req.mode,
            codec: req.codec,
            crf: req.crf ?? configRef.current?.compression_crf ?? 21,
            targetMb: req.targetMb ?? null,
            options: effectiveOptions,
          });

          setCompressQueue((prev) =>
    prev.map((j) => {
              if (j.id !== jobId) return j;
              if (res.kept_original) {
                return {
                  ...j,
                  status: "kept_original",
          progressPercent: 100,
                  outputPath: res.output_path,
                  originalBytes: res.original_bytes,
                  compressedBytes: res.original_bytes,
                  savedPercent: 0,
                  encoderUsed: res.encoder_used,
                  statusText: "Original conservado (ya estaba optimizado)",
                };
              }
              const origMb = (res.original_bytes / (1024 * 1024)).toFixed(1);
              const newMb = (res.compressed_bytes / (1024 * 1024)).toFixed(1);
              return {
                ...j,
                status: "completed",
        progressPercent: 100,
                outputPath: res.output_path,
                originalBytes: res.original_bytes,
                compressedBytes: res.compressed_bytes,
                savedPercent: res.saved_percent,
                encoderUsed: res.encoder_used,
                statusText: `✅ ${origMb} MB → ${newMb} MB (-${res.saved_percent.toFixed(1)}%) [${res.encoder_used}]`,
              };
            })
          );
        } catch (err: any) {
          const msg = String(err || "");
          const wasCancelled = msg.toLowerCase().includes("cancelad");
          setCompressQueue((prev) =>
    prev.map((j) =>
              j.id === jobId
                ? {
                    ...j,
                    status: wasCancelled ? "cancelled" : "error",
                    statusText: wasCancelled ? "Cancelado por el usuario" : `Error: ${msg}`,
                  }
                : j
            )
          );
        } finally {
          if (unlisten) unlisten();
        }

        if (compressPauseAfterCurrentRef.current) {
          setPauseAfterCurrent(false);
          compressQueueStopRef.current = true;
          showToast("Cola Pausada", "Se completó el vídeo actual y la cola quedó en pausa.", "info");
          break;
        }
      }

      if (!compressQueueStopRef.current) {
        const doneAction = compressQueueOnCompleteRef.current;
        if (doneAction === "notify") {
          showToast("Cola de Compresión Finalizada", "Todos los vídeos en cola terminaron de procesarse.", "success", {
            actionLabel: "Ver en Compresor",
            onClick: () => setActiveTab("compressor"),
          });
          invoke("send_windows_notification", {
            req: {
              title: "TwikHub • Compresor",
              body: "Cola de compresión finalizada con éxito.",
              category: "download_complete",
            },
          }).catch(() => {});
        } else if (doneAction === "sleep") {
          invoke("trigger_system_action", { action: "sleep" }).catch(console.warn);
        }
      }
    } finally {
      setIsCompressQueueRunning(false);
      setIsCompressPaused(false);
    }
  }, [isCompressQueueRunning]);

  const handlePauseCompressNow = useCallback(async () => {
    const activeJob = compressQueueRef.current.find((j) => j.status === "compressing");
    if (!activeJob) return;
    const ok = await invoke<boolean>("pause_compress_job", { jobId: activeJob.id }).catch(() => false);
    if (ok) {
      setIsCompressPaused(true);
      setCompressQueue((prev) =>
prev.map((j) => (j.id === activeJob.id ? { ...j, status: "paused" } : j))
      );
      showToast("Compresión en Pausa", `Se suspendió "${activeJob.title}". Pulsa Reanudar para continuar.`, "info");
    } else {
      showToast("No disponible", "No se pudo suspender el proceso en este momento.", "info");
    }
  }, []);

  const handleResumeCompressQueue = useCallback(async () => {
    const pausedJob = compressQueueRef.current.find((j) => j.status === "paused");
    if (pausedJob) {
      const ok = await invoke<boolean>("resume_compress_job", { jobId: pausedJob.id }).catch(() => false);
      if (ok) {
        setIsCompressPaused(false);
        setCompressQueue((prev) =>
  prev.map((j) => (j.id === pausedJob.id ? { ...j, status: "compressing" } : j))
        );
        showToast("Compresión Reanudada", `Continuando "${pausedJob.title}".`, "success");
        return;
      }
    }
    handleStartCompressQueue();
  }, [handleStartCompressQueue]);

  const handleStopCompressQueue = useCallback(() => {
    compressQueueStopRef.current = true;
    setPauseAfterCurrent(false);
    setIsCompressPaused(false);
    const activeJob = compressQueueRef.current.find((j) => j.status === "compressing" || j.status === "paused");
    if (activeJob) {
      invoke("cancel_download", { id: activeJob.id }).catch(console.warn);
    }
    showToast("Deteniendo Cola", "Se canceló la compresión actual y se detuvo la cola.", "info");
  }, []);

  const handleConvertLibraryVideo = useCallback(
    async (
      item: { title?: string; file_path: string },
      targetFormat: "mp4" | "mov" | "mov_pcm" | "mov_pcm24",
      stableSync = false
    ) => {
      if (!item?.file_path) return;
      const fmt = targetFormat;
      const label = formatOutputLabel(fmt) + (stableSync ? " + CFR" : "");
      const jobId = `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const baseTitle = item.title || item.file_path.split(/[\\/]/).pop() || "Vídeo";

      setDownloads((prev) => ({
        ...prev,
        [jobId]: {
          id: jobId,
          downloaded_bytes: 0,
          total_bytes: 0,
          downloaded_segments: 0,
          total_segments: 1,
          speed_mbps: 0,
  percentage: 1,
          status: `Preparando conversión a ${label}...`,
          is_finished: false,
          title: `${baseTitle} [${label}]`,
          channel_name: "Conversión FFmpeg",
          content_type: "Conversión",
          resolution: fmt.toUpperCase(),
          added_at: nextDownloadOrderTimestamp(),
        },
      }));

      try {
        const res = await invoke<{
          file_path: string;
          file_name: string;
          duration_seconds: number;
          file_size_bytes: number;
        }>("enqueue_convert_video", {
          id: jobId,
          inputPath: item.file_path,
          targetFormat: fmt,
          stableSync,
        });
        setDownloads((prev) => ({
          ...prev,
          [jobId]: {
            ...prev[jobId],
            file_path: res.file_path,
            duration_seconds: res.duration_seconds || prev[jobId]?.duration_seconds,
          },
        }));
        showToast("Conversión Encolada", `Convirtiendo ${res.file_name} en segundo plano (${label})`, "info");
      } catch (err: any) {
        setDownloads((prev) => {
          const copy = { ...prev };
          delete copy[jobId];
          return copy;
        });
        showToast("Error al Convertir", String(err), "error");
      }
    },
    []
  );

  const checkDiskSpaceBeforeDownload = useCallback(async (dir: string): Promise<boolean> => {
    try {
      const check = await invoke<{ has_space: boolean; free_mb: number; total_mb: number }>("check_disk_space", {
path: dir,
        requiredMb: 1024,
      });
      if (check.free_mb > 0 && check.free_mb < 1024) {
        const proceed = await requestAppConfirm(
          "Espacio crítico en disco",
          `Solo quedan ${check.free_mb} MB libres en "${dir}". Una descarga larga podría quedarse sin espacio y fallar al finalizar. ¿Deseas continuar igualmente?`,
          "Continuar de todos modos"
        );
        return proceed;
      }
      if (check.free_mb > 0 && check.free_mb < 5120) {
        showToast(
          "Poco espacio en disco",
          `Quedan solo ${(check.free_mb / 1024).toFixed(1)} GB libres en ${dir}.`,
          "info"
        );
      }
    } catch {
      // Non-blocking fallback if drive check unavailable
    }
    return true;
  }, [requestAppConfirm]);

  const refreshOrphanCaptures = useCallback(
    async (cfgOverride?: AppConfig | null, showFeedback = false) => {
      const c = cfgOverride || config;
      if (!c) return;
      const dirs = Array.from(
        new Set(
          [
            c.download_dir,
            c.vod_download_dir,
            c.clip_download_dir,
            c.stream_download_dir,
            c.web_download_dir,
            ...(c.daemon_targets || []).map((t) => t.output_dir || ""),
            ...(daemonTargets || []).map((t) => t.output_dir || ""),
          ].filter((d): d is string => Boolean(d && d.trim()))
        )
      );
      if (dirs.length === 0) return;
      setScanningOrphans(true);
      try {
        const found = await invoke<OrphanCaptureItem[]>("scan_orphan_captures", { directories: dirs });
        setOrphanCaptures(found);
        if (found.length > 0) {
          setOrphanBannerDismissed(false);
        }
        if (showFeedback) {
          showToast(
            found.length > 0 ? "Temporales Detectados" : "Carpeta Limpia",
            found.length > 0
              ? `Se encontraron ${found.length} captura(s) temporal(es) recuperable(s).`
              : "No hay capturas temporales pendientes en tus carpetas.",
            "info"
          );
        }
      } catch (err) {
        if (showFeedback) {
          showToast("Error al Escanear Temporales", String(err), "error");
        }
      } finally {
        setScanningOrphans(false);
      }
    },
    [config]
  );

  const handleRescueOrphan = useCallback(
    async (orphan: OrphanCaptureItem, formatOverride?: OutputFormatOption) => {
      const jobId = `rescue_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setDownloads((prev) => ({
        ...prev,
        [jobId]: {
          id: jobId,
          downloaded_bytes: 0,
          total_bytes: orphan.size_bytes,
          downloaded_segments: 0,
          total_segments: 1,
          speed_mbps: 0,
  percentage: 5,
          status: "Rescatando captura temporal...",
          is_finished: false,
          title: `Rescate: ${orphan.target_name}`,
          channel_name: "Rescate Temporal",
          content_type: "Rescate",
          added_at: nextDownloadOrderTimestamp(),
        },
      }));
      try {
        const res = await invoke<{
          file_path: string;
          file_name: string;
          duration_seconds: number;
          file_size_bytes: number;
        }>("rescue_orphan_capture", {
          id: jobId,
          orphanPath: orphan.path,
          targetFormat: formatOverride || null,
        });
        setDownloads((prev) => ({
          ...prev,
          [jobId]: {
            ...prev[jobId],
            file_path: res.file_path,
            duration_seconds: res.duration_seconds || 0,
          },
        }));
        setOrphanCaptures((prev) => prev.filter((o) => o.path !== orphan.path));
        showToast("Rescate en Curso", `Finalizando ${res.file_name} en EN CURSO...`, "info");
      } catch (err: any) {
        setDownloads((prev) => {
          const copy = { ...prev };
          delete copy[jobId];
          return copy;
        });
        showToast("Error al Rescatar", String(err), "error");
      }
    },
    []
  );

  const handleDeleteOrphan = useCallback(async (orphan: OrphanCaptureItem) => {
    try {
      await invoke("delete_orphan_capture", { path: orphan.path });
      setOrphanCaptures((prev) => prev.filter((o) => o.path !== orphan.path));
      showToast("Temporal Eliminado", `Borrado: ${orphan.file_name}`, "success");
    } catch (err: any) {
      showToast("Error al Eliminar", String(err), "error");
    }
  }, []);

  const handlePickAndConvertExternalVideos = useCallback(async () => {
    try {
      const files = await invoke<string[]>("open_multiple_videos_dialog");
      if (!files || files.length === 0) return;
      setActiveTab("queue");
      for (const filePath of files) {
        const name = filePath.split(/[\\/]/).pop() || filePath;
        await handleConvertLibraryVideo({ title: name, file_path: filePath }, libraryTargetFormat as any, libraryStableSync);
      }
    } catch (err: any) {
      showToast("Error al Seleccionar Vídeos", String(err), "error");
    }
  }, [handleConvertLibraryVideo, libraryTargetFormat, libraryStableSync]);

  const handleUpdateDownloadSpeed = useCallback(
    async (downloadId: string, speedMbS: number) => {
      const cleanSpeed = isNaN(speedMbS) || speedMbS <= 0 ? 0 : speedMbS;
      try {
        const applied = await invoke<number>("set_download_speed_limit", {
          id: downloadId,
          speedLimitMbS: cleanSpeed > 0 ? cleanSpeed : null,
          useGlobal: false,
        });
        setDownloads((prev) =>
  prev[downloadId]
            ? {
                ...prev,
                [downloadId]: {
                  ...prev[downloadId],
                  speed_limit_mbps: applied,
                },
              }
            : prev
        );
        setSpeedDrafts((prev) => {
          const next = { ...prev };
          delete next[downloadId];
          return next;
        });
        showToast(
          "Velocidad Actualizada",
          applied > 0
            ? `Límite ajustado a ${applied} MB/s (~${(applied * 8).toFixed(1)} Mbps)`
            : "Límite eliminado (velocidad máxima)",
          "info"
        );
      } catch (err: any) {
        showToast("No se pudo ajustar velocidad", String(err), "error");
      }
    },
    []
  );

  const sendWinNotification = useCallback(
    (req: {
      category: "live_stream" | "daemon" | "download_complete" | "studio_export" | "error" | "test";
      title: string;
      body: string;
      subtext?: string;
      icon_url?: string;
      hero_url?: string;
      force?: boolean;
    }) => {
      invoke("send_windows_notification", { req }).catch((err) => {
        console.warn("Windows notification error:", err);
      });
    },
    []
  );

  const updateNotificationSetting = (
    key:
      | "win_notifications_enabled"
      | "notify_live_streams"
      | "notify_daemon_events"
      | "notify_download_complete"
      | "notify_studio_exports"
      | "notify_errors"
      | "notify_sound",
    value: boolean
  ) => {
    if (!config) return;
    const newCfg = { ...config, [key]: value };
    setConfig(newCfg);
    invoke("save_config", { config: newCfg }).catch(console.warn);
  };
  const [ytdlAutoUpdate, setYtdlAutoUpdate] = useState(() => localStorage.getItem("twikhub_ytdl_auto_update") !== "false");
  const [ytdlCustomPath, setYtdlCustomPath] = useState(() => localStorage.getItem("twikhub_ytdl_custom_path") || "");
  const [ytdlMaxConcurrent, setYtdlMaxConcurrent] = useState(() => Number(localStorage.getItem("twikhub_ytdl_max_concurrent")) || 2);
  const [ytdlDefaultQuality, setYtdlDefaultQuality] = useState(() => localStorage.getItem("twikhub_ytdl_default_quality") || "best");
  const [ytdlDefaultAudio, setYtdlDefaultAudio] = useState(() => localStorage.getItem("twikhub_ytdl_default_audio") || "mp3");
  const [ytdlDownloadSubs, setYtdlDownloadSubs] = useState(() => localStorage.getItem("twikhub_ytdl_download_subs") === "true");
  const [ytdlSubsLangs, setYtdlSubsLangs] = useState(() => localStorage.getItem("twikhub_ytdl_subs_langs") || "en,es");
  const [ytdlEmbedSubs, setYtdlEmbedSubs] = useState(() => localStorage.getItem("twikhub_ytdl_embed_subs") === "true");
  const [ytdlEmbedMetadata, setYtdlEmbedMetadata] = useState(() => localStorage.getItem("twikhub_ytdl_embed_metadata") !== "false");
  const [ytdlEmbedChapters, setYtdlEmbedChapters] = useState(() => localStorage.getItem("twikhub_ytdl_embed_chapters") !== "false");
  const [ytdlSponsorBlock, setYtdlSponsorBlock] = useState(() => localStorage.getItem("twikhub_ytdl_sponsorblock") || "disabled");

  useEffect(() => {
    try {
      localStorage.setItem("twikhub_ytdl_auto_update", String(ytdlAutoUpdate));
      localStorage.setItem("twikhub_ytdl_custom_path", ytdlCustomPath);
      localStorage.setItem("twikhub_ytdl_max_concurrent", String(ytdlMaxConcurrent));
      localStorage.setItem("twikhub_ytdl_default_quality", ytdlDefaultQuality);
      localStorage.setItem("twikhub_ytdl_default_audio", ytdlDefaultAudio);
      localStorage.setItem("twikhub_ytdl_download_subs", String(ytdlDownloadSubs));
      localStorage.setItem("twikhub_ytdl_subs_langs", ytdlSubsLangs);
      localStorage.setItem("twikhub_ytdl_embed_subs", String(ytdlEmbedSubs));
      localStorage.setItem("twikhub_ytdl_embed_metadata", String(ytdlEmbedMetadata));
      localStorage.setItem("twikhub_ytdl_embed_chapters", String(ytdlEmbedChapters));
      localStorage.setItem("twikhub_ytdl_sponsorblock", ytdlSponsorBlock);
    } catch {}
  }, [
    ytdlAutoUpdate,
    ytdlCustomPath,
    ytdlMaxConcurrent,
    ytdlDefaultQuality,
    ytdlDefaultAudio,
    ytdlDownloadSubs,
    ytdlSubsLangs,
    ytdlEmbedSubs,
    ytdlEmbedMetadata,
    ytdlEmbedChapters,
    ytdlSponsorBlock,
  ]);

  // In-App Unified Native Media Player (Modal + Floating Mini-Player + Inline Live), Sorting & Hardware Info State
  const [nativePlayer, setNativePlayer] = useState<NativePlayerState | null>(null);
  const [multiViewTiles, setMultiViewTiles] = useState<MultiViewTile[]>([]);
  const [preloadLiveOnHover, setPreloadLiveOnHover] = useState<boolean>(() => {
    try {
      return localStorage.getItem("twikhub_preload_live_on_hover") !== "0";
    } catch {
      return true;
    }
  });
  const [multiViewMaxTiles, setMultiViewMaxTiles] = useState<number>(() => {
    try {
      const v = parseInt(localStorage.getItem("twikhub_multiview_max_tiles") || "4", 10);
      return Number.isFinite(v) ? Math.max(2, Math.min(4, v)) : 4;
    } catch {
      return 4;
    }
  });
  useEffect(() => {
    const onPrefs = () => {
      try {
        setPreloadLiveOnHover(localStorage.getItem("twikhub_preload_live_on_hover") !== "0");
        const v = parseInt(localStorage.getItem("twikhub_multiview_max_tiles") || "4", 10);
        setMultiViewMaxTiles(Number.isFinite(v) ? Math.max(2, Math.min(4, v)) : 4);
      } catch {}
    };
    window.addEventListener("twikhub-player-prefs-changed", onPrefs);
    return () => window.removeEventListener("twikhub-player-prefs-changed", onPrefs);
  }, []);
  const nativePlayerReqIdRef = useRef(0);
  const [inlineLiveActive, setInlineLiveActive] = useState(false);

  const handleAddToMultiView = useCallback(
    async (c: {
      name: string;
      display_name: string;
      platform: string;
      title?: string;
      live_thumbnail?: string;
      avatar_url?: string;
    }) => {
      const tileId = `${c.platform}:${c.name.toLowerCase()}`;
      if (multiViewTiles.some((t) => t.id === tileId)) {
        showToast("Vista Múltiple", `${c.display_name} ya está en la vista múltiple`, "info");
        return;
      }
      if (multiViewTiles.length >= multiViewMaxTiles) {
        showToast("Vista Múltiple llena", `Máximo ${multiViewMaxTiles} directos a la vez (configurable en Ajustes)`, "info");
        return;
      }
      const entry: NativeMediaEntry = {
        kind: "stream",
        id: c.name,
        title: c.title || c.display_name,
        subtitle: `${c.display_name} • ${c.platform.toUpperCase()}`,
        platform: c.platform as "twitch" | "kick" | "tiktok",
        thumbnailUrl:
          c.platform === "twitch"
            ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${c.name.toLowerCase()}-640x360.jpg`
            : c.live_thumbnail || c.avatar_url,
        rawItem: { ...c, login: c.name },
      };
      setMultiViewTiles((prev) => [...prev, { id: tileId, entry, qualities: [], loading: true }]);
      try {
        let quals: StreamQuality[] = [];
        if (c.platform === "twitch") {
          quals = await invoke<StreamQuality[]>("get_twitch_qualities", { login: c.name }).catch(() => []);
        } else if (c.platform === "kick") {
          quals = await invoke<StreamQuality[]>("get_kick_qualities", { slug: c.name }).catch(() => []);
        }
        setMultiViewTiles((prev) =>
          prev.map((t) =>
            t.id === tileId
              ? {
                  ...t,
                  qualities: quals,
                  loading: false,
                  error: quals.length === 0 ? "No se pudo obtener el stream en directo" : null,
                }
              : t
          )
        );
      } catch (e) {
        setMultiViewTiles((prev) =>
          prev.map((t) => (t.id === tileId ? { ...t, loading: false, error: String(e) } : t))
        );
      }
    },
    [multiViewTiles, multiViewMaxTiles, showToast]
  );

  const openNativePlayer = async (
    entry: NativeMediaEntry,
    items?: NativeMediaEntry[],
    index?: number,
    options?: {
      mode?: "modal" | "theater" | "mini";
      initialQualities?: StreamQuality[];
      selectedUrl?: string;
      initialTimeSeconds?: number;
    }
  ) => {
    const reqId = ++nativePlayerReqIdRef.current;
    setInlineLiveActive(false);

    if (entry.kind === "local" && entry.localPath) {
      setNativePlayer({
        entry,
        items,
        index,
        loading: false,
        error: null,
        videoUrl: convertFileSrc(entry.localPath),
        isHls: false,
        qualities: [],
        selectedQualityUrl: "",
        mode: options?.mode || "modal",
      });
      return;
    }

    if (entry.kind === "web") {
      const url = entry.rawItem?.playback_url || options?.selectedUrl || "";
      setNativePlayer({
        entry,
        items,
        index,
        loading: false,
        error: url ? null : "Este enlace no tiene un flujo directo reproducible sin descarga.",
        videoUrl: url || null,
        isHls: url.includes(".m3u8"),
        qualities: url ? [{ name: "Vista Previa", resolution: "Original", fps: 60, bandwidth: 0, url }] : [],
        selectedQualityUrl: url,
        mode: options?.mode || "modal",
      });
      return;
    }

    if (options?.initialQualities && options.initialQualities.length > 0) {
      const sorted = sortQualitiesDesc(options.initialQualities);
      const url = options.selectedUrl || pickBestQualityUrl(sorted);
      setNativePlayer({
        entry,
        items,
        index,
        loading: false,
        error: null,
        videoUrl: url,
        isHls: entry.kind !== "clip" || url.includes(".m3u8"),
        qualities: sorted,
        selectedQualityUrl: url,
        initialTimeSeconds: options?.initialTimeSeconds,
        mode: options?.mode || "modal",
      });
      return;
    }

    setNativePlayer({
      entry,
      items,
      index,
      loading: true,
      error: null,
      videoUrl: null,
      isHls: false,
      qualities: [],
      selectedQualityUrl: "",
      initialTimeSeconds: options?.initialTimeSeconds,
      mode: options?.mode || "modal",
    });

    try {
      let quals: StreamQuality[] = [];
      let isHls = false;
      let resolvedDvrUrl: string | null = null;
      const plat = entry.platform || "twitch";

      if (plat === "twitch") {
        if (entry.kind === "clip") {
          const clipSlug = entry.rawItem?.slug || entry.id;
          quals = await invoke<StreamQuality[]>("get_twitch_clip_qualities", {
            slug: clipSlug,
          });
          isHls = Boolean(quals[0]?.url?.includes(".m3u8"));
          if (entry.vodId === undefined && !entry.rawItem?.vod_id) {
            invoke<any>("get_twitch_clip_info", { slug: clipSlug })
              .then((info) => {
                if (reqId !== nativePlayerReqIdRef.current || !info) return;
                setNativePlayer((prev) =>
                  prev && prev.entry.id === entry.id
                    ? {
                        ...prev,
                        entry: {
                          ...prev.entry,
                          vodId: info.vod_id ?? null,
                          vodOffsetSeconds: info.vod_offset_seconds ?? null,
                        },
                      }
                    : prev
                );
              })
              .catch(() => {});
          }
        } else if (entry.kind === "vod") {
          quals = await invoke<StreamQuality[]>("get_twitch_vod_qualities", {
            vodId: String(entry.id),
          });
          isHls = true;
        } else {
          const channelLogin = entry.rawItem?.login || entry.rawItem?.name || entry.id;
          const preloaded = consumePreloadedChannel(`twitch:${String(channelLogin).toLowerCase()}`);
          quals = preloaded && preloaded.length > 0
            ? preloaded
            : await invoke<StreamQuality[]>("get_twitch_qualities", {
                login: channelLogin,
              }).catch(() => []);
          if (quals.length === 0) {
            const liveLinks = await invoke<LiveM3u8Links>("get_live_m3u8_links", {
              platform: "twitch",
              channel: channelLogin,
            }).catch(() => null);
            if (liveLinks) {
              quals = liveLinks.qualities || [];
              resolvedDvrUrl = liveLinks.dvr_source_m3u8 || liveLinks.dvr_master_m3u8 || null;
            }
          } else {
            // Resolver DVR en segundo plano para que el directo arranque al instante
            void invoke<LiveM3u8Links>("get_live_m3u8_links", {
              platform: "twitch",
              channel: channelLogin,
            })
              .then((liveLinks) => {
                if (reqId !== nativePlayerReqIdRef.current) return;
                const dvrUrl = liveLinks?.dvr_source_m3u8 || liveLinks?.dvr_master_m3u8 || null;
                if (!dvrUrl) return;
                setNativePlayer((prev) => {
                  if (!prev || prev.entry.id !== entry.id) return prev;
                  if (prev.qualities.some((q) => q.url === dvrUrl || q.resolution === "DVR")) return prev;
                  return {
                    ...prev,
                    qualities: [
                      {
                        name: "⏪ DVR Completo (Desde inicio)",
                        resolution: "DVR",
                        url: dvrUrl,
                        bandwidth: 0,
                        fps: 0,
                      },
                      ...prev.qualities,
                    ],
                  };
                });
              })
              .catch(() => {});
          }
          isHls = true;
        }
      } else if (plat === "tiktok") {
        const ttUser = entry.rawItem?.login || entry.rawItem?.name || entry.id;
        const liveLinks = await invoke<LiveM3u8Links>("get_live_m3u8_links", {
          platform: "tiktok",
          channel: ttUser,
        }).catch(() => null);
        if (liveLinks) {
          quals = liveLinks.qualities || [];
        }
        if (quals.length === 0) {
          quals = await invoke<StreamQuality[]>("get_tiktok_qualities", {
            username: ttUser,
          }).catch(() => []);
        }
        isHls = Boolean(quals[0]?.url?.includes(".m3u8"));
      } else {
        if (entry.kind === "clip") {
          const clipUrl = entry.rawItem?.clip_url || entry.rawItem?.video_url || entry.rawItem?.source_m3u8 || "";
          if (clipUrl) {
            quals = [{ name: "Original", resolution: "Original", fps: 60, bandwidth: 0, url: clipUrl }];
            isHls = clipUrl.includes(".m3u8");
          }
          if (entry.vodId === undefined && !entry.rawItem?.vod_id) {
            invoke<any>("get_kick_clip_info", {
              clipId: entry.id,
              channelSlug: entry.rawItem?.channelLogin || entry.rawItem?.channel_slug || channel?.login || null,
            })
              .then((info) => {
                if (reqId !== nativePlayerReqIdRef.current || !info) return;
                setNativePlayer((prev) =>
                  prev && prev.entry.id === entry.id
                    ? {
                        ...prev,
                        entry: {
                          ...prev.entry,
                          vodId: info.vod_id ?? null,
                          vodOffsetSeconds: info.vod_offset_seconds ?? null,
                        },
                      }
                    : prev
                );
              })
              .catch(() => {});
          }
        } else if (entry.kind === "vod") {
          quals = await invoke<StreamQuality[]>("get_kick_video_qualities", {
            videoId: String(entry.id),
            channelSlug: entry.rawItem?.channelLogin || entry.rawItem?.login || channel?.login || null,
          }).catch(() => []);
          if (quals.length === 0 && entry.rawItem?.source_m3u8) {
            quals = [{ name: "Original", resolution: "Original", fps: 60, bandwidth: 0, url: entry.rawItem.source_m3u8 }];
          }
          isHls = true;
        } else {
          const channelSlug = entry.rawItem?.login || entry.rawItem?.name || entry.id;
          const preloaded = consumePreloadedChannel(`kick:${String(channelSlug).toLowerCase()}`);
          quals = preloaded && preloaded.length > 0
            ? preloaded
            : await invoke<StreamQuality[]>("get_kick_qualities", {
                slug: channelSlug,
              }).catch(() => []);
          if (quals.length === 0) {
            const liveLinks = await invoke<LiveM3u8Links>("get_live_m3u8_links", {
              platform: "kick",
              channel: channelSlug,
            }).catch(() => null);
            if (liveLinks) {
              quals = liveLinks.qualities || [];
              resolvedDvrUrl = liveLinks.dvr_source_m3u8 || liveLinks.dvr_master_m3u8 || null;
            }
          } else {
            // Resolver DVR en segundo plano para que el directo arranque al instante
            void invoke<LiveM3u8Links>("get_live_m3u8_links", {
              platform: "kick",
              channel: channelSlug,
            })
              .then((liveLinks) => {
                if (reqId !== nativePlayerReqIdRef.current) return;
                const dvrUrl = liveLinks?.dvr_source_m3u8 || liveLinks?.dvr_master_m3u8 || null;
                if (!dvrUrl) return;
                setNativePlayer((prev) => {
                  if (!prev || prev.entry.id !== entry.id) return prev;
                  if (prev.qualities.some((q) => q.url === dvrUrl || q.resolution === "DVR")) return prev;
                  return {
                    ...prev,
                    qualities: [
                      {
                        name: "⏪ DVR Completo (Desde inicio)",
                        resolution: "DVR",
                        url: dvrUrl,
                        bandwidth: 0,
                        fps: 0,
                      },
                      ...prev.qualities,
                    ],
                  };
                });
              })
              .catch(() => {});
          }
          isHls = true;
        }
      }

      if (reqId !== nativePlayerReqIdRef.current) return;

      if (resolvedDvrUrl) {
        quals = [
          {
            name: "⏪ DVR Completo (Desde inicio)",
            resolution: "Original",
            fps: 60,
            bandwidth: 999_999_999,
            url: resolvedDvrUrl,
          },
          ...quals.filter((q) => q.url !== resolvedDvrUrl),
        ];
      }

      if (quals.length === 0 || !quals[0]?.url) {
        setNativePlayer((prev) =>
  prev
            ? {
                ...prev,
                loading: false,
                error: "No se pudo obtener el enlace de reproducción para el visor nativo.",
              }
            : null
        );
        return;
      }

      const sortedQuals = resolvedDvrUrl
        ? [quals[0], ...sortQualitiesDesc(quals.slice(1))]
        : sortQualitiesDesc(quals);
      const bestUrl = pickBestQualityUrl(sortedQuals) || resolvedDvrUrl || "";

      setNativePlayer((prev) =>
prev
          ? {
              ...prev,
              loading: false,
              error: null,
              videoUrl: bestUrl,
              isHls,
              qualities: sortedQuals,
              selectedQualityUrl: bestUrl,
              dvrUrl: resolvedDvrUrl,
            }
          : null
      );
    } catch (err: any) {
      if (reqId !== nativePlayerReqIdRef.current) return;
      setNativePlayer((prev) =>
prev
          ? {
              ...prev,
              loading: false,
              error: `Error al cargar el reproductor nativo: ${err}`,
            }
          : null
      );
    }
  };

  const setPreviewModalMedia = (m: { path: string; title: string; duration?: string; initialTimeSeconds?: number } | null) => {
    if (!m) {
      setNativePlayer(null);
      return;
    }
    openNativePlayer(
      {
        kind: "local",
        id: m.path,
        title: m.title,
        subtitle: m.duration ? `Duración: ${m.duration}` : undefined,
        localPath: m.path,
      },
      undefined,
      undefined,
      m.initialTimeSeconds ? { initialTimeSeconds: m.initialTimeSeconds } : undefined
    );
  };
  const [librarySort, setLibrarySort] = useState<"date_desc" | "date_asc" | "size_desc" | "title_asc">("date_desc");
  const [librarySearch, setLibrarySearch] = useState("");
  const [updatingYtdlp, setUpdatingYtdlp] = useState(false);
  const [gpuEncoderName, setGpuEncoderName] = useState<string>("Detectando GPU...");

  // Timer para análisis dinámico de audio / momentos
  useEffect(() => {
    if (!isDetectingHype) {
      setHypeElapsedSec(0);
      return;
    }
    const timer = setInterval(() => {
      setHypeElapsedSec((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [isDetectingHype]);

  // Arrastre suave para Timeline Opción 1 (Handles IN/OUT, Desplazamiento de Rango, Seeker y Mini-map)
  useEffect(() => {
    if (!timelineDrag) return;

    const handlePointerMove = (e: PointerEvent) => {
      const dur = videoMeta?.duration_seconds || 100;
      const trackEl = timelineTrackRef.current;
      if (!trackEl) return;
      const rect = trackEl.getBoundingClientRect();
      const visibleDur = dur / Math.max(1, timelineZoom);
      const safeCenter = Math.max(visibleDur / 2, Math.min(dur - visibleDur / 2, viewCenterSec));
      const vStart = Math.max(0, safeCenter - visibleDur / 2);
      const vEnd = Math.min(dur, vStart + visibleDur);

      const posToSec = (clientX: number) => {
        const frac = Math.max(0, Math.min(1, (clientX - rect.left) / (rect.width || 1)));
        return vStart + frac * (vEnd - vStart);
      };

      if (timelineDrag.type === "start") {
        const currentSec = posToSec(e.clientX);
        const newStart = Math.max(0, Math.min(clipEnd - 0.5, Math.round(currentSec * 2) / 2));
        setClipStart(newStart);
        setClipSegments((prev) =>
  prev.length === 1
            ? [{ ...prev[0], start: newStart }]
            : prev.map((s, idx) => (idx === 0 ? { ...s, start: Math.min(s.end - 0.3, newStart) } : s))
        );
        setCurrentTimeSec(newStart);
      } else if (timelineDrag.type === "end") {
        const currentSec = posToSec(e.clientX);
        const newEnd = Math.max(clipStart + 0.5, Math.min(dur, Math.round(currentSec * 2) / 2));
        setClipEnd(newEnd);
        setClipSegments((prev) =>
  prev.length === 1
            ? [{ ...prev[0], end: newEnd }]
            : prev.map((s, idx) =>
                idx === prev.length - 1 ? { ...s, end: Math.max(s.start + 0.3, newEnd) } : s
              )
        );
        setCurrentTimeSec(newEnd);
      } else if (timelineDrag.type === "body") {
        const currentSec = posToSec(e.clientX);
        const initialSec = posToSec(timelineDrag.startX);
        const deltaSec = currentSec - initialSec;
        const clipLen = timelineDrag.initialEnd - timelineDrag.initialStart;
        const newStart = Math.max(0, Math.min(dur - clipLen, Math.round((timelineDrag.initialStart + deltaSec) * 2) / 2));
        const newEnd = newStart + clipLen;
        const shift = newStart - clipStart;
        setClipStart(newStart);
        setClipEnd(newEnd);
        setClipSegments((prev) =>
  prev.length === 1
            ? [{ ...prev[0], start: newStart, end: newEnd }]
            : prev.map((s) => ({
                ...s,
                start: Math.max(0, s.start + shift),
                end: Math.min(dur, s.end + shift),
              }))
        );
      } else if (timelineDrag.type === "seek" || timelineDrag.type === "playhead") {
        const currentSec = posToSec(e.clientX);
        const clamped = Math.max(0, Math.min(dur, currentSec));
        setCurrentTimeSec(clamped);
        if (videoPlayerRef.current) {
          videoPlayerRef.current.currentTime = clamped;
        }
      } else if (timelineDrag.type === "minimap") {
        const miniFrac = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
        const newCenter = miniFrac * dur;
        setViewCenterSec(newCenter);
      }
    };

    const handlePointerUp = () => {
      setTimelineDrag(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [timelineDrag, videoMeta, timelineZoom, viewCenterSec, clipStart, clipEnd]);

  useEffect(() => {
    autoSendToCompressorRef.current = autoSendToCompressor;
  }, [autoSendToCompressor]);

  const handleCheckForUpdates = useCallback(async (silent = false) => {
    setUpdateCheckState("checking");
    if (!silent) setUpdateMessage("Comprobando nuevas versiones en GitHub...");
    try {
      const update = await check();
      if (update) {
        setAvailableUpdate(update);
        setUpdateCheckState("available");
        setUpdateMessage(`Nueva versión disponible: v${update.version}`);
        if (!silent) {
          setUpdateBannerDismissed(false);
        }
      } else {
        setAvailableUpdate(null);
        setUpdateCheckState("uptodate");
        if (!silent) {
          setUpdateMessage("Tienes la última versión instalada.");
          showToast("TwikHub actualizado", "Ya estás usando la última versión disponible.", "success");
        }
      }
    } catch (e) {
      setUpdateCheckState("error");
      if (!silent) {
        const msg = String(e);
        setUpdateMessage(`No se pudo comprobar actualizaciones: ${msg}`);
        showToast("Error al buscar actualizaciones", msg, "error");
      }
    }
  }, [showToast]);

  const handleInstallUpdate = useCallback(async () => {
    if (!availableUpdate) return;
    setUpdateCheckState("downloading");
    setUpdateProgressPct(0);
    setUpdateMessage(`Descargando TwikHub v${availableUpdate.version}...`);
    try {
      let downloaded = 0;
      let contentLength = 0;
      await availableUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          contentLength = event.data.contentLength || 0;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (contentLength > 0) {
            setUpdateProgressPct(Math.min(100, Math.round((downloaded / contentLength) * 100)));
          }
        } else if (event.event === "Finished") {
          setUpdateProgressPct(100);
          setUpdateMessage("Instalación completada. Reiniciando TwikHub...");
        }
      });
      await relaunch();
    } catch (e) {
      setUpdateCheckState("error");
      setUpdateMessage(`Error instalando actualización: ${e}`);
      showToast("Error instalando actualización", String(e), "error");
    }
  }, [availableUpdate, showToast]);

  useEffect(() => {
    const timer = setTimeout(() => {
      handleCheckForUpdates(true);
    }, 3500);
    return () => clearTimeout(timer);
  }, [handleCheckForUpdates]);

  // Global shortcuts: Ctrl+K (Command Palette) & Alt+1..4 (Pillars)
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === "1") {
          e.preventDefault();
          setActiveTab("discover");
        } else if (e.key === "2") {
          e.preventDefault();
          setActiveTab("daemon");
        } else if (e.key === "3") {
          e.preventDefault();
          setActiveTab("clip_studio");
        } else if (e.key === "4") {
          e.preventDefault();
          setActiveTab("queue");
        }
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, []);

  // Optional Clipboard Watcher on window focus
  useEffect(() => {
    const checkClipboardOnFocus = async () => {
      if (!configRef.current?.clipboard_watcher) return;
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (!text || text === lastClipboardUrlRef.current) return;
        if (!/^https?:\/\//i.test(text)) return;
        const lower = text.toLowerCase();
        let detectedPlatform: "twitch" | "kick" | "web" | null = null;
        if (lower.includes("twitch.tv/")) {
          detectedPlatform = "twitch";
        } else if (lower.includes("kick.com/")) {
          detectedPlatform = "kick";
        } else if (
          lower.includes("youtube.com/") ||
          lower.includes("youtu.be/") ||
          lower.includes("instagram.com/") ||
          lower.includes("tiktok.com/") ||
          lower.includes("x.com/") ||
          lower.includes("twitter.com/") ||
          lower.includes(".m3u8")
        ) {
          detectedPlatform = "web";
        }
        if (detectedPlatform) {
          lastClipboardUrlRef.current = text;
          setClipboardPrompt({ url: text, platform: detectedPlatform });
        }
      } catch {
        // Clipboard permission or empty clipboard; ignore silently
      }
    };
    window.addEventListener("focus", checkClipboardOnFocus);
    return () => window.removeEventListener("focus", checkClipboardOnFocus);
  }, []);

  // Atajos de teclado configurables del Estudio & Editor de Clips
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (activeTab !== "clip_studio") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const dur = videoMeta?.duration_seconds || 100;
      if (matchesShortcut(e, studioShortcuts.play_range)) {
        e.preventDefault();
        handleTogglePlayRange();
      } else if (matchesShortcut(e, studioShortcuts.play_pause)) {
        e.preventDefault();
        handleTogglePlayAll();
      } else if (matchesShortcut(e, studioShortcuts.shuttle_back)) {
        e.preventDefault();
        handleSeek(Math.max(0, currentTimeSec - 2));
      } else if (matchesShortcut(e, studioShortcuts.shuttle_pause)) {
        e.preventDefault();
        if (videoPlayerRef.current) {
          videoPlayerRef.current.pause();
          setIsPlaying(false);
        }
      } else if (matchesShortcut(e, studioShortcuts.shuttle_forward)) {
        e.preventDefault();
        handleSeek(Math.min(dur, currentTimeSec + 2));
      } else if (matchesShortcut(e, studioShortcuts.mark_in)) {
        e.preventDefault();
        const newIn = Math.max(0, Math.min(clipEnd - 0.5, Math.round(currentTimeSec * 2) / 2));
        setClipStart(newIn);
        setClipSegments((prev) =>
  prev.length > 1
            ? [{ ...prev[0], start: Math.min(newIn, prev[0].end - 0.5) }, ...prev.slice(1)]
            : [{ id: "seg_0", start: newIn, end: clipEnd }]
        );
        showToast("Marcador IN", `Inicio fijado en ${formatSeconds(newIn)}`, "info");
      } else if (matchesShortcut(e, studioShortcuts.mark_out)) {
        e.preventDefault();
        const newOut = Math.max(clipStart + 0.5, Math.min(dur, Math.round(currentTimeSec * 2) / 2));
        setClipEnd(newOut);
        setClipSegments((prev) =>
  prev.length > 1
            ? [
                ...prev.slice(0, -1),
                { ...prev[prev.length - 1], end: Math.max(newOut, prev[prev.length - 1].start + 0.5) },
              ]
            : [{ id: "seg_0", start: clipStart, end: newOut }]
        );
        showToast("Marcador OUT", `Fin fijado en ${formatSeconds(newOut)}`, "info");
      } else if (matchesShortcut(e, studioShortcuts.split_cut)) {
        e.preventDefault();
        handleSplitSegmentAtPlayhead();
      } else if (matchesShortcut(e, studioShortcuts.seek_back)) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 1;
        handleSeek(Math.max(0, currentTimeSec - step));
      } else if (matchesShortcut(e, studioShortcuts.seek_forward)) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 1;
        handleSeek(Math.min(dur, currentTimeSec + step));
      } else if (matchesShortcut(e, studioShortcuts.zoom_selection)) {
        e.preventDefault();
        const clipDur = Math.max(1, clipEnd - clipStart);
        const targetZoom = Math.min(25, Math.max(1, Number((dur / (clipDur * 1.4)).toFixed(1))));
        setTimelineZoom(targetZoom);
        setViewCenterSec((clipStart + clipEnd) / 2);
        showToast("Zoom a Selección", `Ajustado a ${targetZoom}x`, "info");
      } else if (matchesShortcut(e, studioShortcuts.duplicate_layer)) {
        e.preventDefault();
        handleDuplicateStudioTarget();
      } else if (matchesShortcut(e, studioShortcuts.delete_layer)) {
        e.preventDefault();
        handleDeleteStudioTarget();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeTab, currentTimeSec, clipStart, clipEnd, videoMeta, studioShortcuts, studioSelected, clipSegments, isPlaying, playOnlyRange]);

  // Listener para progreso del análisis continuo de audio / chat hype
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<number>("hype_detect_progress", (e) => {
      setHypeDetectProgress(e.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Listener para progreso de exportación de subtítulos transparentes ProRes 4444
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<any>("subtitle-alpha-progress", (e) => {
      if (e.payload) {
        setAlphaProgress(e.payload);
        if (e.payload.percent >= 100) {
          setTimeout(() => {
            setIsExportingAlpha(false);
            setAlphaProgress(null);
          }, 1500);
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Listener para progreso en tiempo real de Encuadre Clip Pro
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<any>("pro-clip-progress", (e) => {
      if (e.payload) {
        setProClipProgress(e.payload);
        if (e.payload.status) {
          setClipMessage(e.payload.status);
        }
        if (e.payload.percent >= 100) {
          setTimeout(() => {
            setProClipProgress(null);
          }, 2000);
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // SOLUCIÓN DEFINITIVA BUG SCROLL: Listener nativo NO PASIVO para wheel en timeline
  // Evita 100% que la ventana general haga scroll vertical al hacer zoom con la rueda
  useEffect(() => {
    const el = timelineTrackRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const rect = el.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
      const duration = videoMeta?.duration_seconds || 100;
      const curZoom = timelineZoom;
      const visibleDur = duration / Math.max(1, curZoom);
      const safeCenter = Math.max(
        visibleDur / 2,
        Math.min(duration - visibleDur / 2, viewCenterSec || duration / 2)
      );
      const viewStart = Math.max(0, safeCenter - visibleDur / 2);
      const viewEnd = Math.min(duration, viewStart + visibleDur);
      const mouseSec = viewStart + frac * (viewEnd - viewStart);

      let nextZoom = curZoom;
      if (e.deltaY < 0) {
        nextZoom = Math.min(250, Number((curZoom * 1.35).toFixed(1)));
      } else if (e.deltaY > 0) {
        nextZoom = Math.max(1, Number((curZoom / 1.35).toFixed(1)));
      }

      if (nextZoom !== curZoom) {
        setTimelineZoom(nextZoom);
        setViewCenterSec(mouseSec);
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, [timelineTrackRef, videoMeta, timelineZoom, viewCenterSec]);

  // Web & Gallery Downloader
  const [webUrl, setWebUrl] = useState("");
  const [webExtracting, setWebExtracting] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);
  const [webItem, setWebItem] = useState<WebMediaItem | null>(null);
  const [webSelectedImages, setWebSelectedImages] = useState<Set<number>>(new Set());
  const [webDownloadDir, setWebDownloadDir] = useState("");
  const [webDownloading, setWebDownloading] = useState(false);
  const [webSuccessMessage, setWebSuccessMessage] = useState<string | null>(null);

  // Advanced Web Download Modal (matching image 6)
  const [webModalOpen, setWebModalOpen] = useState(false);
  const [webModalFormat, setWebModalFormat] = useState("best");
  const [webModalIsAudio, setWebModalIsAudio] = useState(false);
  const [webModalAudioFormat, setWebModalAudioFormat] = useState("mp3");
  const [webModalFileName, setWebModalFileName] = useState("");
  const [webModalSubtitles, setWebModalSubtitles] = useState(false);
  const [webModalSubtitleLangs, setWebModalSubtitleLangs] = useState("es,en");
  const [webModalEmbedSubs, setWebModalEmbedSubs] = useState(false);
  const [webModalDownloadThumb, setWebModalDownloadThumb] = useState(false);
  const [webModalEmbedThumb, setWebModalEmbedThumb] = useState(false);
  const [webModalCookies, setWebModalCookies] = useState("none");
  const [webModalCookiesFile, setWebModalCookiesFile] = useState("");
  const [webModalEmbedMetadata, setWebModalEmbedMetadata] = useState(true);
  const [webModalEmbedChapters, setWebModalEmbedChapters] = useState(true);
  const [webModalSponsorblock, setWebModalSponsorblock] = useState("off");

  // Standard Downloads & Config
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({});
  const downloadsRef = useRef<Record<string, DownloadProgress>>({});
  downloadsRef.current = downloads;
  const configRef = useRef<AppConfig | null>(null);
  configRef.current = config;
  const onQueueCompleteRef = useRef<string>("none");
  onQueueCompleteRef.current = onQueueComplete;
  const [ffmpegPath, setFfmpegPath] = useState("");

  // Filename template live preview
  const [currentTemplate, setCurrentTemplate] = useState("[{channel}] {date} - {title} [{resolution}]");
  const [previewFilename, setPreviewFilename] = useState("");

  // Account login state
  const [customToken, setCustomToken] = useState("");
  const [loginMessage, setLoginMessage] = useState("");

  const handleBrowserLogin = async (browser: string, browserName: string) => {
    setLoginMessage(`Buscando sesión activa de Twitch en ${browserName}...`);
    try {
      const acc = await invoke<any>("detect_browser_twitch_cookie", { browser });
      const cfg = await invoke<AppConfig>("get_config");
      setConfig(cfg);
      setLoginMessage(`¡Conectado exitosamente como ${acc.display_name || acc.username}!`);
      showToast("Sesión Iniciada", `Importado desde ${browserName} como ${acc.display_name || acc.username}`, "success");
    } catch (err: any) {
      const msg = String(err);
      setLoginMessage(`${browserName}: ${msg}`);
      if (msg.includes("abierto") || msg.includes("bloquea")) {
        showToast("Aviso de Navegador", msg, "info");
      } else {
        showToast("Sin Sesión Detectada", `No se detectó sesión en ${browserName}. Puedes iniciar sesión con el navegador interno.`, "info");
      }
    }
  };

  const handleInternalLogin = async () => {
    setLoginMessage("Abriendo navegador interno de Twitch con vinculación automática...");
    try {
      await invoke("open_twitch_internal_login");
    } catch (err: any) {
      setLoginMessage(`Error al abrir navegador interno: ${err}`);
    }
  };

  // Batch Grabber State
  const [batchChannel, setBatchChannel] = useState("");
  const [batchPlatform, setBatchPlatform] = useState<"twitch" | "kick">("twitch");
  const [batchType, setBatchType] = useState<"clips" | "vods">("clips");
  const [batchMinViews, setBatchMinViews] = useState(0);
  const [batchTimeRange, setBatchTimeRange] = useState<"all" | "month" | "week" | "day">("month");
  const [batchItems, setBatchItems] = useState<any[]>([]);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [batchPreview, setBatchPreview] = useState<BatchPreviewState | null>(null);
  const [batchOutputDir, setBatchOutputDir] = useState<string>("");

  // Advanced VOD / Stream Download Modal (matching image from previous turn)
  const [downloadModal, setDownloadModal] = useState<DownloadModalState>({
    isOpen: false,
    type: "stream",
    id: "",
    title: "",
    channelLogin: "",
    channelDisplayName: "",
    gameName: "",
    platform: "twitch",
    thumbnailUrl: "",
    durationSeconds: 0,
    createdAt: "",
    availableQualities: [],
    selectedQualityUrl: "",
    selectedResolution: "1080p60",
    outputDir: "",
    filename: "",
    suggestedFilename: "",
    format: "mp4",
    stableSync: false,
    cropFromType: "start",
    cropFromH: 0,
    cropFromM: 0,
    cropFromS: 0,
    cropToType: "end",
    cropToH: 0,
    cropToM: 0,
    cropToS: 0,
    downloadChat: false,
    unmuteAudio: true,
    updateTrack: true,
    speedLimitMbS: 0,
  });

  // Global Keyboard Shortcuts (Escape to dismiss modals, Ctrl+K to focus search)
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (confirmDialog) {
          confirmDialog.resolve(false);
          setConfirmDialog(null);
          return;
        }
        if (editingDaemonRule) {
          setEditingDaemonRule(null);
          return;
        }
        if (batchPreview) {
          setBatchPreview(null);
          return;
        }
        if (nativePlayer && (nativePlayer.mode === "modal" || nativePlayer.mode === "theater")) {
          if (document.fullscreenElement) return;
          setNativePlayer(null);
          return;
        }
        if (downloadModal.isOpen) {
          setDownloadModal((prev) => ({ ...prev, isOpen: false }));
          return;
        }
        if (isAiSubModalOpen) {
          setIsAiSubModalOpen(false);
          return;
        }
        if (isStatsModalOpen) {
          setIsStatsModalOpen(false);
          return;
        }
        if (webModalOpen) {
          setWebModalOpen(false);
          return;
        }
        if (contextMenu) {
          setContextMenu(null);
          return;
        }
        if (errorMessage) {
          setErrorMessage(null);
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        const searchInput = document.querySelector<HTMLInputElement>(".top-bar input, .search-input");
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        }
      }

      if (
        activeTab === "clip_studio" &&
        (e.ctrlKey || e.metaKey) &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        const key = e.key.toLowerCase();
        if (key === "z" && !e.shiftKey) {
          e.preventDefault();
          handleStudioUndo();
        } else if ((key === "z" && e.shiftKey) || key === "y") {
          e.preventDefault();
          handleStudioRedo();
        }
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [confirmDialog, editingDaemonRule, batchPreview, nativePlayer, downloadModal.isOpen, isAiSubModalOpen, isStatsModalOpen, webModalOpen, contextMenu, errorMessage, activeTab, handleStudioUndo, handleStudioRedo]);

  useEffect(() => {
    if (!errorMessage) return;
    const timer = window.setTimeout(() => {
      setErrorMessage(null);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [errorMessage]);

  useEffect(() => {
    if (activeTab !== "discover" && errorMessage) {
      setErrorMessage(null);
    }
  }, [activeTab]);

  useEffect(() => {
    setInlineLiveActive(false);
  }, [channel?.login, platform]);

  const updatePreview = async (tmpl: string) => {
    try {
      const prev = await invoke<string>("generate_file_name", {
        template: tmpl,
        channel: "ibai",
        title: "Torneo Especial de Directo",
        resolution: "1080p60",
        contentType: "stream",
      });
      setPreviewFilename(prev);
    } catch {
      setPreviewFilename("error_en_plantilla.mp4");
    }
  };

  useEffect(() => {
    invoke<AppConfig>("get_config")
      .then((cfg) => {
        setConfig(cfg);
        const t = cfg.filename_template || "[{channel}] {date} - {title} [{resolution}]";
        setCurrentTemplate(t);
        updatePreview(t);
        setWebDownloadDir(cfg.web_download_dir || cfg.download_dir);
        if (cfg.accent_theme) {
          setAccentTheme(cfg.accent_theme as any);
        }
        if (cfg.theme_mode) {
          setThemeMode(cfg.theme_mode as any);
        }
        if (cfg.on_queue_complete) {
          setOnQueueComplete(cfg.on_queue_complete);
        }
        if (cfg.post_download_script) {
          setPostDownloadScript(cfg.post_download_script);
        }
        if (cfg.speed_limit_mbps !== undefined && cfg.speed_limit_mbps !== null) {
          setSpeedLimitMbps(cfg.speed_limit_mbps > 0 ? cfg.speed_limit_mbps.toString() : "0");
        }
        refreshOrphanCaptures(cfg, false).catch(console.warn);
      })
      .catch(console.error);

    invoke<string>("check_ffmpeg").then(setFfmpegPath).catch(console.error);
    invoke<string>("get_video_encoder_info").then(setGpuEncoderName).catch(() => setGpuEncoderName("libx264 (CPU)"));
    invoke<WatchTarget[]>("get_daemon_targets").then(setDaemonTargets).catch(console.warn);
    invoke<boolean>("get_tiktok_auth_status").then(setTiktokConnected).catch(console.warn);

    const unlistenProgress = listen<DownloadProgress>("download-progress", (event) => {
      const payload = event.payload;
      const existingRef = downloadsRef.current[payload.id];
      const eventTs = nextDownloadOrderTimestamp();
      const mergedItem: DownloadProgress = {
        ...existingRef,
        ...payload,
        added_at: existingRef?.added_at ?? eventTs,
        completed_at: payload.is_finished
          ? (existingRef?.completed_at ?? eventTs)
          : undefined,
      };
      const nextSnapshot: Record<string, DownloadProgress> = {
        ...downloadsRef.current,
        [payload.id]: mergedItem,
      };
      downloadsRef.current = nextSnapshot;

      setDownloads((prev) => {
        const current = prev[payload.id];
        const addedAt = current?.added_at ?? mergedItem.added_at;
        return {
          ...prev,
          [payload.id]: {
            ...current,
            ...payload,
            added_at: addedAt,
            completed_at: payload.is_finished
              ? (current?.completed_at ?? mergedItem.completed_at ?? nextDownloadOrderTimestamp())
              : undefined,
          },
        };
      });

      const statusLower = (payload.status || "").toLowerCase();
      const isSuccessFinish =
payload.is_finished &&
        !payload.is_error &&
        !statusLower.includes("error") &&
        !statusLower.includes("cancel");

      if (isSuccessFinish && !notifiedDlIdsRef.current.has(payload.id)) {
        notifiedDlIdsRef.current.add(payload.id);

        showToast("Descarga Finalizada", mergedItem.title || payload.title || "Archivo completado.", "success", {
          actionLabel: mergedItem.file_path ? "Abrir carpeta" : "Ver en Actividad",
          onClick: () => {
            if (mergedItem.file_path) {
              invoke("open_in_file_manager", { path: mergedItem.file_path }).catch(() => setActiveTab("queue"));
            } else {
              setActiveTab("queue");
            }
          },
        });
        sendWinNotification({
          category: "download_complete",
          title: "✅ Descarga completada",
          body: mergedItem.title || payload.title || "Archivo completado",
          subtext: mergedItem.channel_name ? `Canal: ${mergedItem.channel_name}` : undefined,
          hero_url: mergedItem.thumbnail_url || undefined,
        });

        const statPlatform = (
          mergedItem.platform ||
          (mergedItem.id.startsWith("web_") ? "web" : "twitch")
        ).toLowerCase();
        const statIsClip = Boolean(
          mergedItem.content_type?.toLowerCase().includes("clip") ||
            mergedItem.id.startsWith("clip_")
        );

        invoke("record_app_statistic", {
  platform: statPlatform,
          bytes: payload.downloaded_bytes || 50 * 1024 * 1024,
          isClip: statIsClip,
        }).catch(console.warn);

        // Append completed item to library history & invalidate stale thumbnail cache
        if (mergedItem.file_path) {
          const completedPath = mergedItem.file_path;
          setSavedFilesThumbnails((prevThumbs) => {
            if (!prevThumbs[completedPath]) return prevThumbs;
            const copy = { ...prevThumbs };
            delete copy[completedPath];
            return copy;
          });
          const newHistoryItem: HistoryItem = {
            id: mergedItem.id || `hist_${Date.now()}`,
            title: mergedItem.title || "Descarga",
            file_path: completedPath,
            date: new Date().toISOString().replace("T", " ").substring(0, 19),
            duration_seconds: Math.round(mergedItem.duration_seconds || payload.downloaded_seconds || 0),
            file_size_bytes: payload.downloaded_bytes || 0,
          };
          const currentCfg = configRef.current;
          if (currentCfg && !currentCfg.history?.some((h) => h.file_path === newHistoryItem.file_path)) {
            const updatedHistory = [newHistoryItem, ...(currentCfg.history || [])].slice(0, 100);
            const updatedCfg = { ...currentCfg, history: updatedHistory };
            configRef.current = updatedCfg;
            setConfig(updatedCfg);
            invoke("save_config", { config: updatedCfg }).catch(console.warn);
          }
          if (
            configRef.current?.auto_compress_downloads &&
            !payload.id.startsWith("comp_") &&
            !payload.id.startsWith("conv_")
          ) {
            const autoCodec = configRef.current.video_codec_preference === "hevc" ? "hevc" : "h264";
            handleCompressLibraryVideo(
              { title: mergedItem.title || payload.title, file_path: completedPath },
              autoCodec
            );
          } else if (
            autoSendToCompressorRef.current &&
            !payload.id.startsWith("comp_") &&
            !payload.id.startsWith("conv_")
          ) {
            enqueueCompressItem({
              title: mergedItem.title || payload.title,
              file_path: completedPath,
            });
          }
        }

        // Check if all downloads finished
        const queueAction = onQueueCompleteRef.current;
        const allFinished = Object.values(nextSnapshot).every((d) => d.is_finished);
        if (allFinished && queueAction && queueAction !== "none") {
          invoke<string>("trigger_system_action", { action: queueAction })
            .then((res) => showToast("Acción de Cola Ejecutada", res, "info"))
            .catch(console.error);
        }
      }
    });

    const unlistenError = listen<{ id: string; error: string }>("download-error", (event) => {
      const errTs = nextDownloadOrderTimestamp();
      setDownloads((prev) => ({
        ...prev,
        [event.payload.id]: {
          ...prev[event.payload.id],
          status: `Error: ${event.payload.error}`,
          is_finished: true,
          is_error: true,
          added_at: prev[event.payload.id]?.added_at ?? errTs,
          completed_at: prev[event.payload.id]?.completed_at ?? errTs,
        },
      }));
      showToast("Error en Descarga", event.payload.error, "error");
      sendWinNotification({
        category: "error",
        title: "⚠️ Error en descarga",
        body: event.payload.error || "No se pudo completar la descarga",
      });
    });

    const unlistenTwitchLogin = listen<any>("twitch-login-success", async (event) => {
      try {
        const cfg = await invoke<AppConfig>("get_config");
        setConfig(cfg);
        const name = event.payload?.display_name || event.payload?.username || "Usuario";
        showToast("Sesión Iniciada", `Conectado exitosamente como ${name}`, "success");
        setLoginMessage(`¡Conectado exitosamente como ${name}!`);
      } catch (err) {
        console.error("Error refreshing config after twitch login", err);
      }
    });

    const unlistenTiktokLogin = listen<boolean>("tiktok-login-success", () => {
      setTiktokConnected(true);
      showToast("TikTok Conectado", "Sesión guardada. El Radar 24/7 ya puede grabar Lives de TikTok.", "success");
      handleCheckDaemonNow();
    });

    const unlistenDaemon = listen<WatchTarget[]>("daemon-targets-updated", (event) => {
      setDaemonTargets(event.payload);
      setLiveTick(Date.now());
      setDaemonProgressMap((prev) => {
        const recordingIds = new Set(event.payload.filter((t) => t.is_recording).map((t) => t.id));
        const next = { ...prev };
        let changed = false;
        for (const k of Object.keys(next)) {
          if (!recordingIds.has(k)) {
            delete next[k];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });

    const unlistenDaemonProgress = listen<{
      target_id: string;
      downloaded_bytes: number;
      speed_mbps: number;
      downloaded_segments: number;
      total_segments: number;
      downloaded_seconds: number;
      status: string;
    }>("daemon-recording-progress", (event) => {
      const p = event.payload;
      if (!p?.target_id) return;
      setDaemonProgressMap((prev) => ({
        ...prev,
        [p.target_id]: { ...p, updatedAt: Date.now() },
      }));
    });

    const unlistenLiveM3u8 = listen<LiveM3u8DetectedEvent>("daemon-live-m3u8", (event) => {
      const evt = event.payload;
      if (!evt) return;
      setDetectedM3u8History((prev) => {
        const next = [evt, ...prev].slice(0, 50);
        try {
          localStorage.setItem("twikhub_detected_m3u8_v1", JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      if (evt.mode === "notify_only") {
        showToast(
          `📡 M3U8 Detectado: ${evt.channel}`,
          `${evt.title || "Directo iniciado"} • Listo para copiar o descargar en máxima calidad.`,
          "info"
        );
      }
    });

    const unlistenDaemonAutoCompress = listen<{
      file_path: string;
      title: string;
      preset: string;
    }>("daemon-auto-compress", (event) => {
      const p = event.payload;
      if (!p?.file_path) return;
      const req = p.preset ? buildQuickCompressRequest(p.preset as QuickPresetId) : undefined;
      enqueueCompressItem(
        {
          title: p.title || p.file_path.split(/[\\/]/).pop() || "Grabación Radar",
          file_path: p.file_path,
        },
        req
      );
      setTimeout(() => {
        void handleStartCompressQueue();
      }, 150);
      showToast("Auto-Compresión Radar", `${p.title} enviado e iniciado en el Compresor`, "info");
    });

    return () => {
      unlistenProgress.then((f) => f());
      unlistenError.then((f) => f());
      unlistenTwitchLogin.then((f) => f());
      unlistenTiktokLogin.then((f) => f());
      unlistenDaemon.then((f) => f());
      unlistenDaemonProgress.then((f) => f());
      unlistenLiveM3u8.then((f) => f());
      unlistenDaemonAutoCompress.then((f) => f());
    };
  }, []);

  useEffect(() => {
    const handleGlobalClick = () => {
      if (contextMenu) setContextMenu(null);
    };
    window.addEventListener("click", handleGlobalClick);
    return () => window.removeEventListener("click", handleGlobalClick);
  }, [contextMenu]);

  const savedThumbsRef = useRef<Record<string, string>>({});
  savedThumbsRef.current = savedFilesThumbnails;
  const fetchingThumbsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (activeTab !== "queue" || !config?.history) return;
    const pending = config.history.filter(
      (item) =>
        item.file_path &&
        !savedThumbsRef.current[item.file_path] &&
        !fetchingThumbsRef.current.has(item.file_path)
    );
    if (pending.length === 0) return;

    let cancelled = false;
    let cursor = 0;
    const CONCURRENCY = 3;

    const runWorker = async () => {
      while (!cancelled && cursor < pending.length) {
        const item = pending[cursor++];
        if (!item?.file_path || fetchingThumbsRef.current.has(item.file_path)) continue;
        fetchingThumbsRef.current.add(item.file_path);
        const thumbTs =
          item.duration_seconds && item.duration_seconds > 60
            ? Math.min(Math.round(item.duration_seconds * 0.1), 600)
            : 3.0;
        try {
          const thumb = await invoke<string>("extract_video_thumbnail", {
    path: item.file_path,
            timeSeconds: thumbTs,
          });
          if (!cancelled) {
            setSavedFilesThumbnails((prev) => ({ ...prev, [item.file_path]: thumb }));
          }
        } catch {
          if (!cancelled) {
            setSavedFilesThumbnails((prev) => ({ ...prev, [item.file_path]: "NONE" }));
          }
        } finally {
          fetchingThumbsRef.current.delete(item.file_path);
        }
      }
    };

    Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => runWorker());
    return () => {
      cancelled = true;
    };
  }, [activeTab, config?.history]);

  const refreshSavedChannelsStatus = async () => {
    if (!config?.saved_channels || config.saved_channels.length === 0) {
      setSavedStatusList([]);
      return;
    }
    setSavedLoading(true);
    try {
      const statuses = await invoke<SavedChannelLiveStatus[]>("check_saved_channels_status", {
        channels: config.saved_channels,
      });
      setSavedStatusList(statuses);
      setLiveTick(Date.now());

      const nextLiveMap = new Map<string, boolean>();
      for (const c of statuses) {
        const key = `${c.platform.toLowerCase()}:${c.name.toLowerCase()}`;
        const cleanTwitchLogin = c.name.trim().replace(/^@+/, "").toLowerCase();
        nextLiveMap.set(key, Boolean(c.is_live));
        if (prevLiveMapRef.current !== null && c.is_live && !prevLiveMapRef.current.get(key)) {
          const platLabel = c.platform.toLowerCase() === "kick" ? "Kick" : "Twitch";
          const heroUrl =
            c.platform.toLowerCase() === "twitch"
              ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${cleanTwitchLogin}-640x360.jpg?t=${Date.now()}`
              : c.live_thumbnail || undefined;
          sendWinNotification({
            category: "live_stream",
            title: `🔴 ${c.display_name} inició directo en ${platLabel}`,
            body: c.title || "Transmisión en directo",
            subtext: `🎮 ${c.game_name || "General"}`,
            icon_url: c.avatar_url || undefined,
            hero_url: heroUrl,
          });
        }
      }
      prevLiveMapRef.current = nextLiveMap;
    } catch (err) {
      console.warn("Error al verificar estado de favoritos:", err);
    } finally {
      setSavedLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === "saved" || activeTab === "discover") {
      refreshSavedChannelsStatus();
      // Auto-refresh live status every 45 seconds (matching TwitchLink's smart live monitor)
      const pollTimer = setInterval(() => {
        refreshSavedChannelsStatus();
      }, 45000);
      return () => clearInterval(pollTimer);
    }
    if (activeTab === "daemon") {
      const refreshDaemon = () => {
        invoke<WatchTarget[]>("get_daemon_targets")
          .then((targets) => {
            setDaemonTargets(targets);
            setLiveTick(Date.now());
          })
          .catch(console.warn);
      };
      refreshDaemon();
      const daemonPollTimer = setInterval(refreshDaemon, 15000);
      return () => clearInterval(daemonPollTimer);
    }
  }, [activeTab, config?.saved_channels]);

  // Main search handler (Twitch, Kick, Web)
  const searchReqIdRef = useRef(0);
  const handleSearch = async (queryToSearch?: string, targetPlatform?: "twitch" | "kick" | "tiktok" | "web") => {
    const reqId = ++searchReqIdRef.current;
    const q = (queryToSearch !== undefined ? queryToSearch : searchQuery).trim();
    setSearchQuery("");
    if (!q) {
      setErrorMessage(null);
      return;
    }

    const lowerQ = q.toLowerCase();
    const isHttpUrl = /^https?:\/\//i.test(q);
    const isTwitchUrl = lowerQ.includes("twitch.tv/");
    const isKickUrl = lowerQ.includes("kick.com/");
    const isTikTokUrl = lowerQ.includes("tiktok.com/@") || lowerQ.includes("tiktok.com/");

    let currentPlatform: "twitch" | "kick" | "tiktok" | "web" = targetPlatform || platform;
    if (!targetPlatform) {
      if (isKickUrl) currentPlatform = "kick";
      else if (isTwitchUrl) currentPlatform = "twitch";
      else if (isTikTokUrl && (lowerQ.includes("/@") || lowerQ.endsWith("/live"))) currentPlatform = "tiktok";
      else if (isHttpUrl) currentPlatform = "web";
    }
    if (currentPlatform !== platform) {
      setPlatform(currentPlatform);
    }

    if (currentPlatform === "web" || (isHttpUrl && !isTwitchUrl && !isKickUrl && !(isTikTokUrl && currentPlatform === "tiktok"))) {
      setWebUrl(q);
      setActiveTab("web_downloader");
      handleExtractWebMedia(q);
      return;
    }

    if (activeTab !== "discover") {
      setActiveTab("discover");
    }

    setIsLoading(false);
    setErrorMessage(null);
    setChannel(null);
    setQualities([]);
    setVods([]);
    setClips([]);

    // 1. Check for Twitch VOD direct URL: e.g. twitch.tv/videos/12345678 or /video/12345678
    const twitchVodMatch = q.match(/(?:twitch\.tv\/(?:[a-zA-Z0-9_]+\/)?(?:videos|video)\/|videos\/)(\d+)/i);
    if (twitchVodMatch && twitchVodMatch[1]) {
      const vodId = twitchVodMatch[1];
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const vodInfo = await invoke<any>("get_twitch_vod_info", { vodId });
        const rawQuals = await invoke<StreamQuality[]>("get_twitch_vod_qualities", { vodId }).catch(() => []);
        if (reqId !== searchReqIdRef.current) return;
        const quals = sortQualitiesDesc(rawQuals);
        const defaultUrl = pickBestQualityUrl(quals);
        const defaultQual = quals.find((q) => q.url === defaultUrl) || quals[0];

        const durationSecs = Number(vodInfo.duration_seconds) || 0;
        const endH = Math.floor(durationSecs / 3600);
        const endM = Math.floor((durationSecs % 3600) / 60);
        const endS = Math.floor(durationSecs % 60);

        let generatedFilename = `[Vídeo] [${vodInfo.channel_display_name || vodInfo.channel_login}] ${vodInfo.title.replace(/[\\/:*?"<>|]/g, "_")}.mp4`;
        try {
          const currentTemplate = config?.filename_template || "[{channel}] {date} - {title} [{resolution}]";
          generatedFilename = await invoke<string>("generate_file_name", {
            template: currentTemplate,
            channel: vodInfo.channel_login || "streamer",
            title: vodInfo.title,
            resolution: defaultQual?.name || defaultQual?.resolution || "Source",
            contentType: "vod",
            createdAt: vodInfo.created_at || null,
          });
          generatedFilename = generatedFilename.replace(/\.(mp4|mkv|ts|mov|webm|flv|avi|m4v)$/i, "");
        } catch {
          // fallback
        }

        setDownloadModal({
          isOpen: true,
          type: "vod",
          id: vodId,
          title: vodInfo.title,
          channelLogin: vodInfo.channel_login || "",
          channelDisplayName: vodInfo.channel_display_name || vodInfo.channel_login || "",
          gameName: vodInfo.game_name || "Twitch",
  platform: "twitch",
          thumbnailUrl: vodInfo.thumbnail_url || "",
          durationSeconds: durationSecs,
          createdAt: vodInfo.created_at || new Date().toLocaleString(),
          availableQualities: quals,
          selectedQualityUrl: defaultQual?.url || "",
          selectedResolution: defaultQual?.name || defaultQual?.resolution || "Source",
          outputDir: config?.vod_download_dir || config?.download_dir || "",
          filename: generatedFilename,
          suggestedFilename: generatedFilename,
          format: config?.default_output_format || "mp4",
          stableSync: Boolean(config?.stable_edit_sync),
          cropFromType: "start",
          cropFromH: 0,
          cropFromM: 0,
          cropFromS: 0,
          cropToType: "end",
          cropToH: endH,
          cropToM: endM,
          cropToS: endS,
          downloadChat: false,
          unmuteAudio: config?.unmute_vods !== false,
          updateTrack: false,
          speedLimitMbS: config?.speed_limit_mbps || 0,
        });
        showToast("Vídeo Detectado", `Analizando: ${vodInfo.title}`, "info");
      } catch (err: any) {
        const msg = `Error al analizar vídeo de Twitch #${vodId}: ${typeof err === "string" ? err : err?.message || ""}`;
        setErrorMessage(msg);
        showToast("Error", msg, "error");
      } finally {
        setIsLoading(false);
      }
      return;
    }

    // 2. Check for Twitch Clip direct URL
    const twitchClipMatch = q.match(/(?:clips\.twitch\.tv\/|(?:twitch\.tv\/[a-zA-Z0-9_]+\/clip\/))([a-zA-Z0-9_\-]+)/i);
    if (twitchClipMatch && twitchClipMatch[1]) {
      const clipSlug = twitchClipMatch[1];
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const clipInfo = await invoke<any>("get_twitch_clip_info", { slug: clipSlug }).catch(() => null);
        const rawQuals: StreamQuality[] =
          clipInfo?.qualities && clipInfo.qualities.length > 0
            ? clipInfo.qualities
            : await invoke<StreamQuality[]>("get_twitch_clip_qualities", { slug: clipSlug });
        if (reqId !== searchReqIdRef.current) return;
        const quals = sortQualitiesDesc(rawQuals);
        const defaultUrl = pickBestQualityUrl(quals);
        const defaultQual = quals.find((q) => q.url === defaultUrl) || quals[0];
        const clipDur = Math.max(1, Math.round(Number(clipInfo?.duration_seconds) || 30));
        const endH = Math.floor(clipDur / 3600);
        const endM = Math.floor((clipDur % 3600) / 60);
        const endS = Math.floor(clipDur % 60);
        const clipTitle = clipInfo?.title || `Clip de Twitch: ${clipSlug}`;
        const clipChanLogin = clipInfo?.channel_login || "TwitchClip";
        const clipChanDisplay = clipInfo?.channel_display_name || clipChanLogin;

        let generatedFilename = `[Clip] [${clipChanDisplay}] ${clipSlug}`;
        try {
          const currentTemplate = config?.filename_template || "[{channel}] {date} - {title} [{resolution}]";
          generatedFilename = await invoke<string>("generate_file_name", {
            template: currentTemplate,
            channel: clipChanLogin,
            title: clipTitle,
            resolution: defaultQual?.name || defaultQual?.resolution || "1080p",
            contentType: "clip",
            createdAt: clipInfo?.created_at || null,
          });
          generatedFilename = generatedFilename.replace(/\.(mp4|mkv|ts|mov|webm|flv|avi|m4v)$/i, "");
        } catch {
          // fallback
        }

        setDownloadModal({
          isOpen: true,
          type: "clip",
          id: clipSlug,
          title: clipTitle,
          channelLogin: clipChanLogin,
          channelDisplayName: clipChanDisplay,
          gameName: clipInfo?.game_name || "Clip",
  platform: "twitch",
          thumbnailUrl: clipInfo?.thumbnail_url || "",
          durationSeconds: clipDur,
          createdAt: clipInfo?.created_at ? new Date(clipInfo.created_at).toLocaleString() : new Date().toLocaleString(),
          availableQualities: quals,
          selectedQualityUrl: defaultQual?.url || "",
          selectedResolution: defaultQual?.name || defaultQual?.resolution || "1080p",
          outputDir: config?.clip_download_dir || config?.download_dir || "",
          filename: generatedFilename,
          suggestedFilename: generatedFilename,
          format: config?.default_output_format || "mp4",
          stableSync: Boolean(config?.stable_edit_sync),
          cropFromType: "start",
          cropFromH: 0,
          cropFromM: 0,
          cropFromS: 0,
          cropToType: "end",
          cropToH: endH,
          cropToM: endM,
          cropToS: endS,
          downloadChat: false,
          unmuteAudio: false,
          updateTrack: false,
          speedLimitMbS: config?.speed_limit_mbps || 0,
        });
        showToast("Clip Detectado", `${clipTitle} listo para descargar`, "info");
      } catch (err: any) {
        const msg = `Error al analizar clip de Twitch: ${typeof err === "string" ? err : err?.message || ""}`;
        setErrorMessage(msg);
        showToast("Error", msg, "error");
      } finally {
        setIsLoading(false);
      }
      return;
    }

    // 2a-kick. Check for Kick Clip direct URL: e.g. kick.com/<channel>/clips/<clip_id> or kick.com/clips/<clip_id>
    const kickClipMatch = q.match(/(?:kick\.com\/([a-zA-Z0-9_-]+)\/clips\/|kick\.com\/clips\/)([a-zA-Z0-9_\-]+)/i);
    if (kickClipMatch && kickClipMatch[2]) {
      const channelSlug = kickClipMatch[1] || null;
      const clipId = kickClipMatch[2];
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const clipInfo = await invoke<any>("get_kick_clip_info", { clipId, channelSlug });
        const rawQuals = await invoke<StreamQuality[]>("get_kick_video_qualities", {
          videoId: clipInfo.clip_url,
          channelSlug,
        }).catch(() => [] as StreamQuality[]);
        if (reqId !== searchReqIdRef.current) return;
        const quals =
          rawQuals.length > 0
            ? sortQualitiesDesc(rawQuals)
            : [{ name: "Original", resolution: "Source", fps: 60, bandwidth: 6000000, url: clipInfo.clip_url }];
        const defaultUrl = pickBestQualityUrl(quals) || clipInfo.clip_url;
        const defaultQual = quals.find((q) => q.url === defaultUrl) || quals[0];
        const durationSecs = Math.max(1, Math.round(Number(clipInfo.duration) || 30));
        const endH = Math.floor(durationSecs / 3600);
        const endM = Math.floor((durationSecs % 3600) / 60);
        const endS = Math.floor(durationSecs % 60);

        let generatedFilename = `[Clip] [${clipInfo.channel_display_name || clipInfo.channel_slug || "Kick"}] ${clipInfo.title}`;
        try {
          const currentTemplate = config?.filename_template || "[{channel}] {date} - {title} [{resolution}]";
          generatedFilename = await invoke<string>("generate_file_name", {
            template: currentTemplate,
            channel: clipInfo.channel_slug || channelSlug || "Kick",
            title: clipInfo.title,
            resolution: defaultQual?.name || "Source",
            contentType: "clip",
            createdAt: clipInfo.created_at || null,
          });
          generatedFilename = generatedFilename.replace(/\.(mp4|mkv|ts|mov|webm|flv|avi|m4v)$/i, "");
        } catch {
          // fallback
        }

        setDownloadModal({
          isOpen: true,
          type: "clip",
          id: clipInfo.id || clipId,
          title: clipInfo.title,
          channelLogin: clipInfo.channel_slug || channelSlug || "",
          channelDisplayName: clipInfo.channel_display_name || clipInfo.channel_slug || channelSlug || "Kick",
          gameName: clipInfo.game_name || "Kick",
  platform: "kick",
          thumbnailUrl: clipInfo.thumbnail || "",
          durationSeconds: durationSecs,
          createdAt: clipInfo.created_at ? new Date(clipInfo.created_at).toLocaleString() : new Date().toLocaleString(),
          availableQualities: quals,
          selectedQualityUrl: defaultUrl,
          selectedResolution: defaultQual?.name || defaultQual?.resolution || "Source",
          outputDir: config?.clip_download_dir || config?.download_dir || "",
          filename: generatedFilename,
          suggestedFilename: generatedFilename,
          format: config?.default_output_format || "mp4",
          stableSync: Boolean(config?.stable_edit_sync),
          cropFromType: "start",
          cropFromH: 0,
          cropFromM: 0,
          cropFromS: 0,
          cropToType: "end",
          cropToH: endH,
          cropToM: endM,
          cropToS: endS,
          downloadChat: false,
          unmuteAudio: false,
          updateTrack: false,
          speedLimitMbS: config?.speed_limit_mbps || 0,
        });
        showToast("Clip de Kick Detectado", `${clipInfo.title} listo para descargar`, "info");
      } catch (err: any) {
        const msg = `Error al analizar clip de Kick: ${typeof err === "string" ? err : err?.message || ""}`;
        setErrorMessage(msg);
        showToast("Error", msg, "error");
      } finally {
        setIsLoading(false);
      }
      return;
    }

    // 2b. Check for Kick VOD direct URL: e.g. kick.com/video/<uuid> or kick.com/<channel>/videos/<uuid>
    const kickVodMatch = q.match(/(?:kick\.com\/([a-zA-Z0-9_-]+)\/(?:videos|video)\/|kick\.com\/video\/)([a-zA-Z0-9_\-]+)/i);
    if (kickVodMatch && kickVodMatch[2]) {
      const channelSlug = kickVodMatch[1] || null;
      const videoId = kickVodMatch[2];
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const vodInfo = await invoke<any>("get_kick_video_info", { videoId, channelSlug });
        const rawQuals = await invoke<StreamQuality[]>("get_kick_video_qualities", { videoId, channelSlug }).catch(() => []);
        if (reqId !== searchReqIdRef.current) return;
        const quals = sortQualitiesDesc(rawQuals);
        const defaultUrl = pickBestQualityUrl(quals);
        const defaultQual = quals.find((q) => q.url === defaultUrl) || quals[0];

        const durationSecs = Number(vodInfo.duration_seconds) || 0;
        const endH = Math.floor(durationSecs / 3600);
        const endM = Math.floor((durationSecs % 3600) / 60);
        const endS = Math.floor(durationSecs % 60);

        let generatedFilename = `[Vídeo] [${vodInfo.channel_display_name || vodInfo.channel_slug}] ${vodInfo.title.replace(/[\\/:*?"<>|]/g, "_")}.mp4`;
        try {
          const currentTemplate = config?.filename_template || "[{channel}] {date} - {title} [{resolution}]";
          generatedFilename = await invoke<string>("generate_file_name", {
            template: currentTemplate,
            channel: vodInfo.channel_slug || "streamer",
            title: vodInfo.title,
            resolution: defaultQual?.resolution || defaultQual?.name || "Source",
            contentType: "vod",
            createdAt: vodInfo.created_at || null,
          });
          generatedFilename = generatedFilename.replace(/\.(mp4|mkv|ts|mov)$/i, "");
        } catch {
          // fallback
        }

        setDownloadModal({
          isOpen: true,
          type: "vod",
          id: videoId,
          title: vodInfo.title,
          channelLogin: vodInfo.channel_slug || "",
          channelDisplayName: vodInfo.channel_display_name || vodInfo.channel_slug || "",
          gameName: vodInfo.game_name || "Kick",
  platform: "kick",
          thumbnailUrl: vodInfo.thumbnail_url || "",
          durationSeconds: durationSecs,
          createdAt: vodInfo.created_at || new Date().toLocaleString(),
          availableQualities: quals.length > 0 ? quals : [{ name: "Source", resolution: "Source", fps: 60, bandwidth: 6000000, url: vodInfo.source_m3u8 }],
          selectedQualityUrl: defaultQual?.url || vodInfo.source_m3u8 || "",
          selectedResolution: defaultQual?.resolution || defaultQual?.name || "Source",
          outputDir: config?.vod_download_dir || config?.download_dir || "",
          filename: generatedFilename,
          suggestedFilename: generatedFilename,
          format: config?.default_output_format || "mp4",
          stableSync: Boolean(config?.stable_edit_sync),
          cropFromType: "start",
          cropFromH: 0,
          cropFromM: 0,
          cropFromS: 0,
          cropToType: "end",
          cropToH: endH,
          cropToM: endM,
          cropToS: endS,
          downloadChat: false,
          unmuteAudio: false,
          updateTrack: false,
          speedLimitMbS: config?.speed_limit_mbps || 0,
        });
        showToast("Vídeo de Kick Detectado", `Analizando: ${vodInfo.title}`, "info");
      } catch (err: any) {
        const msg = `Error al analizar vídeo de Kick: ${typeof err === "string" ? err : err?.message || ""}`;
        setErrorMessage(msg);
        showToast("Error", msg, "error");
      } finally {
        setIsLoading(false);
      }
      return;
    }

    // 3. Check for Channel subtab URL (e.g. twitch.tv/channel/videos or /clips)
    let initialSubTab: "live" | "vods" | "clips" = "live";
    const subTabMatch = q.match(/(?:twitch\.tv|kick\.com)\/([a-zA-Z0-9_-]+)\/(videos|clips)/i);
    if (subTabMatch) {
      if (subTabMatch[2].toLowerCase() === "videos") initialSubTab = "vods";
      if (subTabMatch[2].toLowerCase() === "clips") initialSubTab = "clips";
    }
    setChannelSubTab(initialSubTab);

    let cleanQuery = q.trim();
    if (cleanQuery.includes("twitch.tv/")) {
      const parts = cleanQuery.split("twitch.tv/")[1].split("?")[0].split("/").filter(Boolean);
      cleanQuery = parts[0] || "";
    } else if (cleanQuery.includes("kick.com/")) {
      const parts = cleanQuery.split("kick.com/")[1].split("?")[0].split("/").filter(Boolean);
      cleanQuery = parts[0] || "";
    } else if (cleanQuery.includes("tiktok.com/")) {
      const atMatch = cleanQuery.match(/@([a-zA-Z0-9_.-]+)/);
      if (atMatch?.[1]) {
        cleanQuery = atMatch[1];
      } else {
        const parts = cleanQuery.split("tiktok.com/")[1].split("?")[0].split("/").filter(Boolean);
        cleanQuery = parts[0] || "";
      }
    }
    cleanQuery = cleanQuery.replace(/^@+/, "").trim().toLowerCase();

    if (cleanQuery === "videos" || cleanQuery === "clips" || cleanQuery === "clip" || cleanQuery === "video") {
      setErrorMessage("Por favor ingresa un nombre de canal (ej. arigameplays) o un enlace completo (ej. twitch.tv/videos/123456789)");
      return;
    }

    setIsLoading(true);
    try {
      if (currentPlatform === "twitch") {
        const chan = await invoke<any>("get_twitch_channel", { login: cleanQuery });
        if (reqId !== searchReqIdRef.current) return;
        setChannel({
          id: chan.id,
          login: chan.login,
          display_name: chan.display_name,
          description: chan.description,
  profile_image_url: chan.profile_image_url,
          banner_image_url: chan.banner_image_url,
          offline_banner_image: chan.offline_image_url,
          followers_count: chan.followers_count,
          is_partner: chan.is_partner,
          is_affiliate: chan.is_affiliate,
          is_live: chan.is_live,
          title: chan.title,
          game_name: chan.game_name,
          viewer_count: chan.viewer_count,
          last_broadcast_title: chan.last_broadcast_title,
          last_broadcast_time: chan.last_broadcast_time,
          last_broadcast_game: chan.last_broadcast_game,
          last_broadcast_boxart: chan.last_broadcast_boxart,
        });

        if (chan.is_live) {
          invoke<StreamQuality[]>("get_twitch_qualities", { login: cleanQuery })
            .then((q) => setQualities(sortQualitiesDesc(q)))
            .catch(console.warn);
        }

        invoke<any[]>("get_twitch_channel_videos", { login: cleanQuery, limit: 40 })
          .then((vList) => {
            setVods(
              vList.map((v) => ({
                id: v.id,
                title: v.title,
                duration_seconds: v.duration_seconds,
                thumbnail_url: (v.thumbnail_url || "").replace("%{width}", "640").replace("%{height}", "360"),
                created_at: new Date(v.created_at).toLocaleString(),
                view_count: v.view_count,
                game_name: v.game_name,
              }))
            );
            if (!chan.is_live && initialSubTab === "live") {
              setChannelSubTab(vList.length > 0 ? "vods" : "clips");
            }
          })
          .catch((err) => {
            console.warn("Error cargando VODs Twitch:", err);
            showToast("Error al cargar VODs de Twitch", typeof err === "string" ? err : String(err), "error");
          });

        fetchChannelClips(cleanQuery, "twitch", clipFilterPeriod, clipSortOrder, false);
      } else if (currentPlatform === "tiktok") {
        const tt = await invoke<any>("get_tiktok_channel", { username: cleanQuery });
        if (reqId !== searchReqIdRef.current) return;
        setChannel({
          id: tt.username,
          login: tt.username,
          display_name: tt.display_name || tt.username,
          description: tt.bio || "",
          profile_image_url: tt.avatar_url || "",
          banner_image_url: tt.thumbnail_url || tt.avatar_url || "",
          followers_count: tt.followers_count || 0,
          is_verified: Boolean(tt.is_verified),
          is_live: Boolean(tt.is_live),
          title: tt.title || (tt.is_live ? `TikTok Live @${tt.username}` : ""),
          thumbnail: tt.thumbnail_url || tt.avatar_url || "",
          category: "TikTok Live",
          viewers: tt.viewers || 0,
          viewer_count: tt.viewers || 0,
        });
        setChannelSubTab("live");
        setVods([]);
        setClips([]);
        if (tt.is_live) {
          if (Array.isArray(tt.qualities) && tt.qualities.length > 0) {
            setQualities(sortQualitiesDesc(tt.qualities));
          } else if (tt.needs_auth) {
            showToast(
              "TikTok requiere sesión",
              "El canal está en vivo pero TikTok bloqueó el flujo. Conecta tu sesión de TikTok en Radar 24/7.",
              "info"
            );
          }
        }
      } else {
        // Kick Channel (via Windows curl.exe SChannel backend)
        const chan = await invoke<any>("get_kick_channel", { slug: cleanQuery });
        setChannel({
          id: chan.id,
          login: chan.slug,
          display_name: chan.username,
          description: chan.bio,
  profile_image_url: chan.profile_pic,
          banner_image_url: chan.banner_image,
          offline_banner_image: chan.offline_banner_image,
          followers_count: chan.followers_count,
          is_verified: chan.is_verified,
          is_affiliate: chan.is_affiliate,
          is_live: chan.is_live,
          title: chan.title,
          thumbnail: chan.thumbnail,
          category: chan.category,
          viewers: chan.viewers,
          last_broadcast_title: chan.last_broadcast_title,
          last_broadcast_time: chan.last_broadcast_time,
        });

        if (chan.is_live) {
          invoke<StreamQuality[]>("get_kick_qualities", { slug: cleanQuery })
            .then((q) => {
              if (reqId === searchReqIdRef.current) setQualities(sortQualitiesDesc(q));
            })
            .catch(console.warn);
        }

        invoke<any[]>("get_kick_videos", { slug: cleanQuery })
          .then((vList) => {
            if (reqId !== searchReqIdRef.current) return;
            setVods(
              vList.map((v) => ({
                id: v.uuid || v.id.toString(),
                title: v.title,
                duration_seconds: v.duration,
                thumbnail_url: v.thumbnail,
                created_at: new Date(v.created_at).toLocaleString(),
                raw_date: v.created_at,
                view_count: v.views || 0,
                game_name: v.game_name || undefined,
                source_m3u8: v.source_m3u8,
                is_live: Boolean(v.is_live),
              }))
            );
            if (!chan.is_live && initialSubTab === "live") {
              setChannelSubTab(vList.length > 0 ? "vods" : "clips");
            }
          })
          .catch((err) => {
            console.warn("Error cargando VODs Kick:", err);
            showToast("Error al cargar VODs de Kick", typeof err === "string" ? err : String(err), "error");
          });

        fetchChannelClips(cleanQuery, "kick", clipFilterPeriod, clipSortOrder, false);
      }
    } catch (err: any) {
      if (reqId !== searchReqIdRef.current) return;
      const platformName = currentPlatform === "kick" ? "Kick" : currentPlatform === "tiktok" ? "TikTok" : "Twitch";
      const errDetail = typeof err === "string" ? err : err?.message || "";
      const msg = errDetail && !errDetail.includes("no encontrado") 
        ? `Error al buscar '${cleanQuery}' en ${platformName}: ${errDetail}`
        : `No se encontró el canal '${cleanQuery}' en ${platformName}`;
      setErrorMessage(msg);
      showToast("Búsqueda", msg, "error");
    } finally {
      if (reqId === searchReqIdRef.current) setIsLoading(false);
    }
  };

  // Following list filtered and sorted (matching image 4)
  const filteredFollowing = useMemo(() => {
    let list = savedStatusList.length > 0
      ? [...savedStatusList]
      : (config?.saved_channels || []).map((c) => ({
  platform: c.platform,
          name: c.name,
          display_name: c.display_name,
          avatar_url: c.avatar_url,
          is_live: false,
          title: "",
          game_name: "",
          viewer_count: 0,
          followers_count: 0,
          live_thumbnail: "",
          banner_url: c.avatar_url,
          last_broadcast_title: undefined,
        }));

    if (followingPlatform !== "all") {
      list = list.filter((c) => c.platform.toLowerCase() === followingPlatform);
    }

    if (followingStatus === "live") {
      list = list.filter((c) => c.is_live);
    } else if (followingStatus === "offline") {
      list = list.filter((c) => !c.is_live);
    }

    if (followingSearch.trim()) {
      const q = followingSearch.toLowerCase();
      list = list.filter(
        (c) =>
          c.display_name.toLowerCase().includes(q) ||
          c.name.toLowerCase().includes(q) ||
          c.title.toLowerCase().includes(q)
      );
    }

    if (followingSort === "live_first") {
      list.sort(compareChannelsLiveViewersThenAZ);
    } else if (followingSort === "az") {
      list.sort(compareChannelNameAZ);
    } else if (followingSort === "followers") {
      list.sort((a, b) => (b.followers_count || 0) - (a.followers_count || 0) || compareChannelNameAZ(a, b));
    }

    return list;
  }, [savedStatusList, config?.saved_channels, followingPlatform, followingStatus, followingSearch, followingSort]);

  const handleQuickAddToRadar = async (channelName: string, targetPlatform: "twitch" | "kick" | "tiktok") => {
    const clean = channelName.trim().replace(/^@+/, "").toLowerCase();
    if (!clean) return;
    const existing = daemonTargets.find(
      (t) => t.channel.toLowerCase() === clean && t.platform.toLowerCase() === targetPlatform
    );
    if (existing) {
      setActiveTab("daemon");
      showToast("Ya está en Radar 24/7", `${clean} ya tiene una regla configurada.`, "info");
      return;
    }
    const target: WatchTarget = {
      id: `rule_${Date.now()}`,
      platform: targetPlatform,
      channel: clean,
      enabled: true,
      quality: "source",
      is_recording: false,
      ad_handling: "global",
      record_mode: targetPlatform === "tiktok" ? "live" : "dvr_from_start",
      output_format: "global",
      stable_sync: false,
      use_filename_template: true,
    };
    try {
      await invoke("add_daemon_target", { target });
      const updated = await invoke<WatchTarget[]>("get_daemon_targets");
      setDaemonTargets(updated);
      showToast(
        "Añadido a Radar 24/7",
        targetPlatform === "tiktok"
          ? `${clean} (TikTok) se grabará automáticamente al iniciar Live.`
          : `${clean} (${targetPlatform}) se grabará desde minuto 0 al iniciar directo.`,
        "success"
      );
    } catch (e: any) {
      showToast("Error al añadir a Radar 24/7", String(e), "error");
    }
  };

  // Daemon 24/7 Watch Rules Handlers
  const handleAddDaemonRule = async () => {
    let cleanChannel = newRuleChannel.trim();
    if (newRulePlatform === "youtube") {
      const ucMatch = cleanChannel.match(/youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{20,28})/i);
      if (ucMatch?.[1]) {
        cleanChannel = ucMatch[1];
      } else if (cleanChannel.includes("youtube.com/") || cleanChannel.includes("@")) {
        const atMatch = cleanChannel.match(/@([a-zA-Z0-9_.-]+)/);
        if (atMatch?.[1]) {
          cleanChannel = `@${atMatch[1]}`;
        } else {
          cleanChannel = cleanChannel.replace(/\/(videos|shorts|streams|featured|about).*$/i, "").trim();
        }
      }
    } else {
      if (cleanChannel.includes("tiktok.com/") || cleanChannel.includes("@")) {
        const atMatch = cleanChannel.match(/@([a-zA-Z0-9_.-]+)/);
        if (atMatch?.[1]) cleanChannel = atMatch[1];
      }
      cleanChannel = cleanChannel.replace(/^@/, "").toLowerCase();
    }
    if (!cleanChannel) {
      setDaemonMessage("Introduce el nombre del canal a vigilar");
      return;
    }
    const existing = daemonTargets.find(
      (t) =>
        t.channel.trim().replace(/^@/, "").toLowerCase() === cleanChannel &&
        t.platform.toLowerCase() === newRulePlatform.toLowerCase()
    );
    if (existing) {
      setDaemonMessage(`⚠️ Ya existe una regla para ${cleanChannel} (${newRulePlatform}).`);
      showToast("Regla duplicada", `${cleanChannel} ya tiene una regla en Radar 24/7.`, "info");
      return;
    }
    const target: WatchTarget = {
      id: `rule_${Date.now()}`,
      platform: newRulePlatform,
      channel: cleanChannel,
      enabled: true,
      quality: newRuleQuality,
      category_filter: newRuleGame.trim() || undefined,
      title_regex: newRuleTitleFilter.trim() || undefined,
      discord_webhook: newRuleWebhook.trim() || undefined,
      is_recording: false,
      output_dir: newRuleSaveDir.trim() || undefined,
      ad_handling: newRuleAdHandling,
      record_mode: newRuleRecordMode,
      output_format: newRuleFormat,
      stable_sync: newRuleStableSync,
      use_filename_template: newRuleUseTemplate,
      filename_template: newRuleTemplate.trim() || undefined,
      min_duration_secs:
        newRulePlatform === "youtube" && newRuleMinDurationSecs > 0
          ? newRuleMinDurationSecs
          : undefined,
    };

    try {
      await invoke("add_daemon_target", { target });
      const updated = await invoke<WatchTarget[]>("get_daemon_targets");
      setDaemonTargets(updated);
      setNewRuleChannel("");
      setNewRuleGame("");
      setNewRuleTitleFilter("");
      setNewRuleAdHandling("global");
      setNewRuleRecordMode("live");
      setNewRuleFormat("global");
      setNewRuleStableSync(false);
      setNewRuleUseTemplate(true);
      setNewRuleTemplate("");
      setNewRuleWebhook("");
      setNewRuleSaveDir("");
      setDaemonMessage("✓ Regla añadida con éxito. TwikHub vigilará el canal 24/7.");
    } catch (e: any) {
      setDaemonMessage(`Error al añadir regla: ${e}`);
    }
  };

  const handleDirectM3u8Download = async (
    m3u8Url: string,
    title: string,
    channelName: string,
    updateTrack: boolean,
    sourcePlatform: string = "twitch"
  ) => {
    const cleanUrl = m3u8Url.trim();
    if (!cleanUrl) {
      showToast("Enlace vacío", "Introduce o selecciona un enlace .m3u8 válido.", "error");
      return;
    }
    const baseDir = config?.stream_download_dir || config?.download_dir || "C:\\Downloads";
    const okDisk = await checkDiskSpaceBeforeDownload(baseDir);
    if (!okDisk) return;

    const fmt = config?.default_output_format || "mp4";
    const ext = getFormatFileExt(fmt);
    const safeStem = (title || channelName || "stream")
      .replace(/[/\\?%*:|"<>]/g, "_")
      .slice(0, 64);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const sep = baseDir.includes("\\") ? "\\" : "/";
    const outPath = `${baseDir.replace(/[\\/]+$/, "")}${sep}[${channelName || "M3U8"}]_${safeStem}_${stamp}.${ext}`;
    const downloadId = `m3u8_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    setDownloads((prev) => ({
      ...prev,
      [downloadId]: {
        id: downloadId,
        downloaded_bytes: 0,
        total_bytes: 0,
        downloaded_segments: 0,
        total_segments: 0,
        speed_mbps: 0,
percentage: 0,
        status: updateTrack ? "Iniciando captura M3U8 (Máxima Calidad)..." : "Descargando M3U8...",
        is_finished: false,
        title: title || `M3U8 (${channelName || "Directo"})`,
        channel_name: channelName || "M3U8",
platform: sourcePlatform,
        resolution: "Source",
        content_type: updateTrack ? "Stream (M3U8)" : "VOD (M3U8)",
        file_path: outPath,
        update_track: updateTrack,
        added_at: nextDownloadOrderTimestamp(),
      },
    }));

    setActiveTab("queue");
    showToast("Descarga M3U8 Iniciada", `Guardando en máxima calidad: ${outPath}`, "success");

    try {
      await invoke("start_download", {
        id: downloadId,
        m3u8Url: cleanUrl,
        outputPath: outPath,
        cropStart: null,
        cropEnd: null,
        adHandling: config?.ad_handling || "skip",
        audioOnly: false,
        unmuteVods: config?.unmute_vods !== false,
        updateTrack,
        speedLimitMbS: config?.speed_limit_mbps && config.speed_limit_mbps > 0 ? config.speed_limit_mbps : null,
        outputFormat: fmt,
        stableSync: Boolean(config?.stable_edit_sync),
        title: title || channelName || "M3U8",
        channel: channelName || "M3U8",
        contentType: updateTrack ? "stream" : "vod",
      });
    } catch (err) {
      showToast("Error al descargar M3U8", String(err), "error");
    }
  };

  const handleToggleDaemonRule = async (id: string, currentEnabled: boolean) => {
    try {
      await invoke("toggle_daemon_target", { id, enabled: !currentEnabled });
      const updated = await invoke<WatchTarget[]>("get_daemon_targets");
      setDaemonTargets(updated);
    } catch (e) {
      console.warn("Error toggling daemon rule:", e);
    }
  };

  const handleRemoveDaemonRule = async (id: string) => {
    try {
      await invoke("remove_daemon_target", { id });
      const updated = await invoke<WatchTarget[]>("get_daemon_targets");
      setDaemonTargets(updated);
    } catch (e) {
      console.warn("Error removing daemon rule:", e);
    }
  };

  const handleSaveDaemonRuleEdit = async () => {
    if (!editingDaemonRule) return;
    const cleanChannel = editingDaemonRule.channel.trim().replace(/^@/, "").toLowerCase();
    if (!cleanChannel) {
      showToast("Canal requerido", "Introduce el nombre del canal a vigilar.", "error");
      return;
    }

    const updatedTarget: WatchTarget = {
      ...editingDaemonRule,
      channel: cleanChannel,
      category_filter: editingDaemonRule.category_filter?.trim() || undefined,
      title_regex: editingDaemonRule.title_regex?.trim() || undefined,
      discord_webhook: editingDaemonRule.discord_webhook?.trim() || undefined,
      output_dir: editingDaemonRule.output_dir?.trim() || undefined,
      ad_handling: editingDaemonRule.ad_handling || "global",
      use_filename_template: !!editingDaemonRule.use_filename_template,
      filename_template: editingDaemonRule.filename_template?.trim() || undefined,
    };

    try {
      await invoke("update_daemon_target", { target: updatedTarget });
      const updated = await invoke<WatchTarget[]>("get_daemon_targets");
      setDaemonTargets(updated);
      setEditingDaemonRule(null);
      setDaemonMessage(`✓ Regla de ${cleanChannel} actualizada.`);
      showToast("Regla Actualizada", `Se guardaron los cambios para ${cleanChannel}.`, "success");
    } catch (e: any) {
      showToast("Error al guardar", `No se pudo actualizar la regla: ${e}`, "error");
    }
  };

  const handleCheckDaemonNow = async () => {
    setDaemonChecking(true);
    try {
      const updated = await invoke<WatchTarget[]>("check_daemon_targets_now");
      setDaemonTargets(updated);
      setLiveTick(Date.now());
      showToast("Vigilancia Actualizada", "Se ha comprobado el estado de todos los canales en vigilancia.", "success");
    } catch (e: any) {
      console.warn("Error checking daemon targets:", e);
      showToast("Error", `No se pudo comprobar: ${e}`, "error");
    } finally {
      setDaemonChecking(false);
    }
  };

  useEffect(() => {
    try {
      localStorage.setItem("twikhub_daemon_sort_mode", daemonSortMode);
    } catch {
      // ignore storage errors
    }
  }, [daemonSortMode]);

  const daemonGroups = useMemo(() => {
    const set = new Set<string>();
    for (const t of daemonTargets) {
      const g = t.group_tag?.trim();
      if (g) set.add(g);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [daemonTargets]);

  const displayedDaemonTargets = useMemo(() => {
    const filtered =
      daemonGroupFilter === "all"
        ? daemonTargets
        : daemonTargets.filter((t) => (t.group_tag?.trim() || "") === daemonGroupFilter);
    if (daemonSortMode === "manual") return filtered;
    const rank = (t: WatchTarget): number => {
      if (t.is_recording) return 0;
      const st = (t.last_status || "").toLowerCase();
      if (st.includes("directo")) return 1;
      if (t.enabled) return 2;
      return 3;
    };
    return filtered
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const ra = rank(a.item);
        const rb = rank(b.item);
        return ra !== rb ? ra - rb : a.idx - b.idx;
      })
      .map((entry) => entry.item);
  }, [daemonTargets, daemonSortMode, daemonGroupFilter]);

  const handleToggleDaemonGroup = async (enable: boolean) => {
    const targetsToUpdate = displayedDaemonTargets.filter((t) => t.enabled !== enable);
    if (targetsToUpdate.length === 0) return;
    try {
      await Promise.all(
        targetsToUpdate.map((t) =>
          invoke("toggle_daemon_target", { id: t.id, enabled: enable })
        )
      );
      const updated = await invoke<WatchTarget[]>("get_daemon_targets");
      setDaemonTargets(updated);
      showToast(
        enable ? "Grupo reanudado" : "Grupo pausado",
        `${targetsToUpdate.length} regla(s) ${enable ? "activadas" : "pausadas"}.`,
        "info"
      );
    } catch (e: any) {
      showToast("Error al actualizar grupo", String(e), "error");
    }
  };

  const persistDaemonOrder = async (nextList: WatchTarget[]) => {
    if (daemonSortMode !== "manual") {
      setDaemonSortMode("manual");
    }
    setDaemonTargets(nextList);
    try {
      const updated = await invoke<WatchTarget[]>("reorder_daemon_targets", {
        orderedIds: nextList.map((t) => t.id),
      });
      setDaemonTargets(updated);
    } catch (e: any) {
      showToast("Error al ordenar", String(e), "error");
    }
  };

  const moveDaemonTarget = async (id: string, dir: "up" | "down" | "top") => {
    const base = [...displayedDaemonTargets];
    const idx = base.findIndex((t) => t.id === id);
    if (idx < 0) return;
    if (dir === "up" && idx > 0) {
      [base[idx - 1], base[idx]] = [base[idx], base[idx - 1]];
    } else if (dir === "down" && idx < base.length - 1) {
      [base[idx], base[idx + 1]] = [base[idx + 1], base[idx]];
    } else if (dir === "top" && idx > 0) {
      const [item] = base.splice(idx, 1);
      base.unshift(item);
    } else {
      return;
    }
    await persistDaemonOrder(base);
  };

  const dropDaemonTargetOn = async (sourceId: string, targetId: string) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const base = [...displayedDaemonTargets];
    const fromIdx = base.findIndex((t) => t.id === sourceId);
    const toIdx = base.findIndex((t) => t.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = base.splice(fromIdx, 1);
    base.splice(toIdx, 0, moved);
    await persistDaemonOrder(base);
  };

  // Web Media Extraction & Advanced Modal (matching image 6)
  const handleExtractWebMedia = async (urlToExtract?: string) => {
    const targetUrl = (urlToExtract || webUrl).trim();
    if (!targetUrl) return;

    setWebExtracting(true);
    setWebError(null);
    setWebItem(null);
    setWebSelectedImages(new Set());
    setWebSuccessMessage(null);

    try {
      const item = await invoke<WebMediaItem>("extract_web_media", { url: targetUrl });
      setWebItem(item);
      if (item.is_gallery) {
        setWebSelectedImages(new Set(item.images.map((_, i) => i)));
      } else {
        setWebModalFileName(item.title);
        setWebModalFormat(item.formats.length > 0 ? item.formats[0].format_id : "best");
      }
    } catch (err: any) {
      setWebError(typeof err === "string" ? err : err.message || "Error al procesar enlace web");
    } finally {
      setWebExtracting(false);
    }
  };

  const handleConfirmWebDownloadAdvanced = async () => {
    if (!webItem || !webDownloadDir) return;

    const okDisk = await checkDiskSpaceBeforeDownload(webDownloadDir);
    if (!okDisk) return;

    // Permanently save only the Web download directory without mutating master download_dir
    const currentCfg = configRef.current || config;
    if (currentCfg && webDownloadDir.trim()) {
      const chosen = webDownloadDir.trim();
      const newCfg = { ...currentCfg, web_download_dir: chosen };
      configRef.current = newCfg;
      setConfig(newCfg);
      invoke("save_config", { config: newCfg }).catch(console.warn);
    }

    const sanitizedTitle = (webModalFileName || webItem.title)
      .replace(/[/\\?%*:|"<>]/g, "_")
      .trim();
    const safeTitle =
      Array.from(sanitizedTitle).slice(0, 45).join("").trim().replace(/[. ]+$/, "") ||
      `web_${Date.now()}`;
    const ext = webModalIsAudio ? webModalAudioFormat : "mp4";
    const normalizedWebDir = webDownloadDir.trim().replace(/[\\/]+$/, "");
    const outPath = `${normalizedWebDir}\\${safeTitle}.${ext}`;

    const downloadId = `web_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setDownloads((prev) => ({
      ...prev,
      [downloadId]: {
        id: downloadId,
        downloaded_bytes: 0,
        total_bytes: 0,
        downloaded_segments: 0,
        total_segments: 0,
        speed_mbps: 0,
percentage: 0,
        status: webModalIsAudio ? "Extrayendo audio con yt-dlp..." : "Descargando vídeo con yt-dlp...",
        is_finished: false,
        title: `${webItem.uploader}: ${safeTitle}`,
        thumbnail_url: webItem.thumbnail_url,
        channel_name: webItem.uploader || "Web",
platform: "web",
        content_type: webModalIsAudio ? "Audio (Web)" : "Vídeo (Web)",
        file_path: outPath,
        added_at: nextDownloadOrderTimestamp(),
      },
    }));

    setWebModalOpen(false);
    setWebSuccessMessage("¡Descarga encolada!");
    setActiveTab("queue");

    try {
      await invoke("download_web_video_advanced", {
        downloadId,
        opts: {
          url: webItem.url,
          output_path: outPath,
          format_id: webModalFormat === "best" ? null : webModalFormat,
          is_audio_only: webModalIsAudio,
          audio_format: webModalAudioFormat,
          download_subtitles: webModalSubtitles,
          subtitle_langs: webModalSubtitleLangs,
          embed_subtitles: webModalEmbedSubs,
          download_thumbnail: webModalDownloadThumb,
          embed_thumbnail: webModalEmbedThumb,
          cookies_browser: webModalCookies === "none" || webModalCookies === "auto" ? null : webModalCookies,
          cookies_file: webModalCookiesFile || null,
          embed_metadata: webModalEmbedMetadata,
          embed_chapters: webModalEmbedChapters,
          sponsorblock: webModalSponsorblock === "off" ? null : webModalSponsorblock,
        },
      });

      const doneTs = nextDownloadOrderTimestamp();
      setDownloads((prev) => ({
        ...prev,
        [downloadId]: {
          ...prev[downloadId],
          status: "Descarga completada con éxito",
  percentage: 100,
          is_finished: true,
          completed_at: prev[downloadId]?.completed_at ?? doneTs,
        },
      }));
      invoke("record_app_statistic", {
platform: "web",
        bytes: 25 * 1024 * 1024,
        isClip: false,
      }).catch(console.warn);
      const currentCfg = configRef.current;
      if (currentCfg && !currentCfg.history?.some((h) => h.file_path === outPath)) {
        const newHist: HistoryItem = {
          id: downloadId,
          title: `${webItem.uploader}: ${safeTitle}`,
          file_path: outPath,
          date: new Date().toISOString().replace("T", " ").substring(0, 19),
          duration_seconds: Math.round(webItem.duration_seconds || 0),
          file_size_bytes: 0,
        };
        const updatedCfg = { ...currentCfg, history: [newHist, ...(currentCfg.history || [])].slice(0, 100) };
        configRef.current = updatedCfg;
        setConfig(updatedCfg);
        invoke("save_config", { config: updatedCfg }).catch(console.warn);
      }
      sendWinNotification({
        category: "download_complete",
        title: "✅ Descarga web completada",
        body: webItem.title || "Vídeo web descargado",
        subtext: webItem.uploader ? `Canal: ${webItem.uploader}` : undefined,
        hero_url: webItem.thumbnail_url || undefined,
      });
    } catch (err: any) {
      const errTs = nextDownloadOrderTimestamp();
      setDownloads((prev) => ({
        ...prev,
        [downloadId]: {
          ...prev[downloadId],
          status: `Error: ${err}`,
          is_finished: true,
          is_error: true,
          completed_at: prev[downloadId]?.completed_at ?? errTs,
        },
      }));
      sendWinNotification({
        category: "error",
        title: "⚠️ Error en descarga web",
        body: webItem.title || "Fallo al descargar vídeo web",
        subtext: String(err),
      });
    }
  };

  // Safe external browser opener for Tauri desktop apps
  const openBrowserUrl = async (url: string) => {
    if (!url) return;
    try {
      await invoke("open_in_browser", { url });
    } catch (e) {
      console.warn("open_in_browser fallback:", e);
      window.open(url, "_blank");
    }
  };

  // Open Advanced VOD Download Modal (matching image 1 from previous turn)
  const openAdvancedModalForContent = async (params: {
    type: "stream" | "vod" | "clip";
    id: string;
    title: string;
    thumbnailUrl: string;
    durationSeconds: number;
    createdAt: string;
    gameName?: string;
    sourceM3u8?: string;
    directClipUrl?: string;
    initialQuality?: StreamQuality;
    channelLogin?: string;
    channelDisplayName?: string;
    platform?: "twitch" | "kick" | "tiktok" | "web";
    isLive?: boolean;
    initialCropStart?: number;
    initialCropEnd?: number;
  }) => {
    if (!config) return;

    const itemPlatform = params.platform || platform;

    let availableQualities: StreamQuality[] = [];
    let selectedQualityUrl = "";
    let selectedRes = "1080p60";
    let effectiveDurationSeconds = Number(params.durationSeconds) || 0;

    if (params.type === "stream") {
      availableQualities = sortQualitiesDesc(qualities);
      if (params.initialQuality) {
        selectedQualityUrl = params.initialQuality.url;
        selectedRes = params.initialQuality.name;
      } else if (availableQualities.length > 0) {
        selectedQualityUrl = pickBestQualityUrl(availableQualities);
        const bestQ = availableQualities.find((q) => q.url === selectedQualityUrl) || availableQualities[0];
        selectedRes = bestQ.name || bestQ.resolution;
      }
    } else if (params.type === "vod") {
      try {
        if (itemPlatform === "twitch") {
          availableQualities = sortQualitiesDesc(
            await invoke<StreamQuality[]>("get_twitch_vod_qualities", { vodId: params.id })
          );
          if (availableQualities.length > 0) {
            selectedQualityUrl = pickBestQualityUrl(availableQualities);
            const bestQ = availableQualities.find((q) => q.url === selectedQualityUrl) || availableQualities[0];
            selectedRes = bestQ.name || bestQ.resolution;
          }
        } else if (itemPlatform === "kick") {
          const kickSlug = params.channelLogin || channel?.login || null;
          if (params.id.includes("-") || kickSlug) {
            availableQualities = sortQualitiesDesc(
              await invoke<StreamQuality[]>("get_kick_video_qualities", {
                videoId: params.id,
                channelSlug: kickSlug,
              }).catch(() => [])
            );
          }
          if (availableQualities.length > 0) {
            selectedQualityUrl = pickBestQualityUrl(availableQualities);
            const bestQ = availableQualities.find((q) => q.url === selectedQualityUrl) || availableQualities[0];
            selectedRes = bestQ.name || bestQ.resolution;
          } else if (params.sourceM3u8) {
            selectedQualityUrl = params.sourceM3u8;
            selectedRes = "Source";
          }
          if (effectiveDurationSeconds <= 0 || params.isLive) {
            const vodInfo = await invoke<any>("get_kick_video_info", {
              videoId: params.id,
              channelSlug: kickSlug,
            }).catch(() => null);
            if (vodInfo) {
              const refreshedDur = Number(vodInfo.duration_seconds) || 0;
              if (refreshedDur > effectiveDurationSeconds) {
                effectiveDurationSeconds = refreshedDur;
              }
              if (!selectedQualityUrl && vodInfo.source_m3u8) {
                selectedQualityUrl = vodInfo.source_m3u8;
                selectedRes = "Source";
                if (availableQualities.length === 0) {
                  availableQualities = [{ name: "Source", resolution: "Source", fps: 60, bandwidth: 6000000, url: vodInfo.source_m3u8 }];
                }
              }
            }
          }
        } else if (params.sourceM3u8) {
          selectedQualityUrl = params.sourceM3u8;
        }
      } catch (e) {
        console.warn("Could not fetch vod qualities:", e);
      }
    } else if (params.type === "clip") {
      if (params.directClipUrl) {
        selectedQualityUrl = params.directClipUrl;
      } else if (itemPlatform === "twitch") {
        try {
          const quals = sortQualitiesDesc(
            await invoke<StreamQuality[]>("get_twitch_clip_qualities", { slug: params.id })
          );
          availableQualities = quals;
          if (quals.length > 0) {
            selectedQualityUrl = pickBestQualityUrl(quals);
            const bestQ = quals.find((q) => q.url === selectedQualityUrl) || quals[0];
            selectedRes = bestQ.name || bestQ.resolution;
          }
        } catch (e) {
          console.warn("Could not fetch clip qualities:", e);
        }
      }
    }

    const effectiveChannelSlug = (params.channelLogin || channel?.login || params.channelDisplayName || "streamer")
      .trim()
      .replace(/^@+/, "");
    let generatedFilename = `[${effectiveChannelSlug}]_${params.title.substring(0, 35)}_${Date.now()}`;
    try {
      generatedFilename = await invoke<string>("generate_file_name", {
        template: currentTemplate,
        channel: effectiveChannelSlug,
        title: params.title,
        resolution: selectedRes,
        contentType: params.type,
      });
      generatedFilename = generatedFilename.replace(/\.(mp4|mkv|ts|mov|webm|flv|avi|m4v)$/i, "");
    } catch {
      // fallback
    }

    const endH = Math.floor(effectiveDurationSeconds / 3600);
    const endM = Math.floor((effectiveDurationSeconds % 3600) / 60);
    const endS = Math.floor(effectiveDurationSeconds % 60);

    const isSameChannelLive = channel?.is_live && (!params.channelLogin || params.channelLogin.toLowerCase() === channel.login.toLowerCase());
    const liveGame = isSameChannelLive ? (channel.game_name || channel.category) : undefined;
    const effectiveGame = liveGame || params.gameName || channel?.game_name || channel?.category || "Transmisión";

    setDownloadModal({
      isOpen: true,
      type: params.type,
      id: params.id,
      title: params.title,
      channelLogin: params.channelLogin || channel?.login || "",
      channelDisplayName: params.channelDisplayName || channel?.display_name || "",
      gameName: effectiveGame,
      platform: params.platform || platform,
      thumbnailUrl: params.thumbnailUrl,
      durationSeconds: effectiveDurationSeconds,
      createdAt: params.createdAt || new Date().toLocaleString(),
      availableQualities,
      selectedQualityUrl,
      selectedResolution: selectedRes,
      outputDir:
params.type === "vod"
          ? config.vod_download_dir || config.download_dir
          : params.type === "clip"
          ? config.clip_download_dir || config.download_dir
          : config.stream_download_dir || config.download_dir,
      filename: generatedFilename,
      suggestedFilename: generatedFilename,
      format: config.default_output_format || "mp4",
      stableSync: Boolean(config.stable_edit_sync),
      cropFromType: params.initialCropStart !== undefined ? "custom" : "start",
      cropFromH: params.initialCropStart !== undefined ? Math.floor(params.initialCropStart / 3600) : 0,
      cropFromM: params.initialCropStart !== undefined ? Math.floor((params.initialCropStart % 3600) / 60) : 0,
      cropFromS: params.initialCropStart !== undefined ? Math.floor(params.initialCropStart % 60) : 0,
      cropToType: params.initialCropEnd !== undefined ? "custom" : "end",
      cropToH: params.initialCropEnd !== undefined ? Math.floor(params.initialCropEnd / 3600) : endH,
      cropToM: params.initialCropEnd !== undefined ? Math.floor((params.initialCropEnd % 3600) / 60) : endM,
      cropToS: params.initialCropEnd !== undefined ? Math.floor(params.initialCropEnd % 60) : endS,
      downloadChat: false,
      unmuteAudio: config.unmute_vods !== false,
      updateTrack: params.type === "stream",
      speedLimitMbS: config.speed_limit_mbps || 0,
    });
  };

  const handleModalConfirmDownload = async () => {
    if (!downloadModal.selectedQualityUrl) {
      showToast("Error de Stream", "No se pudo obtener la URL del stream para descargar.", "error");
      return;
    }

    // Permanently save only the chosen per-content-type directory without overwriting master download_dir
    const currentCfg = configRef.current || config;
    if (currentCfg && downloadModal.outputDir && downloadModal.outputDir.trim()) {
      const chosen = downloadModal.outputDir.trim();
      const newCfg = { ...currentCfg };
      if (downloadModal.type === "vod") {
        newCfg.vod_download_dir = chosen;
      } else if (downloadModal.type === "clip") {
        newCfg.clip_download_dir = chosen;
      } else if (downloadModal.type === "stream") {
        newCfg.stream_download_dir = chosen;
      }
      configRef.current = newCfg;
      setConfig(newCfg);
      invoke("save_config", { config: newCfg }).catch(console.warn);
    }

    const downloadId = `${downloadModal.type}_${downloadModal.id || Date.now()}_${Date.now()}`;
    const cleanFilename = (downloadModal.filename.trim() || `stream_${Date.now()}`).replace(/[/\\?%*:|"<>]/g, "_");
    const outDir = (downloadModal.outputDir.trim() || config?.download_dir || "C:\\Downloads").replace(/[\\/]+$/, "");
    const cropStart =
      downloadModal.cropFromType === "custom"
        ? Math.max(0, downloadModal.cropFromH * 3600 + downloadModal.cropFromM * 60 + downloadModal.cropFromS)
        : null;

    const cropEnd =
      downloadModal.cropToType === "custom"
        ? Math.max(0, downloadModal.cropToH * 3600 + downloadModal.cropToM * 60 + downloadModal.cropToS)
        : null;

    const hasCrop = cropStart !== null || cropEnd !== null;
    const startSec = cropStart ?? 0;
    if (cropEnd !== null && cropEnd <= startSec) {
      showToast("Intervalo inválido", "El tiempo final ('A') debe ser mayor que el tiempo inicial ('De').", "error");
      return;
    }
    if (cropStart !== null && cropEnd === null && downloadModal.durationSeconds > 0 && startSec >= downloadModal.durationSeconds) {
      showToast("Intervalo inválido", "El tiempo inicial ('De') excede la duración total del vídeo.", "error");
      return;
    }

    const endSec = cropEnd ?? downloadModal.durationSeconds;
    const effectiveDuration = hasCrop && endSec > startSec
      ? endSec - startSec
      : downloadModal.durationSeconds;
    const effectiveUpdateTrack = cropEnd !== null ? false : downloadModal.updateTrack;

    const okDisk = await checkDiskSpaceBeforeDownload(outDir);
    if (!okDisk) return;
    const fileExt = getFormatFileExt(downloadModal.format);
    const fullOutputPath = `${outDir}\\${cleanFilename}.${fileExt}`;

    const globalLimit = config?.speed_limit_mbps && config.speed_limit_mbps > 0 ? config.speed_limit_mbps : 0;
    const modalLimit = downloadModal.speedLimitMbS > 0 ? downloadModal.speedLimitMbS : 0;
    const isCustomSpeedLimit = Math.abs(modalLimit - globalLimit) > 0.001;
    const effectiveInitialLimit = isCustomSpeedLimit ? modalLimit : globalLimit;

    setDownloads((prev) => ({
      ...prev,
      [downloadId]: {
        id: downloadId,
        downloaded_bytes: 0,
        total_bytes: 0,
        downloaded_segments: 0,
        total_segments: 0,
        speed_mbps: 0,
percentage: 0,
        status: hasCrop ? "Descargando tramo recortado..." : "Iniciando descarga en memoria...",
        is_finished: false,
        title: `${downloadModal.channelDisplayName}: ${downloadModal.title}`,
        thumbnail_url: downloadModal.thumbnailUrl,
        channel_name: downloadModal.channelDisplayName || downloadModal.channelLogin,
        channel_login: downloadModal.channelLogin || downloadModal.channelDisplayName,
platform: downloadModal.platform || platform,
        resolution: downloadModal.selectedResolution,
        content_type: downloadModal.type === "stream" ? "Vídeo (Directo)" : downloadModal.type === "vod" ? "Vídeo (VOD)" : "Clip",
        file_path: fullOutputPath,
        created_at: downloadModal.createdAt || new Date().toLocaleString(),
        game_name: downloadModal.gameName,
        duration_seconds: effectiveDuration,
        total_seconds: effectiveDuration,
        crop_start: cropStart,
        crop_end: cropEnd,
        original_duration: downloadModal.durationSeconds,
        update_track: effectiveUpdateTrack,
        speed_limit_mbps: effectiveInitialLimit,
        added_at: nextDownloadOrderTimestamp(),
      },
    }));

    if (downloadModal.downloadChat && downloadModal.type === "vod" && downloadModal.id) {
      const chatOutPath = `${outDir}\\${cleanFilename}_chat.srt`;
      invoke<any[]>("get_twitch_vod_chat", { vodId: downloadModal.id })
        .then((msgs) => {
          invoke("export_chat_srt", { messages: msgs, outputPath: chatOutPath }).catch(console.warn);
        })
        .catch(console.warn);
    }

    setDownloadModal((prev) => ({ ...prev, isOpen: false }));
    setActiveTab("queue");

    let targetM3u8Url = downloadModal.selectedQualityUrl;
    if (downloadModal.type === "vod" && downloadModal.id && (downloadModal.platform || platform) === "twitch") {
      try {
        const freshQuals = sortQualitiesDesc(
          await invoke<StreamQuality[]>("get_twitch_vod_qualities", { vodId: downloadModal.id })
        );
        if (freshQuals && freshQuals.length > 0) {
          const matched =
            freshQuals.find(
              (q) =>
                q.name === downloadModal.selectedResolution ||
                q.resolution === downloadModal.selectedResolution
            ) || freshQuals[0];
          if (matched && matched.url) {
            targetM3u8Url = matched.url;
          }
        }
      } catch (refreshErr) {
        console.warn("No se pudo refrescar la URL de calidades del VOD, usando la URL en caché:", refreshErr);
      }
    }

    const speedLimit = isCustomSpeedLimit
      ? (modalLimit > 0 ? modalLimit : null)
      : (globalLimit > 0 ? globalLimit : null);

    try {
      await invoke("start_download", {
        id: downloadId,
        m3u8Url: targetM3u8Url,
        outputPath: fullOutputPath,
        cropStart,
        cropEnd,
        adHandling: config?.ad_handling || "skip",
        audioOnly: false,
        unmuteVods: downloadModal.unmuteAudio,
        updateTrack: effectiveUpdateTrack,
        outputFormat: downloadModal.format,
        stableSync: downloadModal.stableSync,
        speedLimitMbS: speedLimit,
        isCustomSpeedLimit,
        title: downloadModal.title,
        channel: downloadModal.channelDisplayName || downloadModal.channelLogin,
        contentType: downloadModal.type,
      });
    } catch (err: any) {
      const errTs = nextDownloadOrderTimestamp();
      setDownloads((prev) => ({
        ...prev,
        [downloadId]: {
          ...prev[downloadId],
          status: `Error: ${err}`,
          is_finished: true,
          is_error: true,
          completed_at: prev[downloadId]?.completed_at ?? errTs,
        },
      }));
    }
  };

  // Quick 1-Click Direct Download for VODs and Clips
  const quickDownloadItem = async (
    e: React.MouseEvent,
    params: {
      type: "vod" | "clip";
      id: string;
      title: string;
      thumbnailUrl: string;
      durationSeconds: number;
      channelLogin?: string;
      channelDisplayName?: string;
      gameName?: string;
      directClipUrl?: string;
      sourceM3u8?: string;
      platform?: "twitch" | "kick" | "tiktok" | "web";
    }
  ) => {
    e.stopPropagation();
    if (!config) return;

    const itemPlatform = params.platform || platform;
    showToast("Descarga Rápida", `Iniciando ${params.title.substring(0, 32)}...`, "info");

    let selectedQualityUrl = "";
    let selectedRes = "1080p60";

    if (params.type === "vod") {
      if (itemPlatform === "twitch") {
        try {
          const quals = sortQualitiesDesc(
            await invoke<StreamQuality[]>("get_twitch_vod_qualities", { vodId: params.id })
          );
          if (quals && quals.length > 0) {
            selectedQualityUrl = pickBestQualityUrl(quals);
            const bestQ = quals.find((q) => q.url === selectedQualityUrl) || quals[0];
            selectedRes = bestQ.name || bestQ.resolution;
          }
        } catch (err) {
          console.warn("quickDownload vod error:", err);
        }
      } else if (itemPlatform === "kick") {
        const kickSlug = params.channelLogin || channel?.login || null;
        if (params.id.includes("-") || kickSlug) {
          const quals = sortQualitiesDesc(
            await invoke<StreamQuality[]>("get_kick_video_qualities", {
              videoId: params.id,
              channelSlug: kickSlug,
            }).catch(() => [])
          );
          if (quals && quals.length > 0) {
            selectedQualityUrl = pickBestQualityUrl(quals);
            const bestQ = quals.find((q) => q.url === selectedQualityUrl) || quals[0];
            selectedRes = bestQ.name || bestQ.resolution;
          }
        }
        if (!selectedQualityUrl && params.sourceM3u8) {
          selectedQualityUrl = params.sourceM3u8;
          selectedRes = "Source";
        }
      } else if (params.sourceM3u8) {
        selectedQualityUrl = params.sourceM3u8;
      }
    } else if (params.type === "clip") {
      if (params.directClipUrl) {
        selectedQualityUrl = params.directClipUrl;
      } else if (itemPlatform === "twitch") {
        try {
          const quals = sortQualitiesDesc(
            await invoke<StreamQuality[]>("get_twitch_clip_qualities", { slug: params.id })
          );
          if (quals && quals.length > 0) {
            selectedQualityUrl = pickBestQualityUrl(quals);
            const bestQ = quals.find((q) => q.url === selectedQualityUrl) || quals[0];
            selectedRes = bestQ.name || bestQ.resolution;
          }
        } catch (err) {
          console.warn("quickDownload clip error:", err);
        }
      }
    }

    if (!selectedQualityUrl) {
      openAdvancedModalForContent({
        type: params.type,
        id: params.id,
        title: params.title,
        thumbnailUrl: params.thumbnailUrl,
        durationSeconds: params.durationSeconds,
        createdAt: new Date().toLocaleString(),
        gameName: params.gameName,
        directClipUrl: params.directClipUrl,
        sourceM3u8: params.sourceM3u8,
        channelLogin: params.channelLogin,
        channelDisplayName: params.channelDisplayName,
platform: itemPlatform,
      });
      return;
    }

    const outDir =
      params.type === "vod"
        ? config.vod_download_dir || config.download_dir
        : config.clip_download_dir || config.download_dir;

    const currentTemplate = config.filename_template || "[{channel}] {date} - {title} [{resolution}]";
    let cleanFilename = `[${params.channelLogin || "streamer"}]_${params.title.replace(/[/\\?%*:|"<>]/g, "_").substring(0, 35)}_${Date.now()}`;
    try {
      cleanFilename = await invoke<string>("generate_file_name", {
        template: currentTemplate,
        channel: params.channelLogin || "streamer",
        title: params.title,
        resolution: selectedRes,
        contentType: params.type,
      });
      cleanFilename = cleanFilename.replace(/\.(mp4|mkv|ts|mov)$/i, "");
    } catch {}

    const outFormat = config.default_output_format || "mp4";
    const okDisk = await checkDiskSpaceBeforeDownload(outDir);
    if (!okDisk) return;
    const outExt = getFormatFileExt(outFormat);
    const fullOutputPath = `${outDir.replace(/[\\/]+$/, "")}\\${cleanFilename}.${outExt}`;
    const downloadId = `${params.type}_${params.id}_${Date.now()}`;

    setDownloads((prev) => ({
      ...prev,
      [downloadId]: {
        id: downloadId,
        url: selectedQualityUrl,
        downloaded_bytes: 0,
        total_bytes: 0,
        downloaded_segments: 0,
        total_segments: 0,
        speed_mbps: 0,
percentage: 0,
        status: "Iniciando descarga rápida...",
        is_finished: false,
        title: `${params.channelDisplayName || params.channelLogin}: ${params.title}`,
        thumbnail_url: params.thumbnailUrl,
        channel_name: params.channelDisplayName || params.channelLogin,
        channel_login: params.channelLogin || params.channelDisplayName,
platform: itemPlatform,
        resolution: selectedRes,
        content_type: params.type === "vod" ? "Vídeo (VOD)" : "Clip",
        file_path: fullOutputPath,
        created_at: new Date().toLocaleString(),
        game_name: params.gameName,
        duration_seconds: params.durationSeconds,
        total_seconds: params.durationSeconds,
        crop_start: null,
        crop_end: null,
        original_duration: params.durationSeconds,
        update_track: false,
        speed_limit_mbps: config.speed_limit_mbps && config.speed_limit_mbps > 0 ? config.speed_limit_mbps : 0,
        added_at: nextDownloadOrderTimestamp(),
      },
    }));

    try {
      await invoke("start_download", {
        id: downloadId,
        m3u8Url: selectedQualityUrl,
        outputPath: fullOutputPath,
        cropStart: null,
        cropEnd: null,
        adHandling: config.ad_handling || "skip",
        audioOnly: false,
        unmuteVods: config.unmute_vods !== false,
        updateTrack: false,
        outputFormat: outFormat,
        stableSync: Boolean(config.stable_edit_sync),
        speedLimitMbS: config.speed_limit_mbps && config.speed_limit_mbps > 0 ? config.speed_limit_mbps : null,
        isCustomSpeedLimit: false,
        title: params.title,
        channel: params.channelDisplayName || params.channelLogin || "streamer",
        contentType: params.type,
      });
      showToast("Descarga en Cola", `Añadido con éxito (${selectedRes})`, "success");
    } catch (err: any) {
      const errTs = nextDownloadOrderTimestamp();
      setDownloads((prev) => ({
        ...prev,
        [downloadId]: {
          ...prev[downloadId],
          status: `Error: ${err}`,
          is_finished: true,
          is_error: true,
          completed_at: prev[downloadId]?.completed_at ?? errTs,
        },
      }));
      showToast("Error de Descarga", String(err), "error");
    }
  };

  const loadVideoFromPath = async (filePath: string) => {
    if (!filePath || !filePath.trim()) return;
    const cleanPath = filePath.trim();
    const isDifferentVideo = cleanPath !== clipInput;

    if (videoPlayerRef.current) {
      videoPlayerRef.current.pause();
    }
    setIsPlaying(false);
    setPlayOnlyRange(false);
    setSourcePickLayerId(null);
    setClipInput(cleanPath);
    setCurrentTimeSec(0);
    setClipStart(0);

    if (isDifferentVideo) {
      setFilmstripFrames([]);
      setLocalHypeMoments([]);
      setWaveformData([]);
      setHypeDetectProgress(0);
      setAiSubsPhrases([]);
      setAiSubsAssPath(null);
      setAiSubsSrtPath(null);
      setCurrentFrameBase64(null);
    }

    setClipMessage("⏳ Cargando metadatos y fotograma del vídeo...");
    try {
      const meta = await invoke<any>("get_video_metadata", { path: cleanPath });
      const finalPath = meta?.resolved_path || cleanPath;
      loadedStudioPathRef.current = finalPath;
      setClipInput(finalPath);
      try {
        const assetUrl = convertFileSrc(finalPath);
        setVideoAssetUrl(assetUrl);
      } catch (err) {
        console.warn("convertFileSrc error:", err);
      }

      setVideoMeta(meta);
      setTimelineZoom(1);
      setViewCenterSec((meta.duration_seconds || 100) / 2);
      const initEnd = Math.min(30, Math.floor(meta.duration_seconds || 30));
      setClipEnd(initEnd);
      setClipSegments([{ id: "seg_0", start: 0, end: Math.max(0.5, initEnd) }]);
      const f = await invoke<string>("extract_video_frame", { path: finalPath, timeSeconds: 0.0 });
      if (loadedStudioPathRef.current !== finalPath) return;
      setCurrentFrameBase64(f);
      setClipMessage("");

      setIsDetectingHype(true);
      setHypeDetectProgress(0);
      invoke<any>("detect_video_hype", { path: finalPath, durationSeconds: meta.duration_seconds })
        .then((res) => {
          if (loadedStudioPathRef.current !== finalPath) return;
          let moments: any[] = [];
          let wave: number[] = [];
          if (Array.isArray(res)) {
            moments = res;
          } else if (res && res.moments) {
            moments = res.moments;
            wave = res.waveform || [];
          }
          setLocalHypeMoments(moments);
          setWaveformData(wave);
          if (moments && moments.length > 0) {
            setClipMessage(`🔥 Se detectaron ${moments.length} momentos destacados.`);
            showToast("Hype Detectado", `Se encontraron ${moments.length} momentos de alta energía.`, "info");
            handleSelectMoment(0, moments);
          }
        })
        .catch((e) => console.warn("Hype detect error:", e))
        .finally(() => {
          if (loadedStudioPathRef.current === finalPath) {
            setIsDetectingHype(false);
            setHypeDetectProgress(100);
          }
        });

      // Generate visual filmstrip mini frames
      invoke<FilmstripFrame[]>("generate_filmstrip_thumbnails", {
path: finalPath,
        count: 12,
        duration: meta.duration_seconds || 60,
      })
        .then((frames) => {
          if (loadedStudioPathRef.current !== finalPath) return;
          if (frames && frames.length > 0) {
            setFilmstripFrames(frames);
          }
        })
        .catch((e) => console.warn("Filmstrip error:", e));
    } catch (e) {
      console.warn("Could not get video metadata:", e);
      setClipMessage(`⚠️ Error al cargar el vídeo: ${e}`);
    }
  };

  // Dynamic Subtitle Renderer for Real-time Canvas Preview
  const renderActiveSubtitleOverlay = (containerW: number, _containerH: number) => {
    let activeText = subtitleText;
    let words: any[] = [];
    const effectiveTime = videoPlayerRef.current && isPlaying ? videoPlayerRef.current.currentTime : currentTimeSec;
    const relT = effectiveTime - clipStart;

    if (aiSubsPhrases && aiSubsPhrases.length > 0) {
      // Find matching phrase at current playhead
      let match = aiSubsPhrases.find((p: any) => relT >= p.start && relT <= p.end);

      // If paused or in a brief gap, pick the most relevant phrase so subtitles are ALWAYS visible in preview!
      if (!match) {
        if (!isPlaying) {
          if (relT <= aiSubsPhrases[0].start) {
            match = aiSubsPhrases[0];
          } else {
            const prev = [...aiSubsPhrases].reverse().find((p: any) => relT >= p.start);
            match = prev || aiSubsPhrases[0];
          }
        } else {
          // While playing, check if we are in a brief pause (< 0.4s) after the last phrase
          const prev = [...aiSubsPhrases].reverse().find((p: any) => p.end <= relT && relT - p.end < 0.4);
          if (prev) {
            match = prev;
          } else {
            return null; // Limpieza durante silencios en reproducción
          }
        }
      }

      if (match) {
        activeText = match.text;
        if (match.words && match.words.length > 0) {
          words = match.words;
        } else {
          const rawWords = match.text.split(" ").filter(Boolean);
          const step = rawWords.length > 0 ? (match.end - match.start) / rawWords.length : 0.3;
          words = rawWords.map((w: string, i: number) => ({
            word: w,
            start: match.start + i * step,
            end: match.start + (i + 1) * step,
          }));
        }
      }
    }

    if (!activeText || !activeText.trim()) return null;

    const canvasDims = getCanvasDimensions(studioComp.aspect_ratio);
    const scale = containerW / Math.max(1, canvasDims.width);
    const rawFontSize = activeSubConfig.fontSize || 68;
    const adjustedFontSize =
      canvasDims.height === 1080 && rawFontSize >= 64 ? rawFontSize * 0.75 : rawFontSize;
    const rawOutline = activeSubConfig.outlineWidth || 4.5;
    const adjustedOutline =
      canvasDims.height === 1080 && (activeSubConfig.fontSize || 68) >= 64
        ? Math.max(2.0, rawOutline * 0.75)
        : rawOutline;
    const fontSizePx = Math.max(10, Math.round(adjustedFontSize * scale));
    const outlinePx = Math.max(1, Math.round(adjustedOutline * scale));

    // Determine active word index safely
    let activeWordIdx = -1;
    if (words.length > 0) {
      activeWordIdx = words.findIndex((w: any) => relT >= w.start && relT <= w.end);
      if (activeWordIdx === -1) {
        activeWordIdx = !isPlaying ? 0 : words.length - 1;
      }
    }

    // Extract word strings safely (handles { word: "..." }, { text: "..." }, or plain string)
    const rawWordList: string[] = words.length > 0
      ? words.map((w: any) => (typeof w === "string" ? w : (w.word || w.text || "")).trim()).filter(Boolean)
      : activeText.split(" ").filter(Boolean);

    if (rawWordList.length === 0) return null;

    return (
      <div
        className="draggable-subtitle-container"
        style={{
  position: "absolute",
          top: `${(activeSubConfig.positionY ?? 0.8) * 100}%`,
          left: `${(activeSubConfig.positionX ?? 0.5) * 100}%`,
          transform: "translate(-50%, -50%)",
          width: "90%",
          display: "flex",
          flexWrap: "wrap",
          justifyContent: activeSubConfig.alignment === 1 ? "flex-start" : activeSubConfig.alignment === 3 ? "flex-end" : "center",
          alignItems: "center",
          fontFamily: activeSubConfig.fontFamily || "Impact",
          fontSize: `${fontSizePx}px`,
          fontWeight: 900,
          lineHeight: 1.25,
          textAlign: activeSubConfig.alignment === 1 ? "left" : activeSubConfig.alignment === 3 ? "right" : "center",
  pointerEvents: "none",
          zIndex: 40,
          textShadow: `0 0 ${outlinePx}px ${activeSubConfig.outlineColor || "#000000"}, 0 2px 4px rgba(0,0,0,0.85)`,
        }}
      >
        {rawWordList.map((rawWord, i) => {
          const textToDisplay = activeSubConfig.uppercase ? rawWord.toUpperCase() : rawWord;
          const isActive = activeSubConfig.highlightActive && (i === activeWordIdx || rawWordList.length === 1);

          if (isActive) {
            if (activeSubConfig.highlightMode === "box") {
              return (
                <span
                  key={i}
                  className={`ai-badge-word ${activeSubConfig.animation === "bounce" ? "bounce-anim" : activeSubConfig.animation === "pop_in" ? "pop-anim" : ""}`}
                  style={{
                    backgroundColor: activeSubConfig.secondaryColor || "#8B5CF6",
                    color: activeSubConfig.primaryColor || "#FFFFFF",
            padding: `${Math.max(2, Math.round(3 * scale))}px ${Math.max(6, Math.round(10 * scale))}px`,
                    borderRadius: `${Math.max(3, Math.round(7 * scale))}px`,
                    margin: `0 ${Math.max(1, Math.round(4 * scale))}px`,
                    display: "inline-block",
                    boxShadow: "0 2px 8px rgba(0,0,0,0.5)",
                    textShadow: "none",
                  }}
                >
                  {textToDisplay}
                </span>
              );
            } else {
              return (
                <span
                  key={i}
                  className={`ai-color-word ${activeSubConfig.animation === "bounce" ? "bounce-anim" : activeSubConfig.animation === "pop_in" ? "pop-anim" : ""}`}
                  style={{
                    color: activeSubConfig.secondaryColor || "#FFFF00",
                    margin: `0 ${Math.max(1, Math.round(4 * scale))}px`,
                    display: "inline-block",
                  }}
                >
                  {textToDisplay}
                </span>
              );
            }
          }

          return (
            <span
              key={i}
              style={{
                color: activeSubConfig.primaryColor || "#FFFFFF",
                margin: `0 ${Math.max(1, Math.round(4 * scale))}px`,
                display: "inline-block",
              }}
            >
              {textToDisplay}
            </span>
          );
        })}
      </div>
    );
  };

  const handleTogglePlayAll = useCallback(() => {
    if (!videoPlayerRef.current) return;
    if (isPlaying && !playOnlyRange) {
      videoPlayerRef.current.pause();
      setIsPlaying(false);
    } else {
      setPlayOnlyRange(false);
      videoPlayerRef.current.play().then(() => {
        setIsPlaying(true);
      }).catch(console.warn);
    }
  }, [isPlaying, playOnlyRange]);

  const handleTogglePlayRange = useCallback(() => {
    if (!videoPlayerRef.current) return;
    if (isPlaying && playOnlyRange) {
      videoPlayerRef.current.pause();
      setIsPlaying(false);
    } else {
      const firstSeg = clipSegments[0] || { start: clipStart, end: clipEnd };
      const inAnySeg = clipSegments.some((s) => currentTimeSec >= s.start && currentTimeSec < s.end);
      if (!inAnySeg) {
        videoPlayerRef.current.currentTime = firstSeg.start;
        setCurrentTimeSec(firstSeg.start);
      }
      setPlayOnlyRange(true);
      videoPlayerRef.current.play().then(() => {
        setIsPlaying(true);
      }).catch(console.warn);
    }
  }, [isPlaying, playOnlyRange, currentTimeSec, clipStart, clipEnd, clipSegments]);

  const handleVideoTimeUpdate = useCallback(() => {
    if (!videoPlayerRef.current) return;
    const t = videoPlayerRef.current.currentTime;
    setCurrentTimeSec(t);

    if (playOnlyRange && clipSegments.length > 0) {
      const idx = clipSegments.findIndex((s) => t >= s.start - 0.05 && t < s.end);
      if (idx === -1) {
        // Find next segment ahead of t
        const nextSeg = clipSegments.find((s) => s.start > t);
        if (nextSeg && t < clipSegments[clipSegments.length - 1].end) {
          videoPlayerRef.current.currentTime = nextSeg.start;
          setCurrentTimeSec(nextSeg.start);
        } else {
          videoPlayerRef.current.pause();
          setIsPlaying(false);
          const firstStart = clipSegments[0].start;
          videoPlayerRef.current.currentTime = firstStart;
          setCurrentTimeSec(firstStart);
        }
      }
    }
  }, [playOnlyRange, clipSegments]);

  useEffect(() => {
    if (videoPlayerRef.current) {
      videoPlayerRef.current.volume = volume;
      videoPlayerRef.current.muted = isMuted;
    }
  }, [volume, isMuted]);

  const handlePickClipFile = async () => {
    try {
      const chosen = await invoke<string | null>("open_video_file_dialog");
      if (chosen) {
        await loadVideoFromPath(chosen);
      }
    } catch (e) {
      console.warn("Clip file picker error:", e);
    }
  };

  const handleSeek = (newSec: number) => {
    const s = Math.max(0, Math.min(videoMeta?.duration_seconds || 999999, newSec));
    setCurrentTimeSec(s);
    if (videoPlayerRef.current) {
      videoPlayerRef.current.currentTime = s;
    }

    if (timelineScrollRef.current && videoMeta && videoMeta.duration_seconds > 0) {
      const pct = s / videoMeta.duration_seconds;
      const scrollWidth = timelineScrollRef.current.scrollWidth;
      const clientWidth = timelineScrollRef.current.clientWidth;
      const targetScroll = pct * scrollWidth - clientWidth / 2;
      timelineScrollRef.current.scrollTo({ left: Math.max(0, targetScroll), behavior: "smooth" });
    }
  };

  const parseTimeStringToSeconds = (text: string): number | null => {
    const clean = text.trim();
    if (!clean) return null;
    if (/^\d+(\.\d+)?$/.test(clean)) {
      return parseFloat(clean);
    }
    const parts = clean.split(":").map((p) => parseFloat(p.trim()));
    if (parts.some((p) => isNaN(p))) return null;
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    } else if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    } else if (parts.length === 1) {
      return parts[0];
    }
    return null;
  };

  const handleCommitManualIn = (textToCommit?: string) => {
    setIsEditingIn(false);
    const text = textToCommit !== undefined ? textToCommit : manualInText;
    const parsed = parseTimeStringToSeconds(text);
    const dur = videoMeta?.duration_seconds || 999999;
    if (parsed !== null) {
      const clamped = Math.max(0, Math.min(clipEnd - 0.5, Math.min(dur, Math.round(parsed * 2) / 2)));
      setClipStart(clamped);
      setClipSegments((prev) =>
prev.length > 1
          ? [{ ...prev[0], start: Math.min(clamped, prev[0].end - 0.5) }, ...prev.slice(1)]
          : [{ id: "seg_0", start: clamped, end: clipEnd }]
      );
      showToast("Marcador IN", `Inicio fijado en ${formatSeconds(clamped)}`, "info");
    }
    setManualInText("");
  };

  const handleCommitManualOut = (textToCommit?: string) => {
    setIsEditingOut(false);
    const text = textToCommit !== undefined ? textToCommit : manualOutText;
    const parsed = parseTimeStringToSeconds(text);
    const dur = videoMeta?.duration_seconds || 999999;
    if (parsed !== null) {
      const clamped = Math.max(clipStart + 0.5, Math.min(dur, Math.round(parsed * 2) / 2));
      setClipEnd(clamped);
      setClipSegments((prev) =>
prev.length > 1
          ? [
              ...prev.slice(0, -1),
              { ...prev[prev.length - 1], end: Math.max(clamped, prev[prev.length - 1].start + 0.5) },
            ]
          : [{ id: "seg_0", start: clipStart, end: clamped }]
      );
      showToast("Marcador OUT", `Fin fijado en ${formatSeconds(clamped)}`, "info");
    }
    setManualOutText("");
  };

  const handleExportTransparentSubtitles = async () => {
    if (!clipInput.trim()) {
      showToast("Atención", "Carga un vídeo primero", "info");
      return;
    }
    if (isExportingAlpha) {
      showToast("En curso", "Ya se está exportando el archivo de subtítulos alfa...", "info");
      return;
    }
    const dims = getCanvasDimensions(studioComp.aspect_ratio);
    const tag = studioComp.aspect_ratio.replace(":", "_");
    const width = dims.width;
    const height = dims.height;
    const finalFps = subtitleFps === "auto" ? (videoMeta?.fps || 60) : Number(subtitleFps) || 60;
    const outMov = clipInput.replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, "") + `_subtitulos_alfa_${tag}_davinci_${Date.now()}.mov`;
    
    setIsExportingAlpha(true);
    setAlphaProgress({
      percent: 0,
      current_seconds: 0,
      total_seconds: Math.max(0.1, clipEnd - clipStart),
      fps: 0,
      status: `Iniciando renderizado transparente ProRes 4444 @ ${Math.round(finalFps)}fps...`
    });
    showToast("Exportando Subtítulos", `Generando vídeo transparente ProRes 4444 @ ${Math.round(finalFps)}fps (${studioComp.aspect_ratio} ${width}x${height}) para DaVinci...`, "info");
    
    try {
      await invoke("export_subtitles_alpha_clip", {
        assPath: aiSubsAssPath,
        subtitleText: subtitleText,
        startSeconds: clipStart,
        endSeconds: clipEnd,
        width,
        height,
        fps: finalFps,
        outputPath: outMov,
      });
      showToast("¡Subtítulos Transparentes Listos!", `Guardado (${studioComp.aspect_ratio} @ ${Math.round(finalFps)}fps): ${outMov}`, "success");
    } catch (err: any) {
      showToast("Error al exportar", `${err}`, "error");
    } finally {
      setIsExportingAlpha(false);
      setAlphaProgress(null);
    }
  };

  const handleCancelAlphaExport = async () => {
    try {
      await invoke("cancel_subtitles_alpha_export");
      showToast("Exportación Cancelada", "Se ha detenido la exportación de subtítulos alfa", "info");
    } catch (e: any) {
      console.warn("Error canceling alpha export:", e);
    } finally {
      setIsExportingAlpha(false);
      setAlphaProgress(null);
    }
  };

  const handleExportSrtAssFiles = async () => {
    if (!aiSubsAssPath && !aiSubsSrtPath) {
      showToast("Sin archivos", "Primero transcribe con IA para generar archivos .SRT / .ASS", "info");
      return;
    }
    try {
      const baseOut = clipInput.replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, "");
      if (aiSubsSrtPath) {
        const outSrt = `${baseOut}_subtitulos_${Date.now()}.srt`;
        await invoke("export_subtitles_to_file", { sourcePath: aiSubsSrtPath, targetPath: outSrt });
      }
      if (aiSubsAssPath) {
        const outAss = `${baseOut}_subtitulos_${Date.now()}.ass`;
        await invoke("export_subtitles_to_file", { sourcePath: aiSubsAssPath, targetPath: outAss });
      }
      showToast("¡Archivos Exportados!", "Se guardaron los archivos .SRT y .ASS junto al vídeo", "success");
    } catch (err: any) {
      showToast("Error al guardar", `${err}`, "error");
    }
  };

  const handleSelectMoment = (index: number, momentsList = localHypeMoments) => {
    if (index < 0 || index >= momentsList.length) return;
    setSelectedMomentIndex(index);
    const m = momentsList[index];
    const start = Math.round(m.start_seconds);
    const end = Math.round(m.end_seconds);
    setClipStart(start);
    setClipEnd(end);
    setClipSegments([{ id: "seg_0", start, end: Math.max(start + 0.5, end) }]);
    handleSeek(start);
    setViewCenterSec((start + end) / 2);
  };

  const handlePrevMoment = () => {
    if (localHypeMoments.length === 0) return;
    const nextIdx = selectedMomentIndex <= 0 ? localHypeMoments.length - 1 : selectedMomentIndex - 1;
    handleSelectMoment(nextIdx);
  };

  const handleNextMoment = () => {
    if (localHypeMoments.length === 0) return;
    const nextIdx = selectedMomentIndex >= localHypeMoments.length - 1 ? 0 : selectedMomentIndex + 1;
    handleSelectMoment(nextIdx);
  };

  const handleJumpTopMoment = () => {
    if (localHypeMoments.length === 0) return;
    let bestIdx = 0;
    let maxIntensity = -1;
    localHypeMoments.forEach((m, idx) => {
      if (m.intensity > maxIntensity) {
        maxIntensity = m.intensity;
        bestIdx = idx;
      }
    });
    handleSelectMoment(bestIdx);
  };

  // Multi-Cut (Razor / Cuchilla) & DaVinci Studio Handlers
  const handleSplitSegmentAtPlayhead = () => {
    const t = Math.round(currentTimeSec * 2) / 2;
    const targetIdx = clipSegments.findIndex((s) => t > s.start + 0.3 && t < s.end - 0.3);
    if (targetIdx === -1) {
      showToast("Cuchilla", "Coloca el cabezal rojo dentro de un tramo para dividirlo", "info");
      return;
    }
    const seg = clipSegments[targetIdx];
    const next: StudioClipSegment[] = [
      ...clipSegments.slice(0, targetIdx),
      { id: `${seg.id}_a_${Date.now()}`, start: seg.start, end: t },
      { id: `${seg.id}_b_${Date.now()}`, start: t, end: seg.end },
      ...clipSegments.slice(targetIdx + 1),
    ];
    setClipSegments(next);
    showToast("Tramo Dividido", `Corte en ${formatSeconds(t)} (${next.length} tramos)`, "info");
  };

  const handleDeleteClipSegment = (segId: string) => {
    if (clipSegments.length <= 1) {
      showToast("Mínimo 1 tramo", "No puedes eliminar el único tramo activo", "info");
      return;
    }
    const next = clipSegments.filter((s) => s.id !== segId);
    setClipSegments(next);
    setClipStart(next[0].start);
    setClipEnd(next[next.length - 1].end);
  };

  const handleUpdateVideoLayer = (id: string, patch: Partial<StudioVideoLayer>) => {
    setStudioComp((prev) => ({
      ...prev,
      video_layers: prev.video_layers.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }));
  };

  const handleUpdateImageLayer = (id: string, patch: Partial<StudioImageLayer>) => {
    setStudioComp((prev) => ({
      ...prev,
      image_layers: prev.image_layers.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }));
  };

  const handleUpdateTextLayer = (id: string, patch: Partial<StudioTextLayer>) => {
    setStudioComp((prev) => ({
      ...prev,
      text_layers: prev.text_layers.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }));
  };

  const handleMoveVideoLayer = (id: string, dir: "up" | "down") => {
    setStudioComp((prev) => {
      const idx = prev.video_layers.findIndex((l) => l.id === id);
      if (idx === -1) return prev;
      const targetIdx = dir === "up" ? idx + 1 : idx - 1;
      if (targetIdx < 0 || targetIdx >= prev.video_layers.length) return prev;
      const copy = [...prev.video_layers];
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return { ...prev, video_layers: copy };
    });
  };

  const handleAddVideoLayer = () => {
    const nl = createVideoLayer({
      name: `Cámara ${studioComp.video_layers.length + 1}`,
      source_crop: { left: 0.68, right: 0.04, top: 0.04, bottom: 0.62 },
      x: 0.75,
      y: 0.22,
      width_pct: 0.36,
      border_radius: 16,
      border_width: 3,
      shadow: true,
    });
    setStudioComp((prev) => ({ ...prev, video_layers: [...prev.video_layers, nl] }));
    setStudioSelected({ kind: "video", id: nl.id });
  };

  const handleAddImageLayer = async () => {
    try {
      const chosen = await invoke<string | null>("open_image_file_dialog");
      if (!chosen) return;
      const nl = createImageLayer(chosen);
      setStudioComp((prev) => ({ ...prev, image_layers: [...prev.image_layers, nl] }));
      setStudioSelected({ kind: "image", id: nl.id });
    } catch (e) {
      showToast("Error", `${e}`, "error");
    }
  };

  const handleAddTextLayer = () => {
    const nt = createTextLayer();
    setStudioComp((prev) => ({ ...prev, text_layers: [...prev.text_layers, nt] }));
    setStudioSelected({ kind: "text", id: nt.id });
  };

  const handlePickBgImage = async () => {
    try {
      const chosen = await invoke<string | null>("open_image_file_dialog");
      if (!chosen) return;
      setStudioComp((prev) => ({
        ...prev,
        background: { ...prev.background, kind: "image", image_path: chosen },
      }));
    } catch (e) {
      showToast("Error", `${e}`, "error");
    }
  };

  const handleDuplicateStudioTarget = () => {
    if (!studioSelected) return;
    if (studioSelected.kind === "background") {
      return;
    } else if (studioSelected.kind === "video") {
      const src = studioComp.video_layers.find((l) => l.id === studioSelected.id);
      if (!src) return;
      const copy: StudioVideoLayer = {
        ...src,
        id: `vlayer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: `${src.name} (Copia)`,
        x: Math.min(0.95, src.x + 0.04),
        y: Math.min(0.95, src.y + 0.04),
      };
      setStudioComp((prev) => ({ ...prev, video_layers: [...prev.video_layers, copy] }));
      setStudioSelected({ kind: "video", id: copy.id });
    } else if (studioSelected.kind === "image") {
      const src = studioComp.image_layers.find((l) => l.id === studioSelected.id);
      if (!src) return;
      const copy: StudioImageLayer = {
        ...src,
        id: `ilayer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: `${src.name} (Copia)`,
        x: Math.min(0.95, src.x + 0.04),
        y: Math.min(0.95, src.y + 0.04),
      };
      setStudioComp((prev) => ({ ...prev, image_layers: [...prev.image_layers, copy] }));
      setStudioSelected({ kind: "image", id: copy.id });
    } else {
      const src = studioComp.text_layers.find((l) => l.id === studioSelected.id);
      if (!src) return;
      const copy: StudioTextLayer = {
        ...src,
        id: `tlayer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        y: Math.min(0.95, src.y + 0.06),
      };
      setStudioComp((prev) => ({ ...prev, text_layers: [...prev.text_layers, copy] }));
      setStudioSelected({ kind: "text", id: copy.id });
    }
  };

  const handleDeleteStudioTarget = () => {
    if (!studioSelected) return;
    if (studioSelected.kind === "background") {
      return;
    } else if (studioSelected.kind === "video") {
      if (studioComp.video_layers.length <= 1) {
        showToast("Capa mínima", "Debe quedar al menos 1 capa de vídeo en el lienzo", "info");
        return;
      }
      const next = studioComp.video_layers.filter((l) => l.id !== studioSelected.id);
      setStudioComp((prev) => ({ ...prev, video_layers: next }));
      setStudioSelected(next[0] ? { kind: "video", id: next[0].id } : null);
      if (sourcePickLayerId === studioSelected.id) setSourcePickLayerId(null);
    } else if (studioSelected.kind === "image") {
      setStudioComp((prev) => ({
        ...prev,
        image_layers: prev.image_layers.filter((l) => l.id !== studioSelected.id),
      }));
      setStudioSelected(null);
    } else {
      setStudioComp((prev) => ({
        ...prev,
        text_layers: prev.text_layers.filter((l) => l.id !== studioSelected.id),
      }));
      setStudioSelected(null);
    }
  };

  const handleApplyLayout = (layout: QuickLayoutId) => {
    setActiveLayoutId(layout);
    setSourcePickLayerId(null);
    const next = buildPresetComposition(layout, studioComp.text_layers, studioComp.image_layers);
    setStudioComp(next);
    if (next.video_layers.length > 0) {
      setStudioSelected({ kind: "video", id: next.video_layers[next.video_layers.length - 1].id });
    }
  };

  const handleAutoDetectFaceLayer = (layerId: string) => {
    handleUpdateVideoLayer(layerId, {
      source_crop: { left: 0.65, right: 0.04, top: 0.04, bottom: 0.61 },
    });
    showToast("Auto-Detectar Cara", "Zona de cámara enfocada en esquina superior derecha", "info");
  };

  const handleSaveStudioPreset = async (name: string) => {
    if (!config) return;
    const newPreset: StudioPreset = {
      id: `preset_${Date.now()}`,
      name,
      created_at: new Date().toISOString(),
      composition: JSON.parse(JSON.stringify(studioComp)),
    };
    const updatedPresets = [newPreset, ...(config.studio_presets || [])];
    const newCfg = { ...config, studio_presets: updatedPresets };
    setConfig(newCfg);
    await invoke("save_config", { config: newCfg }).catch(console.warn);
    showToast("Plantilla Guardada", `"${name}" guardada en tus ajustes`, "success");
  };

  const handleLoadStudioPreset = (preset: StudioPreset) => {
    setSourcePickLayerId(null);
    const cloned: StudioComposition = JSON.parse(JSON.stringify(preset.composition));
    setStudioComp(cloned);
    if (cloned.video_layers.length > 0) {
      setStudioSelected({ kind: "video", id: cloned.video_layers[0].id });
    }
    showToast("Plantilla Cargada", `"${preset.name}" aplicada al lienzo`, "info");
  };

  const handleDeleteStudioPreset = async (id: string) => {
    if (!config) return;
    const updatedPresets = (config.studio_presets || []).filter((p) => p.id !== id);
    const newCfg = { ...config, studio_presets: updatedPresets };
    setConfig(newCfg);
    await invoke("save_config", { config: newCfg }).catch(console.warn);
  };

  const buildExportComposition = (comp: StudioComposition): StudioComposition => {
    const dims = getCanvasDimensions(comp.aspect_ratio);
    return {
      ...comp,
      text_layers: comp.text_layers.map((tl) => ({
        ...tl,
        rendered_png_base64: renderTextLayerExportPngBase64(tl, dims.width),
      })),
    };
  };

  const handleCancelStudioExport = async () => {
    try {
      await invoke("cancel_studio_export");
      showToast("Exportación Cancelada", "Se detuvo el renderizado del clip en curso.", "info");
    } catch (e) {
      console.warn("Cancel studio export error:", e);
    } finally {
      setIsClipping(false);
      setProClipProgress(null);
      setClipMessage("Exportación cancelada.");
    }
  };

  const buildSafeDerivedPath = (inputPath: string, suffix: string, ext: string) => {
    const trimmed = inputPath.trim();
    const replaced = trimmed.replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, `${suffix}.${ext}`);
    return replaced !== trimmed ? replaced : `${trimmed}${suffix}.${ext}`;
  };

  const handleExportProFramedClip = async () => {
    if (!clipInput.trim()) {
      showToast("Falta vídeo", "Especifica el archivo de vídeo local primero.", "info");
      return;
    }
    setIsClipping(true);
    setClipMessage("Procesando composición DaVinci con FFmpeg...");

    const arTag = studioComp.aspect_ratio.replace(":", "x");
    const studioExt = studioExportFormat === "mov_pcm" || studioExportFormat === "mov_pcm24" ? "mov" : "mp4";
    const outputPath = buildSafeDerivedPath(clipInput, `_studio_${arTag}_${Date.now()}`, studioExt);
    const validSegs = clipSegments.filter((s) => s.end > s.start + 0.05);
    const exportSegs = validSegs.length > 0 ? validSegs : [{ id: "seg_0", start: clipStart, end: clipEnd }];
    const exportComp = buildExportComposition(studioComp);

    try {
      await invoke("export_studio_composition", {
params: {
          input_path: clipInput.trim(),
          output_path: outputPath,
          segments: exportSegs.map((s) => ({ start: s.start, end: s.end })),
          composition: exportComp,
          subtitle_ass_path: aiSubsAssPath || null,
          subtitle_text: aiSubsPhrases.length === 0 && subtitleText.trim() ? subtitleText.trim() : null,
          subtitle_style: subtitleStyle,
          subtitle_y: subtitleY,
          output_format: studioExportFormat,
          video_codec: config?.video_codec_preference || "h264",
          compression_crf: config?.compression_crf ?? 21,
        },
      });
      setClipMessage(`¡Guardado con éxito en: ${outputPath}!`);
      showToast("¡Clip Pro Exportado!", `Guardado en: ${outputPath}`, "success");
      sendWinNotification({
        category: "studio_export",
        title: "🎬 Clip Studio exportado",
        body: outputPath.split(/[\\/]/).pop() || "Clip listo",
        subtext: `Formato ${studioComp.aspect_ratio} guardado con éxito`,
      });
      invoke("record_app_statistic", {
platform: "clip_studio",
        bytes: 15 * 1024 * 1024,
        isClip: true,
      }).catch(console.warn);

      const clipHistoryItem: HistoryItem = {
        id: `clip_${Date.now()}`,
        title: `Clip (${studioComp.aspect_ratio}) - ${clipInput.split(/[\\/]/).pop()}`,
        file_path: outputPath,
        date: new Date().toISOString().replace("T", " ").substring(0, 19),
        duration_seconds: Math.round(totalClipDuration),
        file_size_bytes: 15 * 1024 * 1024,
      };
      if (config) {
        const updatedHistory = [clipHistoryItem, ...(config.history || [])].slice(0, 100);
        const updatedCfg = { ...config, history: updatedHistory };
        setConfig(updatedCfg);
        invoke("save_config", { config: updatedCfg }).catch(console.warn);
      }
    } catch (err: any) {
      setClipMessage(`Error: ${err}`);
      showToast("Error al Exportar Clip", `${err}`, "error");
      sendWinNotification({
        category: "error",
        title: "⚠️ Error en Clip Studio",
        body: String(err),
      });
    } finally {
      setIsClipping(false);
    }
  };

  const handleClearAiSubtitles = () => {
    setAiSubsPhrases([]);
    setAiSubsAssPath(null);
    setAiSubsSrtPath(null);
    setSubtitleText("ESTE CLIP ES ÉPICO");
    showToast("Subtítulos Restablecidos", "Se eliminaron los subtítulos generados por IA", "info");
  };

  const handleResetDefaults = () => {
    setSourcePickLayerId(null);
    const next = buildPresetComposition(activeLayoutId);
    setStudioComp(next);
    setStudioSelected(next.video_layers[0] ? { kind: "video", id: next.video_layers[0].id } : null);
  };

  const handleTriggerDetectHype = async () => {
    if (!clipInput || !videoMeta) {
      showToast("Sin vídeo", "Carga primero un archivo de vídeo", "info");
      return;
    }
    setIsDetectingHype(true);
    setHypeDetectProgress(0);
    setClipMessage("Analizando audio continuo al 100% y buscando momentos destacados...");
    try {
      const res = await invoke<any>("detect_video_hype", {
path: clipInput.trim(),
        durationSeconds: videoMeta.duration_seconds,
      });
      let moments: any[] = [];
      let wave: number[] = [];
      if (Array.isArray(res)) {
        moments = res;
      } else if (res && res.moments) {
        moments = res.moments;
        wave = res.waveform || [];
      }
      setLocalHypeMoments(moments);
      setWaveformData(wave);
      if (moments && moments.length > 0) {
        showToast(
          "¡Momentos Detectados!",
          `Se encontraron ${moments.length} momentos destacados a lo largo del vídeo`,
          "success"
        );
        handleSelectMoment(0, moments);
      } else {
        showToast("Sin picos", "No se detectaron variaciones notables de volumen", "info");
      }
    } catch (e: any) {
      showToast("Error de Análisis", `${e}`, "error");
    } finally {
      setIsDetectingHype(false);
      setHypeDetectProgress(100);
    }
  };

  const handleExtractAudioOnly = async () => {
    if (!clipInput.trim()) {
      showToast("Falta vídeo", "Selecciona o carga un vídeo primero.", "info");
      return;
    }
    const outputPath = buildSafeDerivedPath(clipInput, `_audio_${Date.now()}`, "mp3");
    try {
      showToast("Extrayendo Audio", "Procesando pista de audio...", "info");
      await invoke("extract_video_audio", { inputPath: clipInput.trim(), outputPath });
      showToast("Audio Extraído", `Guardado en: ${outputPath}`, "success");
    } catch (e: any) {
      showToast("Error", `${e}`, "error");
    }
  };

  const handleBatchExportAllMoments = async () => {
    const momentsToExport = maxClipsFilter > 0 ? localHypeMoments.slice(0, maxClipsFilter) : localHypeMoments;
    if (momentsToExport.length === 0) {
      showToast("Sin momentos", "No hay momentos destacados para exportar.", "info");
      return;
    }
    showToast("Exportación por Lote", `Iniciando exportación de ${momentsToExport.length} momentos...`, "info");
    setIsClipping(true);
    const exportComp = buildExportComposition(studioComp);
    let successCount = 0;
    const batchStudioExt = studioExportFormat === "mov_pcm" || studioExportFormat === "mov_pcm24" ? "mov" : "mp4";
    try {
      for (let i = 0; i < momentsToExport.length; i++) {
        const m = momentsToExport[i];
        const start = Math.round(m.start_seconds);
        const end = Math.round(m.end_seconds);
        const outputPath = buildSafeDerivedPath(
          clipInput,
          `_highlight_${i + 1}_${Math.round(start)}s_${Math.round(end)}s`,
          batchStudioExt
        );
        try {
          await invoke("export_studio_composition", {
    params: {
              input_path: clipInput.trim(),
              output_path: outputPath,
              segments: [{ start, end }],
              composition: exportComp,
              subtitle_ass_path: null,
              subtitle_text: null,
              subtitle_style: null,
              subtitle_y: null,
              output_format: studioExportFormat,
            },
          });
          successCount++;
        } catch (clipErr) {
          console.warn(`Error en clip #${i + 1}:`, clipErr);
        }
      }
      showToast("¡Lote completado!", `Se exportaron ${successCount} de ${momentsToExport.length} clips correctamente.`, "success");
    } finally {
      setIsClipping(false);
    }
  };

  const handleToggleFavorite = () => {
    if (!channel || !config) return;
    const exists = config.saved_channels.some(
      (c) => c.name.toLowerCase() === channel.login.toLowerCase() && c.platform.toLowerCase() === platform.toLowerCase()
    );
    const updated = exists
      ? config.saved_channels.filter(
          (c) => !(c.name.toLowerCase() === channel.login.toLowerCase() && c.platform.toLowerCase() === platform.toLowerCase())
        )
      : [
          ...config.saved_channels,
          {
    platform,
            name: channel.login,
            display_name: channel.display_name,
            avatar_url: channel.profile_image_url,
          },
        ];

    const newCfg = { ...config, saved_channels: updated };
    setConfig(newCfg);
    invoke("save_config", { config: newCfg }).catch(console.warn);
    showToast(
      exists ? "Canal Eliminado" : "Canal Guardado",
      exists
        ? `Se eliminó a ${channel.display_name} (${platform.toUpperCase()}) de favoritos.`
        : `Se guardó a ${channel.display_name} (${platform.toUpperCase()}) en favoritos.`,
      exists ? "info" : "success"
    );
  };

  const handleRemoveSavedChannel = (channelName: string, channelPlatform?: string) => {
    if (!config) return;
    const updated = config.saved_channels.filter((c) => {
      const nameMatch = c.name.toLowerCase() === channelName.toLowerCase();
      if (channelPlatform) {
        return !(nameMatch && c.platform.toLowerCase() === channelPlatform.toLowerCase());
      }
      return !nameMatch;
    });
    const newCfg = { ...config, saved_channels: updated };
    setConfig(newCfg);
    invoke("save_config", { config: newCfg }).catch(console.warn);
  };

  const handleSaveThumbnail = async (url: string, name: string) => {
    try {
      const savedPath = await invoke<string>("download_thumbnail", { url, filename: name });
      showToast("Portada Guardada", `Archivo guardado en: ${savedPath}`, "success");
    } catch (err: any) {
      showToast("Error al guardar portada", String(err), "error");
    }
  };

  const isWithinBatchTimeRange = (createdAt: string, range: "all" | "month" | "week" | "day") => {
    if (range === "all" || !createdAt) return true;
    const ts = Date.parse(createdAt);
    if (isNaN(ts)) return true;
    const days = range === "day" ? 1 : range === "week" ? 7 : 30;
    return ts >= Date.now() - days * 24 * 60 * 60 * 1000;
  };

  const handleBatchSearch = async () => {
    const cleanChannel = batchChannel.trim().replace(/^@/, "");
    if (!cleanChannel) return;
    setBatchLoading(true);
    setBatchMessage(null);
    setBatchItems([]);
    setBatchSelected(new Set());
    try {
      if (batchPlatform === "twitch") {
        if (batchType === "clips") {
          const res = await invoke<any>("get_twitch_channel_clips", {
            login: cleanChannel,
            limit: 100,
            filter: batchTimeRange === "all" ? "ALL_TIME" : batchTimeRange === "week" ? "LAST_WEEK" : batchTimeRange === "month" ? "LAST_MONTH" : "LAST_DAY",
          });
          const list: any[] = (res.clips || res || []).map((c: any) => ({
            ...c,
            id: String(c.id),
            slug: c.slug || String(c.id),
            title: c.title || "Clip",
            duration_seconds: c.duration_seconds ?? 0,
            thumbnail_url: c.thumbnail_url || "",
            view_count: c.view_count ?? 0,
            created_at: c.created_at || "",
            _platform: "twitch",
            _type: "clips",
            _channel: cleanChannel,
          }));
          const filtered = list.filter((c) => c.view_count >= batchMinViews);
          setBatchItems(filtered);
          setBatchSelected(new Set(filtered.map((c) => c.id)));
          setBatchMessage(`Encontrados ${filtered.length} clips.`);
        } else {
          const res = await invoke<any[]>("get_twitch_channel_videos", {
            login: cleanChannel,
            limit: 100,
          });
          const list: any[] = (res || []).map((v: any) => ({
            ...v,
            id: String(v.id),
            title: v.title || "Emisión pasada",
            duration_seconds: v.duration_seconds ?? 0,
            thumbnail_url: (v.thumbnail_url || "").replace("%{width}", "640").replace("%{height}", "360"),
            view_count: v.view_count ?? 0,
            created_at: v.created_at || "",
            _platform: "twitch",
            _type: "vods",
            _channel: cleanChannel,
          }));
          const filtered = list.filter(
            (v) => v.view_count >= batchMinViews && isWithinBatchTimeRange(v.created_at, batchTimeRange)
          );
          setBatchItems(filtered);
          setBatchSelected(new Set(filtered.map((v) => v.id)));
          setBatchMessage(`Encontrados ${filtered.length} VODs.`);
        }
      } else {
        if (batchType === "clips") {
          const res = await invoke<any>("get_kick_clips", {
            slug: cleanChannel,
            time: batchTimeRange === "all" ? "all" : batchTimeRange === "week" ? "week" : batchTimeRange === "month" ? "month" : "day",
          });
          const list: any[] = (res.clips || res || []).map((c: any) => ({
            ...c,
            id: String(c.id),
            title: c.title || "Clip",
            duration_seconds: c.duration_seconds ?? c.duration ?? 0,
            thumbnail_url: c.thumbnail_url || c.thumbnail || "",
            view_count: c.view_count ?? c.views ?? 0,
            created_at: c.created_at || "",
            clip_url: c.clip_url || "",
            _platform: "kick",
            _type: "clips",
            _channel: cleanChannel,
          }));
          const filtered = list.filter((c) => c.view_count >= batchMinViews);
          setBatchItems(filtered);
          setBatchSelected(new Set(filtered.map((c) => c.id)));
          setBatchMessage(`Encontrados ${filtered.length} clips en Kick.`);
        } else {
          const res = await invoke<any[]>("get_kick_videos", {
            slug: cleanChannel,
          });
          const list: any[] = (res || []).map((v: any) => ({
            ...v,
            id: String(v.uuid || v.id),
            title: v.title || "Directo",
            duration_seconds: v.duration_seconds ?? v.duration ?? 0,
            thumbnail_url: v.thumbnail_url || v.thumbnail || "",
            view_count: v.view_count ?? v.views ?? 0,
            created_at: v.created_at || "",
            source_m3u8: v.source_m3u8 || "",
            _platform: "kick",
            _type: "vods",
            _channel: cleanChannel,
          }));
          const filtered = list.filter(
            (v) => v.view_count >= batchMinViews && isWithinBatchTimeRange(v.created_at, batchTimeRange)
          );
          setBatchItems(filtered);
          setBatchSelected(new Set(filtered.map((v) => v.id)));
          setBatchMessage(`Encontrados ${filtered.length} VODs en Kick.`);
        }
      }
    } catch (err: any) {
      setBatchMessage(`Error al buscar contenido en lote: ${err}`);
    } finally {
      setBatchLoading(false);
    }
  };

  const batchPreviewReqIdRef = useRef(0);

  const openBatchPreview = async (item: any, index: number) => {
    const reqId = ++batchPreviewReqIdRef.current;
    const itemPlatform: "twitch" | "kick" = item._platform || batchPlatform;
    const itemType: "clips" | "vods" = item._type || batchType;
    const itemChannel: string = item._channel || batchChannel.trim().replace(/^@/, "");

    const browserUrl =
      itemPlatform === "twitch"
        ? itemType === "clips"
          ? `https://clips.twitch.tv/${item.slug || item.id}`
          : `https://www.twitch.tv/videos/${item.id}`
        : itemType === "clips"
          ? `https://kick.com/${itemChannel}/clips/${item.id}`
          : `https://kick.com/${itemChannel}/videos/${item.id}`;

    setBatchPreview({
      item,
      index,
      loading: true,
      error: null,
      videoUrl: null,
      isHls: false,
      qualities: [],
      selectedQualityUrl: "",
      browserUrl,
    });

    try {
      let quals: StreamQuality[] = [];
      let isHls = false;

      if (itemPlatform === "twitch") {
        if (itemType === "clips") {
          quals = await invoke<StreamQuality[]>("get_twitch_clip_qualities", {
            slug: item.slug || item.id,
          });
          isHls = Boolean(quals[0]?.url?.includes(".m3u8"));
        } else {
          quals = await invoke<StreamQuality[]>("get_twitch_vod_qualities", {
            vodId: String(item.id),
          });
          isHls = true;
        }
      } else {
        if (itemType === "clips") {
          const clipUrl = item.clip_url || item.video_url || item.source_m3u8 || "";
          if (clipUrl) {
            quals = [{ name: "Original", resolution: "Original", fps: 60, bandwidth: 0, url: clipUrl }];
            isHls = clipUrl.includes(".m3u8");
          }
        } else {
          quals = await invoke<StreamQuality[]>("get_kick_video_qualities", {
            videoId: String(item.id),
            channelSlug: itemChannel || null,
          }).catch(() => []);
          if (quals.length === 0 && item.source_m3u8) {
            quals = [{ name: "Original", resolution: "Original", fps: 60, bandwidth: 0, url: item.source_m3u8 }];
          }
          isHls = true;
        }
      }

      if (reqId !== batchPreviewReqIdRef.current) return;

      if (quals.length === 0 || !quals[0]?.url) {
        setBatchPreview((prev) =>
  prev
            ? {
                ...prev,
                loading: false,
                error: "No se pudo obtener el enlace de reproducción para la vista previa.",
              }
            : null
        );
        return;
      }

      const preferred =
        isHls && quals.length > 1
          ? quals.find((q) => q.resolution.includes("720")) || quals[0]
          : quals[0];

      setBatchPreview((prev) =>
prev
          ? {
              ...prev,
              loading: false,
              error: null,
              videoUrl: preferred.url,
              isHls,
              qualities: quals,
              selectedQualityUrl: preferred.url,
            }
          : null
      );
    } catch (err: any) {
      if (reqId !== batchPreviewReqIdRef.current) return;
      setBatchPreview((prev) =>
prev
          ? {
              ...prev,
              loading: false,
              error: `Error al cargar la vista previa: ${err}`,
            }
          : null
      );
    }
  };

  const enqueueBatchItems = async (itemsToDownload: any[], customOutputDir?: string) => {
    if (!config || itemsToDownload.length === 0) return;

    const batchDir = (customOutputDir || batchOutputDir || "").trim() || config.download_dir || "C:\\Downloads";
    const okDisk = await checkDiskSpaceBeforeDownload(batchDir);
    if (!okDisk) return;

    setActiveTab("queue");

    const batchFmt = config.default_output_format || "mp4";
    const batchExt = getFormatFileExt(batchFmt);
    const prepared = itemsToDownload.map((item, idx) => {
      const itemPlatform: "twitch" | "kick" = item._platform || batchPlatform;
      const itemType: "clips" | "vods" = item._type || batchType;
      const itemChannel: string = item._channel || batchChannel.trim().replace(/^@/, "");
      const downloadId = `batch_${item.id}_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      const safeTitle = (item.title || "video").replace(/[/\\?%*:|"<>]/g, "_").substring(0, 40) || "video";
      const shortId = String(item.slug || item.id).replace(/[^a-zA-Z0-9_-]/g, "").slice(-8);
      const outPath = `${batchDir}\\[${itemChannel}]_${safeTitle}${shortId ? `_${shortId}` : ""}.${batchExt}`;
      return { item, itemPlatform, itemType, itemChannel, downloadId, outPath };
    });

    // Populate all queued cards immediately so the user sees full queue state
    setDownloads((prev) => {
      const next = { ...prev };
      for (const entry of prepared) {
        next[entry.downloadId] = {
          id: entry.downloadId,
          downloaded_bytes: 0,
          total_bytes: 0,
          downloaded_segments: 0,
          total_segments: 0,
          speed_mbps: 0,
  percentage: 0,
          status: "En cola por lote (esperando turno)...",
          is_finished: false,
          title: `[Lote] ${entry.item.title}`,
          thumbnail_url: entry.item.thumbnail_url,
          channel_name: entry.itemChannel,
  platform: entry.itemPlatform,
          content_type: entry.itemType === "clips" ? "Clip" : "Vídeo (VOD)",
          file_path: entry.outPath,
          duration_seconds: entry.item.duration || entry.item.durationSeconds || 0,
          added_at: nextDownloadOrderTimestamp(),
        };
      }
      return next;
    });

    const CONCURRENCY = 2;
    let cursorIdx = 0;

    const runWorker = async () => {
      while (cursorIdx < prepared.length) {
        const currentIdx = cursorIdx++;
        const { item, itemPlatform, itemType, itemChannel, downloadId, outPath } = prepared[currentIdx];

        setDownloads((prev) => ({
          ...prev,
          [downloadId]: { ...prev[downloadId], status: "Obteniendo enlace de descarga..." },
        }));

        try {
          let mediaUrl = "";
          if (itemPlatform === "twitch") {
            if (itemType === "clips") {
              const quals = sortQualitiesDesc(
                await invoke<StreamQuality[]>("get_twitch_clip_qualities", {
                  slug: item.slug || item.id,
                })
              );
              mediaUrl = pickBestQualityUrl(quals);
            } else {
              const quals = sortQualitiesDesc(
                await invoke<StreamQuality[]>("get_twitch_vod_qualities", {
                  vodId: String(item.id),
                })
              );
              mediaUrl = pickBestQualityUrl(quals);
            }
          } else if (itemPlatform === "kick") {
            if (itemType === "clips") {
              mediaUrl = item.clip_url || item.video_url || item.source_m3u8 || "";
            } else {
              mediaUrl = item.source_m3u8 || "";
              if (!mediaUrl) {
                const quals = sortQualitiesDesc(
                  await invoke<StreamQuality[]>("get_kick_video_qualities", {
                    videoId: String(item.id),
                    channelSlug: itemChannel || null,
                  }).catch(() => [])
                );
                mediaUrl = pickBestQualityUrl(quals);
              }
            }
          }

          if (mediaUrl) {
            await invoke("start_download", {
              id: downloadId,
              m3u8Url: mediaUrl,
              outputPath: outPath,
              cropStart: null,
              cropEnd: null,
              adHandling: config?.ad_handling || "skip",
              audioOnly: false,
              unmuteVods: config?.unmute_vods !== false,
              speedLimitMbS: config?.speed_limit_mbps && config.speed_limit_mbps > 0 ? config.speed_limit_mbps : null,
              outputFormat: batchFmt,
              stableSync: Boolean(config?.stable_edit_sync),
              title: item.title,
              channel: itemChannel,
              contentType: itemType === "clips" ? "clip" : "vod",
            });
          } else {
            const errTs = nextDownloadOrderTimestamp();
            setDownloads((prev) => ({
              ...prev,
              [downloadId]: {
                ...prev[downloadId],
                status: "Error: No se encontró URL de descarga",
                is_finished: true,
                is_error: true,
                completed_at: prev[downloadId]?.completed_at ?? errTs,
              },
            }));
          }
        } catch (e) {
          console.warn("Error en descarga por lote de", item.id, e);
          const errTs = nextDownloadOrderTimestamp();
          setDownloads((prev) => ({
            ...prev,
            [downloadId]: {
              ...prev[downloadId],
              status: `Error: ${e}`,
              is_finished: true,
              is_error: true,
              completed_at: prev[downloadId]?.completed_at ?? errTs,
            },
          }));
        }
      }
    };

    const workers = Array.from({ length: Math.min(CONCURRENCY, prepared.length) }, () => runWorker());
    await Promise.all(workers);
  };

  const handleBatchDownloadSelected = async () => {
    if (!config || batchSelected.size === 0) return;
    const selectedItems = batchItems.filter((item) => batchSelected.has(item.id));
    await enqueueBatchItems(selectedItems, batchOutputDir);
  };

  const activeDownloadCount = Object.values(downloads).filter((d) => !d.is_finished).length;
  const compressPendingOrActiveCount = compressQueue.filter(
    (j) => j.status === "pending" || j.status === "compressing"
  ).length;
  const hasDaemonRecording = daemonTargets.some((t) => t.is_recording);
  const shouldPreventSleep =
    activeDownloadCount > 0 || isClipping || isExportingAlpha || standaloneAlphaExporting || hasDaemonRecording || isCompressQueueRunning;

  useEffect(() => {
    if (activeTab === "subtitles_studio") {
      setHasOpenedSubtitlesStudio(true);
    }
  }, [activeTab]);

  useEffect(() => {
    invoke("set_system_wake_lock", { preventSleep: shouldPreventSleep }).catch(() => {});
  }, [shouldPreventSleep]);

  const isStudioFocusMode = activeTab === "clip_studio" || activeTab === "subtitles_studio";

  const enabledModules = useMemo(
    () => ({
      web_downloader: config?.enabled_modules?.web_downloader ?? true,
      batch_downloader: config?.enabled_modules?.batch_downloader ?? true,
      radar_24_7: config?.enabled_modules?.radar_24_7 ?? true,
      clip_studio: config?.enabled_modules?.clip_studio ?? true,
      subtitles_studio: config?.enabled_modules?.subtitles_studio ?? true,
      compressor: config?.enabled_modules?.compressor ?? true,
    }),
    [config?.enabled_modules]
  );
  const hasAnyStudioModule =
    enabledModules.clip_studio || enabledModules.subtitles_studio || enabledModules.compressor;

  useEffect(() => {
    if (
      (activeTab === "web_downloader" && !enabledModules.web_downloader) ||
      (activeTab === "batch" && !enabledModules.batch_downloader) ||
      ((activeTab === "daemon" || activeTab === "saved") && !enabledModules.radar_24_7) ||
      (activeTab === "clip_studio" && !enabledModules.clip_studio) ||
      (activeTab === "subtitles_studio" && !enabledModules.subtitles_studio) ||
      (activeTab === "compressor" && !enabledModules.compressor)
    ) {
      setActiveTab("discover");
    }
  }, [activeTab, enabledModules]);

  const renderUniversalSearchForm = (inline = false) => (
    <form
      className={`top-search-form ${inline ? "top-search-form-inline" : ""}`}
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        const raw = searchQuery.trim();
        if (!raw) return;
pushRecentSearch(raw);
        setIsSearchHistoryOpen(false);
        setSearchQuery("");
        const lower = raw.toLowerCase();
        if (lower.includes(".m3u8")) {
          setActiveTab("daemon");
          setM3u8PanelOpen(true);
          setManualM3u8Url(raw);
          setIsSearchStripOpen(false);
          showToast("Enlace .M3U8 detectado", "Listo para descargar en Descargador Directo M3U8.", "info");
        } else if (lower.includes("kick.com/")) {
          setPlatform("kick");
          setActiveTab("discover");
          setIsSearchStripOpen(false);
          handleSearch(raw, "kick");
        } else if (lower.includes("twitch.tv/")) {
          setPlatform("twitch");
          setActiveTab("discover");
          setIsSearchStripOpen(false);
          handleSearch(raw, "twitch");
        } else if (lower.includes("tiktok.com/@") || (lower.includes("tiktok.com/") && lower.includes("/live"))) {
          setPlatform("tiktok");
          setActiveTab("discover");
          setIsSearchStripOpen(false);
          handleSearch(raw, "tiktok");
        } else if (/^https?:\/\//i.test(raw)) {
          setPlatform("web");
          setActiveTab("web_downloader");
          setIsSearchStripOpen(false);
          handleExtractWebMedia(raw);
        } else if (platform === "web") {
          setActiveTab("web_downloader");
          setIsSearchStripOpen(false);
          handleExtractWebMedia(raw);
        } else {
          setActiveTab("discover");
          setIsSearchStripOpen(false);
          handleSearch(raw, platform);
        }
      }}
    >
      <button
        type="button"
        className="platform-select"
        style={{
          height: inline ? "26px" : "28px",
  padding: inline ? "0 8px" : "0 10px",
          fontSize: "12px",
          display: "inline-flex",
          alignItems: "center",
          gap: "5px",
          flexShrink: 0,
        }}
        onClick={() => {
          const next = platform === "twitch" ? "kick" : platform === "kick" ? "tiktok" : "twitch";
          setPlatform(next);
          if (errorMessage) setErrorMessage(null);
        }}
        title="Plataforma por defecto al buscar por nombre (Twitch → Kick → TikTok; los enlaces URL se detectan automáticamente)"
      >
        <span>{platform === "kick" ? "🟢 Kick" : platform === "tiktok" ? "🎵 TikTok" : "🟣 Twitch"}</span>
      </button>
      <div style={{ position: "relative", flex: 1, minWidth: 0, display: "flex" }}>
        <input
          type="text"
          name="twikhub-universal-search"
          autoComplete="off"
          spellCheck={false}
          className="search-input"
  placeholder={inline ? "Pegar URL o buscar canal..." : "Pega cualquier enlace (Twitch, Kick, Web, .m3u8) o busca un creador..."}
          value={searchQuery}
          onFocus={() => {
            if (recentSearches.length > 0) setIsSearchHistoryOpen(true);
          }}
          onBlur={() => {
            setTimeout(() => setIsSearchHistoryOpen(false), 160);
          }}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            if (errorMessage) setErrorMessage(null);
          }}
        />
        {isSearchHistoryOpen && recentSearches.length > 0 && (
          <div className="search-history-popover" onMouseDown={(e) => e.preventDefault()}>
            <div className="search-history-header">
              <span>Búsquedas recientes</span>
              <button
                type="button"
                className="search-history-clear"
                onClick={() => {
                  setRecentSearches([]);
                  setIsSearchHistoryOpen(false);
                  try {
                    localStorage.removeItem("twikhub_recent_searches");
                  } catch {}
                }}
              >
                Limpiar
              </button>
            </div>
            {recentSearches.map((item) => (
              <button
                key={item}
                type="button"
                className="search-history-item"
                onClick={() => {
                  setIsSearchHistoryOpen(false);
                  setSearchQuery("");
                  handleSearch(item);
                }}
              >
                <span>🕒</span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {searchQuery.length > 0 && (
        <button
          type="button"
          className="search-clear-btn"
          onClick={() => setSearchQuery("")}
          title="Limpiar búsqueda"
          aria-label="Limpiar búsqueda"
        >
          ✕
        </button>
      )}
      <button type="submit" className="search-btn" disabled={isLoading || webExtracting}>
        {isLoading || webExtracting ? (
          <>
            <span className="search-spinner" />
            {inline ? "..." : "Analizando..."}
          </>
        ) : (
          "Analizar"
        )}
      </button>
    </form>
  );

  return (
    <div className={`app-layout theme-${accentTheme} surface-${themeMode}${isStudioFocusMode ? " studio-focus-mode" : ""}`}>
      {/* SINGLE-LINE COMPACT TOP BAR (Brand + Universal Search + Utilities) */}
      <header className="top-dock-bar">
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
          <button
            type="button"
            className="modal-close-btn"
            style={{ width: "30px", height: "30px" }}
            onClick={() => {
              setIsRailCollapsed((prev) => {
                const next = !prev;
                try {
                  localStorage.setItem("twikhub_rail_collapsed", next ? "1" : "0");
                } catch {
                  // ignore
                }
                return next;
              });
            }}
            title={isRailCollapsed ? "Expandir barra lateral" : "Colapsar barra lateral"}
          >
            {isRailCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>

          <button
            type="button"
            className="top-dock-brand"
            onClick={() => {
              setActiveTab("discover");
              setChannel(null);
              setSearchQuery("");
            }}
            title="Ir a Explorar (Inicio)"
          >
            <img src={appLogo} alt="TwikHub" className="top-dock-brand-img" />
            <span className="top-dock-brand-name">TwikHub</span>
          </button>

          {channel && activeTab === "discover" && (
            <button
              type="button"
              className="back-nav-pill"
              onClick={() => {
                setChannel(null);
                setSearchQuery("");
              }}
              title="Volver al Inicio En Vivo"
            >
              ← Volver
            </button>
          )}
        </div>

        <div style={{ flex: 1, maxWidth: "560px", minWidth: 0 }}>
          {renderUniversalSearchForm(true)}
        </div>

        <div className="top-dock-actions">
          {availableUpdate && !updateBannerDismissed && (
            <div className="update-header-chip" role="status">
              <button
                type="button"
                className="update-header-chip-btn"
                disabled={updateCheckState === "downloading"}
                onClick={handleInstallUpdate}
                title={`Nueva versión TwikHub v${availableUpdate.version} disponible — clic para actualizar ahora`}
              >
                <ArrowUpCircle size={14} strokeWidth={2.2} />
                <span>
                  {updateCheckState === "downloading"
                    ? `v${availableUpdate.version} (${updateProgressPct}%)`
                    : `v${availableUpdate.version}`}
                </span>
              </button>
              <button
                type="button"
                className="update-header-chip-close"
                aria-label="Cerrar aviso de actualización"
                title="Ocultar aviso en esta sesión"
                onClick={() => setUpdateBannerDismissed(true)}
              >
                <X size={13} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="kbd-pill-btn"
            style={{ height: "34px", borderColor: isCommandPaletteOpen ? "var(--accent-theme)" : undefined }}
            onClick={() => setIsCommandPaletteOpen(true)}
            title="Abrir paleta rápida de comandos, canales y URLs (Ctrl+K)"
          >
            <Search size={14} strokeWidth={2} aria-hidden="true" />
            <span className="kbd-pill-label">Buscar / URL</span>
            <kbd className="kbd-cap">Ctrl+K</kbd>
          </button>

          <div className="profile-menu-wrap" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="profile-trigger-btn"
              style={{ height: "34px" }}
              onClick={() => setIsProfileMenuOpen((v) => !v)}
              title="Cuenta, Ajustes, Estadísticas y Bandeja"
            >
              {config?.twitch_username && config.twitch_avatar ? (
                <img
                  src={config.twitch_avatar}
                  alt="User"
                  className="account-avatar"
                  style={{ width: "22px", height: "22px" }}
                  onError={(e) => {
                    e.currentTarget.style.display = "none";
                  }}
                />
              ) : (
                <User size={14} strokeWidth={2} style={{ marginLeft: "4px" }} />
              )}
              <span className="profile-trigger-name">{config?.twitch_username || "Ajustes"}</span>
              <ChevronDown size={12} style={{ color: "var(--text-muted)" }} />
            </button>

            {isProfileMenuOpen && (
              <div className="profile-menu-popover">
                {config?.twitch_username ? (
                  <div style={{ padding: "6px 10px 8px", borderBottom: "1px solid var(--border-color)", marginBottom: "4px" }}>
                    <div style={{ fontSize: "13px", fontWeight: 700, color: "var(--text-main)" }}>
                      {config.twitch_username}
                    </div>
                    <div style={{ fontSize: "12px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "5px", marginTop: "2px" }}>
                      <Crown size={12} style={{ color: "var(--accent-theme)" }} />
                      <span>Sub/Turbo Activo</span>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="profile-menu-item"
                    onClick={() => {
                      setIsProfileMenuOpen(false);
                      setActiveTab("settings");
                    }}
                  >
                    <KeyRound size={14} />
                    <span>Conectar cuenta Twitch</span>
                  </button>
                )}
                <button
                  type="button"
                  className="profile-menu-item"
                  onClick={() => {
                    setIsProfileMenuOpen(false);
                    setActiveTab("settings");
                  }}
                >
                  <Settings size={14} />
                  <span>Ajustes &amp; Temas</span>
                </button>
                <button
                  type="button"
                  className="profile-menu-item"
                  onClick={() => {
                    setIsProfileMenuOpen(false);
                    openStatsModal();
                  }}
                >
                  <BarChart3 size={14} />
                  <span>Estadísticas</span>
                </button>
                <button
                  type="button"
                  className="profile-menu-item"
                  onClick={() => {
                    setIsProfileMenuOpen(false);
                    invoke("hide_to_tray").catch(console.warn);
                  }}
                >
                  <Minimize2 size={14} />
                  <span>Minimizar a bandeja</span>
                </button>
                <div style={{ borderTop: "1px solid var(--border-color)", marginTop: "4px", padding: "6px 10px 3px", fontSize: "12px", color: "var(--text-muted)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span>TwikHub v1.0.18</span>
                  <span>by <strong style={{ color: "var(--text-main)" }}>Lollirot03</strong></span>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="app-body-shell">
        <aside className={`left-rail ${isRailCollapsed ? "is-collapsed" : ""}`} aria-label="Navegación lateral">
          <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
            <div className="left-rail-group-label">Explorar</div>
            <button
              type="button"
              className={`left-rail-item ${activeTab === "discover" ? "active" : ""}`}
              onClick={() => {
                setActiveTab("discover");
                if (activeTab === "discover" && channel) setChannel(null);
              }}
              title="Inicio En Vivo"
            >
              <Home size={16} />
              <span className="left-rail-item-label">Inicio En Vivo</span>
            </button>
            {enabledModules.web_downloader && (
              <button
                type="button"
                className={`left-rail-item ${activeTab === "web_downloader" ? "active" : ""}`}
                onClick={() => setActiveTab("web_downloader")}
                title="Web & Redes"
              >
                <Globe size={16} />
                <span className="left-rail-item-label">Web &amp; Redes</span>
              </button>
            )}
            {enabledModules.batch_downloader && (
              <button
                type="button"
                className={`left-rail-item ${activeTab === "batch" ? "active" : ""}`}
                onClick={() => setActiveTab("batch")}
                title="Descarga por Lotes"
              >
                <Layers size={16} />
                <span className="left-rail-item-label">Descarga por Lotes</span>
              </button>
            )}

            {enabledModules.radar_24_7 && (
              <>
                <div className="left-rail-divider" />
                <div className="left-rail-group-label">Automatización</div>
                <button
                  type="button"
                  className={`left-rail-item ${activeTab === "daemon" ? "active" : ""}`}
                  onClick={() => setActiveTab("daemon")}
                  title={
                    hasDaemonRecording
                      ? `Radar 24/7 • ${Object.keys(daemonProgressMap).length || 1} grabando`
                      : "Radar 24/7"
                  }
                >
                  <Radio size={16} />
                  <span className="left-rail-item-label">Radar 24/7</span>
                  {hasDaemonRecording && (
                    <span className="left-rail-badge rec">
                      {isRailCollapsed ? Object.keys(daemonProgressMap).length || 1 : "REC"}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className={`left-rail-item ${activeTab === "saved" ? "active" : ""}`}
                  onClick={() => setActiveTab("saved")}
                  title="Canales Seguidos"
                >
                  <Star size={16} />
                  <span className="left-rail-item-label">Canales Seguidos</span>
                  {config?.saved_channels && config.saved_channels.length > 0 && (
                    <span className="left-rail-badge is-static">{config.saved_channels.length}</span>
                  )}
                </button>
              </>
            )}

            {hasAnyStudioModule && (
              <>
                <div className="left-rail-divider" />
                <div className="left-rail-group-label">Estudio</div>
                {enabledModules.clip_studio && (
                  <button
                    type="button"
                    className={`left-rail-item ${activeTab === "clip_studio" ? "active" : ""}`}
                    onClick={() => setActiveTab("clip_studio")}
                    title="Clips 9:16"
                  >
                    <Scissors size={16} />
                    <span className="left-rail-item-label">Clips 9:16</span>
                  </button>
                )}
                {enabledModules.subtitles_studio && (
                  <button
                    type="button"
                    className={`left-rail-item ${activeTab === "subtitles_studio" ? "active" : ""}`}
                    onClick={() => setActiveTab("subtitles_studio")}
                    title={
                      standaloneAlphaExporting
                        ? "Subtítulos Alfa (SRT) • Exportando 1"
                        : "Subtítulos Alfa (SRT)"
                    }
                  >
                    <Captions size={16} />
                    <span className="left-rail-item-label">Subtítulos Alfa</span>
                    {standaloneAlphaExporting && (
                      <span className="left-rail-badge rec">{isRailCollapsed ? 1 : "●"}</span>
                    )}
                  </button>
                )}
                {enabledModules.compressor && (
                  <button
                    type="button"
                    className={`left-rail-item ${activeTab === "compressor" ? "active" : ""}`}
                    onClick={() => setActiveTab("compressor")}
                    title="Compresor Pro"
                  >
                    <Archive size={16} />
                    <span className="left-rail-item-label">Compresor Pro</span>
                    {compressPendingOrActiveCount > 0 && (
                      <span className="left-rail-badge">{compressPendingOrActiveCount}</span>
                    )}
                  </button>
                )}
              </>
            )}

            <div className="left-rail-divider" />
            <div className="left-rail-group-label">Biblioteca</div>
            <button
              type="button"
              className={`left-rail-item ${activeTab === "queue" ? "active" : ""}`}
              onClick={() => setActiveTab("queue")}
              title="Actividad y Biblioteca"
            >
              <Activity size={16} />
              <span className="left-rail-item-label">Actividad</span>
              {activeDownloadCount > 0 && <span className="left-rail-badge">{activeDownloadCount}</span>}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
            <div className="left-rail-divider" />
            <button
              type="button"
              className={`left-rail-item ${activeTab === "settings" ? "active" : ""}`}
              onClick={() => setActiveTab("settings")}
              title="Ajustes & Temas"
            >
              <Settings size={16} />
              <span className="left-rail-item-label">Ajustes &amp; Temas</span>
            </button>
          </div>
        </aside>

        {/* MAIN CONTENT AREA */}
        <main className="main-content">
          {(isLoading || isDetectingHype || webExtracting || batchLoading) && (
            <div className="global-top-progress-bar" title="Procesando operación en segundo plano..." />
          )}

        <div className="content-body">
          <Suspense fallback={<div style={{ padding: "24px", color: "var(--text-muted)", fontSize: "13px" }}>Cargando módulo...</div>}>
          {clipboardPrompt && (
            <div
              style={{
                marginBottom: "14px",
        padding: "10px 14px",
                borderRadius: "10px",
                background: "var(--surface-elevated)",
                border: "1px solid var(--accent-theme)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flex: 1 }}>
                <span>📋</span>
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Enlace detectado en portapapeles:</span>
                <span
                  style={{
                    fontSize: "12px",
                    color: "var(--text-muted)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {clipboardPrompt.url}
                </span>
              </div>
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  type="button"
                  className="search-btn"
                  style={{ padding: "5px 12px", fontSize: "12px" }}
                  onClick={() => {
                    const { url, platform: detectedPlat } = clipboardPrompt;
                    setClipboardPrompt(null);
                    setPlatform(detectedPlat);
                    if (detectedPlat === "web") {
                      setActiveTab("web_downloader");
                      handleExtractWebMedia(url);
                    } else {
                      setActiveTab("discover");
                      handleSearch(url, detectedPlat);
                    }
                  }}
                >
                  Analizar ahora
                </button>
                <button
                  type="button"
                  className="tool-action-btn"
                  style={{ padding: "5px 10px", fontSize: "12px" }}
                  onClick={() => setClipboardPrompt(null)}
                >
                  Descartar
                </button>
              </div>
            </div>
          )}
          {/* ========================================================================= */}
          {/* TAB 1: DISCOVER & CHANNEL VIEW (WITH OFFLINE BANNER & FULL BIO)           */}
          {/* ========================================================================= */}
          {activeTab === "discover" && (
            <div>
              {errorMessage && (
                <div
                  style={{
                    color: "var(--danger, #f87171)",
                    marginBottom: "16px",
                    fontSize: "13.5px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
            padding: "10px 14px",
                    borderRadius: "10px",
                    background: "rgba(239, 68, 68, 0.1)",
                    border: "1px solid rgba(239, 68, 68, 0.3)",
                  }}
                >
                  <span>⚠️ {errorMessage}</span>
                  <button
                    type="button"
                    onClick={() => setErrorMessage(null)}
                    title="Cerrar aviso"
                    aria-label="Cerrar aviso"
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "inherit",
                      cursor: "pointer",
                      fontSize: "14px",
                      fontWeight: 700,
                      lineHeight: 1,
              padding: "2px 6px",
                      borderRadius: "4px",
                      opacity: 0.85,
                      flexShrink: 0,
                    }}
                  >
                    ✕
                  </button>
                </div>
              )}

              {channel && (() => {
                const channelBannerUrl = channel.offline_banner_image || channel.banner_image_url || "";
                return (
                <>
                  {/* Unified Compact Channel Header (Opción 1: Banner de fondo ambiental + cero duplicados) */}
                  <div className={`channel-unified-header ${channelBannerUrl ? "has-banner" : ""}`}>
                    {channelBannerUrl && (
                      <>
                        <img
                          src={channelBannerUrl}
                          alt=""
                          className="channel-unified-banner-bg"
                          onError={(e) => {
                            e.currentTarget.style.display = "none";
                          }}
                        />
                        <div className="channel-unified-banner-scrim" />
                      </>
                    )}
                    <div className="channel-unified-identity">
                      <img
                        src={channel.profile_image_url}
                        alt={channel.display_name}
                        className={`channel-unified-avatar ${channel.is_live ? "is-live" : ""}`}
                        onError={(e) => {
                          e.currentTarget.onerror = null;
                          e.currentTarget.src = "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb9c-91fbe85943c7-profile_image-300x300.png";
                        }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                          <span className="channel-unified-name" style={{ fontSize: "18px", fontWeight: 700, color: "var(--text-main)" }}>
                            {channel.display_name}
                          </span>
                          {(channel.is_partner || channel.is_verified) && (
                            <span title="Verificado" style={{ color: platform === "kick" ? "#53fc18" : platform === "tiktok" ? "#fe2c55" : "#9146ff", fontSize: "14px", fontWeight: 700 }}>
                              ✓
                            </span>
                          )}
                          <span className="badge-tag" style={{ textTransform: "uppercase" }}>{platform}</span>
                          {channel.is_live ? (
                            <span className="live-pill-animated">● EN VIVO · {(channel.viewer_count || channel.viewers || 0).toLocaleString()}</span>
                          ) : (
                            <span className="badge-tag" style={{ opacity: 0.85 }}>Desconectado</span>
                          )}
                          {channel.followers_count ? (
                            <span className="channel-unified-sub" style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                              {channel.followers_count.toLocaleString()} seguidores
                            </span>
                          ) : null}
                        </div>
                        {channel.description && (
                          <div
                            className="channel-unified-sub"
                            style={{
                              fontSize: "12px",
                              color: "var(--text-muted)",
                              marginTop: "3px",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                            title={channel.description}
                          >
                            {channel.description}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="channel-unified-actions">
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ padding: "6px 10px" }}
                        title="Volver al Inicio En Vivo"
                        onClick={() => {
                          setChannel(null);
                          setSearchQuery("");
                        }}
                      >
                        ← Inicio
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ padding: "6px 10px" }}
                        title="Refrescar estado del canal"
                        onClick={() => handleSearch(channel.login, platform)}
                      >
                        ↻
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        onClick={handleToggleFavorite}
                      >
                        {config?.saved_channels.some(
                          (c) => c.name.toLowerCase() === channel.login.toLowerCase() && c.platform.toLowerCase() === platform.toLowerCase()
                        )
                          ? "⭐ En Favoritos"
                          : "☆ Seguir"}
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        onClick={() => handleQuickAddToRadar(channel.login, platform === "kick" ? "kick" : platform === "tiktok" ? "tiktok" : "twitch")}
                        title={platform === "tiktok" ? "Añadir este usuario de TikTok a Grabación 24/7" : "Añadir este canal a Grabación 24/7 (DVR desde minuto 0)"}
                      >
                        {daemonTargets.some(
                          (t) => t.channel.toLowerCase() === channel.login.toLowerCase() && t.platform.toLowerCase() === platform.toLowerCase()
                        )
                          ? "📡 En Radar 24/7"
                          : "📡 + Radar 24/7"}
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        title={`Abrir página de ${channel.display_name} en el navegador`}
                        onClick={() =>
                          openBrowserUrl(
                            platform === "tiktok"
                              ? `https://www.tiktok.com/@${channel.login}/live`
                              : `https://${platform === "twitch" ? "twitch.tv" : "kick.com"}/${channel.login}`
                          )
                        }
                      >
                        Abrir ↗
                      </button>
                      {platform !== "tiktok" && (
                        <button
                          type="button"
                          className={platform === "twitch" ? "btn-switch-platform-kick" : "btn-switch-platform-twitch"}
                          title={`Buscar si ${channel.display_name} existe en ${platform === "twitch" ? "Kick" : "Twitch"}`}
                          onClick={() => handleSearch(channel.login, platform === "twitch" ? "kick" : "twitch")}
                        >
                          {platform === "twitch" ? "Ver en Kick" : "Ver en Twitch"}
                        </button>
                      )}
                    </div>
                  </div>

                  {!channel.is_live && (channel.last_broadcast_title || channel.last_broadcast_time) && (
                    <div className="channel-offline-strip">
                      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        Último directo:{" "}
                        <strong style={{ color: "var(--text-main)" }}>
                          {channel.last_broadcast_title || "Emisión reciente"}
                        </strong>
                        {channel.last_broadcast_game ? ` · ${channel.last_broadcast_game}` : ""}
                      </span>
                      {channel.last_broadcast_time && (
                        <span style={{ flexShrink: 0, fontSize: "12px" }}>
                          {new Date(channel.last_broadcast_time).toLocaleString()}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Channel Subtabs */}
                  <div className="subtabs-bar" style={{ marginBottom: "18px" }}>
                    <button
                      className={`subtab-btn ${channelSubTab === "live" ? "active" : ""}`}
                      onClick={() => setChannelSubTab("live")}
                    >
                      🔴 Directo {channel.is_live && <span style={{ color: "#ef4444" }}>•</span>}
                    </button>
                    {platform !== "tiktok" && (
                      <>
                        <button
                          className={`subtab-btn ${channelSubTab === "vods" ? "active" : ""}`}
                          onClick={() => setChannelSubTab("vods")}
                        >
                          🎬 Emisiones Pasadas ({vods.length})
                        </button>
                        <button
                          className={`subtab-btn ${channelSubTab === "clips" ? "active" : ""}`}
                          onClick={() => setChannelSubTab("clips")}
                        >
                          ✂️ Clips Populares ({clips.length})
                        </button>
                      </>
                    )}
                  </div>

                  {/* SUBTAB 1: LIVE */}
                  {channelSubTab === "live" && (
                    <div>
                      {channel.is_live ? (
                        <div>
                          {/* Top Status Bar with Sleek Styled Buttons */}
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "12px", flexWrap: "wrap", gap: "10px" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                              <span className="cinema-live-badge-outline">🔴 EN DIRECTO</span>
                              <span style={{ fontSize: "13px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "5px" }}>
                                👥 <strong>{(channel.viewer_count || channel.viewers || 0).toLocaleString()}</strong> espectadores
                              </span>
                            </div>

                          </div>

                          {/* 2-Column Live Hero Card matching previous app */}
                          <div className="live-stream-hero-card">
                            <div
                              className="live-stream-thumb-col clickable-thumb"
                              onClick={() => {
                                if (!inlineLiveActive) setInlineLiveActive(true);
                              }}
                              title={inlineLiveActive ? undefined : `Reproducir directo de ${channel.display_name} aquí mismo`}
                            >
                              {inlineLiveActive ? (
                                <InlineLivePlayer
                                  qualities={qualities}
                          posterUrl={
                            platform === "twitch"
                                      ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.login.toLowerCase()}-640x360.jpg?t=${liveTick}`
                                      : (channel.thumbnail || channel.profile_image_url)
                                  }
                                  onMinimizeToMini={(activeUrl) => {
                                    setInlineLiveActive(false);
                                    openNativePlayer(
                                      {
                                        kind: "stream",
                                        id: channel.login,
                                        title: channel.title || `Directo de ${channel.display_name}`,
                                        subtitle: `${channel.display_name} • ${platform.toUpperCase()}`,
                                platform,
                                        thumbnailUrl:
                                  platform === "twitch"
                                            ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.login.toLowerCase()}-640x360.jpg`
                                            : (channel.thumbnail || channel.profile_image_url),
                                        browserUrl: `https://${platform === "twitch" ? "twitch.tv" : "kick.com"}/${channel.login}`,
                                        rawItem: { ...channel, login: channel.login },
                                      },
                                      undefined,
                                      undefined,
                                      { mode: "mini", initialQualities: qualities, selectedUrl: activeUrl }
                                    );
                                  }}
                                  onExpandToModal={(activeUrl) => {
                                    setInlineLiveActive(false);
                                    openNativePlayer(
                                      {
                                        kind: "stream",
                                        id: channel.login,
                                        title: channel.title || `Directo de ${channel.display_name}`,
                                        subtitle: `${channel.display_name} • ${platform.toUpperCase()}`,
                                platform,
                                        thumbnailUrl:
                                  platform === "twitch"
                                            ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.login.toLowerCase()}-640x360.jpg`
                                            : (channel.thumbnail || channel.profile_image_url),
                                        browserUrl: `https://${platform === "twitch" ? "twitch.tv" : "kick.com"}/${channel.login}`,
                                        rawItem: { ...channel, login: channel.login },
                                      },
                                      undefined,
                                      undefined,
                                      { mode: "modal", initialQualities: qualities, selectedUrl: activeUrl }
                                    );
                                  }}
                                  onClose={() => setInlineLiveActive(false)}
                                />
                              ) : (
                                <>
                                  {platform === "twitch" ? (
                                    <img
                                      src={`https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.login.toLowerCase()}-640x360.jpg?t=${liveTick}`}
                                      alt="Live Preview"
                                      onError={(e) => {
                                        e.currentTarget.onerror = null;
                                        e.currentTarget.src = channel.profile_image_url || "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb9c-91fbe85943c7-profile_image-300x300.png";
                                      }}
                                    />
                                  ) : (
                                    <KickLiveThumb
                                      src={channel.thumbnail}
                                      fallbackSrc={channel.profile_image_url || "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb9c-91fbe85943c7-profile_image-300x300.png"}
                                      tick={liveTick}
                                      alt="Live Preview"
                                    />
                                  )}
                                  <div className="thumb-hover-overlay">
                                    <span>▶ Ver Directo Aquí</span>
                                  </div>
                                  <div className="media-badge-top-left" style={{ background: "rgba(239, 68, 68, 0.85)", color: "#fff", fontWeight: 800 }}>
                                    🔴 EN DIRECTO
                                  </div>
                                  <div className="media-badge-bottom-right" style={{ background: "rgba(0,0,0,0.8)" }}>
                                    👁️ {(channel.viewer_count || channel.viewers || 0).toLocaleString()} viewers
                                  </div>
                                </>
                              )}
                            </div>

                            <div className="live-stream-info-col">
                              <div>
                                <div className="live-stream-title" title={channel.title}>
                                  {channel.title || "Emisión en directo"}
                                </div>
                                <div className="live-stream-meta">
                                  <span>🎮 <strong>{channel.game_name || channel.category || "General"}</strong></span>
                                  <span>•</span>
                                  <span>Modo: {config?.ad_handling === "skip" ? "✂️ Ad-Skip" : "📺 Pantalla Alternativa"}</span>
                                </div>
                              </div>

                              <div className="live-stream-actions">
                                <button
                                  type="button"
                                  className="tool-action-btn"
                                  style={{ padding: "8px 14px", fontSize: "12.5px", borderColor: "var(--accent-amber)" }}
                                  onClick={() => setInlineLiveActive((v) => !v)}
                                >
                                  {inlineLiveActive ? "⏸ Ocultar Player" : "▶ Ver en Vivo Aquí"}
                                </button>
                                <button
                                  type="button"
                                  className="tool-action-btn"
                                  style={{ padding: "8px 12px", fontSize: "12.5px" }}
                                  onClick={() =>
                                    openNativePlayer(
                                      {
                                        kind: "stream",
                                        id: channel.login,
                                        title: channel.title || `Directo de ${channel.display_name}`,
                                        subtitle: `${channel.display_name} • ${platform.toUpperCase()}`,
                                platform,
                                        thumbnailUrl:
                                  platform === "twitch"
                                            ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.login.toLowerCase()}-640x360.jpg`
                                            : (channel.thumbnail || channel.profile_image_url),
                                        browserUrl: `https://${platform === "twitch" ? "twitch.tv" : "kick.com"}/${channel.login}`,
                                        rawItem: { ...channel, login: channel.login },
                                      },
                                      undefined,
                                      undefined,
                                      { mode: "mini", initialQualities: qualities }
                                    )
                                  }
                                  title="Abrir en Mini-Reproductor flotante para seguir viendo mientras navegas"
                                >
                                  🗕 Mini-Player
                                </button>
                                <button
                                  className="download-action-btn"
                                  style={{ padding: "8px 16px", fontSize: "12.5px" }}
                                  onClick={() =>
                                    openAdvancedModalForContent({
                                      type: "stream",
                                      id: `live_${channel.login}`,
                                      title: channel.title,
                                      thumbnailUrl: platform === "twitch" ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.login.toLowerCase()}-640x360.jpg?t=${Date.now()}` : (channel.thumbnail || channel.profile_image_url),
                                      durationSeconds: 0,
                                      createdAt: new Date().toLocaleString(),
                                      gameName: channel.game_name || channel.category,
                                      channelLogin: channel.login,
                                      channelDisplayName: channel.display_name,
                              platform: platform,
                                    })
                                  }
                                >
                                  ⚡ Descargar Directo (Menú Avanzado)
                                </button>
                                <button
                                  className="tool-action-btn"
                                  style={{ padding: "8px 14px", fontSize: "12.5px" }}
                                  onClick={async () => {
                                    setDiscoverM3u8State({ loading: true, links: null, error: null });
                                    try {
                                      const links = await invoke<LiveM3u8Links>("get_live_m3u8_links", {
                                platform,
                                        channel: channel.login,
                                      });
                                      setDiscoverM3u8State({ loading: false, links, error: null });
                                    } catch (e: any) {
                                      setDiscoverM3u8State({ loading: false, links: null, error: String(e) });
                                    }
                                  }}
                                  title="Obtener enlaces .m3u8 (Source en vivo y DVR desde el minuto 0)"
                                >
                                  🔗 M3U8 (Source / DVR)
                                </button>
                                <button
                                  className="tool-action-btn"
                                  style={{ padding: "8px 14px", fontSize: "12.5px" }}
                                  onClick={() =>
                                    handleSaveThumbnail(
                              platform === "twitch"
                                        ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.login.toLowerCase()}-1920x1080.jpg`
                                        : (channel.thumbnail || channel.profile_image_url),
                                      `${channel.login}_live_thumb`
                                    )
                                  }
                                  title="Descargar portada en alta resolución (1080p)"
                                >
                                  🖼️ Portada HD (1080p)
                                </button>
                              </div>

                              {discoverM3u8State && (
                                <div
                                  style={{
                                    marginTop: "10px",
                            padding: "10px 12px",
                                    borderRadius: "8px",
                                    background: "rgba(15, 23, 42, 0.85)",
                                    border: "1px solid var(--border-color)",
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: "8px",
                                    fontSize: "12px",
                                  }}
                                >
                                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                    <strong style={{ color: "var(--accent-theme)" }}>📡 Enlaces .M3U8 del Directo</strong>
                                    <button
                                      type="button"
                                      className="dl-action-btn"
                                      style={{ padding: "2px 7px", fontSize: "12px" }}
                                      onClick={() => setDiscoverM3u8State(null)}
                                    >
                                      ✕
                                    </button>
                                  </div>
                                  {discoverM3u8State.loading ? (
                                    <div style={{ color: "var(--text-muted)" }}>⏳ Obteniendo M3U8 Source y DVR...</div>
                                  ) : discoverM3u8State.error ? (
                                    <div style={{ color: "#f87171" }}>⚠️ {discoverM3u8State.error}</div>
                                  ) : discoverM3u8State.links ? (
                                    <>
                                      {discoverM3u8State.links.source_m3u8 && (
                                        <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                                          <span style={{ color: "#4ade80", fontWeight: 700 }}>🔴 Live Source:</span>
                                          <input
                                            type="text"
                                            readOnly
                                            className="search-input"
                                            style={{ flex: 1, minWidth: "180px", padding: "4px 8px", fontSize: "12px" }}
                                            value={discoverM3u8State.links.source_m3u8}
                                          />
                                          <button
                                            type="button"
                                            className="btn-thumb-save"
                                            style={{ padding: "4px 9px", fontSize: "12px" }}
                                            onClick={() => {
                                              navigator.clipboard?.writeText(discoverM3u8State.links!.source_m3u8!);
                                              showToast("Copiado", "M3U8 Source copiado al portapapeles.", "success");
                                            }}
                                          >
                                            📋 Copiar
                                          </button>
                                          <button
                                            type="button"
                                            className="download-action-btn"
                                            style={{ padding: "4px 10px", fontSize: "12px" }}
                                            onClick={() =>
                                              handleDirectM3u8Download(
                                                discoverM3u8State.links!.source_m3u8!,
                                                channel.title || `Directo ${channel.display_name}`,
                                                channel.login,
                                                true,
                                        platform
                                              )
                                            }
                                          >
                                            ⬇ Descargar Máx.
                                          </button>
                                        </div>
                                      )}
                                      {discoverM3u8State.links.dvr_source_m3u8 ? (
                                        <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                                          <span style={{ color: "var(--accent-theme)", fontWeight: 700 }}>⏪ DVR (Desde Min. 0):</span>
                                          <input
                                            type="text"
                                            readOnly
                                            className="search-input"
                                            style={{ flex: 1, minWidth: "180px", padding: "4px 8px", fontSize: "12px" }}
                                            value={discoverM3u8State.links.dvr_source_m3u8}
                                          />
                                          <button
                                            type="button"
                                            className="btn-thumb-save"
                                            style={{ padding: "4px 9px", fontSize: "12px" }}
                                            onClick={() => {
                                              navigator.clipboard?.writeText(discoverM3u8State.links!.dvr_source_m3u8!);
                                              showToast("Copiado", "M3U8 DVR (desde 0) copiado al portapapeles.", "success");
                                            }}
                                          >
                                            📋 Copiar
                                          </button>
                                          <button
                                            type="button"
                                            className="download-action-btn"
                                            style={{ padding: "4px 10px", fontSize: "12px" }}
                                            onClick={() =>
                                              handleDirectM3u8Download(
                                                discoverM3u8State.links!.dvr_source_m3u8!,
                                                `[DVR] ${channel.title || channel.display_name}`,
                                                channel.login,
                                                true,
                                        platform
                                              )
                                            }
                                          >
                                            ⏪ Descargar desde 0
                                          </button>
                                        </div>
                                      ) : (
                                        <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                                          ℹ️ DVR desde minuto 0 no disponible aún (el canal puede tener VODs desactivados o recién inició).
                                        </div>
                                      )}
                                    </>
                                  ) : null}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Qualities Grid below live stream */}
                          {qualities.length > 0 && (
                            <div>
                              <h4 style={{ fontSize: "14px", fontWeight: 700, marginBottom: "10px", color: "var(--text-muted)" }}>
                                Calidades Disponibles ({qualities.length})
                              </h4>
                              <div className="live-qualities-grid">
                                {qualities.map((q, idx) => (
                                  <div key={idx} className="live-quality-card">
                                    <div>
                                      <div className="live-quality-title">{q.name}</div>
                                      <div className="live-quality-specs" style={{ marginTop: "4px" }}>
                                        Resolución: <strong>{q.resolution}</strong> {q.fps ? `• FPS: ${q.fps}` : ""}
                                      </div>
                                      <div className="live-quality-specs" style={{ marginTop: "2px" }}>
                                        Bitrate: <strong>{q.bandwidth ? `${Math.round(q.bandwidth / 1000)} kbps` : "Variable"}</strong>
                                      </div>
                                    </div>
                                    <button
                                      className="btn-live-quality-dl"
                                      onClick={() =>
                                        openAdvancedModalForContent({
                                          type: "stream",
                                          id: `live_${channel.login}`,
                                          title: channel.title,
                                          thumbnailUrl: platform === "twitch" ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channel.login.toLowerCase()}-640x360.jpg?t=${Date.now()}` : (channel.thumbnail || channel.profile_image_url),
                                          durationSeconds: 0,
                                          createdAt: new Date().toLocaleString(),
                                          gameName: channel.game_name || channel.category,
                                          initialQuality: q,
                                          channelLogin: channel.login,
                                          channelDisplayName: channel.display_name,
                                  platform: platform,
                                        })
                                      }
                                    >
                                      ⚡ Descargar Vídeo
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="offline-channel-view" style={{ padding: "16px 0" }}>
                          <div
                            style={{
                              background: "rgba(255, 255, 255, 0.03)",
                              border: "1px solid rgba(255, 255, 255, 0.08)",
                              borderRadius: "10px",
                      padding: "20px 24px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "20px",
                              flexWrap: "wrap",
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
                              <div
                                style={{
                                  width: "48px",
                                  height: "48px",
                                  borderRadius: "50%",
                                  background: "rgba(255, 255, 255, 0.06)",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  fontSize: "22px",
                                }}
                              >
                                📡
                              </div>
                              <div>
                                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
                                  <span className="offline-badge" style={{ margin: 0 }}>⚫ DESCONECTADO</span>
                                  <span style={{ fontSize: "14px", fontWeight: 700, color: "var(--text-main)" }}>
                                    {channel.display_name} no está en directo en este momento
                                  </span>
                                </div>
                                <div style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
                                  {channel.last_broadcast_title ? (
                                    <>
                                      Último directo registrado: <strong style={{ color: "var(--text-main)" }}>"{channel.last_broadcast_title}"</strong>{" "}
                                      {channel.last_broadcast_game && `en ${channel.last_broadcast_game}`}{" "}
                                      {channel.last_broadcast_time && `• ${new Date(channel.last_broadcast_time).toLocaleString()}`}
                                    </>
                                  ) : (
                                    "Puedes revisar las emisiones pasadas completas o los mejores clips en las pestañas superiores."
                                  )}
                                </div>
                              </div>
                            </div>

                            {vods.length > 0 && (
                              <button
                                type="button"
                                className="btn-media-dl"
                                style={{ padding: "9px 18px", fontSize: "13px", display: "flex", alignItems: "center", gap: "6px" }}
                                onClick={() => setChannelSubTab("vods")}
                              >
                                <span>🎬</span> Ver Emisiones Pasadas ({vods.length})
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* SUBTAB 2: VODS */}
                  {channelSubTab === "vods" && (() => {
                    const vodEntries: NativeMediaEntry[] = vods.map((vodItem) => ({
                      kind: "vod",
                      id: String(vodItem.id),
                      title: vodItem.title,
                      subtitle: `${channel?.display_name || ""} • ${formatSeconds(vodItem.duration_seconds)}`,
              platform,
                      thumbnailUrl: vodItem.thumbnail_url,
                      browserUrl:
                platform === "twitch"
                          ? `https://twitch.tv/videos/${vodItem.id}`
                          : channel?.login
                            ? `https://kick.com/${channel.login}/videos/${vodItem.id}`
                            : `https://kick.com/video/${vodItem.id}`,
                      rawItem: { ...vodItem, channelLogin: channel?.login, channelDisplayName: channel?.display_name, platform },
                    }));
                    return (
                    <div className="media-grid">
                      {vods.length === 0 ? (
                        <div style={{ color: "var(--text-muted)" }}>No se encontraron emisiones pasadas.</div>
                      ) : (
                        vods.map((v, vIdx) => (
                          <div key={v.id} className="media-card">
                            <div
                              className="thumbnail-container clickable-thumb"
                              onClick={() => openNativePlayer(vodEntries[vIdx], vodEntries, vIdx)}
                              title={`Reproducir VOD dentro de TwikHub`}
                            >
                              <img
                                src={v.thumbnail_url}
                                alt={v.title}
                                className="thumbnail-img"
                                onError={(e) => {
                                  e.currentTarget.onerror = null;
                                  e.currentTarget.src = channel?.profile_image_url || "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb9c-91fbe85943c7-profile_image-300x300.png";
                                }}
                              />
                              <div className="thumb-hover-overlay">
                                <span>▶ Reproducir VOD</span>
                              </div>
                              <span
                                className="duration-tag"
                                style={v.is_live ? { background: "rgba(220, 38, 38, 0.9)", color: "#fff" } : undefined}
                              >
                                {v.is_live ? `🔴 EN VIVO • ${formatSeconds(v.duration_seconds)}` : formatSeconds(v.duration_seconds)}
                              </span>
                              <button
                                className="card-quick-dl-btn"
                                onClick={(e) =>
                                  quickDownloadItem(e, {
                                    type: "vod",
                                    id: v.id,
                                    title: v.title,
                                    thumbnailUrl: v.thumbnail_url,
                                    durationSeconds: v.duration_seconds,
                                    gameName: v.game_name,
                                    sourceM3u8: v.source_m3u8,
                                    channelLogin: channel?.login,
                                    channelDisplayName: channel?.display_name,
                            platform: platform,
                                  })
                                }
                                title="Descarga rápida directa 1080p (1-clic)"
                              >
                                ⚡ 1080p
                              </button>
                              <div className="media-card-hover-actions" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  className="media-hover-pill media-hover-pill-primary"
                                  onClick={() =>
                                    openAdvancedModalForContent({
                                      type: "vod",
                                      id: v.id,
                                      title: v.title,
                                      thumbnailUrl: v.thumbnail_url,
                                      durationSeconds: v.duration_seconds,
                                      createdAt: v.created_at,
                                      gameName: v.game_name,
                                      sourceM3u8: v.source_m3u8,
                                      channelLogin: channel?.login,
                                      channelDisplayName: channel?.display_name,
                              platform: platform,
                                      isLive: v.is_live,
                                    })
                                  }
                                  title="Opciones avanzadas de descarga VOD"
                                >
                                  ⚡ Descargar VOD
                                </button>
                                <button
                                  type="button"
                                  className="media-hover-pill"
                                  onClick={() => handleSaveThumbnail(v.thumbnail_url, `vod_${v.id}`)}
                                  title="Guardar portada"
                                  aria-label="Guardar portada"
                                >
                                  🖼️
                                </button>
                              </div>
                            </div>
                            <div className="media-details">
                              <div className="media-title" title={v.title}>{v.title}</div>
                              <div className="media-meta">
                                {v.created_at} {v.view_count > 0 && `• ${v.view_count.toLocaleString()} vistas`}
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                    );
                  })()}

                  {/* SUBTAB 3: CLIPS */}
                  {channelSubTab === "clips" && (
                    <div>
                      <div className="following-toolbar">
                        <select
                          className="platform-select"
                          style={{ padding: "6px 10px", fontSize: "12px" }}
                          value={clipFilterPeriod}
                          onChange={(e) => {
                            const val = e.target.value as any;
                            setClipFilterPeriod(val);
                            if (channel) {
                              fetchChannelClips(
                                channel.login,
                        platform === "kick" ? "kick" : "twitch",
                                val,
                                clipSortOrder,
                                false
                              );
                            }
                          }}
                        >
                          <option value="all">Todo el tiempo</option>
                          <option value="30d">Últimos 30 días</option>
                          <option value="7d">Últimos 7 días</option>
                          <option value="24h">Últimas 24 horas</option>
                        </select>

                        <select
                          className="platform-select"
                          style={{ padding: "6px 10px", fontSize: "12px" }}
                          value={clipSortOrder}
                          onChange={(e) => {
                            const val = e.target.value as any;
                            setClipSortOrder(val);
                            if (channel) {
                              fetchChannelClips(
                                channel.login,
                        platform === "kick" ? "kick" : "twitch",
                                clipFilterPeriod,
                                val,
                                false
                              );
                            }
                          }}
                        >
                          <option value="views">Más vistos</option>
                          <option value="recent">Más recientes</option>
                        </select>

                        <input
                          type="text"
                          className="search-input"
                          style={{ flex: 1, padding: "6px 12px", fontSize: "12px" }}
                  placeholder="Buscar clips por título o autor..."
                          value={clipSearchText}
                          onChange={(e) => setClipSearchText(e.target.value)}
                        />
                      </div>

                      <div className="media-grid">
                        {clipsLoading ? (
                          <div style={{ color: "var(--text-muted)", padding: "40px", textAlign: "center", gridColumn: "1 / -1" }}>
                            <div className="clips-spinner" style={{ marginBottom: "12px" }}></div>
                            <div style={{ fontSize: "13px" }}>Consultando clips en {platform === "kick" ? "Kick" : "Twitch"}...</div>
                          </div>
                        ) : filteredClips.length === 0 ? (
                          <div style={{ color: "var(--text-muted)", padding: "30px", textAlign: "center", gridColumn: "1 / -1" }}>
                            No se encontraron clips con los filtros seleccionados en {platform === "kick" ? "Kick" : "Twitch"}.
                          </div>
                        ) : (
                          <>
                            {(() => {
                              const clipEntries: NativeMediaEntry[] = filteredClips.map((clipItem) => ({
                                kind: "clip",
                                id: String(clipItem.slug || clipItem.id),
                                title: clipItem.title,
                                subtitle: `${channel?.display_name || ""} • ${Math.round(clipItem.duration_seconds)}s`,
                        platform,
                                thumbnailUrl: clipItem.thumbnail_url,
                                browserUrl:
                          platform === "twitch"
                                    ? (clipItem.clip_url || `https://clips.twitch.tv/${clipItem.slug || clipItem.id}`)
                                    : `https://kick.com/${channel.login}/clips/${clipItem.id}`,
                                vodId: clipItem.vod_id || undefined,
                                vodOffsetSeconds: clipItem.vod_offset_seconds ?? undefined,
                                rawItem: { ...clipItem, channelLogin: channel?.login, channelDisplayName: channel?.display_name, platform },
                              }));
                              return filteredClips.map((c, cIdx) => (
                              <div key={c.id} className="media-card">
                                <div
                                  className="thumbnail-container clickable-thumb"
                                  onClick={() => openNativePlayer(clipEntries[cIdx], clipEntries, cIdx)}
                                  title="Reproducir Clip sin salir de TwikHub"
                                >
                                  <img
                                    src={c.thumbnail_url}
                                    alt={c.title}
                                    className="thumbnail-img"
                                    onError={(e) => {
                                      e.currentTarget.onerror = null;
                                      e.currentTarget.src = channel?.profile_image_url || "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb9c-91fbe85943c7-profile_image-300x300.png";
                                    }}
                                  />
                                  <div className="thumb-hover-overlay">
                                    <span>▶ Reproducir Clip</span>
                                  </div>
                                  <span className="duration-tag">{Math.round(c.duration_seconds)}s</span>
                                  <button
                                    className="card-quick-dl-btn"
                                    onClick={(e) =>
                                      quickDownloadItem(e, {
                                        type: "clip",
                                        id: c.slug || c.id,
                                        title: c.title,
                                        thumbnailUrl: c.thumbnail_url,
                                        durationSeconds: c.duration_seconds,
                                        directClipUrl: c.clip_url,
                                        channelLogin: channel?.login,
                                        channelDisplayName: channel?.display_name,
                                platform: platform,
                                      })
                                    }
                                    title="Descarga directa 1-clic en máxima calidad"
                                  >
                                    ⚡ 1080p
                                  </button>
                                  <div className="media-card-hover-actions" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      type="button"
                                      className="media-hover-pill media-hover-pill-primary"
                                      onClick={() =>
                                        openAdvancedModalForContent({
                                          type: "clip",
                                          id: c.slug || c.id,
                                          title: c.title,
                                          thumbnailUrl: c.thumbnail_url,
                                          durationSeconds: c.duration_seconds,
                                          createdAt: c.created_at,
                                          directClipUrl: c.clip_url,
                                          channelLogin: channel?.login,
                                          channelDisplayName: channel?.display_name,
                                  platform: platform,
                                        })
                                      }
                                      title="Opciones avanzadas de descarga Clip"
                                    >
                                      ⚡ Descargar Clip
                                    </button>
                                  </div>
                                </div>
                                <div className="media-details">
                                  <div className="media-title" title={c.title}>{c.title}</div>
                                  <div className="media-meta">
                                    {c.created_at} {c.view_count > 0 && `• ${c.view_count.toLocaleString()} vistas`}
                                  </div>
                                </div>
                              </div>
                            ));
                            })()}

                            {clipsLoadingMore && (
                              <div style={{ gridColumn: "1 / -1", textAlign: "center", padding: "16px", color: "var(--text-muted)" }}>
                                <div className="clips-spinner" style={{ width: "20px", height: "20px", marginRight: "8px", verticalAlign: "middle" }}></div>
                                <span style={{ fontSize: "13px" }}>Cargando más clips automáticamente...</span>
                              </div>
                            )}

                            {hasMoreClips && !clipsLoading && !clipsLoadingMore && (
                              <div style={{ gridColumn: "1 / -1", textAlign: "center", padding: "12px 0" }}>
                                <button
                                  className="btn-media-dl"
                                  style={{ padding: "8px 24px", fontSize: "13px", cursor: "pointer" }}
                                  onClick={() =>
                                    fetchChannelClips(
                                      channel.login,
                              platform === "kick" ? "kick" : "twitch",
                                      clipFilterPeriod,
                                      clipSortOrder,
                                      true
                                    )
                                  }
                                >
                                  ⬇ Cargar más clips
                                </button>
                              </div>
                            )}

                            {!hasMoreClips && filteredClips.length > 0 && !clipsLoading && (
                              <div style={{ color: "var(--text-muted)", textAlign: "center", gridColumn: "1 / -1", padding: "16px", fontSize: "12px" }}>
                                ✓ Has llegado al final ({filteredClips.length} clips mostrados)
                              </div>
                            )}

                            <div ref={clipsSentinelRef} style={{ height: "20px", gridColumn: "1 / -1" }} />
                          </>
                        )}
                      </div>
                    </div>
                  )}


                </>
                );
              })()}

              {!channel && !isLoading && (
                <HomeDashboard
                  config={config}
                  savedStatusList={savedStatusList}
                  savedLoading={savedLoading}
                  liveTick={liveTick}
                  carouselRef={carouselRef}
                  onRefresh={refreshSavedChannelsStatus}
                  onScrollCarousel={scrollCarousel}
                  onGoToSaved={() => setActiveTab("saved")}
                  onSelectChannel={(name, plat) => handleSearch(name, plat)}
                  onPreloadLiveChannel={(c) =>
                    scheduleHoverPreload(c.platform as "twitch" | "kick" | "tiktok", c.name, {
                      enabled: preloadLiveOnHover,
                      isPlayerOpen: Boolean(nativePlayer) || multiViewTiles.length > 0,
                    })
                  }
                  onCancelPreload={cancelHoverPreload}
                  onAddToMultiView={(c) => void handleAddToMultiView(c)}
                  onPlayLiveChannel={(c) =>
                    openNativePlayer({
                      kind: "stream",
                      id: c.name,
                      title: c.title || `Directo de ${c.display_name}`,
                      subtitle: `${c.display_name} • ${c.platform.toUpperCase()}`,
                      platform: c.platform as "twitch" | "kick" | "tiktok",
                      thumbnailUrl:
                        c.platform === "twitch"
                          ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${c.name.toLowerCase()}-640x360.jpg`
                          : c.live_thumbnail || c.avatar_url,
                      browserUrl:
                        c.platform === "tiktok"
                          ? `https://www.tiktok.com/@${c.name.replace(/^@+/, "")}/live`
                          : `https://${c.platform === "twitch" ? "twitch.tv" : "kick.com"}/${c.name}`,
                      rawItem: { ...c, login: c.name },
                    })
                  }
                />
              )}
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 2: FOLLOWING CHANNELS                                                 */}
          {/* ========================================================================= */}
          {activeTab === "saved" && (
            <FollowingTab
              savedStatusList={savedStatusList}
              filteredFollowing={filteredFollowing}
              savedLoading={savedLoading}
              liveTick={liveTick}
              followingStatus={followingStatus}
              followingPlatform={followingPlatform}
              followingSearch={followingSearch}
              followingSort={followingSort}
              onSetFollowingStatus={setFollowingStatus}
              onSetFollowingPlatform={setFollowingPlatform}
              onSetFollowingSearch={setFollowingSearch}
              onSetFollowingSort={setFollowingSort}
              onRefresh={refreshSavedChannelsStatus}
              onSelectChannel={(name, plat) => {
                setPlatform(plat);
                handleSearch(name, plat);
                setActiveTab("discover");
              }}
              onPlayLiveChannel={(c) =>
                openNativePlayer({
                  kind: "stream",
                  id: c.name,
                  title: c.title || `Directo de ${c.display_name}`,
                  subtitle: `${c.display_name} • ${c.platform.toUpperCase()}`,
                  platform: c.platform as "twitch" | "kick" | "tiktok",
                  thumbnailUrl:
                    c.platform === "twitch"
                      ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${c.name.toLowerCase()}-640x360.jpg`
                      : c.live_thumbnail || c.avatar_url,
                  browserUrl:
                    c.platform === "tiktok"
                      ? `https://www.tiktok.com/@${c.name.replace(/^@+/, "")}/live`
                      : `https://${c.platform === "twitch" ? "twitch.tv" : "kick.com"}/${c.name}`,
                  rawItem: { ...c, login: c.name },
                })
              }
              onOpenBrowserUrl={openBrowserUrl}
              onAddToRadar={handleQuickAddToRadar}
              onPreloadLiveChannel={(c) =>
                scheduleHoverPreload(c.platform as "twitch" | "kick" | "tiktok", c.name, {
                  enabled: preloadLiveOnHover,
                  isPlayerOpen: Boolean(nativePlayer) || multiViewTiles.length > 0,
                })
              }
              onCancelPreload={cancelHoverPreload}
              onAddToMultiView={(c) => void handleAddToMultiView(c)}
              onRemoveChannel={handleRemoveSavedChannel}
            />
          )}

          {/* ========================================================================= */}
          {/* TAB 3: 24/7 DAEMON & AUTOMATIC BACKGROUND RECORDING                      */}
          {/* ========================================================================= */}
          {activeTab === "daemon" && (
            <div style={{ width: "100%" }}>
              {/* Compact Header + Inline Radar Metrics */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px", marginBottom: "12px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                  <h2 style={{ fontSize: "17px", margin: 0 }}>⏰ Daemon 24/7</h2>
                  <div className="daemon-inline-pills">
                    <span className="daemon-pill">📡 <strong>{daemonTargets.length}</strong> en radar</span>
                    <span className={`daemon-pill ${daemonTargets.filter((t) => t.is_recording).length > 0 ? "recording" : ""}`}>
                      🔴 <strong>{daemonTargets.filter((t) => t.is_recording).length}</strong> grabando
                    </span>
                    <span className="daemon-pill safe">🛡️ &gt;10 GB libres</span>
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  {(newRulePlatform === "tiktok" || daemonTargets.some((t) => t.platform === "tiktok")) && (
                    <button
                      type="button"
                      className="tool-action-btn"
                      onClick={async () => {
                        if (tiktokConnected) {
                          const ok = await requestAppConfirm(
                            "Desconectar TikTok",
                            "¿Deseas cerrar la sesión guardada de TikTok? Si solo quieres renovarla, haz clic en Cancelar y vuelve a iniciar sesión.",
                            "Desconectar"
                          );
                          if (ok) {
                            await invoke("logout_tiktok").catch(console.warn);
                            setTiktokConnected(false);
                            showToast("TikTok desconectado", "Se eliminaron las cookies de sesión de TikTok.", "info");
                          }
                        } else {
                          await invoke("open_tiktok_internal_login").catch((e) =>
                            showToast("Error", String(e), "error")
                          );
                        }
                      }}
                      style={{
                        padding: "6px 12px",
                        fontSize: "12px",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        borderColor: tiktokConnected ? "rgba(34, 197, 94, 0.45)" : "rgba(254, 44, 85, 0.55)",
                        color: tiktokConnected ? "#86efac" : "#fda4af",
                      }}
                      title={
                        tiktokConnected
                          ? "Sesión de TikTok activa (clic para desconectar)"
                          : "Inicia sesión en TikTok para que el Radar pueda grabar Lives protegidos"
                      }
                    >
                      {tiktokConnected ? "✅ TikTok Conectado" : "🔐 Conectar TikTok"}
                    </button>
                  )}
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Radar cada 25s</span>
                  <select
                    className="platform-select"
                    style={{ padding: "5px 9px", fontSize: "12px" }}
                    value={daemonSortMode}
                    onChange={(e) => setDaemonSortMode(e.target.value as "manual" | "active_first")}
                    title="Orden de las tarjetas en Radar 24/7"
                  >
                    <option value="manual">Orden: Manual</option>
                    <option value="active_first">Orden: Grabando primero</option>
                  </select>
                  <button
                    className="tool-action-btn"
                    disabled={daemonChecking}
                    onClick={handleCheckDaemonNow}
                    style={{ padding: "6px 12px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                    title="Realizar una comprobación inmediata de todos los canales vigilados"
                  >
                    {daemonChecking ? "⏳ Comprobando..." : "🔄 Comprobar Ahora"}
                  </button>
                </div>
              </div>

              {/* Compact 1-Line Quick Add Bar + Collapsible Advanced Options */}
              <div className="batch-filter-card" style={{ padding: "10px 14px", marginBottom: "14px", gap: "10px" }}>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                  <input
                    type="text"
                    className="search-input"
                    style={{ flex: 2, minWidth: "170px", padding: "7px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)" }}
                    placeholder={
                      newRulePlatform === "youtube"
                        ? "+ Añadir canal de YouTube (ej. @SunnyASMR, URL o UC...)"
                        : "+ Añadir canal a vigilancia (ej. ibai, girlofnox...)"
                    }
                    value={newRuleChannel}
                    onChange={(e) => setNewRuleChannel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddDaemonRule();
                    }}
                  />
                  <select
                    className="platform-select"
                    style={{ minWidth: "115px", padding: "7px 10px" }}
                    value={newRulePlatform}
                    onChange={(e) => setNewRulePlatform(e.target.value as any)}
                  >
                    <option value="twitch">Twitch</option>
                    <option value="kick">Kick</option>
                    <option value="tiktok">TikTok Live</option>
                    <option value="youtube">YouTube (Videos)</option>
                  </select>
                  <select
                    className="platform-select"
                    style={{ minWidth: "135px", padding: "7px 10px" }}
                    value={newRuleQuality}
                    onChange={(e) => setNewRuleQuality(e.target.value)}
                  >
                    <option value="source">Máxima (Source)</option>
                    <option value="1080p">1080p60</option>
                    <option value="720p">720p60</option>
                    <option value="480p">480p</option>
                    <option value="360p">360p</option>
                    <option value="audio_only">Solo Audio</option>
                  </select>
                  <button
                    type="button"
                    className={`tool-action-btn ${daemonAdvancedOpen ? "active" : ""}`}
                    style={{ padding: "7px 11px", fontSize: "12px", whiteSpace: "nowrap" }}
                    onClick={() => setDaemonAdvancedOpen((v) => !v)}
                    title="Configurar Ads, filtro de título, juego, plantilla, Discord o carpeta"
                  >
                    ⚙️ {daemonAdvancedOpen ? "Ocultar Opciones" : "Opciones"}
                  </button>
                  <button className="download-action-btn" style={{ padding: "7px 16px", whiteSpace: "nowrap" }} onClick={handleAddDaemonRule}>
                    + Vigilar 24/7
                  </button>
                </div>

                {daemonAdvancedOpen && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px", paddingTop: "8px", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                        padding: "6px 10px",
                        borderRadius: "6px",
                        fontSize: "12px",
                        background:
                          newRulePlatform === "youtube"
                            ? "rgba(239, 68, 68, 0.1)"
                            : "rgba(145, 70, 255, 0.1)",
                        border:
                          newRulePlatform === "youtube"
                            ? "1px solid rgba(239, 68, 68, 0.35)"
                            : "1px solid rgba(145, 70, 255, 0.3)",
                        color: "var(--text-main)",
                      }}
                    >
                      <span>
                        {newRulePlatform === "youtube"
                          ? "📺 Configurando YouTube (Videos nuevos): comprueba el feed RSS cada 5 min y descarga solo los nuevos."
                          : `🔴 Configurando Stream en vivo (${newRulePlatform.toUpperCase()}): vigila cada 25s y graba en cuanto inicia directo.`}
                      </span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px" }}>
                    <div>
                      <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                        {newRulePlatform === "youtube" ? "🎯 Al detectar video nuevo:" : "🎯 Modo al Iniciar Directo:"}
                      </label>
                      <select
                        className="platform-select"
                        style={{ width: "100%", padding: "6px 8px" }}
                        value={newRulePlatform === "youtube" && newRuleRecordMode === "dvr_from_start" ? "live" : newRuleRecordMode}
                        onChange={(e) => setNewRuleRecordMode(e.target.value as "live" | "dvr_from_start" | "notify_only")}
                      >
                        <option value="live">
                          {newRulePlatform === "youtube" ? "📺 Descargar video automáticamente" : "🔴 Grabar Live (Normal)"}
                        </option>
                        {newRulePlatform !== "youtube" && (
                          <option value="dvr_from_start">⏪ Grabar desde Minuto 0 (DVR + fallback)</option>
                        )}
                        <option value="notify_only">
                          {newRulePlatform === "youtube" ? "🔔 Solo Notificar (sin descargar)" : "🔔 Solo Notificar y Dar M3U8"}
                        </option>
                      </select>
                    </div>
                    {newRulePlatform === "youtube" ? (
                      <div>
                        <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>⏱️ Duración mínima (YouTube):</label>
                        <select
                          className="platform-select"
                          style={{ width: "100%", padding: "6px 8px" }}
                          value={newRuleMinDurationSecs}
                          onChange={(e) => setNewRuleMinDurationSecs(parseInt(e.target.value, 10) || 0)}
                        >
                          <option value={0}>Sin límite (Incluir Shorts)</option>
                          <option value={60}>≥ 1 minuto</option>
                          <option value={180}>≥ 3 minutos (Omitir Shorts)</option>
                          <option value={300}>≥ 5 minutos</option>
                          <option value={600}>≥ 10 minutos</option>
                          <option value={1800}>≥ 30 minutos</option>
                        </select>
                      </div>
                    ) : (
                      <div>
                        <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>📺 Anuncios (Ads):</label>
                        <select
                          className="platform-select"
                          style={{ width: "100%", padding: "6px 8px" }}
                          value={newRuleAdHandling}
                          onChange={(e) => setNewRuleAdHandling(e.target.value as "global" | "skip" | "keep")}
                        >
                          <option value="global">Usar ajuste global</option>
                          <option value="skip">✂️ Ad-Skip (Saltar anuncios)</option>
                          <option value="keep">📺 Pantalla Alt. / Conservar todo</option>
                        </select>
                      </div>
                    )}
                    <div>
                      <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>🎬 Formato de salida:</label>
                      <select
                        className="platform-select"
                        style={{ width: "100%", padding: "6px 8px" }}
                        value={newRuleFormat}
                        onChange={(e) => setNewRuleFormat(e.target.value as "global" | OutputFormatOption)}
                      >
                        <option value="global">{newRulePlatform === "youtube" ? "MP4 (Por defecto)" : "Usar formato global"}</option>
                        <option value="mp4">MP4 (+faststart)</option>
                        <option value="mov">MOV (QuickTime Copy)</option>
                        {newRulePlatform !== "youtube" && (
                          <>
                            <option value="mov_pcm">MOV Edición Pro (PCM 16-bit)</option>
                            <option value="mov_pcm24">MOV Edición Studio (PCM 24-bit)</option>
                          </>
                        )}
                        <option value="mkv">MKV</option>
                        {newRulePlatform !== "youtube" && <option value="ts">TS</option>}
                      </select>
                    </div>
                    {newRulePlatform !== "youtube" && (
                      <div style={{ display: "flex", alignItems: "flex-end", paddingBottom: "4px" }}>
                        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--text-main)", cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={newRuleStableSync}
                            onChange={(e) => setNewRuleStableSync(e.target.checked)}
                          />
                          <span>🛡️ Modo edición estable (CFR)</span>
                        </label>
                      </div>
                    )}
                    {newRulePlatform !== "youtube" && (
                      <div>
                        <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>🎮 Juego / Filtro (Opcional):</label>
                        <input
                          type="text"
                          className="search-input"
                          style={{ width: "100%", padding: "6px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)" }}
                          placeholder="Grabar solo si juega a..."
                          value={newRuleGame}
                          onChange={(e) => setNewRuleGame(e.target.value)}
                        />
                      </div>
                    )}
                    <div>
                      <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>🔍 Filtro de Título / Palabras:</label>
                      <input
                        type="text"
                        className="search-input"
                        style={{ width: "100%", padding: "6px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)" }}
                placeholder="Ej: Torneo|Subathon|IRL"
                        value={newRuleTitleFilter}
                        onChange={(e) => setNewRuleTitleFilter(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>Webhook Discord (Alertas Live):</label>
                      <input
                        type="text"
                        className="search-input"
                        style={{ width: "100%", padding: "6px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)" }}
                placeholder="https://discord.com/api/webhooks/..."
                        value={newRuleWebhook}
                        onChange={(e) => setNewRuleWebhook(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px", cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={newRuleUseTemplate}
                          onChange={(e) => setNewRuleUseTemplate(e.target.checked)}
                        />
                        <span>📝 Plantilla de nombre personalizada:</span>
                      </label>
                      <input
                        type="text"
                        className="search-input"
                        disabled={!newRuleUseTemplate}
                        style={{ width: "100%", padding: "6px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)", opacity: newRuleUseTemplate ? 1 : 0.45 }}
                placeholder={config?.filename_template || "[{channel}] {date} - {title} [{resolution}]"}
                        value={newRuleTemplate}
                        onChange={(e) => setNewRuleTemplate(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>Carpeta destino (Opcional):</label>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <input
                          type="text"
                          className="search-input"
                          style={{ flex: 1, padding: "6px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)" }}
                  placeholder={config?.stream_download_dir || config?.download_dir || "Carpeta por defecto"}
                          value={newRuleSaveDir}
                          onChange={(e) => setNewRuleSaveDir(e.target.value)}
                        />
                        <button
                          type="button"
                          className="tool-action-btn"
                          style={{ padding: "5px 10px", fontSize: "12px", whiteSpace: "nowrap" }}
                          onClick={async () => {
                            try {
                              const dir = await invoke<string | null>("open_folder_dialog");
                              if (dir) setNewRuleSaveDir(dir);
                            } catch (e) {
                              console.error(e);
                            }
                          }}
                        >
                          📁
                        </button>
                      </div>
                    </div>
                  </div>
                  </div>
                )}

                {daemonMessage && (
                  <div style={{ fontSize: "12px", color: "var(--accent-amber)" }}>{daemonMessage}</div>
                )}
              </div>

              {daemonGroups.length > 0 && (
                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", marginBottom: "10px" }}>
                  <button
                    type="button"
                    className={`dl-status-pill ${daemonGroupFilter === "all" ? "active" : ""}`}
                    onClick={() => setDaemonGroupFilter("all")}
                  >
                    Todos ({daemonTargets.length})
                  </button>
                  {daemonGroups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      className={`dl-status-pill ${daemonGroupFilter === g ? "active" : ""}`}
                      onClick={() => setDaemonGroupFilter(g)}
                    >
                      🏷️ {g} ({daemonTargets.filter((t) => (t.group_tag?.trim() || "") === g).length})
                    </button>
                  ))}
                  {daemonGroupFilter !== "all" && (
                    <div style={{ marginLeft: "auto", display: "flex", gap: "6px" }}>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ padding: "4px 10px", fontSize: "11.5px" }}
                        onClick={() => void handleToggleDaemonGroup(false)}
                      >
                        ⏸ Pausar grupo
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ padding: "4px 10px", fontSize: "11.5px" }}
                        onClick={() => void handleToggleDaemonGroup(true)}
                      >
                        ▶ Reanudar grupo
                      </button>
                    </div>
                  )}
                </div>
              )}

              {daemonTargets.length === 0 ? (
                <div style={{ color: "var(--text-muted)", padding: "24px", textAlign: "center", background: "var(--bg-card)", borderRadius: "10px", border: "1px dashed var(--border-color)" }}>
                  No tienes canales vigilados actualmente. Añade streamers arriba para que se graben automáticamente en segundo plano cuando inicien directo.
                </div>
              ) : (
                <div className="daemon-rules-grid">
                  {displayedDaemonTargets.map((target, targetIdx) => {
                    const liveProg = target.is_recording ? daemonProgressMap[target.id] : undefined;
                    const progStatus = liveProg?.status?.trim() || "";
                    const progLower = progStatus.toLowerCase();
                    const isPostProcessing =
                      target.is_recording &&
                      (progLower.includes("convirtiendo") ||
                        progLower.includes("procesando") ||
                        progLower.includes("ffmpeg") ||
                        progLower.includes("finalizando") ||
                        progLower.includes("remux") ||
                        progLower.includes("pcm") ||
                        progLower.includes("faststart") ||
                        progLower.includes("optimi") ||
                        target.last_status?.includes("Finalizando"));
                    const isWaitingEnd =
                      target.is_recording &&
                      !isPostProcessing &&
                      (progLower.includes("esperando") ||
                        progLower.includes("reconect") ||
                        progLower.includes("reintent") ||
                        progLower.includes("sin nuevos"));
                    const activeStatusLabel = target.is_recording
                      ? progStatus || target.last_status || "🔴 En directo • Grabando emisión"
                      : target.last_status || (target.enabled ? "Vigilando canal en segundo plano..." : "Pausado por el usuario");
                    const isDragTarget = dragOverDaemonId === target.id && draggingDaemonId !== target.id;
                    return (
                    <div
                      key={target.id}
                      draggable
                      onDragStart={(e) => {
                        const el = e.target as HTMLElement | null;
                        if (el?.closest("button, select, input, a")) {
                          e.preventDefault();
                          return;
                        }
                        setDraggingDaemonId(target.id);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", target.id);
                      }}
                      onDragOver={(e) => {
                        if (!draggingDaemonId || draggingDaemonId === target.id) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dragOverDaemonId !== target.id) {
                          setDragOverDaemonId(target.id);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverDaemonId === target.id) {
                          setDragOverDaemonId(null);
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const srcId = draggingDaemonId || e.dataTransfer.getData("text/plain");
                        setDraggingDaemonId(null);
                        setDragOverDaemonId(null);
                        if (srcId && srcId !== target.id) {
                          void dropDaemonTargetOn(srcId, target.id);
                        }
                      }}
                      onDragEnd={() => {
                        setDraggingDaemonId(null);
                        setDragOverDaemonId(null);
                      }}
                      className={`daemon-rule-card ${target.is_recording ? (isPostProcessing ? "processing" : "recording") : ""}`}
                      style={{
                        opacity: draggingDaemonId === target.id ? 0.55 : 1,
                        outline: isDragTarget ? "2px dashed var(--accent-theme)" : undefined,
                        outlineOffset: isDragTarget ? "2px" : undefined,
                      }}
                    >
                      {/* Left: Drag Handle + Live / Channel Thumbnail Preview */}
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <div
                          title="Arrastra para reordenar esta tarjeta"
                          style={{
                            cursor: "grab",
                            color: "var(--text-muted)",
                            display: "flex",
                            alignItems: "center",
                            padding: "8px 2px",
                            opacity: 0.7,
                          }}
                        >
                          <GripVertical size={16} />
                        </div>
                      <div className="daemon-thumb-col">
                        <div className="daemon-thumb-fallback">
                          <span style={{ fontSize: "20px" }}>📡</span>
                          <span className="daemon-thumb-fallback-name">{target.channel}</span>
                        </div>
                        {(target.thumbnail_url || target.avatar_url) && (
                          target.platform === "kick" && target.thumbnail_url ? (
                            <KickLiveThumb
                              src={target.thumbnail_url}
                              fallbackSrc={target.avatar_url || ""}
                              tick={liveTick}
                              alt={target.channel}
                              className="daemon-thumb-img"
                            />
                          ) : (
                            <img
                              src={
                                target.thumbnail_url
                                  ? ([/([?&])t=\d+/.test(target.thumbnail_url)
                                      ? target.thumbnail_url.replace(/([?&])t=\d+/, `$1t=${liveTick}`)
                                      : `${target.thumbnail_url}${target.thumbnail_url.includes("?") ? "&" : "?"}t=${liveTick}`][0])
                                  : target.avatar_url
                              }
                              alt={target.channel}
                              className="daemon-thumb-img"
                              onError={(e) => {
                                const img = e.currentTarget;
                                if (!img.dataset.retried && target.avatar_url) {
                                  img.dataset.retried = "1";
                                  img.src = target.avatar_url;
                                } else {
                                  img.style.display = "none";
                                }
                              }}
                            />
                          )
                        )}
                        {target.is_recording ? (
                          isPostProcessing ? (
                            <span className="daemon-badge-top-left processing">⚙️ PROCESANDO</span>
                          ) : isWaitingEnd ? (
                            <span className="daemon-badge-top-left waiting">⏳ ESPERANDO</span>
                          ) : (
                            <span className="daemon-badge-top-left recording">🔴 GRABANDO</span>
                          )
                        ) : target.stream_title && (target.last_status?.includes("directo") || target.last_status?.includes("Directo")) ? (
                          <span className="daemon-badge-top-left live">🟢 EN DIRECTO</span>
                        ) : (
                          <span className="daemon-badge-top-left offline">⚪ {target.enabled ? "VIGILANDO" : "PAUSADO"}</span>
                        )}

                        {target.viewer_count && target.viewer_count > 0 ? (
                          <span className="daemon-badge-bottom-right">
                            👁️ {target.viewer_count.toLocaleString()}
                          </span>
                        ) : null}
                      </div>
                      </div>

                      {/* Middle: Status, Stream Info & Configuration */}
                      <div className="daemon-info-col">
                        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                          <div className="radar-pulse-wrapper" title={target.is_recording ? "Grabando ahora" : target.enabled ? "Vigilando" : "Pausado"}>
                            {target.is_recording ? (
                              <>
                                <div className="radar-wave recording" />
                                <div className="radar-dot recording" />
                              </>
                            ) : target.enabled ? (
                              <>
                                <div className="radar-wave waiting" />
                                <div className="radar-dot waiting" />
                              </>
                            ) : (
                              <div className="radar-dot paused" />
                            )}
                          </div>

                          <strong style={{ fontSize: "15px", color: "var(--text-main)" }}>{target.channel}</strong>
                          <span className={`badge-tag ${target.platform}`} style={{ textTransform: "uppercase" }}>{target.platform}</span>

                          {target.last_checked && (
                            <span style={{ fontSize: "12px", color: "var(--text-muted)", marginLeft: "auto" }}>
                              ⏱️ {target.last_checked}
                            </span>
                          )}
                        </div>

                        <div
                          style={{
                            fontSize: "12px",
                            fontWeight: 600,
                            color: isPostProcessing
                              ? "var(--accent-theme)"
                              : isWaitingEnd
                              ? "var(--accent-amber)"
                              : target.is_recording
                              ? "var(--danger)"
                              : target.last_status?.includes("directo")
                              ? "var(--accent-amber)"
                              : "var(--text-muted)",
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                            flexWrap: "wrap",
                          }}
                        >
                          <span>{activeStatusLabel}</span>
                          {target.is_recording && liveProg?.updatedAt && (
                            <span style={{ fontSize: "12px", fontWeight: 500, color: "var(--text-muted)" }}>
                              • Actualizado {new Date(liveProg.updatedAt).toLocaleTimeString()}
                            </span>
                          )}
                        </div>

                        {target.is_recording && liveProg && (
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "10px",
                              flexWrap: "wrap",
                              padding: "5px 9px",
                              borderRadius: "7px",
                              background: "var(--bg-secondary)",
                              border: "1px solid var(--border-color)",
                              fontSize: "12px",
                              color: "var(--text-main)",
                            }}
                          >
                            <span style={{ fontWeight: 700, color: "#4ade80" }}>
                              ⚡ {(liveProg.downloaded_bytes / (1024 * 1024)).toFixed(1)} MB
                            </span>
                            {liveProg.speed_mbps > 0 && (
                              <span style={{ color: "var(--accent-theme)", fontWeight: 600 }}>
                                {liveProg.speed_mbps.toFixed(1)} MB/s
                              </span>
                            )}
                            {liveProg.total_segments > 0 && (
                              <span style={{ color: "var(--text-muted)" }}>
                                Segs: {liveProg.downloaded_segments}/{liveProg.total_segments}
                              </span>
                            )}
                            {liveProg.downloaded_seconds > 0 && (
                              <span style={{ color: "var(--text-muted)" }}>
                                ⏱ {formatSeconds(liveProg.downloaded_seconds)}
                              </span>
                            )}
                          </div>
                        )}

                        {target.stream_title && (
                          <div style={{ background: "var(--bg-secondary)", border: "1px solid var(--border-color)", borderRadius: "6px", padding: "4px 8px", fontSize: "12px", color: "var(--text-main)" }}>
                            <div style={{ fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={target.stream_title}>
                              📺 {target.stream_title}{target.stream_category ? ` • 🎮 ${target.stream_category}` : ""}
                            </div>
                          </div>
                        )}

                        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "12px", color: "var(--text-muted)" }}>
                          <span>
                            Modo:{" "}
                            <strong style={{ color: target.record_mode === "dvr_from_start" ? "var(--accent-theme)" : target.record_mode === "notify_only" ? "#fbbf24" : "#4ade80" }}>
                              {target.record_mode === "dvr_from_start"
                                ? "⏪ Desde Min. 0 (DVR)"
                                : target.record_mode === "notify_only"
                                ? "🔔 Solo M3U8"
                                : "🔴 Live"}
                            </strong>
                          </span>
                          <span>• Calidad: <strong style={{ color: "var(--text-main)" }}>{target.quality}</strong></span>
                          <span>• Formato: <strong style={{ color: "var(--accent-amber)" }}>{target.output_format && target.output_format !== "global" ? formatOutputLabel(target.output_format) : `Global (${formatOutputLabel(config?.default_output_format)})`}</strong></span>
                          <span>• Ads: <strong style={{ color: "var(--text-main)" }}>{target.ad_handling === "keep" ? "📺 Conservar" : target.ad_handling === "skip" ? "✂️ Ad-Skip" : "Global"}</strong></span>
                          {target.category_filter && <span>• Juego: <strong style={{ color: "var(--accent-amber)" }}>"{target.category_filter}"</strong></span>}
                          {target.title_regex && <span>• Título: <strong style={{ color: "var(--accent-amber)" }}>"{target.title_regex}"</strong></span>}
                          <span style={{ maxWidth: "240px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={target.output_dir || config?.stream_download_dir || config?.download_dir || "Predeterminada"}>
                            {target.output_dir || config?.stream_download_dir || config?.download_dir || "Predeterminada"}
                          </span>
                        </div>
                      </div>

                      {/* Right: Single Primary Action by State + Overflow Menu */}
                      <div className="daemon-actions-col" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: "8px" }}>
                        {target.is_recording && !isPostProcessing ? (
                          <button
                            type="button"
                            className="ai-btn-primary"
                            style={{ padding: "6px 12px", fontSize: "12.5px", whiteSpace: "nowrap" }}
                            title="Finalizar descarga ahora y guardar lo grabado hasta este momento"
                            onClick={async () => {
                              try {
                                await invoke("stop_and_save_daemon_target", { id: target.id });
                                showToast("Finalizando grabación", `Guardando y procesando ${target.channel}...`, "info");
                              } catch (e) {
                                showToast("Error al finalizar", String(e), "error");
                              }
                            }}
                          >
                            <Square size={13} />
                            <span>Guardar</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn-thumb-save"
                            style={{ padding: "6px 12px", fontSize: "12.5px", whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: "6px" }}
                            onClick={() => handleToggleDaemonRule(target.id, target.enabled)}
                          >
                            {target.enabled ? <Pause size={13} /> : <Play size={13} />}
                            <span>{target.enabled ? "Pausar" : "Reanudar"}</span>
                          </button>
                        )}
                        <div className="row-overflow-wrap" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="row-overflow-trigger"
                            aria-label="Más acciones"
                            title="Más acciones"
                            onClick={() =>
                              setOpenRowMenuKey((prev) =>
                        prev === `daemon-${target.id}` ? null : `daemon-${target.id}`
                              )
                            }
                          >
                            <MoreHorizontal size={15} />
                          </button>
                          {openRowMenuKey === `daemon-${target.id}` && (
                            <div className="row-overflow-menu">
                              {target.is_recording && !isPostProcessing && (
                                <>
                                  <button
                                    type="button"
                                    className="row-overflow-item"
                                    onClick={() => {
                                      setOpenRowMenuKey(null);
                                      handleToggleDaemonRule(target.id, target.enabled);
                                    }}
                                  >
                                    <Pause size={14} />
                                    <span>{target.enabled ? "Pausar regla" : "Reanudar regla"}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="row-overflow-item danger"
                                    onClick={async () => {
                                      setOpenRowMenuKey(null);
                                      try {
                                        await invoke("cancel_daemon_target", { id: target.id });
                                        const updated = await invoke<WatchTarget[]>("get_daemon_targets");
                                        setDaemonTargets(updated);
                                        showToast("Grabación cancelada", `Se canceló la grabación de ${target.channel} y se pausó la regla.`, "info");
                                      } catch (e) {
                                        showToast("Error al cancelar", String(e), "error");
                                      }
                                    }}
                                  >
                                    <X size={14} />
                                    <span>Cancelar grabación</span>
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                className="row-overflow-item"
                                onClick={() => {
                                  setOpenRowMenuKey(null);
                                  setEditingDaemonRule({ ...target });
                                }}
                              >
                                <Edit3 size={14} />
                                <span>Editar regla</span>
                              </button>
                              {targetIdx > 0 && (
                                <>
                                  <button
                                    type="button"
                                    className="row-overflow-item"
                                    onClick={() => {
                                      setOpenRowMenuKey(null);
                                      void moveDaemonTarget(target.id, "top");
                                    }}
                                  >
                                    <ChevronsUp size={14} />
                                    <span>Mover al inicio</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="row-overflow-item"
                                    onClick={() => {
                                      setOpenRowMenuKey(null);
                                      void moveDaemonTarget(target.id, "up");
                                    }}
                                  >
                                    <ArrowUp size={14} />
                                    <span>Subir</span>
                                  </button>
                                </>
                              )}
                              {targetIdx < displayedDaemonTargets.length - 1 && (
                                <button
                                  type="button"
                                  className="row-overflow-item"
                                  onClick={() => {
                                    setOpenRowMenuKey(null);
                                    void moveDaemonTarget(target.id, "down");
                                  }}
                                >
                                  <ArrowDown size={14} />
                                  <span>Bajar</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="row-overflow-item"
                                onClick={() => {
                                  setOpenRowMenuKey(null);
                                  invoke("open_in_file_manager", {
                            path: target.output_dir || config?.stream_download_dir || config?.download_dir || "",
                                  });
                                }}
                              >
                                <FolderOpen size={14} />
                                <span>Abrir carpeta</span>
                              </button>
                              <button
                                type="button"
                                className="row-overflow-item danger"
                                onClick={() => {
                                  setOpenRowMenuKey(null);
                                  handleRemoveDaemonRule(target.id);
                                }}
                              >
                                <Trash2 size={14} />
                                <span>Eliminar regla</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
              {/* M3U8 Live Detector History & Direct M3U8 Downloader (Collapsible) */}
              <div className="batch-filter-card" style={{ padding: "12px 14px", marginTop: "16px", display: "flex", flexDirection: "column", gap: "10px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <button
                    type="button"
                    className="m3u8-collapse-header"
                    style={{ flex: 1, minWidth: "240px" }}
                    onClick={() => setM3u8PanelOpen((v) => !v)}
                  >
                    <div>
                      <div style={{ fontSize: "13.5px", fontWeight: 700, color: "var(--text-main)", display: "flex", alignItems: "center", gap: "8px" }}>
                        <span>📡 Enlaces .M3U8 Detectados &amp; Descargador Directo</span>
                        {detectedM3u8History.length > 0 && (
                          <span className="section-tab-count">{detectedM3u8History.length}</span>
                        )}
                      </div>
                      <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "2px" }}>
                        {m3u8PanelOpen
                          ? "M3U8 Source y DVR (desde minuto 0) detectados al iniciar directo, o pega cualquier .m3u8 manual."
                          : "Haz clic para expandir enlaces detectados (DVR desde 0) o pegar un .m3u8 manual."}
                      </div>
                    </div>
                    <span style={{ fontSize: "12px", color: "var(--text-muted)", fontWeight: 700 }}>
                      {m3u8PanelOpen ? "▲ Ocultar" : "▼ Mostrar"}
                    </span>
                  </button>
                  {m3u8PanelOpen && detectedM3u8History.length > 0 && (
                    <button
                      type="button"
                      className="dl-action-btn"
                      style={{ padding: "4px 10px", fontSize: "12px" }}
                      onClick={() => {
                        setDetectedM3u8History([]);
                        localStorage.removeItem("twikhub_detected_m3u8_v1");
                      }}
                    >
                      🧹 Limpiar historial
                    </button>
                  )}
                </div>

                {m3u8PanelOpen && (
                  <>

                {/* Manual M3U8 Direct Downloader */}
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                  <input
                    type="text"
                    className="search-input"
                    style={{ flex: 2, minWidth: "220px", padding: "7px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)" }}
            placeholder="Pega aquí un enlace .m3u8 (Source, DVR, Usher o HLS)..."
                    value={manualM3u8Url}
                    onChange={(e) => setManualM3u8Url(e.target.value)}
                  />
                  <input
                    type="text"
                    className="search-input"
                    style={{ flex: 1, minWidth: "130px", padding: "7px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)" }}
            placeholder="Nombre archivo (opcional)"
                    value={manualM3u8Title}
                    onChange={(e) => setManualM3u8Title(e.target.value)}
                  />
                  <label style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: "12px", cursor: "pointer", whiteSpace: "nowrap" }}>
                    <input
                      type="checkbox"
                      checked={manualM3u8LiveTrack}
                      onChange={(e) => setManualM3u8LiveTrack(e.target.checked)}
                    />
                    Seguir directo en vivo
                  </label>
                  <button
                    type="button"
                    className="download-action-btn"
                    style={{ padding: "7px 14px", fontSize: "12px", whiteSpace: "nowrap" }}
                    disabled={!manualM3u8Url.trim()}
                    onClick={() => {
                      handleDirectM3u8Download(
                        manualM3u8Url,
                        manualM3u8Title || "Stream M3U8",
                        "M3U8",
                        manualM3u8LiveTrack,
                        "twitch"
                      );
                      setManualM3u8Url("");
                      setManualM3u8Title("");
                    }}
                  >
                    ⬇ Descargar M3U8
                  </button>
                </div>

                {/* Detected Live M3U8 List */}
                {detectedM3u8History.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "260px", overflowY: "auto" }}>
                    {detectedM3u8History.map((evt, idx) => (
                      <div
                        key={`${evt.target_id}_${evt.detected_at}_${idx}`}
                        style={{
                  padding: "8px 10px",
                          borderRadius: "8px",
                          background: "rgba(255,255,255,0.03)",
                          border: "1px solid rgba(255,255,255,0.07)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "10px",
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#fff" }}>
                            {evt.platform === "kick" ? "🟢" : "🟣"} {evt.channel} ·{" "}
                            <span style={{ fontWeight: 500, color: "var(--text-muted)" }}>{evt.detected_at}</span>
                          </div>
                          <div
                            style={{
                              fontSize: "12px",
                              color: "var(--text-muted)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={evt.title}
                          >
                            {evt.title || "Directo iniciado"}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                          {evt.source_m3u8 && (
                            <>
                              <button
                                type="button"
                                className="btn-thumb-save"
                                style={{ padding: "4px 9px", fontSize: "12px" }}
                                onClick={() => {
                                  navigator.clipboard?.writeText(evt.source_m3u8!);
                                  showToast("Copiado", `M3U8 Source de ${evt.channel} copiado.`, "success");
                                }}
                              >
                                📋 Copiar Source
                              </button>
                              <button
                                type="button"
                                className="download-action-btn"
                                style={{ padding: "4px 10px", fontSize: "12px" }}
                                onClick={() =>
                                  handleDirectM3u8Download(
                                    evt.source_m3u8!,
                                    evt.title || evt.channel,
                                    evt.channel,
                                    true,
                                    evt.platform
                                  )
                                }
                              >
                                ⬇ Descargar Máx.
                              </button>
                            </>
                          )}
                          {evt.dvr_source_m3u8 && (
                            <>
                              <button
                                type="button"
                                className="btn-thumb-save"
                                style={{ padding: "4px 9px", fontSize: "12px", borderColor: "var(--accent-theme)", color: "var(--accent-theme)" }}
                                onClick={() => {
                                  navigator.clipboard?.writeText(evt.dvr_source_m3u8!);
                                  showToast("Copiado", `M3U8 DVR (desde 0) de ${evt.channel} copiado.`, "success");
                                }}
                              >
                                📋 Copiar DVR
                              </button>
                              <button
                                type="button"
                                className="download-action-btn"
                                style={{ padding: "4px 10px", fontSize: "12px" }}
                                onClick={() =>
                                  handleDirectM3u8Download(
                                    evt.dvr_source_m3u8!,
                                    `[DVR] ${evt.title || evt.channel}`,
                                    evt.channel,
                                    true,
                                    evt.platform
                                  )
                                }
                              >
                                ⏪ Descargar desde 0
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 4: ADVANCED WEB DOWNLOADER (MATCHING IMAGE 6)                         */}
          {/* ========================================================================= */}
          {activeTab === "web_downloader" && (
            <Suspense fallback={null}>
              <WebDownloaderTab
                webUrl={webUrl}
                setWebUrl={setWebUrl}
                webExtracting={webExtracting}
                handleExtractWebMedia={handleExtractWebMedia}
                webError={webError}
                webSuccessMessage={webSuccessMessage}
                webItem={webItem}
                openNativePlayer={openNativePlayer}
                setWebModalFileName={setWebModalFileName}
                setWebModalOpen={setWebModalOpen}
                webSelectedImages={webSelectedImages}
                setWebSelectedImages={setWebSelectedImages}
                webDownloading={webDownloading}
                setWebDownloading={setWebDownloading}
                webDownloadDir={webDownloadDir}
                config={config}
                onToggleUseWebCookies={(useCookies) => {
                  if (!config) return;
                  const next = { ...config, use_web_account_cookies: useCookies };
                  setConfig(next);
                  configRef.current = next;
                  invoke("save_config", { config: next }).catch(console.warn);
                }}
                showToast={showToast}
              />
            </Suspense>
          )}

          {/* ========================================================================= */}
          {/* TAB 5: ESTUDIO DE ENCUADRE PRO (RECORTES, MOMENTOS DESTACADOS & DISEÑO)   */}
          {/* ========================================================================= */}
          {activeTab === "clip_studio" && (
            <div className="pro-framing-container">
              {/* File Selector Bar + Quick Recent Downloads Picker */}
              <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                <input
                  type="text"
                  className="search-input"
                  style={{ flex: "1 1 240px", padding: "9px 10px" }}
          placeholder="D:\Streams\Grabaciones_Raw\video.mp4"
                  value={clipInput}
                  onChange={(e) => setClipInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") loadVideoFromPath(clipInput);
                  }}
                />
                {config?.history && config.history.length > 0 && (
                  <select
                    className="recent-picker-select"
                    value=""
                    onChange={(e) => {
                      const path = e.target.value;
                      if (path) {
                        setClipInput(path);
                        loadVideoFromPath(path);
                      }
                    }}
                    title="Cargar rápido una descarga o grabación reciente"
                  >
                    <option value="">⚡ Recientes ({Math.min(15, config.history.length)})...</option>
                    {config.history.slice(0, 15).map((sf) => (
                      <option key={sf.file_path} value={sf.file_path}>
                        {sf.title}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  className="tool-action-btn"
                  style={{ padding: "9px 14px", fontWeight: 700 }}
                  onClick={() => loadVideoFromPath(clipInput)}
                  disabled={!clipInput.trim()}
                >
                  🔍 Cargar Vídeo
                </button>
                <button className="btn-thumb-save" style={{ padding: "9px 16px" }} onClick={handlePickClipFile}>
                  📁 Examinar Archivo...
                </button>
                {clipInput && (
                  <button
                    className="tool-action-btn purple"
                    disabled={isDetectingHype}
                    onClick={handleTriggerDetectHype}
                    style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}
                    title={isDetectingHype ? `Escaneando espectro de audio (${hypeElapsedSec}s)` : "Analizar picos de volumen y chat para detectar momentos épicos"}
                  >
                    {isDetectingHype ? (
                      <>
                        <div className="audio-equalizer-bars">
                          <span /><span /><span /><span />
                        </div>
                        <span className="clips-spinner" style={{ width: "13px", height: "13px", borderWidth: "2px" }} />
                        <span>Analizando audio... ({hypeElapsedSec}s)</span>
                      </>
                    ) : (
                      <>🔥 Detectar Momentos Destacados</>
                    )}
                  </button>
                )}
                {clipInput && (
                  <button
                    type="button"
                    className="tool-action-btn"
                    disabled={detectingSilences}
                    onClick={async () => {
                      setDetectingSilences(true);
                      try {
                        const segs = await invoke<Array<{ start_seconds: number; end_seconds: number; duration_seconds: number }>>("detect_audio_silences", {
                          inputPath: clipInput,
                          noiseDb: -32.0,
                          minDurationSec: 1.5,
                        });
                        if (!segs || segs.length === 0) {
                          showToast("Sin silencios largos", "No se detectaron tramos muertos mayores a 1.5s.", "info");
                        } else {
                          const totalDead = segs.reduce((acc, s) => acc + s.duration_seconds, 0);
                          showToast(
                            `🔇 ${segs.length} silencios detectados`,
                            `Total: ${totalDead.toFixed(1)}s muertos. Primer silencio en ${formatSeconds(Math.round(segs[0].start_seconds))}.`,
                            "info"
                          );
                          if (videoPlayerRef.current) {
                            videoPlayerRef.current.currentTime = segs[0].start_seconds;
                          }
                        }
                      } catch (e) {
                        showToast("Error analizando silencios", String(e), "error");
                      } finally {
                        setDetectingSilences(false);
                      }
                    }}
                    title="Detectar tramos largos sin audio (silencios > 1.5s) para recortarlos"
                  >
                    {detectingSilences ? "⏳ Analizando silencios..." : "🔇 Silencios"}
                  </button>
                )}
                {clipInput && (
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                    }}
                    onClick={() => {
                      const snap = captureCurrentVideoSnapshot();
                      setVideoModalSnapshot(snap);
                      setIsAiSubModalOpen(true);
                    }}
                    title="Abrir editor completo de subtítulos con IA (Whisper), personalización visual y previsualización 9:16"
                  >
                    <Sparkles size={14} />
                    <span>Subtítulos con IA (Whisper)</span>
                  </button>
                )}
                {clipInput && (
                  <button
                    type="button"
                    className="ai-btn-primary"
                    style={{ marginLeft: "auto", padding: "7px 14px", fontSize: "12.5px", whiteSpace: "nowrap" }}
                    disabled={isClipping}
                    onClick={handleExportProFramedClip}
                    title="Exportar clip editado con el formato y capas actuales"
                  >
                    <Download size={14} />
                    <span>{isClipping ? "Exportando..." : "Exportar Clip Pro"}</span>
                  </button>
                )}
              </div>

              <Suspense fallback={null}>
                <StudioProToolsBar
                  clipInput={clipInput}
                  clipStart={clipStart}
                  clipEnd={clipEnd}
                  clipSegments={clipSegments}
                  studioComp={studioComp}
                  studioExportFormat={studioExportFormat}
                  subtitleStyle={subtitleStyle}
                  subtitleY={subtitleY}
                  subtitleText={subtitleText}
                  aiSubsAssPath={aiSubsAssPath}
                  aiSubsSrtPath={aiSubsSrtPath}
                  hasAiPhrases={aiSubsPhrases.length > 0}
                  videoCodec={config?.video_codec_preference || "h264"}
                  compressionCrf={config?.compression_crf ?? 21}
                  downloadDir={config?.download_dir || ""}
                  isClipping={isClipping}
                  buildExportComposition={buildExportComposition}
                  onApplyTemplate={(tpl) => {
                    setStudioComp(tpl.composition);
                    setStudioExportFormat(tpl.exportFormat);
                    setSubtitleStyle(tpl.subtitleStyle as any);
                    setSubtitleY(tpl.subtitleY);
                  }}
                  onLoadProcessedVideo={(path) => {
                    loadVideoFromPath(path);
                  }}
                  showToast={showToast}
                />
              </Suspense>

              {/* Unified DaVinci Studio Top Bar */}
              <div className="studio-top-bar">
                <span style={{ fontWeight: 700, fontSize: "13px", color: "var(--accent-amber)" }}>Layout:</span>
                {(
                  [
                    { id: "davinci_fit", label: "🎬 Lienzo Libre (NLE)" },
                    { id: "split", label: "◫ Split (Cam+Juego)" },
                    { id: "pip", label: "🟢 PiP (Flotante)" },
                    { id: "blur", label: "🌫️ Blur 9:16" },
                    { id: "single", label: "📱 9:16 Único" },
                    { id: "crop_16_9", label: "🖥️ Encuadre 16:9" },
                  ] as { id: QuickLayoutId; label: string }[]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`studio-mode-btn ${activeLayoutId === item.id ? "active" : ""}`}
                    onClick={() => handleApplyLayout(item.id)}
                  >
                    {item.label}
                  </button>
                ))}

                <button
                  type="button"
                  className={`tool-action-btn ${showSafeZones ? "active" : ""}`}
                  style={{ marginLeft: "auto" }}
                  onClick={() => setShowSafeZones(!showSafeZones)}
                >
                  👁️ Zonas Seguras
                </button>
                <button
                  type="button"
                  className={`tool-action-btn ${showCenterGuides ? "active" : ""}`}
                  onClick={() => setShowCenterGuides(!showCenterGuides)}
                  title="Mostrar u ocultar las líneas guía del centro del lienzo"
                >
                  ╋ Guías Centro
                </button>
                <button
                  type="button"
                  className={`tool-action-btn ${showThirdsGuides ? "active" : ""}`}
                  onClick={() => setShowThirdsGuides(!showThirdsGuides)}
                  title="Mostrar cuadrícula de Regla de Tercios (3x3) e imán a tercios"
                >
                  ⊞ Tercios 3×3
                </button>
                <div className="anti-stretch-badge">
                  🟢 Escala 100% Proporcional
                </div>
                <button type="button" className="tool-action-btn" onClick={handleResetDefaults}>
                  ↺ Restablecer
                </button>
              </div>

              {/* Main Stage Grid (Left: Real-time DaVinci Canvas + Timeline | Right: Unified Inspector) */}
              <div className="studio-main-grid">
                {/* Left Column: Real-Time Interactive DaVinci Canvas & Timeline */}
                <div className="video-interactive-stage">
                  <StudioCanvas
                    composition={studioComp}
                    selectedTarget={studioSelected}
                    sourcePickLayerId={sourcePickLayerId}
                    videoPlayerRef={videoPlayerRef}
                    videoAssetUrl={videoAssetUrl || null}
                    videoMeta={videoMeta}
                    currentFrameBase64={currentFrameBase64}
                    currentTimeSec={currentTimeSec}
                    clipElapsedSec={clipElapsedSec}
                    totalClipDuration={totalClipDuration}
                    showSafeZones={showSafeZones}
                    showCenterGuides={showCenterGuides}
                    showThirdsGuides={showThirdsGuides}
                    isPlaying={isPlaying}
                    renderSubtitleOverlay={(displayW, displayH) =>
                      renderActiveSubtitleOverlay(displayW, displayH)
                    }
                    onSelectTarget={setStudioSelected}
                    onUpdateBackground={(patch: Partial<StudioBackground>) =>
                      setStudioComp((prev) => ({
                        ...prev,
                        background: { ...prev.background, ...patch },
                      }))
                    }
                    onUpdateVideoLayer={handleUpdateVideoLayer}
                    onUpdateImageLayer={handleUpdateImageLayer}
                    onUpdateTextLayer={handleUpdateTextLayer}
                    onFinishSourcePick={() => setSourcePickLayerId(null)}
                    onVideoTimeUpdate={handleVideoTimeUpdate}
                    onVideoPlay={() => setIsPlaying(true)}
                    onVideoPause={() => setIsPlaying(false)}
                    onVideoLoadedMetadata={() => {
                      if (videoPlayerRef.current) {
                        videoPlayerRef.current.volume = volume;
                        videoPlayerRef.current.muted = isMuted;
                      }
                    }}
                  />

                  {/* Separated Status Bar */}
                  <div
                    className="crop-readout-bar"
                    style={{
                      marginTop: "10px",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      background: "var(--bg-secondary)",
                      border: "1px solid var(--border-color)",
                      fontSize: "12.5px",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    <span>
                      Lienzo: <strong>{studioComp.aspect_ratio}</strong> ({getCanvasDimensions(studioComp.aspect_ratio).width}×{getCanvasDimensions(studioComp.aspect_ratio).height}) • Capas: <strong>{studioComp.video_layers.length}</strong> • Fondo: <strong>{studioComp.background.kind.toUpperCase()}</strong> • Tramos: <strong>{clipSegments.length}</strong>
                    </span>
                    <span>{videoMeta ? `${videoMeta.width}×${videoMeta.height} @ ${videoMeta.fps.toFixed(0)}fps` : "1920×1080 @ 60fps"}</span>
                  </div>

                  {/* Filmstrip Scrubber Track with Hover Preview Tooltip */}
                  {videoMeta && videoMeta.duration_seconds > 0 && filmstripFrames.length > 0 && (
                    <div style={{ position: "relative", width: "100%", marginTop: "8px" }}>
                      {hoveredFilmstripTime !== null && hoveredFilmstripX !== null && (
                        <div className="timeline-hover-preview" style={{ left: `${hoveredFilmstripX}px` }}>
                          {hoveredFilmstripImg && (
                            <img src={hoveredFilmstripImg} className="timeline-hover-thumb" alt="Preview" />
                          )}
                          <span className="timeline-hover-time">{formatSeconds(hoveredFilmstripTime)}</span>
                        </div>
                      )}

                      <div
                        className="timeline-filmstrip-track"
                        onMouseMove={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const x = e.clientX - rect.left;
                          const pct = Math.max(0, Math.min(1, x / rect.width));
                          const dur = videoMeta?.duration_seconds || 100;
                          const time = pct * dur;
                          setHoveredFilmstripTime(time);
                          setHoveredFilmstripX(x);
                          let closest = filmstripFrames[0]?.data_url || null;
                          let minDiff = 999999;
                          for (const f of filmstripFrames) {
                            const diff = Math.abs(f.timestamp - time);
                            if (diff < minDiff) {
                              minDiff = diff;
                              closest = f.data_url;
                            }
                          }
                          setHoveredFilmstripImg(closest);
                        }}
                        onMouseLeave={() => {
                          setHoveredFilmstripTime(null);
                          setHoveredFilmstripX(null);
                          setHoveredFilmstripImg(null);
                        }}
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          const dur = videoMeta?.duration_seconds || 100;
                          handleSeek(pct * dur);
                        }}
                        title="Tira de fotogramas (Filmstrip) - Clic para saltar al segundo"
                      >
                        {filmstripFrames.map((frame, idx) => (
                          <img key={idx} src={frame.data_url} className="filmstrip-frame-img" alt={`frame-${idx}`} />
                        ))}
                        <div
                          className="filmstrip-progress-overlay"
                          style={{ width: `${(currentTimeSec / (videoMeta?.duration_seconds || 1)) * 100}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* TIMELINE OPTION A: 1:1 RECREATION OF TWITCHLINK TIMELINE WITH WAVEFORM, THUMBNAIL, BRACKET HANDLES & FAST HYPE */}
                  {(() => {
                    const timelineDuration = videoMeta?.duration_seconds || 100;
                    const timelineVisibleDuration = timelineDuration / Math.max(1, timelineZoom);
                    const timelineSafeCenter = Math.max(
                      timelineVisibleDuration / 2,
                      Math.min(timelineDuration - timelineVisibleDuration / 2, viewCenterSec || timelineDuration / 2)
                    );
                    const timelineViewStartSec = Math.max(0, timelineSafeCenter - timelineVisibleDuration / 2);
                    const timelineViewEndSec = Math.min(timelineDuration, timelineViewStartSec + timelineVisibleDuration);

                    const secToTrackPct = (sec: number) => {
                      const span = timelineViewEndSec - timelineViewStartSec || 1;
                      return Math.max(0, Math.min(100, ((sec - timelineViewStartSec) / span) * 100));
                    };

                    const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
                      const clickSec = timelineViewStartSec + frac * (timelineViewEndSec - timelineViewStartSec);
                      handleSeek(clickSec);
                      setTimelineDrag({
                        type: "seek",
                        startX: e.clientX,
                        initialStart: clipStart,
                        initialEnd: clipEnd,
                        initialCenter: viewCenterSec,
                      });
                    };

                    return (
                      <div className="timeline-zoom-wrapper" style={{ marginTop: "10px" }}>
                        {/* Fila Superior de Hype: Botón Detectar, Selector de filtro y Dropdown de Clips Sugeridos */}
                        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", marginBottom: "4px" }}>
                          <button
                            type="button"
                            className="studio-mode-btn"
                            style={{
                      padding: "6px 14px",
                              background: isDetectingHype ? "rgba(245, 165, 36, 0.25)" : "var(--accent-amber)",
                              color: isDetectingHype ? "var(--accent-amber)" : "#000000",
                              fontWeight: 800,
                              borderRadius: "6px",
                              display: "flex",
                              alignItems: "center",
                              gap: "6px",
                              border: isDetectingHype ? "1px solid var(--accent-amber)" : "none",
                              cursor: isDetectingHype ? "not-allowed" : "pointer",
                            }}
                            disabled={isDetectingHype}
                            onClick={handleTriggerDetectHype}
                            title="Analiza el 100% del audio continuo y busca gritos, risas y hype del chat sin puntos ciegos"
                          >
                            {isDetectingHype ? (
                              <>
                                <span className="audio-equalizer-bars">
                                  <span />
                                  <span />
                                  <span />
                                  <span />
                                </span>
                                <span>Analizando... {hypeDetectProgress}%</span>
                              </>
                            ) : (
                              <>
                                <span>🔥</span>
                                <span>Detectar Mejores Momentos</span>
                              </>
                            )}
                          </button>

                          {/* Filtro de cantidad de momentos */}
                          <select
                            className="search-input"
                            style={{
                              width: "170px",
                      padding: "6px 8px",
                              borderRadius: "6px",
                              fontSize: "12px",
                              background: "var(--bg-secondary)",
                              color: "var(--text-main)",
                              border: "1px solid var(--border-color)",
                              cursor: "pointer",
                            }}
                            value={maxClipsFilter}
                            onChange={(e) => setMaxClipsFilter(parseInt(e.target.value))}
                            title="Filtrar número máximo de momentos sugeridos"
                          >
                            <option value={8}>8 Momentos (Por defecto)</option>
                            <option value={5}>5 Momentos</option>
                            <option value={12}>12 Momentos</option>
                            <option value={16}>16 Momentos</option>
                            <option value={24}>24 Momentos</option>
                            <option value={0}>Todos los momentos</option>
                          </select>

                          {/* Dropdown de Clips Sugeridos (Clips sugeridos (N)) */}
                          <select
                            className="search-input moment-select"
                            style={{
                              flex: 1,
                              minWidth: "240px",
                      padding: "6px 10px",
                              borderRadius: "6px",
                              fontSize: "12px",
                              fontWeight: 700,
                              background: "var(--bg-secondary)",
                              color: "var(--text-main)",
                              border: "1px solid var(--border-color)",
                              cursor: "pointer",
                            }}
                            value={selectedMomentIndex}
                            onChange={(e) => handleSelectMoment(parseInt(e.target.value))}
                          >
                            <option value={-1}>
                              Clips sugeridos ({effectiveMoments.length})
                            </option>
                            {effectiveMoments.map((m, idx) => (
                              <option key={idx} value={idx}>
                                {m.label}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            className="tool-action-btn"
                            style={{ padding: "4px 9px", fontSize: "14px", fontWeight: 800 }}
                            onClick={handlePrevMoment}
                            title="Momento anterior"
                          >
                            ‹
                          </button>
                          <button
                            type="button"
                            className="tool-action-btn"
                            style={{ padding: "4px 9px", fontSize: "14px", fontWeight: 800 }}
                            onClick={handleNextMoment}
                            title="Momento siguiente"
                          >
                            ›
                          </button>
                          <button
                            type="button"
                            className="btn-jump-peak"
                            style={{ padding: "5px 10px", fontSize: "12px" }}
                            onClick={handleJumpTopMoment}
                            title="Saltar al momento más épico"
                          >
                            ⚡ Pico Máximo
                          </button>
                        </div>

                        {/* Player Controls Bar */}
                        <div style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "4px" }}>
                          <button
                            type="button"
                            className="tool-action-btn"
                            style={{ padding: "5px 12px", fontWeight: 700 }}
                            onClick={handleTogglePlayAll}
                            title="Reproducir / Pausar vídeo continuo (Espacio)"
                          >
                            {isPlaying ? "⏸ Pausa" : "▶ Reproducir"}
                          </button>
                          <button
                            type="button"
                            className="tool-action-btn"
                            style={{ padding: "5px 9px" }}
                            onClick={() => handleSeek(Math.max(0, currentTimeSec - 5))}
                            title="Retroceder 5 segundos"
                          >
                            -5s
                          </button>
                          <button
                            type="button"
                            className="tool-action-btn"
                            style={{ padding: "5px 9px" }}
                            onClick={() => handleSeek(Math.min(timelineDuration, currentTimeSec + 5))}
                            title="Adelantar 5 segundos"
                          >
                            +5s
                          </button>
                          <span style={{ fontSize: "12px", fontWeight: 700, minWidth: "120px" }}>
                            {formatSeconds(currentTimeSec)} / {formatSeconds(timelineDuration)}
                          </span>

                          <div style={{ display: "flex", alignItems: "center", gap: "4px", marginLeft: "8px" }}>
                            <button
                              type="button"
                              className="tool-action-btn"
                              style={{ padding: "3px 6px", border: "none", background: "transparent" }}
                              onClick={() => {
                                const newMuted = !isMuted;
                                setIsMuted(newMuted);
                                if (videoPlayerRef.current) videoPlayerRef.current.muted = newMuted;
                              }}
                              title={isMuted ? "Activar audio" : "Silenciar audio"}
                            >
                              {isMuted || volume === 0 ? "🔇" : volume < 0.5 ? "🔉" : "🔊"}
                            </button>
                            <input
                              type="range"
                              min="0"
                              max="1"
                              step="0.05"
                              value={isMuted ? 0 : volume}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                setVolume(val);
                                setIsMuted(val === 0);
                                if (videoPlayerRef.current) {
                                  videoPlayerRef.current.volume = val;
                                  videoPlayerRef.current.muted = val === 0;
                                }
                              }}
                              style={{ width: "55px", accentColor: "var(--accent-amber)", cursor: "pointer" }}
                              title={`Volumen: ${Math.round((isMuted ? 0 : volume) * 100)}%`}
                            />
                          </div>

                          <div style={{ flex: 1 }} />
                          <button
                            type="button"
                            className="tool-action-btn"
                            style={{ borderColor: "var(--accent-amber)", color: "var(--accent-amber)", fontWeight: 700 }}
                            onClick={handleSplitSegmentAtPlayhead}
                            title={`Dividir tramo en el segundo actual (${formatShortcutCombo(studioShortcuts.split_cut)})`}
                          >
                            ✂️ Cuchilla / Dividir
                          </button>
                          <button
                            type="button"
                            className="tool-action-btn"
                            onClick={() => {
                              if (!studioSelected) return;
                              if (studioSelected.kind === "video") handleUpdateVideoLayer(studioSelected.id, { x: 0.5, y: 0.5 });
                              else if (studioSelected.kind === "image") handleUpdateImageLayer(studioSelected.id, { x: 0.5, y: 0.5 });
                              else if (studioSelected.kind === "text") handleUpdateTextLayer(studioSelected.id, { x: 0.5, y: 0.5 });
                              else if (studioSelected.kind === "background") {
                                setStudioComp((prev) => ({
                                  ...prev,
                                  background: { ...prev.background, bg_x: 0.5, bg_y: 0.5 },
                                }));
                              }
                            }}
                            title="Centrar capa seleccionada en el lienzo"
                          >
                            🎯 Centrar Capa
                          </button>
                        </div>

                        {/* Fila Central: Miniatura de fotograma (izquierda) + Pista con Waveform, Handles y Red Playhead */}
                        <div style={{ display: "flex", gap: "10px", alignItems: "stretch", width: "100%" }}>
                          {/* Miniatura lateral del vídeo */}
                          {currentFrameBase64 && (
                            <div
                              style={{
                                width: "96px",
                                height: "46px",
                                borderRadius: "6px",
                                overflow: "hidden",
                        position: "relative",
                                border: "1px solid rgba(255, 255, 255, 0.16)",
                                flexShrink: 0,
                                background: "#000",
                                marginTop: "14px",
                              }}
                              title="Fotograma actual"
                            >
                              <img src={currentFrameBase64} alt="Frame" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                              <span
                                style={{
                          position: "absolute",
                                  bottom: "2px",
                                  left: "2px",
                                  background: "rgba(0, 0, 0, 0.8)",
                                  color: "#ffffff",
                                  fontSize: "12px",
                                  fontWeight: 800,
                          padding: "1px 4px",
                                  borderRadius: "2px",
                                }}
                              >
                                {formatSeconds(currentTimeSec)}
                              </span>
                            </div>
                          )}

                          {/* Pista Principal y Mini-mapa */}
                          <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
                            <div
                              className="timeline-track-container"
                              ref={timelineTrackRef}
                              onPointerDown={handleTrackPointerDown}
                              title="Haz clic o arrastra para desplazarte. Rueda del ratón para Zoom centrado en cursor"
                            >
                              {/* Barras de Waveform de Audio */}
                              {waveformData.length > 0 && (
                                <div className="timeline-waveform-container">
                                  {(() => {
                                    const bars: React.ReactNode[] = [];
                                    const numBars = waveformData.length;
                                    const barSec = timelineDuration / Math.max(1, numBars);
                                    for (let i = 0; i < numBars; i++) {
                                      const barStartSec = i * barSec;
                                      const barEndSec = (i + 1) * barSec;
                                      if (barEndSec < timelineViewStartSec || barStartSec > timelineViewEndSec) continue;

                                      const leftPct = secToTrackPct(barStartSec);
                                      const rightPct = secToTrackPct(barEndSec);
                                      const widthPct = Math.max(0.2, rightPct - leftPct);
                                      const intensity = waveformData[i];
                                      const hPct = Math.max(8, intensity * 90);

                                      let barClass = "timeline-waveform-bar";
                                      if (intensity >= 0.70) barClass += " peak";
                                      else if (intensity >= 0.40) barClass += " warm";

                                      bars.push(
                                        <div
                                          key={i}
                                          className={barClass}
                                          style={{
                                    position: "absolute",
                                            left: `${leftPct}%`,
                                            width: `${widthPct}%`,
                                            height: `${hPct}%`,
                                            bottom: 0,
                                          }}
                                        />
                                      );
                                    }
                                    return bars;
                                  })()}
                                </div>
                              )}

                              {/* Bloques de Hype Destacados */}
                              {effectiveMoments.map((h, i) => {
                                if (h.end_seconds < timelineViewStartSec || h.start_seconds > timelineViewEndSec) return null;
                                const leftPct = secToTrackPct(h.start_seconds);
                                const rightPct = secToTrackPct(h.end_seconds);
                                const widthPct = Math.max(0.6, rightPct - leftPct);
                                return (
                                  <div
                                    key={i}
                                    className={`timeline-hype-bar ${selectedMomentIndex === i ? "selected" : ""}`}
                                    style={{
                              position: "absolute",
                                      left: `${leftPct}%`,
                                      width: `${widthPct}%`,
                                      height: "100%",
                                      background: "rgba(245, 165, 36, 0.18)",
                                      borderLeft: "1px dashed rgba(245, 165, 36, 0.6)",
                                      borderRight: "1px dashed rgba(245, 165, 36, 0.6)",
                              pointerEvents: "none",
                                      zIndex: 3,
                                    }}
                                  />
                                );
                              })}

                              {/* Tramos activos (soporta Multi-Corte con Cuchilla) */}
                              {timelineDuration > 0 && clipSegments.map((seg, sIdx) => (
                                <div
                                  key={seg.id}
                                  className={`timeline-range-highlight-interactive ${timelineDrag?.type === "body" ? "dragging" : ""}`}
                                  style={{
                                    left: `${secToTrackPct(seg.start)}%`,
                                    width: `${Math.max(0.2, secToTrackPct(seg.end) - secToTrackPct(seg.start))}%`,
                                    borderLeft: sIdx > 0 ? "2px solid var(--accent-theme)" : undefined,
                                  }}
                                  title={`Tramo ${sIdx + 1}: ${formatSeconds(seg.start)} → ${formatSeconds(seg.end)} (arrastra para mover)`}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    setTimelineDrag({
                                      type: "body",
                                      startX: e.clientX,
                                      initialStart: clipStart,
                                      initialEnd: clipEnd,
                                      initialCenter: viewCenterSec,
                                    });
                                  }}
                                />
                              ))}

                              {/* Handle IN Bracket */}
                              {timelineDuration > 0 && (
                                <div
                                  className={`timeline-handle ${timelineDrag?.type === "start" ? "dragging" : ""}`}
                                  style={{ left: `${secToTrackPct(clipStart)}%` }}
                                  title={`Punto de Inicio (IN): ${formatSeconds(clipStart)} - Arrastra para modificar`}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    setTimelineDrag({
                                      type: "start",
                                      startX: e.clientX,
                                      initialStart: clipStart,
                                      initialEnd: clipEnd,
                                      initialCenter: viewCenterSec,
                                    });
                                  }}
                                >
                                  <div className="timeline-handle-grip" />
                                </div>
                              )}

                              {/* Handle OUT Bracket */}
                              {timelineDuration > 0 && (
                                <div
                                  className={`timeline-handle ${timelineDrag?.type === "end" ? "dragging" : ""}`}
                                  style={{ left: `${secToTrackPct(clipEnd)}%` }}
                                  title={`Punto de Finalización (OUT): ${formatSeconds(clipEnd)} - Arrastra para modificar`}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    setTimelineDrag({
                                      type: "end",
                                      startX: e.clientX,
                                      initialStart: clipStart,
                                      initialEnd: clipEnd,
                                      initialCenter: viewCenterSec,
                                    });
                                  }}
                                >
                                  <div className="timeline-handle-grip" />
                                </div>
                              )}

                              {/* Badges cuando el marcador IN u OUT queda fuera de pantalla por el Zoom */}
                              {clipStart < timelineViewStartSec && (
                                <button
                                  type="button"
                                  className="timeline-overflow-badge left"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setViewCenterSec(clipStart);
                                  }}
                                  title="Centrar vista en marcador de Inicio (IN)"
                                >
                                  ◀ IN ({formatSeconds(clipStart)})
                                </button>
                              )}

                              {clipEnd > timelineViewEndSec && (
                                <button
                                  type="button"
                                  className="timeline-overflow-badge right"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setViewCenterSec(clipEnd);
                                  }}
                                  title="Centrar vista en marcador de Fin (OUT)"
                                >
                                  ({formatSeconds(clipEnd)}) OUT ▶
                                </button>
                              )}

                              {/* Laser dinámico durante análisis de audio */}
                              {isDetectingHype && <div className="timeline-scanline-laser" />}

                              {/* Cabezal de Reproducción Rojo (Playhead) */}
                              {timelineDuration > 0 && (
                                <div
                                  className={`timeline-playhead-line ${timelineDrag?.type === "playhead" ? "dragging" : ""}`}
                                  style={{ left: `${secToTrackPct(currentTimeSec)}%` }}
                                  title={`Cabezal de reproducción: ${formatSeconds(currentTimeSec)} - Arrastra para mover libremente`}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    setTimelineDrag({
                                      type: "playhead",
                                      startX: e.clientX,
                                      initialStart: clipStart,
                                      initialEnd: clipEnd,
                                      initialCenter: viewCenterSec,
                                    });
                                  }}
                                >
                                  <div className="timeline-playhead-cap" />
                                </div>
                              )}

                              {/* Zoom Pill en esquina inferior derecha */}
                              <div className="timeline-zoom-pill">
                                <span className="timeline-zoom-pill-dot" />
                                <span>{timelineZoom.toFixed(1)}x</span>
                              </div>
                            </div>

                            {/* Pista Inferior de Visión Global (Mini-map / Overview Track) */}
                            <div
                              className="timeline-minimap-track"
                              title="Mini-mapa global: haz clic o arrastra para desplazarte a lo largo del vídeo completo"
                              onPointerDown={(e) => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
                                setViewCenterSec(frac * timelineDuration);
                                setTimelineDrag({
                                  type: "minimap",
                                  startX: e.clientX,
                                  initialStart: clipStart,
                                  initialEnd: clipEnd,
                                  initialCenter: frac * timelineDuration,
                                });
                              }}
                            >
                              {/* Mini rango de corte en ámbar */}
                              <div
                                className="timeline-minimap-range"
                                style={{
                          position: "absolute",
                                  top: 0,
                                  bottom: 0,
                                  background: "rgba(245, 165, 36, 0.75)",
                                  left: `${(clipStart / timelineDuration) * 100}%`,
                                  width: `${Math.max(0.4, ((clipEnd - clipStart) / timelineDuration) * 100)}%`,
                                }}
                              />

                              {/* Mini cabezal rojo */}
                              <div
                                className="timeline-minimap-playhead"
                                style={{
                          position: "absolute",
                                  top: 0,
                                  bottom: 0,
                                  width: "2px",
                                  background: "#ff3344",
                                  left: `${(currentTimeSec / timelineDuration) * 100}%`,
                                }}
                              />

                              {/* Ventana de zoom visible en miniatura */}
                              {timelineZoom > 1.05 && (
                                <div
                                  className="timeline-minimap-viewport"
                                  style={{
                            position: "absolute",
                                    top: 0,
                                    bottom: 0,
                                    border: "1px solid rgba(255, 255, 255, 0.9)",
                                    background: "rgba(255, 255, 255, 0.16)",
                                    left: `${(timelineViewStartSec / timelineDuration) * 100}%`,
                                    width: `${Math.max(1.5, ((timelineViewEndSec - timelineViewStartSec) / timelineDuration) * 100)}%`,
                            pointerEvents: "none",
                                  }}
                                  title="Ventana visible actual ampliada por el zoom"
                                />
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Fila de Controles de Corte: [ Inicio (I), In:, ] Fin (O), Out:, Duración, Zoom y Repr. Rango */}
                        <div style={{ display: "flex", gap: "10px", alignItems: "center", marginTop: "8px", flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="tool-action-btn"
                            onClick={() => {
                              handleCommitManualIn(formatSeconds(currentTimeSec));
                            }}
                            title="Fijar posición actual como IN (Atajo: I)"
                          >
                            [ Inicio (I)
                          </button>
                          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                            <span style={{ fontSize: "12px", fontWeight: 700 }}>In:</span>
                            <input
                              type="text"
                              className="search-input"
                              style={{
                                width: "78px",
                                textAlign: "center",
                        padding: "4px 6px",
                                fontSize: "12px",
                                background: isEditingIn ? "rgba(245, 165, 36, 0.2)" : undefined,
                                borderColor: isEditingIn ? "var(--accent-amber)" : undefined,
                              }}
                              value={isEditingIn ? manualInText : formatSeconds(clipStart)}
                              onFocus={() => {
                                setIsEditingIn(true);
                                setManualInText(formatSeconds(clipStart));
                              }}
                              onChange={(e) => setManualInText(e.target.value)}
                              onBlur={() => handleCommitManualIn()}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  handleCommitManualIn();
                                  (e.target as HTMLInputElement).blur();
                                } else if (e.key === "Escape") {
                                  setIsEditingIn(false);
                                  setManualInText("");
                                }
                              }}
                              title="Punto de inicio. Haz clic para escribir el tiempo exacto (ej: 03:27:12 o 27:12)"
                            />
                          </div>

                          <button
                            type="button"
                            className="tool-action-btn"
                            onClick={() => {
                              handleCommitManualOut(formatSeconds(currentTimeSec));
                            }}
                            title="Fijar posición actual como OUT (Atajo: O)"
                          >
                            ] Fin (O)
                          </button>
                          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                            <span style={{ fontSize: "12px", fontWeight: 700 }}>Out:</span>
                            <input
                              type="text"
                              className="search-input"
                              style={{
                                width: "78px",
                                textAlign: "center",
                        padding: "4px 6px",
                                fontSize: "12px",
                                background: isEditingOut ? "rgba(245, 165, 36, 0.2)" : undefined,
                                borderColor: isEditingOut ? "var(--accent-amber)" : undefined,
                              }}
                              value={isEditingOut ? manualOutText : formatSeconds(clipEnd)}
                              onFocus={() => {
                                setIsEditingOut(true);
                                setManualOutText(formatSeconds(clipEnd));
                              }}
                              onChange={(e) => setManualOutText(e.target.value)}
                              onBlur={() => handleCommitManualOut()}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  handleCommitManualOut();
                                  (e.target as HTMLInputElement).blur();
                                } else if (e.key === "Escape") {
                                  setIsEditingOut(false);
                                  setManualOutText("");
                                }
                              }}
                              title="Punto de finalización. Haz clic para escribir el tiempo exacto (ej: 03:28:45 o 28:45)"
                            />
                          </div>

                          <span style={{ fontSize: "13px", fontWeight: 800, color: "#f59e0b" }}>
                            Duración: {formatSeconds(Math.max(0, clipEnd - clipStart))}
                          </span>

                          {/* Controles de Zoom */}
                          <div style={{ display: "flex", alignItems: "center", gap: "4px", marginLeft: "8px" }}>
                            <button
                              type="button"
                              className="tool-action-btn"
                              style={{ padding: "3px 8px" }}
                              onClick={() => setTimelineZoom((z) => Math.max(1, Number((z / 1.35).toFixed(1))))}
                              title="Alejar zoom (-)"
                            >
                              ➖
                            </button>
                            <span style={{ fontSize: "12px", fontWeight: 700, minWidth: "40px", textAlign: "center" }}>
                              {timelineZoom.toFixed(1)}x
                            </span>
                            <button
                              type="button"
                              className="tool-action-btn"
                              style={{ padding: "3px 8px" }}
                              onClick={() => setTimelineZoom((z) => Math.min(250, Number((z * 1.35).toFixed(1))))}
                              title="Acercar zoom (+)"
                            >
                              ➕
                            </button>
                            <button
                              type="button"
                              className="tool-action-btn"
                              style={{ padding: "3px 8px", fontSize: "12px" }}
                              onClick={() => {
                                const clipDur = Math.max(1, clipEnd - clipStart);
                                const targetZoom = Math.min(250, Math.max(1, Number((timelineDuration / (clipDur * 1.4)).toFixed(1))));
                                setTimelineZoom(targetZoom);
                                setViewCenterSec((clipStart + clipEnd) / 2);
                                showToast("Zoom a Selección", `Ajustado a ${targetZoom}x`, "info");
                              }}
                              title="Ajustar zoom al fragmento seleccionado (Atajo: Z)"
                            >
                              🎯 Ajustar a selección
                            </button>
                            {timelineZoom > 1 && (
                              <button
                                type="button"
                                className="tool-action-btn"
                                style={{ padding: "3px 8px", fontSize: "12px" }}
                                onClick={() => {
                                  setTimelineZoom(1);
                                  setViewCenterSec(timelineDuration / 2);
                                }}
                                title="Restablecer zoom a todo el vídeo (1x)"
                              >
                                ↺ 1x
                              </button>
                            )}
                          </div>

                          <div style={{ flex: 1 }} />

                          {/* Multi-Cut Segments Chips (visible when split > 1) */}
                          {clipSegments.length > 1 && (
                            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", width: "100%", marginTop: "4px", alignItems: "center" }}>
                              <span style={{ fontSize: "12px", color: "var(--accent-theme)", fontWeight: 700 }}>
                                ✂️ Tramos ({clipSegments.length}) • Total neto: {formatSeconds(totalClipDuration)}:
                              </span>
                              {clipSegments.map((seg, sIdx) => (
                                <span
                                  key={seg.id}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "5px",
                                    fontSize: "12px",
                            padding: "2px 7px",
                                    borderRadius: "5px",
                                    background: "rgba(56, 189, 248, 0.14)",
                                    border: "1px solid rgba(56, 189, 248, 0.35)",
                                    cursor: "pointer",
                                  }}
                                  onClick={() => handleSeek(seg.start)}
                                  title="Ir al inicio de este tramo"
                                >
                                  <span>#{sIdx + 1}: {formatSeconds(seg.start)}–{formatSeconds(seg.end)}</span>
                                  <button
                                    type="button"
                                    style={{ background: "none", border: "none", color: "#f87171", cursor: "pointer", fontWeight: 800, padding: 0 }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDeleteClipSegment(seg.id);
                                    }}
                                    title="Eliminar este tramo"
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}

                          {/* Reproducir Rango Seleccionado */}
                          <button
                            type="button"
                            className="studio-mode-btn"
                            style={{
                      padding: "6px 14px",
                              background: isPlaying && playOnlyRange ? "var(--accent-theme)" : "var(--accent-amber)",
                              color: isPlaying && playOnlyRange ? "#ffffff" : "#000000",
                              fontWeight: 800,
                              borderRadius: "6px",
                              display: "flex",
                              alignItems: "center",
                              gap: "5px",
                            }}
                            onClick={handleTogglePlayRange}
                            title="Reproducir exclusivamente los tramos seleccionados"
                          >
                            {isPlaying && playOnlyRange ? "⏸ Pausar rango" : "▶ Reproducir rango seleccionado"}
                          </button>
                        </div>

                        {/* Banner de progreso de renderizado de subtítulos alfa */}
                        {isExportingAlpha && (
                          <div style={{
                            width: "100%",
                            background: "rgba(168, 85, 247, 0.15)",
                            border: "1px solid var(--accent-theme)",
                            borderRadius: "8px",
                    padding: "10px 14px",
                            marginBottom: "10px",
                            display: "flex",
                            flexDirection: "column",
                            gap: "6px"
                          }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px", color: "#e9d5ff", fontWeight: 700 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                                <span>⏳ {alphaProgress?.status || "Exportando vídeo ProRes 4444 transparente..."}</span>
                                <button
                                  type="button"
                                  onClick={handleCancelAlphaExport}
                                  style={{
                                    background: "rgba(239, 68, 68, 0.2)",
                                    border: "1px solid #ef4444",
                                    color: "#fca5a5",
                                    fontSize: "12px",
                                    fontWeight: 700,
                            padding: "2px 8px",
                                    borderRadius: "4px",
                                    cursor: "pointer"
                                  }}
                                  title="Detener inmediatamente la exportación de subtítulos alfa"
                                >
                                  🛑 Cancelar
                                </button>
                              </div>
                              <span style={{ fontFamily: "monospace", fontSize: "14px", color: "var(--accent-theme)", fontWeight: 800 }}>
                                {alphaProgress ? `${alphaProgress.percent.toFixed(1)}%` : "0%"}
                              </span>
                            </div>
                            <div style={{ height: "8px", background: "rgba(255, 255, 255, 0.1)", borderRadius: "4px", overflow: "hidden" }}>
                              <div style={{
                                height: "100%",
                                background: "var(--accent-theme)",
                                width: `${alphaProgress ? Math.max(2, alphaProgress.percent) : 2}%`,
                                transition: "width 0.25s ease"
                              }} />
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)" }}>
                              <span>{alphaProgress ? `Tiempo procesado: ${formatSeconds(alphaProgress.current_seconds)} / ${formatSeconds(alphaProgress.total_seconds)}` : "Iniciando FFmpeg..."}</span>
                              <span>{alphaProgress && alphaProgress.fps > 0 ? `⚡ Velocidad: ${alphaProgress.fps.toFixed(1)} fps` : "Códec: Apple ProRes 4444 (Alfa Transparente)"}</span>
                            </div>
                          </div>
                        )}

                        {isClipping && (
                          <div style={{
                            marginTop: "10px",
                    padding: "10px 14px",
                            background: "rgba(245, 165, 36, 0.08)",
                            border: "1px solid rgba(245, 165, 36, 0.3)",
                            borderRadius: "8px",
                            display: "flex",
                            flexDirection: "column",
                            gap: "6px"
                          }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                                <span style={{ fontSize: "12px", color: "var(--accent-amber)", fontWeight: 700 }}>
                                  🎬 {proClipProgress ? proClipProgress.status : "Renderizando Clip Pro con FFmpeg..."}
                                </span>
                                <button
                                  type="button"
                                  onClick={handleCancelStudioExport}
                                  style={{
                                    background: "rgba(239, 68, 68, 0.2)",
                                    border: "1px solid #ef4444",
                                    color: "#fca5a5",
                                    fontSize: "12px",
                                    fontWeight: 700,
                            padding: "2px 8px",
                                    borderRadius: "4px",
                                    cursor: "pointer"
                                  }}
                                  title="Detener inmediatamente la exportación del clip"
                                >
                                  🛑 Cancelar
                                </button>
                              </div>
                              <span style={{ fontFamily: "monospace", fontSize: "14px", color: "var(--accent-amber)", fontWeight: 800 }}>
                                {proClipProgress ? `${proClipProgress.percent.toFixed(1)}%` : "0%"}
                              </span>
                            </div>
                            <div className="dl-progress-bar-bg" style={{ height: "8px" }}>
                              <div
                                className="dl-progress-bar-fill is-active"
                                style={{ width: `${proClipProgress ? Math.max(3, proClipProgress.percent) : 3}%` }}
                              />
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)" }}>
                              <span>{proClipProgress ? `Procesado: ${formatSeconds(proClipProgress.current_seconds)} / ${formatSeconds(proClipProgress.total_seconds)}` : "Iniciando codificador..."}</span>
                              <span>{proClipProgress && proClipProgress.fps > 0 ? `⚡ Velocidad: ${proClipProgress.fps.toFixed(1)} fps` : "Aceleración de hardware"}</span>
                            </div>
                          </div>
                        )}

                        {/* Fila de Acciones: Extraer Pistas, Exportar todos los momentos, Previsualizar Clip y Exportar Clip */}
                        <div style={{ display: "flex", gap: "10px", alignItems: "center", marginTop: "12px", flexWrap: "wrap", borderTop: "1px solid rgba(255, 255, 255, 0.08)", paddingTop: "12px" }}>
                          <button
                            type="button"
                            className="tool-action-btn"
                            onClick={handleExtractAudioOnly}
                            title="Extraer pista de audio como archivo .mp3"
                          >
                            Extraer Pistas de Audio
                          </button>

                          <button
                            type="button"
                            className="tool-action-btn"
                            disabled={isExportingAlpha}
                            style={{
                              background: isExportingAlpha ? "rgba(168, 85, 247, 0.35)" : aiSubsPhrases.length > 0 ? "rgba(168, 85, 247, 0.15)" : undefined,
                              borderColor: "var(--accent-theme)",
                              color: isExportingAlpha ? "#e9d5ff" : "#d8b4fe",
                              cursor: isExportingAlpha ? "not-allowed" : "pointer",
                            }}
                            onClick={handleExportTransparentSubtitles}
                            title="Exportar subtítulos con fondo transparente (.mov ProRes 4444 con canal Alfa) para tu editor de vídeo"
                          >
                            {isExportingAlpha ? (
                              <span>⏳ Exportando Alfa ({alphaProgress ? Math.round(alphaProgress.percent) : 0}%)...</span>
                            ) : (
                              <span>🎞️ Subtítulos Alfa (.mov ProRes)</span>
                            )}
                          </button>

                          <select
                            className="tool-action-btn"
                            disabled={isExportingAlpha}
                            value={subtitleFps}
                            onChange={(e) => setSubtitleFps(e.target.value === "auto" ? "auto" : parseInt(e.target.value) || 60)}
                            style={{
                      padding: "6px 8px",
                              fontSize: "12px",
                              fontWeight: 700,
                              background: "rgba(168, 85, 247, 0.15)",
                              borderColor: "var(--accent-theme)",
                              color: "#d8b4fe",
                              cursor: isExportingAlpha ? "not-allowed" : "pointer"
                            }}
                            title="Tasa de fotogramas (FPS) para el vídeo ProRes 4444 de subtítulos"
                          >
                            <option value="auto">⚡ FPS Original ({Math.round(videoMeta?.fps || 60)} fps)</option>
                            <option value="60">60 FPS (Ultra Fluido / 60Hz)</option>
                            <option value="50">50 FPS (PAL)</option>
                            <option value="30">30 FPS (Rápido / Edición)</option>
                            <option value="24">24 FPS (Cinemático)</option>
                          </select>

                          <button
                            type="button"
                            className="tool-action-btn"
                            style={{
                              background: "rgba(168, 85, 247, 0.18)",
                              borderColor: "var(--accent-theme)",
                              color: "#d8b4fe",
                              fontWeight: 700,
                            }}
                            onClick={handleBatchExportAllMoments}
                            title={`Exportar automáticamente los ${effectiveMoments.length} momentos destacados detectados`}
                          >
                            🚀 Exportar todos los momentos ({effectiveMoments.length})
                          </button>

                          <button
                            type="button"
                            className="tool-action-btn"
                            onClick={() => {
                              if (videoPlayerRef.current) {
                                videoPlayerRef.current.currentTime = clipStart;
                                setPlayOnlyRange(true);
                                videoPlayerRef.current.play();
                                setIsPlaying(true);
                              }
                            }}
                            title="Previsualizar clip seleccionado desde IN hasta OUT"
                          >
                            👁️ Previsualizar Clip
                          </button>

                          <div style={{ display: "flex", alignItems: "center", gap: "8px", marginLeft: "auto" }}>
                            <select
                              className="platform-select"
                              style={{ padding: "8px 10px", fontSize: "12px" }}
                              disabled={isClipping}
                              value={studioExportFormat}
                              onChange={(e) => setStudioExportFormat(e.target.value as any)}
                              title="Formato de exportación de Clip Studio 9:16"
                            >
                              <option value="mp4">MP4 (+faststart • AAC)</option>
                              <option value="mov_pcm">MOV Edición Pro (PCM 16-bit)</option>
                              <option value="mov_pcm24">MOV Studio (PCM 24-bit)</option>
                            </select>
                            <button
                              type="button"
                              className="studio-mode-btn"
                              style={{
                        padding: "9px 22px",
                                fontSize: "13px",
                                fontWeight: 800,
                                background: "var(--accent-amber)",
                                color: "#000000",
                                borderRadius: "6px",
                                boxShadow: "0 0 14px rgba(245, 165, 36, 0.4)",
                              }}
                              disabled={isClipping}
                              onClick={handleExportProFramedClip}
                              title="Exportar el clip seleccionado con el encuadre y subtítulos configurados"
                            >
                              {isClipping ? "Exportando..." : "✂️ Exportar Clip"}
                            </button>
                          </div>
                        </div>

                        {/* Atajos de teclado configurables */}
                        <div className="timeline-shortcuts-legend" style={{ marginTop: "8px" }}>
                          <span className="shortcut-chip"><kbd>{formatShortcutCombo(studioShortcuts.mark_in)}</kbd> Marcar IN</span>
                          <span className="shortcut-chip"><kbd>{formatShortcutCombo(studioShortcuts.mark_out)}</kbd> Marcar OUT</span>
                          <span className="shortcut-chip"><kbd>{formatShortcutCombo(studioShortcuts.split_cut)}</kbd> Cuchilla</span>
                          <span className="shortcut-chip"><kbd>{formatShortcutCombo(studioShortcuts.play_pause)}</kbd> Play/Pausa</span>
                          <span className="shortcut-chip"><kbd>{formatShortcutCombo(studioShortcuts.seek_back)}</kbd> / <kbd>{formatShortcutCombo(studioShortcuts.seek_forward)}</kbd> ±1s</span>
                          <span className="shortcut-chip"><kbd>{formatShortcutCombo(studioShortcuts.zoom_selection)}</kbd> Zoom</span>
                          <span className="shortcut-chip"><kbd>{formatShortcutCombo(studioShortcuts.duplicate_layer)}</kbd> Duplicar</span>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Right Column: Unified DaVinci Inspector (No redundant small preview!) */}
                <StudioInspector
                  composition={studioComp}
                  selectedTarget={studioSelected}
                  onToggleNormalizeAudio={() =>
                    setStudioComp((prev) => ({
                      ...prev,
                      normalize_audio_lufs: !prev.normalize_audio_lufs,
                    }))
                  }
                  sourcePickLayerId={sourcePickLayerId}
                  videoMeta={videoMeta}
          presets={config?.studio_presets || []}
                  isClipping={isClipping}
          proClipProgress={proClipProgress}
                  clipMessage={clipMessage}
                  aiSubsPhrases={aiSubsPhrases}
                  aiSubsSrtPath={aiSubsSrtPath}
                  activeSubConfig={activeSubConfig}
                  subtitleText={subtitleText}
                  isExportingAlpha={isExportingAlpha}
                  alphaProgress={alphaProgress}
                  subtitleFps={subtitleFps}
                  onChangeSubtitleText={setSubtitleText}
                  onOpenAiSubModal={() => {
                    const snap = captureCurrentVideoSnapshot();
                    setVideoModalSnapshot(snap);
                    setIsAiSubModalOpen(true);
                  }}
                  onClearAiSubtitles={handleClearAiSubtitles}
                  onExportTransparentSubtitles={handleExportTransparentSubtitles}
                  onExportSrtAssFiles={handleExportSrtAssFiles}
                  onChangeSubtitleFps={setSubtitleFps}
                  onSelectTarget={setStudioSelected}
                  onApplyLayout={handleApplyLayout}
                  onSetAspectRatio={(ar: StudioAspectRatio) =>
                    setStudioComp((prev) => ({ ...prev, aspect_ratio: ar }))
                  }
                  onUpdateBackground={(patch: Partial<StudioBackground>) =>
                    setStudioComp((prev) => ({
                      ...prev,
                      background: { ...prev.background, ...patch },
                    }))
                  }
                  onAddVideoLayer={handleAddVideoLayer}
                  onAddImageLayer={handleAddImageLayer}
                  onAddTextLayer={handleAddTextLayer}
                  onUpdateVideoLayer={handleUpdateVideoLayer}
                  onUpdateImageLayer={handleUpdateImageLayer}
                  onUpdateTextLayer={handleUpdateTextLayer}
                  onDuplicateTarget={handleDuplicateStudioTarget}
                  onDeleteTarget={handleDeleteStudioTarget}
                  onMoveVideoLayer={handleMoveVideoLayer}
                  onToggleSourcePick={(id: string) =>
                    setSourcePickLayerId((prev) => (prev === id ? null : id))
                  }
                  onAutoDetectFace={handleAutoDetectFaceLayer}
                  onPickBgImage={handlePickBgImage}
                  onSavePreset={handleSaveStudioPreset}
                  onLoadPreset={handleLoadStudioPreset}
                  onDeletePreset={handleDeleteStudioPreset}
                  onResetDefaults={handleResetDefaults}
                  onExport={handleExportProFramedClip}
                />
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: SUBTÍTULOS ALFA (STANDALONE SRT EDITOR — PERSISTENT ACROSS TABS)    */}
          {/* ========================================================================= */}
          {(enabledModules.subtitles_studio || standaloneAlphaExporting) &&
            (hasOpenedSubtitlesStudio || activeTab === "subtitles_studio" || standaloneAlphaExporting) && (
              <div style={{ display: activeTab === "subtitles_studio" ? "block" : "none" }}>
                <Suspense fallback={null}>
                  <AiSubtitleModal
                    standalone
                    isOpen={true}
                    videoPath=""
                    startSeconds={0}
                    endSeconds={0}
                    showToast={showToast}
                    onAlphaExportStateChange={setStandaloneAlphaExporting}
                  />
                </Suspense>
              </div>
            )}

          {/* ========================================================================= */}
          {/* TAB: BATCH GRABBER                                                        */}
          {/* ========================================================================= */}
          {activeTab === "batch" && (
            <Suspense fallback={null}>
              <BatchTab
                batchItems={batchItems}
                batchSelected={batchSelected}
                setBatchSelected={setBatchSelected}
                handleBatchDownloadSelected={handleBatchDownloadSelected}
                batchChannel={batchChannel}
                setBatchChannel={setBatchChannel}
                batchPlatform={batchPlatform}
                setBatchPlatform={setBatchPlatform}
                batchType={batchType}
                setBatchType={setBatchType}
                batchTimeRange={batchTimeRange}
                setBatchTimeRange={setBatchTimeRange}
                batchMinViews={batchMinViews}
                setBatchMinViews={setBatchMinViews}
                batchLoading={batchLoading}
                handleBatchSearch={handleBatchSearch}
                batchMessage={batchMessage}
                batchOutputDir={batchOutputDir}
                setBatchOutputDir={setBatchOutputDir}
                config={config}
                openBatchPreview={openBatchPreview}
                showToast={showToast}
              />
            </Suspense>
          )}



          {/* ========================================================================= */}
          {/* TAB: COMPRESSOR (SEQUENTIAL WEIGHT REDUCTION QUEUE)                       */}
          {/* ========================================================================= */}
          {activeTab === "compressor" && (
            <CompressorTab
              jobs={compressQueue}
              isRunning={isCompressQueueRunning}
              isPaused={isCompressPaused}
              pauseAfterCurrent={pauseAfterCurrent}
              outputDir={compressQueueOutputDir}
              onCompleteAction={compressQueueOnComplete}
              lowPriority={compressLowPriority}
              outputNameTemplate={compressOutputNameTemplate}
              defaultCodec={config?.video_codec_preference === "h264" ? "h264" : "hevc"}
              customPresets={compressCustomPresets}
              onAddFiles={handleAddLocalVideosToCompressQueue}
              onAddPaths={handleAddPathsToCompressQueue}
              onConfigureJob={(job) => {
                setEditingCompressJobId(job.id);
                setCompressModalItem({ title: job.title, file_path: job.filePath });
              }}
              onQuickPresetChange={(jobId, preset) => {
                setCompressQueue((prev) =>
                  prev.map((j) =>
                    j.id === jobId
                      ? { ...j, request: buildQuickCompressRequest(preset, j.durationSeconds), configured: true }
                      : j
                  )
                );
              }}
              onApplyBuiltInPresetToAll={(preset) => {
                setCompressQueue((prev) =>
                  prev.map((j) =>
                    j.status === "pending"
                      ? { ...j, request: buildQuickCompressRequest(preset, j.durationSeconds), configured: true }
                      : j
                  )
                );
                showToast("Perfil Aplicado", "Se aplicó el perfil seleccionado a todos los vídeos pendientes.", "success");
              }}
              onApplyConfigToAll={(sourceJob) => {
                setCompressQueue((prev) =>
          prev.map((j) =>
                    j.status === "pending"
                      ? { ...j, request: { ...sourceJob.request, options: sourceJob.request.options ? { ...sourceJob.request.options } : undefined }, configured: true }
                      : j
                  )
                );
                showToast("Configuración Aplicada", `Se copió "${sourceJob.request.label}" a todos los pendientes.`, "success");
              }}
              onSavePresetFromJob={(job, name) => {
                const newPreset: CompressCustomPreset = {
                  id: `cp_${Date.now()}`,
                  name,
                  request: { ...job.request, options: job.request.options ? { ...job.request.options } : undefined },
                };
                setCompressCustomPresets((prev) => [...prev, newPreset]);
                showToast("Preset Guardado", `"${name}" guardado para reutilizar.`, "success");
              }}
              onApplyCustomPresetToAll={(preset) => {
                setCompressQueue((prev) =>
          prev.map((j) =>
                    j.status === "pending"
                      ? { ...j, request: { ...preset.request, options: preset.request.options ? { ...preset.request.options } : undefined }, configured: true }
                      : j
                  )
                );
                showToast("Preset Aplicado", `"${preset.name}" aplicado a todos los pendientes.`, "success");
              }}
              onDeleteCustomPreset={(presetId) => {
                setCompressCustomPresets((prev) => prev.filter((p) => p.id !== presetId));
              }}
              onMoveJob={(jobId, dir) => {
                setCompressQueue((prev) => {
                  const idx = prev.findIndex((j) => j.id === jobId);
                  if (idx < 0) return prev;
                  const targetIdx = idx + dir;
                  if (targetIdx < 0 || targetIdx >= prev.length) return prev;
                  const next = [...prev];
                  const [moved] = next.splice(idx, 1);
                  next.splice(targetIdx, 0, moved);
                  return next;
                });
              }}
              onRemoveJob={(jobId) => {
                const target = compressQueue.find((j) => j.id === jobId);
                if (target?.status === "compressing" || target?.status === "paused") {
                  invoke("cancel_download", { id: jobId }).catch(console.warn);
                } else {
                  setCompressQueue((prev) => prev.filter((j) => j.id !== jobId));
                }
              }}
              onStartQueue={handleStartCompressQueue}
              onPauseNow={handlePauseCompressNow}
              onResumeQueue={handleResumeCompressQueue}
              onTogglePauseAfterCurrent={() => setPauseAfterCurrent((v) => !v)}
              onStopQueue={handleStopCompressQueue}
              onClearFinished={() => {
                setCompressQueue((prev) => prev.filter((j) => j.status === "pending" || j.status === "compressing" || j.status === "paused"));
              }}
              onSetOutputDir={setCompressQueueOutputDir}
              onSetOnCompleteAction={setCompressQueueOnComplete}
              onSetLowPriority={setCompressLowPriority}
              onSetOutputNameTemplate={setCompressOutputNameTemplate}
              onOpenOutputFile={(path) => {
                invoke("open_media_file", { path }).catch((err) =>
                  showToast("Error", `No se pudo abrir el vídeo: ${err}`, "error")
                );
              }}
              onShowInFolder={(path) => {
                invoke("open_in_file_manager", { path }).catch((err) =>
                  showToast("Error", `No se pudo abrir la carpeta: ${err}`, "error")
                );
              }}
            />
          )}

          {/* ========================================================================= */}
          {/* TAB: QUEUE & MEDIA LIBRARY                                                */}
          {/* ========================================================================= */}
          {activeTab === "queue" && (
            <QueueTab
              downloads={downloads}
              setDownloads={setDownloads}
              queueFilterStatus={queueFilterStatus}
              setQueueFilterStatus={setQueueFilterStatus}
              queueFilterType={queueFilterType}
              setQueueFilterType={setQueueFilterType}
              queueViewMode={queueViewMode}
              setQueueViewMode={setQueueViewMode}
              autoSendToCompressor={autoSendToCompressor}
              setAutoSendToCompressor={setAutoSendToCompressor}
              scanningOrphans={scanningOrphans}
              orphanCaptures={orphanCaptures}
              orphanBannerDismissed={orphanBannerDismissed}
              setOrphanBannerDismissed={setOrphanBannerDismissed}
              refreshOrphanCaptures={refreshOrphanCaptures}
              handleRescueOrphan={handleRescueOrphan}
              handleDeleteOrphan={handleDeleteOrphan}
              onQueueComplete={onQueueComplete}
              setOnQueueComplete={setOnQueueComplete}
              config={config}
              configRef={configRef}
              setConfig={setConfig}
              speedDrafts={speedDrafts}
              setSpeedDrafts={setSpeedDrafts}
              handleUpdateDownloadSpeed={handleUpdateDownloadSpeed}
              setPreviewModalMedia={setPreviewModalMedia}
              openRowMenuKey={openRowMenuKey}
              setOpenRowMenuKey={setOpenRowMenuKey}
              handleConvertLibraryVideo={handleConvertLibraryVideo}
              enqueueCompressItem={enqueueCompressItem}
              setActiveTab={setActiveTab}
              openBrowserUrl={openBrowserUrl}
              liveTick={liveTick}
              libraryTargetFormat={libraryTargetFormat}
              setLibraryTargetFormat={setLibraryTargetFormat}
              libraryStableSync={libraryStableSync}
              setLibraryStableSync={setLibraryStableSync}
              handlePickAndConvertExternalVideos={handlePickAndConvertExternalVideos}
              librarySearch={librarySearch}
              setLibrarySearch={setLibrarySearch}
              selectedLibraryPaths={selectedLibraryPaths}
              setSelectedLibraryPaths={setSelectedLibraryPaths}
              librarySort={librarySort}
              setLibrarySort={setLibrarySort}
              savedFilesThumbnails={savedFilesThumbnails}
              setContextMenu={setContextMenu}
              loadVideoFromPath={loadVideoFromPath}
              showToast={showToast}
              enabledModules={enabledModules}
            />
          )}

          {/* ========================================================================= */}
          {/* TAB: SETTINGS & ENGINES                                                   */}
          {/* ========================================================================= */}
          {activeTab === "settings" && config && (
            <SettingsTab
              config={config}
              configRef={configRef}
              setConfig={setConfig}
              settingsSubTab={settingsSubTab}
              setSettingsSubTab={setSettingsSubTab}
              settingsSearch={settingsSearch}
              setSettingsSearch={setSettingsSearch}
              themeMode={themeMode}
              setThemeMode={setThemeMode}
              accentTheme={accentTheme}
              setAccentTheme={setAccentTheme}
              onQueueComplete={onQueueComplete}
              setOnQueueComplete={setOnQueueComplete}
              speedLimitMbps={speedLimitMbps}
              handleUpdateGlobalSpeedLimit={handleUpdateGlobalSpeedLimit}
              hasActiveDownloads={Object.values(downloads).some((d) => !d.is_finished)}
              hasDaemonRecording={hasDaemonRecording}
              customToken={customToken}
              setCustomToken={setCustomToken}
              loginMessage={loginMessage}
              setLoginMessage={setLoginMessage}
              handleInternalLogin={handleInternalLogin}
              handleBrowserLogin={handleBrowserLogin}
              setDaemonTargets={setDaemonTargets}
              availableUpdate={availableUpdate}
              updateCheckState={updateCheckState}
              updateMessage={updateMessage}
              updateProgressPct={updateProgressPct}
              handleCheckForUpdates={handleCheckForUpdates}
              handleInstallUpdate={handleInstallUpdate}
              openBrowserUrl={openBrowserUrl}
              updateNotificationSetting={updateNotificationSetting}
              sendWinNotification={sendWinNotification}
              studioShortcuts={studioShortcuts}
              ffmpegPath={ffmpegPath}
              currentTemplate={currentTemplate}
              setCurrentTemplate={setCurrentTemplate}
              updatePreview={updatePreview}
              previewFilename={previewFilename}
              gpuEncoderName={gpuEncoderName}
              postDownloadScript={postDownloadScript}
              setPostDownloadScript={setPostDownloadScript}
              updatingYtdlp={updatingYtdlp}
              setUpdatingYtdlp={setUpdatingYtdlp}
              ytdlAutoUpdate={ytdlAutoUpdate}
              setYtdlAutoUpdate={setYtdlAutoUpdate}
              ytdlCustomPath={ytdlCustomPath}
              setYtdlCustomPath={setYtdlCustomPath}
              ytdlMaxConcurrent={ytdlMaxConcurrent}
              setYtdlMaxConcurrent={setYtdlMaxConcurrent}
              ytdlDefaultQuality={ytdlDefaultQuality}
              setYtdlDefaultQuality={setYtdlDefaultQuality}
              ytdlDefaultAudio={ytdlDefaultAudio}
              setYtdlDefaultAudio={setYtdlDefaultAudio}
              ytdlEmbedMetadata={ytdlEmbedMetadata}
              setYtdlEmbedMetadata={setYtdlEmbedMetadata}
              ytdlEmbedChapters={ytdlEmbedChapters}
              setYtdlEmbedChapters={setYtdlEmbedChapters}
              ytdlDownloadSubs={ytdlDownloadSubs}
              setYtdlDownloadSubs={setYtdlDownloadSubs}
              ytdlSubsLangs={ytdlSubsLangs}
              setYtdlSubsLangs={setYtdlSubsLangs}
              ytdlEmbedSubs={ytdlEmbedSubs}
              setYtdlEmbedSubs={setYtdlEmbedSubs}
              ytdlSponsorBlock={ytdlSponsorBlock}
              setYtdlSponsorBlock={setYtdlSponsorBlock}
              showToast={showToast}
            />
          )}
          </Suspense>
        </div>
      </main>
      </div>

      <Suspense fallback={null}>
      {/* ========================================================================= */}
      {/* ADVANCED VOD / STREAM DOWNLOAD MODAL                                      */}
      {/* ========================================================================= */}
      <DownloadModal
        downloadModal={downloadModal}
        setDownloadModal={setDownloadModal}
        config={config}
        setConfig={setConfig}
        onConfirm={handleModalConfirmDownload}
        showToast={showToast}
      />

      {/* ========================================================================= */}
      {/* ADVANCED WEB DOWNLOAD MODAL */}
      <WebDownloadModal
        isOpen={webModalOpen}
        webItem={webItem}
        webDownloadDir={webDownloadDir}
        setWebDownloadDir={setWebDownloadDir}
        config={config}
        onSaveWebDownloadDir={(dir) => {
          if (config) {
            const newCfg = { ...config, web_download_dir: dir };
            setConfig(newCfg);
            invoke("save_config", { config: newCfg }).catch(console.warn);
          }
        }}
        webModalFileName={webModalFileName}
        setWebModalFileName={setWebModalFileName}
        webModalFormat={webModalFormat}
        setWebModalFormat={setWebModalFormat}
        webModalIsAudio={webModalIsAudio}
        setWebModalIsAudio={setWebModalIsAudio}
        webModalAudioFormat={webModalAudioFormat}
        setWebModalAudioFormat={setWebModalAudioFormat}
        webModalSubtitles={webModalSubtitles}
        setWebModalSubtitles={setWebModalSubtitles}
        webModalSubtitleLangs={webModalSubtitleLangs}
        setWebModalSubtitleLangs={setWebModalSubtitleLangs}
        webModalEmbedSubs={webModalEmbedSubs}
        setWebModalEmbedSubs={setWebModalEmbedSubs}
        webModalDownloadThumb={webModalDownloadThumb}
        setWebModalDownloadThumb={setWebModalDownloadThumb}
        webModalEmbedThumb={webModalEmbedThumb}
        setWebModalEmbedThumb={setWebModalEmbedThumb}
        webModalCookies={webModalCookies}
        setWebModalCookies={setWebModalCookies}
        webModalCookiesFile={webModalCookiesFile}
        setWebModalCookiesFile={setWebModalCookiesFile}
        webModalEmbedMetadata={webModalEmbedMetadata}
        setWebModalEmbedMetadata={setWebModalEmbedMetadata}
        webModalEmbedChapters={webModalEmbedChapters}
        setWebModalEmbedChapters={setWebModalEmbedChapters}
        webModalSponsorblock={webModalSponsorblock}
        setWebModalSponsorblock={setWebModalSponsorblock}
        onClose={() => setWebModalOpen(false)}
        onConfirm={handleConfirmWebDownloadAdvanced}
        showToast={showToast}
      />
      </Suspense>

      {/* Custom Context Menu on Saved Items */}
      <ContextMenu
        contextMenu={contextMenu}
        onClose={() => setContextMenu(null)}
        onEditInStudio={(path) => {
          setActiveTab("clip_studio");
          loadVideoFromPath(path);
        }}
        onConvertVideo={handleConvertLibraryVideo}
        onCompressVideo={handleCompressLibraryVideo}
        onOpenCustomCompress={(item) => {
          setEditingCompressJobId(null);
          setCompressModalItem(item);
        }}
        onAddToCompressQueue={(item) => {
          enqueueCompressItem(item);
        }}
        onShowToast={showToast}
      />

      <Suspense fallback={null}>
        <CompressModal
          item={compressModalItem}
          defaultCodec={config?.video_codec_preference === "hevc" ? "hevc" : "h264"}
          initialRequest={
            editingCompressJobId
              ? compressQueue.find((j) => j.id === editingCompressJobId)?.request || null
              : null
          }
          queueEditMode={Boolean(editingCompressJobId)}
          defaultLowPriority={compressLowPriority}
          onClose={() => {
            setCompressModalItem(null);
            setEditingCompressJobId(null);
          }}
          onStartCompress={handleCompressLibraryVideo}
          onAddToQueue={(item, req, analysis) => {
            if (editingCompressJobId) {
              setCompressQueue((prev) =>
        prev.map((j) =>
                  j.id === editingCompressJobId
                    ? {
                        ...j,
                        request: req,
                        configured: true,
                        originalBytes: analysis.file_size_bytes,
                        durationSeconds: analysis.duration_seconds,
                        resolution: `${analysis.width}×${analysis.height}`,
                      }
                    : j
                )
              );
              showToast("Configuración Guardada", `"${item.title || "Vídeo"}" actualizado en la cola.`, "success");
            } else {
              enqueueCompressItem(item, req, analysis);
            }
          }}
        />

        {/* Statistics Insights Modal */}
        <StatsModal
          isOpen={isStatsModalOpen}
          appStats={appStats}
          onClose={() => setIsStatsModalOpen(false)}
        />
      </Suspense>

      {/* Dedicated AI Subtitles (Whisper) Modal */}
      {isAiSubModalOpen && (
        <Suspense fallback={null}>
          <AiSubtitleModal
            isOpen={isAiSubModalOpen}
            onClose={() => setIsAiSubModalOpen(false)}
            videoPath={clipInput || ""}
            startSeconds={clipStart}
            endSeconds={clipEnd}
            currentTime={currentTimeSec}
            videoFrameUrl={videoModalSnapshot}
            videoFps={videoMeta?.fps || 60}
            initialConfig={activeSubConfig}
            initialPhrases={aiSubsPhrases}
            onSeekVideo={(sec) => {
              if (videoPlayerRef.current) {
                videoPlayerRef.current.currentTime = sec;
              }
            }}
            onApplySubtitles={(newAssPath, newSrtPath, newPhrases, config) => {
              setAiSubsAssPath(newAssPath);
              setAiSubsSrtPath(newSrtPath);
              setAiSubsPhrases(newPhrases);
              setActiveSubConfig(config);
              if (newPhrases.length > 0) {
                setSubtitleText(newPhrases[0].text);
              }
              if (config.preset in PRESET_STYLES) {
                setSubtitleStyle(config.preset as any);
              }
              setSubtitleY(Math.round(1920 * config.positionY));
            }}
            showToast={showToast}
          />
        </Suspense>
      )}

      {/* Unified In-App Native Media Player (Modal + Theater + Draggable Mini-Player) */}
      <Suspense fallback={null}>
        <NativePlayerModal
          player={nativePlayer}
          downloadDir={config?.download_dir}
          showToast={showToast}
          onClose={() => setNativePlayer(null)}
          onToggleMode={() =>
            setNativePlayer((prev) =>
      prev ? { ...prev, mode: prev.mode === "mini" ? "modal" : "mini" } : null
            )
          }
          onToggleTheater={() =>
            setNativePlayer((prev) =>
      prev ? { ...prev, mode: prev.mode === "theater" ? "modal" : "theater" } : null
            )
          }
          onSelectQuality={(url) =>
            setNativePlayer((prev) =>
      prev ? { ...prev, error: null, selectedQualityUrl: url } : null
            )
          }
          onNavigate={(entry, idx) =>
            openNativePlayer(entry, nativePlayer?.items, idx, { mode: nativePlayer?.mode || "modal" })
          }
          onOpenBrowserUrl={openBrowserUrl}
          onOpenFullVod={(clipEntry) => {
            const raw = clipEntry.rawItem || {};
            const vodId = clipEntry.vodId || raw.vod_id;
            if (!vodId) return;
            const offsetSecs = Math.max(
              0,
              Math.round(Number(clipEntry.vodOffsetSeconds ?? raw.vod_offset_seconds ?? 0) || 0)
            );
            const plat = clipEntry.platform === "kick" ? "kick" : "twitch";
            const chLogin = raw.channelLogin || raw.channel_slug || raw.login || channel?.login || "";
            const h = Math.floor(offsetSecs / 3600);
            const m = Math.floor((offsetSecs % 3600) / 60);
            const s = offsetSecs % 60;
            const twitchTs = `${h}h${m}m${s}s`;
            const browserUrl =
              plat === "twitch"
                ? `https://www.twitch.tv/videos/${vodId}?t=${twitchTs}`
                : chLogin
                  ? `https://kick.com/${chLogin}/videos/${vodId}?t=${offsetSecs}`
                  : `https://kick.com/video/${vodId}`;

            openNativePlayer(
              {
                kind: "vod",
                id: String(vodId),
                title: `VOD completo • ${clipEntry.title}`,
                subtitle: `${clipEntry.subtitle || chLogin} • desde ${h > 0 ? `${h}:` : ""}${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`,
                platform: plat,
                thumbnailUrl: clipEntry.thumbnailUrl,
                browserUrl,
                returnToClip: {
                  entry: clipEntry,
                  items: nativePlayer?.items,
                  index: nativePlayer?.index,
                },
                rawItem: {
                  ...raw,
                  id: String(vodId),
                  title: `VOD completo • ${clipEntry.title}`,
                  channelLogin: chLogin,
                  channelDisplayName: raw.channelDisplayName || channel?.display_name || chLogin,
                },
              },
              undefined,
              undefined,
              {
                mode: nativePlayer?.mode || "modal",
                initialTimeSeconds: offsetSecs,
              }
            );
          }}
          onReturnToClip={() => {
            const ret = nativePlayer?.entry.returnToClip;
            if (!ret) return;
            openNativePlayer(ret.entry, ret.items, ret.index, {
              mode: nativePlayer?.mode || "modal",
            });
          }}
          onDownload={(entry) => {
            if (entry.kind === "web" && entry.rawItem) {
              setNativePlayer(null);
              setWebModalFileName(entry.rawItem.title || entry.title);
              setWebModalOpen(true);
              return;
            }
            const raw = entry.rawItem || {};
            const plat = (entry.platform === "kick" ? "kick" : "twitch") as "twitch" | "kick";
            openAdvancedModalForContent({
              type: entry.kind === "stream" ? "stream" : entry.kind === "vod" ? "vod" : "clip",
              id: entry.kind === "stream" ? `live_${entry.id}` : entry.id,
              title: entry.title,
              thumbnailUrl: entry.thumbnailUrl || "",
              durationSeconds: raw.duration_seconds || 0,
              createdAt: raw.created_at || new Date().toLocaleString(),
              gameName: raw.game_name || raw.category,
              sourceM3u8: raw.source_m3u8,
              directClipUrl: raw.clip_url,
              channelLogin: raw.channelLogin || raw.login || raw.name || entry.id,
              channelDisplayName: raw.channelDisplayName || raw.display_name || entry.id,
      platform: plat,
            });
          }}
          onDownloadRange={(entry, startSec, endSec) => {
            const raw = entry.rawItem || {};
            const plat = (entry.platform === "kick" ? "kick" : "twitch") as "twitch" | "kick";
            openAdvancedModalForContent({
              type: entry.kind === "stream" ? "stream" : entry.kind === "vod" ? "vod" : "clip",
              id: entry.kind === "stream" ? `live_${entry.id}` : entry.id,
              title: entry.title,
              thumbnailUrl: entry.thumbnailUrl || "",
              durationSeconds: raw.duration_seconds || 0,
              createdAt: raw.created_at || new Date().toLocaleString(),
              gameName: raw.game_name || raw.category,
              sourceM3u8: raw.source_m3u8,
              directClipUrl: raw.clip_url,
              channelLogin: raw.channelLogin || raw.login || raw.name || entry.id,
              channelDisplayName: raw.channelDisplayName || raw.display_name || entry.id,
              platform: plat,
              initialCropStart: startSec,
              initialCropEnd: endSec,
            });
          }}
          onEditInStudio={
            enabledModules.clip_studio
              ? async (path, range) => {
                  setActiveTab("clip_studio");
                  await loadVideoFromPath(path);
                  if (range && range.end > range.start) {
                    setClipStart(range.start);
                    setClipEnd(range.end);
                    setClipSegments([{ id: "seg_0", start: range.start, end: range.end }]);
                  }
                }
              : undefined
          }
        />

        {multiViewTiles.length > 0 && (
          <MultiViewModal
            tiles={multiViewTiles}
            maxTiles={multiViewMaxTiles}
            liveChannels={savedStatusList}
            onAddChannel={(c) => void handleAddToMultiView(c)}
            onClose={() => setMultiViewTiles([])}
            onRemoveTile={(id) => setMultiViewTiles((prev) => prev.filter((t) => t.id !== id))}
            onOpenInSinglePlayer={(tile) => {
              setMultiViewTiles([]);
              void openNativePlayer(tile.entry, undefined, undefined, {
                initialQualities: tile.qualities,
              });
            }}
          />
        )}

        {/* Batch Pre-Download Video Preview Modal */}
        <BatchPreviewModal
          batchPreview={batchPreview}
          batchItems={batchItems}
          batchSelected={batchSelected}
          onClose={() => setBatchPreview(null)}
          onSelectQuality={(url) =>
            setBatchPreview((prev) => (prev ? { ...prev, error: null, selectedQualityUrl: url } : null))
          }
          onError={(msg) =>
            setBatchPreview((prev) => (prev ? { ...prev, error: msg } : null))
          }
          onNavigate={openBatchPreview}
          onToggleSelected={(id) => {
            setBatchSelected((prev) => {
              const next = new Set(prev);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            });
          }}
          onOpenBrowserUrl={openBrowserUrl}
          onDownloadItem={(item) => enqueueBatchItems([item])}
        />
      </Suspense>

      {/* In-App Confirmation Dialog (replaces blocking window.confirm) */}
      {confirmDialog && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 100010 }}
          onClick={() => {
            confirmDialog.resolve(false);
            setConfirmDialog(null);
          }}
        >
          <div
            className="modal-dialog"
            style={{ maxWidth: "460px" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <span>⚠️ {confirmDialog.title}</span>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => {
                  confirmDialog.resolve(false);
                  setConfirmDialog(null);
                }}
              >
                ✕
              </button>
            </div>
            <div className="modal-body" style={{ fontSize: "13px", lineHeight: 1.5, color: "var(--text-main)" }}>
              {confirmDialog.message}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="download-action-btn"
                onClick={() => {
                  confirmDialog.resolve(true);
                  setConfirmDialog(null);
                }}
              >
                {confirmDialog.confirmLabel || "Continuar"}
              </button>
              <button
                type="button"
                className="btn-cancel"
                onClick={() => {
                  confirmDialog.resolve(false);
                  setConfirmDialog(null);
                }}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Daemon Watch Rule Modal */}
      <Suspense fallback={null}>
        <DaemonEditModal
          rule={editingDaemonRule}
          defaultPlaceholder={config?.stream_download_dir || config?.download_dir || "Carpeta predeterminada"}
          defaultTemplate={config?.filename_template || "[{channel}] {date} - {title} [{resolution}]"}
          onChange={setEditingDaemonRule}
          onSave={handleSaveDaemonRuleEdit}
          onClose={() => setEditingDaemonRule(null)}
        />
      </Suspense>

      {/* Command Palette (Ctrl+K) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        items={
          [
            { id: "nav-discover", label: "Inicio — Twitch & Kick", hint: "Analizar canales, VODs, clips y directos", icon: "🔍", group: "Navegación", keywords: "inicio twitch kick vivo", onSelect: () => setActiveTab("discover") },
            ...(enabledModules.web_downloader
              ? [{ id: "nav-web", label: "Descarga Web & Redes", hint: "YouTube, Instagram, TikTok, X, .m3u8", icon: "🌐", group: "Navegación", keywords: "web redes m3u8 youtube", onSelect: () => setActiveTab("web_downloader") }]
              : []),
            ...(enabledModules.batch_downloader
              ? [{ id: "nav-batch", label: "Descarga por Lotes", hint: "Cola masiva desde enlaces o canal", icon: "📦", group: "Navegación", keywords: "lotes batch masiva", onSelect: () => setActiveTab("batch") }]
              : []),
            ...(enabledModules.radar_24_7
              ? [
                  { id: "nav-saved", label: "Canales Seguidos", hint: "Estado en vivo rápido de favoritos", icon: "⭐", group: "Canales", keywords: "favoritos seguidos", onSelect: () => setActiveTab("saved") },
                  { id: "nav-daemon", label: "Grabación 24/7 (Daemon)", hint: "Radar automático y descarga DVR/M3U8", icon: "⏰", group: "Canales", keywords: "daemon 24/7 auto grabar", onSelect: () => setActiveTab("daemon") },
                ]
              : []),
            ...(enabledModules.clip_studio
              ? [{ id: "nav-studio", label: "Estudio de Clips 9:16", hint: "Editor Pro vertical, recortes y efectos", icon: "✂️", group: "Estudio Pro", keywords: "clips editor vertical 9:16", onSelect: () => setActiveTab("clip_studio") }]
              : []),
            ...(enabledModules.subtitles_studio
              ? [{ id: "nav-subs", label: "Subtítulos Alfa (SRT)", hint: "Render transparente ProRes 4444 y Whisper", icon: "💬", group: "Estudio Pro", keywords: "subtitulos srt whisper alfa", onSelect: () => setActiveTab("subtitles_studio") }]
              : []),
            { id: "nav-queue", label: "Descargas & Cola", hint: "Progreso en tiempo real e historial", icon: "📥", group: "Cola & Compresor", keywords: "descargas cola historial", onSelect: () => setActiveTab("queue") },
            ...(enabledModules.compressor
              ? [{ id: "nav-comp", label: "Compresor de Vídeo", hint: "Reducir peso en cola secuencial", icon: "🗜️", group: "Cola & Compresor", keywords: "comprimir peso hevc h264", onSelect: () => setActiveTab("compressor") }]
              : []),
            { id: "nav-settings", label: "Ajustes & Motores", hint: "Temas, módulos, bandeja, ads globales y FFmpeg", icon: "⚙️", group: "Sistema", keywords: "ajustes configuracion tema ads modulos", onSelect: () => setActiveTab("settings") },
            { id: "act-tray", label: "Minimizar a la bandeja del sistema", hint: "Mantiene descargas y Daemon activos", icon: "🗕", group: "Acciones rápidas", keywords: "bandeja tray minimizar", onSelect: () => invoke("hide_to_tray").catch(console.warn) },
            { id: "act-search", label: isSearchStripOpen ? "Ocultar barra de búsqueda" : "Mostrar barra de búsqueda / URL", hint: "Buscar", icon: "🔍", group: "Acciones rápidas", keywords: "buscar url pegar", onSelect: () => setIsSearchStripOpen((p) => !p) },
          ] as CommandPaletteItem[]
        }
        onSubmitUrlOrQuery={(raw) => {
          const text = raw.trim();
          if (!text) return;
          const lower = text.toLowerCase();
          if (lower.includes("kick.com/")) {
            setPlatform("kick");
            setActiveTab("discover");
            handleSearch(text, "kick");
          } else if (
            /^https?:\/\//i.test(text) &&
            !lower.includes("twitch.tv/")
          ) {
            setPlatform("web");
            setActiveTab("web_downloader");
            handleExtractWebMedia(text);
          } else {
            setPlatform("twitch");
            setActiveTab("discover");
            handleSearch(text, "twitch");
          }
        }}
      />

      {/* Sleek Bottom Status Bar */}
      <footer className="app-status-bar" aria-label="Estado global">
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
          {(() => {
            const activeRecs = Object.keys(daemonProgressMap).length;
            const activeDl = Object.values(downloads).filter((d) => !d.is_finished).length;
            const activeComp = compressQueue.filter((j) => j.status === "compressing").length;
            const pendingComp = compressQueue.filter((j) => j.status === "pending").length;
            return (
              <>
                <button
                  type="button"
                  className="app-status-pill"
                  onClick={() => setActiveTab("daemon")}
                  title="Ir a Radar 24/7"
                >
                  {activeRecs > 0 ? <span className="live-pulse-dot" /> : <span>📡</span>}
                  <span>{activeRecs > 0 ? `Grabando: ${activeRecs}` : "Radar en espera"}</span>
                </button>
                <button
                  type="button"
                  className="app-status-pill"
                  onClick={() => setActiveTab("compressor")}
                  title="Ir al Compresor"
                >
                  <span>🗜️</span>
                  <span>
                    {activeComp > 0
                      ? `Comprimiendo${pendingComp > 0 ? ` (+${pendingComp} en cola)` : ""}`
                      : pendingComp > 0
                      ? `Cola compresor: ${pendingComp}`
                      : "Compresor libre"}
                  </span>
                </button>
                {activeDl > 0 && (
                  <button
                    type="button"
                    className="app-status-pill"
                    onClick={() => setActiveTab("queue")}
                    title="Ir a Actividad"
                  >
                    <span>⬇️</span>
                    <span>Descargando: {activeDl}</span>
                  </button>
                )}
              </>
            );
          })()}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexShrink: 0 }}>
          <button
            type="button"
            className="app-status-pill"
            onClick={() => setIsCommandPaletteOpen(true)}
            title="Abrir Paleta de Comandos (Ctrl+K)"
          >
            <span>⌘ Ctrl+K</span>
          </button>
          <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>
            TwikHub v1.0.29
          </span>
        </div>
      </footer>

      {/* Toast Notifications */}
      <ToastContainer
        toasts={toasts}
        onDismiss={dismissToast}
      />
    </div>
  );
}
