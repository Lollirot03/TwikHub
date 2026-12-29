export type OutputFormatOption = "mp4" | "mov" | "mov_pcm" | "mov_pcm24" | "mkv" | "ts";

export interface OrphanCaptureItem {
  path: string;
  file_name: string;
  target_path: string;
  target_name: string;
  size_bytes: number;
  kind: string;
}

export interface StreamQuality {
  name: string;
  resolution: string;
  fps: number;
  bandwidth: number;
  url: string;
}

import type { StudioPreset, StudioShortcutsConfig } from "./studio";

export interface ChannelInfo {
  id: string | number;
  login: string;
  display_name: string;
  description: string;
  profile_image_url: string;
  banner_image_url?: string;
  offline_banner_image?: string;
  followers_count?: number;
  is_partner?: boolean;
  is_affiliate?: boolean;
  is_verified?: boolean;
  is_live: boolean;
  title: string;
  thumbnail?: string;
  game_name?: string;
  category?: string;
  viewer_count?: number;
  viewers?: number;
  last_broadcast_title?: string;
  last_broadcast_time?: string;
  last_broadcast_game?: string;
  last_broadcast_boxart?: string;
}

export interface VodItem {
  id: string;
  title: string;
  duration_seconds: number;
  thumbnail_url: string;
  created_at: string;
  raw_date?: string;
  view_count: number;
  game_name?: string;
  source_m3u8?: string;
  is_live?: boolean;
}

export interface ClipItem {
  id: string;
  slug?: string;
  title: string;
  duration_seconds: number;
  thumbnail_url: string;
  created_at: string;
  raw_date?: string;
  view_count: number;
  curator_name?: string;
  clip_url?: string;
  vod_id?: string | null;
  vod_offset_seconds?: number | null;
}

export interface DownloadProgress {
  id: string;
  downloaded_bytes: number;
  total_bytes: number;
  downloaded_segments: number;
  total_segments: number;
  speed_mbps: number;
  percentage: number;
  status: string;
  is_finished: boolean;
  title?: string;
  thumbnail_url?: string;
  channel_name?: string;
  channel_login?: string;
  platform?: string;
  resolution?: string;
  content_type?: string;
  file_path?: string;
  created_at?: string;
  game_name?: string;
  duration_seconds?: number;
  downloaded_seconds?: number;
  total_seconds?: number;
  is_paused?: boolean;
  is_error?: boolean;
  update_track?: boolean;
  speed_limit_mbps?: number;
  added_at?: number;
  completed_at?: number;
}

export interface SavedChannelLiveStatus {
  platform: string;
  name: string;
  display_name: string;
  avatar_url: string;
  is_live: boolean;
  title: string;
  game_name: string;
  viewer_count: number;
  followers_count: number;
  live_thumbnail: string;
  banner_url: string;
  last_broadcast_title?: string;
}

export interface WatchTarget {
  id: string;
  platform: string;
  channel: string;
  enabled: boolean;
  quality: string;
  category_filter?: string;
  title_regex?: string;
  exclude_title_regex?: string;
  discord_webhook?: string;
  is_recording: boolean;
  output_dir?: string;
  ad_handling?: "global" | "skip" | "keep";
  use_filename_template?: boolean;
  filename_template?: string;
  last_checked?: string;
  last_status?: string;
  stream_title?: string;
  stream_category?: string;
  viewer_count?: number;
  thumbnail_url?: string;
  avatar_url?: string;
  output_format?: "global" | OutputFormatOption;
  stable_sync?: boolean;
  record_mode?: "live" | "dvr_from_start" | "notify_only";
  auto_organize_by_category?: boolean;
  auto_transcribe_srt?: boolean;
  auto_compress_preset?: string;
  youtube_seen_ids?: string[];
  min_duration_secs?: number;
  group_tag?: string;
}

export interface LiveM3u8DetectedEvent {
  target_id: string;
  platform: string;
  channel: string;
  title: string;
  category: string;
  detected_at: string;
  mode: string;
  master_m3u8?: string | null;
  source_m3u8?: string | null;
  dvr_master_m3u8?: string | null;
  dvr_source_m3u8?: string | null;
  dvr_vod_id?: string | null;
}

export interface LiveM3u8Links {
  platform: string;
  channel: string;
  master_m3u8?: string | null;
  source_m3u8?: string | null;
  dvr_master_m3u8?: string | null;
  dvr_source_m3u8?: string | null;
  dvr_vod_id?: string | null;
  qualities: StreamQuality[];
}

export interface WebFormat {
  format_id: string;
  resolution: string;
  ext: string;
  note: string;
  filesize_approx?: number;
}

export interface WebMediaItem {
  url: string;
  title: string;
  uploader: string;
  thumbnail_url: string;
  duration_seconds: number;
  is_gallery: boolean;
  images: string[];
  formats: WebFormat[];
  playback_url?: string | null;
}

export interface HistoryItem {
  id: string;
  title: string;
  file_path: string;
  date: string;
  duration_seconds: number;
  file_size_bytes: number;
}

export interface EnabledModulesConfig {
  web_downloader: boolean;
  batch_downloader: boolean;
  radar_24_7: boolean;
  clip_studio: boolean;
  subtitles_studio: boolean;
  compressor: boolean;
}

export interface AppConfig {
  download_dir: string;
  vod_download_dir?: string;
  clip_download_dir?: string;
  stream_download_dir?: string;
  chat_download_dir?: string;
  web_download_dir?: string;
  studio_download_dir?: string;
  ad_handling: string;
  filename_template?: string;
  unmute_vods?: boolean;
  twitch_token: string | null;
  twitch_username: string | null;
  twitch_avatar: string | null;
  default_quality: string;
  discord_webhook: string | null;
  saved_channels: Array<{ platform: string; name: string; display_name: string; avatar_url: string }>;
  history?: HistoryItem[];
  on_queue_complete?: string;
  accent_theme?: string;
  sidebar_collapsed?: boolean;
  daemon_targets?: WatchTarget[];
  post_download_script?: string;
  speed_limit_mbps?: number;
  win_notifications_enabled?: boolean;
  notify_live_streams?: boolean;
  notify_daemon_events?: boolean;
  notify_download_complete?: boolean;
  notify_studio_exports?: boolean;
  notify_errors?: boolean;
  notify_sound?: boolean;
  studio_presets?: StudioPreset[];
  studio_shortcuts?: Partial<StudioShortcutsConfig>;
  default_output_format?: OutputFormatOption;
  stable_edit_sync?: boolean;
  video_codec_preference?: "h264" | "hevc";
  compression_crf?: number;
  auto_compress_downloads?: boolean;
  close_to_tray?: boolean;
  theme_mode?: "omni_dark" | "midnight" | "light" | "solarized" | "tonho";
  clipboard_watcher?: boolean;
  use_web_account_cookies?: boolean;
  min_free_disk_gb?: number;
  enabled_modules?: EnabledModulesConfig;
}

export interface ToastItem {
  id: string;
  title: string;
  message: string;
  type: "success" | "error" | "info";
  actionLabel?: string;
  onClick?: () => void;
}

export interface DownloadModalState {
  isOpen: boolean;
  type: "stream" | "vod" | "clip";
  id: string;
  title: string;
  channelLogin: string;
  channelDisplayName: string;
  gameName: string;
  thumbnailUrl: string;
  durationSeconds: number;
  createdAt: string;
  availableQualities: StreamQuality[];
  selectedQualityUrl: string;
  selectedResolution: string;
  outputDir: string;
  filename: string;
  suggestedFilename: string;
  format: OutputFormatOption;
  stableSync: boolean;
  cropFromType: "start" | "custom";
  cropFromH: number;
  cropFromM: number;
  cropFromS: number;
  cropToType: "end" | "custom";
  cropToH: number;
  cropToM: number;
  cropToS: number;
  downloadChat: boolean;
  unmuteAudio: boolean;
  updateTrack: boolean;
  speedLimitMbS: number;
  platform?: "twitch" | "kick" | "tiktok" | "web";
}

export interface FilmstripFrame {
  timestamp: number;
  data_url: string;
}

export interface AppStats {
  total_downloads: number;
  total_bytes_downloaded: number;
  total_clips_exported: number;
  total_seconds_recorded: number;
  twitch_downloads: number;
  kick_downloads: number;
  web_downloads: number;
}
