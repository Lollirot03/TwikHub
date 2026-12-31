import { Dispatch, MutableRefObject, SetStateAction, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Blocks,
  FolderOpen,
  Globe,
  KeyRound,
  Palette,
  Rocket,
  Settings,
  Tag,
  User,
} from "lucide-react";
import { WebAccountsPanel } from "./WebAccountsPanel";
import {
  AppConfig,
  EnabledModulesConfig,
  OutputFormatOption,
  WatchTarget,
} from "../types/twikhub";
import { StudioShortcutsConfig } from "../types/studio";
import { formatOutputLabel } from "../utils/formatters";
import { ShortcutsSettingsCard } from "./studio/ShortcutsSettingsCard";

export type SettingsSubTab = "general" | "accounts" | "modules" | "storage" | "templates" | "advanced" | "web";

interface SettingsTabProps {
  config: AppConfig;
  configRef: MutableRefObject<AppConfig | null>;
  setConfig: Dispatch<SetStateAction<AppConfig | null>>;
  settingsSubTab: SettingsSubTab;
  setSettingsSubTab: (tab: SettingsSubTab) => void;
  settingsSearch: string;
  setSettingsSearch: (s: string) => void;
  themeMode: "omni_dark" | "midnight" | "light" | "solarized" | "tonho";
  setThemeMode: (m: "omni_dark" | "midnight" | "light" | "solarized" | "tonho") => void;
  accentTheme: string;
  setAccentTheme: (t: any) => void;
  onQueueComplete: string;
  setOnQueueComplete: (v: string) => void;
  speedLimitMbps: string;
  handleUpdateGlobalSpeedLimit: (val: string | number, forceAll: boolean) => void;
  hasActiveDownloads: boolean;
  hasDaemonRecording?: boolean;
  customToken: string;
  setCustomToken: (t: string) => void;
  loginMessage: string;
  setLoginMessage: (m: string) => void;
  handleInternalLogin: () => void;
  handleBrowserLogin: (browser: string, label: string) => void;
  setDaemonTargets: Dispatch<SetStateAction<WatchTarget[]>>;
  availableUpdate: { version: string } | null;
  updateCheckState: "idle" | "checking" | "available" | "uptodate" | "downloading" | "error";
  updateMessage: string | null;
  updateProgressPct: number;
  handleCheckForUpdates: (silent: boolean) => void;
  handleInstallUpdate: () => void;
  openBrowserUrl: (url: string) => void;
  updateNotificationSetting: (
    key:
      | "win_notifications_enabled"
      | "notify_live_streams"
      | "notify_daemon_events"
      | "notify_download_complete"
      | "notify_studio_exports"
      | "notify_errors"
      | "notify_sound",
    val: boolean
  ) => void;
  sendWinNotification: (req: any) => void;
  studioShortcuts: StudioShortcutsConfig;
  ffmpegPath: string;
  currentTemplate: string;
  setCurrentTemplate: (t: string) => void;
  updatePreview: (t: string) => void;
  previewFilename: string;
  gpuEncoderName: string;
  postDownloadScript: string;
  setPostDownloadScript: (s: string) => void;
  updatingYtdlp: boolean;
  setUpdatingYtdlp: (v: boolean) => void;
  ytdlAutoUpdate: boolean;
  setYtdlAutoUpdate: (v: boolean) => void;
  ytdlCustomPath: string;
  setYtdlCustomPath: (p: string) => void;
  ytdlMaxConcurrent: number;
  setYtdlMaxConcurrent: (n: number) => void;
  ytdlDefaultQuality: string;
  setYtdlDefaultQuality: (q: string) => void;
  ytdlDefaultAudio: string;
  setYtdlDefaultAudio: (a: string) => void;
  ytdlEmbedMetadata: boolean;
  setYtdlEmbedMetadata: (v: boolean) => void;
  ytdlEmbedChapters: boolean;
  setYtdlEmbedChapters: (v: boolean) => void;
  ytdlDownloadSubs: boolean;
  setYtdlDownloadSubs: (v: boolean) => void;
  ytdlSubsLangs: string;
  setYtdlSubsLangs: (l: string) => void;
  ytdlEmbedSubs: boolean;
  setYtdlEmbedSubs: (v: boolean) => void;
  ytdlSponsorBlock: string;
  setYtdlSponsorBlock: (s: string) => void;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

const DEFAULT_ENABLED_MODULES: EnabledModulesConfig = {
  web_downloader: true,
  batch_downloader: true,
  radar_24_7: true,
  clip_studio: true,
  subtitles_studio: true,
  compressor: true,
};

export function SettingsTab({
  config,
  configRef,
  setConfig,
  settingsSubTab,
  setSettingsSubTab,
  settingsSearch,
  setSettingsSearch,
  themeMode,
  setThemeMode,
  accentTheme,
  setAccentTheme,
  onQueueComplete,
  setOnQueueComplete,
  speedLimitMbps,
  handleUpdateGlobalSpeedLimit,
  hasActiveDownloads,
  customToken,
  setCustomToken,
  loginMessage,
  setLoginMessage,
  handleInternalLogin,
  handleBrowserLogin,
  setDaemonTargets,
  availableUpdate,
  updateCheckState,
  updateMessage,
  updateProgressPct,
  handleCheckForUpdates,
  handleInstallUpdate,
  openBrowserUrl,
  updateNotificationSetting,
  sendWinNotification,
  studioShortcuts,
  ffmpegPath,
  currentTemplate,
  setCurrentTemplate,
  updatePreview,
  previewFilename,
  gpuEncoderName,
  postDownloadScript,
  setPostDownloadScript,
  updatingYtdlp,
  setUpdatingYtdlp,
  ytdlAutoUpdate,
  setYtdlAutoUpdate,
  ytdlCustomPath,
  setYtdlCustomPath,
  ytdlMaxConcurrent,
  setYtdlMaxConcurrent,
  ytdlDefaultQuality,
  setYtdlDefaultQuality,
  ytdlDefaultAudio,
  setYtdlDefaultAudio,
  ytdlEmbedMetadata,
  setYtdlEmbedMetadata,
  ytdlEmbedChapters,
  setYtdlEmbedChapters,
  ytdlDownloadSubs,
  setYtdlDownloadSubs,
  ytdlSubsLangs,
  setYtdlSubsLangs,
  ytdlEmbedSubs,
  setYtdlEmbedSubs,
  ytdlSponsorBlock,
  setYtdlSponsorBlock,
  showToast,
  hasDaemonRecording = false,
}: SettingsTabProps) {
  const [updatingGalleryDl, setUpdatingGalleryDl] = useState(false);
  const [copyingDiag, setCopyingDiag] = useState(false);
  return (
    <div style={{ maxWidth: "100%", width: "100%" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: "12px", flexWrap: "wrap", marginBottom: "10px" }}>
        <h2 style={{ fontSize: "17px", margin: 0, display: "inline-flex", alignItems: "center", gap: "8px" }}>
          <Settings size={18} />
          <span>Ajustes & Motores</span>
        </h2>
        <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
          Almacenamiento, plantillas, notificaciones y motores de descarga
        </span>
      </div>

      <div className="settings-shell">
        <aside className="settings-nav-pane">
          <input
            type="text"
            className="settings-search-input"
            placeholder="Buscar ajuste..."
            value={settingsSearch}
            onChange={(e) => {
              const val = e.target.value;
              setSettingsSearch(val);
              const q = val.trim().toLowerCase();
              if (!q) return;
              if (q.includes("cuenta") || q.includes("instagram") || q.includes("facebook") || q.includes("reddit") || q.includes("youtube") || q.includes("tiktok") || q.includes("twitter") || q.includes("x ")) {
                setSettingsSubTab("accounts");
              } else if (q.includes("tema") || q.includes("bandeja") || q.includes("twitch") || q.includes("ads") || q.includes("anuncio") || q.includes("portapapeles") || q.includes("notif") || q.includes("davinci")) {
                setSettingsSubTab("general");
              } else if (q.includes("ruta") || q.includes("carpeta") || q.includes("almacen")) {
                setSettingsSubTab("storage");
              } else if (q.includes("plantilla") || q.includes("nombre")) {
                setSettingsSubTab("templates");
              } else if (q.includes("ffmpeg") || q.includes("gpu") || q.includes("velocidad") || q.includes("script") || q.includes("discord")) {
                setSettingsSubTab("advanced");
              } else if (q.includes("yt-dlp") || q.includes("web") || q.includes("sponsor")) {
                setSettingsSubTab("web");
              } else if (q.includes("modul") || q.includes("módul") || q.includes("pestaña") || q.includes("herramienta")) {
                setSettingsSubTab("modules");
              }
            }}
          />
          {[
            { id: "general", icon: <Settings size={15} />, label: "General & Apariencia" },
            { id: "accounts", icon: <KeyRound size={15} />, label: "Cuentas" },
            { id: "modules", icon: <Blocks size={15} />, label: "Módulos y Funciones" },
            { id: "storage", icon: <FolderOpen size={15} />, label: "Rutas & Carpetas" },
            { id: "templates", icon: <Tag size={15} />, label: "Plantillas de Nombre" },
            { id: "advanced", icon: <Rocket size={15} />, label: "Motores & FFmpeg" },
            { id: "web", icon: <Globe size={15} />, label: "Descargas Web (yt-dlp)" },
          ].map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`settings-nav-item ${settingsSubTab === cat.id ? "active" : ""}`}
              onClick={() => setSettingsSubTab(cat.id as SettingsSubTab)}
            >
              <span style={{ display: "inline-flex", alignItems: "center" }}>{cat.icon}</span>
              <span>{cat.label}</span>
            </button>
          ))}
        </aside>
        <div className="settings-content-pane">
          {settingsSubTab === "accounts" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <WebAccountsPanel showToast={showToast} />
            </div>
          )}

          {settingsSubTab === "general" && (
            <div className="settings-grid-2col">
              {/* Cuenta de Twitch */}
              <div className="settings-card" style={{ gridColumn: "1 / -1" }}>
                {config.twitch_username ? (
                  <div style={{ display: "flex", alignItems: "center", gap: "14px", padding: "10px 14px", background: "rgba(145, 70, 255, 0.08)", borderRadius: "8px", border: "1px solid rgba(145, 70, 255, 0.3)", flexWrap: "wrap" }}>
                    {config.twitch_avatar ? (
                      <img
                        src={config.twitch_avatar}
                        alt="Avatar"
                        style={{ width: "40px", height: "40px", borderRadius: "50%", objectFit: "cover", border: "2px solid var(--twitch-purple)" }}
                        onError={(e) => {
                          e.currentTarget.onerror = null;
                          e.currentTarget.src = "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb97-44c18640fe59-profile_image-70x70.png";
                        }}
                      />
                    ) : (
                      <div style={{ width: "40px", height: "40px", borderRadius: "50%", background: "var(--twitch-purple)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: "16px" }}>
                        {config.twitch_username.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "15px", color: "var(--text-main)" }}>{config.twitch_username}</strong>
                        <span style={{ fontSize: "12px", color: "var(--accent-amber)", fontWeight: 600 }}>👑 Sub / Turbo Activo</span>
                      </div>
                      <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Directos sin anuncios • Acceso a VODs exclusivos de suscriptores</div>
                    </div>
                    <button
                      type="button"
                      className="btn-cancel"
                      style={{ marginLeft: "auto", padding: "6px 14px", fontSize: "12px" }}
                      onClick={async () => {
                        await invoke("logout_twitch");
                        const cfg = await invoke<AppConfig>("get_config");
                        setConfig(cfg);
                        setLoginMessage("Sesión de Twitch cerrada correctamente.");
                        showToast("Sesión Cerrada", "Has desconectado tu cuenta de Twitch.", "info");
                      }}
                    >
                      Cerrar Sesión
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="settings-card-header">
                      <div className="settings-card-title" style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                        <User size={16} />
                        <span>Iniciar sesión con Twitch</span>
                      </div>
                    </div>
                    <div className="settings-card-desc" style={{ marginBottom: "10px", lineHeight: "1.45" }}>
                      Vincula tu cuenta de Twitch para ver directos sin publicidad y descargar VODs exclusivos de suscriptores.
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                      <div style={{ display: "flex", gap: "8px" }}>
                        <button
                          type="button"
                          className="browser-login-btn primary-browser-btn"
                          style={{ flex: 1, borderColor: "rgba(145, 70, 255, 0.6)", background: "rgba(145, 70, 255, 0.12)" }}
                          onClick={handleInternalLogin}
                        >
                          🔑 Iniciar sesión con navegador interno (Vinculación Automática)
                        </button>
                        <button
                          type="button"
                          className="browser-login-btn"
                          style={{ width: "auto", padding: "0 14px", borderColor: "rgba(145, 70, 255, 0.4)", whiteSpace: "nowrap" }}
                          title="Comprobar y vincular inmediatamente la sesión si ya iniciaste sesión en el navegador interno"
                          onClick={() => handleBrowserLogin("webview", "Navegador Interno")}
                        >
                          🔄 Sincronizar Sesión
                        </button>
                      </div>

                      <button type="button" className="browser-login-btn" style={{ borderColor: "rgba(251, 84, 43, 0.4)" }} onClick={() => handleBrowserLogin("brave", "Brave")}>
                        🦁 Importar sesión desde Brave
                      </button>
                      <button type="button" className="browser-login-btn" onClick={() => handleBrowserLogin("chrome", "Google Chrome")}>
                        🌐 Importar sesión desde Chrome
                      </button>
                      <button type="button" className="browser-login-btn" onClick={() => handleBrowserLogin("edge", "Microsoft Edge")}>
                        🌀 Importar sesión desde Edge
                      </button>
                      <button type="button" className="browser-login-btn" onClick={() => handleBrowserLogin("firefox", "Firefox")}>
                        🦊 Importar desde Firefox
                      </button>

                      <details style={{ marginTop: "10px", fontSize: "12px", color: "var(--text-muted)" }}>
                        <summary style={{ cursor: "pointer", userSelect: "none", padding: "4px 0" }}>
                          ⚙️ Opciones manuales (pegar auth-token directamente)
                        </summary>
                        <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
                          <input
                            type="password"
                            className="search-input"
                            style={{ flex: 1, padding: "8px 12px", fontSize: "12.5px" }}
                            placeholder="Pegar auth-token de cookie de Twitch..."
                            value={customToken}
                            onChange={(e) => setCustomToken(e.target.value)}
                          />
                          <button
                            type="button"
                            className="download-action-btn"
                            style={{ padding: "8px 16px", fontSize: "12px" }}
                            onClick={async () => {
                              try {
                                const user = await invoke<any>("login_twitch_token", { token: customToken.trim() });
                                setLoginMessage(`¡Conectado exitosamente como ${user.display_name || user.username}!`);
                                const cfg = await invoke<AppConfig>("get_config");
                                setConfig(cfg);
                                showToast("Sesión Iniciada", `Conectado como ${user.display_name || user.username}`, "success");
                              } catch (err: any) {
                                setLoginMessage(`Error al validar token: ${err}`);
                              }
                            }}
                          >
                            Guardar Token
                          </button>
                        </div>
                      </details>

                      {loginMessage && (
                        <div style={{ fontSize: "12.5px", color: "var(--accent-amber)", marginTop: "6px", lineHeight: 1.4 }}>
                          {loginMessage}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Apariencia & Temas de Acento */}
              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title" style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                    <Palette size={16} />
                    <span>Apariencia & Paleta de Acento</span>
                  </div>
                  <span className="badge-tag">TEMA</span>
                </div>
                <div className="settings-card-desc" style={{ marginTop: "14px" }}>
                  Estilo de superficie y fondo (5 temas completos):
                </div>
                <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "14px" }}>
                  {[
                    { id: "omni_dark", name: "Obsidian Neutro (Por defecto)", swatch: "#15161b" },
                    { id: "midnight", name: "Midnight Blue", swatch: "#090d16" },
                    { id: "light", name: "Light Studio", swatch: "#f3f5f8" },
                    { id: "solarized", name: "Solarized Dark", swatch: "#002b36" },
                    { id: "tonho", name: "Tonho Espresso", swatch: "#1a1715" },
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="tool-action-btn"
                      style={{
                        padding: "6px 12px",
                        border: themeMode === s.id ? "2px solid var(--accent-theme)" : "1px solid var(--border-color)",
                        background: themeMode === s.id ? "var(--surface-elevated)" : undefined,
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                      }}
                      onClick={() => {
                        setThemeMode(s.id as any);
                        const newCfg = { ...config, theme_mode: s.id as any };
                        setConfig(newCfg);
                        configRef.current = newCfg;
                        invoke("save_config", { config: newCfg }).catch(console.warn);
                        showToast("Superficie Aplicada", `Modo visual: ${s.name}`, "info");
                      }}
                    >
                      <span
                        style={{
                          width: "12px",
                          height: "12px",
                          borderRadius: "4px",
                          background: s.swatch,
                          border: "1px solid rgba(128,128,128,0.45)",
                        }}
                      />
                      <span style={{ fontSize: "12px", fontWeight: themeMode === s.id ? 700 : 500 }}>{s.name}</span>
                    </button>
                  ))}
                </div>

                <div className="settings-card-desc">
                  Personaliza los colores de acento, bordes y brillo de la aplicación:
                </div>
                <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                  {[
                    { id: "amber", name: "Cyberpunk Amber", color: "#f5a524" },
                    { id: "purple", name: "Twitch Violet", color: "#9146ff" },
                    { id: "green", name: "Kick Acid Green", color: "#53fc18" },
                    { id: "cyan", name: "Ocean Cyan", color: "#06b6d4" },
                    { id: "red", name: "Crimson Red", color: "#ef4444" },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className="tool-action-btn"
                      style={{
                        padding: "6px 12px",
                        border: accentTheme === t.id ? `2px solid ${t.color}` : "1px solid var(--border-color)",
                        background: accentTheme === t.id ? "rgba(255,255,255,0.08)" : undefined,
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                      }}
                      onClick={() => {
                        setAccentTheme(t.id as any);
                        const newCfg = { ...config, accent_theme: t.id };
                        setConfig(newCfg);
                        invoke("save_config", { config: newCfg });
                        showToast("Tema Aplicado", `Tema cambiado a ${t.name}`, "info");
                      }}
                    >
                      <span style={{ width: "10px", height: "10px", borderRadius: "50%", background: t.color }} />
                      <span style={{ fontSize: "12px", fontWeight: accentTheme === t.id ? 700 : 500 }}>{t.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Comportamiento al Finalizar Cola */}
              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">🖥️ Cola y Post-Descarga</div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  <div style={{ marginTop: "6px" }}>
                    <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                      Acción al finalizar todas las descargas de la cola:
                    </label>
                    <select
                      className="platform-select"
                      style={{ width: "100%", padding: "8px" }}
                      value={onQueueComplete}
                      onChange={(e) => {
                        const val = e.target.value;
                        setOnQueueComplete(val);
                        const newCfg = { ...config, on_queue_complete: val };
                        setConfig(newCfg);
                        invoke("save_config", { config: newCfg });
                        showToast("Acción de Cola", `Configurado: ${val}`, "info");
                      }}
                    >
                      <option value="none">Ninguna acción (mantener aplicación abierta)</option>
                      <option value="sound">Reproducir sonido de notificación de éxito</option>
                      <option value="close_app">Cerrar TwikHub automáticamente</option>
                      <option value="sleep">Poner Windows PC en modo suspensión</option>
                      <option value="shutdown">Apagar Windows PC automáticamente (con cuenta regresiva)</option>
                    </select>
                  </div>

                  <div style={{ marginTop: "10px", paddingTop: "10px", borderTop: "1px solid var(--border-color)" }}>
                    <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "6px" }}>
                      Al cerrar la ventana principal (X):
                    </label>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: "8px" }}>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{
                          padding: "10px 12px",
                          textAlign: "left",
                          border: (config.close_to_tray ?? true) ? "2px solid var(--accent-theme)" : "1px solid var(--border-color)",
                          background: (config.close_to_tray ?? true) ? "var(--surface-elevated)" : undefined,
                        }}
                        onClick={() => {
                          const newCfg = { ...config, close_to_tray: true };
                          setConfig(newCfg);
                          configRef.current = newCfg;
                          invoke("save_config", { config: newCfg }).catch(console.warn);
                          showToast("Bandeja del sistema", "Al cerrar la ventana, TwikHub seguirá activo en la bandeja.", "info");
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: "12.5px", display: "flex", alignItems: "center", gap: "6px" }}>
                          <span>Seguir en la bandeja</span>
                        </div>
                        <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "2px" }}>
                          Descargas y Daemon 24/7 continúan en segundo plano.
                        </div>
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{
                          padding: "10px 12px",
                          textAlign: "left",
                          border: config.close_to_tray === false ? "2px solid var(--accent-theme)" : "1px solid var(--border-color)",
                          background: config.close_to_tray === false ? "var(--surface-elevated)" : undefined,
                        }}
                        onClick={() => {
                          const newCfg = { ...config, close_to_tray: false };
                          setConfig(newCfg);
                          configRef.current = newCfg;
                          invoke("save_config", { config: newCfg }).catch(console.warn);
                          showToast("Cierre completo", "Al cerrar la ventana se cerrará TwikHub por completo.", "info");
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: "12.5px" }}>✕ Salir completamente</div>
                        <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "2px" }}>
                          Detiene la aplicación al pulsar la X de la ventana.
                        </div>
                      </button>
                    </div>
                  </div>

                  <label className="settings-checkbox-row" style={{ marginTop: "8px" }}>
                    <input
                      type="checkbox"
                      checked={Boolean(config.clipboard_watcher)}
                      onChange={(e) => {
                        const newCfg = { ...config, clipboard_watcher: e.target.checked };
                        setConfig(newCfg);
                        configRef.current = newCfg;
                        invoke("save_config", { config: newCfg }).catch(console.warn);
                        showToast(
                          e.target.checked ? "Monitor de portapapeles activado" : "Monitor de portapapeles desactivado",
                          e.target.checked
                            ? "Al volver a TwikHub con un enlace copiado, te ofrecerá analizarlo en 1 clic."
                            : "Ya no se revisará el portapapeles al enfocar la ventana.",
                          "info"
                        );
                      }}
                    />
                    <div>
                      <div className="settings-checkbox-label">📋 Detectar enlaces del portapapeles al enfocar TwikHub</div>
                      <div className="settings-checkbox-sub">
                        Opcional: detecta enlaces de Twitch, Kick, YouTube, Instagram, TikTok o .m3u8 al volver a la ventana.
                      </div>
                    </div>
                  </label>
                </div>
              </div>

              {/* Velocidad General de Descarga */}
              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">⚡ Velocidad General de Descarga</div>
                  <span className="badge-tag">
                    {parseFloat(speedLimitMbps) > 0 ? `${parseFloat(speedLimitMbps)} MB/s` : "SIN LÍMITE"}
                  </span>
                </div>
                <div className="settings-card-desc">
                  Límite global de velocidad para descargas nuevas, Daemon 24/7, descargas web y descargas activas en tiempo real (0 = velocidad máxima):
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", marginBottom: "10px" }}>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    className="search-input"
                    style={{ width: "110px", padding: "8px 12px", fontSize: "13px" }}
                    value={speedLimitMbps}
                    onChange={(e) => handleUpdateGlobalSpeedLimit(e.target.value, false)}
                  />
                  <span style={{ fontSize: "13px", fontWeight: 700 }}>MB/s</span>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    {parseFloat(speedLimitMbps) > 0
                      ? `(Equivale a aprox. ${(parseFloat(speedLimitMbps) * 8).toFixed(1)} Mbps)`
                      : "(0 = sin límite de velocidad)"}
                  </span>
                </div>
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                  {[
                    { val: 0, label: "∞ Sin límite" },
                    { val: 1, label: "1 MB/s" },
                    { val: 2.5, label: "2.5 MB/s" },
                    { val: 5, label: "5 MB/s" },
                    { val: 10, label: "10 MB/s" },
                    { val: 25, label: "25 MB/s" },
                  ].map((preset) => {
                    const currentGlobal = parseFloat(speedLimitMbps) || 0;
                    const isSel = Math.abs(currentGlobal - preset.val) < 0.01;
                    return (
                      <button
                        key={preset.val}
                        type="button"
                        className={`dl-speed-preset-btn ${isSel ? "active" : ""}`}
                        style={{ padding: "5px 10px", fontSize: "12px" }}
                        onClick={() => {
                          handleUpdateGlobalSpeedLimit(preset.val, false);
                          showToast(
                            "Velocidad Global",
                            preset.val > 0
                              ? `Límite global fijado en ${preset.val} MB/s (~${preset.val * 8} Mbps)`
                              : "Límite global eliminado (velocidad máxima)",
                            "info"
                          );
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                  {hasActiveDownloads && (
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ marginLeft: "auto", padding: "5px 10px", fontSize: "12px" }}
                      onClick={() => {
                        const val = parseFloat(speedLimitMbps) || 0;
                        handleUpdateGlobalSpeedLimit(val, true);
                        showToast(
                          "Aplicado a Activas",
                          val > 0
                            ? `Todas las descargas en curso limitadas a ${val} MB/s`
                            : "Límite eliminado en todas las descargas en curso",
                          "success"
                        );
                      }}
                      title="Forzar este límite global incluso en descargas activas con límite personalizado"
                    >
                      ↻ Aplicar a todas las activas
                    </button>
                  )}
                </div>
              </div>

              {/* Formato de Vídeo, Backup y Actualizaciones */}
              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">🎬 Formato de Vídeo y Edición (Editores NLE)</div>
                  <span className="badge-tag">{formatOutputLabel(config.default_output_format)}</span>
                </div>
                <div className="settings-card-desc">
                  Contenedor predeterminado para descargas rápidas, Daemon 24/7 y nuevas descargas (MP4 y MOV finalizan automáticamente con <code>+faststart</code>):
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <select
                    className="platform-select"
                    style={{ width: "100%", padding: "8px 10px" }}
                    value={config.default_output_format || "mp4"}
                    onChange={(e) => {
                      const fmt = e.target.value as OutputFormatOption;
                      const newCfg = { ...config, default_output_format: fmt };
                      setConfig(newCfg);
                      invoke("save_config", { config: newCfg }).catch(console.warn);
                      showToast("Formato Guardado", `Formato predeterminado: ${formatOutputLabel(fmt)}`, "info");
                    }}
                  >
                    <option value="mp4">MP4 Universal (Rápido • Copy)</option>
                    <option value="mov">MOV (QuickTime • Rápido Copy)</option>
                    <option value="mov_pcm">MOV (Audio PCM 16-bit • Linux / Máx. compatibilidad)</option>
                    <option value="mov_pcm24">MOV (Audio PCM 24-bit • Legado / Archivo grande)</option>
                    <option value="mkv">MKV Matroska (Instantáneo • 0 espera)</option>
                    <option value="ts">TS MPEG-TS (Instantáneo • Directo)</option>
                  </select>

                  <label className="settings-checkbox-item">
                    <input
                      type="checkbox"
                      checked={Boolean(config.stable_edit_sync)}
                      onChange={(e) => {
                        const newCfg = { ...config, stable_edit_sync: e.target.checked };
                        setConfig(newCfg);
                        invoke("save_config", { config: newCfg }).catch(console.warn);
                      }}
                    />
                    <div>
                      <div className="settings-checkbox-label">🛡️ Modo edición estable por defecto (CFR + Sync Audio)</div>
                      <div className="settings-checkbox-sub">
                        Normaliza FPS constante (CFR) y resincroniza audio al finalizar. Útil en directos muy largos con microcortes (tarda más que Copy).
                      </div>
                    </div>
                  </label>

                  <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "10px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-main)" }}>
                        📺 Manejo Global de Anuncios (Ads en Directos)
                      </span>
                      <span className="badge-tag">
                        {(config.ad_handling || "skip") === "skip" ? "✂️ Ad-Skip" : "📺 Conservar"}
                      </span>
                    </div>
                    <select
                      className="platform-select"
                      style={{ width: "100%", padding: "8px 10px" }}
                      value={config.ad_handling || "skip"}
                      onChange={(e) => {
                        const adMode = e.target.value;
                        const newCfg = { ...config, ad_handling: adMode };
                        configRef.current = newCfg;
                        setConfig(newCfg);
                        invoke("save_config", { config: newCfg }).catch(console.warn);
                        showToast(
                          "Ajuste de Anuncios Guardado",
                          adMode === "skip"
                            ? "Modo global: ✂️ Ad-Skip (Saltar anuncios)"
                            : "Modo global: 📺 Pantalla Alternativa / Conservar todo",
                          "info"
                        );
                      }}
                    >
                      <option value="skip">✂️ Ad-Skip (Saltar segmentos de anuncios automáticamente)</option>
                      <option value="alternative">📺 Pantalla Alternativa / Conservar todo (sin recortar)</option>
                    </select>
                  </div>

                  <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "10px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "8px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-main)" }}>
                        🗜️ Códec de Exportación y Compresión (Ahorro de Peso)
                      </span>
                      <span className="badge-tag">
                        {(config.video_codec_preference || "h264") === "hevc" ? "H.265 / HEVC" : "H.264"} • CRF {config.compression_crf ?? 21}
                      </span>
                    </div>
                    <select
                      className="platform-select"
                      style={{ width: "100%", padding: "8px 10px" }}
                      value={config.video_codec_preference || "h264"}
                      onChange={(e) => {
                        const codec = e.target.value as "h264" | "hevc";
                        const newCfg = { ...config, video_codec_preference: codec };
                        setConfig(newCfg);
                        invoke("save_config", { config: newCfg }).catch(console.warn);
                      }}
                    >
                      <option value="h264">H.264 Optimizado (100% compatible • 20–35% menos peso)</option>
                      <option value="hevc">H.265 / HEVC (Máximo ahorro • 35–55% menos peso con calidad idéntica)</option>
                    </select>

                    <label style={{ fontSize: "12px", color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: "4px" }}>
                      <span>
                        Nivel de compresión (CRF/CQ {config.compression_crf ?? 21} — menor = más calidad, mayor = menos peso):
                      </span>
                      <input
                        type="range"
                        min={18}
                        max={25}
                        step={1}
                        value={config.compression_crf ?? 21}
                        onChange={(e) => {
                          const val = parseInt(e.target.value, 10) || 21;
                          const newCfg = { ...config, compression_crf: val };
                          setConfig(newCfg);
                          invoke("save_config", { config: newCfg }).catch(console.warn);
                        }}
                      />
                    </label>

                    <label className="settings-checkbox-item">
                      <input
                        type="checkbox"
                        checked={Boolean(config.auto_compress_downloads)}
                        onChange={(e) => {
                          const newCfg = { ...config, auto_compress_downloads: e.target.checked };
                          setConfig(newCfg);
                          invoke("save_config", { config: newCfg }).catch(console.warn);
                        }}
                      />
                      <div>
                        <div className="settings-checkbox-label">📦 Auto-comprimir descargas al finalizar</div>
                        <div className="settings-checkbox-sub">
                          Optimiza el peso automáticamente tras descargar (si no reduce el tamaño, conserva el original).
                        </div>
                      </div>
                    </label>

                    <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "10px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "6px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-main)" }}>
                          💾 Protección de disco en Radar 24/7 (GB libres mínimos)
                        </span>
                        <span className="badge-tag">
                          {config.min_free_disk_gb && config.min_free_disk_gb > 0 ? `${config.min_free_disk_gb} GB` : "Sin límite"}
                        </span>
                      </div>
                      <input
                        type="number"
                        min={0}
                        step={5}
                        className="search-input"
                        style={{ width: "100%", padding: "7px 10px", background: "var(--bg-secondary)", borderRadius: "6px", border: "1px solid var(--border-color)" }}
                        placeholder="Ej: 15 (0 = desactivado)"
                        value={config.min_free_disk_gb ?? 0}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          const newCfg = { ...config, min_free_disk_gb: Number.isFinite(v) && v > 0 ? v : 0 };
                          configRef.current = newCfg;
                          setConfig(newCfg);
                          invoke("save_config", { config: newCfg }).catch(console.warn);
                        }}
                      />
                    </div>

                    <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "10px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "8px" }}>
                      <span style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-main)" }}>
                        💼 Respaldo y Portabilidad de Configuración (.json)
                      </span>
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="tool-action-btn"
                          onClick={async () => {
                            try {
                              const saved = await invoke<string | null>("export_app_config_file");
                              if (saved) showToast("Configuración exportada", saved, "success");
                            } catch (e) {
                              showToast("Error exportando", String(e), "error");
                            }
                          }}
                        >
                          📤 Exportar Backup (.json)
                        </button>
                        <button
                          type="button"
                          className="tool-action-btn"
                          onClick={async () => {
                            try {
                              const imported = await invoke<AppConfig | null>("import_app_config_file");
                              if (imported) {
                                configRef.current = imported;
                                setConfig(imported);
                                if (imported.daemon_targets) setDaemonTargets(imported.daemon_targets);
                                showToast("Configuración importada", "Se restauraron tus reglas, canales y preferencias.", "success");
                              }
                            } catch (e) {
                              showToast("Error importando", String(e), "error");
                            }
                          }}
                        >
                          📥 Importar Backup (.json)
                        </button>
                      </div>
                    </div>

                    <div id="twikhub-updates-section" style={{ borderTop: "1px solid var(--border-color)", paddingTop: "10px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-main)" }}>
                          🔄 Actualizaciones Automáticas (GitHub Releases)
                        </span>
                        <span className="badge-tag">
                          {availableUpdate ? `v${availableUpdate.version} lista` : "v1.0.18"}
                        </span>
                      </div>
                      <div style={{ fontSize: "12px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <span>Creado por <strong style={{ color: "var(--text-main)" }}>Lollirot03</strong></span>
                        <span>•</span>
                        <button
                          type="button"
                          style={{ border: "none", background: "transparent", padding: 0, color: "var(--accent-theme)", cursor: "pointer", fontSize: "12px", fontWeight: 600 }}
                          onClick={() => openBrowserUrl("https://github.com/Lollirot03/TwikHub")}
                        >
                          github.com/Lollirot03/TwikHub ↗
                        </button>
                      </div>
                      {updateMessage && (
                        <div style={{ fontSize: "12px", color: updateCheckState === "error" ? "#f87171" : "var(--text-muted)" }}>
                          {updateMessage}
                          {updateCheckState === "downloading" && updateProgressPct > 0 ? ` (${updateProgressPct}%)` : ""}
                        </div>
                      )}
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="tool-action-btn"
                          disabled={updateCheckState === "checking" || updateCheckState === "downloading"}
                          onClick={() => handleCheckForUpdates(false)}
                        >
                          {updateCheckState === "checking" ? "⏳ Buscando..." : "🔍 Buscar actualizaciones"}
                        </button>
                        {availableUpdate && (
                          <button
                            type="button"
                            className="search-btn"
                            style={{ height: "32px", fontSize: "12px" }}
                            disabled={updateCheckState === "downloading"}
                            onClick={handleInstallUpdate}
                          >
                            {updateCheckState === "downloading"
                              ? `⏳ Instalando (${updateProgressPct}%)`
                              : `⚡ Actualizar a v${availableUpdate.version}`}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Notificaciones Nativas de Windows */}
              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">🔔 Notificaciones Nativas de Windows</div>
                  <span className="badge-tag">WINRT</span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  <label className="settings-checkbox-item">
                    <input
                      type="checkbox"
                      checked={config.win_notifications_enabled !== false}
                      onChange={(e) => updateNotificationSetting("win_notifications_enabled", e.target.checked)}
                    />
                    <div>
                      <div className="settings-checkbox-label">Activar notificaciones nativas de Windows 10/11</div>
                      <div className="settings-checkbox-sub">Muestra avisos enriquecidos con avatar y miniatura aunque la app esté minimizada.</div>
                    </div>
                  </label>

                  <label className="settings-checkbox-item">
                    <input
                      type="checkbox"
                      checked={config.notify_live_streams !== false}
                      disabled={config.win_notifications_enabled === false}
                      onChange={(e) => updateNotificationSetting("notify_live_streams", e.target.checked)}
                    />
                    <div className="settings-checkbox-label">Cuando un canal seguido inicie directo (Twitch / Kick)</div>
                  </label>

                  <label className="settings-checkbox-item">
                    <input
                      type="checkbox"
                      checked={config.notify_daemon_events !== false}
                      disabled={config.win_notifications_enabled === false}
                      onChange={(e) => updateNotificationSetting("notify_daemon_events", e.target.checked)}
                    />
                    <div className="settings-checkbox-label">Daemon 24/7 (inicio y fin de grabaciones automáticas)</div>
                  </label>

                  <label className="settings-checkbox-item">
                    <input
                      type="checkbox"
                      checked={config.notify_download_complete !== false}
                      disabled={config.win_notifications_enabled === false}
                      onChange={(e) => updateNotificationSetting("notify_download_complete", e.target.checked)}
                    />
                    <div className="settings-checkbox-label">Descargas finalizadas (directos, VODs, clips y web)</div>
                  </label>

                  <label className="settings-checkbox-item">
                    <input
                      type="checkbox"
                      checked={config.notify_studio_exports !== false}
                      disabled={config.win_notifications_enabled === false}
                      onChange={(e) => updateNotificationSetting("notify_studio_exports", e.target.checked)}
                    />
                    <div className="settings-checkbox-label">Clip Studio 9:16 y Subtítulos IA Whisper finalizados</div>
                  </label>

                  <label className="settings-checkbox-item">
                    <input
                      type="checkbox"
                      checked={config.notify_errors !== false}
                      disabled={config.win_notifications_enabled === false}
                      onChange={(e) => updateNotificationSetting("notify_errors", e.target.checked)}
                    />
                    <div className="settings-checkbox-label">Alertas de errores en descargas, Daemon o exportaciones</div>
                  </label>

                  <label className="settings-checkbox-item">
                    <input
                      type="checkbox"
                      checked={config.notify_sound !== false}
                      disabled={config.win_notifications_enabled === false}
                      onChange={(e) => updateNotificationSetting("notify_sound", e.target.checked)}
                    />
                    <div className="settings-checkbox-label">Reproducir sonido nativo de Windows en las alertas</div>
                  </label>

                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ marginTop: "8px", padding: "8px 12px", width: "100%" }}
                    onClick={() => {
                      sendWinNotification({
                        category: "test",
                        title: "🔔 TwikHub — Notificación de prueba",
                        body: "Las notificaciones enriquecidas de Windows están activas.",
                        subtext: "Avatar circular + miniatura + sonido configurables en Ajustes",
                        force: true,
                      });
                      showToast("Notificación Enviada", "Se envió una notificación nativa de prueba a Windows.", "success");
                    }}
                  >
                    🔔 Enviar notificación de prueba en Windows
                  </button>
                </div>
              </div>

              {/* Atajos de Teclado Personalizables del Estudio de Clips */}
              <div style={{ gridColumn: "1 / -1" }}>
                <ShortcutsSettingsCard
                  shortcuts={studioShortcuts}
                  onUpdateShortcuts={(next) => {
                    const newCfg = { ...config, studio_shortcuts: next };
                    setConfig(newCfg);
                    invoke("save_config", { config: newCfg }).catch(console.warn);
                    showToast("Atajos Guardados", "Atajos del Estudio actualizados.", "info");
                  }}
                />
              </div>

              {/* Reproductor: Precarga y Vista Múltiple */}
              <div className="settings-card" style={{ gridColumn: "1 / -1" }}>
                <div className="settings-card-header">
                  <div className="settings-card-title">🎬 Reproductor (Precarga y Vista Múltiple)</div>
                </div>
                <div className="settings-card-body" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <label className="settings-checkbox-item" style={{ alignItems: "flex-start" }}>
                    <input
                      type="checkbox"
                      defaultChecked={(() => {
                        try {
                          return localStorage.getItem("twikhub_preload_live_on_hover") !== "0";
                        } catch {
                          return true;
                        }
                      })()}
                      onChange={(e) => {
                        try {
                          localStorage.setItem("twikhub_preload_live_on_hover", e.target.checked ? "1" : "0");
                          window.dispatchEvent(new Event("twikhub-player-prefs-changed"));
                        } catch {}
                      }}
                    />
                    <div>
                      <div className="settings-checkbox-label">Precargar directos al pasar el cursor</div>
                      <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                        Usa un poco de datos y hace peticiones a la plataforma (las mismas que al abrir el directo) para que arranque casi al instante.
                      </div>
                    </div>
                  </label>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                    <span style={{ fontSize: "12.5px", color: "var(--text-main)", fontWeight: 600 }}>
                      Máximo de fichas en Vista Múltiple:
                    </span>
                    <select
                      className="platform-select"
                      style={{ padding: "4px 8px", fontSize: "12px" }}
                      defaultValue={(() => {
                        try {
                          return localStorage.getItem("twikhub_multiview_max_tiles") || "4";
                        } catch {
                          return "4";
                        }
                      })()}
                      onChange={(e) => {
                        const v = Math.max(2, Math.min(4, parseInt(e.target.value, 10) || 4));
                        try {
                          localStorage.setItem("twikhub_multiview_max_tiles", String(v));
                          window.dispatchEvent(new Event("twikhub-player-prefs-changed"));
                        } catch {}
                      }}
                    >
                      <option value="2">2 directos</option>
                      <option value="3">3 directos</option>
                      <option value="4">4 directos (Por defecto)</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {settingsSubTab === "modules" && (() => {
            const mods: EnabledModulesConfig = {
              ...DEFAULT_ENABLED_MODULES,
              ...(config.enabled_modules || {}),
            };
            const saveModules = (nextMods: EnabledModulesConfig, toastMsg?: string) => {
              if (!nextMods.radar_24_7 && hasDaemonRecording) {
                showToast(
                  "Grabación en curso",
                  "Detén o guarda la grabación activa en Radar 24/7 antes de desactivar el módulo.",
                  "error"
                );
                return;
              }
              const baseCfg = configRef.current || config;
              const updated: AppConfig = { ...baseCfg, enabled_modules: nextMods };
              configRef.current = updated;
              setConfig(updated);
              invoke("save_config", { config: updated }).catch(console.warn);
              if (toastMsg) {
                showToast("Módulos actualizados", toastMsg, "success");
              }
            };
            const moduleDefs: Array<{
              key: keyof EnabledModulesConfig;
              title: string;
              desc: string;
              group: string;
            }> = [
              {
                key: "web_downloader",
                title: "Web & Redes (yt-dlp / gallery-dl)",
                desc: "Pestaña para descargar vídeos, música y galerías de YouTube, TikTok, X, Instagram o Reddit.",
                group: "Explorar",
              },
              {
                key: "batch_downloader",
                title: "Descarga por Lotes",
                desc: "Cola masiva para pegar múltiples URLs de Twitch/Kick o seleccionar varios clips/VODs de golpe.",
                group: "Explorar",
              },
              {
                key: "radar_24_7",
                title: "Radar 24/7 y Canales Seguidos",
                desc: "Vigilancia automática en segundo plano, detector .m3u8 y vista rápida de seguidos. Al desactivarlo se pausa el sondeo.",
                group: "Automatización",
              },
              {
                key: "clip_studio",
                title: "Estudio de Clips 9:16",
                desc: "Editor multipista vertical/horizontal para recortar, encuadrar cámaras y exportar clips para redes.",
                group: "Estudio",
              },
              {
                key: "subtitles_studio",
                title: "Subtítulos Alfa (SRT / IA)",
                desc: "Editor de subtítulos transparentes ProRes 4444 y transcripción automática con Whisper/Groq/Gemini.",
                group: "Estudio",
              },
              {
                key: "compressor",
                title: "Compresor Pro",
                desc: "Cola de compresión HEVC/AV1/H.264 con objetivo de tamaño (Telegram <2GB, Discord) y comparador A/B.",
                group: "Estudio",
              },
            ];

            return (
              <div className="settings-grid-2col">
                <div className="settings-card" style={{ gridColumn: "1 / -1" }}>
                  <div className="settings-card-header">
                    <span className="settings-card-title">Módulos y Pestañas Activas</span>
                    <span className="badge-tag">Personalizable</span>
                  </div>
                  <p className="settings-card-desc">
                    Activa solo las herramientas que utilizas. Los módulos desactivados se ocultan del menú superior, sub-pestañas y paleta rápida (Ctrl+K). <strong>Explorar (Inicio)</strong>, <strong>Actividad</strong> y <strong>Ajustes</strong> permanecen siempre activos.
                  </p>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "6px" }}>
                    <button
                      type="button"
                      className="btn-thumb-save"
                      style={{ padding: "6px 12px", fontSize: "12.5px" }}
                      onClick={() =>
                        saveModules(
                          { ...DEFAULT_ENABLED_MODULES },
                          "Se activaron todos los módulos de TwikHub."
                        )
                      }
                    >
                      Todo activado (Completo)
                    </button>
                    <button
                      type="button"
                      className="btn-thumb-save"
                      style={{ padding: "6px 12px", fontSize: "12.5px" }}
                      onClick={() =>
                        saveModules(
                          {
                            web_downloader: true,
                            batch_downloader: true,
                            radar_24_7: false,
                            clip_studio: false,
                            subtitles_studio: false,
                            compressor: false,
                          },
                          "Perfil Solo Descargador aplicado."
                        )
                      }
                    >
                      Solo Descargador
                    </button>
                    <button
                      type="button"
                      className="btn-thumb-save"
                      style={{ padding: "6px 12px", fontSize: "12.5px" }}
                      onClick={() =>
                        saveModules(
                          {
                            web_downloader: false,
                            batch_downloader: false,
                            radar_24_7: false,
                            clip_studio: true,
                            subtitles_studio: true,
                            compressor: true,
                          },
                          "Perfil Creador / Editor aplicado."
                        )
                      }
                    >
                      Creador / Editor
                    </button>
                  </div>
                </div>

                {moduleDefs.map((mod) => {
                  const enabled = mods[mod.key];
                  return (
                    <div key={mod.key} className="settings-card">
                      <div className="settings-card-header">
                        <span className="settings-card-title">{mod.title}</span>
                        <span className="badge-tag">{mod.group}</span>
                      </div>
                      <p className="settings-card-desc">{mod.desc}</p>
                      <label className="settings-checkbox-item" style={{ marginTop: "auto" }}>
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={(e) =>
                            saveModules({
                              ...mods,
                              [mod.key]: e.target.checked,
                            })
                          }
                        />
                        <div className="settings-checkbox-label">
                          {enabled ? "Módulo visible y activo" : "Oculto de la interfaz"}
                        </div>
                      </label>
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {settingsSubTab === "storage" && (
            <div className="settings-grid-2col">
              <div className="settings-card" style={{ gridColumn: "1 / -1" }}>
                <div className="settings-card-header">
                  <div className="settings-card-title">📁 Rutas Recordadas Automáticamente por Contenido</div>
                  <span className="badge-tag">RECORDADO DINÁMICO</span>
                </div>
                <div className="settings-card-desc">
                  TwikHub recuerda automáticamente la última carpeta que utilizaste para cada tipo de contenido. Puedes modificarlas aquí en cualquier momento:
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(380px, 1fr))", gap: "14px" }}>
                  {(
                    [
                      { key: "vod_download_dir", label: "🎬 Emisiones Pasadas (VODs):" },
                      { key: "clip_download_dir", label: "✂️ Clips Populares:" },
                      { key: "stream_download_dir", label: "🔴 Grabación de Directos (Surveillance / Daemon):" },
                      { key: "web_download_dir", label: "🌐 Vídeos Web y Redes (YouTube, TikTok, etc.):" },
                      { key: "studio_download_dir", label: "📱 Editor de Clips Verticales 9:16 (Exportación):" },
                    ] as const
                  ).map((row) => (
                    <div key={row.key} className="settings-form-row">
                      <label style={{ fontSize: "12px", color: "var(--accent-amber)", fontWeight: 700 }}>
                        {row.label}
                      </label>
                      <div style={{ display: "flex", gap: "8px" }}>
                        <input
                          type="text"
                          className="search-input"
                          style={{ flex: 1, padding: "6px 10px", fontSize: "12px" }}
                          value={(config[row.key] as string | undefined) || config.download_dir}
                          onChange={(e) => {
                            const newCfg = { ...config, [row.key]: e.target.value };
                            setConfig(newCfg);
                            invoke("save_config", { config: newCfg });
                          }}
                        />
                        <button
                          className="btn-thumb-save"
                          style={{ padding: "6px 12px", fontSize: "12px" }}
                          onClick={async () => {
                            const f = await invoke<string | null>("open_folder_dialog");
                            if (f) {
                              const newCfg = { ...config, [row.key]: f };
                              setConfig(newCfg);
                              invoke("save_config", { config: newCfg });
                            }
                          }}
                        >
                          Examinar...
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div style={{ padding: "10px 14px", background: "var(--bg-secondary)", borderRadius: "8px", fontSize: "12.5px", marginTop: "12px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span>🔧 Motor de Procesamiento y Remux (FFmpeg):</span>
                  <strong style={{ color: "var(--success)" }}>{ffmpegPath || "FFmpeg Integrado en TwikHub (Listo)"}</strong>
                </div>
              </div>
            </div>
          )}

          {settingsSubTab === "templates" && (
            <div className="settings-grid-2col">
              <div className="settings-card" style={{ gridColumn: "1 / -1" }}>
                <div className="settings-card-header">
                  <div className="settings-card-title">📝 Plantilla Predeterminada Global</div>
                </div>
                <div className="settings-card-desc">Plantilla base para descargas generales y VODs:</div>
                <input
                  type="text"
                  className="search-input"
                  style={{ width: "100%", padding: "8px", fontSize: "12.5px" }}
                  value={currentTemplate}
                  onChange={(e) => {
                    setCurrentTemplate(e.target.value);
                    updatePreview(e.target.value);
                    const newCfg = { ...config, filename_template: e.target.value };
                    setConfig(newCfg);
                    invoke("save_config", { config: newCfg });
                  }}
                />
                <div style={{ fontSize: "12px", color: "var(--accent-amber)" }}>
                  Vista previa evaluada: <code>{previewFilename || "Ejemplo_Directo_1080p60.mp4"}</code>
                </div>
              </div>
            </div>
          )}

          {settingsSubTab === "advanced" && (
            <div className="settings-grid-2col">
              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">⚙️ Codificación & Aceleración Hardware</div>
                  <span className="badge-tag" style={{ background: "var(--success)" }}>AUTO</span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <div className="settings-card-desc" style={{ marginBottom: 0 }}>
                    TwikHub detecta automáticamente el mejor codificador disponible en tu equipo (NVIDIA NVENC, Intel QSV, AMD AMF o libx264 CPU).
                  </div>

                  <div style={{ padding: "8px 12px", background: "rgba(16, 185, 129, 0.12)", border: "1px solid rgba(16, 185, 129, 0.3)", borderRadius: "6px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: "12px", color: "#6ee7b7", fontWeight: 700 }}>
                      🚀 Motor de Vídeo Activo:
                    </span>
                    <span style={{ fontSize: "12px", fontWeight: 800, color: "#a7f3d0", fontFamily: "monospace" }}>
                      {gpuEncoderName.toUpperCase()}
                    </span>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">⚡ Límite Global de Velocidad</div>
                </div>
                <div className="settings-card-desc">
                  Límite de velocidad de descarga en MB/s. Deja en 0 para velocidad máxima sin límite (se aplica también en tiempo real a descargas activas):
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    className="search-input"
                    style={{ width: "120px", padding: "8px 12px", fontSize: "13px" }}
                    value={speedLimitMbps}
                    onChange={(e) => handleUpdateGlobalSpeedLimit(e.target.value, false)}
                  />
                  <span style={{ fontSize: "13px", fontWeight: 700 }}>MB/s</span>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    {parseFloat(speedLimitMbps) > 0
                      ? `(Equivale a aprox. ${(parseFloat(speedLimitMbps) * 8).toFixed(1)} Mbps)`
                      : "(0 = sin límite de velocidad)"}
                  </span>
                </div>
              </div>

              <div className="settings-card" style={{ gridColumn: "1 / -1" }}>
                <div className="settings-card-header">
                  <div className="settings-card-title">Script posterior a la descarga</div>
                </div>
                <div className="settings-card-desc" style={{ marginBottom: "12px", lineHeight: "1.5", fontSize: "12.5px" }}>
                  Programa ejecutado después de cada descarga completa.<br />
                  Recibe la ruta del archivo como primer argumento y las variables de entorno <code style={{ color: "var(--accent-amber)" }}>TWIKHUB_*</code>.
                </div>
                <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                  <input
                    type="text"
                    className="search-input"
                    style={{ flex: 1, padding: "8px 12px", fontSize: "13px", fontFamily: "monospace" }}
                    placeholder="D:/Streams/Grabaciones_Raw/organizar_streamers.bat"
                    value={postDownloadScript}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPostDownloadScript(val);
                      const newCfg = { ...config, post_download_script: val };
                      setConfig(newCfg);
                      invoke("save_config", { config: newCfg });
                    }}
                  />
                  <button
                    type="button"
                    className="btn-thumb-save"
                    style={{ padding: "8px 24px", fontSize: "13px", whiteSpace: "nowrap" }}
                    onClick={async () => {
                      const f = await invoke<string | null>("open_script_file_dialog");
                      if (f) {
                        setPostDownloadScript(f);
                        const newCfg = { ...config, post_download_script: f };
                        setConfig(newCfg);
                        await invoke("save_config", { config: newCfg });
                        showToast("Script Configurado", f, "info");
                      }
                    }}
                  >
                    Seleccionar
                  </button>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">🔔 Webhook Externo (Discord)</div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <div>
                    <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                      Webhook Discord (Alertas de directo y fin de descargas):
                    </label>
                    <input
                      type="text"
                      className="search-input"
                      style={{ width: "100%", padding: "8px" }}
                      placeholder="https://discord.com/api/webhooks/..."
                      value={config.discord_webhook || ""}
                      onChange={(e) => {
                        const newCfg = { ...config, discord_webhook: e.target.value };
                        setConfig(newCfg);
                        invoke("save_config", { config: newCfg });
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {settingsSubTab === "web" && (
            <div className="settings-grid-2col">
              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">🌐 Motor yt-dlp Universal</div>
                  <span className="badge-tag" style={{ background: "var(--success)" }}>ACTIVO</span>
                </div>
                <div className="settings-card-desc">
                  Motor de descarga web para YouTube, TikTok, Instagram, X (Twitter), Facebook y más de 1000 sitios.
                </div>

                <div style={{ padding: "10px", background: "var(--bg-secondary)", borderRadius: "8px", fontSize: "12.5px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span>Estado: <strong style={{ color: "var(--success)" }}>yt-dlp &amp; gallery-dl Integrados</strong></span>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="ai-btn-primary"
                      style={{ padding: "6px 12px", fontSize: "12px" }}
                      disabled={updatingYtdlp}
                      onClick={async () => {
                        setUpdatingYtdlp(true);
                        try {
                          const res = await invoke<string>("update_ytdlp_engine");
                          showToast("yt-dlp Actualizado", res, "success");
                        } catch (err: any) {
                          showToast("Error Actualizando", String(err), "error");
                        } finally {
                          setUpdatingYtdlp(false);
                        }
                      }}
                    >
                      🔄 {updatingYtdlp ? "Actualizando..." : "Actualizar yt-dlp"}
                    </button>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "6px 12px", fontSize: "12px" }}
                      disabled={updatingGalleryDl}
                      onClick={async () => {
                        setUpdatingGalleryDl(true);
                        try {
                          const res = await invoke<string>("update_gallerydl_engine");
                          showToast("gallery-dl Actualizado", res, "success");
                        } catch (err: any) {
                          showToast("Error gallery-dl", String(err), "error");
                        } finally {
                          setUpdatingGalleryDl(false);
                        }
                      }}
                    >
                      🖼️ {updatingGalleryDl ? "Actualizando..." : "Actualizar gallery-dl"}
                    </button>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "6px 12px", fontSize: "12px" }}
                      disabled={copyingDiag}
                      onClick={async () => {
                        setCopyingDiag(true);
                        try {
                          const diag = await invoke<string>("get_system_diagnostics");
                          await navigator.clipboard.writeText(diag);
                          showToast("Diagnóstico copiado", "Se copió el estado de motores y sistema (sin claves ni credenciales).", "success");
                        } catch (err: any) {
                          showToast("Error de diagnóstico", String(err), "error");
                        } finally {
                          setCopyingDiag(false);
                        }
                      }}
                      title="Copiar versión de TwikHub, FFmpeg, yt-dlp, gallery-dl y espacio en disco sin secretos"
                    >
                      📋 {copyingDiag ? "Copiando..." : "Copiar Diagnóstico"}
                    </button>
                  </div>
                </div>

                <label className="settings-checkbox-item">
                  <input
                    type="checkbox"
                    checked={ytdlAutoUpdate}
                    onChange={(e) => setYtdlAutoUpdate(e.target.checked)}
                  />
                  <div className="settings-checkbox-label">Actualizar yt-dlp automáticamente al iniciar</div>
                </label>

                <div style={{ marginTop: "6px" }}>
                  <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                    Ruta personalizada de yt-dlp (opcional, déjalo vacío para usar el integrado):
                  </label>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <input
                      type="text"
                      className="search-input"
                      style={{ flex: 1, padding: "6px 10px", fontSize: "12px" }}
                      placeholder="C:\yt-dlp\yt-dlp.exe"
                      value={ytdlCustomPath}
                      onChange={(e) => setYtdlCustomPath(e.target.value)}
                    />
                    <button
                      className="tool-action-btn"
                      style={{ padding: "6px 12px", fontSize: "12px" }}
                      onClick={async () => {
                        const f = await invoke<string | null>("open_file_dialog");
                        if (f) setYtdlCustomPath(f);
                      }}
                    >
                      Seleccionar
                    </button>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-card-header">
                  <div className="settings-card-title">📥 Descargas Simultáneas & Opciones</div>
                </div>

                <div className="settings-form-row">
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Descargas web simultáneas (1 - 4):
                  </label>
                  <select
                    className="platform-select"
                    style={{ width: "100%", padding: "8px" }}
                    value={ytdlMaxConcurrent}
                    onChange={(e) => setYtdlMaxConcurrent(parseInt(e.target.value) || 2)}
                  >
                    <option value={1}>1 descarga a la vez</option>
                    <option value={2}>2 descargas simultáneas</option>
                    <option value={3}>3 descargas simultáneas</option>
                    <option value={4}>4 descargas simultáneas (máximo)</option>
                  </select>
                </div>

                <div className="settings-form-row">
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>Calidad de vídeo preferida:</label>
                  <select
                    className="platform-select"
                    style={{ width: "100%", padding: "8px" }}
                    value={ytdlDefaultQuality}
                    onChange={(e) => setYtdlDefaultQuality(e.target.value)}
                  >
                    <option value="best">Máxima Calidad (Best / 4K / 1080p)</option>
                    <option value="1080p">1080p</option>
                    <option value="720p">720p</option>
                    <option value="audio_only">Solo Audio</option>
                  </select>
                </div>

                <div className="settings-form-row">
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>Formato de audio al extraer:</label>
                  <select
                    className="platform-select"
                    style={{ width: "100%", padding: "8px" }}
                    value={ytdlDefaultAudio}
                    onChange={(e) => setYtdlDefaultAudio(e.target.value)}
                  >
                    <option value="mp3">MP3 (Universal)</option>
                    <option value="m4a">M4A (Apple / AAC)</option>
                    <option value="opus">Opus (Alta fidelidad)</option>
                    <option value="flac">FLAC (Sin pérdida)</option>
                  </select>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginTop: "6px" }}>
                  <label className="settings-checkbox-item">
                    <input type="checkbox" checked={ytdlEmbedMetadata} onChange={(e) => setYtdlEmbedMetadata(e.target.checked)} />
                    <div className="settings-checkbox-label">Incrustar metadatos y portada en el archivo</div>
                  </label>

                  <label className="settings-checkbox-item">
                    <input type="checkbox" checked={ytdlEmbedChapters} onChange={(e) => setYtdlEmbedChapters(e.target.checked)} />
                    <div className="settings-checkbox-label">Incrustar marcas de capítulos del vídeo</div>
                  </label>

                  <label className="settings-checkbox-item">
                    <input type="checkbox" checked={ytdlDownloadSubs} onChange={(e) => setYtdlDownloadSubs(e.target.checked)} />
                    <div className="settings-checkbox-label">Descargar subtítulos por defecto</div>
                  </label>

                  {ytdlDownloadSubs && (
                    <div style={{ paddingLeft: "24px", display: "flex", flexDirection: "column", gap: "6px" }}>
                      <div>
                        <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "3px" }}>Idiomas (ej. es, en):</label>
                        <input
                          type="text"
                          className="search-input"
                          style={{ width: "100%", padding: "6px 8px", fontSize: "12px" }}
                          value={ytdlSubsLangs}
                          onChange={(e) => setYtdlSubsLangs(e.target.value)}
                        />
                      </div>
                      <label className="settings-checkbox-item">
                        <input type="checkbox" checked={ytdlEmbedSubs} onChange={(e) => setYtdlEmbedSubs(e.target.checked)} />
                        <div className="settings-checkbox-label">Incrustar subtítulos en el vídeo</div>
                      </label>
                    </div>
                  )}

                  <div style={{ marginTop: "6px" }}>
                    <label style={{ display: "block", fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                      SponsorBlock (Saltar patrocinadores e intros):
                    </label>
                    <select
                      className="platform-select"
                      style={{ width: "100%", padding: "8px" }}
                      value={ytdlSponsorBlock}
                      onChange={(e) => setYtdlSponsorBlock(e.target.value)}
                    >
                      <option value="disabled">Desactivado</option>
                      <option value="skip_sponsor">Saltar segmentos de patrocinadores</option>
                      <option value="skip_all">Saltar patrocinadores, intros, outros y pausas</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
