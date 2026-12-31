import { RefObject, useMemo, useState } from "react";
import { AppConfig, SavedChannelLiveStatus } from "../types/twikhub";
import { KickLiveThumb } from "./KickLiveThumb";
import { compareChannelsLiveViewersThenAZ } from "../utils/channelSort";

interface HomeDashboardProps {
  config: AppConfig | null;
  savedStatusList: SavedChannelLiveStatus[];
  savedLoading: boolean;
  liveTick: number;
  carouselRef: RefObject<HTMLDivElement | null>;
  onRefresh: () => void;
  onScrollCarousel: (direction: "left" | "right") => void;
  onGoToSaved: () => void;
  onSelectChannel: (name: string, platform: "twitch" | "kick" | "tiktok") => void;
  onPlayLiveChannel: (channel: SavedChannelLiveStatus) => void;
  onPreloadLiveChannel?: (channel: SavedChannelLiveStatus) => void;
  onCancelPreload?: () => void;
  onAddToMultiView?: (channel: SavedChannelLiveStatus) => void;
}

const DEFAULT_AVATAR =
  "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb97-44c18640fe59-profile_image-70x70.png";

export function HomeDashboard({
  config,
  savedStatusList,
  savedLoading,
  liveTick,
  carouselRef,
  onRefresh,
  onGoToSaved,
  onSelectChannel,
  onPlayLiveChannel,
  onPreloadLiveChannel,
  onCancelPreload,
  onAddToMultiView,
}: HomeDashboardProps) {
  const [savedFilter, setSavedFilter] = useState("");
  const liveChannels = useMemo(
    () =>
      savedStatusList
        .filter((c) => c.is_live)
        .sort(compareChannelsLiveViewersThenAZ),
    [savedStatusList]
  );

  const sortedSavedChannels = useMemo(
    () =>
      (config?.saved_channels || [])
        .map((sc) => {
          const status = savedStatusList.find(
            (s) => s.platform === sc.platform && s.name.toLowerCase() === sc.name.toLowerCase()
          );
          return { sc, status };
        })
        .sort((a, b) =>
          compareChannelsLiveViewersThenAZ(
            {
              platform: a.sc.platform,
              name: a.sc.name,
              display_name: a.sc.display_name,
              is_live: a.status?.is_live,
              viewer_count: a.status?.viewer_count,
            },
            {
              platform: b.sc.platform,
              name: b.sc.name,
              display_name: b.sc.display_name,
              is_live: b.status?.is_live,
              viewer_count: b.status?.viewer_count,
            }
          )
        ),
    [config?.saved_channels, savedStatusList]
  );

  const renderThumb = (c: SavedChannelLiveStatus, className: string) =>
    c.platform === "twitch" ? (
      <img
        src={`https://static-cdn.jtvnw.net/previews-ttv/live_user_${c.name.trim().replace(/^@+/, "").toLowerCase()}-640x360.jpg?t=${liveTick}`}
        alt={c.display_name}
        className={className}
        onError={(e) => {
          e.currentTarget.onerror = null;
          e.currentTarget.src = c.avatar_url || DEFAULT_AVATAR;
        }}
      />
    ) : (
      <KickLiveThumb
        src={c.live_thumbnail}
        fallbackSrc={c.avatar_url || DEFAULT_AVATAR}
        tick={liveTick}
        alt={c.display_name}
        className={className}
      />
    );

  return (
    <div className="home-dashboard">
      {/* SECCIÓN 1: EN VIVO AHORA (GRID UNIFORME RESPONSIVE) */}
      <div className="home-section">
        <div className="home-section-header">
          <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flexWrap: "wrap" }}>
            <h2 style={{ fontSize: "16px", fontWeight: 700, margin: 0, color: "var(--text-main)" }}>
              En vivo ahora
            </h2>
            {liveChannels.length > 0 && (
              <span className="live-pill-animated">● {liveChannels.length} EN DIRECTO</span>
            )}
            <button
              className="home-refresh-btn"
              onClick={onRefresh}
              disabled={savedLoading}
              title="Refrescar estado de directos"
            >
              ↻
            </button>
          </div>
          <button className="home-link-btn" onClick={onGoToSaved}>
            Gestionar seguidos ↗
          </button>
        </div>

        {savedLoading && savedStatusList.length === 0 ? (
          <div className="skeleton-grid" aria-busy="true" aria-label="Comprobando canales en vivo">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="skeleton-card">
                <div className="skeleton-shimmer" style={{ width: "100%", aspectRatio: "16/9" }} />
                <div className="skeleton-shimmer" style={{ width: "70%", height: "14px" }} />
                <div className="skeleton-shimmer" style={{ width: "45%", height: "11px" }} />
              </div>
            ))}
          </div>
        ) : liveChannels.length === 0 ? (
          <div className="home-no-live-card">
            <span style={{ fontSize: "20px", flexShrink: 0 }}>📡</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: "13px", color: "var(--text-main)" }}>
                Ningún canal seguido está transmitiendo en vivo en este momento
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                Aparecerán aquí automáticamente en cuanto inicien directo en Twitch, Kick o TikTok.
              </div>
            </div>
          </div>
        ) : (
          <div className="home-stage-grid" ref={carouselRef}>
            {liveChannels.map((c) => (
              <div
                key={`${c.platform}-${c.name}`}
                className="home-borderless-card"
                role="button"
                tabIndex={0}
                onMouseEnter={() => onPreloadLiveChannel?.(c)}
                onMouseLeave={() => onCancelPreload?.()}
                onFocus={() => onPreloadLiveChannel?.(c)}
                onBlur={() => onCancelPreload?.()}
                onClick={() => onSelectChannel(c.name, c.platform as "twitch" | "kick" | "tiktok")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectChannel(c.name, c.platform as "twitch" | "kick" | "tiktok");
                  }
                }}
              >
                <div
                  className="home-borderless-thumb"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPlayLiveChannel(c);
                  }}
                  title={`Reproducir directo de ${c.display_name} (clic en el título para abrir canal/descargar)`}
                >
                  {renderThumb(c, "home-live-thumb")}
                  <div className="thumb-hover-overlay">
                    <span>▶ Ver en vivo</span>
                  </div>
                  {onAddToMultiView && (
                    <button
                      type="button"
                      className="btn-thumb-save"
                      style={{
                        position: "absolute",
                        top: "8px",
                        right: "8px",
                        zIndex: 3,
                        padding: "3px 7px",
                        fontSize: "11px",
                        background: "rgba(10, 12, 18, 0.82)",
                      }}
                      title="Añadir a Vista Múltiple"
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddToMultiView(c);
                      }}
                    >
                      + Multi
                    </button>
                  )}
                  <span className="home-live-viewers-badge">
                    <span className={`home-badge-dot ${c.platform === "kick" ? "kick" : c.platform === "tiktok" ? "tiktok" : "twitch"}`} />
                    <span>{(c.viewer_count || 0).toLocaleString()} · {c.platform === "twitch" ? "Twitch" : c.platform === "tiktok" ? "TikTok" : "Kick"}</span>
                  </span>
                </div>

                <div className="home-borderless-meta">
                  <img
                    src={c.avatar_url || DEFAULT_AVATAR}
                    alt=""
                    className="home-live-avatar"
                    onError={(e) => {
                      e.currentTarget.onerror = null;
                      e.currentTarget.src = DEFAULT_AVATAR;
                    }}
                  />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontWeight: 700,
                        fontSize: "13px",
                        color: "var(--text-main)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {c.display_name}
                    </div>
                    <div className="home-live-game">{c.game_name || "En directo"}</div>
                    <div className="home-live-title" style={{ marginBottom: 0, minHeight: "auto" }} title={c.title}>
                      {c.title || "Transmisión en directo"}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* SECCIÓN 2: CANALES SEGUIDOS (GRID COMPACTO RESPONSIVE) */}
      <div className="home-section" style={{ marginTop: "22px" }}>
        <div className="home-section-header">
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
            <h2 style={{ fontSize: "15px", fontWeight: 700, margin: 0, color: "var(--text-main)" }}>
              Canales seguidos
            </h2>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
              ({config?.saved_channels?.length || 0})
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            {(config?.saved_channels?.length || 0) > 6 && (
              <input
                type="text"
                className="home-saved-filter"
                placeholder="Filtrar seguidos..."
                value={savedFilter}
                onChange={(e) => setSavedFilter(e.target.value)}
              />
            )}
            <button className="home-link-btn" onClick={onGoToSaved}>
              Ver todos ↗
            </button>
          </div>
        </div>

        {!config?.saved_channels || config.saved_channels.length === 0 ? (
          <div className="home-no-live-card">
            <div style={{ fontSize: "24px" }}>⭐</div>
            <div>
              <div style={{ fontWeight: 600, color: "var(--text-main)" }}>
                No tienes canales guardados todavía
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "2px" }}>
                Busca cualquier streamer arriba y pulsa "Guardar canal" para tenerlo siempre a mano aquí.
              </div>
            </div>
          </div>
        ) : (
          <div className="home-saved-grid">
            {sortedSavedChannels
              .filter(({ sc }) => {
                const q = savedFilter.trim().toLowerCase();
                if (!q) return true;
                return (
                  sc.name.toLowerCase().includes(q) ||
                  (sc.display_name || "").toLowerCase().includes(q) ||
                  sc.platform.toLowerCase().includes(q)
                );
              })
              .map(({ sc, status }) => (
                <button
                  key={`${sc.platform}-${sc.name}`}
                  type="button"
                  className={`home-saved-tile ${status?.is_live ? "is-live" : ""}`}
                  onClick={() => onSelectChannel(sc.name, sc.platform as "twitch" | "kick" | "tiktok")}
                  title={`Abrir canal de ${sc.display_name || sc.name} (${sc.platform})`}
                >
                  <div className="home-saved-avatar-wrap">
                    <img
                      src={sc.avatar_url || status?.avatar_url || DEFAULT_AVATAR}
                      alt=""
                      onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = DEFAULT_AVATAR;
                      }}
                    />
                    {status?.is_live && (
                      <span className="home-channel-online-dot" title="Transmitiendo en directo ahora" />
                    )}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: "13px",
                        fontWeight: 700,
                        color: "var(--text-main)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {sc.display_name || sc.name}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "2px", fontSize: "12px", color: "var(--text-muted)" }}>
                      <span
                        style={{
                          width: "6px",
                          height: "6px",
                          borderRadius: "50%",
                          background: sc.platform === "kick" ? "#53fc18" : sc.platform === "tiktok" ? "#fe2c55" : "#9146ff",
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ textTransform: "capitalize" }}>{sc.platform}</span>
                      {status?.is_live && status.viewer_count ? (
                        <span style={{ color: "#f87171", fontWeight: 600 }}>
                          · {status.viewer_count.toLocaleString()}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}
