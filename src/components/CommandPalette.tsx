import { useEffect, useMemo, useRef, useState } from "react";

export interface CommandPaletteItem {
  id: string;
  label: string;
  hint?: string;
  icon: string;
  group: string;
  keywords?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  items: CommandPaletteItem[];
  onSubmitUrlOrQuery?: (query: string) => void;
}

export function CommandPalette({
  isOpen,
  onClose,
  items,
  onSubmitUrlOrQuery,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setActiveIdx(0);
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(id);
  }, [isOpen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 14);
    return items
      .filter((it) => {
        const hay = `${it.label} ${it.hint || ""} ${it.group} ${it.keywords || ""}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 14);
  }, [items, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!isOpen) return null;

  const isUrlLike = /^https?:\/\//i.test(query.trim());

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (isUrlLike && onSubmitUrlOrQuery) {
        onSubmitUrlOrQuery(query.trim());
        onClose();
        return;
      }
      const chosen = filtered[activeIdx];
      if (chosen) {
        chosen.onSelect();
        onClose();
      } else if (query.trim() && onSubmitUrlOrQuery) {
        onSubmitUrlOrQuery(query.trim());
        onClose();
      }
    }
  };

  return (
    <div
      className="video-preview-modal-backdrop"
      role="dialog"
      aria-modal="true"
      style={{ zIndex: 100020, alignItems: "flex-start", paddingTop: "11vh" }}
      onClick={onClose}
    >
      <div
        className="video-preview-modal-dialog"
        style={{
          maxWidth: "560px",
          width: "92vw",
          background: "var(--bg-card)",
          border: "1px solid var(--border-color)",
          borderRadius: "14px",
          overflow: "hidden",
          boxShadow: "0 24px 60px rgba(0, 0, 0, 0.55)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ padding: "12px 14px", borderBottom: "1px solid var(--border-color)", display: "flex", alignItems: "center", gap: "10px" }}>
          <span style={{ opacity: 0.7 }}>🔍</span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ir a pestaña, buscar canal seguido o pegar enlace..."
            style={{
              flex: 1,
              background: "transparent",
              border: "none",
              outline: "none",
              color: "var(--text-main)",
              fontSize: "14px",
            }}
          />
          <span className="kbd-cap">ESC</span>
        </div>

        <div style={{ maxHeight: "360px", overflowY: "auto", padding: "6px" }}>
          {isUrlLike && onSubmitUrlOrQuery && (
            <button
              type="button"
              onClick={() => {
                onSubmitUrlOrQuery(query.trim());
                onClose();
              }}
              style={{
                width: "100%",
                textAlign: "left",
                padding: "10px 12px",
                borderRadius: "8px",
                border: "none",
                background: "rgba(232, 148, 74, 0.14)",
                color: "var(--text-main)",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: "10px",
                marginBottom: "4px",
                fontSize: "13px",
              }}
            >
              <span>⚡</span>
              <span style={{ flex: 1 }}>Analizar / Descargar URL: <strong>{query.trim()}</strong></span>
              <span className="kbd-cap">Enter</span>
            </button>
          )}

          {filtered.length === 0 ? (
            <div style={{ padding: "24px", textAlign: "center", color: "var(--text-muted)", fontSize: "12.5px" }}>
              {query.trim()
                ? "Pulsa Enter para buscar este canal o enlace en Descubrir."
                : "Sin resultados."}
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  item.onSelect();
                  onClose();
                }}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: "9px 12px",
                  borderRadius: "8px",
                  border: "none",
                  background: idx === activeIdx ? "var(--bg-card-hover)" : "transparent",
                  color: "var(--text-main)",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  fontSize: "13px",
                }}
              >
                <span style={{ fontSize: "15px" }}>{item.icon}</span>
                <span style={{ flex: 1, fontWeight: 600 }}>{item.label}</span>
                {item.hint && (
                  <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>{item.hint}</span>
                )}
                <span
                  style={{
                    fontSize: "10.5px",
                    color: "var(--text-muted)",
                    padding: "2px 6px",
                    borderRadius: "5px",
                    border: "1px solid var(--border-color)",
                  }}
                >
                  {item.group}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
