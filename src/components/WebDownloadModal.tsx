import { invoke } from "@tauri-apps/api/core";
import { AppConfig, WebMediaItem } from "../types/twikhub";
import { formatSeconds } from "../utils/formatters";

interface WebDownloadModalProps {
  isOpen: boolean;
  webItem: WebMediaItem | null;
  webDownloadDir: string;
  setWebDownloadDir: (dir: string) => void;
  config: AppConfig | null;
  onSaveWebDownloadDir: (dir: string) => void;
  webModalFileName: string;
  setWebModalFileName: (name: string) => void;
  webModalFormat: string;
  setWebModalFormat: (fmt: string) => void;
  webModalIsAudio: boolean;
  setWebModalIsAudio: (v: boolean) => void;
  webModalAudioFormat: string;
  setWebModalAudioFormat: (fmt: string) => void;
  webModalSubtitles: boolean;
  setWebModalSubtitles: (v: boolean) => void;
  webModalSubtitleLangs: string;
  setWebModalSubtitleLangs: (langs: string) => void;
  webModalEmbedSubs: boolean;
  setWebModalEmbedSubs: (v: boolean) => void;
  webModalDownloadThumb: boolean;
  setWebModalDownloadThumb: (v: boolean) => void;
  webModalEmbedThumb: boolean;
  setWebModalEmbedThumb: (v: boolean) => void;
  webModalCookies: string;
  setWebModalCookies: (c: string) => void;
  webModalCookiesFile: string;
  setWebModalCookiesFile: (f: string) => void;
  webModalEmbedMetadata: boolean;
  setWebModalEmbedMetadata: (v: boolean) => void;
  webModalEmbedChapters: boolean;
  setWebModalEmbedChapters: (v: boolean) => void;
  webModalSponsorblock: string;
  setWebModalSponsorblock: (v: string) => void;
  onClose: () => void;
  onConfirm: () => void;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

export function WebDownloadModal({
  isOpen,
  webItem,
  webDownloadDir,
  setWebDownloadDir,
  config,
  onSaveWebDownloadDir,
  webModalFileName,
  setWebModalFileName,
  webModalFormat,
  setWebModalFormat,
  webModalIsAudio,
  setWebModalIsAudio,
  webModalAudioFormat,
  setWebModalAudioFormat,
  webModalSubtitles,
  setWebModalSubtitles,
  webModalSubtitleLangs,
  setWebModalSubtitleLangs,
  webModalEmbedSubs,
  setWebModalEmbedSubs,
  webModalDownloadThumb,
  setWebModalDownloadThumb,
  webModalEmbedThumb,
  setWebModalEmbedThumb,
  webModalCookies,
  setWebModalCookies,
  webModalCookiesFile,
  setWebModalCookiesFile,
  webModalEmbedMetadata,
  setWebModalEmbedMetadata,
  webModalEmbedChapters,
  setWebModalEmbedChapters,
  webModalSponsorblock,
  setWebModalSponsorblock,
  onClose,
  onConfirm,
  showToast,
}: WebDownloadModalProps) {
  if (!isOpen || !webItem) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="download-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>📥 Descargar Contenido Web</h3>
          <button className="btn-cancel" onClick={onClose}>✕</button>
        </div>

        <div className="modal-body">
          <div className="modal-meta-row">
            <div style={{ width: "120px", height: "68px", flexShrink: 0, borderRadius: "4px", overflow: "hidden", background: "linear-gradient(135deg, #181824 0%, #101016 100%)", position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <span style={{ fontSize: "20px" }}>🌐</span>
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
            <div className="modal-meta-text">
              <div className="modal-meta-title">{webItem.title}</div>
              <div className="modal-meta-sub">
                <span>{formatSeconds(webItem.duration_seconds)}</span>
                <span>|</span>
                <span>{webItem.uploader}</span>
              </div>
            </div>
          </div>

          <div className="modal-form-row">
            <span className="modal-label">Carpeta:</span>
            <div className="modal-input-group">
              <input
                type="text"
                className="search-input"
                value={webDownloadDir}
                onChange={(e) => setWebDownloadDir(e.target.value)}
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  if (config && val && val !== config.web_download_dir) {
                    onSaveWebDownloadDir(val);
                  }
                }}
                placeholder="Carpeta de guardado..."
              />
              <button
                className="btn-thumb-save"
                title="Seleccionar otra carpeta (se guardará para descargas Web)"
                onClick={async () => {
                  const f = await invoke<string | null>("open_folder_dialog");
                  if (f) {
                    setWebDownloadDir(f);
                    onSaveWebDownloadDir(f);
                    showToast("Ruta Guardada", `Se guardó "${f}" para descargas Web.`, "success");
                  }
                }}
              >
                Seleccionar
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
                  onClick={() => setWebModalFileName("")}
                  title="Borrar todo para escribir tu propio nombre"
                >
                  ✕ Limpiar
                </button>
                <button
                  type="button"
                  className="btn-filename-util"
                  onClick={() => setWebModalFileName(webItem.title)}
                  title="Restaurar título sugerido"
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
                value={webModalFileName}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/[/\\?%*:|"<>]/g, "");
                  setWebModalFileName(cleaned);
                }}
              />
              <span className="filename-ext-badge">.{webModalIsAudio ? webModalAudioFormat : "mp4"}</span>
            </div>

            <div className="filename-preview-box">
              <div className="preview-row">
                <span className="preview-label">📁 Destino:</span>
                <span className="preview-val" title={webDownloadDir}>{webDownloadDir || "Carpeta predeterminada"}</span>
              </div>
              <div className="preview-row">
                <span className="preview-label">📄 Archivo:</span>
                <span className="preview-val highlight" title={`${webModalFileName || "sin_nombre"}.${webModalIsAudio ? webModalAudioFormat : "mp4"}`}>
                  {webModalFileName ? `${webModalFileName}.${webModalIsAudio ? webModalAudioFormat : "mp4"}` : <em style={{ color: "#ef4444" }}>Introduce un nombre de archivo</em>}
                </span>
              </div>
            </div>
          </div>

          <div className="modal-form-row">
            <span className="modal-label">Calidad:</span>
            <select
              className="platform-select"
              value={webModalFormat}
              onChange={(e) => setWebModalFormat(e.target.value)}
            >
              <option value="best">Mejor disponible (recomendado)</option>
              {webItem.formats.map((f, i) => (
                <option key={i} value={f.format_id}>
                  {f.resolution} {f.note ? `(${f.note})` : ""} - {f.ext.toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" }}>
              <input
                type="checkbox"
                checked={webModalIsAudio}
                onChange={(e) => setWebModalIsAudio(e.target.checked)}
              />
              <span>🎵 Solo Audio</span>
            </label>
            {webModalIsAudio && (
              <select
                className="platform-select"
                value={webModalAudioFormat}
                onChange={(e) => setWebModalAudioFormat(e.target.value)}
              >
                <option value="mp3">MP3</option>
                <option value="m4a">M4A</option>
                <option value="wav">WAV</option>
                <option value="flac">FLAC</option>
              </select>
            )}
          </div>

          <fieldset className="modal-fieldset">
            <legend>Subtítulos</legend>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", marginBottom: "6px" }}>
              <input
                type="checkbox"
                checked={webModalSubtitles}
                onChange={(e) => setWebModalSubtitles(e.target.checked)}
              />
              <span>Descargar subtítulos</span>
            </label>
            {webModalSubtitles && (
              <div style={{ display: "flex", gap: "10px", alignItems: "center", marginBottom: "6px" }}>
                <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Idiomas:</span>
                <input
                  type="text"
                  className="search-input"
                  style={{ padding: "4px 8px", fontSize: "12px" }}
                  value={webModalSubtitleLangs}
                  onChange={(e) => setWebModalSubtitleLangs(e.target.value)}
                />
              </div>
            )}
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" }}>
              <input
                type="checkbox"
                checked={webModalEmbedSubs}
                onChange={(e) => setWebModalEmbedSubs(e.target.checked)}
              />
              <span>Insertar subtítulos en el vídeo</span>
            </label>
          </fieldset>

          <fieldset className="modal-fieldset">
            <legend>Miniatura</legend>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", marginBottom: "6px" }}>
              <input
                type="checkbox"
                checked={webModalDownloadThumb}
                onChange={(e) => setWebModalDownloadThumb(e.target.checked)}
              />
              <span>Guardar miniatura (.jpg) y descripción/capítulos (.description)</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" }}>
              <input
                type="checkbox"
                checked={webModalEmbedThumb}
                onChange={(e) => setWebModalEmbedThumb(e.target.checked)}
              />
              <span>Insertar la miniatura en el vídeo</span>
            </label>
          </fieldset>

          <div className="modal-form-row">
            <span className="modal-label">Cookies:</span>
            <select
              className="platform-select"
              value={webModalCookies}
              onChange={(e) => setWebModalCookies(e.target.value)}
            >
              <option value="none">Desactivado (Por defecto)</option>
              <option value="chrome">Google Chrome</option>
              <option value="firefox">Mozilla Firefox</option>
              <option value="edge">Microsoft Edge</option>
            </select>
          </div>

          <div className="modal-form-row">
            <span className="modal-label">Archivo cookies.txt:</span>
            <div className="modal-input-group">
              <input
                type="text"
                className="search-input"
                readOnly
                placeholder="Ningún archivo seleccionado"
                value={webModalCookiesFile}
              />
              <button
                className="btn-thumb-save"
                onClick={async () => {
                  const f = await invoke<string | null>("open_cookie_file_dialog");
                  if (f) setWebModalCookiesFile(f);
                }}
              >
                Seleccionar
              </button>
              {webModalCookiesFile && (
                <button className="btn-cancel" onClick={() => setWebModalCookiesFile("")}>✕</button>
              )}
            </div>
          </div>

          <fieldset className="modal-fieldset">
            <legend>Avanzado</legend>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", marginBottom: "6px" }}>
              <input
                type="checkbox"
                checked={webModalEmbedMetadata}
                onChange={(e) => setWebModalEmbedMetadata(e.target.checked)}
              />
              <span>Insertar metadatos</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", marginBottom: "8px" }}>
              <input
                type="checkbox"
                checked={webModalEmbedChapters}
                onChange={(e) => setWebModalEmbedChapters(e.target.checked)}
              />
              <span>Insertar capítulos</span>
            </label>
            <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
              <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>SponsorBlock:</span>
              <select
                className="platform-select"
                value={webModalSponsorblock}
                onChange={(e) => setWebModalSponsorblock(e.target.value)}
              >
                <option value="off">Desactivado</option>
                <option value="remove">Eliminar segmentos patrocinados</option>
                <option value="mark">Marcar capítulos patrocinados</option>
              </select>
            </div>
          </fieldset>
        </div>

        <div className="modal-footer">
          <button className="download-action-btn" onClick={onConfirm}>
            Descargar
          </button>
          <button className="btn-cancel" onClick={onClose}>
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
