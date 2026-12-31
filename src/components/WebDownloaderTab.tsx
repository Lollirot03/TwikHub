import { Dispatch, SetStateAction, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  Globe,
  Image as ImageIcon,
  ListChecks,
  Music,
  Package,
  Play,
  Plus,
  RefreshCw,
  Rss,
  Sliders,
  Trash2,
  Upload,
} from "lucide-react";
import { AppConfig, WebMediaItem } from "../types/twikhub";
import { NativeMediaEntry } from "./NativePlayerModal";
import { formatSeconds } from "../utils/formatters";

interface WebFeedItem {
  id: string;
  title: string;
  url: string;
  duration_seconds: number;
  thumbnail_url: string;
  uploader: string;
}

interface SavedWebFeed {
  id: string;
  url: string;
  label: string;
}

const WEB_FEEDS_KEY = "twikhub_web_feeds_v1";

function loadSavedWebFeeds(): SavedWebFeed[] {
  try {
    const raw = localStorage.getItem(WEB_FEEDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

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
  onToggleUseWebCookies?: (useCookies: boolean) => void;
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
  onToggleUseWebCookies,
  showToast,
}: WebDownloaderTabProps) {
  const [webMode, setWebMode] = useState<"single" | "multi" | "feed">("single");
  const [subsLoading, setSubsLoading] = useState<boolean>(false);

  // Multi-URL state
  const [multiUrlsText, setMultiUrlsText] = useState<string>("");
  const [multiProfile, setMultiProfile] = useState<"video" | "mp3" | "srt" | "gallery">("video");
  const [multiRunning, setMultiRunning] = useState<boolean>(false);
  const [multiResults, setMultiResults] = useState<{ url: string; status: "done" | "error"; detail?: string }[]>([]);

  // Web Feeds / Playlists state
  const [savedFeeds, setSavedFeeds] = useState<SavedWebFeed[]>(() => loadSavedWebFeeds());
  const [newFeedUrl, setNewFeedUrl] = useState<string>("");
  const [activeFeedId, setActiveFeedId] = useState<string>("");
  const [feedItems, setFeedItems] = useState<WebFeedItem[]>([]);
  const [feedLoading, setFeedLoading] = useState<boolean>(false);

  useEffect(() => {
    try {
      localStorage.setItem(WEB_FEEDS_KEY, JSON.stringify(savedFeeds));
    } catch {
      // ignore storage errors
    }
  }, [savedFeeds]);

  const targetOutDir = webDownloadDir || config?.download_dir || "C:\\Downloads";

  const handleQuickSubtitlesOnly = async (targetUrl: string) => {
    if (!targetUrl.trim() || subsLoading) return;
    setSubsLoading(true);
    try {
      const dir = await invoke<string>("download_web_subtitles_only", {
        url: targetUrl.trim(),
        outputDir: targetOutDir,
        lang: "es",
      });
      showToast("Subtítulos .srt guardados", `Carpeta: ${dir}`, "success");
    } catch (e) {
      showToast("Sin subtítulos", String(e), "error");
    } finally {
      setSubsLoading(false);
    }
  };

  const handleQuickAudioOnly = async (targetUrl: string, titleHint: string) => {
    try {
      const safeName = (titleHint || `audio_${Date.now()}`).replace(/[^a-z0-9 _-]/gi, "_").slice(0, 80);
      const outputPath = `${targetOutDir}\\${safeName}.mp3`;
      showToast("Descargando MP3", titleHint || targetUrl, "info");
      await invoke("download_web_video", {
        url: targetUrl.trim(),
        outputPath,
        formatId: "bestaudio",
        isAudioOnly: true,
      });
      showToast("MP3 guardado", outputPath, "success");
    } catch (e) {
      showToast("Error descargando MP3", String(e), "error");
    }
  };

  const handleRunMultiUrls = async () => {
    const urls = Array.from(
      new Set(
        multiUrlsText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => /^https?:\/\//i.test(l))
      )
    );
    if (urls.length === 0 || multiRunning) return;
    setMultiRunning(true);
    setMultiResults([]);
    const results: { url: string; status: "done" | "error"; detail?: string }[] = [];

    for (let i = 0; i < urls.length; i++) {
      const u = urls[i];
      try {
        if (multiProfile === "srt") {
          await invoke("download_web_subtitles_only", { url: u, outputDir: targetOutDir, lang: "es" });
        } else if (multiProfile === "gallery") {
          await invoke("download_web_gallery", { url: u, outputDir: targetOutDir });
        } else {
          const isAudio = multiProfile === "mp3";
          const ext = isAudio ? "mp3" : "mp4";
          const outPath = `${targetOutDir}\\web_batch_${Date.now()}_${i + 1}.${ext}`;
          await invoke("download_web_video", {
            url: u,
            outputPath: outPath,
            formatId: isAudio ? "bestaudio" : "best",
            isAudioOnly: isAudio,
          });
        }
        results.push({ url: u, status: "done" });
      } catch (err) {
        results.push({ url: u, status: "error", detail: String(err) });
      }
      setMultiResults([...results]);
    }

    setMultiRunning(false);
    const okCount = results.filter((r) => r.status === "done").length;
    showToast("Lote Multi-URL completado", `${okCount} de ${urls.length} enlaces procesados.`, "success");
  };

  const handleLoadFeed = async (feedUrl: string, feedId?: string) => {
    if (!feedUrl.trim() || feedLoading) return;
    setFeedLoading(true);
    if (feedId) setActiveFeedId(feedId);
    try {
      const items = await invoke<WebFeedItem[]>("fetch_web_channel_feed", {
        url: feedUrl.trim(),
        limit: 12,
      });
      setFeedItems(items);
    } catch (e) {
      showToast("Error cargando feed", String(e), "error");
    } finally {
      setFeedLoading(false);
    }
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap", marginBottom: "10px" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: "12px", flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "17px", margin: 0, display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <Globe size={18} />
            <span>Descargador Web Universal</span>
          </h2>
          <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
            YouTube, TikTok, Instagram, X, Reddit • Subtítulos, Multi-URL, Feeds y MP3
          </span>
        </div>

        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
          {onToggleUseWebCookies && (
            <button
              type="button"
              className={`tool-action-btn ${(config?.use_web_account_cookies ?? true) ? "active" : ""}`}
              style={{ padding: "5px 10px", fontSize: "12px" }}
              onClick={() => onToggleUseWebCookies(!(config?.use_web_account_cookies ?? true))}
              title="Alternar entre usar tus cuentas web conectadas (DPAPI) o descargar en modo anónimo sin cookies"
            >
              {(config?.use_web_account_cookies ?? true) ? "Con cuentas conectadas" : "Modo anónimo"}
            </button>
          )}
          <button
            type="button"
            className={`tool-action-btn ${webMode === "single" ? "active" : ""}`}
            style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
            onClick={() => setWebMode("single")}
          >
            <Globe size={13} />
            <span>Enlace Único</span>
          </button>
          <button
            type="button"
            className={`tool-action-btn ${webMode === "multi" ? "active" : ""}`}
            style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
            onClick={() => setWebMode("multi")}
          >
            <ListChecks size={13} />
            <span>Multi-URL (.txt)</span>
          </button>
          <button
            type="button"
            className={`tool-action-btn ${webMode === "feed" ? "active" : ""}`}
            style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
            onClick={() => setWebMode("feed")}
          >
            <Rss size={13} />
            <span>Radar Canales / Playlists</span>
          </button>
        </div>
      </div>

      {webMode === "multi" && (
        <div className="batch-filter-card" style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
            <strong style={{ fontSize: "13px" }}>Pegado Masivo de Enlaces (1 por línea)</strong>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <label
                className="tool-action-btn"
                style={{ padding: "5px 10px", fontSize: "12px", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "5px" }}
              >
                <Upload size={13} />
                <span>Importar .txt</span>
                <input
                  type="file"
                  accept=".txt"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const reader = new FileReader();
                    reader.onload = () => setMultiUrlsText(String(reader.result || ""));
                    reader.readAsText(f);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              <select
                className="platform-select"
                style={{ padding: "5px 8px", fontSize: "12px" }}
                value={multiProfile}
                onChange={(e) => setMultiProfile(e.target.value as any)}
              >
                <option value="video">Máxima Calidad (Vídeo)</option>
                <option value="mp3">Solo Audio (MP3)</option>
                <option value="srt">Solo Subtítulos (.srt)</option>
                <option value="gallery">Solo Galería / Fotos</option>
              </select>
              <button
                type="button"
                className="ai-btn-primary"
                style={{ padding: "6px 14px", fontSize: "12px" }}
                disabled={multiRunning || !multiUrlsText.trim()}
                onClick={handleRunMultiUrls}
              >
                {multiRunning ? "Procesando lote..." : "Ejecutar Lote"}
              </button>
            </div>
          </div>

          <textarea
            className="search-input"
            rows={7}
            style={{ width: "100%", padding: "10px", fontSize: "12.5px", fontFamily: "monospace", resize: "vertical" }}
            placeholder={"https://www.youtube.com/watch?v=...\nhttps://www.tiktok.com/@...\nhttps://x.com/..."}
            value={multiUrlsText}
            onChange={(e) => setMultiUrlsText(e.target.value)}
          />

          {multiResults.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px", maxHeight: "180px", overflowY: "auto", fontSize: "12px" }}>
              {multiResults.map((r, i) => (
                <div
                  key={`${r.url}_${i}`}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "8px",
                    padding: "4px 8px",
                    background: "var(--bg-secondary)",
                    borderRadius: "6px",
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.url}</span>
                  <span style={{ color: r.status === "done" ? "#4ade80" : "#f87171", fontWeight: 700 }}>
                    {r.status === "done" ? "Listo" : "Error"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {webMode === "feed" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <div className="batch-filter-card" style={{ padding: "10px 14px", display: "flex", flexDirection: "column", gap: "10px" }}>
            <div style={{ display: "flex", gap: "8px" }}>
              <input
                type="text"
                className="search-input"
                style={{ flex: 1, padding: "8px 12px", fontSize: "13px" }}
                placeholder="URL de canal o playlist (ej. https://www.youtube.com/@canal/videos o playlist)..."
                value={newFeedUrl}
                onChange={(e) => setNewFeedUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newFeedUrl.trim()) {
                    const item: SavedWebFeed = {
                      id: `wf_${Date.now()}`,
                      url: newFeedUrl.trim(),
                      label: newFeedUrl.trim().replace(/^https?:\/\/(www\.)?/, "").slice(0, 42),
                    };
                    setSavedFeeds((prev) => [item, ...prev]);
                    setNewFeedUrl("");
                    handleLoadFeed(item.url, item.id);
                  }
                }}
              />
              <button
                type="button"
                className="search-btn"
                disabled={feedLoading || !newFeedUrl.trim()}
                onClick={() => {
                  if (!newFeedUrl.trim()) return;
                  const item: SavedWebFeed = {
                    id: `wf_${Date.now()}`,
                    url: newFeedUrl.trim(),
                    label: newFeedUrl.trim().replace(/^https?:\/\/(www\.)?/, "").slice(0, 42),
                  };
                  setSavedFeeds((prev) => [item, ...prev]);
                  setNewFeedUrl("");
                  handleLoadFeed(item.url, item.id);
                }}
                style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
              >
                <Plus size={14} />
                <span>Seguir y Cargar</span>
              </button>
            </div>

            {savedFeeds.length > 0 && (
              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                {savedFeeds.map((sf) => (
                  <div
                    key={sf.id}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                      background: activeFeedId === sf.id ? "var(--accent-glow)" : "var(--bg-secondary)",
                      border: `1px solid ${activeFeedId === sf.id ? "var(--accent-theme)" : "var(--border-color)"}`,
                      borderRadius: "999px",
                      padding: "3px 9px",
                      fontSize: "12px",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleLoadFeed(sf.url, sf.id)}
                      style={{ background: "none", border: "none", color: "var(--text-main)", cursor: "pointer", padding: 0, display: "inline-flex", alignItems: "center", gap: "5px" }}
                    >
                      <RefreshCw size={11} />
                      <span>{sf.label}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSavedFeeds((prev) => prev.filter((x) => x.id !== sf.id))}
                      style={{ background: "none", border: "none", color: "var(--text-tertiary)", cursor: "pointer", padding: 0, display: "inline-flex" }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {feedLoading && (
            <div className="skeleton-grid" aria-busy="true" aria-label="Cargando vídeos del canal">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div key={n} className="skeleton-card">
                  <div className="skeleton-shimmer" style={{ width: "100%", aspectRatio: "16/9" }} />
                  <div className="skeleton-shimmer" style={{ width: "85%", height: "14px" }} />
                  <div className="skeleton-shimmer" style={{ width: "50%", height: "11px" }} />
                </div>
              ))}
            </div>
          )}

          {!feedLoading && feedItems.length > 0 && (
            <div className="media-grid">
              {feedItems.map((fi) => (
                <div key={fi.id} className="media-card">
                  <div className="thumbnail-container">
                    {fi.thumbnail_url ? (
                      <img src={fi.thumbnail_url} alt={fi.title} className="thumbnail-img" loading="lazy" />
                    ) : (
                      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg-secondary)" }}>
                        <Globe size={22} />
                      </div>
                    )}
                    {fi.duration_seconds > 0 && (
                      <span className="duration-tag">{formatSeconds(fi.duration_seconds)}</span>
                    )}
                  </div>
                  <div className="media-info">
                    <div className="media-title" title={fi.title}>{fi.title}</div>
                    <div className="media-meta">{fi.uploader}</div>
                    <div style={{ display: "flex", gap: "6px", marginTop: "8px", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ padding: "4px 8px", fontSize: "12px" }}
                        onClick={() => {
                          setWebUrl(fi.url);
                          setWebMode("single");
                          handleExtractWebMedia();
                        }}
                      >
                        Analizar
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ padding: "4px 8px", fontSize: "12px" }}
                        onClick={() => handleQuickAudioOnly(fi.url, fi.title)}
                      >
                        MP3
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ padding: "4px 8px", fontSize: "12px" }}
                        onClick={() => handleQuickSubtitlesOnly(fi.url)}
                      >
                        .SRT
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {webMode === "single" && (
        <>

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
                <button
                  type="button"
                  className="tool-action-btn"
                  style={{ padding: "10px 14px", fontSize: "13px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                  disabled={subsLoading}
                  onClick={() => handleQuickSubtitlesOnly(webItem.url)}
                  title="Descargar solo la transcripción .srt sin bajar el vídeo"
                >
                  <FileText size={15} />
                  <span>{subsLoading ? "Extrayendo .srt..." : "Solo Subtítulos (.srt)"}</span>
                </button>
                <button
                  type="button"
                  className="tool-action-btn"
                  style={{ padding: "10px 14px", fontSize: "13px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                  onClick={() => handleQuickAudioOnly(webItem.url, webItem.title)}
                  title="Descargar solo el audio limpio en MP3"
                >
                  <Music size={15} />
                  <span>Solo MP3</span>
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
        </>
      )}
    </div>
  );
}
