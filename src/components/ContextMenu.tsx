import { useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface ContextMenuProps {
  contextMenu: { visible: boolean; x: number; y: number; item: any } | null;
  onClose: () => void;
  onEditInStudio: (path: string) => void;
  onConvertVideo: (item: any, targetFormat: "mp4" | "mov" | "mov_pcm" | "mov_pcm24", stableSync?: boolean) => void;
  onCompressVideo?: (item: any, mode: "h264" | "hevc" | "discord_25mb") => void;
  onOpenCustomCompress?: (item: any) => void;
  onAddToCompressQueue?: (item: any) => void;
  onShowToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

export function ContextMenu({
  contextMenu,
  onClose,
  onEditInStudio,
  onConvertVideo,
  onCompressVideo,
  onOpenCustomCompress,
  onAddToCompressQueue,
  onShowToast,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!contextMenu) return;
    const margin = 8;
    let left = contextMenu.x;
    let top = contextMenu.y;
    const el = menuRef.current;
    if (el && typeof window !== "undefined") {
      const rect = el.getBoundingClientRect();
      left = Math.max(margin, Math.min(contextMenu.x, window.innerWidth - rect.width - margin));
      top = Math.max(margin, Math.min(contextMenu.y, window.innerHeight - rect.height - margin));
    }
    setPos({ left, top });
  }, [contextMenu]);

  if (!contextMenu) return null;

  return (
    <div
      ref={menuRef}
      className="custom-context-menu"
      style={{ top: `${pos.top}px`, left: `${pos.left}px` }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="context-menu-item"
        onClick={() => {
          invoke("open_media_file", { path: contextMenu.item.file_path }).catch((err) =>
            onShowToast("Error", `No se pudo abrir el vídeo: ${err}`, "error")
          );
          onClose();
        }}
      >
        <span>▶</span> Reproducir vídeo
      </div>
      <div
        className="context-menu-item"
        onClick={() => {
          onEditInStudio(contextMenu.item.file_path);
          onClose();
        }}
      >
        <span>✂️</span> Abrir en Clip Studio 9:16
      </div>
      <div
        className="context-menu-item"
        onClick={() => {
          invoke("open_in_file_manager", { path: contextMenu.item.file_path }).catch((err) =>
            onShowToast("Error", `No se pudo abrir la carpeta: ${err}`, "error")
          );
          onClose();
        }}
      >
        <span>📂</span> Mostrar en el Explorador
      </div>
      <div className="context-menu-separator" />
      {/\.(ts|mkv)$/i.test(contextMenu.item.file_path || "") && (
        <div
          className="context-menu-item"
          onClick={() => {
            onConvertVideo(contextMenu.item, "mp4", false);
            onClose();
          }}
        >
          <span>⚡</span> Remuxear a MP4 (Rápido Copy)
        </div>
      )}
      <div
        className="context-menu-item"
        onClick={() => {
          onConvertVideo(contextMenu.item, "mov_pcm", false);
          onClose();
        }}
      >
        <span>🎬</span> Convertir a MOV (Audio PCM 16-bit)
      </div>
      <div
        className="context-menu-item"
        onClick={() => {
          onConvertVideo(contextMenu.item, "mov", false);
          onClose();
        }}
      >
        <span>🎞️</span> Convertir a MOV Copy
      </div>
      <div
        className="context-menu-item"
        onClick={() => {
          onConvertVideo(contextMenu.item, "mp4", false);
          onClose();
        }}
      >
        <span>🔧</span> Reparar / Optimizar MP4
      </div>
      <div
        className="context-menu-item"
        onClick={() => {
          onConvertVideo(contextMenu.item, "mp4", true);
          onClose();
        }}
      >
        <span>🛡️</span> Reparar Modo Estable (MP4 CFR + AAC)
      </div>
      <div
        className="context-menu-item"
        onClick={() => {
          onConvertVideo(contextMenu.item, "mov_pcm", true);
          onClose();
        }}
      >
        <span>🛡️</span> Reparar Modo Estable (MOV CFR + PCM 16-bit)
      </div>
      {(onCompressVideo || onOpenCustomCompress || onAddToCompressQueue) && (
        <>
          <div className="context-menu-separator" />
          {onAddToCompressQueue && (
            <div
              className="context-menu-item"
              onClick={() => {
                onAddToCompressQueue(contextMenu.item);
                onClose();
              }}
            >
              <span>➕</span> Enviar a Cola de Compresión
            </div>
          )}
          {onOpenCustomCompress && (
            <div
              className="context-menu-item"
              onClick={() => {
                onOpenCustomCompress(contextMenu.item);
                onClose();
              }}
            >
              <span>🎚️</span> Comprimir personalizado (Analizar límite)...
            </div>
          )}
          {onCompressVideo && (
            <>
              <div
                className="context-menu-item"
                onClick={() => {
                  onCompressVideo(contextMenu.item, "h264");
                  onClose();
                }}
              >
                <span>🗜️</span> Optimizar peso (H.264 compatible)
              </div>
              <div
                className="context-menu-item"
                onClick={() => {
                  onCompressVideo(contextMenu.item, "hevc");
                  onClose();
                }}
              >
                <span>📦</span> Máximo ahorro (H.265 / HEVC)
              </div>
              <div
                className="context-menu-item"
                onClick={() => {
                  onCompressVideo(contextMenu.item, "discord_25mb");
                  onClose();
                }}
              >
                <span>💬</span> Comprimir para Discord (&lt; 25 MB)
              </div>
            </>
          )}
        </>
      )}
      <div className="context-menu-separator" />
      <div
        className="context-menu-item"
        onClick={async () => {
          try {
            await navigator.clipboard?.writeText(contextMenu.item.file_path);
            onShowToast("Ruta Copiada", contextMenu.item.file_path, "info");
          } catch {
            onShowToast("Error", "No se pudo copiar la ruta al portapapeles.", "error");
          }
          onClose();
        }}
      >
        <span>📋</span> Copiar ruta completa
      </div>
    </div>
  );
}
