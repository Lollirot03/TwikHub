import { Dispatch, MutableRefObject, SetStateAction, lazy, Suspense, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Calendar, FolderOpen, HardDrive, Inbox, Minimize2, MoreHorizontal, Play, RefreshCw, Scissors, Search, ShieldCheck, Wrench } from "lucide-react";
const LibraryIntelligenceModal = lazy(() =>
  import("./LibraryIntelligenceModal").then((m) => ({ default: m.LibraryIntelligenceModal }))
);
import {
  AppConfig,
  DownloadProgress,
  EnabledModulesConfig,
  HistoryItem,
  OrphanCaptureItem,
  OutputFormatOption,
} from "../types/twikhub";
import { formatBytes, formatFullDuration, formatOutputLabel, formatSeconds } from "../utils/formatters";
import { DownloadLiveThumb } from "./DownloadLiveThumb";

interface QueueTabProps {
  downloads: Record<string, DownloadProgress>;
  setDownloads: Dispatch<SetStateAction<Record<string, DownloadProgress>>>;
  queueFilterStatus: "all" | "active" | "paused" | "finished" | "error";
  setQueueFilterStatus: Dispatch<SetStateAction<"all" | "active" | "paused" | "finished" | "error">>;
  queueFilterType: "all" | "video" | "vod" | "clip" | "audio" | "web";
  setQueueFilterType: Dispatch<SetStateAction<"all" | "video" | "vod" | "clip" | "audio" | "web">>;
  queueViewMode: "list" | "grid";
  setQueueViewMode: Dispatch<SetStateAction<"list" | "grid">>;
  autoSendToCompressor: boolean;
  setAutoSendToCompressor: Dispatch<SetStateAction<boolean>>;
  scanningOrphans: boolean;
  orphanCaptures: OrphanCaptureItem[];
  orphanBannerDismissed: boolean;
  setOrphanBannerDismissed: Dispatch<SetStateAction<boolean>>;
  refreshOrphanCaptures: (cfg: AppConfig | null, userTriggered?: boolean) => Promise<void>;
  handleRescueOrphan: (orphan: OrphanCaptureItem, formatOverride?: OutputFormatOption) => Promise<void>;
  handleDeleteOrphan: (orphan: OrphanCaptureItem) => Promise<void>;
  onQueueComplete: string;
  setOnQueueComplete: Dispatch<SetStateAction<string>>;
  config: AppConfig | null;
  configRef: MutableRefObject<AppConfig | null>;
  setConfig: Dispatch<SetStateAction<AppConfig | null>>;
  speedDrafts: Record<string, string>;
  setSpeedDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  handleUpdateDownloadSpeed: (downloadId: string, speedMbps: number) => Promise<void>;
  setPreviewModalMedia: (media: { path: string; title: string; duration?: string; initialTimeSeconds?: number } | null) => void;
  openRowMenuKey: string | null;
  setOpenRowMenuKey: Dispatch<SetStateAction<string | null>>;
  handleConvertLibraryVideo: (
    item: { title?: string; file_path: string },
    targetFormat: "mp4" | "mov" | "mov_pcm" | "mov_pcm24",
    stableSync?: boolean
  ) => Promise<void>;
  enqueueCompressItem: (item: { title: string; file_path: string }) => void;
  setActiveTab: (tab: any) => void;
  openBrowserUrl: (url: string) => void;
  liveTick: number;
  libraryTargetFormat: OutputFormatOption;
  setLibraryTargetFormat: Dispatch<SetStateAction<OutputFormatOption>>;
  libraryStableSync: boolean;
  setLibraryStableSync: Dispatch<SetStateAction<boolean>>;
  handlePickAndConvertExternalVideos: () => Promise<void>;
  librarySearch: string;
  setLibrarySearch: Dispatch<SetStateAction<string>>;
  selectedLibraryPaths: Record<string, boolean>;
  setSelectedLibraryPaths: Dispatch<SetStateAction<Record<string, boolean>>>;
  librarySort: "date_desc" | "date_asc" | "size_desc" | "title_asc";
  setLibrarySort: Dispatch<SetStateAction<"date_desc" | "date_asc" | "size_desc" | "title_asc">>;
  savedFilesThumbnails: Record<string, string>;
  setContextMenu: Dispatch<SetStateAction<{ visible: boolean; x: number; y: number; item: HistoryItem | any } | null>>;
  loadVideoFromPath: (path: string) => void;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
  enabledModules?: EnabledModulesConfig;
}

export function QueueTab({
  downloads,
  setDownloads,
  queueFilterStatus,
  setQueueFilterStatus,
  queueFilterType,
  setQueueFilterType,
  queueViewMode,
  setQueueViewMode,
  autoSendToCompressor,
  setAutoSendToCompressor,
  scanningOrphans,
  orphanCaptures,
  orphanBannerDismissed,
  setOrphanBannerDismissed,
  refreshOrphanCaptures,
  handleRescueOrphan,
  handleDeleteOrphan,
  onQueueComplete,
  setOnQueueComplete,
  config,
  configRef,
  setConfig,
  speedDrafts,
  setSpeedDrafts,
  handleUpdateDownloadSpeed,
  setPreviewModalMedia,
  openRowMenuKey,
  setOpenRowMenuKey,
  handleConvertLibraryVideo,
  enqueueCompressItem,
  setActiveTab,
  openBrowserUrl,
  liveTick,
  libraryTargetFormat,
  setLibraryTargetFormat,
  libraryStableSync,
  setLibraryStableSync,
  handlePickAndConvertExternalVideos,
  librarySearch,
  setLibrarySearch,
  selectedLibraryPaths,
  setSelectedLibraryPaths,
  librarySort,
  setLibrarySort,
  savedFilesThumbnails,
  setContextMenu,
  loadVideoFromPath,
  showToast,
  enabledModules,
}: QueueTabProps) {
  const showStudio = enabledModules?.clip_studio ?? true;
  const showCompressor = enabledModules?.compressor ?? true;
  const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);
  const [libraryIntelMode, setLibraryIntelMode] = useState<"search" | "triage" | null>(null);
  return (
    <div>
      <div className="dl-status-pills" style={{ marginBottom: "12px" }}>
        {[
          { id: "all", label: "Todas", count: Object.values(downloads).length },
          { id: "active", label: "Activas", count: Object.values(downloads).filter((d) => !d.is_finished && !d.status?.startsWith("Error:")).length },
          { id: "finished", label: "Completadas", count: Object.values(downloads).filter((d) => d.is_finished && !d.status?.startsWith("Error:")).length },
          { id: "error", label: "Fallidas", count: Object.values(downloads).filter((d) => d.status?.startsWith("Error:")).length },
        ].map((pill) => (
          <button
            key={pill.id}
            type="button"
            className={`dl-status-pill ${queueFilterStatus === pill.id ? "active" : ""}`}
            onClick={() => setQueueFilterStatus(pill.id as any)}
          >
            <span>{pill.label}</span>
            <span className="dl-status-count">{pill.count}</span>
          </button>
        ))}
      </div>

      {/* TOP STATS & CONTROLS TOOLBAR */}
      <div className="dl-stats-bar">
        <div className="dl-count-box">
          <span className="dl-count-big">{Object.values(downloads).length}</span>
          <span className="dl-count-label">
            descargas<br />
            <strong>{Object.values(downloads).filter((d) => !d.is_finished).length}</strong> en curso
          </span>
        </div>

        <div className="dl-toolbar-actions">
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Tipo</span>
            <select
              className="platform-select"
              style={{ padding: "5px 8px", fontSize: "12px" }}
              value={queueFilterType}
              onChange={(e) => setQueueFilterType(e.target.value as any)}
            >
              <option value="all">Todos</option>
              <option value="video">Vídeos</option>
              <option value="vod">Emisiones pasadas</option>
              <option value="clip">Clips</option>
              <option value="audio">Audio</option>
              <option value="web">Web</option>
            </select>
          </div>

          <button
            className="dl-action-btn"
            onClick={() => {
              Object.values(downloads)
                .filter((d) => !d.is_finished)
                .forEach((d) => invoke("cancel_download", { id: d.id }).catch(console.warn));
              showToast("Descargas Canceladas", "Se han cancelado las descargas en curso.", "info");
            }}
            title="Cancelar todas las descargas activas"
          >
            ✕ Cancelar todas
          </button>

          <button
            className="dl-action-btn"
            onClick={() => {
              setDownloads((prev) =>
                Object.fromEntries(Object.entries(prev).filter(([_, d]) => !d.is_finished))
              );
              showToast("Lista limpia", "Se han eliminado las descargas completadas.", "success");
            }}
            title="Limpiar descargas finalizadas de la lista"
          >
            🗑 Limpiar completadas
          </button>

          <button
            type="button"
            className="dl-action-btn"
            onClick={() => setQueueViewMode((m) => (m === "grid" ? "list" : "grid"))}
            title={queueViewMode === "grid" ? "Cambiar a vista compacta en lista" : "Cambiar a vista de tarjetas"}
          >
            {queueViewMode === "grid" ? "☰ Lista Compacta" : "▦ Tarjetas"}
          </button>

          <button
            type="button"
            className="dl-action-btn"
            style={{
              borderColor: autoSendToCompressor ? "var(--accent-theme)" : undefined,
              background: autoSendToCompressor ? "rgba(245, 165, 36, 0.14)" : undefined,
              color: autoSendToCompressor ? "var(--accent-theme)" : undefined,
            }}
            onClick={() => {
              const next = !autoSendToCompressor;
              setAutoSendToCompressor(next);
              showToast(
                next ? "Auto-envío al Compresor activado" : "Auto-envío al Compresor desactivado",
                next
                  ? "Cada descarga terminada se añadirá automáticamente a la cola del Compresor."
                  : "Las descargas terminadas ya no se enviarán automáticamente al Compresor.",
                "info"
              );
            }}
            title="Enviar automáticamente a la cola del Compresor cada descarga que termine"
          >
            🗜️ {autoSendToCompressor ? "Auto-enviar a Compresor: ON" : "Auto-enviar a Compresor"}
          </button>

          <button
            type="button"
            className="dl-action-btn"
            disabled={scanningOrphans}
            onClick={() => refreshOrphanCaptures(config, true)}
            title="Escanear capturas temporales (.capture.ts, .capture.mp4, .part) de descargas interrumpidas para rescatarlas o borrarlas"
          >
            {scanningOrphans ? "⏳ Escaneando..." : `🧹 Temporales / Rescate${orphanCaptures.length > 0 ? ` (${orphanCaptures.length})` : ""}`}
          </button>

          {/* Automated Action on Complete */}
          <div style={{ display: "flex", alignItems: "center", gap: "6px", marginLeft: "auto" }}>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Al finalizar:</span>
            <select
              className="platform-select"
              style={{ padding: "5px 8px", fontSize: "12px" }}
              value={onQueueComplete}
              onChange={(e) => {
                const val = e.target.value;
                setOnQueueComplete(val);
                const latestCfg = configRef.current || config;
                if (latestCfg) {
                  const updatedCfg = { ...latestCfg, on_queue_complete: val };
                  configRef.current = updatedCfg;
                  setConfig(updatedCfg);
                  invoke("save_config", { config: updatedCfg }).catch(console.warn);
                }
                showToast("Acción de Cola Guardada", `Al completar descargas: ${val}`, "info");
              }}
            >
              <option value="none">Ninguno</option>
              <option value="sound">🔔 Aviso sonoro</option>
              <option value="close_app">❌ Cerrar TwikHub</option>
              <option value="sleep">💤 Suspender PC</option>
              <option value="shutdown">🔌 Apagar PC (60s)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Orphan Temp Captures Rescue Banner */}
      {(() => {
        const activeTargets = new Set(
          Object.values(downloads)
            .filter((d) => !d.is_finished && d.file_path)
            .map((d) => d.file_path!.toLowerCase())
        );
        const visibleOrphans = orphanCaptures.filter((o) => !activeTargets.has(o.target_path.toLowerCase()));
        if (visibleOrphans.length === 0 || orphanBannerDismissed) return null;
        return (
          <div
            style={{
              marginTop: "12px",
              padding: "12px 14px",
              borderRadius: "10px",
              background: "rgba(245, 165, 36, 0.08)",
              border: "1px solid rgba(245, 165, 36, 0.35)",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
              <div>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#fbbf24" }}>
                  🚑 Capturas Temporales Recuperables ({visibleOrphans.length})
                </div>
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  Se detectaron archivos temporales de descargas o conversiones interrumpidas. Puedes rescatarlos a MP4/MOV sin volver a descargar o eliminarlos para liberar disco.
                </div>
              </div>
              <button
                type="button"
                className="tool-action-btn"
                style={{ padding: "4px 10px", fontSize: "12px" }}
                onClick={() => setOrphanBannerDismissed(true)}
              >
                Ocultar
              </button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {visibleOrphans.map((o) => (
                <div
                  key={o.path}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    flexWrap: "wrap",
                    padding: "8px 10px",
                    borderRadius: "8px",
                    background: "var(--bg-secondary)",
                    border: "1px solid var(--border-color)",
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-main)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={o.path}>
                      {o.file_name}
                    </div>
                    <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                      {(o.size_bytes / (1024 * 1024)).toFixed(1)} MB • Destino sugerido: {o.target_name}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="dl-action-btn"
                      onClick={() => handleRescueOrphan(o, "mov_pcm")}
                      title="Finalizar captura temporal a MOV Edición Pro (Audio PCM +faststart)"
                    >
                      🎬 Rescatar MOV PCM
                    </button>
                    <button
                      type="button"
                      className="dl-action-btn"
                      onClick={() => handleRescueOrphan(o, "mp4")}
                      title="Finalizar captura temporal a MP4 (+faststart)"
                    >
                      🚑 Rescatar MP4
                    </button>
                    <button
                      type="button"
                      className="dl-action-btn"
                      style={{ color: "#f87171", borderColor: "rgba(239,68,68,0.4)" }}
                      onClick={() => handleDeleteOrphan(o)}
                      title="Eliminar archivo temporal para liberar espacio en disco"
                    >
                      🗑 Borrar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Active & Completed Downloads Sections */}
      {(() => {
        const indexed = Object.values(downloads).map((dl, idx) => ({ dl, idx }));
        const filtered = indexed.filter(({ dl }) => {
          if (queueFilterType !== "all") {
            const ct = (dl.content_type || "").toLowerCase();
            if (queueFilterType === "web" && dl.platform !== "web" && !dl.id.startsWith("web_")) return false;
            else if (queueFilterType !== "web" && !ct.includes(queueFilterType)) return false;
          }
          if (queueFilterStatus === "active") return !dl.is_finished;
          if (queueFilterStatus === "finished") {
            return dl.is_finished && !dl.status.toLowerCase().includes("error") && !dl.is_error;
          }
          if (queueFilterStatus === "error") {
            return Boolean(dl.is_error || dl.status.toLowerCase().includes("error"));
          }
          return true;
        });

        const activeDownloads = filtered
          .filter(({ dl }) => !dl.is_finished)
          .sort((a, b) => (b.dl.added_at ?? 0) - (a.dl.added_at ?? 0) || b.idx - a.idx)
          .map(({ dl }) => dl);

        const finishedDownloads = filtered
          .filter(({ dl }) => dl.is_finished)
          .sort(
            (a, b) =>
              (b.dl.completed_at ?? b.dl.added_at ?? 0) - (a.dl.completed_at ?? a.dl.added_at ?? 0) ||
              b.idx - a.idx
          )
          .map(({ dl }) => dl);

        const renderDownloadItem = (dl: DownloadProgress) => {
          const isLiveTracking = Boolean(
            dl.update_track ||
              dl.status.toLowerCase().includes("actualización") ||
              dl.status.toLowerCase().includes("actualizando") ||
              dl.status.toLowerCase().includes("en directo") ||
              dl.status.toLowerCase().includes("en vivo") ||
              dl.status.toLowerCase().includes("microcorte") ||
              dl.content_type?.includes("Directo")
          );
          const isErr = dl.status?.startsWith("Error:") || (dl as any).is_error;
          const currentLim =
            dl.speed_limit_mbps && dl.speed_limit_mbps > 0.001
              ? Number(dl.speed_limit_mbps.toFixed(2))
              : 0;
          const draftVal = speedDrafts[dl.id] !== undefined ? speedDrafts[dl.id] : String(currentLim);
          const parsedDraft = parseFloat(draftVal);
          const hasPendingSpeedEdit =
            speedDrafts[dl.id] !== undefined &&
            Math.abs((isNaN(parsedDraft) || parsedDraft <= 0 ? 0 : parsedDraft) - currentLim) > 0.001;
          if (queueViewMode === "list") {
            return (
              <div key={dl.id} className="dl-compact-row">
                <span className={`dl-pill-platform ${dl.platform === "kick" ? "kick" : "twitch"}`} style={{ fontSize: "12px", padding: "2px 6px" }}>
                  {dl.platform === "kick" ? "Kick" : "Twitch"}
                </span>
                <span className="dl-compact-title" title={dl.title || dl.id}>{dl.title || dl.id}</span>
                <span className="dl-compact-status" style={{ color: isErr ? "#ef4444" : dl.is_finished ? "#10b981" : "var(--text-muted)" }}>
                  {!dl.is_finished && <span className="live-pulsing-dot" style={{ marginRight: "5px" }} />}
                  {dl.status}
                </span>
                <div className="dl-compact-progress">
                  <div className="dl-progress-bar-bg" style={{ height: "6px" }}>
                    <div
                      className={`dl-progress-bar-fill ${!dl.is_finished ? "is-active" : ""} ${isLiveTracking && !(dl.duration_seconds || dl.total_seconds) && !dl.is_finished ? "live-indeterminate" : ""}`}
                      style={{ width: `${Math.max(dl.percentage, isLiveTracking && !(dl.duration_seconds || dl.total_seconds) && !dl.is_finished ? 100 : 0)}%` }}
                    />
                  </div>
                  <span style={{ fontSize: "12px", color: "var(--accent-theme, #f5a524)", fontWeight: 700, minWidth: "85px", textAlign: "right" }}>
                    {dl.percentage.toFixed(0)}% • {formatBytes(dl.downloaded_bytes)}
                  </span>
                </div>
                {!dl.is_finished && !dl.id.startsWith("web_") && (
                  <div className="dl-speed-editor compact" title="Límite de velocidad (MB/s, 0 = sin límite)">
                    <span>⚡</span>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      className="dl-speed-input compact"
                      value={draftVal}
                      onChange={(e) => setSpeedDrafts((prev) => ({ ...prev, [dl.id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          const v = parseFloat(draftVal);
                          handleUpdateDownloadSpeed(dl.id, isNaN(v) || v <= 0 ? 0 : v);
                        }
                      }}
                      onBlur={() => {
                        const v = parseFloat(draftVal);
                        const clean = isNaN(v) || v <= 0 ? 0 : v;
                        if (Math.abs(clean - currentLim) > 0.001) {
                          handleUpdateDownloadSpeed(dl.id, clean);
                        } else {
                          setSpeedDrafts((prev) => {
                            const next = { ...prev };
                            delete next[dl.id];
                            return next;
                          });
                        }
                      }}
                    />
                    <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>MB/s</span>
                    {currentLim > 0 && (
                      <button
                        type="button"
                        className="dl-speed-preset-btn"
                        onClick={() => handleUpdateDownloadSpeed(dl.id, 0)}
                        title="Quitar límite de velocidad"
                      >
                        ∞
                      </button>
                    )}
                  </div>
                )}
                <div className="dl-quick-actions">
                  {dl.is_finished && dl.file_path && (
                    <button
                      type="button"
                      className="dl-quick-btn"
                      onClick={() => setPreviewModalMedia({ path: dl.file_path!, title: dl.title || "Vídeo descargado" })}
                      title="Reproducir"
                    >
                      ▶
                    </button>
                  )}
                  {!dl.is_finished && (
                    <button
                      type="button"
                      className="dl-quick-btn"
                      onClick={() => invoke("cancel_download", { id: dl.id })}
                      title="Cancelar"
                    >
                      ✕
                    </button>
                  )}
                  <div className="row-overflow-wrap" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="row-overflow-trigger compact"
                      aria-label="Más acciones"
                      title="Más acciones"
                      onClick={() =>
                        setOpenRowMenuKey((prev) =>
                          prev === `dl-${dl.id}` ? null : `dl-${dl.id}`
                        )
                      }
                    >
                      •••
                    </button>
                    {openRowMenuKey === `dl-${dl.id}` && (
                      <div className="row-overflow-menu">
                        {dl.is_finished && dl.file_path && (
                          <>
                            {/\.(ts|mkv)$/i.test(dl.file_path) && (
                              <button
                                type="button"
                                className="row-overflow-item"
                                onClick={() => {
                                  setOpenRowMenuKey(null);
                                  handleConvertLibraryVideo(
                                    { title: dl.title || "Vídeo", file_path: dl.file_path! },
                                    "mp4",
                                    false
                                  );
                                }}
                              >
                                <span>⚡</span>
                                <span>Remuxear a MP4</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="row-overflow-item"
                              onClick={() => {
                                setOpenRowMenuKey(null);
                                enqueueCompressItem({ title: dl.title || "Vídeo descargado", file_path: dl.file_path! });
                                setActiveTab("compressor");
                              }}
                            >
                              <span>🗜️</span>
                              <span>Comprimir</span>
                            </button>
                            <button
                              type="button"
                              className="row-overflow-item"
                              onClick={async () => {
                                setOpenRowMenuKey(null);
                                try {
                                  const out = await invoke<string>("extract_audio_to_format", {
                                    inputPath: dl.file_path,
                                    format: "mp3",
                                  });
                                  showToast("Audio MP3 extraído", out, "success");
                                } catch (e) {
                                  showToast("Error extrayendo MP3", String(e), "error");
                                }
                              }}
                            >
                              <span>🎵</span>
                              <span>Extraer MP3</span>
                            </button>
                            <button
                              type="button"
                              className="row-overflow-item"
                              onClick={async () => {
                                setOpenRowMenuKey(null);
                                try {
                                  const res = await invoke<{ valid: boolean; message: string }>("verify_media_integrity", {
                                    path: dl.file_path,
                                  });
                                  showToast(
                                    res.valid ? "✅ Archivo íntegro" : "⚠️ Posible daño en archivo",
                                    res.message,
                                    res.valid ? "success" : "error"
                                  );
                                } catch (e) {
                                  showToast("Error verificando", String(e), "error");
                                }
                              }}
                            >
                              <span>🔍</span>
                              <span>Verificar integridad</span>
                            </button>
                          </>
                        )}
                        {dl.file_path && (
                          <>
                            <button
                              type="button"
                              className="row-overflow-item"
                              onClick={() => {
                                setOpenRowMenuKey(null);
                                invoke("open_in_file_manager", { path: dl.file_path });
                              }}
                            >
                              <span>📂</span>
                              <span>Abrir carpeta</span>
                            </button>
                            <button
                              type="button"
                              className="row-overflow-item"
                              onClick={() => {
                                setOpenRowMenuKey(null);
                                navigator.clipboard.writeText(dl.file_path || "");
                                showToast("Ruta copiada", dl.file_path || "", "info");
                              }}
                            >
                              <span>📋</span>
                              <span>Copiar ruta</span>
                            </button>
                          </>
                        )}
                        {dl.is_finished && (
                          <button
                            type="button"
                            className="row-overflow-item danger"
                            onClick={() => {
                              setOpenRowMenuKey(null);
                              setDownloads((prev) => {
                                const copy = { ...prev };
                                delete copy[dl.id];
                                return copy;
                              });
                            }}
                          >
                            <span>🗑</span>
                            <span>Quitar de la lista</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          }
          return (
            <div key={dl.id} className="download-card-horizontal">
              {/* Top Badges & Channel Bar */}
              <div className="dl-card-top-bar">
                <div className="dl-badges-group">
                  <span className="dl-pill-type">{dl.content_type || "Vídeo"}</span>
                  <span className={`dl-pill-platform ${dl.platform === "kick" ? "kick" : "twitch"}`}>
                    {dl.platform ? (dl.platform === "kick" ? "Kick" : "Twitch") : "Twitch"}
                  </span>
                  <span className="dl-pill-res">{dl.resolution || "1080p (Fuente)"}</span>
                  <span className="dl-channel-name">{dl.channel_name || dl.title?.split(":")[0] || "Canal"}</span>
                </div>

                <div className="dl-quick-actions">
                  {dl.file_path && (
                    <button
                      className="dl-quick-btn"
                      onClick={() => invoke("open_in_file_manager", { path: dl.file_path })}
                      title="Abrir carpeta contenedora en el explorador"
                    >
                      📁
                    </button>
                  )}
                  {dl.file_path && (
                    <button
                      className="dl-quick-btn"
                      onClick={() => {
                        navigator.clipboard.writeText(dl.file_path || "");
                        showToast("Ruta copiada", dl.file_path || "", "info");
                      }}
                      title="Copiar ruta del archivo al portapapeles"
                    >
                      📋
                    </button>
                  )}
                  {!dl.is_finished && (
                    <button
                      className="dl-quick-btn"
                      onClick={() => invoke("cancel_download", { id: dl.id })}
                      title="Cancelar descarga"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>

              {/* Card Body: 2 Columns */}
              <div className="dl-card-body">
                <div
                  className="dl-thumb-col clickable-thumb"
                  onClick={() => {
                    if (dl.is_finished && dl.file_path) {
                      setPreviewModalMedia({ path: dl.file_path, title: dl.title || "Vídeo descargado" });
                    } else if (dl.channel_name) {
                      const plat = dl.platform || "twitch";
                      const url = plat === "twitch" ? `https://twitch.tv/${dl.channel_name}` : `https://kick.com/${dl.channel_name}`;
                      openBrowserUrl(url);
                    }
                  }}
                  title={dl.is_finished ? "Clic para reproducir en visor integrado" : dl.channel_name ? "Clic para abrir canal en el navegador" : "Descarga"}
                >
                  <div className="dl-thumb-fallback">
                    <div className="dl-thumb-fallback-icon">🎬</div>
                    <div className="dl-thumb-fallback-text">{dl.channel_name || "TwikHub Media"}</div>
                    <div className="dl-thumb-fallback-platform">{dl.platform === "kick" ? "KICK" : "TWITCH"}</div>
                  </div>

                  <DownloadLiveThumb
                    thumbnailUrl={dl.thumbnail_url}
                    channelLogin={dl.channel_login}
                    channelName={dl.channel_name}
                    platform={dl.platform}
                    isLiveTracking={isLiveTracking}
                    isFinished={dl.is_finished}
                    liveTick={liveTick}
                    className="dl-thumb-img"
                  />
                  <div className="thumb-hover-overlay">
                    <span>{dl.is_finished ? "▶ Reproducir" : "↗ Ver Canal"}</span>
                  </div>
                </div>

                <div className="dl-details-col">
                  <div className="dl-item-title" title={dl.title || dl.id}>
                    {dl.title || dl.id}
                  </div>
                  <div className="dl-item-meta">
                    <span>📅 {dl.created_at || new Date().toLocaleString()}</span>
                    <span>• ⏱️ {
                      (() => {
                        const totSec = dl.duration_seconds || dl.total_seconds || 0;
                        const curSec = dl.downloaded_seconds || (totSec > 0 ? (dl.percentage / 100) * totSec : 0);
                        const cStart = (dl as any).crop_start;
                        const cEnd = (dl as any).crop_end;
                        const hasCrop = (cStart !== null && cStart !== undefined) || (cEnd !== null && cEnd !== undefined);
                        const origDur = (dl as any).original_duration || totSec;

                        if (totSec > 0) {
                          return (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                              <span style={{ color: "var(--accent-theme, #f5a524)", fontFamily: "monospace", fontWeight: 700, fontSize: "13px" }}>
                                {formatFullDuration(curSec)} / {formatFullDuration(totSec)}
                              </span>
                              {hasCrop && (
                                <span
                                  style={{
                                    color: "#38bdf8",
                                    fontWeight: 700,
                                    fontSize: "12px",
                                    background: "rgba(56, 189, 248, 0.12)",
                                    padding: "2px 8px",
                                    borderRadius: "4px",
                                    border: "1px solid rgba(56, 189, 248, 0.3)",
                                    fontFamily: "monospace",
                                    letterSpacing: "0.2px"
                                  }}
                                  title={`Recorte de VOD: inicia en ${formatFullDuration(cStart ?? 0)} y finaliza en ${formatFullDuration(cEnd ?? origDur)} (Duración neta: ${formatFullDuration(totSec)})`}
                                >
                                  ✂️ Tramo: {formatFullDuration(cStart ?? 0)} ➔ {formatFullDuration(cEnd ?? origDur)}
                                </span>
                              )}
                            </span>
                          );
                        } else {
                          return (
                            <span style={{ color: "var(--accent-theme, #f5a524)", fontFamily: "monospace", fontWeight: 700, fontSize: "13px" }}>
                              {formatFullDuration(curSec)} grabados • Transmisión en curso
                            </span>
                          );
                        }
                      })()
                    }</span>
                  </div>
                  {dl.file_path && (
                    <div
                      className="dl-item-path"
                      title={`Clic para copiar: ${dl.file_path}`}
                      onClick={() => {
                        navigator.clipboard.writeText(dl.file_path || "");
                        showToast("Ruta copiada", dl.file_path || "", "info");
                      }}
                    >
                      📂 {dl.file_path}
                    </div>
                  )}
                  <div className="dl-tags-row">
                    {dl.game_name && <span className="dl-tag-game">🎮 {dl.game_name}</span>}
                    {((dl as any).crop_start !== null && (dl as any).crop_start !== undefined || (dl as any).crop_end !== null && (dl as any).crop_end !== undefined) && (
                      <span className="dl-tag-livetrack" style={{ background: "rgba(56, 189, 248, 0.15)", color: "#38bdf8", borderColor: "rgba(56, 189, 248, 0.35)" }}>
                        ✂️ Fragmento Recortado
                      </span>
                    )}
                    {isLiveTracking && <span className="dl-tag-livetrack">🔄 Seguir actualizaciones</span>}
                    {dl.status.includes("Microcorte") && (
                      <span className="dl-tag-microcut">⚠️ Fail-Safe DVR activo</span>
                    )}
                    {dl.status.includes("Grabando en directo") && (
                      <span className="dl-tag-livetrack" style={{ background: "rgba(239, 68, 68, 0.15)", color: "#f87171", borderColor: "rgba(239, 68, 68, 0.35)" }}>
                        🔴 En directo (Sincronizado)
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Progress Bar & Real-time Stats */}
              <div className="dl-progress-section">
                <div className="dl-progress-labels">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "7px", color: (dl.status?.startsWith("Error:") || (dl as any).is_error) ? "#ef4444" : dl.status.includes("Microcorte") ? "#fbbf24" : "var(--text-muted)", fontWeight: 600 }}>
                    {!dl.is_finished && <span className="live-pulsing-dot" />}
                    {dl.status}
                  </span>
                  <span style={{ color: "var(--accent-theme, #f5a524)", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    {dl.speed_mbps > 0 ? `${dl.speed_mbps.toFixed(1)} Mbps (${(dl.speed_mbps / 8).toFixed(1)} MB/s) • ` : ""}
                    {formatBytes(dl.downloaded_bytes)} • {dl.percentage.toFixed(1)}%
                  </span>
                </div>
                <div className="dl-progress-bar-bg">
                  <div
                    className={`dl-progress-bar-fill ${!dl.is_finished ? "is-active" : ""} ${isLiveTracking && !(dl.duration_seconds || dl.total_seconds) && !dl.is_finished ? "live-indeterminate" : ""}`}
                    style={{ width: `${Math.max(dl.percentage, isLiveTracking && !(dl.duration_seconds || dl.total_seconds) && !dl.is_finished ? 100 : 0)}%` }}
                  />
                </div>
              </div>

              {/* Bottom Controls */}
              <div className="dl-bottom-row">
                {!dl.is_finished ? (
                  <>
                    {!dl.id.startsWith("web_") && !dl.id.startsWith("conv_") && !dl.id.startsWith("rescue_") && (
                      <div className="dl-speed-editor" title="Editar límite de velocidad en MB/s mientras se descarga (0 = sin límite)">
                        <span className="dl-speed-label">⚡ Límite:</span>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          className="dl-speed-input"
                          value={draftVal}
                          onChange={(e) => setSpeedDrafts((prev) => ({ ...prev, [dl.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              const v = parseFloat(draftVal);
                              handleUpdateDownloadSpeed(dl.id, isNaN(v) || v <= 0 ? 0 : v);
                            } else if (e.key === "Escape") {
                              setSpeedDrafts((prev) => {
                                const next = { ...prev };
                                delete next[dl.id];
                                return next;
                              });
                            }
                          }}
                          onBlur={() => {
                            const v = parseFloat(draftVal);
                            const clean = isNaN(v) || v <= 0 ? 0 : v;
                            if (Math.abs(clean - currentLim) > 0.001) {
                              handleUpdateDownloadSpeed(dl.id, clean);
                            } else {
                              setSpeedDrafts((prev) => {
                                const next = { ...prev };
                                delete next[dl.id];
                                return next;
                              });
                            }
                          }}
                        />
                        <span className="dl-speed-unit">MB/s</span>
                        <span className="dl-speed-mbps">
                          {currentLim > 0 ? `(~${(currentLim * 8).toFixed(1)} Mbps)` : "(Sin límite)"}
                        </span>
                        {hasPendingSpeedEdit && (
                          <button
                            type="button"
                            className="dl-speed-preset-btn active"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              const v = parseFloat(draftVal);
                              handleUpdateDownloadSpeed(dl.id, isNaN(v) || v <= 0 ? 0 : v);
                            }}
                          >
                            Aplicar
                          </button>
                        )}
                        <div className="dl-speed-presets">
                          {[0, 1, 2.5, 5, 10].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              className={`dl-speed-preset-btn ${Math.abs(currentLim - preset) < 0.01 ? "active" : ""}`}
                              onClick={() => handleUpdateDownloadSpeed(dl.id, preset)}
                              title={preset === 0 ? "Sin límite de velocidad" : `Limitar a ${preset} MB/s (~${preset * 8} Mbps)`}
                            >
                              {preset === 0 ? "∞" : `${preset}`}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {!dl.id.startsWith("conv_") && !dl.id.startsWith("rescue_") && !dl.id.startsWith("web_") && (
                      <button
                        className="dl-action-btn"
                        onClick={() => {
                          invoke("stop_and_save_download", { id: dl.id });
                          showToast("Finalizando Grabación", `Cerrando limpiamente y optimizando ${dl.title || dl.id}...`, "info");
                        }}
                        title="Detiene la grabación/descarga actual limpiamente, vacía buffers y finaliza el archivo (+faststart)"
                      >
                        ⏹ Detener y Guardar
                      </button>
                    )}
                    <button
                      className="dl-action-btn"
                      onClick={() => {
                        invoke("cancel_download", { id: dl.id });
                        showToast(
                          "Deteniendo y guardando",
                          `Guardando lo descargado hasta ahora de ${dl.title || dl.id}...`,
                          "info"
                        );
                      }}
                      title="Detiene la descarga y guarda en disco todo lo que ya se descargó hasta este momento"
                    >
                      ✕ Cancelar y Guardar
                    </button>
                  </>
                ) : (dl.status?.startsWith("Error:") || (dl as any).is_error) ? (
                  <>
                    <span style={{ fontSize: "12px", color: "var(--danger, #ef4444)", fontWeight: 700, marginRight: "auto" }}>
                      ❌ Error en la descarga
                    </span>
                    <button
                      className="dl-action-btn"
                      style={{ borderColor: "rgba(239, 68, 68, 0.4)", color: "#ef4444" }}
                      onClick={() => {
                        setDownloads((prev) => {
                          const copy = { ...prev };
                          delete copy[dl.id];
                          return copy;
                        });
                      }}
                      title="Eliminar de la lista de descargas"
                    >
                      🗑 Quitar de la lista
                    </button>
                  </>
                ) : (
                  <>
                    <span style={{ fontSize: "12px", color: "var(--success)", fontWeight: 700, marginRight: "auto" }}>
                      ✅ Completado con éxito
                    </span>
                    {dl.file_path && (
                      <button
                        className="dl-action-btn"
                        onClick={() => setPreviewModalMedia({ path: dl.file_path!, title: dl.title || "Vídeo descargado" })}
                      >
                        ▶ Reproducir
                      </button>
                    )}
                    {dl.file_path && (
                      <button
                        className="dl-action-btn"
                        onClick={() => {
                          enqueueCompressItem({ title: dl.title || "Vídeo descargado", file_path: dl.file_path! });
                          setActiveTab("compressor");
                        }}
                        title="Enviar este vídeo a la cola del Compresor para reducir su peso"
                      >
                        🗜️ Comprimir
                      </button>
                    )}
                    {dl.file_path && (
                      <button
                        className="dl-action-btn"
                        onClick={() => invoke("open_in_file_manager", { path: dl.file_path })}
                      >
                        📂 Abrir carpeta
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        };

        const showActiveSection = queueFilterStatus === "all" || queueFilterStatus === "active";
        const showFinishedSection =
          finishedDownloads.length > 0 ||
          queueFilterStatus === "finished" ||
          queueFilterStatus === "error";

        return (
          <div style={{ marginTop: "10px" }}>
            {Object.keys(downloads).length === 0 ? (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                  <h3 style={{ fontSize: "13.5px", fontWeight: 700, margin: 0, color: "var(--accent-theme, #f5a524)" }}>
                    EN CURSO · 0
                  </h3>
                </div>
                <div style={{ color: "var(--text-muted)", fontSize: "13px", padding: "18px 0", textAlign: "center", background: "var(--bg-card)", borderRadius: "10px", border: "1px solid var(--border-color)" }}>
                  No hay descargas activas en este momento. Las descargas iniciadas aparecerán aquí con seguimiento en tiempo real.
                </div>
              </>
            ) : (
              <>
                {showActiveSection && (
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                      <h3 style={{ fontSize: "13.5px", fontWeight: 700, margin: 0, color: "var(--accent-theme, #f5a524)" }}>
                        EN CURSO · {activeDownloads.length}
                      </h3>
                    </div>
                    {activeDownloads.length > 0 ? (
                      <div>{activeDownloads.map(renderDownloadItem)}</div>
                    ) : (
                      <div style={{ color: "var(--text-muted)", fontSize: "12.5px", padding: "10px 14px", background: "var(--bg-card)", borderRadius: "8px", border: "1px solid var(--border-color)" }}>
                        No hay descargas en curso en este momento.
                      </div>
                    )}
                  </div>
                )}

                {showFinishedSection && (
                  <div style={{ marginTop: showActiveSection ? "18px" : "0px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                      <h3
                        style={{
                          fontSize: "13.5px",
                          fontWeight: 700,
                          margin: 0,
                          color: queueFilterStatus === "error" ? "#ef4444" : "#10b981",
                        }}
                      >
                        {queueFilterStatus === "error" ? "CON ERROR" : "FINALIZADAS"} · {finishedDownloads.length}
                      </h3>
                    </div>
                    {finishedDownloads.length > 0 ? (
                      <div>{finishedDownloads.map(renderDownloadItem)}</div>
                    ) : (
                      <div style={{ color: "var(--text-muted)", fontSize: "12.5px", padding: "12px 14px", background: "var(--bg-card)", borderRadius: "8px", border: "1px solid var(--border-color)" }}>
                        {queueFilterStatus === "error"
                          ? "No hay descargas con error."
                          : "No hay descargas finalizadas todavía."}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })()}

      {/* Archivos Guardados & Exportados (Library) */}
      <div style={{ marginTop: "28px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "10px", flexWrap: "wrap" }}>
          <h3 style={{ fontSize: "14px", fontWeight: 700, color: "#fff", margin: 0 }}>
            Archivos Guardados y Exportados ({config?.history?.length || 0})
          </h3>
          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
            <select
              className="platform-select"
              style={{ padding: "5px 8px", fontSize: "12px" }}
              value={libraryTargetFormat}
              onChange={(e) => setLibraryTargetFormat(e.target.value as OutputFormatOption)}
              title="Formato de destino para convertir vídeos externos o selección múltiple"
            >
              <option value="mov_pcm">🎬 MOV Edición Pro (PCM 16-bit)</option>
              <option value="mov_pcm24">🎚️ MOV Studio (PCM 24-bit)</option>
              <option value="mov">🎞️ MOV Copy (+faststart)</option>
              <option value="mp4">🔧 MP4 (+faststart)</option>
            </select>
            <label
              style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: "12px", color: "var(--text-muted)", cursor: "pointer" }}
              title="Forzar FPS constante (CFR) y resincronización total al convertir"
            >
              <input
                type="checkbox"
                checked={libraryStableSync}
                onChange={(e) => setLibraryStableSync(e.target.checked)}
              />
              <span>🛡️ CFR</span>
            </label>
            <button
              type="button"
              className="tool-action-btn"
              style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
              onClick={() => setLibraryIntelMode("search")}
              title="Buscar frases habladas en tus archivos .srt/.vtt y abrir el vídeo en ese segundo"
            >
              <Search size={13} />
              <span>Buscar Palabra Hablada</span>
            </button>
            <button
              type="button"
              className="tool-action-btn"
              style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
              onClick={() => setLibraryIntelMode("triage")}
              title="Clasificar clips rápidamente con teclado (1, 2, E, Supr)"
            >
              <Inbox size={13} />
              <span>Inbox de Triaje</span>
            </button>
            <button
              type="button"
              className="tool-action-btn"
              style={{ padding: "5px 10px", fontSize: "12px", borderColor: "rgba(245, 165, 36, 0.45)", color: "#fbbf24" }}
              onClick={handlePickAndConvertExternalVideos}
              title="Seleccionar uno o varios vídeos de cualquier carpeta del PC para convertir/reparar en cola en segundo plano"
            >
              📂 Convertir vídeo(s) del PC...
            </button>
            {config?.download_dir && (
              <button
                className="tool-action-btn"
                style={{ padding: "4px 10px", fontSize: "12px" }}
                onClick={() => invoke("open_in_file_manager", { path: config.download_dir })}
                title="Abrir carpeta de descargas en el Explorador de Windows"
              >
                📂 Abrir Carpeta de Descargas
              </button>
            )}
          </div>
        </div>

        {/* Search, Batch Convert & Sort Toolbar for Library */}
        <div style={{ display: "flex", gap: "10px", alignItems: "center", marginBottom: "14px", flexWrap: "wrap" }}>
          <input
            type="text"
            className="search-input"
            style={{ flex: 1, minWidth: "200px", padding: "6px 12px", fontSize: "12.5px" }}
            placeholder="Filtrar biblioteca por título..."
            value={librarySearch}
            onChange={(e) => setLibrarySearch(e.target.value)}
          />
          {(() => {
            const selectedPaths = Object.keys(selectedLibraryPaths).filter((p) => selectedLibraryPaths[p]);
            if (selectedPaths.length === 0) return null;
            return (
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <button
                  type="button"
                  className="dl-action-btn"
                  style={{ borderColor: "var(--accent-amber)", color: "#fbbf24", fontWeight: 700 }}
                  onClick={async () => {
                    const toConvert = (config?.history || []).filter((h) => selectedPaths.includes(h.file_path));
                    setSelectedLibraryPaths({});
                    for (const item of toConvert) {
                      await handleConvertLibraryVideo(item, libraryTargetFormat as any, libraryStableSync);
                    }
                  }}
                >
                  ⚡ Convertir {selectedPaths.length} a {formatOutputLabel(libraryTargetFormat)}
                </button>
                <button
                  type="button"
                  className="dl-action-btn"
                  onClick={() => setSelectedLibraryPaths({})}
                >
                  Limpiar ({selectedPaths.length})
                </button>
              </div>
            );
          })()}
          <select
            className="platform-select"
            style={{ padding: "6px 10px", fontSize: "12px", minWidth: "170px" }}
            value={librarySort}
            onChange={(e) => setLibrarySort(e.target.value as any)}
          >
            <option value="date_desc">📅 Fecha (Más recientes)</option>
            <option value="date_asc">📅 Fecha (Más antiguos)</option>
            <option value="size_desc">💾 Tamaño (Mayor a menor)</option>
            <option value="title_asc">🔤 Título (A - Z)</option>
          </select>
        </div>

        {(!config?.history || config.history.length === 0) ? (
          <div style={{ color: "var(--text-muted)", fontSize: "13px", padding: "16px 0" }}>
            No hay archivos en el historial reciente de descargas. Los vídeos y clips exportados aparecerán aquí con miniaturas extraídas.
          </div>
        ) : (() => {
          let items = [...config.history];
          if (librarySearch.trim()) {
            const q = librarySearch.toLowerCase();
            items = items.filter((i) => i.title.toLowerCase().includes(q) || i.file_path.toLowerCase().includes(q));
          }
          items.sort((a, b) => {
            if (librarySort === "date_desc") return (b.date || "").localeCompare(a.date || "");
            if (librarySort === "date_asc") return (a.date || "").localeCompare(b.date || "");
            if (librarySort === "size_desc") return (b.file_size_bytes || 0) - (a.file_size_bytes || 0);
            if (librarySort === "title_asc") return a.title.localeCompare(b.title);
            return 0;
          });

          if (items.length === 0) {
            return (
              <div style={{ color: "var(--text-muted)", fontSize: "13px", padding: "16px 0" }}>
                No se encontraron archivos en la biblioteca que coincidan con la búsqueda.
              </div>
            );
          }

          return queueViewMode === "grid" ? (
            <div className="media-cards-grid">
              {items.map((item) => {
                const thumb = savedFilesThumbnails[item.file_path];
                const isChecked = Boolean(selectedLibraryPaths[item.file_path]);
                return (
                  <div
                    key={item.id}
                    className="media-card"
                    style={isChecked ? { outline: "2px solid var(--accent-amber)", outlineOffset: "-2px" } : undefined}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ visible: true, x: e.clientX, y: e.clientY, item });
                    }}
                  >
                    <div
                      className="media-card-thumb-wrap"
                      onClick={() =>
                        setPreviewModalMedia({
                          path: item.file_path,
                          title: item.title,
                          duration: formatSeconds(item.duration_seconds),
                        })
                      }
                    >
                      {thumb && thumb !== "NONE" ? (
                        <img
                          src={thumb}
                          className="media-card-thumb"
                          alt={item.title}
                          onError={(e) => {
                            e.currentTarget.style.display = "none";
                          }}
                        />
                      ) : (
                        <div style={{ width: "100%", height: "100%", background: "linear-gradient(135deg, #181824 0%, #101016 100%)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "4px", color: "var(--text-muted)" }}>
                          <span style={{ fontSize: "24px" }}>🎬</span>
                          <span style={{ fontSize: "12px", color: "#a1a1aa" }}>Vídeo Local</span>
                        </div>
                      )}
                      <div className="media-card-overlay-btn" title="Reproducir vídeo en reproductor integrado">▶</div>
                      <label
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          position: "absolute",
                          top: "8px",
                          right: "8px",
                          zIndex: 5,
                          background: "rgba(0,0,0,0.7)",
                          borderRadius: "5px",
                          padding: "2px 5px",
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                        }}
                        title="Seleccionar para conversión en lote"
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) =>
                            setSelectedLibraryPaths((prev) => ({
                              ...prev,
                              [item.file_path]: e.target.checked,
                            }))
                          }
                        />
                      </label>
                      <div className="media-badge-top-left">
                        {item.file_path.split(".").pop()?.toUpperCase() || "MP4"}
                      </div>
                      {item.duration_seconds > 0 && (
                        <div className="media-badge-bottom-right">{formatSeconds(item.duration_seconds)}</div>
                      )}
                    </div>
                    <div className="media-card-body">
                      <div className="media-card-title" title={item.title}>{item.title}</div>
                      <div className="media-card-meta" style={{ fontVariantNumeric: "tabular-nums" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                          <HardDrive size={12} /> {(item.file_size_bytes / (1024 * 1024)).toFixed(1)} MB
                        </span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                          <Calendar size={12} /> {item.date}
                        </span>
                      </div>
                      <div className="media-card-actions">
                        <button
                          className="card-action-btn primary"
                          style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px" }}
                          onClick={() =>
                            setPreviewModalMedia({
                              path: item.file_path,
                              title: item.title,
                              duration: formatSeconds(item.duration_seconds),
                            })
                          }
                          title="Reproducir en visor integrado de TwikHub"
                        >
                          <Play size={13} />
                          <span>Ver</span>
                        </button>
                        {showStudio && (
                          <button
                            className="card-action-btn"
                            style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "5px" }}
                            onClick={() => {
                              setActiveTab("clip_studio");
                              loadVideoFromPath(item.file_path);
                            }}
                            title="Enviar al editor de clips 9:16"
                          >
                            <Scissors size={13} />
                            <span>Studio</span>
                          </button>
                        )}
                        <div className="row-overflow-wrap" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="row-overflow-trigger"
                            aria-label="Más acciones"
                            title="Comprimir, convertir o abrir carpeta"
                            onClick={() =>
                              setOpenCardMenuId((prev) => (prev === item.id ? null : item.id))
                            }
                          >
                            <MoreHorizontal size={15} />
                          </button>
                          {openCardMenuId === item.id && (
                            <div className="row-overflow-menu">
                              {showCompressor && (
                                <button
                                  type="button"
                                  className="row-overflow-item"
                                  onClick={() => {
                                    setOpenCardMenuId(null);
                                    enqueueCompressItem({ title: item.title, file_path: item.file_path });
                                    setActiveTab("compressor");
                                  }}
                                >
                                  <Minimize2 size={14} />
                                  <span>Comprimir</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="row-overflow-item"
                                onClick={() => {
                                  setOpenCardMenuId(null);
                                  handleConvertLibraryVideo(item, libraryTargetFormat as any, libraryStableSync);
                                }}
                              >
                                <RefreshCw size={14} />
                                <span>Convertir a {formatOutputLabel(libraryTargetFormat)}</span>
                              </button>
                              <button
                                type="button"
                                className="row-overflow-item"
                                onClick={async () => {
                                  setOpenCardMenuId(null);
                                  try {
                                    const res = await invoke<{ valid: boolean; message: string }>("verify_media_integrity", {
                                      path: item.file_path,
                                    });
                                    showToast(
                                      res.valid ? "Integridad verificada" : "Archivo con posibles daños",
                                      res.message,
                                      res.valid ? "success" : "error"
                                    );
                                  } catch (err: any) {
                                    showToast("Error al verificar", String(err), "error");
                                  }
                                }}
                              >
                                <ShieldCheck size={14} />
                                <span>Verificar integridad</span>
                              </button>
                              <button
                                type="button"
                                className="row-overflow-item"
                                onClick={async () => {
                                  setOpenCardMenuId(null);
                                  showToast("Reparando vídeo...", "Remuxando sin recodificar con FFmpeg...", "info");
                                  try {
                                    const outPath = await invoke<string>("repair_media_file", {
                                      path: item.file_path,
                                    });
                                    showToast("Archivo reparado", `Guardado como: ${outPath}`, "success");
                                  } catch (err: any) {
                                    showToast("Error al reparar", String(err), "error");
                                  }
                                }}
                              >
                                <Wrench size={14} />
                                <span>Reparar (Remux)</span>
                              </button>
                              <button
                                type="button"
                                className="row-overflow-item"
                                onClick={() => {
                                  setOpenCardMenuId(null);
                                  invoke("open_in_file_manager", { path: item.file_path });
                                }}
                              >
                                <FolderOpen size={14} />
                                <span>Abrir carpeta</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {items.map((item) => {
                const isChecked = Boolean(selectedLibraryPaths[item.file_path]);
                return (
                  <div
                    key={item.id}
                    className="download-item"
                    style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", border: isChecked ? "1px solid var(--accent-amber)" : undefined }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ visible: true, x: e.clientX, y: e.clientY, item });
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0, flex: 1 }}>
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) =>
                          setSelectedLibraryPaths((prev) => ({
                            ...prev,
                            [item.file_path]: e.target.checked,
                          }))
                        }
                      />
                      <span style={{ fontSize: "20px" }}>🎬</span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: "13px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {item.title}
                        </div>
                        <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "2px" }}>
                          {(item.file_size_bytes / (1024 * 1024)).toFixed(1)} MB • {item.date} • {formatSeconds(item.duration_seconds)}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: "6px" }}>
                      <button
                        className="tool-action-btn"
                        style={{ padding: "5px 10px" }}
                        onClick={() =>
                          setPreviewModalMedia({
                            path: item.file_path,
                            title: item.title,
                            duration: formatSeconds(item.duration_seconds),
                          })
                        }
                      >
                        ▶ Reproducir
                      </button>
                      <button className="tool-action-btn" style={{ padding: "5px 10px" }} onClick={() => { setActiveTab("clip_studio"); loadVideoFromPath(item.file_path); }}>
                        ✂️ Clip Studio
                      </button>
                      <button
                        className="tool-action-btn"
                        style={{ padding: "5px 10px" }}
                        onClick={() => {
                          enqueueCompressItem({ title: item.title, file_path: item.file_path });
                          setActiveTab("compressor");
                        }}
                        title="Enviar a la cola del Compresor"
                      >
                        🗜️ Comprimir
                      </button>
                      <button
                        className="tool-action-btn"
                        style={{ padding: "5px 10px" }}
                        onClick={() => handleConvertLibraryVideo(item, libraryTargetFormat as any, libraryStableSync)}
                        title={`Encolar conversión a ${formatOutputLabel(libraryTargetFormat)}`}
                      >
                        🎬 Convertir
                      </button>
                      <button className="tool-action-btn" style={{ padding: "5px 10px" }} onClick={() => invoke("open_in_file_manager", { path: item.file_path })}>
                        📂 Carpeta
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}
      </div>

      {libraryIntelMode && (
        <Suspense fallback={null}>
          <LibraryIntelligenceModal
            mode={libraryIntelMode}
            onClose={() => setLibraryIntelMode(null)}
            folders={[
              config?.download_dir || "",
              config?.stream_download_dir || "",
              config?.vod_download_dir || "",
              config?.clip_download_dir || "",
            ]}
            historyItems={config?.history || []}
            onPlayAtTime={(path, title, timeSeconds) => {
              setPreviewModalMedia({ path, title, initialTimeSeconds: timeSeconds });
            }}
            onEditInStudio={(path) => {
              setActiveTab("clip_studio");
              loadVideoFromPath(path);
            }}
            onUpdateHistoryItemPath={(oldPath, newPath) => {
              if (!config) return;
              const nextHistory = newPath
                ? (config.history || []).map((h) =>
                    h.file_path === oldPath ? { ...h, file_path: newPath } : h
                  )
                : (config.history || []).filter((h) => h.file_path !== oldPath);
              const nextCfg = { ...config, history: nextHistory };
              setConfig(nextCfg);
              configRef.current = nextCfg;
              invoke("save_config", { config: nextCfg }).catch(console.warn);
            }}
            showToast={showToast}
          />
        </Suspense>
      )}
    </div>
  );
}
