export const formatSeconds = (sec: number): string => {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}:${m < 10 ? "0" : ""}${m}:${s < 10 ? "0" : ""}${s}`;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
};

export const formatFullDuration = (sec?: number): string => {
  if (!sec || isNaN(sec) || sec < 0) return "00:00:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
};

export const formatBytes = (bytes: number): string => {
  if (!bytes || bytes <= 0) return "0.00 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
};

export const getFormatFileExt = (fmt?: string): "mp4" | "mov" | "mkv" | "ts" => {
  if (fmt === "mov" || fmt === "mov_pcm" || fmt === "mov_pcm24") return "mov";
  if (fmt === "mkv") return "mkv";
  if (fmt === "ts") return "ts";
  return "mp4";
};

export const formatOutputLabel = (fmt?: string): string => {
  if (fmt === "mov_pcm24") return "MOV PCM 24-bit (Legado)";
  if (fmt === "mov_pcm") return "MOV PCM 16-bit";
  if (fmt === "mov") return "MOV (Copy)";
  if (fmt === "mkv") return "MKV";
  if (fmt === "ts") return "TS";
  return "MP4";
};
