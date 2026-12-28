import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  ChevronLeft,
  ChevronRight,
  FolderInput,
  Inbox,
  Play,
  Scissors,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { HistoryItem } from "../types/twikhub";
import { formatSeconds } from "../utils/formatters";

interface SubtitleSearchHit {
  subtitle_path: string;
  video_path: string | null;
  file_name: string;
  start_seconds: number;
  text: string;
}

interface LibraryIntelligenceModalProps {
  mode: "search" | "triage" | null;
  onClose: () => void;
  folders: string[];
  historyItems: HistoryItem[];
  onPlayAtTime: (path: string, title: string, timeSeconds: number) => void;
  onEditInStudio: (path: string) => void;
  onUpdateHistoryItemPath: (oldPath: string, newPath: string | null) => void;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

export function LibraryIntelligenceModal({
  mode,
  onClose,
  folders,
  historyItems,
  onPlayAtTime,
  onEditInStudio,
  onUpdateHistoryItemPath,
  showToast,
}: LibraryIntelligenceModalProps) {
  const [activeMode, setActiveMode] = useState<"search" | "triage">(mode || "search");
  const [query, setQuery] = useState<string>("");
  const [searching, setSearching] = useState<boolean>(false);
  const [hits, setHits] = useState<SubtitleSearchHit[]>([]);

  const [triageIdx, setTriageIdx] = useState<number>(0);
  const [triageBusy, setTriageBusy] = useState<boolean>(false);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  useEffect(() => {
    if (mode) {
      setActiveMode(mode);
      setTriageIdx(0);
      setConfirmDeletePath(null);
    }
  }, [mode]);

  const triageList = useMemo(
    () => historyItems.filter((h) => Boolean(h.file_path)),
    [historyItems]
  );

  const currentTriageItem = triageList[triageIdx] || null;

  const runSearch = async () => {
    const cleanQ = query.trim();
    if (!cleanQ) return;
    setSearching(true);
    try {
      const uniqueFolders = Array.from(new Set(folders.map((f) => f.trim()).filter(Boolean)));
      const res = await invoke<SubtitleSearchHit[]>("search_local_subtitles_index", {
        folders: uniqueFolders,
        query: cleanQ,
      });
      setHits(res);
    } catch (e) {
      showToast("Error en buscador", String(e), "error");
    } finally {
      setSearching(false);
    }
  };

  const handleTriageAction = useCallback(
    async (action: "move" | "delete", subfolderName?: string) => {
      if (!currentTriageItem || triageBusy) return;
      if (action === "delete" && confirmDeletePath !== currentTriageItem.file_path) {
        setConfirmDeletePath(currentTriageItem.file_path);
        return;
      }
      const oldPath = currentTriageItem.file_path;
      setConfirmDeletePath(null);
      setTriageBusy(true);
      try {
        const newPath = await invoke<string | null>("triage_library_file", {
          filePath: oldPath,
          action,
          subfolderName: subfolderName || null,
        });
        onUpdateHistoryItemPath(oldPath, newPath);
        showToast(
          action === "delete" ? "Archivo eliminado" : `Movido a "${subfolderName}"`,
          currentTriageItem.title,
          "info"
        );
        setTriageIdx((prev) => Math.max(0, Math.min(prev, triageList.length - 2)));
      } catch (e) {
        showToast("Error en triaje", String(e), "error");
      } finally {
        setTriageBusy(false);
      }
    },
    [currentTriageItem, triageBusy, confirmDeletePath, onUpdateHistoryItemPath, showToast, triageList.length]
  );

  useEffect(() => {
    if (!mode || activeMode !== "triage") return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "1") {
        e.preventDefault();
        handleTriageAction("move", "Para Shorts");
      } else if (e.key === "2") {
        e.preventDefault();
        handleTriageAction("move", "Compilado");
      } else if (e.key === "e" || e.key === "E") {
        if (currentTriageItem) {
          e.preventDefault();
          onEditInStudio(currentTriageItem.file_path);
          onClose();
        }
      } else if (e.key === "Delete") {
        e.preventDefault();
        handleTriageAction("delete");
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setConfirmDeletePath(null);
        setTriageIdx((p) => Math.min(triageList.length - 1, p + 1));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setConfirmDeletePath(null);
        setTriageIdx((p) => Math.max(0, p - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, activeMode, handleTriageAction, currentTriageItem, onEditInStudio, onClose, triageList.length]);

  if (!mode) return null;

  return (
    <div className="video-preview-modal-backdrop" onClick={onClose}>
      <div
        className="video-preview-modal-dialog"
        style={{ maxWidth: "820px", maxHeight: "88vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="video-preview-header">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              className={`tool-action-btn ${activeMode === "search" ? "active" : ""}`}
              style={{ padding: "4px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
              onClick={() => setActiveMode("search")}
            >
              <Search size={13} />
              <span>Buscador por Palabra Hablada</span>
            </button>
            <button
              type="button"
              className={`tool-action-btn ${activeMode === "triage" ? "active" : ""}`}
              style={{ padding: "4px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
              onClick={() => setActiveMode("triage")}
            >
              <Inbox size={13} />
              <span>Inbox de Triaje ({triageList.length})</span>
            </button>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div style={{ padding: "14px 16px", overflowY: "auto", flex: 1 }}>
          {activeMode === "search" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  type="text"
                  className="search-input"
                  style={{ flex: 1, padding: "8px 12px", fontSize: "13px" }}
                  placeholder="Busca una frase dicha en tus .srt/.vtt (ej. 'no puede ser', 'clip', 'torneo')..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && runSearch()}
                />
                <button
                  type="button"
                  className="search-btn"
                  disabled={searching}
                  onClick={runSearch}
                >
                  {searching ? "Buscando..." : "Buscar"}
                </button>
              </div>

              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                Explora tus archivos `.srt` / `.vtt` en las carpetas de descargas y abre el vídeo en el segundo exacto.
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxHeight: "52vh", overflowY: "auto" }}>
                {hits.length === 0 && !searching && (
                  <div style={{ textAlign: "center", padding: "24px", color: "var(--text-muted)", fontSize: "12.5px" }}>
                    Escribe una palabra o frase para buscar en tus transcripciones locales.
                  </div>
                )}
                {hits.map((h, i) => (
                  <div
                    key={`${h.subtitle_path}_${h.start_seconds}_${i}`}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "12px",
                      padding: "8px 12px",
                      background: "var(--bg-card)",
                      border: "1px solid var(--border-color)",
                      borderRadius: "8px",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: "12px", color: "var(--accent-theme)", fontWeight: 700 }}>
                        {formatSeconds(Math.round(h.start_seconds))} • {h.file_name}
                      </div>
                      <div style={{ fontSize: "13px", color: "var(--text-main)", marginTop: "2px" }}>
                        “{h.text}”
                      </div>
                    </div>
                    {h.video_path ? (
                      <button
                        type="button"
                        className="ai-btn-primary"
                        style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px", whiteSpace: "nowrap" }}
                        onClick={() => {
                          onPlayAtTime(h.video_path!, h.file_name, h.start_seconds);
                          onClose();
                        }}
                      >
                        <Play size={12} />
                        <span>Abrir en {formatSeconds(Math.round(h.start_seconds))}</span>
                      </button>
                    ) : (
                      <span style={{ fontSize: "12px", color: "var(--text-tertiary)" }}>Solo .srt</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              {!currentTriageItem ? (
                <div style={{ textAlign: "center", padding: "32px", color: "var(--text-muted)" }}>
                  No hay vídeos pendientes en tu biblioteca para clasificar.
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "12.5px" }}>
                    <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "70%" }}>
                      {triageIdx + 1} / {triageList.length} — {currentTriageItem.title}
                    </strong>
                    <div style={{ display: "flex", gap: "6px" }}>
                      <button
                        type="button"
                        className="tool-action-btn"
                        disabled={triageIdx <= 0}
                        onClick={() => setTriageIdx((p) => Math.max(0, p - 1))}
                      >
                        <ChevronLeft size={14} />
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        disabled={triageIdx >= triageList.length - 1}
                        onClick={() => setTriageIdx((p) => Math.min(triageList.length - 1, p + 1))}
                      >
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  </div>

                  <div style={{ background: "#000", borderRadius: "8px", overflow: "hidden", maxHeight: "340px", display: "flex", justifyContent: "center" }}>
                    <video
                      key={currentTriageItem.file_path}
                      src={convertFileSrc(currentTriageItem.file_path)}
                      controls
                      autoPlay
                      style={{ maxHeight: "340px", maxWidth: "100%" }}
                    />
                  </div>

                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center" }}>
                    <button
                      type="button"
                      className="tool-action-btn"
                      disabled={triageBusy}
                      onClick={() => handleTriageAction("move", "Para Shorts")}
                      style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                    >
                      <FolderInput size={14} />
                      <span>[1] Para Shorts</span>
                    </button>
                    <button
                      type="button"
                      className="tool-action-btn"
                      disabled={triageBusy}
                      onClick={() => handleTriageAction("move", "Compilado")}
                      style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                    >
                      <FolderInput size={14} />
                      <span>[2] Compilado</span>
                    </button>
                    <button
                      type="button"
                      className="ai-btn-primary"
                      onClick={() => {
                        onEditInStudio(currentTriageItem.file_path);
                        onClose();
                      }}
                      style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                    >
                      <Scissors size={14} />
                      <span>[E] Enviar a Estudio</span>
                    </button>
                    <button
                      type="button"
                      className="download-action-btn danger"
                      disabled={triageBusy}
                      onClick={() => handleTriageAction("delete")}
                      style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                    >
                      <Trash2 size={14} />
                      <span>
                        {confirmDeletePath === currentTriageItem.file_path
                          ? "[Supr] Confirmar borrado"
                          : "[Supr] Eliminar"}
                      </span>
                    </button>
                  </div>

                  {confirmDeletePath === currentTriageItem.file_path && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "10px",
                        padding: "8px 12px",
                        borderRadius: "8px",
                        background: "rgba(239, 68, 68, 0.14)",
                        border: "1px solid rgba(239, 68, 68, 0.45)",
                        fontSize: "12.5px",
                        flexWrap: "wrap",
                      }}
                    >
                      <span>
                        ¿Eliminar permanentemente{" "}
                        <strong>
                          {currentTriageItem.file_path.split(/[\\/]/).pop() || currentTriageItem.title}
                        </strong>
                        ?
                      </span>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button
                          type="button"
                          className="download-action-btn danger"
                          disabled={triageBusy}
                          style={{ padding: "4px 10px", fontSize: "12px" }}
                          onClick={() => handleTriageAction("delete")}
                        >
                          Confirmar eliminación
                        </button>
                        <button
                          type="button"
                          className="tool-action-btn"
                          disabled={triageBusy}
                          style={{ padding: "4px 10px", fontSize: "12px" }}
                          onClick={() => setConfirmDeletePath(null)}
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
