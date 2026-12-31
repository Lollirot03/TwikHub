import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Edit3, FolderOpen, Save, X } from "lucide-react";
import { OutputFormatOption, WatchTarget } from "../types/twikhub";

interface DaemonEditModalProps {
  rule: WatchTarget | null;
  defaultPlaceholder: string;
  defaultTemplate: string;
  onChange: (updated: WatchTarget) => void;
  onSave: () => void;
  onClose: () => void;
}

export function DaemonEditModal({
  rule,
  defaultPlaceholder,
  defaultTemplate,
  onChange,
  onSave,
  onClose,
}: DaemonEditModalProps) {
  const [section, setSection] = useState<"general" | "filters" | "post">("general");
  if (!rule) return null;
  const isYoutube = rule.platform === "youtube";

  return (
    <div className="video-preview-modal-backdrop" onClick={onClose}>
      <div
        className="video-preview-modal-dialog"
        style={{ maxWidth: "590px" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="video-preview-header">
          <div className="video-preview-title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Edit3 size={16} />
            <span>Editar Vigilancia 24/7 — {rule.channel}</span>
          </div>
          <button className="modal-close-btn" onClick={onClose} title="Cerrar (Esc)">
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            padding: "16px 20px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            background: "var(--bg-primary)",
            maxHeight: "76vh",
            overflowY: "auto",
          }}
        >
          <div className="modal-section-tabs" role="tablist" aria-label="Secciones de la regla">
            <button
              type="button"
              role="tab"
              aria-selected={section === "general"}
              className={`modal-section-tab ${section === "general" ? "active" : ""}`}
              onClick={() => setSection("general")}
            >
              ⚙️ General
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === "filters"}
              className={`modal-section-tab ${section === "filters" ? "active" : ""}`}
              onClick={() => setSection("filters")}
            >
              🔍 Filtros y Carpeta
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === "post"}
              className={`modal-section-tab ${section === "post" ? "active" : ""}`}
              onClick={() => setSection("post")}
            >
              ⚡ Post-proceso
            </button>
          </div>

          {section === "general" && (
          <>
          {/* Active / Paused Switch + Channel + Platform + Quality */}
          <label
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "8px 12px",
              borderRadius: "8px",
              background: rule.enabled ? "rgba(34, 197, 94, 0.1)" : "rgba(255,255,255,0.03)",
              border: rule.enabled
                ? "1px solid rgba(34, 197, 94, 0.35)"
                : "1px solid var(--border-color)",
              cursor: "pointer",
              fontSize: "12.5px",
              fontWeight: 700,
            }}
          >
            <span>
              {rule.enabled ? "🟢 Vigilancia Activa (Grabación automática habilitada)" : "⚪ Vigilancia en Pausa"}
            </span>
            <input
              type="checkbox"
              checked={rule.enabled}
              onChange={(e) => onChange({ ...rule, enabled: e.target.checked })}
              style={{ width: "16px", height: "16px", accentColor: "#22c55e" }}
            />
          </label>

          <div
            style={{
              padding: "7px 11px",
              borderRadius: "8px",
              fontSize: "12px",
              fontWeight: 600,
              background: isYoutube ? "rgba(239, 68, 68, 0.1)" : "rgba(145, 70, 255, 0.1)",
              border: isYoutube ? "1px solid rgba(239, 68, 68, 0.35)" : "1px solid rgba(145, 70, 255, 0.3)",
              color: "var(--text-main)",
            }}
          >
            {isYoutube
              ? "📺 Modo YouTube (Videos nuevos): vigila el feed RSS cada 5 min y descarga con yt-dlp."
              : `🔴 Modo Stream en vivo (${rule.platform.toUpperCase()}): vigila cada 25s y graba en directo.`}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1.2fr", gap: "10px" }}>
            <div>
              <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                {isYoutube ? "Canal de YouTube (@handle, URL o UC...):" : "Canal:"}
              </label>
              <input
                type="text"
                className="search-input"
                style={{
                  width: "100%",
                  padding: "7px 10px",
                  background: "var(--bg-secondary)",
                  borderRadius: "6px",
                  border: "1px solid var(--border-color)",
                }}
                value={rule.channel}
                onChange={(e) => onChange({ ...rule, channel: e.target.value })}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                Plataforma:
              </label>
              <select
                className="platform-select"
                style={{ width: "100%", padding: "7px 8px" }}
                value={rule.platform}
                onChange={(e) => onChange({ ...rule, platform: e.target.value })}
              >
                <option value="twitch">Twitch</option>
                <option value="kick">Kick</option>
                <option value="tiktok">TikTok Live</option>
                <option value="youtube">YouTube (Videos)</option>
              </select>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                Calidad:
              </label>
              <select
                className="platform-select"
                style={{ width: "100%", padding: "7px 8px" }}
                value={rule.quality}
                onChange={(e) => onChange({ ...rule, quality: e.target.value })}
              >
                <option value="source">Máxima (Source)</option>
                <option value="1080p">1080p60</option>
                <option value="720p">720p60</option>
                <option value="480p">480p</option>
                <option value="360p">360p</option>
                <option value="audio_only">Solo Audio</option>
              </select>
            </div>
          </div>

          {/* Record Mode: Live vs DVR from 0 vs Notify Only + M3U8 */}
          <div>
            <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
              {isYoutube ? "🎯 Acción al Detectar Video Nuevo:" : "🎯 Modo al Iniciar Directo:"}
            </label>
            <select
              className="platform-select"
              style={{ width: "100%", padding: "7px 8px" }}
              value={isYoutube && rule.record_mode === "dvr_from_start" ? "live" : rule.record_mode || "live"}
              onChange={(e) =>
                onChange({
                  ...rule,
                  record_mode: e.target.value as "live" | "dvr_from_start" | "notify_only",
                })
              }
            >
              <option value="live">
                {isYoutube ? "📺 Descargar video automáticamente (yt-dlp)" : "🔴 Grabar Live en directo (Normal)"}
              </option>
              {!isYoutube && (
                <option value="dvr_from_start">⏪ Grabar desde Minuto 0 (M3U8 DVR + fallback automático a Live)</option>
              )}
              <option value="notify_only">
                {isYoutube ? "🔔 Solo Notificar (sin descargar automático)" : "🔔 Solo Notificar y Entregar M3U8 (sin descargar automático)"}
              </option>
            </select>
            <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
              {isYoutube
                ? rule.record_mode === "notify_only"
                  ? "Envía notificación/Discord cuando el canal publique un video nuevo, sin descargarlo."
                  : "Descarga automáticamente cada video nuevo que aparezca en el RSS del canal."
                : rule.record_mode === "dvr_from_start"
                ? "Intenta descargar desde el segmento 0 del VOD en curso (index-dvr.m3u8). Si el streamer desactivó VODs, graba el live normal."
                : rule.record_mode === "notify_only"
                ? "No descarga nada automáticamente: envía notificación y guarda el M3U8 (Source + DVR) en el panel para que lo copies o descargues."
                : "Inicia la grabación en tiempo real en cuanto el canal entra en directo."}
            </div>
          </div>

          {/* Min Duration (YouTube) or Ad Handling (Streams) + Format */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            {isYoutube ? (
              <div>
                <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                  ⏱️ Duración mínima del video:
                </label>
                <select
                  className="platform-select"
                  style={{ width: "100%", padding: "7px 8px" }}
                  value={rule.min_duration_secs ?? 0}
                  onChange={(e) => {
                    const secs = parseInt(e.target.value, 10) || 0;
                    onChange({ ...rule, min_duration_secs: secs > 0 ? secs : undefined });
                  }}
                >
                  <option value={0}>Sin límite (Incluir Shorts)</option>
                  <option value={60}>≥ 1 minuto</option>
                  <option value={180}>≥ 3 minutos (Omitir Shorts)</option>
                  <option value={300}>≥ 5 minutos</option>
                  <option value={600}>≥ 10 minutos</option>
                  <option value={1800}>≥ 30 minutos</option>
                </select>
              </div>
            ) : (
              <div>
                <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                  📺 Manejo de Anuncios (Ads):
                </label>
                <select
                  className="platform-select"
                  style={{ width: "100%", padding: "7px 8px" }}
                  value={rule.ad_handling || "global"}
                  onChange={(e) =>
                    onChange({ ...rule, ad_handling: e.target.value as "global" | "skip" | "keep" })
                  }
                >
                  <option value="global">Usar ajuste global</option>
                  <option value="skip">✂️ Ad-Skip (Saltar anuncios)</option>
                  <option value="keep">📺 Pantalla Alt. / Conservar todo</option>
                </select>
              </div>
            )}

            <div>
              <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                {isYoutube ? "🎬 Formato de Descarga:" : "🎬 Formato de Grabación:"}
              </label>
              <select
                className="platform-select"
                style={{ width: "100%", padding: "7px 8px" }}
                value={rule.output_format || "global"}
                onChange={(e) =>
                  onChange({ ...rule, output_format: e.target.value as "global" | OutputFormatOption })
                }
              >
                <option value="global">{isYoutube ? "MP4 (Por defecto)" : "Usar formato global (Ajustes)"}</option>
                <option value="mp4">MP4 (Rápido • Copy)</option>
                <option value="mov">MOV (QuickTime • Rápido Copy)</option>
                {!isYoutube && (
                  <>
                    <option value="mov_pcm">MOV (Audio PCM 16-bit • Máx. compatibilidad)</option>
                    <option value="mov_pcm24">MOV (Audio PCM 24-bit • Legado)</option>
                  </>
                )}
                <option value="mkv">MKV (Instantáneo • 0 espera)</option>
                {!isYoutube && <option value="ts">TS (Instantáneo • Directo)</option>}
              </select>
            </div>
          </div>

          {!isYoutube && (
            <label className="modern-switch" style={{ fontSize: "12px", padding: "8px 10px", borderRadius: "8px", background: "var(--surface-subtle)", border: "1px solid var(--border-subtle)" }}>
              <input
                type="checkbox"
                checked={Boolean(rule.stable_sync)}
                onChange={(e) => onChange({ ...rule, stable_sync: e.target.checked })}
              />
              <span className="modern-switch-track" aria-hidden="true" />
              <span>🛡️ Modo edición estable (normalizar CFR + resincronizar audio)</span>
            </label>
          )}
          </>
          )}

          {section === "filters" && (
          <>
          {/* Game Filter (Streams only) */}
          {!isYoutube && (
          <div>
            <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
              🎮 Juego / Categoría (Opcional):
            </label>
            <input
              type="text"
              className="search-input"
              style={{
                width: "100%",
                padding: "7px 10px",
                background: "var(--bg-secondary)",
                borderRadius: "6px",
                border: "1px solid var(--border-color)",
              }}
              placeholder="Grabar solo si juega a..."
              value={rule.category_filter || ""}
              onChange={(e) => onChange({ ...rule, category_filter: e.target.value })}
            />
          </div>
          )}

          {/* Title Keywords / Regex Filter */}
          <div>
            <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
              🔍 Filtro por Título / Palabras clave (Opcional):
            </label>
            <input
              type="text"
              className="search-input"
              style={{
                width: "100%",
                padding: "7px 10px",
                background: "var(--bg-secondary)",
                borderRadius: "6px",
                border: "1px solid var(--border-color)",
              }}
              placeholder="Ej: Torneo|Subathon|IRL (deja vacío para grabar cualquier título)"
              value={rule.title_regex || ""}
              onChange={(e) => onChange({ ...rule, title_regex: e.target.value })}
            />
          </div>

          {/* Negative Title Exclusion Filter */}
          <div>
            <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
              🚫 Excluir si el título contiene (Opcional):
            </label>
            <input
              type="text"
              className="search-input"
              style={{
                width: "100%",
                padding: "7px 10px",
                background: "var(--bg-secondary)",
                borderRadius: "6px",
                border: "1px solid var(--border-color)",
              }}
              placeholder="Ej: rerun, repetición, vodcast (separado por comas)"
              value={rule.exclude_title_regex || ""}
              onChange={(e) => onChange({ ...rule, exclude_title_regex: e.target.value })}
            />
          </div>

          {/* Group / Tag */}
          <div>
            <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
              🏷️ Grupo / Etiqueta (Opcional):
            </label>
            <input
              type="text"
              className="search-input"
              style={{
                width: "100%",
                padding: "7px 10px",
                background: "var(--bg-secondary)",
                borderRadius: "6px",
                border: "1px solid var(--border-color)",
              }}
              placeholder="Ej: Principal, Clips, YouTube"
              value={rule.group_tag || ""}
              onChange={(e) => onChange({ ...rule, group_tag: e.target.value.trim() || undefined })}
            />
          </div>

          {/* Discord Webhook */}
          <div>
            <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
              Webhook Discord (Alertas Live - Opcional):
            </label>
            <input
              type="text"
              className="search-input"
              style={{
                width: "100%",
                padding: "7px 10px",
                background: "var(--bg-secondary)",
                borderRadius: "6px",
                border: "1px solid var(--border-color)",
              }}
              placeholder="https://discord.com/api/webhooks/..."
              value={rule.discord_webhook || ""}
              onChange={(e) => onChange({ ...rule, discord_webhook: e.target.value })}
            />
          </div>

          {/* Custom Filename Template */}
          <div
            style={{
              padding: "8px 10px",
              borderRadius: "8px",
              background: "rgba(255,255,255,0.03)",
              border: "1px solid rgba(255,255,255,0.06)",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={!!rule.use_filename_template}
                onChange={(e) => onChange({ ...rule, use_filename_template: e.target.checked })}
              />
              <span>📝 Usar plantilla de nombres personalizada</span>
            </label>
            {rule.use_filename_template && (
              <input
                type="text"
                className="search-input"
                style={{
                  width: "100%",
                  padding: "6px 10px",
                  fontSize: "12px",
                  background: "var(--bg-secondary)",
                  borderRadius: "6px",
                  border: "1px solid var(--border-color)",
                }}
                placeholder={defaultTemplate}
                value={rule.filename_template || ""}
                onChange={(e) => onChange({ ...rule, filename_template: e.target.value })}
              />
            )}
          </div>

          {/* Output Folder */}
          <div>
            <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
              📁 Carpeta de destino (Opcional):
            </label>
            <div style={{ display: "flex", gap: "8px" }}>
              <input
                type="text"
                className="search-input"
                style={{
                  flex: 1,
                  padding: "7px 10px",
                  background: "var(--bg-secondary)",
                  borderRadius: "6px",
                  border: "1px solid var(--border-color)",
                }}
                placeholder={defaultPlaceholder}
                value={rule.output_dir || ""}
                onChange={(e) => onChange({ ...rule, output_dir: e.target.value })}
              />
              <button
                type="button"
                className="tool-action-btn"
                style={{ padding: "6px 12px", fontSize: "12px", whiteSpace: "nowrap" }}
                onClick={async () => {
                  try {
                    const dir = await invoke<string | null>("open_folder_dialog");
                    if (dir) onChange({ ...rule, output_dir: dir });
                  } catch (e) {
                    console.error(e);
                  }
                }}
              >
                <FolderOpen size={14} style={{ marginRight: "6px", verticalAlign: "text-bottom" }} />
                Examinar...
              </button>
            </div>
          </div>

          </>
          )}

          {/* Chained Post-Processing Rules */}
          {section === "post" && (
          <div
            style={{
              padding: "12px",
              background: "var(--surface-subtle)",
              borderRadius: "10px",
              border: "1px solid var(--border-color)",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
            }}
          >
            <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--accent-theme)" }}>
              Post-proceso automático al terminar el directo
            </div>
            <label className="modern-switch" style={{ fontSize: "12px" }}>
              <input
                type="checkbox"
                checked={Boolean(rule.auto_organize_by_category)}
                onChange={(e) => onChange({ ...rule, auto_organize_by_category: e.target.checked })}
              />
              <span className="modern-switch-track" aria-hidden="true" />
              <span>Organizar en subcarpeta según juego/categoría</span>
            </label>
            <label className="modern-switch" style={{ fontSize: "12px" }}>
              <input
                type="checkbox"
                checked={Boolean(rule.auto_transcribe_srt)}
                onChange={(e) => onChange({ ...rule, auto_transcribe_srt: e.target.checked })}
              />
              <span className="modern-switch-track" aria-hidden="true" />
              <span>Generar transcripción .srt/.ass en segundo plano (Whisper)</span>
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Auto-enviar al Compresor:</span>
              <select
                className="platform-select"
                style={{ padding: "4px 8px", fontSize: "12px" }}
                value={rule.auto_compress_preset || ""}
                onChange={(e) => onChange({ ...rule, auto_compress_preset: e.target.value })}
              >
                <option value="">No comprimir automáticamente</option>
                <option value="smart_2gb">🧠 Inteligente &lt;2GB (Auto calidad/tamaño)</option>
                <option value="master_hevc_10bit">Maestro 10-bit HEVC</option>
                <option value="web_1080p30">Web 1080p30 (+faststart)</option>
                <option value="telegram_2gb">Telegram &lt;2GB</option>
                <option value="discord_25mb">Discord &lt;25MB</option>
              </select>
            </div>
          </div>
          )}
        </div>

        <div className="video-preview-footer">
          <span style={{ fontSize: "12px", color: "#94a3b8" }}>
            Los cambios se aplicarán al radar de inmediato.
          </span>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              className="ai-btn-secondary"
              style={{ padding: "6px 14px", fontSize: "12px" }}
              onClick={onClose}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="ai-btn-primary"
              style={{ padding: "6px 16px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px" }}
              onClick={onSave}
            >
              <Save size={14} />
              <span>Guardar Cambios</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
