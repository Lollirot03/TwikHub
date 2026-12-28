import { useEffect, useState } from "react";
import { BookmarkPlus, X } from "lucide-react";

const SAVED_COLORS_STORAGE_KEY = "twikhub_saved_colors_v1";
const SAVED_COLORS_SYNC_EVENT = "twikhub-saved-colors-sync";

export function normalizeHexColor(raw: string): string | null {
  const clean = raw.trim().toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(clean)) return clean;
  if (/^#[0-9A-F]{3}$/.test(clean)) {
    return `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`;
  }
  return null;
}

export function loadSavedColors(): string[] {
  try {
    const raw = localStorage.getItem(SAVED_COLORS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((c) => (typeof c === "string" ? normalizeHexColor(c) : null))
      .filter((c): c is string => Boolean(c));
  } catch {
    return [];
  }
}

export function saveColorsList(colors: string[]) {
  try {
    localStorage.setItem(SAVED_COLORS_STORAGE_KEY, JSON.stringify(colors));
    window.dispatchEvent(new CustomEvent(SAVED_COLORS_SYNC_EVENT, { detail: colors }));
  } catch {
    // ignore storage errors
  }
}

export function addSavedColor(hex: string): string[] {
  const norm = normalizeHexColor(hex);
  if (!norm) return loadSavedColors();
  const current = loadSavedColors();
  if (current.includes(norm)) return current;
  const next = [norm, ...current].slice(0, 24);
  saveColorsList(next);
  return next;
}

export function removeSavedColor(hex: string): string[] {
  const norm = normalizeHexColor(hex) || hex.toUpperCase();
  const next = loadSavedColors().filter((c) => c !== norm);
  saveColorsList(next);
  return next;
}

export function useSavedColors() {
  const [colors, setColors] = useState<string[]>(() => loadSavedColors());

  useEffect(() => {
    const onSync = (e: Event) => {
      const detail = (e as CustomEvent<string[]>).detail;
      if (Array.isArray(detail)) {
        setColors(detail);
      } else {
        setColors(loadSavedColors());
      }
    };
    window.addEventListener(SAVED_COLORS_SYNC_EVENT, onSync);
    return () => window.removeEventListener(SAVED_COLORS_SYNC_EVENT, onSync);
  }, []);

  return {
    savedColors: colors,
    saveColor: (hex: string) => setColors(addSavedColor(hex)),
    deleteColor: (hex: string) => setColors(removeSavedColor(hex)),
  };
}

interface SaveColorButtonProps {
  color: string;
  isSaved: boolean;
  onSave: (hex: string) => void;
}

export function SaveColorButton({ color, isSaved, onSave }: SaveColorButtonProps) {
  return (
    <button
      type="button"
      className={`saved-color-save-btn ${isSaved ? "is-saved" : ""}`}
      onClick={() => onSave(color)}
      title={isSaved ? `${color.toUpperCase()} ya está guardado` : `Guardar ${color.toUpperCase()} en tus colores`}
    >
      <BookmarkPlus size={13} />
    </button>
  );
}

interface SavedColorTargetOption {
  id: string;
  label: string;
}

interface SavedColorPaletteProps {
  savedColors: string[];
  activeColor?: string;
  targets?: SavedColorTargetOption[];
  activeTargetId?: string;
  onSelectTarget?: (id: string) => void;
  onApplyColor: (hex: string) => void;
  onRemoveColor: (hex: string) => void;
  onSaveActiveColor?: () => void;
  compact?: boolean;
}

export function SavedColorPalette({
  savedColors,
  activeColor,
  targets,
  activeTargetId,
  onSelectTarget,
  onApplyColor,
  onRemoveColor,
  onSaveActiveColor,
  compact = false,
}: SavedColorPaletteProps) {
  const normActive = activeColor ? normalizeHexColor(activeColor) : null;

  return (
    <div className={`saved-colors-panel ${compact ? "is-compact" : ""}`}>
      <div className="saved-colors-header">
        <span className="saved-colors-title">⭐ Colores Guardados</span>
        {targets && targets.length > 0 && onSelectTarget && (
          <div className="saved-colors-targets">
            {targets.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`saved-colors-target-pill ${activeTargetId === t.id ? "active" : ""}`}
                onClick={() => onSelectTarget(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
        {onSaveActiveColor && normActive && !savedColors.includes(normActive) && (
          <button
            type="button"
            className="saved-colors-add-inline"
            onClick={onSaveActiveColor}
            title={`Guardar ${normActive}`}
          >
            + Guardar {normActive}
          </button>
        )}
      </div>

      {savedColors.length === 0 ? (
        <div className="saved-colors-empty">
          Aún no tienes colores guardados. Elige un color y pulsa el icono de guardar para reutilizarlo siempre.
        </div>
      ) : (
        <div className="saved-colors-grid">
          {savedColors.map((hex) => {
            const isActive = normActive === hex;
            return (
              <div key={hex} className={`saved-color-swatch-wrap ${isActive ? "active" : ""}`}>
                <button
                  type="button"
                  className="saved-color-swatch"
                  style={{ backgroundColor: hex }}
                  onClick={() => onApplyColor(hex)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onRemoveColor(hex);
                  }}
                  title={`${hex} • Clic para aplicar | Clic derecho para quitar`}
                />
                <button
                  type="button"
                  className="saved-color-remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveColor(hex);
                  }}
                  title={`Quitar ${hex}`}
                >
                  <X size={9} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
