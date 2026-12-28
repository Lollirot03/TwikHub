import { useEffect, useRef, useState } from "react";
import {
  STUDIO_FONT_CATEGORIES,
  STUDIO_FONT_OPTIONS,
  StudioFontCategory,
} from "./textRenderer";

interface FontPickerProps {
  value: string;
  onChange: (fontFamily: string) => void;
}

export function FontPicker({ value, onChange }: FontPickerProps) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<StudioFontCategory>("all");
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  const activeOpt = STUDIO_FONT_OPTIONS.find((f) => f.value === value);
  const filtered =
    category === "all"
      ? STUDIO_FONT_OPTIONS
      : STUDIO_FONT_OPTIONS.filter((f) => f.category === category);

  return (
    <div ref={containerRef} style={{ position: "relative", flex: 1, minWidth: 0 }}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="platform-select"
        style={{
          width: "100%",
          padding: "5px 8px",
          fontSize: "12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "6px",
          cursor: "pointer",
          textAlign: "left",
        }}
        title="Elegir tipografía con vista previa real"
      >
        <span
          style={{
            fontFamily: `"${value}", sans-serif`,
            fontSize: "13px",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {activeOpt ? activeOpt.label : value}
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
          {activeOpt && (
            <span
              style={{
                fontSize: "12px",
                padding: "1px 5px",
                borderRadius: "4px",
                background: "rgba(245, 165, 36, 0.16)",
                color: "var(--accent-amber)",
                fontFamily: "inherit",
              }}
            >
              {activeOpt.tag}
            </span>
          )}
          <span style={{ fontSize: "12px", opacity: 0.7 }}>{open ? "▲" : "▾"}</span>
        </span>
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            minWidth: "260px",
            background: "#0d111a",
            border: "1px solid var(--accent-amber)",
            borderRadius: "8px",
            boxShadow: "0 12px 28px rgba(0, 0, 0, 0.78)",
            zIndex: 60,
            padding: "6px",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
          }}
        >
          {/* Category pills */}
          <div style={{ display: "flex", gap: "3px", flexWrap: "wrap" }}>
            {STUDIO_FONT_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`tool-action-btn ${category === cat.id ? "active" : ""}`}
                style={{ padding: "2px 6px", fontSize: "9.5px", fontWeight: 700 }}
                onClick={() => setCategory(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Scrollable Font Rows with real font previews */}
          <div
            style={{
              maxHeight: "235px",
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "3px",
              paddingRight: "2px",
            }}
          >
            {filtered.map((f) => {
              const selected = f.value === value;
              return (
                <button
                  key={f.value}
                  type="button"
                  onClick={() => {
                    onChange(f.value);
                    setOpen(false);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    padding: "6px 8px",
                    borderRadius: "6px",
                    border: selected
                      ? "1px solid var(--accent-amber)"
                      : "1px solid rgba(255,255,255,0.06)",
                    background: selected ? "rgba(245, 165, 36, 0.16)" : "rgba(255,255,255,0.03)",
                    color: "#f8fafc",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <span
                    style={{
                      fontFamily: `"${f.value}", sans-serif`,
                      fontSize: "15px",
                      lineHeight: 1.15,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {f.label}
                  </span>
                  <span style={{ display: "flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
                    <span
                      style={{
                        fontSize: "9.5px",
                        padding: "1px 5px",
                        borderRadius: "4px",
                        background: "rgba(255,255,255,0.08)",
                        color: "var(--text-muted)",
                      }}
                    >
                      {f.tag}
                    </span>
                    {selected && <span style={{ color: "var(--accent-amber)", fontWeight: 800 }}>✓</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
