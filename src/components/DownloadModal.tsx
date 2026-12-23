import { Dispatch, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Calendar, Clock, Download, Film, X } from "lucide-react";
import { AppConfig, DownloadModalState, OutputFormatOption } from "../types/twikhub";
import { formatSeconds, getFormatFileExt } from "../utils/formatters";

interface DownloadModalProps {
  downloadModal: DownloadModalState;
  setDownloadModal: Dispatch<SetStateAction<DownloadModalState>>;
  config: AppConfig | null;
  setConfig: Dispatch<SetStateAction<AppConfig | null>>;
  onConfirm: () => void;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

export function DownloadModal({
  downloadModal,
  setDownloadModal,
  config,
  setConfig,
  onConfirm,
  showToast,
}: DownloadModalProps) {
  if (!downloadModal.isOpen) return null;

  const persistDirForType = (dir: string) => {
    if (!config || !dir) return;
    const newCfg = { ...config };
    if (downloadModal.type === "vod") newCfg.vod_download_dir = dir;
    else if (downloadModal.type === "clip") newCfg.clip_download_dir = dir;
    else if (downloadModal.type === "stream") newCfg.stream_download_dir = dir;
    else newCfg.download_dir = dir;
    setConfig(newCfg);
    invoke("save_config", { config: newCfg }).catch(console.warn);
  };

  return (
    <div className="modal-backdrop" onClick={() => setDownloadModal((prev) => ({ ...prev, isOpen: false }))}>
      <div className="download-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <Download size={16} />
            <span>Descargar Vídeo</span>
          </h3>
          <button className="btn-cancel" onClick={() => setDownloadModal((prev) => ({ ...prev, isOpen: false }))} aria-label="Cerrar">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          {/* Compact Horizontal Header (saves vertical space so form & actions fit without scroll) */}
          <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "12px", padding: "10px", borderRadius: "10px", background: "var(--bg-secondary)", border: "1px solid var(--border-color)" }}>
            <div style={{ position: "relative", width: "120px", height: "68px", borderRadius: "8px", overflow: "hidden", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg, #181824 0%, #101016 100%)" }}>
              <Film size={20} style={{ color: "var(--text-muted)" }} />
              {downloadModal.thumbnailUrl ? (
                <img
                  src={downloadModal.thumbnailUrl}
                  alt=""
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (!img.dataset.retried && downloadModal.channelLogin && downloadModal.platform !== "kick") {
                      img.dataset.retried = "1";
                      img.src = `https://static-cdn.jtvnw.net/previews-ttv/live_user_${downloadModal.channelLogin.toLowerCase()}-640x360.jpg`;
                    } else {
                      img.style.display = "none";
                    }
                  }}
                />
              ) : null}
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="modal-meta-title" style={{ fontSize: "13.5px", marginBottom: "4px" }}>{downloadModal.title}</div>
              <div className="modal-meta-sub" style={{ fontSize: "12px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <Calendar size={12} /> {downloadModal.createdAt}
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontVariantNumeric: "tabular-nums" }}>
                  <Clock size={12} /> {formatSeconds(downloadModal.durationSeconds)}
                </span>
              </div>
            </div>
          </div>

          <div className="modal-form-row">
            <span className="modal-label">Directorio:</span>
            <div className="modal-input-group">
              <input
                type="text"
                className="search-input"
                value={downloadModal.outputDir}
                onChange={(e) => setDownloadModal((prev) => ({ ...prev, outputDir: e.target.value }))}
                onBlur={(e) => persistDirForType(e.target.value.trim())}
                placeholder="Ruta de guardado..."
              />
              <button
                className="btn-thumb-save"
                title={`Seleccionar otra carpeta (se recordará para descargas de ${downloadModal.type === "vod" ? "VODs" : downloadModal.type === "clip" ? "Clips" : "Directos"})`}
                onClick={async () => {
                  const f = await invoke<string | null>("open_folder_dialog");
                  if (f) {
                    setDownloadModal((prev) => ({ ...prev, outputDir: f }));
                    persistDirForType(f);
                    showToast("Ruta Recordada", `Se guardó "${f}" para ${downloadModal.type.toUpperCase()}.`, "success");
                  }
                }}
              >
                Examinar...
              </button>
            </div>
          </div>

          <div className="modal-filename-section">
            <div className="modal-filename-header">
              <span className="modal-label" style={{ fontWeight: 600 }}>Nombre del archivo:</span>
              <div className="modal-filename-actions">
                <button
                  type="button"
                  className="btn-filename-util"
                  onClick={() => setDownloadModal((prev) => ({ ...prev, filename: "" }))}
                  title="Borrar todo para escribir tu propio nombre"
                >
                  ✕ Limpiar
                </button>
                <button
                  type="button"
                  className="btn-filename-util"
                  onClick={() => {
                    setDownloadModal((prev) => ({
                      ...prev,
                      filename: prev.suggestedFilename || `[${prev.channelLogin || "stream"}]_${prev.title.substring(0, 35)}_${Date.now()}`,
                    }));
                  }}
                  title="Restaurar nombre sugerido por plantilla"
                >
                  ↺ Sugerido
                </button>
              </div>
            </div>

            <div className="modal-filename-input-wrap">
              <input
                type="text"
                className="search-input filename-input-field"
                placeholder="Escribe el nombre del archivo..."
                value={downloadModal.filename}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/[/\\?%*:|"<>]/g, "");
                  setDownloadModal((prev) => ({ ...prev, filename: cleaned }));
                }}
              />
              <span className="filename-ext-badge">.{getFormatFileExt(downloadModal.format)}</span>
            </div>

            <div className="filename-tags-row">
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>Añadir rápido:</span>
              <button
                type="button"
                className="filename-chip-btn"
                onClick={() => {
                  const streamer = downloadModal.channelDisplayName || downloadModal.channelLogin;
                  setDownloadModal((prev) => ({
                    ...prev,
                    filename: prev.filename ? `${prev.filename}_[${streamer}]` : `[${streamer}]`,
                  }));
                }}
              >
                + Streamer
              </button>
              <button
                type="button"
                className="filename-chip-btn"
                onClick={() => {
                  const cleanTitle = downloadModal.title.replace(/[/\\?%*:|"<>]/g, "").substring(0, 35).trim();
                  setDownloadModal((prev) => ({
                    ...prev,
                    filename: prev.filename ? `${prev.filename}_${cleanTitle}` : cleanTitle,
                  }));
                }}
              >
                + Título
              </button>
              <button
                type="button"
                className="filename-chip-btn"
                onClick={() => {
                  const today = new Date().toISOString().slice(0, 10);
                  setDownloadModal((prev) => ({
                    ...prev,
                    filename: prev.filename ? `${prev.filename}_${today}` : today,
                  }));
                }}
              >
                + Fecha
              </button>
              <button
                type="button"
                className="filename-chip-btn"
                onClick={() => {
                  const res = downloadModal.selectedResolution || "1080p60";
                  setDownloadModal((prev) => ({
                    ...prev,
                    filename: prev.filename ? `${prev.filename}_${res}` : res,
                  }));
                }}
              >
                + Calidad ({downloadModal.selectedResolution})
              </button>
            </div>

            <div className="filename-preview-box">
              <div className="preview-row">
                <span className="preview-label">📁 Destino:</span>
                <span className="preview-val" title={downloadModal.outputDir}>{downloadModal.outputDir || "Carpeta predeterminada"}</span>
              </div>
              <div className="preview-row">
                <span className="preview-label">📄 Archivo:</span>
                <span className="preview-val highlight" title={`${downloadModal.filename || "sin_nombre"}.${getFormatFileExt(downloadModal.format)}`}>
                  {downloadModal.filename ? `${downloadModal.filename}.${getFormatFileExt(downloadModal.format)}` : <em style={{ color: "#ef4444" }}>Introduce un nombre de archivo</em>}
                </span>
              </div>
            </div>
          </div>

          {downloadModal.availableQualities.length > 0 && (
            <div className="modal-form-row">
              <span className="modal-label">Calidad:</span>
              <select
                className="platform-select"
                value={downloadModal.selectedQualityUrl}
                onChange={(e) => {
                  const chosen = downloadModal.availableQualities.find((q) => q.url === e.target.value);
                  if (!chosen) return;
                  setDownloadModal((prev) => {
                    const prevTag = `[${prev.selectedResolution}]`;
                    const nextFilename =
                      prev.selectedResolution && prev.filename.includes(prevTag)
                        ? prev.filename.replace(prevTag, `[${chosen.name}]`)
                        : prev.filename;
                    return {
                      ...prev,
                      selectedQualityUrl: chosen.url,
                      selectedResolution: chosen.name,
                      filename: nextFilename,
                    };
                  });
                }}
              >
                {downloadModal.availableQualities.map((q) => (
                  <option key={`${q.name}-${q.url}`} value={q.url}>
                    {q.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="modal-form-row">
            <span className="modal-label">Formato:</span>
            <select
              className="platform-select"
              value={downloadModal.format}
              onChange={(e) => setDownloadModal((prev) => ({ ...prev, format: e.target.value as OutputFormatOption }))}
            >
              <option value="mp4">mp4 (Universal • Rápido Copy)</option>
              <option value="mov">mov (QuickTime • Rápido Copy)</option>
              <option value="mov_pcm">mov (Audio PCM 16-bit • Linux / Máx. compatibilidad)</option>
              <option value="mov_pcm24">mov (Audio PCM 24-bit • Legado / Archivo grande)</option>
              <option value="mkv">mkv (Matroska • 0 espera)</option>
              <option value="ts">ts (MPEG-TS • Directo)</option>
            </select>
          </div>

          <fieldset className="modal-fieldset">
            <legend>Recortar / Desde el inicio de la descarga</legend>
            <div className="crop-row">
              <span style={{ width: "30px", fontWeight: 600 }}>De</span>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="radio"
                  name="cropDe"
                  checked={downloadModal.cropFromType === "start"}
                  onChange={() => setDownloadModal((prev) => ({ ...prev, cropFromType: "start" }))}
                />
                <span>Inicio</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="radio"
                  name="cropDe"
                  checked={downloadModal.cropFromType === "custom"}
                  onChange={() => setDownloadModal((prev) => ({ ...prev, cropFromType: "custom" }))}
                />
              </label>
              <div className="crop-spin-group">
                <input
                  type="number"
                  className="time-input-spinbox"
                  disabled={downloadModal.cropFromType === "start"}
                  value={downloadModal.cropFromH}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, cropFromH: parseInt(e.target.value) || 0 }))}
                />
                <span>:</span>
                <input
                  type="number"
                  className="time-input-spinbox"
                  disabled={downloadModal.cropFromType === "start"}
                  value={downloadModal.cropFromM}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, cropFromM: parseInt(e.target.value) || 0 }))}
                />
                <span>:</span>
                <input
                  type="number"
                  className="time-input-spinbox"
                  disabled={downloadModal.cropFromType === "start"}
                  value={downloadModal.cropFromS}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, cropFromS: parseInt(e.target.value) || 0 }))}
                />
              </div>
            </div>

            <div className="crop-row">
              <span style={{ width: "30px", fontWeight: 600 }}>A</span>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="radio"
                  name="cropA"
                  checked={downloadModal.cropToType === "end"}
                  onChange={() => setDownloadModal((prev) => ({ ...prev, cropToType: "end" }))}
                />
                <span>Fin</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  type="radio"
                  name="cropA"
                  checked={downloadModal.cropToType === "custom"}
                  onChange={() => setDownloadModal((prev) => ({ ...prev, cropToType: "custom" }))}
                />
              </label>
              <div className="crop-spin-group">
                <input
                  type="number"
                  className="time-input-spinbox"
                  disabled={downloadModal.cropToType === "end"}
                  value={downloadModal.cropToH}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, cropToH: parseInt(e.target.value) || 0 }))}
                />
                <span>:</span>
                <input
                  type="number"
                  className="time-input-spinbox"
                  disabled={downloadModal.cropToType === "end"}
                  value={downloadModal.cropToM}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, cropToM: parseInt(e.target.value) || 0 }))}
                />
                <span>:</span>
                <input
                  type="number"
                  className="time-input-spinbox"
                  disabled={downloadModal.cropToType === "end"}
                  value={downloadModal.cropToS}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, cropToS: parseInt(e.target.value) || 0 }))}
                />
              </div>
            </div>
          </fieldset>

          <fieldset className="modal-fieldset">
            <legend>Chat</legend>
            <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <input
                type="checkbox"
                checked={downloadModal.downloadChat}
                onChange={(e) => setDownloadModal((prev) => ({ ...prev, downloadChat: e.target.checked }))}
              />
              <span>Descargar chat a subtítulos (.srt) y JSON</span>
            </label>
          </fieldset>

          <fieldset className="modal-fieldset">
            <legend>Opciones Avanzadas</legend>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={downloadModal.unmuteAudio}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, unmuteAudio: e.target.checked }))}
                />
                <span>Activar sonido del vídeo (Desmuteo DMCA con chunks sin silenciar)</span>
              </label>

              <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={downloadModal.updateTrack}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, updateTrack: e.target.checked }))}
                />
                <span>Actualizar pista (Seguimiento en vivo continuo hasta que finalice el directo)</span>
              </label>

              <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={downloadModal.stableSync}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, stableSync: e.target.checked }))}
                />
                <span>🛡️ Modo edición estable (Normalizar CFR + resincronizar audio en directos largos)</span>
              </label>

              <div style={{ display: "flex", alignItems: "center", gap: "10px", marginTop: "4px", padding: "6px 10px", background: "rgba(255, 255, 255, 0.03)", borderRadius: "6px", border: "1px solid rgba(255, 255, 255, 0.06)" }}>
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>⚡ Límite de velocidad:</span>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  className="time-input-spinbox"
                  style={{ width: "80px", textAlign: "center", padding: "4px 8px" }}
                  value={downloadModal.speedLimitMbS}
                  onChange={(e) => setDownloadModal((prev) => ({ ...prev, speedLimitMbS: Math.max(0, parseFloat(e.target.value) || 0) }))}
                />
                <span style={{ fontSize: "12.5px", fontWeight: 700 }}>MB/s</span>
                <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                  {downloadModal.speedLimitMbS > 0
                    ? `(~${(downloadModal.speedLimitMbS * 8).toFixed(1)} Mbps)`
                    : "(0 = sin límite)"}
                </span>
              </div>
            </div>
          </fieldset>
        </div>

        <div className="modal-footer">
          <button className="download-action-btn" onClick={onConfirm}>Aceptar</button>
          <button className="btn-cancel" onClick={() => setDownloadModal((prev) => ({ ...prev, isOpen: false }))}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}
