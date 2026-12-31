import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatBytes, formatSeconds } from "../utils/formatters";

export interface VideoCompressionAnalysis {
  file_path: string;
  file_size_bytes: number;
  duration_seconds: number;
  width: number;
  height: number;
  fps: number;
  video_codec: string;
  current_bitrate_kbps: number;
  recommended_h264_min_kbps: number;
  recommended_hevc_min_kbps: number;
  max_lossless_save_h264_pct: number;
  max_lossless_save_hevc_pct: number;
  already_highly_compressed: boolean;
}

export interface CompressAdvancedOptions {
  encoder_preset?: "ultrafast" | "fast" | "medium" | "slow" | "veryslow";
  encoder_mode?: "auto" | "gpu" | "cpu";
  bit_depth?: "8bit" | "10bit";
  encoder_tune?: "none" | "film" | "animation" | "grain" | "fastdecode" | "zerolatency";
  max_height?: number | null;
  max_fps?: number | null;
  fps_mode?: "source" | "peak" | "cfr";
  scale_algorithm?: "bicubic" | "lanczos";
  crop?: string | null; // "top:bottom:left:right" or "16:9" | "9:16" | "1:1" | "4:3"
  rotate?: 0 | 90 | 180 | 270;
  flip_h?: boolean;
  flip_v?: boolean;
  sharpen?: "none" | "light" | "medium" | "strong";
  denoise_level?: "none" | "light" | "medium" | "strong";
  deinterlace_mode?: "none" | "decomb" | "yadif";
  force_bt709?: boolean;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  audio_mode?:
    | "aac_auto"
    | "copy"
    | "aac_320"
    | "aac_256"
    | "aac_192"
    | "aac_128"
    | "aac_96"
    | "opus_128"
    | "opus_96"
    | "opus_64"
    | "ac3_384"
    | "flac"
    | "none";
  audio_channels?: "original" | "stereo" | "mono";
  container?: "mp4" | "mkv" | "webm";
  subtitle_path?: string | null;
  subtitle_mode?: "none" | "burn" | "embed";
  denoise?: boolean;
  deinterlace?: boolean;
  strip_metadata?: boolean;
  keep_chapters?: boolean;
  low_priority?: boolean;
  preview_start_sec?: number | null;
  trim_start?: number | null;
  trim_end?: number | null;
  replace_original?: boolean;
  normalize_lufs?: number | null;
}

export interface SmartCompressProgress {
  job_id: string;
  step: number;
  total_steps: number;
  percent: number;
  stage: string;
}

export interface SmartCompress2GbPlan {
  analysis: VideoCompressionAnalysis;
  codec: "h264" | "hevc" | "av1";
  bit_depth: "8bit" | "10bit";
  target_mb: number;
  target_bitrate_kbps: number;
  max_height: number | null;
  max_fps: number | null;
  audio_mode: string;
  complexity_factor: number;
  complexity_label: string;
  samples_analyzed: number;
  kept_original_res_fps: boolean;
  fallback_reason: string | null;
  quality_zone: "green" | "yellow" | "red";
  summary_label: string;
}

export interface CustomCompressRequest {
  mode: "quality" | "target_mb";
  codec: "h264" | "hevc" | "av1";
  crf?: number;
  targetMb?: number;
  label: string;
  smart2gb?: boolean;
  options?: CompressAdvancedOptions;
}

interface CompressPreviewResult {
  sample_path: string;
  sample_bytes: number;
  sample_duration: number;
  estimated_total_bytes: number;
  encoder_used: string;
  original_sample_path?: string;
  original_sample_bytes?: number;
}

interface CompressModalProps {
  item: { title?: string; file_path: string } | null;
  defaultCodec?: "h264" | "hevc" | "av1";
  initialRequest?: CustomCompressRequest | null;
  queueEditMode?: boolean;
  defaultLowPriority?: boolean;
  onClose: () => void;
  onStartCompress: (item: { title?: string; file_path: string }, req: CustomCompressRequest) => void;
  onAddToQueue?: (
    item: { title?: string; file_path: string },
    req: CustomCompressRequest,
    analysis: VideoCompressionAnalysis
  ) => void;
}

type ModalTab = "video" | "filters" | "audio" | "preview";

export function CompressModal({
  item,
  defaultCodec = "hevc",
  initialRequest = null,
  queueEditMode = false,
  defaultLowPriority = true,
  onClose,
  onStartCompress,
  onAddToQueue,
}: CompressModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>("video");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<VideoCompressionAnalysis | null>(null);
  const [smartLoading, setSmartLoading] = useState(false);
  const [smartProgress, setSmartProgress] = useState<SmartCompressProgress | null>(null);
  const [smartPlan, setSmartPlan] = useState<SmartCompress2GbPlan | null>(null);

  // Core Video Settings
  const [mode, setMode] = useState<"quality" | "target_mb">("target_mb");
  const [codec, setCodec] = useState<"h264" | "hevc" | "av1">(defaultCodec);
  const [crf, setCrf] = useState<number>(22);
  const [reductionPct, setReductionPct] = useState<number>(40);
  const [targetMbDraft, setTargetMbDraft] = useState<string | null>(null);
  const [encoderPreset, setEncoderPreset] = useState<"ultrafast" | "fast" | "medium" | "slow" | "veryslow">("medium");
  const [encoderMode, setEncoderMode] = useState<"auto" | "gpu" | "cpu">("auto");
  const [bitDepth, setBitDepth] = useState<"8bit" | "10bit">("8bit");
  const [encoderTune, setEncoderTune] = useState<"none" | "film" | "animation" | "grain" | "fastdecode" | "zerolatency">("none");
  const [container, setContainer] = useState<"mp4" | "mkv" | "webm">("mp4");
  const [maxFps, setMaxFps] = useState<number | null>(null);
  const [fpsMode, setFpsMode] = useState<"source" | "peak" | "cfr">("peak");

  // Image & Filters
  const [maxHeight, setMaxHeight] = useState<number | null>(null);
  const [scaleAlgorithm, setScaleAlgorithm] = useState<"bicubic" | "lanczos">("lanczos");
  const [cropMode, setCropMode] = useState<string>("none");
  const [cropTop, setCropTop] = useState<number>(0);
  const [cropBottom, setCropBottom] = useState<number>(0);
  const [cropLeft, setCropLeft] = useState<number>(0);
  const [cropRight, setCropRight] = useState<number>(0);
  const [rotate, setRotate] = useState<0 | 90 | 180 | 270>(0);
  const [flipH, setFlipH] = useState<boolean>(false);
  const [flipV, setFlipV] = useState<boolean>(false);
  const [sharpen, setSharpen] = useState<"none" | "light" | "medium" | "strong">("none");
  const [denoiseLevel, setDenoiseLevel] = useState<"none" | "light" | "medium" | "strong">("none");
  const [deinterlaceMode, setDeinterlaceMode] = useState<"none" | "decomb" | "yadif">("none");
  const [forceBt709, setForceBt709] = useState<boolean>(false);
  const [brightness, setBrightness] = useState<number>(0);
  const [contrast, setContrast] = useState<number>(1);
  const [saturation, setSaturation] = useState<number>(1);
  const [trimStartStr, setTrimStartStr] = useState<string>("");
  const [trimEndStr, setTrimEndStr] = useState<string>("");

  // Audio, Subtitles & Metadata
  const [audioMode, setAudioMode] = useState<NonNullable<CompressAdvancedOptions["audio_mode"]>>("aac_auto");
  const [audioChannels, setAudioChannels] = useState<"original" | "stereo" | "mono">("original");
  const [normalizeLufs, setNormalizeLufs] = useState<number | null>(null);
  const [subtitlePath, setSubtitlePath] = useState<string>("");
  const [subtitleMode, setSubtitleMode] = useState<"none" | "burn" | "embed">("none");
  const [stripMetadata, setStripMetadata] = useState<boolean>(false);
  const [keepChapters, setKeepChapters] = useState<boolean>(true);
  const [replaceOriginal, setReplaceOriginal] = useState<boolean>(false);

  // 5s Preview A/B
  const [previewStartSec, setPreviewStartSec] = useState<number>(0);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<CompressPreviewResult | null>(null);
  const [previewAbView, setPreviewAbView] = useState<"compressed" | "original">("compressed");

  useEffect(() => {
    if (!item?.file_path) {
      setAnalysis(null);
      setPreviewResult(null);
      return;
    }
    let cancelled = false;
    setActiveTab("video");
    setLoading(true);
    setError(null);
    setAnalysis(null);
    setSmartLoading(false);
    setSmartProgress(null);
    setSmartPlan(null);
    setTargetMbDraft(null);
    setPreviewResult(null);
    setPreviewError(null);
    setPreviewAbView("compressed");

    const initCodec = initialRequest?.codec || defaultCodec;
    setCodec(initCodec);
    setMode(initialRequest?.mode || "target_mb");
    setCrf(initialRequest?.crf ?? 22);

    const o = initialRequest?.options;
    setEncoderPreset(o?.encoder_preset || "medium");
    setEncoderMode(o?.encoder_mode || "auto");
    setBitDepth(o?.bit_depth || (initCodec === "hevc" || initCodec === "av1" ? "10bit" : "8bit"));
    setEncoderTune(o?.encoder_tune || "none");
    setContainer(o?.container || "mp4");
    setMaxHeight(o?.max_height ?? null);
    setMaxFps(o?.max_fps ?? null);
    setFpsMode(o?.fps_mode || "peak");
    setScaleAlgorithm(o?.scale_algorithm || "lanczos");

    const rawCrop = o?.crop || "none";
    if (["none", "16:9", "9:16", "1:1", "4:3"].includes(rawCrop)) {
      setCropMode(rawCrop);
      setCropTop(0);
      setCropBottom(0);
      setCropLeft(0);
      setCropRight(0);
    } else if (rawCrop.includes(":")) {
      const parts = rawCrop.split(":").map((x) => parseInt(x, 10) || 0);
      setCropMode("custom");
      setCropTop(parts[0] || 0);
      setCropBottom(parts[1] || 0);
      setCropLeft(parts[2] || 0);
      setCropRight(parts[3] || 0);
    } else {
      setCropMode("none");
    }

    setRotate(o?.rotate ?? 0);
    setFlipH(Boolean(o?.flip_h));
    setFlipV(Boolean(o?.flip_v));
    setSharpen(o?.sharpen || "none");
    setDenoiseLevel(o?.denoise_level || (o?.denoise ? "light" : "none"));
    setDeinterlaceMode(o?.deinterlace_mode || (o?.deinterlace ? "yadif" : "none"));
    setForceBt709(Boolean(o?.force_bt709));
    setBrightness(o?.brightness ?? 0);
    setContrast(o?.contrast ?? 1);
    setSaturation(o?.saturation ?? 1);
    setTrimStartStr(o?.trim_start != null ? String(o.trim_start) : "");
    setTrimEndStr(o?.trim_end != null ? String(o.trim_end) : "");

    setAudioMode(o?.audio_mode || "aac_auto");
    setAudioChannels(o?.audio_channels || "original");
    setNormalizeLufs(o?.normalize_lufs ?? null);
    setSubtitlePath(o?.subtitle_path || "");
    setSubtitleMode(o?.subtitle_mode || "none");
    setStripMetadata(Boolean(o?.strip_metadata));
    setKeepChapters(o?.keep_chapters !== false);
    setReplaceOriginal(Boolean(o?.replace_original));

    invoke<VideoCompressionAnalysis>("analyze_video_compression", {
      inputPath: item.file_path,
    })
      .then((res) => {
        if (cancelled) return;
        setAnalysis(res);
        setPreviewStartSec(res.duration_seconds > 15 ? Math.round(res.duration_seconds * 0.2) : 0);
        const origSizeMb = res.file_size_bytes / (1024 * 1024);
        if (initialRequest?.targetMb && origSizeMb > 0) {
          const pct = Math.max(5, Math.min(92, Math.round((1 - initialRequest.targetMb / origSizeMb) * 100)));
          setReductionPct(pct);
        } else {
          const recSave =
            initCodec === "h264"
              ? res.max_lossless_save_h264_pct
              : res.max_lossless_save_hevc_pct;
          const initialPct = Math.max(15, Math.min(75, Math.round(recSave * 0.9) || 35));
          setReductionPct(initialPct);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(String(err || "No se pudo analizar el vídeo"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [item?.file_path, defaultCodec]);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, onClose]);

  if (!item) return null;

  const origMb = analysis ? analysis.file_size_bytes / (1024 * 1024) : 0;
  const targetMb = Math.max(1, Number((origMb * (1 - reductionPct / 100)).toFixed(1)));
  const durationSec = analysis ? Math.max(1, analysis.duration_seconds) : 1;
  const targetBitrateKbps = (targetMb * 8192) / durationSec;

  const optimalMinKbps = analysis
    ? codec === "av1"
      ? analysis.recommended_hevc_min_kbps * 0.78
      : codec === "hevc"
      ? analysis.recommended_hevc_min_kbps
      : analysis.recommended_h264_min_kbps
    : 2500;
  const acceptableMinKbps = optimalMinKbps * 0.68;

  const qualityState: "green" | "yellow" | "red" =
    targetBitrateKbps >= optimalMinKbps
      ? "green"
      : targetBitrateKbps >= acceptableMinKbps
      ? "yellow"
      : "red";

  const maxRecommendedPct = analysis
    ? Math.round(
        codec === "av1"
          ? Math.min(86, analysis.max_lossless_save_hevc_pct + 6)
          : codec === "hevc"
          ? analysis.max_lossless_save_hevc_pct
          : analysis.max_lossless_save_h264_pct
      )
    : 45;

  const handleRunSmart2GbAnalysis = async () => {
    if (!item?.file_path || smartLoading) return;
    setSmartLoading(true);
    setSmartProgress({
      job_id: "modal",
      step: 0,
      total_steps: 6,
      percent: 4,
      stage: "Iniciando muestreo inteligente en todo el vídeo...",
    });
    setSmartPlan(null);
    setError(null);

    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<SmartCompressProgress>("smart-compress-progress", (ev) => {
        if (ev.payload?.job_id !== "modal") return;
        setSmartProgress(ev.payload);
      });
      const plan = await invoke<SmartCompress2GbPlan>("plan_smart_2gb_compression", {
        jobId: "modal",
        inputPath: item.file_path,
      });
      setSmartPlan(plan);
      setMode("target_mb");
      setCodec(plan.codec);
      setBitDepth(plan.bit_depth);
      setEncoderPreset("medium");
      setMaxHeight(plan.max_height);
      setMaxFps(plan.max_fps);
      setFpsMode("peak");
      setAudioMode(plan.audio_mode as typeof audioMode);
      setContainer("mp4");
      const origSizeMb = plan.analysis.file_size_bytes / (1024 * 1024);
      if (origSizeMb > 0) {
        const pct = Math.max(1, Math.min(95, Math.round((1 - plan.target_mb / origSizeMb) * 100)));
        setReductionPct(pct);
        setTargetMbDraft(String(plan.target_mb));
      }
    } catch (err) {
      setError(String(err || "No se pudo completar el análisis inteligente"));
    } finally {
      if (unlisten) unlisten();
      setSmartLoading(false);
    }
  };

  const buildAdvancedOptions = (): CompressAdvancedOptions => {
    const tStart = trimStartStr.trim() ? parseFloat(trimStartStr) : null;
    const tEnd = trimEndStr.trim() ? parseFloat(trimEndStr) : null;
    const cropStr =
      cropMode === "custom"
        ? `${cropTop}:${cropBottom}:${cropLeft}:${cropRight}`
        : cropMode !== "none"
        ? cropMode
        : null;

    return {
      encoder_preset: encoderPreset,
      encoder_mode: encoderMode,
      bit_depth: codec === "h264" ? "8bit" : bitDepth,
      encoder_tune: encoderTune,
      max_height: maxHeight,
      max_fps: maxFps,
      fps_mode: fpsMode,
      scale_algorithm: scaleAlgorithm,
      crop: cropStr,
      rotate,
      flip_h: flipH,
      flip_v: flipV,
      sharpen,
      denoise_level: denoiseLevel,
      deinterlace_mode: deinterlaceMode,
      force_bt709: forceBt709,
      brightness,
      contrast,
      saturation,
      audio_mode: audioMode,
      audio_channels: audioChannels,
      container,
      subtitle_path: subtitlePath.trim() || null,
      subtitle_mode: subtitlePath.trim() ? subtitleMode : "none",
      denoise: denoiseLevel !== "none",
      deinterlace: deinterlaceMode !== "none",
      strip_metadata: stripMetadata,
      keep_chapters: keepChapters,
      low_priority: defaultLowPriority,
      preview_start_sec: previewStartSec,
      normalize_lufs: normalizeLufs,
      replace_original: replaceOriginal,
      trim_start: tStart !== null && Number.isFinite(tStart) && tStart >= 0 ? tStart : null,
      trim_end: tEnd !== null && Number.isFinite(tEnd) && tEnd > 0 ? tEnd : null,
    };
  };

  const buildRequest = (): CustomCompressRequest => {
    const opts = buildAdvancedOptions();
    const extraTags: string[] = [];
    if (opts.bit_depth === "10bit") extraTags.push("10-bit");
    if (opts.encoder_mode === "cpu") extraTags.push("CPU");
    if (maxHeight) extraTags.push(`${maxHeight}p`);
    if (maxFps) extraTags.push(`${maxFps}fps`);
    if (container !== "mp4") extraTags.push(container.toUpperCase());
    const extraSuffix = extraTags.length > 0 ? ` • ${extraTags.join(" ")}` : "";

    if (mode === "quality") {
      return {
        mode: "quality",
        codec,
        crf,
        label: `RF ${crf} • ${codec.toUpperCase()}${extraSuffix}`,
        options: opts,
      };
    }
    return {
      mode: "target_mb",
      codec,
      targetMb,
      label: `-${reductionPct}% (${targetMb.toFixed(0)} MB • ${codec.toUpperCase()}${extraSuffix})`,
      options: opts,
    };
  };

  const handleRunPreviewSample = async () => {
    if (!item?.file_path || previewLoading) return;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewResult(null);
    try {
      const res = await invoke<CompressPreviewResult>("preview_compress_sample", {
        inputPath: item.file_path,
        mode,
        codec,
        crf,
        targetMb: mode === "target_mb" ? targetMb : null,
        options: buildAdvancedOptions(),
      });
      setPreviewResult(res);
      setPreviewAbView("compressed");
    } catch (e: any) {
      setPreviewError(String(e || "No se pudo generar la vista previa"));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handlePickSubtitle = async () => {
    try {
      const picked = await invoke<string | null>("open_subtitle_path_dialog");
      if (picked) {
        setSubtitlePath(picked);
        if (subtitleMode === "none") setSubtitleMode("burn");
      }
    } catch (e) {
      console.warn(e);
    }
  };

  const handleConfirm = () => {
    if (!analysis || !item) return;
    onStartCompress(item, buildRequest());
    onClose();
  };

  const handleQueueSave = () => {
    if (!analysis || !item || !onAddToQueue) return;
    onAddToQueue(item, buildRequest(), analysis);
    onClose();
  };

  return (
    <div
      className="video-preview-modal-backdrop"
      role="dialog"
      aria-modal="true"
      style={{ zIndex: 100005 }}
      onClick={onClose}
    >
      <div
        className="video-preview-modal-dialog"
        style={{ maxWidth: "740px", maxHeight: "92vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="video-preview-header">
          <div className="video-preview-title">
            🎛️ TwikHub Studio Compressor — {item.title || item.file_path.split(/[\\/]/).pop()}
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} title="Cerrar (Esc)">
            ✕
          </button>
        </div>

        <div
          className="tabular-nums"
          style={{
            padding: "14px 18px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            background: "var(--bg-primary)",
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
          }}
        >
          {loading ? (
            <div style={{ padding: "40px", textAlign: "center", color: "var(--text-muted)" }}>
              <div className="clips-spinner" style={{ marginBottom: "10px" }} />
              <div style={{ fontSize: "13px" }}>Analizando stream, resolución, FPS y límite sin pérdida...</div>
            </div>
          ) : error ? (
            <div style={{ padding: "20px", textAlign: "center", color: "#f87171", fontSize: "13px" }}>
              ⚠️ {error}
            </div>
          ) : analysis ? (
            <>
              {/* File Specs Summary Bar */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(4, 1fr)",
                  gap: "8px",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.04)",
                  border: "1px solid var(--border-color)",
                  fontSize: "11.5px",
                }}
              >
                <div>
                  <div style={{ color: "var(--text-muted)" }}>Peso original</div>
                  <strong style={{ color: "var(--text-main)", fontSize: "13px" }}>{origMb.toFixed(1)} MB</strong>
                </div>
                <div>
                  <div style={{ color: "var(--text-muted)" }}>Resolución / FPS</div>
                  <strong style={{ color: "var(--text-main)" }}>
                    {analysis.width}×{analysis.height} @{Math.round(analysis.fps)}
                  </strong>
                </div>
                <div>
                  <div style={{ color: "var(--text-muted)" }}>Bitrate actual</div>
                  <strong style={{ color: "#38bdf8" }}>
                    {(analysis.current_bitrate_kbps / 1000).toFixed(2)} Mbps
                  </strong>
                </div>
                <div>
                  <div style={{ color: "var(--text-muted)" }}>Duración / Códec</div>
                  <strong style={{ color: "var(--text-main)" }}>
                    {formatSeconds(analysis.duration_seconds)} • {analysis.video_codec.toUpperCase()}
                  </strong>
                </div>
              </div>

              {/* 4 HandBrake-Pro Navigation Tabs */}
              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", borderBottom: "1px solid var(--border-color)", paddingBottom: "10px" }}>
                {(
                  [
                    { id: "video", label: "🎯 Resumen & Vídeo" },
                    { id: "filters", label: "🖼️ Imagen & Filtros" },
                    { id: "audio", label: "🔊 Audio & Subs" },
                    { id: "preview", label: "👁️ Vista Previa A/B" },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`tool-action-btn ${activeTab === t.id ? "active" : ""}`}
                    style={{ padding: "6px 12px", fontSize: "12px" }}
                    onClick={() => setActiveTab(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* TAB 1: RESUMEN & VÍDEO */}
              {activeTab === "video" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  {/* Smart Presets */}
                  <div
                    style={{
                      padding: "11px 12px",
                      borderRadius: "8px",
                      background: analysis.already_highly_compressed
                        ? "rgba(245, 158, 11, 0.1)"
                        : "rgba(34, 197, 94, 0.08)",
                      border: analysis.already_highly_compressed
                        ? "1px solid rgba(245, 158, 11, 0.35)"
                        : "1px solid rgba(34, 197, 94, 0.3)",
                      fontSize: "12px",
                    }}
                  >
                    <div style={{ fontWeight: 700, marginBottom: "6px", color: "var(--text-main)" }}>
                      {analysis.already_highly_compressed
                        ? "⚠️ Vídeo ya ajustado — usa HEVC/AV1 10-bit para ahorrar más sin artefactos"
                        : `✨ Límite sin pérdida visual: hasta ~${Math.round(analysis.max_lossless_save_h264_pct)}% en H.264 o ~${Math.round(analysis.max_lossless_save_hevc_pct)}% en HEVC`}
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px" }}>
                      {[
                        {
                          label: "🟢 Indistinguible",
                          pct: Math.max(15, Math.min(45, Math.round(maxRecommendedPct * 0.65))),
                          c: codec,
                        },
                        {
                          label: "🟡 Límite sin pérdida",
                          pct: Math.max(20, Math.min(72, maxRecommendedPct)),
                          c: "hevc" as const,
                        },
                        {
                          label: "🟠 Ahorro agresivo",
                          pct: Math.max(30, Math.min(82, maxRecommendedPct + 15)),
                          c: "hevc" as const,
                        },
                      ].map((p) => {
                        const estMb = Math.max(1, origMb * (1 - p.pct / 100));
                        return (
                          <button
                            key={p.label}
                            type="button"
                            className="tool-action-btn"
                            style={{ padding: "8px", flexDirection: "column", alignItems: "flex-start", gap: "2px", textAlign: "left" }}
                            onClick={() => {
                              setMode("target_mb");
                              setCodec(p.c);
                              setReductionPct(p.pct);
                            }}
                          >
                            <span style={{ fontWeight: 700, fontSize: "11.5px" }}>{p.label}</span>
                            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                              -{p.pct}% (~{estMb.toFixed(1)} MB)
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Smart <2GB Analyzer Button + Live Visual Progress */}
                    <div
                      style={{
                        marginTop: "10px",
                        paddingTop: "10px",
                        borderTop: "1px solid rgba(255,255,255,0.08)",
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                        <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                          Muestrea todo el vídeo (10%–92%) para comprimir al máximo sin entrar en rojo y bajo 2 GB.
                        </div>
                        <button
                          type="button"
                          className="ai-btn-primary"
                          disabled={smartLoading}
                          style={{ padding: "6px 12px", fontSize: "12px", whiteSpace: "nowrap" }}
                          onClick={() => void handleRunSmart2GbAnalysis()}
                        >
                          {smartLoading ? "⏳ Analizando tramos..." : "🧠 Análisis Inteligente (<2 GB)"}
                        </button>
                      </div>

                      {smartLoading && smartProgress && (
                        <div
                          style={{
                            padding: "8px 10px",
                            borderRadius: "6px",
                            background: "rgba(139, 92, 246, 0.12)",
                            border: "1px solid rgba(139, 92, 246, 0.35)",
                            display: "flex",
                            flexDirection: "column",
                            gap: "5px",
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px", fontWeight: 600, color: "var(--text-main)" }}>
                            <span>{smartProgress.stage}</span>
                            <span>{Math.round(smartProgress.percent)}%</span>
                          </div>
                          <div style={{ width: "100%", height: "6px", borderRadius: "999px", background: "rgba(255,255,255,0.1)", overflow: "hidden" }}>
                            <div
                              style={{
                                width: `${Math.max(4, Math.min(100, smartProgress.percent))}%`,
                                height: "100%",
                                background: "linear-gradient(90deg, #a855f7, #38bdf8)",
                                transition: "width 0.25s ease",
                              }}
                            />
                          </div>
                        </div>
                      )}

                      {!smartLoading && smartPlan && (
                        <div
                          style={{
                            padding: "8px 10px",
                            borderRadius: "6px",
                            background: "rgba(34, 197, 94, 0.1)",
                            border: "1px solid rgba(34, 197, 94, 0.35)",
                            display: "flex",
                            flexDirection: "column",
                            gap: "3px",
                            fontSize: "11.5px",
                          }}
                        >
                          <div style={{ fontWeight: 700, color: "#4ade80" }}>
                            ✅ {smartPlan.summary_label}
                          </div>
                          <div style={{ color: "var(--text-main)" }}>
                            Complejidad ({smartPlan.samples_analyzed} tramos): <strong>{smartPlan.complexity_label}</strong> •{" "}
                            {smartPlan.kept_original_res_fps
                              ? "Mantiene resolución y FPS originales"
                              : smartPlan.fallback_reason}
                          </div>
                          <div style={{ color: "var(--text-muted)" }}>
                            Objetivo: <strong>{smartPlan.target_mb} MB</strong> ({Math.round(smartPlan.target_bitrate_kbps)} kbps) • Zona:{" "}
                            <strong>{smartPlan.quality_zone === "green" ? "🟢 Verde" : "🟡 Amarilla (segura)"}</strong>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Mode & Codec */}
                  <div
                    style={{
                      padding: "12px",
                      borderRadius: "8px",
                      background: "var(--surface-subtle)",
                      border: "1px solid var(--border-color)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "12px", fontWeight: 700 }}>Modo:</span>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button
                          type="button"
                          className={`tool-action-btn ${mode === "target_mb" ? "active" : ""}`}
                          style={{ padding: "5px 10px", fontSize: "11.5px" }}
                          onClick={() => setMode("target_mb")}
                        >
                          🎯 Tamaño Objetivo (MB)
                        </button>
                        <button
                          type="button"
                          className={`tool-action-btn ${mode === "quality" ? "active" : ""}`}
                          style={{ padding: "5px 10px", fontSize: "11.5px" }}
                          onClick={() => setMode("quality")}
                        >
                          🎚️ Calidad Constante (RF/CRF)
                        </button>
                      </div>
                    </div>

                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "12px", fontWeight: 700 }}>Códec:</span>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        <button type="button" className={`tool-action-btn ${codec === "h264" ? "active" : ""}`} style={{ padding: "5px 10px", fontSize: "11.5px" }} onClick={() => setCodec("h264")}>
                          H.264
                        </button>
                        <button type="button" className={`tool-action-btn ${codec === "hevc" ? "active" : ""}`} style={{ padding: "5px 10px", fontSize: "11.5px" }} onClick={() => setCodec("hevc")}>
                          H.265 / HEVC
                        </button>
                        <button type="button" className={`tool-action-btn ${codec === "av1" ? "active" : ""}`} style={{ padding: "5px 10px", fontSize: "11.5px" }} onClick={() => setCodec("av1")}>
                          AV1
                        </button>
                      </div>
                    </div>

                    {mode === "quality" ? (
                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", marginBottom: "4px" }}>
                          <span>Calidad Constante (RF / CQ):</span>
                          <strong style={{ color: "var(--accent-theme)" }}>
                            RF {crf} {crf <= 18 ? "(Casi sin pérdida)" : crf <= 23 ? "(Equilibrado HandBrake)" : crf <= 28 ? "(Ahorro alto)" : "(Muy ligero)"}
                          </strong>
                        </div>
                        <input type="range" min={14} max={34} step={1} value={crf} onChange={(e) => setCrf(parseInt(e.target.value, 10) || 22)} style={{ width: "100%" }} />
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10.5px", color: "var(--text-muted)" }}>
                          <span>14 (Máx. calidad)</span>
                          <span>22 (Recomendado)</span>
                          <span>34 (Mín. peso)</span>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", marginBottom: "4px" }}>
                            <span>Reducción deseada:</span>
                            <strong style={{ color: "var(--accent-amber)" }}>
                              -{reductionPct}% ({origMb.toFixed(1)} MB → {targetMb.toFixed(1)} MB)
                            </strong>
                          </div>
                          <input type="range" min={5} max={90} step={1} value={reductionPct} onChange={(e) => setReductionPct(parseInt(e.target.value, 10) || 40)} style={{ width: "100%" }} />
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                          <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>Objetivo (MB):</label>
                          <input
                            type="number"
                            min={1}
                            max={Math.max(2, Math.round(origMb * 0.98))}
                            step={1}
                            className="search-input"
                            style={{ width: "80px", padding: "5px 8px", fontSize: "12px" }}
                            value={targetMbDraft ?? String(Math.round(targetMb))}
                            onFocus={() => setTargetMbDraft(String(Math.round(targetMb)))}
                            onBlur={() => setTargetMbDraft(null)}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setTargetMbDraft(raw);
                              const val = parseFloat(raw);
                              if (!Number.isFinite(val) || origMb <= 0) return;
                              const pct = Math.max(5, Math.min(92, Math.round((1 - val / origMb) * 100)));
                              setReductionPct(pct);
                            }}
                          />
                          {[
                            { label: "Discord 10MB", mb: 9.5 },
                            { label: "WhatsApp 16MB", mb: 15.5 },
                            { label: "Discord 25MB", mb: 24 },
                            { label: "✈️ Telegram <2GB", mb: 1950, telegram: true },
                          ].map((p) => (
                            <button
                              key={p.label}
                              type="button"
                              className="tool-action-btn"
                              style={{ padding: "3px 7px", fontSize: "10.5px" }}
                              disabled={origMb <= p.mb}
                              onClick={() => {
                                if (origMb <= 0) return;
                                const pct = Math.max(5, Math.min(92, Math.round((1 - p.mb / origMb) * 100)));
                                setReductionPct(pct);
                                if (p.telegram) {
                                  setCodec("hevc");
                                  setBitDepth("10bit");
                                  if (analysis.duration_seconds > 10800) {
                                    setMaxHeight((h) => h ?? 720);
                                    setMaxFps((f) => f ?? 30);
                                  }
                                }
                              }}
                            >
                              {p.label}
                            </button>
                          ))}
                          <span style={{ fontSize: "11px", color: "var(--text-muted)", marginLeft: "auto" }}>
                            Bitrate: {(targetBitrateKbps / 1000).toFixed(2)} Mbps
                          </span>
                        </div>

                        <div
                          style={{
                            padding: "9px 11px",
                            borderRadius: "7px",
                            fontSize: "11.5px",
                            background:
                              qualityState === "green"
                                ? "rgba(34, 197, 94, 0.14)"
                                : qualityState === "yellow"
                                ? "rgba(234, 179, 8, 0.14)"
                                : "rgba(239, 68, 68, 0.14)",
                            border:
                              qualityState === "green"
                                ? "1px solid rgba(34, 197, 94, 0.4)"
                                : qualityState === "yellow"
                                ? "1px solid rgba(234, 179, 8, 0.4)"
                                : "1px solid rgba(239, 68, 68, 0.45)",
                          }}
                        >
                          {qualityState === "green" && (
                            <span>🟢 <strong>Sin pérdida visible:</strong> Bitrate suficiente para {analysis.width}×{analysis.height} con {codec.toUpperCase()}.</span>
                          )}
                          {qualityState === "yellow" && (
                            <span>🟡 <strong>En el límite recomendado:</strong> Buena calidad general; en acción rápida puede suavizarse un poco.</span>
                          )}
                          {qualityState === "red" && (
                            <span>🔴 <strong>Bitrate bajo:</strong> Cambia a HEVC/AV1 10-bit o baja resolución a 720p en Imagen & Filtros.</span>
                          )}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Pro Encoder Controls Grid */}
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px", fontSize: "12px" }}>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Motor (GPU vs CPU)</label>
                      <select className="platform-select" style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }} value={encoderMode} onChange={(e) => setEncoderMode(e.target.value as any)}>
                        <option value="auto">⚡ Auto (GPU primero)</option>
                        <option value="gpu">🚀 Solo GPU (NVENC/QSV/AMF)</option>
                        <option value="cpu">💎 Solo CPU (x264/x265/SVT-AV1)</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Profundidad de Color</label>
                      <select
                        className="platform-select"
                        style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                        value={codec === "h264" ? "8bit" : bitDepth}
                        disabled={codec === "h264"}
                        onChange={(e) => setBitDepth(e.target.value as any)}
                      >
                        <option value="8bit">8-bit (Estándar)</option>
                        <option value="10bit">10-bit (Sin banding • Pro)</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Velocidad vs Eficiencia</label>
                      <select className="platform-select" style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }} value={encoderPreset} onChange={(e) => setEncoderPreset(e.target.value as any)}>
                        <option value="ultrafast">⚡ Ultrafast</option>
                        <option value="fast">🚀 Fast</option>
                        <option value="medium">⚖️ Medium</option>
                        <option value="slow">💎 Slow (Recomendado)</option>
                        <option value="veryslow">🐢 Veryslow (CPU Máx.)</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Encoder Tune (CPU)</label>
                      <select className="platform-select" style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }} value={encoderTune} onChange={(e) => setEncoderTune(e.target.value as any)}>
                        <option value="none">Ninguno (Estándar)</option>
                        <option value="film">🎬 Cine / Streams (film)</option>
                        <option value="animation">🎨 Animación / Anime</option>
                        <option value="grain">🎞️ Conservar Grano</option>
                        <option value="fastdecode">⚡ Decodificación Rápida</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>FPS Máximos y Modo</label>
                      <div style={{ display: "flex", gap: "4px" }}>
                        <select className="platform-select" style={{ flex: 1, padding: "5px 6px", fontSize: "11.5px" }} value={maxFps ?? "orig"} onChange={(e) => setMaxFps(e.target.value === "orig" ? null : parseInt(e.target.value, 10))}>
                          <option value="orig">Orig ({Math.round(analysis.fps)})</option>
                          <option value="60">60 fps</option>
                          <option value="30">30 fps</option>
                          <option value="24">24 fps</option>
                        </select>
                        <select className="platform-select" style={{ width: "78px", padding: "5px 4px", fontSize: "11px" }} value={fpsMode} onChange={(e) => setFpsMode(e.target.value as any)} title="Peak evita duplicar frames si el origen va a menos FPS; CFR fuerza FPS constantes para edición">
                          <option value="peak">Peak</option>
                          <option value="cfr">CFR</option>
                          <option value="source">Orig</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Contenedor</label>
                      <select className="platform-select" style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }} value={container} onChange={(e) => setContainer(e.target.value as any)}>
                        <option value="mp4">MP4 (+faststart ≤4GB)</option>
                        <option value="mkv">MKV (Universal)</option>
                        <option value="webm">WebM (AV1/Opus)</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: IMAGEN & FILTROS */}
              {activeTab === "filters" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px", fontSize: "12px" }}>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "10px" }}>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Resolución máxima (Downscale)</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={maxHeight ?? "orig"} onChange={(e) => setMaxHeight(e.target.value === "orig" ? null : parseInt(e.target.value, 10))}>
                        <option value="orig">Original ({analysis.width}×{analysis.height})</option>
                        <option value="2160">2160p (4K)</option>
                        <option value="1440">1440p (2K)</option>
                        <option value="1080">1080p máx.</option>
                        <option value="720">720p máx. (Gran ahorro)</option>
                        <option value="480">480p máx.</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Algoritmo de Escalado</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={scaleAlgorithm} onChange={(e) => setScaleAlgorithm(e.target.value as any)}>
                        <option value="lanczos">✨ Lanczos (Máxima nitidez)</option>
                        <option value="bicubic">⚖️ Bicubic (Suave / Rápido)</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Recorte (Crop / Aspecto)</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={cropMode} onChange={(e) => setCropMode(e.target.value)}>
                        <option value="none">Sin recorte</option>
                        <option value="16:9">16:9 Panorámico</option>
                        <option value="9:16">9:16 Vertical (Shorts/TikTok)</option>
                        <option value="1:1">1:1 Cuadrado</option>
                        <option value="4:3">4:3 Clásico</option>
                        <option value="custom">Personalizado (px)...</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Rotación</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={rotate} onChange={(e) => setRotate(parseInt(e.target.value, 10) as any)}>
                        <option value={0}>0° (Normal)</option>
                        <option value={90}>90° Horario</option>
                        <option value={180}>180° Invertido</option>
                        <option value={270}>270° Antihorario</option>
                      </select>
                    </div>
                  </div>

                  {cropMode === "custom" && (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "8px", padding: "8px 10px", background: "rgba(255,255,255,0.03)", borderRadius: "6px" }}>
                      {[
                        { label: "Arriba (px)", val: cropTop, set: setCropTop },
                        { label: "Abajo (px)", val: cropBottom, set: setCropBottom },
                        { label: "Izquierda (px)", val: cropLeft, set: setCropLeft },
                        { label: "Derecha (px)", val: cropRight, set: setCropRight },
                      ].map((c) => (
                        <div key={c.label}>
                          <label style={{ display: "block", fontSize: "10.5px", color: "var(--text-muted)", marginBottom: "3px" }}>{c.label}</label>
                          <input type="number" min={0} step={2} className="search-input" style={{ width: "100%", padding: "4px 6px", fontSize: "12px" }} value={c.val} onChange={(e) => c.set(Math.max(0, parseInt(e.target.value, 10) || 0))} />
                        </div>
                      ))}
                    </div>
                  )}

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "10px" }}>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Nitidez (CAS)</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={sharpen} onChange={(e) => setSharpen(e.target.value as any)}>
                        <option value="none">Desactivado</option>
                        <option value="light">Sutil (Ideal 720p)</option>
                        <option value="medium">Medio</option>
                        <option value="strong">Fuerte</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Denoise (Limpiar ruido)</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={denoiseLevel} onChange={(e) => setDenoiseLevel(e.target.value as any)}>
                        <option value="none">Desactivado</option>
                        <option value="light">Ligero (hqdn3d)</option>
                        <option value="medium">Medio</option>
                        <option value="strong">Fuerte</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Desentrelazar</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={deinterlaceMode} onChange={(e) => setDeinterlaceMode(e.target.value as any)}>
                        <option value="none">Desactivado</option>
                        <option value="decomb">Decomb Inteligente</option>
                        <option value="yadif">Yadif Clásico</option>
                      </select>
                    </div>
                  </div>

                  {/* Color & Trim */}
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "10px", padding: "10px", background: "rgba(255,255,255,0.03)", borderRadius: "8px" }}>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px" }}>
                        <span>Brillo</span>
                        <span>{brightness.toFixed(2)}</span>
                      </div>
                      <input type="range" min={-0.25} max={0.25} step={0.01} value={brightness} onChange={(e) => setBrightness(parseFloat(e.target.value))} style={{ width: "100%" }} />
                    </div>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px" }}>
                        <span>Contraste</span>
                        <span>{contrast.toFixed(2)}</span>
                      </div>
                      <input type="range" min={0.7} max={1.3} step={0.02} value={contrast} onChange={(e) => setContrast(parseFloat(e.target.value))} style={{ width: "100%" }} />
                    </div>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px" }}>
                        <span>Saturación</span>
                        <span>{saturation.toFixed(2)}</span>
                      </div>
                      <input type="range" min={0.5} max={1.6} step={0.02} value={saturation} onChange={(e) => setSaturation(parseFloat(e.target.value))} style={{ width: "100%" }} />
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "10px" }}>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Recorte Inicio (seg, opcional)</label>
                      <input type="number" min={0} step={0.5} placeholder="0" className="search-input" style={{ width: "100%", padding: "5px 8px" }} value={trimStartStr} onChange={(e) => setTrimStartStr(e.target.value)} />
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Recorte Fin (seg, opcional)</label>
                      <input type="number" min={0} step={0.5} placeholder={String(Math.round(analysis.duration_seconds))} className="search-input" style={{ width: "100%", padding: "5px 8px" }} value={trimEndStr} onChange={(e) => setTrimEndStr(e.target.value)} />
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: "16px", flexWrap: "wrap" }}>
                    <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                      <input type="checkbox" checked={flipH} onChange={(e) => setFlipH(e.target.checked)} />
                      <span>↔️ Espejo Horizontal</span>
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                      <input type="checkbox" checked={flipV} onChange={(e) => setFlipV(e.target.checked)} />
                      <span>↕️ Volteo Vertical</span>
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                      <input type="checkbox" checked={forceBt709} onChange={(e) => setForceBt709(e.target.checked)} />
                      <span>🎨 Forzar Color BT.709</span>
                    </label>
                  </div>
                </div>
              )}

              {/* TAB 3: AUDIO & SUBTÍTULOS */}
              {activeTab === "audio" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px", fontSize: "12px" }}>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "10px" }}>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Códec y Bitrate de Audio</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={audioMode} onChange={(e) => setAudioMode(e.target.value as any)}>
                        <option value="aac_auto">AAC Automático (Recomendado)</option>
                        <option value="copy">Copiar sin recodificar (Passthru)</option>
                        <option value="aac_320">AAC 320 kbps (Máx. calidad)</option>
                        <option value="aac_256">AAC 256 kbps</option>
                        <option value="aac_192">AAC 192 kbps (Alta)</option>
                        <option value="aac_128">AAC 128 kbps (Estándar)</option>
                        <option value="aac_96">AAC 96 kbps (Ahorro)</option>
                        <option value="opus_128">Opus 128 kbps</option>
                        <option value="opus_96">Opus 96 kbps (Muy eficiente)</option>
                        <option value="opus_64">Opus 64 kbps (Voz)</option>
                        <option value="ac3_384">AC3 384 kbps</option>
                        <option value="flac">FLAC (Sin pérdida)</option>
                        <option value="none">Sin audio (-an)</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Mezcla de Canales (Downmix)</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={audioChannels} disabled={audioMode === "none"} onChange={(e) => setAudioChannels(e.target.value as any)}>
                        <option value="original">Original (Sin cambios)</option>
                        <option value="stereo">Estéreo (2.0)</option>
                        <option value="mono">Mono (1.0 • Máx. ahorro)</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>Normalización (LUFS)</label>
                      <select className="platform-select" style={{ width: "100%", padding: "6px 8px" }} value={normalizeLufs ?? "none"} disabled={audioMode === "none"} onChange={(e) => setNormalizeLufs(e.target.value === "none" ? null : parseFloat(e.target.value))}>
                        <option value="none">Original (Sin normalizar)</option>
                        <option value="-14">-14 LUFS (YouTube / TikTok)</option>
                        <option value="-16">-16 LUFS (Podcast / Móvil)</option>
                        <option value="-23">-23 LUFS (Broadcast EBU)</option>
                      </select>
                    </div>
                  </div>

                  {/* Subtitles */}
                  <div style={{ padding: "12px", borderRadius: "8px", border: "1px solid var(--border-color)", background: "rgba(255,255,255,0.03)", display: "flex", flexDirection: "column", gap: "8px" }}>
                    <div style={{ fontWeight: 700 }}>💬 Subtítulos Externos (.srt / .ass)</div>
                    <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                      <input type="text" readOnly className="search-input" style={{ flex: 1, minWidth: "200px", padding: "6px 10px", fontSize: "11.5px" }} value={subtitlePath} placeholder="Ningún archivo de subtítulos seleccionado..." />
                      <button type="button" className="btn-thumb-save" style={{ padding: "6px 10px", fontSize: "11.5px" }} onClick={handlePickSubtitle}>
                        📂 Elegir .SRT / .ASS
                      </button>
                      {subtitlePath && (
                        <button type="button" className="dl-action-btn" style={{ padding: "6px 8px", fontSize: "11px" }} onClick={() => { setSubtitlePath(""); setSubtitleMode("none"); }}>
                          ✕
                        </button>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                      <span style={{ color: "var(--text-muted)", fontSize: "11.5px" }}>Modo:</span>
                      <select className="platform-select" style={{ padding: "5px 8px", fontSize: "12px" }} value={subtitleMode} disabled={!subtitlePath} onChange={(e) => setSubtitleMode(e.target.value as any)}>
                        <option value="none">No usar</option>
                        <option value="burn">🔥 Quemar en el vídeo (Burn-in)</option>
                        <option value="embed">📎 Incrustar como pista seleccionable (Softsub)</option>
                      </select>
                    </div>
                  </div>

                  {/* Metadata & Chapters */}
                  <div style={{ display: "flex", gap: "18px", flexWrap: "wrap", paddingTop: "4px" }}>
                    <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                      <input type="checkbox" checked={keepChapters} onChange={(e) => setKeepChapters(e.target.checked)} />
                      <span>📑 Conservar capítulos</span>
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                      <input type="checkbox" checked={stripMetadata} onChange={(e) => setStripMetadata(e.target.checked)} />
                      <span>🧹 Eliminar metadatos privados</span>
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer", color: "#fbbf24" }}>
                      <input type="checkbox" checked={replaceOriginal} onChange={(e) => setReplaceOriginal(e.target.checked)} />
                      <span>♻️ Reemplazar archivo original al terminar</span>
                    </label>
                  </div>
                </div>
              )}

              {/* TAB 4: VISTA PREVIA A/B */}
              {activeTab === "preview" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px", fontSize: "12px" }}>
                  <div style={{ padding: "12px", borderRadius: "8px", border: "1px solid var(--border-color)", background: "rgba(255,255,255,0.03)", display: "flex", flexDirection: "column", gap: "10px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                      <div>
                        <strong>👁️ Comparador A/B en tiempo real (5 segundos)</strong>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                          Elige el segundo de inicio para probar una escena difícil (acción, texto o zonas oscuras).
                        </div>
                      </div>
                      <button type="button" className="download-action-btn" style={{ padding: "6px 14px", fontSize: "12px" }} disabled={previewLoading} onClick={handleRunPreviewSample}>
                        {previewLoading ? "⏳ Renderizando 5s..." : "👁️ Generar Muestra 5s"}
                      </button>
                    </div>

                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", marginBottom: "4px" }}>
                        <span>Segundo de inicio de muestra:</span>
                        <strong>{formatSeconds(previewStartSec)} / {formatSeconds(analysis.duration_seconds)}</strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, Math.floor(analysis.duration_seconds - 5))}
                        step={1}
                        value={previewStartSec}
                        onChange={(e) => setPreviewStartSec(parseInt(e.target.value, 10) || 0)}
                        style={{ width: "100%" }}
                      />
                    </div>
                  </div>

                  {previewError && (
                    <div style={{ padding: "10px", borderRadius: "6px", background: "rgba(239,68,68,0.12)", color: "#f87171" }}>
                      ⚠️ {previewError}
                    </div>
                  )}

                  {previewResult && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                        <div style={{ fontSize: "11.5px", color: "#4ade80" }}>
                          ✅ Muestra ({previewResult.sample_duration.toFixed(1)}s):{" "}
                          <strong>{formatBytes(previewResult.sample_bytes)}</strong>
                          {previewResult.original_sample_bytes ? ` vs Orig ${formatBytes(previewResult.original_sample_bytes)}` : ""} ·{" "}
                          <strong>Estimado total: ~{formatBytes(previewResult.estimated_total_bytes)}</strong> ({previewResult.encoder_used})
                        </div>
                        {previewResult.original_sample_path && (
                          <div style={{ display: "flex", gap: "6px" }}>
                            <button
                              type="button"
                              className={`tool-action-btn ${previewAbView === "compressed" ? "active" : ""}`}
                              style={{ padding: "4px 10px", fontSize: "11px" }}
                              onClick={() => setPreviewAbView("compressed")}
                            >
                              B: Comprimido
                            </button>
                            <button
                              type="button"
                              className={`tool-action-btn ${previewAbView === "original" ? "active" : ""}`}
                              style={{ padding: "4px 10px", fontSize: "11px" }}
                              onClick={() => setPreviewAbView("original")}
                            >
                              A: Original
                            </button>
                          </div>
                        )}
                      </div>

                      <video
                        key={previewAbView === "original" && previewResult.original_sample_path ? previewResult.original_sample_path : previewResult.sample_path}
                        src={convertFileSrc(
                          previewAbView === "original" && previewResult.original_sample_path
                            ? previewResult.original_sample_path
                            : previewResult.sample_path
                        )}
                        controls
                        autoPlay
                        style={{ width: "100%", maxHeight: "260px", borderRadius: "8px", background: "#000" }}
                      />
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className="video-preview-footer">
          <span style={{ fontSize: "11.5px", color: "#94a3b8" }}>
            {mode === "target_mb"
              ? `Objetivo: ~${targetMb.toFixed(0)} MB (${codec.toUpperCase()}${codec !== "h264" && bitDepth === "10bit" ? " 10-bit" : ""})`
              : `Calidad Constante RF ${crf} (${codec.toUpperCase()}${codec !== "h264" && bitDepth === "10bit" ? " 10-bit" : ""})`}
          </span>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button type="button" className="ai-btn-secondary" style={{ padding: "6px 14px", fontSize: "12px" }} onClick={onClose}>
              Cancelar
            </button>
            {onAddToQueue && (
              <button
                type="button"
                className={queueEditMode ? "download-action-btn" : "ai-btn-secondary"}
                style={{ padding: "6px 14px", fontSize: "12px" }}
                disabled={!analysis || loading}
                onClick={handleQueueSave}
              >
                {queueEditMode ? "💾 Guardar en Cola" : "➕ Añadir a la Cola"}
              </button>
            )}
            {!queueEditMode && (
              <button
                type="button"
                className="download-action-btn"
                style={{ padding: "6px 16px", fontSize: "12px" }}
                disabled={!analysis || loading}
                onClick={handleConfirm}
              >
                🗜️ Comprimir Ahora
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
