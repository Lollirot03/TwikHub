import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Clock,
  FolderOpen,
  FolderPlus,
  Pause,
  Play,
  Plus,
  Sliders,
  Square,
  Trash2,
} from "lucide-react";
import { CustomCompressRequest } from "./CompressModal";
import { formatBytes, formatSeconds } from "../utils/formatters";

export type CompressQueueStatus =
  | "pending"
  | "compressing"
  | "paused"
  | "completed"
  | "kept_original"
  | "cancelled"
  | "error";

export interface CompressQueueJob {
  id: string;
  title: string;
  filePath: string;
  outputPath?: string;
  request: CustomCompressRequest;
  configured: boolean;
  status: CompressQueueStatus;
  progressPercent: number;
  statusText: string;
  speed?: number;
  etaSeconds?: number;
  originalBytes?: number;
  compressedBytes?: number;
  savedPercent?: number;
  durationSeconds?: number;
  resolution?: string;
  encoderUsed?: string;
}

export interface CompressCustomPreset {
  id: string;
  name: string;
  request: CustomCompressRequest;
}

export type QuickPresetId =
  | "smart_2gb"
  | "telegram_2gb"
  | "discord_10mb"
  | "discord_25mb"
  | "whatsapp_16mb"
  | "master_hevc_10bit"
  | "web_1080p30"
  | "av1_10bit"
  | "hevc"
  | "h264"
  | "av1";

export type CompressOutputNameTemplate = "codec" | "compressed" | "clean";

interface CompressorTabProps {
  jobs: CompressQueueJob[];
  isRunning: boolean;
  isPaused: boolean;
  pauseAfterCurrent: boolean;
  outputDir: string;
  onCompleteAction: "none" | "notify" | "sleep";
  lowPriority: boolean;
  outputNameTemplate: CompressOutputNameTemplate;
  defaultCodec: "h264" | "hevc";
  customPresets: CompressCustomPreset[];
  onAddFiles: () => void;
  onAddPaths: (paths: string[]) => void;
  onConfigureJob: (job: CompressQueueJob) => void;
  onQuickPresetChange: (jobId: string, preset: QuickPresetId) => void;
  onApplyBuiltInPresetToAll: (preset: QuickPresetId) => void;
  onApplyConfigToAll: (sourceJob: CompressQueueJob) => void;
  onSavePresetFromJob: (job: CompressQueueJob, name: string) => void;
  onApplyCustomPresetToAll: (preset: CompressCustomPreset) => void;
  onDeleteCustomPreset: (presetId: string) => void;
  onMoveJob: (jobId: string, direction: -1 | 1) => void;
  onRemoveJob: (jobId: string) => void;
  onStartQueue: () => void;
  onPauseNow: () => void;
  onResumeQueue: () => void;
  onTogglePauseAfterCurrent: () => void;
  onStopQueue: () => void;
  onClearFinished: () => void;
  onSetOutputDir: (dir: string) => void;
  onSetOnCompleteAction: (action: "none" | "notify" | "sleep") => void;
  onSetLowPriority: (low: boolean) => void;
  onSetOutputNameTemplate: (tpl: CompressOutputNameTemplate) => void;
  onOpenOutputFile: (path: string) => void;
  onShowInFolder: (path: string) => void;
}

const BUILTIN_PRESETS: { id: QuickPresetId; label: string; title: string }[] = [
  { id: "smart_2gb", label: "🧠 Inteligente <2GB", title: "Muestrea todo el vídeo y comprime al máximo sin zona roja bajo 2 GB" },
  { id: "telegram_2gb", label: "✈️ Telegram <2GB", title: "HEVC 10-bit • Máxima calidad bajo 2 GB" },
  { id: "discord_10mb", label: "💬 Discord <10MB", title: "H.264 / HEVC ajustado a 9.5 MB" },
  { id: "discord_25mb", label: "💬 Discord <25MB", title: "H.264 ajustado a 24 MB" },
  { id: "whatsapp_16mb", label: "📱 WhatsApp <16MB", title: "H.264 720p ajustado a 15.5 MB" },
  { id: "master_hevc_10bit", label: "💎 Maestro 10-bit", title: "HEVC 10-bit RF 20 • Calidad de archivo" },
  { id: "web_1080p30", label: "⚡ Web 1080p30", title: "H.264 RF 22 • Peak 30fps • +faststart" },
  { id: "av1_10bit", label: "🚀 AV1 10-bit", title: "AV1 10-bit RF 24 • Ultra ahorro" },
];

export function CompressorTab({
  jobs,
  isRunning,
  isPaused,
  pauseAfterCurrent,
  outputDir,
  onCompleteAction,
  lowPriority,
  outputNameTemplate,
  customPresets,
  onAddFiles,
  onAddPaths,
  onConfigureJob,
  onQuickPresetChange,
  onApplyBuiltInPresetToAll,
  onApplyConfigToAll,
  onSavePresetFromJob,
  onApplyCustomPresetToAll,
  onDeleteCustomPreset,
  onMoveJob,
  onRemoveJob,
  onStartQueue,
  onPauseNow,
  onResumeQueue,
  onTogglePauseAfterCurrent,
  onStopQueue,
  onClearFinished,
  onSetOutputDir,
  onSetOnCompleteAction,
  onSetLowPriority,
  onSetOutputNameTemplate,
  onOpenOutputFile,
  onShowInFolder,
}: CompressorTabProps) {
  const [isDragHover, setIsDragHover] = useState(false);

  useEffect(() => {
    let unlistenDrop: (() => void) | null = null;
    let unlistenHover: (() => void) | null = null;
    let unlistenCancel: (() => void) | null = null;

    listen<{ paths: string[] }>("tauri://drag-drop", (ev) => {
      setIsDragHover(false);
      if (ev.payload?.paths && ev.payload.paths.length > 0) {
        onAddPaths(ev.payload.paths);
      }
    }).then((u) => {
      unlistenDrop = u;
    });

    listen("tauri://drag-enter", () => setIsDragHover(true)).then((u) => {
      unlistenHover = u;
    });
    listen("tauri://drag-leave", () => setIsDragHover(false)).then((u) => {
      unlistenCancel = u;
    });

    return () => {
      unlistenDrop?.();
      unlistenHover?.();
      unlistenCancel?.();
    };
  }, [onAddPaths]);

  const pendingCount = jobs.filter((j) => j.status === "pending").length;
  const pausedCount = jobs.filter((j) => j.status === "paused").length;
  const finishedCount = jobs.filter(
    (j) =>
      j.status === "completed" ||
      j.status === "kept_original" ||
      j.status === "cancelled" ||
      j.status === "error"
  ).length;
  const totalSavedBytes = jobs.reduce((acc, j) => {
    if (j.status === "completed" && j.originalBytes && j.compressedBytes && j.originalBytes > j.compressedBytes) {
      return acc + (j.originalBytes - j.compressedBytes);
    }
    return acc;
  }, 0);

  const [scheduleEnabled, setScheduleEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem("twikhub_compress_sched_on") === "true";
    } catch {
      return false;
    }
  });
  const [scheduleStartHour, setScheduleStartHour] = useState<number>(() => {
    const v = parseInt(localStorage.getItem("twikhub_compress_sched_start") || "1", 10);
    return Number.isFinite(v) ? Math.max(0, Math.min(23, v)) : 1;
  });
  const [scheduleEndHour, setScheduleEndHour] = useState<number>(() => {
    const v = parseInt(localStorage.getItem("twikhub_compress_sched_end") || "7", 10);
    return Number.isFinite(v) ? Math.max(0, Math.min(23, v)) : 7;
  });

  useEffect(() => {
    try {
      localStorage.setItem("twikhub_compress_sched_on", String(scheduleEnabled));
      localStorage.setItem("twikhub_compress_sched_start", String(scheduleStartHour));
      localStorage.setItem("twikhub_compress_sched_end", String(scheduleEndHour));
    } catch {
      // ignore storage errors
    }
  }, [scheduleEnabled, scheduleStartHour, scheduleEndHour]);

  useEffect(() => {
    if (!scheduleEnabled) return;
    const isWithinWindow = (hour: number, startH: number, endH: number) => {
      if (startH <= endH) return hour >= startH && hour < endH;
      return hour >= startH || hour < endH;
    };
    const check = () => {
      const hour = new Date().getHours();
      const inside = isWithinWindow(hour, scheduleStartHour, scheduleEndHour);
      if (inside && !isRunning && pendingCount + pausedCount > 0) {
        if (pausedCount > 0) onResumeQueue();
        else onStartQueue();
      } else if (!inside && isRunning && !isPaused) {
        onPauseNow();
      }
    };
    check();
    const timer = window.setInterval(check, 30000);
    return () => window.clearInterval(timer);
  }, [
    scheduleEnabled,
    scheduleStartHour,
    scheduleEndHour,
    isRunning,
    isPaused,
    pendingCount,
    pausedCount,
    onStartQueue,
    onResumeQueue,
    onPauseNow,
  ]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "10px",
        }}
      >
        <div>
          <h2 style={{ fontSize: "17px", margin: 0, display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <Sliders size={18} />
            <span>TwikHub Studio Compressor (Cola Pro)</span>
          </h2>
          <p style={{ margin: "3px 0 0", fontSize: "12px", color: "var(--text-muted)" }}>
            Motor 10-bit HEVC/AV1/H.264, Peak FPS, Crop, Nitidez CAS, Subtítulos y Comparador A/B.
          </p>
        </div>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button type="button" className="btn-thumb-save" style={{ padding: "7px 12px", fontSize: "12.5px", display: "inline-flex", alignItems: "center", gap: "6px" }} onClick={onAddFiles}>
            <Plus size={14} />
            <span>Agregar Vídeos...</span>
          </button>

          <button
            type="button"
            className="btn-thumb-save"
            style={{ padding: "7px 12px", fontSize: "12.5px", display: "inline-flex", alignItems: "center", gap: "6px" }}
            onClick={async () => {
              const dir = await invoke<string | null>("open_folder_dialog");
              if (dir) onAddPaths([dir]);
            }}
            title="Escanear una carpeta y agregar todos sus vídeos a la cola"
          >
            <FolderPlus size={14} />
            <span>Agregar Carpeta...</span>
          </button>

          {finishedCount > 0 && (
            <button
              type="button"
              className="dl-action-btn"
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
              onClick={onClearFinished}
              title="Quitar completados, cancelados o con error de la lista"
            >
              <Trash2 size={14} />
              <span>Limpiar ({finishedCount})</span>
            </button>
          )}

          {isRunning ? (
            <>
              {isPaused ? (
                <button
                  type="button"
                  className="download-action-btn"
                  style={{ padding: "7px 14px", fontSize: "12.5px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                  onClick={onResumeQueue}
                >
                  <Play size={14} />
                  <span>Reanudar Cola</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-thumb-save"
                  style={{ padding: "7px 12px", fontSize: "12.5px", borderColor: "#f59e0b", color: "#fbbf24", display: "inline-flex", alignItems: "center", gap: "6px" }}
                  onClick={onPauseNow}
                  title="Suspender inmediatamente el proceso FFmpeg actual (NtSuspendProcess)"
                >
                  <Pause size={14} />
                  <span>Pausar Ahora</span>
                </button>
              )}

              <button
                type="button"
                className={`tool-action-btn ${pauseAfterCurrent ? "active" : ""}`}
                style={{ padding: "7px 11px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                onClick={onTogglePauseAfterCurrent}
                title="Dejar terminar el vídeo actual y pausar antes del siguiente"
              >
                <Clock size={14} />
                <span>{pauseAfterCurrent ? "Pausará al terminar este" : "Pausar tras actual"}</span>
              </button>

              <button
                type="button"
                className="download-action-btn danger"
                style={{ padding: "7px 14px", fontSize: "12.5px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                onClick={onStopQueue}
              >
                <Square size={14} />
                <span>Detener</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="download-action-btn"
              style={{ padding: "7px 16px", fontSize: "12.5px", display: "inline-flex", alignItems: "center", gap: "6px" }}
              disabled={pendingCount === 0 && pausedCount === 0}
              onClick={pausedCount > 0 ? onResumeQueue : onStartQueue}
            >
              <Play size={14} />
              <span>{pausedCount > 0 ? `Reanudar Cola (${pendingCount + pausedCount})` : `Iniciar Cola (${pendingCount})`}</span>
            </button>
          )}
        </div>
      </div>

      {/* Queue Settings & Studio Presets Card */}
      <div className="batch-filter-card" style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <span style={{ fontSize: "12px", color: "var(--text-muted)", whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: "5px" }}>
            <FolderOpen size={14} />
            <span>Carpeta destino:</span>
          </span>
          <input
            type="text"
            readOnly
            className="search-input"
            style={{ flex: 1, minWidth: "200px", padding: "6px 10px", fontSize: "12px", opacity: 0.9 }}
            value={outputDir || ""}
            placeholder="Misma carpeta de cada vídeo original"
            title={outputDir || "Se guardará junto a cada archivo original"}
          />
          <button
            type="button"
            className="btn-thumb-save"
            style={{ padding: "6px 11px", fontSize: "12px" }}
            onClick={async () => {
              const picked = await invoke<string | null>("open_folder_dialog");
              if (picked) onSetOutputDir(picked);
            }}
          >
            📂 Elegir...
          </button>
          {outputDir && (
            <button
              type="button"
              className="btn-thumb-save"
              style={{ padding: "6px 10px", fontSize: "12px" }}
              onClick={() => onSetOutputDir("")}
            >
              ↺ Original
            </button>
          )}

          <select
            className="platform-select"
            style={{ padding: "5px 8px", fontSize: "12px" }}
            value={outputNameTemplate}
            onChange={(e) => onSetOutputNameTemplate(e.target.value as CompressOutputNameTemplate)}
            title="Formato de nombre del archivo de salida (nunca sobrescribe archivos existentes)"
          >
            <option value="codec">Nombre: vídeo_códec.ext</option>
            <option value="compressed">Nombre: vídeo_compressed.ext</option>
            <option value="clean">Nombre: igual (si hay carpeta)</option>
          </select>

          <select
            className="platform-select"
            style={{ padding: "5px 8px", fontSize: "12px" }}
            value={lowPriority ? "low" : "normal"}
            onChange={(e) => onSetLowPriority(e.target.value === "low")}
            title="En prioridad baja puedes jugar o editar sin tirones mientras comprime"
          >
            <option value="low">🛡️ Prioridad Baja (No laggea PC)</option>
            <option value="normal">⚡ Prioridad Normal</option>
          </select>

          <select
            className="platform-select"
            style={{ padding: "5px 8px", fontSize: "12px" }}
            value={onCompleteAction}
            onChange={(e) => onSetOnCompleteAction(e.target.value as any)}
            title="Acción al terminar toda la cola"
          >
            <option value="none">Al terminar: Nada</option>
            <option value="notify">🔔 Notificar</option>
            <option value="sleep">💤 Suspender PC</option>
          </select>

          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "3px 8px",
              borderRadius: "6px",
              background: scheduleEnabled ? "var(--accent-glow)" : "var(--bg-secondary)",
              border: `1px solid ${scheduleEnabled ? "var(--accent-theme)" : "var(--border-color)"}`,
              fontSize: "12px",
            }}
            title="Ejecutar la cola automáticamente solo dentro de esta ventana horaria"
          >
            <label style={{ display: "inline-flex", alignItems: "center", gap: "4px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={scheduleEnabled}
                onChange={(e) => setScheduleEnabled(e.target.checked)}
              />
              <Clock size={13} />
              <span>Horario:</span>
            </label>
            <select
              className="platform-select"
              style={{ padding: "2px 4px", fontSize: "12px" }}
              value={scheduleStartHour}
              onChange={(e) => setScheduleStartHour(parseInt(e.target.value, 10) || 0)}
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, "0")}:00
                </option>
              ))}
            </select>
            <span>a</span>
            <select
              className="platform-select"
              style={{ padding: "2px 4px", fontSize: "12px" }}
              value={scheduleEndHour}
              onChange={(e) => setScheduleEndHour(parseInt(e.target.value, 10) || 0)}
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, "0")}:00
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Built-in HandBrake-Pro Presets Bar */}
        {pendingCount > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", paddingTop: "6px", borderTop: "1px solid var(--border-color)" }}>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>⚡ Aplicar a pendientes ({pendingCount}):</span>
            {BUILTIN_PRESETS.map((bp) => (
              <button
                key={bp.id}
                type="button"
                className="tool-action-btn"
                style={{ padding: "3px 8px", fontSize: "12px" }}
                title={bp.title}
                onClick={() => onApplyBuiltInPresetToAll(bp.id)}
              >
                {bp.label}
              </button>
            ))}
          </div>
        )}

        {/* Saved Custom Presets */}
        {customPresets.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", paddingTop: "4px", borderTop: "1px solid var(--border-color)" }}>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>⭐ Presets guardados:</span>
            {customPresets.map((pr) => (
              <div key={pr.id} style={{ display: "inline-flex", alignItems: "center", gap: "2px" }}>
                <button
                  type="button"
                  className="tool-action-btn"
                  style={{ padding: "3px 8px", fontSize: "12px" }}
                  onClick={() => onApplyCustomPresetToAll(pr)}
                  title={`Aplicar "${pr.name}" a todos los vídeos pendientes`}
                >
                  {pr.name}
                </button>
                <button
                  type="button"
                  className="dl-action-btn"
                  style={{ padding: "3px 6px", fontSize: "12px", color: "#f87171" }}
                  onClick={() => onDeleteCustomPreset(pr.id)}
                  title="Eliminar preset guardado"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Stats Summary Banner */}
      {jobs.length > 0 && (
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", fontSize: "12px", color: "var(--text-muted)" }}>
          <span>📋 En cola: <strong style={{ color: "var(--text-main)" }}>{jobs.length}</strong></span>
          <span>⏳ Pendientes: <strong style={{ color: "#fbbf24" }}>{pendingCount}</strong></span>
          {totalSavedBytes > 0 && (
            <span>💾 Espacio ahorrado en sesión: <strong style={{ color: "#4ade80" }}>{formatBytes(totalSavedBytes)}</strong></span>
          )}
        </div>
      )}

      {/* Drag & Drop Zone / Queue List */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragHover(true);
        }}
        onDragLeave={() => setIsDragHover(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragHover(false);
        }}
        style={{
          border: isDragHover ? "2px dashed var(--accent-theme)" : "1px solid var(--border-color)",
          borderRadius: "12px",
          padding: jobs.length === 0 ? "38px 20px" : "10px",
          background: isDragHover ? "rgba(168, 85, 247, 0.08)" : "var(--bg-card)",
          transition: "all 0.15s ease",
        }}
      >
        {jobs.length === 0 ? (
          <div style={{ textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: "10px" }}>
            <div style={{ fontSize: "32px" }}>🎬</div>
            <div style={{ fontSize: "14px", fontWeight: 700, color: "var(--text-main)" }}>
              Arrastra vídeos o carpetas aquí para comprimirlos
            </div>
            <div style={{ fontSize: "12px", color: "var(--text-muted)", maxWidth: "490px" }}>
              Soporta 10-bit HEVC/AV1, ajuste exacto a MB (Telegram &lt;2GB / Discord), filtros CAS, recorte 9:16, subtítulos y comparador A/B de 5s.
            </div>
            <button type="button" className="download-action-btn" style={{ padding: "8px 16px", fontSize: "12.5px" }} onClick={onAddFiles}>
              ➕ Seleccionar Vídeos
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {jobs.map((job, idx) => {
              const isPending = job.status === "pending";
              const isCompressing = job.status === "compressing";
              const isJobPaused = job.status === "paused";
              const isDone = job.status === "completed" || job.status === "kept_original";

              return (
                <div
                  key={job.id}
                  className="modern-surface-card tabular-nums"
                  style={{
                    padding: "11px 14px",
                    background: "var(--surface-subtle)",
                    border: isCompressing
                      ? "1px solid var(--accent-theme)"
                      : isJobPaused
                      ? "1px solid #f59e0b"
                      : "1px solid var(--border-color)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "13px", color: "var(--text-main)", wordBreak: "break-word" }}>
                          {idx + 1}. {job.title}
                        </strong>
                        <span
                          style={{
                            fontSize: "11.5px",
                            padding: "2px 8px",
                            borderRadius: "999px",
                            background: job.configured ? "rgba(34, 197, 94, 0.14)" : "var(--surface-subtle)",
                            border: "1px solid var(--border-subtle)",
                            color: job.configured ? "var(--success)" : "var(--text-muted)",
                            fontWeight: 600,
                          }}
                        >
                          {job.request.label}
                        </span>
                        {job.resolution && (
                          <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>{job.resolution}</span>
                        )}
                        {job.originalBytes && (
                          <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                            {formatBytes(job.originalBytes)}
                          </span>
                        )}
                      </div>

                      <div
                        style={{
                          fontSize: "12px",
                          color:
                            job.status === "error"
                              ? "#f87171"
                              : job.status === "completed"
                              ? "#4ade80"
                              : isJobPaused
                              ? "#fbbf24"
                              : "var(--text-muted)",
                          marginTop: "3px",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={job.outputPath || job.filePath}
                      >
                        {isJobPaused ? "⏸️ En pausa · " : ""}
                        {job.statusText}
                        {(isCompressing || isJobPaused) && job.speed && job.speed > 0 ? ` • ${job.speed.toFixed(1)}x` : ""}
                        {(isCompressing || isJobPaused) && job.etaSeconds && job.etaSeconds > 0
                          ? ` • ETA ${formatSeconds(job.etaSeconds)}`
                          : ""}
                      </div>

                      {isDone && job.outputPath && (
                        <div style={{ fontSize: "12px", color: "#94a3b8", marginTop: "2px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={job.outputPath}>
                          📄 {job.outputPath}
                        </div>
                      )}
                    </div>

                    {/* Action Buttons */}
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      {isPending && (
                        <>
                          <select
                            className="platform-select"
                            style={{ padding: "4px 6px", fontSize: "12px" }}
                            value=""
                            onChange={(e) => {
                              const val = e.target.value as QuickPresetId | "";
                              if (val) onQuickPresetChange(job.id, val);
                            }}
                            title="Aplicar perfil rápido sin abrir el analizador"
                          >
                            <option value="">Perfil rápido...</option>
                            {BUILTIN_PRESETS.map((bp) => (
                              <option key={bp.id} value={bp.id}>{bp.label}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="btn-thumb-save"
                            style={{ padding: "5px 10px", fontSize: "12px" }}
                            onClick={() => onConfigureJob(job)}
                            title="Abrir Studio Compressor (4 pestañas, filtros, subtítulos y comparador A/B)"
                          >
                            ⚙️ Configurar
                          </button>
                          {job.configured && pendingCount > 1 && (
                            <button
                              type="button"
                              className="dl-action-btn"
                              style={{ padding: "4px 7px", fontSize: "12px" }}
                              onClick={() => onApplyConfigToAll(job)}
                              title="Copiar esta configuración a todos los vídeos pendientes en cola"
                            >
                              📋 A todos
                            </button>
                          )}
                          {job.configured && (
                            <button
                              type="button"
                              className="dl-action-btn"
                              style={{ padding: "4px 7px", fontSize: "12px" }}
                              onClick={() => {
                                const name = window.prompt("Nombre para guardar este preset:", job.request.label);
                                if (name && name.trim()) onSavePresetFromJob(job, name.trim());
                              }}
                              title="Guardar esta configuración como preset reutilizable"
                            >
                              ⭐
                            </button>
                          )}
                          <button
                            type="button"
                            className="dl-action-btn"
                            style={{ padding: "4px 7px", fontSize: "12px" }}
                            disabled={idx === 0}
                            onClick={() => onMoveJob(job.id, -1)}
                            title="Subir en la cola"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="dl-action-btn"
                            style={{ padding: "4px 7px", fontSize: "12px" }}
                            disabled={idx === jobs.length - 1}
                            onClick={() => onMoveJob(job.id, 1)}
                            title="Bajar en la cola"
                          >
                            ↓
                          </button>
                        </>
                      )}

                      {isDone && job.outputPath && (
                        <>
                          <button
                            type="button"
                            className="btn-thumb-save"
                            style={{ padding: "5px 9px", fontSize: "12px" }}
                            onClick={() => onOpenOutputFile(job.outputPath!)}
                          >
                            ▶ Reproducir
                          </button>
                          <button
                            type="button"
                            className="dl-action-btn"
                            style={{ padding: "5px 9px", fontSize: "12px" }}
                            onClick={() => onShowInFolder(job.outputPath!)}
                          >
                            📂 Carpeta
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        className="dl-action-btn"
                        style={{ padding: "5px 8px", fontSize: "12px", color: "#f87171" }}
                        onClick={() => onRemoveJob(job.id)}
                        title={isCompressing || isJobPaused ? "Cancelar compresión actual" : "Quitar de la cola"}
                      >
                        {isCompressing || isJobPaused ? "⏹ Cancelar" : "🗑️"}
                      </button>
                    </div>
                  </div>

                  {(isCompressing || isJobPaused || (job.progressPercent > 0 && job.progressPercent < 100)) && (
                    <div
                      style={{
                        height: "6px",
                        borderRadius: "999px",
                        background: "rgba(255,255,255,0.08)",
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          width: `${Math.min(100, Math.max(2, job.progressPercent))}%`,
                          height: "100%",
                          background: isJobPaused ? "#f59e0b" : "var(--accent-theme)",
                          transition: "width 0.2s ease",
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
