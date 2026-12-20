import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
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

interface CompressorTabProps {
  jobs: CompressQueueJob[];
  isRunning: boolean;
  isPaused: boolean;
  pauseAfterCurrent: boolean;
  outputDir: string;
  onCompleteAction: "none" | "notify" | "sleep";
  defaultCodec: "h264" | "hevc";
  customPresets: CompressCustomPreset[];
  onAddFiles: () => void;
  onAddPaths: (paths: string[]) => void;
  onConfigureJob: (job: CompressQueueJob) => void;
  onQuickPresetChange: (jobId: string, preset: "h264" | "hevc" | "av1" | "discord_25mb" | "telegram_2gb") => void;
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
  onOpenOutputFile: (path: string) => void;
  onShowInFolder: (path: string) => void;
}

export function CompressorTab({
  jobs,
  isRunning,
  isPaused,
  pauseAfterCurrent,
  outputDir,
  onCompleteAction,
  customPresets,
  onAddFiles,
  onAddPaths,
  onConfigureJob,
  onQuickPresetChange,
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
          <h2 style={{ fontSize: "17px", margin: 0 }}>🗜️ Compresor de Vídeo Pro (Cola Secuencial)</h2>
          <p style={{ margin: "3px 0 0", fontSize: "12px", color: "var(--text-muted)" }}>
            Configura cada vídeo estilo HandBrake (H.264 / HEVC / AV1), pausa y reanuda cuando quieras, o arrastra carpetas completas.
          </p>
        </div>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button type="button" className="btn-thumb-save" style={{ padding: "7px 12px", fontSize: "12.5px" }} onClick={onAddFiles}>
            ➕ Agregar Vídeos...
          </button>

          <button
            type="button"
            className="btn-thumb-save"
            style={{ padding: "7px 12px", fontSize: "12.5px" }}
            onClick={async () => {
              const dir = await invoke<string | null>("open_folder_dialog");
              if (dir) onAddPaths([dir]);
            }}
            title="Escanear una carpeta y agregar todos sus vídeos a la cola"
          >
            📁 Agregar Carpeta...
          </button>

          {finishedCount > 0 && (
            <button
              type="button"
              className="dl-action-btn"
              onClick={onClearFinished}
              title="Quitar completados, cancelados o con error de la lista"
            >
              🧹 Limpiar ({finishedCount})
            </button>
          )}

          {isRunning ? (
            <>
              {isPaused ? (
                <button
                  type="button"
                  className="download-action-btn"
                  style={{ padding: "7px 14px", fontSize: "12.5px" }}
                  onClick={onResumeQueue}
                >
                  ▶ Reanudar Cola
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-thumb-save"
                  style={{ padding: "7px 12px", fontSize: "12.5px", borderColor: "#f59e0b", color: "#fbbf24" }}
                  onClick={onPauseNow}
                  title="Suspender inmediatamente el proceso FFmpeg actual (NtSuspendProcess)"
                >
                  ⏸️ Pausar Ahora
                </button>
              )}

              <button
                type="button"
                className={`tool-action-btn ${pauseAfterCurrent ? "active" : ""}`}
                style={{ padding: "7px 11px", fontSize: "12px" }}
                onClick={onTogglePauseAfterCurrent}
                title="Dejar terminar el vídeo actual y pausar antes del siguiente"
              >
                {pauseAfterCurrent ? "⏳ Pausará al terminar este" : "⏳ Pausar tras actual"}
              </button>

              <button
                type="button"
                className="download-action-btn"
                style={{ padding: "7px 14px", fontSize: "12.5px", background: "#ef4444", color: "#fff" }}
                onClick={onStopQueue}
              >
                ⏹ Detener
              </button>
            </>
          ) : (
            <button
              type="button"
              className="download-action-btn"
              style={{ padding: "7px 16px", fontSize: "12.5px" }}
              disabled={pendingCount === 0 && pausedCount === 0}
              onClick={pausedCount > 0 ? onResumeQueue : onStartQueue}
            >
              {pausedCount > 0 ? `▶ Reanudar Cola (${pendingCount + pausedCount})` : `▶ Iniciar Cola (${pendingCount})`}
            </button>
          )}
        </div>
      </div>

      {/* Queue Settings Card */}
      <div className="batch-filter-card" style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <span style={{ fontSize: "12px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
            📁 Carpeta destino:
          </span>
          <input
            type="text"
            readOnly
            className="search-input"
            style={{ flex: 1, minWidth: "220px", padding: "6px 10px", fontSize: "12px", opacity: 0.9 }}
            value={outputDir || ""}
            placeholder="Misma carpeta de cada vídeo original"
            title={outputDir || "Se guardará junto a cada archivo original"}
          />
          <button
            type="button"
            className="btn-thumb-save"
            style={{ padding: "6px 12px", fontSize: "12px" }}
            onClick={async () => {
              const picked = await invoke<string | null>("open_folder_dialog");
              if (picked) onSetOutputDir(picked);
            }}
          >
            📂 Elegir Carpeta...
          </button>
          {outputDir && (
            <button
              type="button"
              className="btn-thumb-save"
              style={{ padding: "6px 10px", fontSize: "12px" }}
              onClick={() => onSetOutputDir("")}
            >
              ↺ Usar Carpeta Original
            </button>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: "6px", marginLeft: "auto" }}>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Al terminar cola:</span>
            <select
              className="platform-select"
              style={{ padding: "5px 8px", fontSize: "12px" }}
              value={onCompleteAction}
              onChange={(e) => onSetOnCompleteAction(e.target.value as any)}
            >
              <option value="none">Ninguno</option>
              <option value="notify">🔔 Notificación Windows</option>
              <option value="sleep">💤 Suspender PC</option>
            </select>
          </div>
        </div>

        {/* Saved Custom Presets */}
        {customPresets.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", paddingTop: "4px", borderTop: "1px solid var(--border-color)" }}>
            <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>⭐ Presets guardados (aplicar a pendientes):</span>
            {customPresets.map((pr) => (
              <div key={pr.id} style={{ display: "inline-flex", alignItems: "center", gap: "2px" }}>
                <button
                  type="button"
                  className="tool-action-btn"
                  style={{ padding: "3px 8px", fontSize: "11px" }}
                  disabled={pendingCount === 0}
                  onClick={() => onApplyCustomPresetToAll(pr)}
                  title={`Aplicar "${pr.request.label}" a todos los vídeos pendientes`}
                >
                  {pr.name}
                </button>
                <button
                  type="button"
                  className="dl-action-btn"
                  style={{ padding: "2px 5px", fontSize: "10px", color: "#f87171" }}
                  onClick={() => onDeleteCustomPreset(pr.id)}
                  title="Eliminar preset"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Quick stats bar */}
        <div style={{ display: "flex", gap: "16px", fontSize: "12px", color: "var(--text-muted)", flexWrap: "wrap" }}>
          <span>
            📋 Total en cola: <strong style={{ color: "#fff" }}>{jobs.length}</strong>
          </span>
          <span>
            ⏳ Pendientes: <strong style={{ color: "var(--accent-theme)" }}>{pendingCount}</strong>
          </span>
          {isPaused && (
            <span style={{ color: "#fbbf24", fontWeight: 700 }}>
              ⏸️ COLA EN PAUSA (proceso congelado)
            </span>
          )}
          {totalSavedBytes > 0 && (
            <span>
              💾 Espacio ahorrado: <strong style={{ color: "#4ade80" }}>{formatBytes(totalSavedBytes)}</strong>
            </span>
          )}
        </div>
      </div>

      {/* Drop Zone / Jobs List */}
      <div
        style={{
          border: isDragHover ? "2px dashed var(--accent-theme)" : "2px dashed transparent",
          borderRadius: "12px",
          transition: "border-color 0.15s ease",
        }}
      >
        {jobs.length === 0 ? (
          <div
            style={{
              padding: "46px 20px",
              textAlign: "center",
              border: "1px dashed var(--border-color)",
              borderRadius: "12px",
              background: isDragHover ? "rgba(245, 165, 36, 0.08)" : "rgba(255,255,255,0.02)",
              color: "var(--text-muted)",
            }}
          >
            <div style={{ fontSize: "34px", marginBottom: "10px" }}>🗜️</div>
            <div style={{ fontSize: "14px", fontWeight: 600, color: "#fff", marginBottom: "6px" }}>
              Arrastra vídeos o carpetas aquí, o agrégalos manualmente
            </div>
            <div style={{ fontSize: "12.5px", maxWidth: "480px", margin: "0 auto 14px" }}>
              Pulsa <strong>"➕ Agregar Vídeos..."</strong> o <strong>"📁 Agregar Carpeta..."</strong>, o haz clic derecho en cualquier vídeo de <strong>Cola &amp; Descargas</strong> → <strong>"➕ Enviar a Cola de Compresión"</strong>.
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
                  className="batch-filter-card"
                  style={{
                    padding: "12px 14px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    borderColor: isJobPaused
                      ? "#f59e0b"
                      : isCompressing
                      ? "var(--accent-theme)"
                      : undefined,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <span style={{ fontSize: "11px", fontWeight: 700, opacity: 0.65 }}>#{idx + 1}</span>
                        <span
                          className="selectable-text"
                          style={{
                            fontSize: "13.5px",
                            fontWeight: 700,
                            color: "var(--text-main)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            maxWidth: "440px",
                          }}
                          title={job.filePath}
                        >
                          {job.title}
                        </span>
                        <span
                          style={{
                            fontSize: "11px",
                            padding: "2px 8px",
                            borderRadius: "999px",
                            background: "var(--bg-secondary)",
                            color: "var(--text-main)",
                            border: "1px solid var(--border-color)",
                            fontWeight: 600,
                          }}
                        >
                          {job.request.label}
                        </span>
                        {job.originalBytes ? (
                          <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                            {formatBytes(job.originalBytes)}
                            {job.resolution ? ` · ${job.resolution}` : ""}
                            {job.durationSeconds ? ` · ${formatSeconds(job.durationSeconds)}` : ""}
                          </span>
                        ) : null}
                      </div>
                      <div
                        className="selectable-text"
                        style={{
                          fontSize: "11px",
                          color: isJobPaused ? "#fbbf24" : "var(--text-muted)",
                          marginTop: "3px",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={job.outputPath || job.filePath}
                      >
                        {isJobPaused ? "⏸️ En pausa · " : ""}
                        {job.statusText}
                        {(isCompressing || isJobPaused) && job.speed && job.speed > 0
                          ? ` • ${job.speed.toFixed(2)}x`
                          : ""}
                        {(isCompressing || isJobPaused) && job.etaSeconds && job.etaSeconds > 0
                          ? ` • ETA ~${formatSeconds(Math.round(job.etaSeconds))}`
                          : ""}
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      {isPending && (
                        <>
                          <select
                            className="platform-select"
                            style={{ padding: "4px 6px", fontSize: "11px" }}
                            value=""
                            onChange={(e) => {
                              const val = e.target.value as "h264" | "hevc" | "av1" | "discord_25mb" | "telegram_2gb" | "";
                              if (val) onQuickPresetChange(job.id, val);
                            }}
                            title="Aplicar perfil rápido sin abrir el analizador"
                          >
                            <option value="">Perfil rápido...</option>
                            <option value="telegram_2gb">✈️ Telegram (&lt; 2 GB • Máx. calidad)</option>
                            <option value="av1">🚀 AV1 (Ultra ahorro)</option>
                            <option value="hevc">📦 H.265 / HEVC</option>
                            <option value="h264">🗜️ H.264 (Compatible)</option>
                            <option value="discord_25mb">💬 Discord (&lt; 25 MB)</option>
                          </select>
                          <button
                            type="button"
                            className="btn-thumb-save"
                            style={{ padding: "5px 10px", fontSize: "11.5px" }}
                            onClick={() => onConfigureJob(job)}
                            title="Analizar vídeo y configurar modo HandBrake, códec, resolución, audio y preview"
                          >
                            ⚙️ Configurar
                          </button>
                          {job.configured && pendingCount > 1 && (
                            <button
                              type="button"
                              className="dl-action-btn"
                              style={{ padding: "4px 7px", fontSize: "11px" }}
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
                              style={{ padding: "4px 7px", fontSize: "11px" }}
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
                            style={{ padding: "4px 7px", fontSize: "11px" }}
                            disabled={idx === 0}
                            onClick={() => onMoveJob(job.id, -1)}
                            title="Subir en la cola"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="dl-action-btn"
                            style={{ padding: "4px 7px", fontSize: "11px" }}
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
                            style={{ padding: "5px 9px", fontSize: "11.5px" }}
                            onClick={() => onOpenOutputFile(job.outputPath!)}
                          >
                            ▶ Reproducir
                          </button>
                          <button
                            type="button"
                            className="dl-action-btn"
                            style={{ padding: "5px 9px", fontSize: "11.5px" }}
                            onClick={() => onShowInFolder(job.outputPath!)}
                          >
                            📂 Carpeta
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        className="dl-action-btn"
                        style={{ padding: "5px 8px", fontSize: "11.5px", color: "#f87171" }}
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
