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
  if (!rule) return null;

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
            background: "#0f172a",
            maxHeight: "76vh",
            overflowY: "auto",
          }}
        >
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

          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1.2fr", gap: "10px" }}>
            <div>
              <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                Canal:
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
              🎯 Modo al Iniciar Directo:
            </label>
            <select
              className="platform-select"
              style={{ width: "100%", padding: "7px 8px" }}
              value={rule.record_mode || "live"}
              onChange={(e) =>
                onChange({
                  ...rule,
                  record_mode: e.target.value as "live" | "dvr_from_start" | "notify_only",
                })
              }
            >
              <option value="live">🔴 Grabar Live en directo (Normal)</option>
              <option value="dvr_from_start">⏪ Grabar desde Minuto 0 (M3U8 DVR + fallback automático a Live)</option>
              <option value="notify_only">🔔 Solo Notificar y Entregar M3U8 (sin descargar automático)</option>
            </select>
            <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
              {rule.record_mode === "dvr_from_start"
                ? "Intenta descargar desde el segmento 0 del VOD en curso (index-dvr.m3u8). Si el streamer desactivó VODs, graba el live normal."
                : rule.record_mode === "notify_only"
                ? "No descarga nada automáticamente: envía notificación y guarda el M3U8 (Source + DVR) en el panel para que lo copies o descargues."
                : "Inicia la grabación en tiempo real en cuanto el canal entra en directo."}
            </div>
          </div>

          {/* Ad Handling (Ads) + Format */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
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

            <div>
              <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                🎬 Formato de Grabación:
              </label>
              <select
                className="platform-select"
                style={{ width: "100%", padding: "7px 8px" }}
                value={rule.output_format || "global"}
                onChange={(e) =>
                  onChange({ ...rule, output_format: e.target.value as "global" | OutputFormatOption })
                }
              >
                <option value="global">Usar formato global (Ajustes)</option>
                <option value="mp4">MP4 (Rápido • Copy)</option>
                <option value="mov">MOV (QuickTime • Rápido Copy)</option>
                <option value="mov_pcm">MOV (Audio PCM 16-bit • Máx. compatibilidad)</option>
                <option value="mov_pcm24">MOV (Audio PCM 24-bit • Legado)</option>
                <option value="mkv">MKV (Instantáneo • 0 espera)</option>
                <option value="ts">TS (Instantáneo • Directo)</option>
              </select>
            </div>
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", cursor: "pointer", padding: "6px 10px", borderRadius: "6px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }}>
            <input
              type="checkbox"
              checked={Boolean(rule.stable_sync)}
              onChange={(e) => onChange({ ...rule, stable_sync: e.target.checked })}
            />
            <span>🛡️ Modo edición estable (normalizar CFR + resincronizar audio)</span>
          </label>

          {/* Game Filter */}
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

          {/* Chained Post-Processing Rules */}
          <div
            style={{
              padding: "10px 12px",
              background: "var(--bg-secondary)",
              borderRadius: "8px",
              border: "1px solid var(--border-color)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--accent-theme)" }}>
              Post-proceso automático al terminar el directo
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={Boolean(rule.auto_organize_by_category)}
                onChange={(e) => onChange({ ...rule, auto_organize_by_category: e.target.checked })}
              />
              <span>Organizar en subcarpeta según juego/categoría</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={Boolean(rule.auto_transcribe_srt)}
                onChange={(e) => onChange({ ...rule, auto_transcribe_srt: e.target.checked })}
              />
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
                <option value="master_hevc_10bit">Maestro 10-bit HEVC</option>
                <option value="web_1080p30">Web 1080p30 (+faststart)</option>
                <option value="telegram_2gb">Telegram &lt;2GB</option>
                <option value="discord_25mb">Discord &lt;25MB</option>
              </select>
            </div>
          </div>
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
