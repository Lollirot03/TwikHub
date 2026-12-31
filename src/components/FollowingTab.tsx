import { useMemo } from "react";
import { SavedChannelLiveStatus } from "../types/twikhub";
import { KickLiveThumb } from "./KickLiveThumb";

interface FollowingTabProps {
  savedStatusList: SavedChannelLiveStatus[];
  filteredFollowing: SavedChannelLiveStatus[];
  savedLoading: boolean;
  liveTick: number;
  followingStatus: "all" | "live" | "offline";
  followingPlatform: "all" | "twitch" | "kick" | "tiktok";
  followingSearch: string;
  followingSort: "live_first" | "az" | "followers";
  onSetFollowingStatus: (status: "all" | "live" | "offline") => void;
  onSetFollowingPlatform: (platform: "all" | "twitch" | "kick" | "tiktok") => void;
  onSetFollowingSearch: (search: string) => void;
  onSetFollowingSort: (sort: "live_first" | "az" | "followers") => void;
  onRefresh: () => void;
  onSelectChannel: (name: string, platform: "twitch" | "kick" | "tiktok") => void;
  onPlayLiveChannel: (channel: SavedChannelLiveStatus) => void;
  onPreloadLiveChannel?: (channel: SavedChannelLiveStatus) => void;
  onCancelPreload?: () => void;
  onAddToMultiView?: (channel: SavedChannelLiveStatus) => void;
  onOpenBrowserUrl: (url: string) => void;
  onAddToRadar?: (name: string, platform: "twitch" | "kick" | "tiktok") => void;
  onRemoveChannel: (name: string, platform: string) => void;
}

const DEFAULT_AVATAR_LG =
  "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb9c-91fbe85943c7-profile_image-300x300.png";
const DEFAULT_AVATAR_SM =
  "https://static-cdn.jtvnw.net/user-default-pictures-uv/75305d54-c7cc-40d1-bb97-44c18640fe59-profile_image-70x70.png";

export function FollowingTab({
  savedStatusList,
  filteredFollowing,
  savedLoading,
  liveTick,
  followingStatus,
  followingPlatform,
  followingSearch,
  followingSort,
  onSetFollowingStatus,
  onSetFollowingPlatform,
  onSetFollowingSearch,
  onSetFollowingSort,
  onRefresh,
  onSelectChannel,
  onPlayLiveChannel,
  onPreloadLiveChannel,
  onCancelPreload,
  onAddToMultiView,
  onOpenBrowserUrl,
  onAddToRadar,
  onRemoveChannel,
}: FollowingTabProps) {
  const counts = useMemo(() => {
    let live = 0;
    let offline = 0;
    let twitch = 0;
    let kick = 0;
    let tiktok = 0;
    for (const c of savedStatusList) {
      if (c.is_live) live += 1;
      else offline += 1;
      if (c.platform === "twitch") twitch += 1;
      else if (c.platform === "kick") kick += 1;
      else if (c.platform === "tiktok") tiktok += 1;
    }
    return { live, offline, twitch, kick, tiktok };
  }, [savedStatusList]);

  return (
    <div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "10px",
          marginBottom: "10px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "17px", margin: 0 }}>Siguiendo ({filteredFollowing.length})</h2>
          <button
            type="button"
            className={`saved-filter-badge ${followingStatus === "all" && followingPlatform === "all" ? "active" : ""}`}
            onClick={() => {
              onSetFollowingStatus("all");
              onSetFollowingPlatform("all");
            }}
          >
            ⭐ Todos ({savedStatusList.length})
          </button>
          <button
            type="button"
            className={`saved-filter-badge ${followingStatus === "live" ? "active" : ""}`}
            onClick={() => onSetFollowingStatus(followingStatus === "live" ? "all" : "live")}
          >
            🔴 En Directo ({counts.live})
          </button>
          <button
            type="button"
            className={`saved-filter-badge ${followingStatus === "offline" ? "active" : ""}`}
            onClick={() => onSetFollowingStatus(followingStatus === "offline" ? "all" : "offline")}
          >
            ⚪ Offline ({counts.offline})
          </button>
          <button
            type="button"
            className={`saved-filter-badge ${followingPlatform === "twitch" ? "active" : ""}`}
            onClick={() => onSetFollowingPlatform(followingPlatform === "twitch" ? "all" : "twitch")}
          >
            🟣 Twitch ({counts.twitch})
          </button>
          <button
            type="button"
            className={`saved-filter-badge ${followingPlatform === "kick" ? "active" : ""}`}
            onClick={() => onSetFollowingPlatform(followingPlatform === "kick" ? "all" : "kick")}
          >
            🟢 Kick ({counts.kick})
          </button>
          <button
            type="button"
            className={`saved-filter-badge ${followingPlatform === "tiktok" ? "active" : ""}`}
            onClick={() => onSetFollowingPlatform(followingPlatform === "tiktok" ? "all" : "tiktok")}
          >
            🎵 TikTok ({counts.tiktok})
          </button>
        </div>

        <button
          className="btn-thumb-save"
          style={{ padding: "6px 12px", fontSize: "12px" }}
          onClick={onRefresh}
          disabled={savedLoading}
        >
          🔄 {savedLoading ? "Actualizando..." : "Actualizar"}
        </button>
      </div>

      {/* Compact Search & Sort Bar */}
      <div className="following-toolbar" style={{ marginBottom: "14px", padding: "7px 12px" }}>
        <input
          type="text"
          className="search-input"
          style={{ flex: 1, minWidth: "180px", padding: "6px 10px", fontSize: "13px" }}
          placeholder="Filtrar canales seguidos por nombre..."
          value={followingSearch}
          onChange={(e) => onSetFollowingSearch(e.target.value)}
        />

        <select
          className="platform-select"
          style={{ minWidth: "160px", padding: "6px 10px", fontSize: "12.5px" }}
          value={followingSort}
          onChange={(e) => onSetFollowingSort(e.target.value as "live_first" | "az" | "followers")}
        >
          <option value="live_first">Orden: Directos primero</option>
          <option value="az">Orden: Nombre A-Z</option>
          <option value="followers">Orden: Más seguidores</option>
        </select>
      </div>

      {/* Grid of Following Cards */}
      {filteredFollowing.length === 0 ? (
        <div className="home-no-live-card" style={{ marginTop: "8px" }}>
          <span style={{ fontSize: "24px", flexShrink: 0 }}>⭐</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600, fontSize: "13.5px", color: "var(--text-main)" }}>
              {savedStatusList.length === 0
                ? "Todavía no sigues ningún canal"
                : "Ningún canal coincide con los filtros actuales"}
            </div>
            <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "3px" }}>
              {savedStatusList.length === 0
                ? "Busca un streamer en Descubrir y pulsa Guardar canal para verlo aquí."
                : "Prueba a limpiar la búsqueda o restablecer los filtros de plataforma/estado."}
            </div>
          </div>
          {savedStatusList.length > 0 && (
            <button
              type="button"
              className="btn-thumb-save"
              style={{ padding: "6px 12px", fontSize: "12px" }}
              onClick={() => {
                onSetFollowingStatus("all");
                onSetFollowingPlatform("all");
                onSetFollowingSearch("");
              }}
            >
              Limpiar filtros
            </button>
          )}
        </div>
      ) : (
        <div className="following-grid">
          {filteredFollowing.map((c) => (
            <div
              key={`${c.platform}-${c.name}`}
              className={`following-card ${c.is_live ? "is-live" : ""}`}
              role="button"
              tabIndex={0}
              onMouseEnter={() => { if (c.is_live) onPreloadLiveChannel?.(c); }}
              onMouseLeave={() => { if (c.is_live) onCancelPreload?.(); }}
              onFocus={() => { if (c.is_live) onPreloadLiveChannel?.(c); }}
              onBlur={() => { if (c.is_live) onCancelPreload?.(); }}
              onClick={() => onSelectChannel(c.name, c.platform as "twitch" | "kick")}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectChannel(c.name, c.platform as "twitch" | "kick");
                }
              }}
            >
            <div className="following-card-top">
              {c.is_live && c.platform === "kick" ? (
                <KickLiveThumb
                  src={c.live_thumbnail}
                  fallbackSrc={c.banner_url || c.avatar_url || DEFAULT_AVATAR_LG}
                  tick={liveTick}
                  alt={c.display_name}
                />
              ) : (
                <img
                  src={
                    c.is_live && c.platform === "twitch"
                      ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${c.name.trim().replace(/^@+/, "").toLowerCase()}-640x360.jpg?t=${liveTick}`
                      : c.is_live && c.live_thumbnail
                      ? c.live_thumbnail
                      : c.banner_url || c.avatar_url
                  }
                  alt={c.display_name}
                  onError={(e) => {
                    e.currentTarget.onerror = null;
                    e.currentTarget.src = c.avatar_url || DEFAULT_AVATAR_LG;
                  }}
                />
              )}
              {c.is_live && <span className="live-overlay-pill">● EN VIVO</span>}
            </div>

            <div className="following-card-body">
              <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <img
                  src={c.avatar_url}
                  alt=""
                  style={{ width: "36px", height: "36px", borderRadius: "50%", objectFit: "cover", flexShrink: 0 }}
                  onError={(e) => {
                    e.currentTarget.onerror = null;
                    e.currentTarget.src = DEFAULT_AVATAR_SM;
                  }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <strong
                      style={{
                        fontSize: "14px",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {c.display_name}
                    </strong>
                    <span className={`home-channel-platform-tag ${c.platform}`}>
                      {c.platform === "twitch" ? "Twitch" : "Kick"}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>@{c.name}</div>
                </div>
              </div>

              <div
                style={{
                  fontSize: "12px",
                  color: c.is_live ? "var(--danger)" : "var(--text-muted)",
                  fontWeight: 600,
                }}
              >
                {c.is_live ? (
                  <span>
                    EN DIRECTO • {c.viewer_count.toLocaleString()} espectadores{" "}
                    {c.followers_count > 0 && `• ${c.followers_count.toLocaleString()} seguidores`}
                  </span>
                ) : (
                  <span>
                    Desconectado {c.followers_count > 0 && `• ${c.followers_count.toLocaleString()} seguidores`}
                  </span>
                )}
              </div>

              {c.title && (
                <div
                  style={{
                    fontSize: "12px",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    color: "var(--text-main)",
                  }}
                  title={c.title}
                >
                  {c.title}
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "4px", gap: "6px" }}>
                {c.is_live && onAddToMultiView && (
                  <button
                    type="button"
                    className="btn-thumb-save"
                    style={{ padding: "4px 8px", fontSize: "11.5px" }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddToMultiView(c);
                    }}
                    title="Añadir este directo a Vista Múltiple"
                  >
                    + Multi
                  </button>
                )}
                {c.is_live && (
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ padding: "4px 10px", fontSize: "12px", fontWeight: 600 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlayLiveChannel(c);
                    }}
                    title="Reproducir directo sin salir de TwikHub"
                  >
                    ▶ Ver en vivo
                  </button>
                )}
                <button
                  type="button"
                  style={{
                    background: "none",
                    border: "none",
                    padding: 0,
                    color: "var(--accent-theme)",
                    fontSize: "12px",
                    cursor: "pointer",
                    marginRight: "auto",
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    const clean = c.name.trim().replace(/^@+/, "");
                    const url =
                      c.platform === "twitch"
                        ? `https://twitch.tv/${clean}`
                        : c.platform === "tiktok"
                        ? `https://www.tiktok.com/@${clean}/live`
                        : `https://kick.com/${clean}`;
                    onOpenBrowserUrl(url);
                  }}
                >
                  Abrir ↗
                </button>
                {onAddToRadar && (
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ padding: "3px 8px", fontSize: "12px" }}
                    title="Añadir este canal a Grabación 24/7"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddToRadar(c.name, c.platform as "twitch" | "kick" | "tiktok");
                    }}
                  >
                    📡 +24/7
                  </button>
                )}
                <button
                  className="btn-cancel"
                  style={{ padding: "2px 6px", fontSize: "12px" }}
                  title="Dejar de seguir"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveChannel(c.name, c.platform);
                  }}
                >
                  🗑️
                </button>
              </div>
            </div>
          </div>
          ))}
        </div>
      )}
    </div>
  );
}
