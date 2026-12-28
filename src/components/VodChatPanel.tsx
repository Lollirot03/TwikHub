import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Flame, MessageSquare, Search, X } from "lucide-react";
import { formatSeconds } from "../utils/formatters";

export interface VodChatMessage {
  offset_seconds: number;
  author: string;
  message: string;
}

export interface VodHypeMoment {
  start_seconds: number;
  end_seconds: number;
  message_count: number;
  top_emotes: string[];
  intensity_score: number;
}

const chatCache = new Map<string, VodChatMessage[]>();

interface VodChatPanelProps {
  vodId: string;
  currentTime: number;
  duration: number;
  onSeekTo: (seconds: number) => void;
  onClose: () => void;
}

export function VodChatPanel({
  vodId,
  currentTime,
  duration,
  onSeekTo,
  onClose,
}: VodChatPanelProps) {
  const [messages, setMessages] = useState<VodChatMessage[]>([]);
  const [hypeMoments, setHypeMoments] = useState<VodHypeMoment[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const feedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    const cleanId = vodId.trim().replace(/^v/, "");
    if (!cleanId) return;

    const cached = chatCache.get(cleanId);
    if (cached) {
      setMessages(cached);
      setError(null);
      invoke<VodHypeMoment[]>("analyze_chat_hype", { messages: cached })
        .then((h) => {
          if (active) setHypeMoments(h);
        })
        .catch(() => {});
      return;
    }

    setLoading(true);
    setError(null);
    invoke<VodChatMessage[]>("get_twitch_vod_chat", { vodId: cleanId, limit: 5000 })
      .then((msgs) => {
        if (!active) return;
        chatCache.set(cleanId, msgs);
        setMessages(msgs);
        return invoke<VodHypeMoment[]>("analyze_chat_hype", { messages: msgs });
      })
      .then((h) => {
        if (active && h) setHypeMoments(h);
      })
      .catch((e) => {
        if (active) setError(String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [vodId]);

  const maxOffset = useMemo(() => {
    const lastMsg = messages.length > 0 ? messages[messages.length - 1].offset_seconds : 0;
    return Math.max(duration || 0, lastMsg, 60);
  }, [messages, duration]);

  const densityBuckets = useMemo(() => {
    const bucketCount = 40;
    const counts = new Array<number>(bucketCount).fill(0);
    if (messages.length === 0) return counts;
    for (const m of messages) {
      const idx = Math.min(
        bucketCount - 1,
        Math.max(0, Math.floor((m.offset_seconds / maxOffset) * bucketCount))
      );
      counts[idx] += 1;
    }
    return counts;
  }, [messages, maxOffset]);

  const maxBucketCount = useMemo(
    () => Math.max(1, ...densityBuckets),
    [densityBuckets]
  );

  const trimmedQuery = searchQuery.trim().toLowerCase();

  const visibleMessages = useMemo(() => {
    if (trimmedQuery) {
      return messages
        .filter(
          (m) =>
            m.message.toLowerCase().includes(trimmedQuery) ||
            m.author.toLowerCase().includes(trimmedQuery)
        )
        .slice(0, 250);
    }
    const upToNow = messages.filter((m) => m.offset_seconds <= currentTime + 0.5);
    return upToNow.slice(Math.max(0, upToNow.length - 120));
  }, [messages, currentTime, trimmedQuery]);

  useEffect(() => {
    if (!autoScroll || trimmedQuery) return;
    const el = feedRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [visibleMessages, autoScroll, trimmedQuery]);

  return (
    <aside
      style={{
        width: "320px",
        minWidth: "280px",
        maxWidth: "360px",
        borderLeft: "1px solid var(--border-color)",
        background: "var(--bg-secondary)",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        overflow: "hidden",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div
        style={{
          padding: "8px 10px",
          borderBottom: "1px solid var(--border-color)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12.5px", fontWeight: 700 }}>
          <MessageSquare size={14} />
          <span>Chat del VOD ({messages.length})</span>
        </div>
        <button
          type="button"
          className="modal-close-btn"
          style={{ width: "24px", height: "24px" }}
          onClick={onClose}
          title="Ocultar chat"
        >
          <X size={13} />
        </button>
      </div>

      {/* Search */}
      <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--border-color)" }}>
        <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
          <Search size={13} style={{ position: "absolute", left: "8px", color: "var(--text-tertiary)" }} />
          <input
            type="text"
            className="search-input"
            style={{ width: "100%", padding: "5px 26px 5px 26px", fontSize: "12px" }}
            placeholder='Buscar en chat ("clip", "jajaja", "wtf")...'
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              style={{
                position: "absolute",
                right: "6px",
                background: "none",
                border: "none",
                color: "var(--text-muted)",
                cursor: "pointer",
                padding: "2px",
              }}
              title="Limpiar búsqueda"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Density Bar + Hype Moments */}
      {messages.length > 0 && (
        <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--border-color)", display: "flex", flexDirection: "column", gap: "6px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)" }}>
            <span>Densidad de mensajes</span>
            <span>{formatSeconds(currentTime)}</span>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "flex-end",
              gap: "2px",
              height: "28px",
              background: "var(--bg-primary)",
              padding: "3px 4px",
              borderRadius: "6px",
            }}
          >
            {densityBuckets.map((count, idx) => {
              const bucketStart = (idx / densityBuckets.length) * maxOffset;
              const bucketEnd = ((idx + 1) / densityBuckets.length) * maxOffset;
              const isCurrent = currentTime >= bucketStart && currentTime < bucketEnd;
              const heightPct = Math.max(12, Math.round((count / maxBucketCount) * 100));
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onSeekTo(bucketStart)}
                  title={`${formatSeconds(bucketStart)} — ${count} msgs`}
                  style={{
                    flex: 1,
                    height: `${heightPct}%`,
                    background: isCurrent ? "var(--accent-theme)" : count > maxBucketCount * 0.65 ? "#fbbf24" : "rgba(255,255,255,0.22)",
                    border: "none",
                    borderRadius: "2px",
                    padding: 0,
                    cursor: "pointer",
                  }}
                />
              );
            })}
          </div>

          {hypeMoments.length > 0 && (
            <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", marginTop: "2px" }}>
              {hypeMoments.slice(0, 4).map((h, i) => (
                <button
                  key={i}
                  type="button"
                  className="tool-action-btn"
                  style={{ padding: "2px 6px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "3px" }}
                  onClick={() => onSeekTo(h.start_seconds)}
                  title={`Salto de hype: ${h.message_count} msgs/15s`}
                >
                  <Flame size={11} style={{ color: "#fbbf24" }} />
                  <span>{formatSeconds(h.start_seconds)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Feed */}
      <div
        ref={feedRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
          setAutoScroll(nearBottom);
        }}
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "8px 10px",
          display: "flex",
          flexDirection: "column",
          gap: "6px",
          fontSize: "12px",
        }}
      >
        {loading && (
          <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "20px 8px" }}>
            Cargando chat del VOD...
          </div>
        )}
        {error && (
          <div style={{ color: "#fbbf24", padding: "8px", fontSize: "12px" }}>
            No se pudo cargar el chat: {error}
          </div>
        )}
        {!loading && !error && visibleMessages.length === 0 && (
          <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "20px 8px" }}>
            {trimmedQuery ? "Sin mensajes coincidentes." : "Esperando mensajes en este punto del VOD..."}
          </div>
        )}
        {visibleMessages.map((m, idx) => (
          <div key={`${m.offset_seconds}_${idx}`} style={{ lineHeight: 1.35, wordBreak: "break-word" }}>
            <button
              type="button"
              onClick={() => onSeekTo(m.offset_seconds)}
              style={{
                background: "rgba(255,255,255,0.06)",
                border: "none",
                color: "var(--text-tertiary)",
                fontSize: "12px",
                fontFamily: "monospace",
                borderRadius: "4px",
                padding: "1px 4px",
                marginRight: "6px",
                cursor: "pointer",
              }}
              title="Saltar a este instante"
            >
              {formatSeconds(m.offset_seconds)}
            </button>
            <strong style={{ color: "var(--accent-theme)", marginRight: "5px" }}>{m.author}:</strong>
            <span style={{ color: "var(--text-main)" }}>{m.message}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
