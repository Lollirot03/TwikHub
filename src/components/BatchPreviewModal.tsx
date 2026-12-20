import { StreamQuality } from "../types/twikhub";
import { formatSeconds } from "../utils/formatters";
import { CustomVideoSurface } from "./CustomVideoSurface";

export interface BatchPreviewState {
  item: any;
  index: number;
  loading: boolean;
  error: string | null;
  videoUrl: string | null;
  isHls: boolean;
  qualities: StreamQuality[];
  selectedQualityUrl: string;
  browserUrl: string;
}

interface BatchPreviewModalProps {
  batchPreview: BatchPreviewState | null;
  batchItems: any[];
  batchSelected: Set<string>;
  onClose: () => void;
  onSelectQuality: (url: string) => void;
  onError: (msg: string) => void;
  onNavigate: (item: any, index: number) => void;
  onToggleSelected: (id: string) => void;
  onOpenBrowserUrl: (url: string) => void;
  onDownloadItem: (item: any) => void;
}

export function BatchPreviewModal({
  batchPreview,
  batchItems,
  batchSelected,
  onClose,
  onSelectQuality,
  onError,
  onNavigate,
  onToggleSelected,
  onOpenBrowserUrl,
  onDownloadItem,
}: BatchPreviewModalProps) {
  if (!batchPreview) return null;

  return (
    <div className="video-preview-modal-backdrop" onClick={onClose}>
      <div className="video-preview-modal-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="video-preview-header">
          <div className="video-preview-title" title={batchPreview.item.title}>
            🎬 {batchPreview.item.title}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            {batchPreview.qualities.length > 1 && (
              <select
                className="platform-select"
                style={{ padding: "4px 8px", fontSize: "12px" }}
                value={batchPreview.selectedQualityUrl}
                onChange={(e) => onSelectQuality(e.target.value)}
              >
                {batchPreview.qualities.map((q, qIdx) => (
                  <option key={`${q.name}_${qIdx}`} value={q.url}>
                    {q.name || q.resolution}
                  </option>
                ))}
              </select>
            )}
            <button className="modal-close-btn" onClick={onClose} title="Cerrar vista previa (Esc)">
              ✕
            </button>
          </div>
        </div>

        <div className="video-preview-body">
          {batchPreview.loading ? (
            <div style={{ textAlign: "center", padding: "40px", color: "var(--text-muted)" }}>
              <div className="clips-spinner" style={{ marginBottom: "12px" }}></div>
              <div style={{ fontSize: "13px" }}>Cargando vista previa...</div>
            </div>
          ) : batchPreview.error ? (
            <div style={{ textAlign: "center", padding: "32px", color: "var(--text-main)", maxWidth: "460px" }}>
              {batchPreview.item.thumbnail_url && (
                <img
                  src={batchPreview.item.thumbnail_url}
                  alt={batchPreview.item.title}
                  style={{
                    width: "100%",
                    maxHeight: "220px",
                    objectFit: "cover",
                    borderRadius: "8px",
                    marginBottom: "14px",
                    opacity: 0.7,
                  }}
                />
              )}
              <div style={{ fontSize: "13px", color: "#fbbf24", marginBottom: "14px" }}>
                {batchPreview.error}
              </div>
              <button
                type="button"
                className="ai-btn-primary"
                style={{ padding: "8px 16px", fontSize: "12.5px" }}
                onClick={() => onOpenBrowserUrl(batchPreview.browserUrl)}
              >
                🌐 Abrir en Navegador
              </button>
            </div>
          ) : (
            <div style={{ width: "100%", height: "100%", minHeight: "340px" }}>
              <CustomVideoSurface
                url={batchPreview.selectedQualityUrl || batchPreview.videoUrl}
                isHls={batchPreview.isHls}
                posterUrl={batchPreview.item.thumbnail_url || undefined}
                enableGlobalKeyboard={true}
                onError={onError}
              />
            </div>
          )}
        </div>

        <div className="video-preview-footer" style={{ flexWrap: "wrap", gap: "10px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "12px", color: "#94a3b8" }}>
            <span>
              {batchPreview.index + 1} / {batchItems.length}
            </span>
            <span>• ⏱️ {formatSeconds(batchPreview.item.duration_seconds || 0)}</span>
            <span>• 👁️ {(batchPreview.item.view_count ?? 0).toLocaleString()}</span>
            {batchPreview.item.created_at && (
              <span>• 📅 {String(batchPreview.item.created_at).split("T")[0]}</span>
            )}
          </div>

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "6px 10px", fontSize: "12px" }}
              disabled={batchPreview.index <= 0}
              onClick={() => {
                if (batchPreview.index > 0) {
                  onNavigate(batchItems[batchPreview.index - 1], batchPreview.index - 1);
                }
              }}
            >
              ◀ Anterior
            </button>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "6px 10px", fontSize: "12px" }}
              disabled={batchPreview.index >= batchItems.length - 1}
              onClick={() => {
                if (batchPreview.index < batchItems.length - 1) {
                  onNavigate(batchItems[batchPreview.index + 1], batchPreview.index + 1);
                }
              }}
            >
              Siguiente ▶
            </button>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{
                padding: "6px 12px",
                fontSize: "12px",
                borderColor: batchSelected.has(batchPreview.item.id) ? "var(--accent-theme)" : undefined,
                color: batchSelected.has(batchPreview.item.id) ? "var(--accent-theme)" : undefined,
              }}
              onClick={() => onToggleSelected(batchPreview.item.id)}
            >
              {batchSelected.has(batchPreview.item.id) ? "☑️ Seleccionado" : "☐ Seleccionar"}
            </button>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "6px 12px", fontSize: "12px" }}
              onClick={() => onOpenBrowserUrl(batchPreview.browserUrl)}
            >
              🌐 Navegador
            </button>
            <button
              type="button"
              className="ai-btn-primary"
              style={{ padding: "6px 14px", fontSize: "12px" }}
              onClick={() => {
                const targetItem = batchPreview.item;
                onClose();
                onDownloadItem(targetItem);
              }}
            >
              ⬇ Descargar este
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
