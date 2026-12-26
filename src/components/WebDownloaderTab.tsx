import { Dispatch, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Globe,
  Image as ImageIcon,
  Package,
  Play,
  Sliders,
} from "lucide-react";
import { AppConfig, WebMediaItem } from "../types/twikhub";
import { NativeMediaEntry } from "./NativePlayerModal";
import { formatSeconds } from "../utils/formatters";

interface WebDownloaderTabProps {
  webUrl: string;
  setWebUrl: (url: string) => void;
  webExtracting: boolean;
  handleExtractWebMedia: () => void;
  webError: string | null;
  webSuccessMessage: string | null;
  webItem: WebMediaItem | null;
  openNativePlayer: (entry: NativeMediaEntry) => void;
  setWebModalFileName: (name: string) => void;
  setWebModalOpen: (open: boolean) => void;
  webSelectedImages: Set<number>;
  setWebSelectedImages: Dispatch<SetStateAction<Set<number>>>;
  webDownloading: boolean;
  setWebDownloading: (v: boolean) => void;
  webDownloadDir: string;
  config: AppConfig | null;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

export function WebDownloaderTab({
  webUrl,
  setWebUrl,
  webExtracting,
  handleExtractWebMedia,
  webError,
  webSuccessMessage,
  webItem,
  openNativePlayer,
  setWebModalFileName,
  setWebModalOpen,
  webSelectedImages,
  setWebSelectedImages,
  webDownloading,
  setWebDownloading,
  webDownloadDir,
  config,
  showToast,
}: WebDownloaderTabProps) {
  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: "12px", flexWrap: "wrap", marginBottom: "10px" }}>
        <h2 style={{ fontSize: "17px", margin: 0, display: "inline-flex", alignItems: "center", gap: "8px" }}>
          <Globe size={18} />
          <span>Descargador Web Universal</span>
        </h2>
        <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
          YouTube, TikTok, Instagram, X, Reddit • Subtítulos, SponsorBlock, galerías y MP3
        </span>
      </div>

      <div className="batch-filter-card" style={{ padding: "10px 14px", marginBottom: "14px" }}>
        <div style={{ display: "flex", gap: "8px" }}>
          <input
            type="text"
            className="search-input"
            style={{ flex: 1, padding: "8px 12px", fontSize: "13px" }}
            placeholder="Pega cualquier enlace (YouTube, TikTok, Instagram, Twitter/X, Reddit...)"
            value={webUrl}
            onChange={(e) => setWebUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleExtractWebMedia()}
          />
          <button className="search-btn" disabled={webExtracting} onClick={() => handleExtractWebMedia()}>
            {webExtracting ? "Analizando..." : "Extraer Multimedia"}
          </button>
        </div>

        {webError && (
          <div style={{ color: "var(--danger)", marginTop: "6px", fontSize: "12.5px", display: "flex", alignItems: "center", gap: "6px" }}>
            <AlertTriangle size={14} />
            <span>{webError}</span>
          </div>
        )}
        {webSuccessMessage && (
          <div style={{ color: "var(--success)", marginTop: "6px", fontSize: "12.5px", display: "flex", alignItems: "center", gap: "6px" }}>
            <CheckCircle2 size={14} />
            <span>{webSuccessMessage}</span>
          </div>
        )}
      </div>

      {/* Single Video Extracted Result */}
      {webItem && !webItem.is_gallery && (
        <div style={{ background: "var(--bg-card)", border: "1px solid var(--border-color)", borderRadius: "10px", padding: "14px", width: "100%" }}>
          <div style={{ display: "flex", gap: "16px" }}>
            <div style={{ width: "160px", aspectRatio: "16/9", borderRadius: "6px", overflow: "hidden", background: "linear-gradient(135deg, #181824 0%, #101016 100%)", flexShrink: 0, position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Globe size={24} style={{ color: "var(--text-tertiary)" }} />
              {webItem.thumbnail_url && (
                <img
                  src={webItem.thumbnail_url}
                  alt=""
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
                  onError={(e) => {
                    e.currentTarget.style.display = "none";
                  }}
                />
              )}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: "15px", marginBottom: "4px" }}>{webItem.title}</div>
              <div style={{ fontSize: "12.5px", color: "var(--text-muted)", marginBottom: "12px" }}>
                Canal: <strong>{webItem.uploader}</strong>
                {webItem.duration_seconds > 0 && ` • Duración: ${formatSeconds(webItem.duration_seconds)}`}
              </div>

              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                {webItem.playback_url && (
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ padding: "10px 18px", fontSize: "13.5px", borderColor: "var(--accent-amber)", display: "inline-flex", alignItems: "center", gap: "6px" }}
                    onClick={() =>
                      openNativePlayer({
                        kind: "web",
                        id: webItem.url,
                        title: webItem.title,
                        subtitle: `${webItem.uploader}${webItem.duration_seconds > 0 ? ` • ${formatSeconds(webItem.duration_seconds)}` : ""}`,
                        platform: "web",
                        thumbnailUrl: webItem.thumbnail_url,
                        browserUrl: webItem.url,
                        rawItem: webItem,
                      })
                    }
                  >
                    <Play size={15} />
                    <span>Reproducir Aquí</span>
                  </button>
                )}
                <button
                  className="download-action-btn"
                  style={{ padding: "10px 20px", fontSize: "13.5px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                  onClick={() => {
                    setWebModalFileName(webItem.title);
                    setWebModalOpen(true);
                  }}
                >
                  <Sliders size={15} />
                  <span>Abrir Opciones Avanzadas de Descarga</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Photo Gallery Result */}
      {webItem && webItem.is_gallery && (
        <div>
          <div className="gallery-selection-bar">
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <ImageIcon size={16} />
                <span>Galería ({webItem.images.length} fotos)</span>
              </h3>
              <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                {webSelectedImages.size} seleccionadas
              </span>
            </div>

            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <button
                type="button"
                className="ai-btn-secondary"
                style={{ padding: "6px 12px", fontSize: "12px" }}
                onClick={() => {
                  if (webSelectedImages.size === webItem.images.length) {
                    setWebSelectedImages(new Set());
                  } else {
                    setWebSelectedImages(new Set(webItem.images.map((_, i) => i)));
                  }
                }}
              >
                {webSelectedImages.size === webItem.images.length ? "Deseleccionar Todo" : "Seleccionar Todo"}
              </button>

              <button
                type="button"
                className="ai-btn-primary"
                style={{ padding: "6px 14px", fontSize: "12px", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: "6px" }}
                disabled={webDownloading || webSelectedImages.size === 0}
                onClick={async () => {
                  setWebDownloading(true);
                  try {
                    const selectedUrls = Array.from(webSelectedImages)
                      .map((idx) => webItem.images[idx])
                      .filter(Boolean);
                    const out = webDownloadDir || config?.download_dir || "C:\\Downloads";
                    const count = await invoke<number>("download_selected_web_images", {
                      images: selectedUrls,
                      outputDir: out,
                    });
                    showToast("Fotos Descargadas", `Se guardaron ${count} imágenes en ${out}`, "success");
                  } catch (e) {
                    showToast("Error", `Fallo al descargar fotos: ${e}`, "error");
                  } finally {
                    setWebDownloading(false);
                  }
                }}
              >
                <Download size={14} />
                <span>{webDownloading ? "Descargando..." : `Descargar Seleccionadas (${webSelectedImages.size})`}</span>
              </button>

              <button
                type="button"
                className="download-action-btn"
                style={{ padding: "6px 12px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                disabled={webDownloading}
                onClick={async () => {
                  setWebDownloading(true);
                  try {
                    await invoke("download_web_gallery", {
                      url: webItem.url,
                      outputDir: webDownloadDir || config?.download_dir || "C:\\Downloads",
                    });
                    showToast("Galería Completa", "Descarga de galería finalizada.", "success");
                  } catch (e) {
                    showToast("Error", `Fallo en galería: ${e}`, "error");
                  } finally {
                    setWebDownloading(false);
                  }
                }}
              >
                <Package size={14} />
                <span>Galería Completa</span>
              </button>
            </div>
          </div>

          <div className="web-gallery-grid">
            {webItem.images.map((img, i) => (
              <div
                key={i}
                className={`web-photo-card ${webSelectedImages.has(i) ? "gallery-item-selected" : ""}`}
                style={{
                  cursor: "pointer",
                  position: "relative",
                  border: webSelectedImages.has(i) ? "2px solid var(--accent-theme)" : undefined,
                }}
                onClick={() => {
                  setWebSelectedImages((prev) => {
                    const n = new Set(prev);
                    if (n.has(i)) n.delete(i);
                    else n.add(i);
                    return n;
                  });
                }}
              >
                <input
                  type="checkbox"
                  className="gallery-item-checkbox"
                  checked={webSelectedImages.has(i)}
                  onChange={() => {}}
                />
                <img src={img} alt="" loading="lazy" />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
