import { Dispatch, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Calendar, Eye, FolderOpen, Layers, Play, RotateCcw } from "lucide-react";
import { AppConfig } from "../types/twikhub";
import { formatSeconds } from "../utils/formatters";

interface BatchTabProps {
  batchItems: any[];
  batchSelected: Set<string>;
  setBatchSelected: Dispatch<SetStateAction<Set<string>>>;
  handleBatchDownloadSelected: () => void;
  batchChannel: string;
  setBatchChannel: (v: string) => void;
  batchPlatform: string;
  setBatchPlatform: (v: any) => void;
  batchType: string;
  setBatchType: (v: any) => void;
  batchTimeRange: string;
  setBatchTimeRange: (v: any) => void;
  batchMinViews: number;
  setBatchMinViews: (v: number) => void;
  batchLoading: boolean;
  handleBatchSearch: () => void;
  batchMessage: string | null;
  batchOutputDir: string;
  setBatchOutputDir: (v: string) => void;
  config: AppConfig | null;
  openBatchPreview: (item: any, idx: number) => void;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

export function BatchTab({
  batchItems,
  batchSelected,
  setBatchSelected,
  handleBatchDownloadSelected,
  batchChannel,
  setBatchChannel,
  batchPlatform,
  setBatchPlatform,
  batchType,
  setBatchType,
  batchTimeRange,
  setBatchTimeRange,
  batchMinViews,
  setBatchMinViews,
  batchLoading,
  handleBatchSearch,
  batchMessage,
  batchOutputDir,
  setBatchOutputDir,
  config,
  openBatchPreview,
  showToast,
}: BatchTabProps) {
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px", flexWrap: "wrap", gap: "8px" }}>
        <h2 style={{ fontSize: "17px", margin: 0, display: "inline-flex", alignItems: "center", gap: "8px" }}>
          <Layers size={18} />
          <span>Descarga Masiva por Lotes</span>
        </h2>
        <div style={{ display: "flex", gap: "8px" }}>
          {batchItems.length > 0 && (
            <button
              className="btn-thumb-save"
              style={{ padding: "6px 12px", fontSize: "12px" }}
              onClick={() => {
                if (batchSelected.size === batchItems.length) {
                  setBatchSelected(new Set());
                } else {
                  setBatchSelected(new Set(batchItems.map((i) => i.id)));
                }
              }}
            >
              {batchSelected.size === batchItems.length ? "Deseleccionar Todos" : "Seleccionar Todos"}
            </button>
          )}
          <button
            className="download-action-btn"
            style={{ padding: "6px 14px", fontSize: "12.5px" }}
            disabled={batchSelected.size === 0}
            onClick={handleBatchDownloadSelected}
          >
            Descargar Seleccionados ({batchSelected.size})
          </button>
        </div>
      </div>

      <div className="batch-filter-card" style={{ padding: "10px 14px", marginBottom: "14px" }}>
        <div className="batch-filter-row" style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" }}>
          <input
            type="text"
            className="search-input"
            style={{ flex: 2, minWidth: "160px", padding: "8px" }}
            placeholder="Canal o creador..."
            value={batchChannel}
            onChange={(e) => setBatchChannel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleBatchSearch();
            }}
          />
          <select
            className="platform-select"
            style={{ flex: 1, minWidth: "100px", padding: "8px" }}
            value={batchPlatform}
            onChange={(e) => setBatchPlatform(e.target.value as any)}
          >
            <option value="twitch">Twitch</option>
            <option value="kick">Kick</option>
          </select>
          <select
            className="platform-select"
            style={{ flex: 1, minWidth: "100px", padding: "8px" }}
            value={batchType}
            onChange={(e) => setBatchType(e.target.value as any)}
          >
            <option value="clips">Clips</option>
            <option value="vods">VODs</option>
          </select>
          <select
            className="platform-select"
            style={{ flex: 1, minWidth: "120px", padding: "8px" }}
            value={batchTimeRange}
            onChange={(e) => setBatchTimeRange(e.target.value as any)}
          >
            <option value="all">Todo el tiempo</option>
            <option value="month">Último mes</option>
            <option value="week">Última semana</option>
            <option value="day">Últimas 24h</option>
          </select>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Min Vistas:</span>
            <input
              type="number"
              className="search-input"
              style={{ width: "90px", padding: "8px" }}
              value={batchMinViews}
              onChange={(e) => setBatchMinViews(parseInt(e.target.value) || 0)}
            />
          </div>
          <button className="search-btn" disabled={batchLoading} onClick={handleBatchSearch}>
            {batchLoading ? "Buscando..." : "Buscar"}
          </button>
        </div>

        {batchMessage && <div style={{ marginTop: "10px", fontSize: "13px", color: "var(--accent-amber)" }}>{batchMessage}</div>}

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            marginTop: "10px",
            paddingTop: "10px",
            borderTop: "1px solid var(--border-color)",
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: "12px", color: "var(--text-muted)", whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: "5px" }}>
            <FolderOpen size={14} />
            <span>Destino del lote:</span>
          </span>
          <input
            type="text"
            readOnly
            className="search-input"
            style={{ flex: 1, minWidth: "200px", padding: "6px 10px", fontSize: "12px", opacity: 0.9 }}
            value={batchOutputDir || config?.download_dir || ""}
            placeholder="Carpeta de descargas por defecto"
            title={batchOutputDir || config?.download_dir || ""}
          />
          <button
            type="button"
            className="btn-thumb-save"
            style={{ padding: "6px 12px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
            onClick={async () => {
              const picked = await invoke<string | null>("open_folder_dialog");
              if (picked) {
                setBatchOutputDir(picked);
                showToast("Carpeta de Lote", `Los archivos seleccionados se guardarán en: ${picked}`, "info");
              }
            }}
          >
            <FolderOpen size={14} />
            <span>Elegir Carpeta...</span>
          </button>
          {batchOutputDir && (
            <button
              type="button"
              className="btn-thumb-save"
              style={{ padding: "6px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
              onClick={() => setBatchOutputDir("")}
              title="Volver a usar la carpeta general de descargas"
            >
              <RotateCcw size={13} />
              <span>Usar Por Defecto</span>
            </button>
          )}
        </div>
      </div>

      <div className="media-grid">
        {batchItems.map((item, idx) => {
          const isChecked = batchSelected.has(item.id);
          return (
            <div
              key={item.id}
              className={`media-card ${isChecked ? "batch-selected" : ""}`}
              style={{ border: isChecked ? "2px solid var(--accent-amber)" : undefined, cursor: "pointer" }}
              onClick={() => {
                setBatchSelected((prev) => {
                  const next = new Set(prev);
                  if (next.has(item.id)) next.delete(item.id);
                  else next.add(item.id);
                  return next;
                });
              }}
            >
              <div className="thumbnail-container">
                <img
                  src={item.thumbnail_url}
                  alt={item.title}
                  className="thumbnail-img"
                  onError={(e) => {
                    e.currentTarget.onerror = null;
                    e.currentTarget.src = "https://vod-secure.twitch.tv/_404/404_processing_640x360.png";
                  }}
                />
                <span className="duration-tag">{formatSeconds(item.duration_seconds || 0)}</span>
                <div style={{ position: "absolute", top: "8px", left: "8px", background: "rgba(0,0,0,0.7)", padding: "4px 8px", borderRadius: "4px" }}>
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => {}}
                    style={{ width: "16px", height: "16px" }}
                  />
                </div>
                <button
                  type="button"
                  className="batch-preview-btn"
                  title="Ver vista previa antes de descargar"
                  style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
                  onClick={(e) => {
                    e.stopPropagation();
                    openBatchPreview(item, idx);
                  }}
                >
                  <Play size={12} />
                  <span>Ver</span>
                </button>
              </div>
              <div className="media-info">
                <div className="media-title" title={item.title}>{item.title}</div>
                <div className="media-meta" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                    <Eye size={12} />
                    <span>{(item.view_count ?? 0).toLocaleString()} vistas</span>
                  </span>
                  {item.created_at && (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                      <span>•</span>
                      <Calendar size={12} />
                      <span>{item.created_at.split("T")[0]}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
