import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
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
  encoder_preset?: "ultrafast" | "fast" | "medium" | "slow";
  max_height?: number | null;
  max_fps?: number | null;
  audio_mode?: "aac_auto" | "copy" | "aac_192" | "aac_128" | "aac_96" | "opus_96" | "none";
  container?: "mp4" | "mkv" | "webm";
  denoise?: boolean;
  deinterlace?: boolean;
  strip_metadata?: boolean;
  trim_start?: number | null;
  trim_end?: number | null;
  replace_original?: boolean;
  normalize_lufs?: number | null;
}

export interface CustomCompressRequest {
  mode: "quality" | "target_mb";
  codec: "h264" | "hevc" | "av1";
  crf?: number;
  targetMb?: number;
  label: string;
  options?: CompressAdvancedOptions;
}

interface CompressPreviewResult {
  sample_path: string;
  sample_bytes: number;
  sample_duration: number;
  estimated_total_bytes: number;
  encoder_used: string;
}

interface CompressModalProps {
  item: { title?: string; file_path: string } | null;
  defaultCodec?: "h264" | "hevc" | "av1";
  initialRequest?: CustomCompressRequest | null;
  queueEditMode?: boolean;
  onClose: () => void;
  onStartCompress: (item: { title?: string; file_path: string }, req: CustomCompressRequest) => void;
  onAddToQueue?: (
    item: { title?: string; file_path: string },
    req: CustomCompressRequest,
    analysis: VideoCompressionAnalysis
  ) => void;
}

export function CompressModal({
  item,
  defaultCodec = "hevc",
  initialRequest = null,
  queueEditMode = false,
  onClose,
  onStartCompress,
  onAddToQueue,
}: CompressModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<VideoCompressionAnalysis | null>(null);
  const [mode, setMode] = useState<"quality" | "target_mb">("target_mb");
  const [codec, setCodec] = useState<"h264" | "hevc" | "av1">(defaultCodec);
  const [crf, setCrf] = useState<number>(22);
  const [reductionPct, setReductionPct] = useState<number>(40);
  const [targetMbDraft, setTargetMbDraft] = useState<string | null>(null);

  // HandBrake-style advanced options
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [encoderPreset, setEncoderPreset] = useState<"ultrafast" | "fast" | "medium" | "slow">("medium");
  const [maxHeight, setMaxHeight] = useState<number | null>(null);
  const [maxFps, setMaxFps] = useState<number | null>(null);
  const [audioMode, setAudioMode] = useState<"aac_auto" | "copy" | "aac_192" | "aac_128" | "aac_96" | "opus_96" | "none">("aac_auto");
  const [container, setContainer] = useState<"mp4" | "mkv" | "webm">("mp4");
  const [denoise, setDenoise] = useState<boolean>(false);
  const [deinterlace, setDeinterlace] = useState<boolean>(false);
  const [stripMetadata, setStripMetadata] = useState<boolean>(false);
  const [replaceOriginal, setReplaceOriginal] = useState<boolean>(false);
  const [normalizeLufs, setNormalizeLufs] = useState<number | null>(null);
  const [trimStartStr, setTrimStartStr] = useState<string>("");
  const [trimEndStr, setTrimEndStr] = useState<string>("");

  // 5s Preview state
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<CompressPreviewResult | null>(null);

  useEffect(() => {
    if (!item?.file_path) {
      setAnalysis(null);
      setPreviewResult(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAnalysis(null);
    setTargetMbDraft(null);
    setPreviewResult(null);
    setPreviewError(null);

    const initCodec = initialRequest?.codec || defaultCodec;
    setCodec(initCodec);
    setMode(initialRequest?.mode || "target_mb");
    setCrf(initialRequest?.crf ?? 22);

    const initOpts = initialRequest?.options;
    setEncoderPreset(initOpts?.encoder_preset || "medium");
    setMaxHeight(initOpts?.max_height ?? null);
    setMaxFps(initOpts?.max_fps ?? null);
    setAudioMode(initOpts?.audio_mode || "aac_auto");
    setContainer(initOpts?.container || "mp4");
    setDenoise(Boolean(initOpts?.denoise));
    setDeinterlace(Boolean(initOpts?.deinterlace));
    setStripMetadata(Boolean(initOpts?.strip_metadata));
    setReplaceOriginal(Boolean(initOpts?.replace_original));
    setNormalizeLufs(initOpts?.normalize_lufs ?? null);
    setTrimStartStr(initOpts?.trim_start != null ? String(initOpts.trim_start) : "");
    setTrimEndStr(initOpts?.trim_end != null ? String(initOpts.trim_end) : "");

    invoke<VideoCompressionAnalysis>("analyze_video_compression", {
      inputPath: item.file_path,
    })
      .then((res) => {
        if (cancelled) return;
        setAnalysis(res);
        const origSizeMb = res.file_size_bytes / (1024 * 1024);
        if (initialRequest?.targetMb && origSizeMb > 0) {
          const pct = Math.max(5, Math.min(90, Math.round((1 - initialRequest.targetMb / origSizeMb) * 100)));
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
      ? analysis.recommended_hevc_min_kbps * 0.8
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

  const buildAdvancedOptions = (): CompressAdvancedOptions => {
    const tStart = trimStartStr.trim() ? parseFloat(trimStartStr) : null;
    const tEnd = trimEndStr.trim() ? parseFloat(trimEndStr) : null;
    return {
      encoder_preset: encoderPreset,
      max_height: maxHeight,
      max_fps: maxFps,
      audio_mode: audioMode,
      container,
      denoise,
      deinterlace,
      strip_metadata: stripMetadata,
      replace_original: replaceOriginal,
      normalize_lufs: normalizeLufs,
      trim_start: tStart !== null && Number.isFinite(tStart) && tStart >= 0 ? tStart : null,
      trim_end: tEnd !== null && Number.isFinite(tEnd) && tEnd > 0 ? tEnd : null,
    };
  };

  const buildRequest = (): CustomCompressRequest => {
    const opts = buildAdvancedOptions();
    const extraTags: string[] = [];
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
    } catch (e: any) {
      setPreviewError(String(e || "No se pudo generar la vista previa"));
    } finally {
      setPreviewLoading(false);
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
        style={{ maxWidth: "660px", maxHeight: "90vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="video-preview-header">
          <div className="video-preview-title">
            🎚️ Compresión Inteligente — {item.title || item.file_path.split(/[\\/]/).pop()}
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} title="Cerrar (Esc)">
            ✕
          </button>
        </div>

        <div
          style={{
            padding: "16px 20px",
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr)",
            alignContent: "start",
            gap: "14px",
            background: "#0f172a",
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
          }}
        >
          {loading ? (
            <div style={{ padding: "36px", textAlign: "center", color: "#cbd5e1" }}>
              <div className="clips-spinner" style={{ marginBottom: "10px" }} />
              <div style={{ fontSize: "13px" }}>Analizando bitrate, resolución y límite sin pérdida...</div>
            </div>
          ) : error ? (
            <div style={{ padding: "20px", textAlign: "center", color: "#f87171", fontSize: "13px" }}>
              ⚠️ {error}
            </div>
          ) : analysis ? (
            <>
              {/* File Specs Summary */}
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
                  <div style={{ color: "var(--text-muted)" }}>Peso actual</div>
                  <strong style={{ color: "var(--text-main)", fontSize: "13px" }}>{origMb.toFixed(1)} MB</strong>
                </div>
                <div>
                  <div style={{ color: "var(--text-muted)" }}>Resolución</div>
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

              {/* Option A: Lossless Limit & 3 Smart Presets */}
              <div
                style={{
                  padding: "12px",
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
                    ? "⚠️ Este vídeo ya tiene un bitrate ajustado"
                    : "✨ Límite recomendado sin pérdida visual calculado:"}
                </div>
                <div style={{ color: "var(--text-muted)", lineHeight: 1.45 }}>
                  {analysis.already_highly_compressed ? (
                    <>
                      Su bitrate actual ({(analysis.current_bitrate_kbps / 1000).toFixed(2)} Mbps) ya está
                      cerca del mínimo para {analysis.width}×{analysis.height}. Con{" "}
                      <strong>H.265/HEVC</strong> podrías ahorrar hasta{" "}
                      <strong>~{Math.round(analysis.max_lossless_save_hevc_pct)}%</strong> sin perder
                      detalle.
                    </>
                  ) : (
                    <>
                      Puedes reducir hasta{" "}
                      <strong style={{ color: "#4ade80" }}>
                        ~{Math.round(analysis.max_lossless_save_h264_pct)}% en H.264
                      </strong>{" "}
                      o hasta{" "}
                      <strong style={{ color: "#38bdf8" }}>
                        ~{Math.round(analysis.max_lossless_save_hevc_pct)}% en H.265/HEVC
                      </strong>{" "}
                      manteniendo la misma calidad visual.
                    </>
                  )}
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px", marginTop: "10px" }}>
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
                      pct: Math.max(30, Math.min(80, maxRecommendedPct + 15)),
                      c: "hevc" as const,
                    },
                  ].map((p) => {
                    const estMb = Math.max(1, origMb * (1 - p.pct / 100));
                    return (
                      <button
                        key={p.label}
                        type="button"
                        className="tool-action-btn"
                        style={{
                          padding: "8px",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "flex-start",
                          gap: "2px",
                          textAlign: "left",
                        }}
                        onClick={() => {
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
              </div>

              {/* Mode & Codec Header */}
              <div
                style={{
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.03)",
                  border: "1px solid var(--border-color)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-main)" }}>Modo de compresión:</span>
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
                  <span style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-main)" }}>
                    Códec de vídeo:
                  </span>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`tool-action-btn ${codec === "h264" ? "active" : ""}`}
                      style={{ padding: "5px 10px", fontSize: "11.5px" }}
                      onClick={() => setCodec("h264")}
                    >
                      H.264 (Compatible)
                    </button>
                    <button
                      type="button"
                      className={`tool-action-btn ${codec === "hevc" ? "active" : ""}`}
                      style={{ padding: "5px 10px", fontSize: "11.5px" }}
                      onClick={() => setCodec("hevc")}
                    >
                      H.265 / HEVC
                    </button>
                    <button
                      type="button"
                      className={`tool-action-btn ${codec === "av1" ? "active" : ""}`}
                      style={{ padding: "5px 10px", fontSize: "11.5px" }}
                      onClick={() => setCodec("av1")}
                      title="Máxima compresión moderna (NVENC RTX 40+ / QSV / AMF / SVT-AV1)"
                    >
                      AV1 (Ultra ahorro)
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
                    <input
                      type="range"
                      min={14}
                      max={34}
                      step={1}
                      value={crf}
                      onChange={(e) => setCrf(parseInt(e.target.value, 10) || 22)}
                      style={{ width: "100%" }}
                    />
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10.5px", color: "var(--text-muted)" }}>
                      <span>14 (Mayor calidad / peso)</span>
                      <span>22 (Recomendado)</span>
                      <span>34 (Menor peso)</span>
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
                      <input
                        type="range"
                        min={10}
                        max={85}
                        step={1}
                        value={reductionPct}
                        onChange={(e) => setReductionPct(parseInt(e.target.value, 10) || 40)}
                        style={{ width: "100%" }}
                      />
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <label style={{ fontSize: "12px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                        Objetivo (MB):
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={Math.max(2, Math.round(origMb * 0.95))}
                        step={1}
                        className="search-input"
                        style={{ width: "84px", padding: "5px 8px", fontSize: "12.5px" }}
                        value={targetMbDraft ?? String(Math.round(targetMb))}
                        onFocus={() => setTargetMbDraft(String(Math.round(targetMb)))}
                        onBlur={() => setTargetMbDraft(null)}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setTargetMbDraft(raw);
                          const val = parseFloat(raw);
                          if (!Number.isFinite(val) || origMb <= 0) return;
                          const pct = Math.max(5, Math.min(90, Math.round((1 - val / origMb) * 100)));
                          setReductionPct(pct);
                        }}
                      />
                      {[
                        { label: "Discord 10MB", mb: 9.5 },
                        { label: "WhatsApp 16MB", mb: 15.5 },
                        { label: "Discord 25MB", mb: 24 },
                        { label: "50MB", mb: 48 },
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
                            const pct = Math.max(5, Math.min(90, Math.round((1 - p.mb / origMb) * 100)));
                            setReductionPct(pct);
                            if (p.telegram) {
                              setCodec("hevc");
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
                      <span style={{ fontSize: "11.5px", color: "var(--text-muted)", marginLeft: "auto" }}>
                        Bitrate: {(targetBitrateKbps / 1000).toFixed(2)} Mbps
                      </span>
                    </div>

                    {/* Live Quality Traffic Light */}
                    <div
                      style={{
                        padding: "10px 12px",
                        borderRadius: "7px",
                        fontSize: "12px",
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
                        color: "#f8fafc",
                      }}
                    >
                      {qualityState === "green" && (
                        <span>
                          🟢 <strong>Sin pérdida visible:</strong> El bitrate resultante es suficiente para{" "}
                          {analysis.width}×{analysis.height} @{Math.round(analysis.fps)}fps con {codec.toUpperCase()}.
                        </span>
                      )}
                      {qualityState === "yellow" && (
                        <span>
                          🟡 <strong>En el límite recomendado:</strong> Se verá muy bien en la mayoría de escenas;
                          en juegos con mucho movimiento rápido podría suavizarse ligeramente.
                        </span>
                      )}
                      {qualityState === "red" && (
                        <span>
                          🔴 <strong>Pérdida de calidad probable:</strong> Bitrate demasiado bajo para{" "}
                          {analysis.width}×{analysis.height}.{" "}
                          {codec === "h264"
                            ? "Cambia a H.265 / AV1 o baja el % de reducción."
                            : "Baja resolución a 720p o reduce el % de ahorro."}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* HandBrake Advanced Controls */}
              <div
                style={{
                  borderRadius: "8px",
                  border: "1px solid var(--border-color)",
                  background: "rgba(255,255,255,0.02)",
                }}
              >
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  style={{
                    width: "100%",
                    padding: "9px 12px",
                    background: "transparent",
                    border: "none",
                    color: "#e2e8f0",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    cursor: "pointer",
                    fontSize: "12px",
                    fontWeight: 700,
                  }}
                >
                  <span>🎛️ Opciones Avanzadas HandBrake (Resolución, FPS, Audio, Filtros, Trim)</span>
                  <span>{showAdvanced ? "▲" : "▼"}</span>
                </button>

                {showAdvanced && (
                  <div style={{ padding: "10px 12px 12px", borderTop: "1px solid var(--border-color)", display: "flex", flexDirection: "column", gap: "10px", fontSize: "12px" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "8px" }}>
                      <div>
                        <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>
                          Velocidad vs Eficiencia (Preset)
                        </label>
                        <select
                          className="platform-select"
                          style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                          value={encoderPreset}
                          onChange={(e) => setEncoderPreset(e.target.value as any)}
                        >
                          <option value="ultrafast">⚡ Ultrafast (Máxima velocidad)</option>
                          <option value="fast">🚀 Fast (Rápido)</option>
                          <option value="medium">⚖️ Medium (Equilibrado)</option>
                          <option value="slow">💎 Slow (Máxima compresión)</option>
                        </select>
                      </div>

                      <div>
                        <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>
                          Contenedor de salida
                        </label>
                        <select
                          className="platform-select"
                          style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                          value={container}
                          onChange={(e) => setContainer(e.target.value as any)}
                        >
                          <option value="mp4">MP4 (+faststart Web)</option>
                          <option value="mkv">MKV (Universal)</option>
                          <option value="webm">WebM (AV1/Opus)</option>
                        </select>
                      </div>

                      <div>
                        <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>
                          Resolución máxima (Downscale)
                        </label>
                        <select
                          className="platform-select"
                          style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                          value={maxHeight ?? "orig"}
                          onChange={(e) => setMaxHeight(e.target.value === "orig" ? null : parseInt(e.target.value, 10))}
                        >
                          <option value="orig">Original ({analysis.width}×{analysis.height})</option>
                          <option value="1080">1080p máx.</option>
                          <option value="720">720p máx. (Gran ahorro)</option>
                          <option value="480">480p máx.</option>
                        </select>
                      </div>

                      <div>
                        <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>
                          FPS máximos
                        </label>
                        <select
                          className="platform-select"
                          style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                          value={maxFps ?? "orig"}
                          onChange={(e) => setMaxFps(e.target.value === "orig" ? null : parseInt(e.target.value, 10))}
                        >
                          <option value="orig">Original ({Math.round(analysis.fps)} fps)</option>
                          <option value="60">60 fps</option>
                          <option value="30">30 fps (Ahorra bitrate)</option>
                          <option value="24">24 fps</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>
                        Pista de Audio
                      </label>
                      <select
                        className="platform-select"
                        style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                        value={audioMode}
                        onChange={(e) => setAudioMode(e.target.value as any)}
                      >
                        <option value="aac_auto">AAC Automático (Recomendado)</option>
                        <option value="copy">Copiar sin recodificar (Passthrough)</option>
                        <option value="aac_192">AAC 192 kbps (Alta calidad)</option>
                        <option value="aac_128">AAC 128 kbps (Estándar)</option>
                        <option value="aac_96">AAC 96 kbps (Ahorro)</option>
                        <option value="opus_96">Opus 96 kbps (Ultra eficiente)</option>
                        <option value="none">Sin audio (-an)</option>
                      </select>
                    </div>

                    <div>
                      <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>
                        Normalización de Volumen (LUFS)
                      </label>
                      <select
                        className="platform-select"
                        style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                        value={normalizeLufs ?? "none"}
                        disabled={audioMode === "none"}
                        onChange={(e) => setNormalizeLufs(e.target.value === "none" ? null : parseFloat(e.target.value))}
                      >
                        <option value="none">Sin normalización (Original)</option>
                        <option value="-14">-14 LUFS (YouTube / Shorts / TikTok)</option>
                        <option value="-16">-16 LUFS (Podcast / Móvil)</option>
                      </select>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "8px" }}>
                      <div>
                        <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>
                          Recorte Inicio (seg, opcional)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={0.5}
                          placeholder="0"
                          className="search-input"
                          style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                          value={trimStartStr}
                          onChange={(e) => setTrimStartStr(e.target.value)}
                        />
                      </div>
                      <div>
                        <label style={{ display: "block", color: "var(--text-muted)", marginBottom: "4px", fontSize: "11px" }}>
                          Recorte Fin (seg, opcional)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={0.5}
                          placeholder={String(Math.round(analysis.duration_seconds))}
                          className="search-input"
                          style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                          value={trimEndStr}
                          onChange={(e) => setTrimEndStr(e.target.value)}
                        />
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", paddingTop: "2px" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                        <input type="checkbox" checked={denoise} onChange={(e) => setDenoise(e.target.checked)} />
                        <span>✨ Denoise (hqdn3d)</span>
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                        <input type="checkbox" checked={deinterlace} onChange={(e) => setDeinterlace(e.target.checked)} />
                        <span>🪄 Desentrelazar (yadif)</span>
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                        <input type="checkbox" checked={stripMetadata} onChange={(e) => setStripMetadata(e.target.checked)} />
                        <span>🧹 Quitar metadatos</span>
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer", color: "#fbbf24" }}>
                        <input type="checkbox" checked={replaceOriginal} onChange={(e) => setReplaceOriginal(e.target.checked)} />
                        <span>♻️ Reemplazar original si pesa menos</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* 5s Quick Preview */}
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: "8px",
                  border: "1px solid var(--border-color)",
                  background: "rgba(15, 23, 42, 0.7)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span style={{ fontSize: "12px", color: "#cbd5e1" }}>
                    👁️ <strong>Vista previa rápida (5s):</strong> prueba calidad y peso estimado antes de comprimir todo.
                  </span>
                  <button
                    type="button"
                    className="btn-thumb-save"
                    style={{ padding: "5px 11px", fontSize: "11.5px" }}
                    disabled={previewLoading}
                    onClick={handleRunPreviewSample}
                  >
                    {previewLoading ? "⏳ Generando 5s..." : "👁️ Probar 5s"}
                  </button>
                </div>

                {previewError && (
                  <div style={{ fontSize: "11.5px", color: "#f87171" }}>⚠️ {previewError}</div>
                )}

                {previewResult && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div style={{ fontSize: "11.5px", color: "#4ade80" }}>
                      ✅ Muestra ({previewResult.sample_duration.toFixed(1)}s): {formatBytes(previewResult.sample_bytes)} ·{" "}
                      <strong>Peso total estimado: ~{formatBytes(previewResult.estimated_total_bytes)}</strong> ({previewResult.encoder_used})
                    </div>
                    <video
                      src={convertFileSrc(previewResult.sample_path)}
                      controls
                      style={{ width: "100%", maxHeight: "200px", borderRadius: "6px", background: "#000" }}
                    />
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>

        <div className="video-preview-footer">
          <span style={{ fontSize: "11.5px", color: "#94a3b8" }}>
            Codificación 2-Pass exacta hacia el tamaño seleccionado.
          </span>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button type="button" className="ai-btn-secondary" style={{ padding: "6px 14px", fontSize: "12px" }} onClick={onClose}>
              Cancelar
            </button>
            {onAddToQueue && (
              <button
                type="button"
                className={queueEditMode ? "ai-btn-primary" : "ai-btn-secondary"}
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
                className="ai-btn-primary"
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
