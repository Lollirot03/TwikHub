import { useEffect, useState } from "react";
import {
  DEFAULT_STUDIO_SHORTCUTS,
  eventToShortcutCombo,
  formatShortcutCombo,
  STUDIO_SHORTCUT_LABELS,
  StudioShortcutAction,
  StudioShortcutsConfig,
} from "../../types/studio";

interface ShortcutsSettingsCardProps {
  shortcuts: StudioShortcutsConfig;
  onUpdateShortcuts: (next: StudioShortcutsConfig) => void;
}

export function ShortcutsSettingsCard({ shortcuts, onUpdateShortcuts }: ShortcutsSettingsCardProps) {
  const [capturingAction, setCapturingAction] = useState<StudioShortcutAction | null>(null);

  useEffect(() => {
    if (!capturingAction) return;

    const handleKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setCapturingAction(null);
        return;
      }
      const combo = eventToShortcutCombo(e);
      if (!combo) return;

      onUpdateShortcuts({
        ...shortcuts,
        [capturingAction]: combo,
      });
      setCapturingAction(null);
    };

    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [capturingAction, shortcuts, onUpdateShortcuts]);

  const actions = Object.keys(STUDIO_SHORTCUT_LABELS) as StudioShortcutAction[];

  return (
    <div className="settings-card" style={{ gridColumn: "1 / -1" }}>
      <div className="settings-card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div className="settings-card-title">⌨️ Atajos de Teclado del Estudio &amp; Editor de Clips</div>
        <button
          type="button"
          className="tool-action-btn"
          style={{ padding: "5px 12px", fontSize: "11.5px" }}
          onClick={() => {
            setCapturingAction(null);
            onUpdateShortcuts({ ...DEFAULT_STUDIO_SHORTCUTS });
          }}
        >
          ↺ Restablecer por defecto
        </button>
      </div>
      <div className="settings-card-desc" style={{ marginBottom: "10px" }}>
        Haz clic en cualquier botón de tecla y pulsa la nueva combinación (ej. <code>Ctrl + B</code>, <code>Espacio</code>, <code>C</code>). Pulsa <code>Esc</code> para cancelar.
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(310px, 1fr))",
          gap: "8px",
        }}
      >
        {actions.map((action) => {
          const info = STUDIO_SHORTCUT_LABELS[action];
          const isCapturing = capturingAction === action;
          return (
            <div
              key={action}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
                padding: "8px 10px",
                borderRadius: "8px",
                background: "rgba(255,255,255,0.03)",
                border: isCapturing
                  ? "1px solid var(--accent-amber)"
                  : "1px solid var(--border-color)",
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#e2e8f0" }}>
                  {info.label}
                </div>
                <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>{info.desc}</div>
              </div>
              <button
                type="button"
                className={`tool-action-btn ${isCapturing ? "active" : ""}`}
                style={{
                  minWidth: "110px",
                  padding: "6px 10px",
                  fontFamily: "monospace",
                  fontSize: "11.5px",
                  fontWeight: 700,
                  textAlign: "center",
                  flexShrink: 0,
                  borderColor: isCapturing ? "var(--accent-amber)" : undefined,
                  color: isCapturing ? "var(--accent-amber)" : undefined,
                }}
                onClick={() => setCapturingAction(isCapturing ? null : action)}
              >
                {isCapturing ? "Pulsa tecla..." : formatShortcutCombo(shortcuts[action])}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
