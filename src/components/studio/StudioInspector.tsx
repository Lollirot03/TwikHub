import { useState } from "react";
import {
  getCanvasDimensions,
  getCroppedSourceAspect,
  QuickLayoutId,
  StudioAspectRatio,
  StudioBackground,
  StudioBackgroundKind,
  StudioComposition,
  StudioImageLayer,
  StudioPreset,
  StudioTextLayer,
  StudioVideoLayer,
} from "../../types/studio";
import { StudioSelection } from "./StudioCanvas";
import { formatSeconds } from "../../utils/formatters";
import { SubtitlePhrase, SubtitleStyleConfig } from "../AiSubtitleModal";
import { FontPicker } from "./FontPicker";
import { SavedColorPalette, useSavedColors } from "../SavedColorPalette";
import {
  QUICK_TEXT_PALETTES,
  STUDIO_TEXT_STYLE_PRESETS,
} from "./textRenderer";

interface StudioInspectorProps {
  composition: StudioComposition;
  selectedTarget: StudioSelection;
  sourcePickLayerId: string | null;
  videoMeta: { width: number; height: number; fps: number; duration_seconds: number } | null;
  presets: StudioPreset[];
  isClipping: boolean;
  proClipProgress: {
    percent: number;
    current_seconds: number;
    total_seconds: number;
    fps: number;
    status: string;
  } | null;
  clipMessage: string;
  // AI Subtitles
  aiSubsPhrases: SubtitlePhrase[];
  aiSubsSrtPath: string | null;
  activeSubConfig: SubtitleStyleConfig;
  subtitleText: string;
  isExportingAlpha: boolean;
  alphaProgress: { percent: number } | null;
  subtitleFps: "auto" | number;
  onChangeSubtitleText: (val: string) => void;
  onOpenAiSubModal: () => void;
  onClearAiSubtitles: () => void;
  onExportTransparentSubtitles: () => void;
  onExportSrtAssFiles: () => void;
  onChangeSubtitleFps: (fps: "auto" | number) => void;
  // Actions
  onSelectTarget: (target: StudioSelection) => void;
  onApplyLayout: (layout: QuickLayoutId) => void;
  onSetAspectRatio: (aspect: StudioAspectRatio) => void;
  onToggleNormalizeAudio?: () => void;
  onUpdateBackground: (patch: Partial<StudioBackground>) => void;
  onAddVideoLayer: () => void;
  onAddImageLayer: () => void;
  onAddTextLayer: () => void;
  onUpdateVideoLayer: (id: string, patch: Partial<StudioVideoLayer>) => void;
  onUpdateImageLayer: (id: string, patch: Partial<StudioImageLayer>) => void;
  onUpdateTextLayer: (id: string, patch: Partial<StudioTextLayer>) => void;
  onDuplicateTarget: () => void;
  onDeleteTarget: () => void;
  onMoveVideoLayer: (id: string, dir: "up" | "down") => void;
  onToggleSourcePick: (id: string) => void;
  onAutoDetectFace: (id: string) => void;
  onPickBgImage: () => void;
  onSavePreset: (name: string) => void;
  onLoadPreset: (preset: StudioPreset) => void;
  onDeletePreset: (id: string) => void;
  onResetDefaults: () => void;
  onExport: () => void;
}

type InspectorTab = "layers" | "transform" | "bg_fx" | "text_ai" | "presets";

export function StudioInspector({
  composition,
  selectedTarget,
  sourcePickLayerId,
  videoMeta,
  presets,
  isClipping,
  proClipProgress,
  clipMessage,
  aiSubsPhrases,
  aiSubsSrtPath,
  activeSubConfig,
  subtitleText,
  isExportingAlpha,
  alphaProgress,
  subtitleFps,
  onChangeSubtitleText,
  onOpenAiSubModal,
  onClearAiSubtitles,
  onExportTransparentSubtitles,
  onExportSrtAssFiles,
  onChangeSubtitleFps,
  onSelectTarget,
  onApplyLayout,
  onSetAspectRatio,
  onToggleNormalizeAudio,
  onUpdateBackground,
  onAddVideoLayer,
  onAddImageLayer,
  onAddTextLayer,
  onUpdateVideoLayer,
  onUpdateImageLayer,
  onUpdateTextLayer,
  onDuplicateTarget,
  onDeleteTarget,
  onMoveVideoLayer,
  onToggleSourcePick,
  onAutoDetectFace,
  onPickBgImage,
  onSavePreset,
  onLoadPreset,
  onDeletePreset,
  onResetDefaults,
  onExport,
}: StudioInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>("layers");
  const [presetName, setPresetName] = useState("");

  const dims = getCanvasDimensions(composition.aspect_ratio);
  const videoW = videoMeta?.width || 1920;
  const videoH = videoMeta?.height || 1080;

  const selectedVideo =
    selectedTarget?.kind === "video"
      ? composition.video_layers.find((l) => l.id === selectedTarget.id) || null
      : null;
  const selectedImage =
    selectedTarget?.kind === "image"
      ? composition.image_layers.find((l) => l.id === selectedTarget.id) || null
      : null;
  const selectedText =
    selectedTarget?.kind === "text"
      ? composition.text_layers.find((l) => l.id === selectedTarget.id) || null
      : null;
  const { savedColors, saveColor, deleteColor } = useSavedColors();
  const [activeTextColorField, setActiveTextColorField] = useState<"color" | "bg_color" | "border_color" | "glow_color">("color");

  const fitSelectedVideo = (mode: "contain" | "cover") => {
    if (!selectedVideo) return;
    const srcAsp = getCroppedSourceAspect(selectedVideo.source_crop, videoW, videoH);
    const canvasRatioNeeded = (dims.height * srcAsp) / dims.width;
    const widthPct =
      selectedVideo.mask_shape === "circle"
        ? mode === "contain"
          ? Math.min(0.85, dims.height / dims.width)
          : Math.max(1.0, dims.height / dims.width)
        : mode === "contain"
        ? Math.min(1.0, canvasRatioNeeded)
        : Math.max(1.0, canvasRatioNeeded);
    onUpdateVideoLayer(selectedVideo.id, {
      x: 0.5,
      y: 0.5,
      width_pct: Number(widthPct.toFixed(3)),
    });
  };

  return (
    <div className="studio-sidebar-card" style={{ gap: "10px" }}>
      {/* Inspector Header: Format Selector */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--accent-amber)" }}>
          🎛️ Inspector DaVinci
        </span>
        <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
          {onToggleNormalizeAudio && (
            <button
              type="button"
              className={`tool-action-btn ${composition.normalize_audio_lufs ? "active" : ""}`}
              style={{ padding: "3px 7px", fontSize: "12px", fontWeight: 700 }}
              onClick={onToggleNormalizeAudio}
              title="Normalizar audio a -14 LUFS (estándar YouTube / TikTok / Reels)"
            >
              🔊 -14 LUFS
            </button>
          )}
          {(["9:16", "16:9", "4:5", "1:1"] as StudioAspectRatio[]).map((ar) => (
            <button
              key={ar}
              type="button"
              className={`tool-action-btn ${composition.aspect_ratio === ar ? "active" : ""}`}
              style={{ padding: "3px 7px", fontSize: "12px", fontWeight: 700 }}
              onClick={() => onSetAspectRatio(ar)}
              title={`Lienzo ${ar}`}
            >
              {ar}
            </button>
          ))}
        </div>
      </div>

      {/* Inspector Tabs */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "4px" }}>
        {(
          [
            { id: "layers", label: "Capas" },
            { id: "transform", label: "Ajustar" },
            { id: "bg_fx", label: "Fondo/FX" },
            { id: "text_ai", label: "Texto/IA" },
            { id: "presets", label: "Plantillas" },
          ] as { id: InspectorTab; label: string }[]
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            className={`sidebar-tab-btn ${tab === t.id ? "active" : ""}`}
            style={{ padding: "6px 4px", fontSize: "12px", textAlign: "center" }}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Scrollable Inspector Body */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "10px",
          fontSize: "12px",
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          paddingRight: "2px",
        }}
      >
        {/* TAB 1: LAYERS */}
        {tab === "layers" && (
          <>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="tool-action-btn purple"
                style={{ flex: 1, fontSize: "12px", fontWeight: 700 }}
                onClick={onAddVideoLayer}
              >
                + Cámara / Vídeo
              </button>
              <button
                type="button"
                className="tool-action-btn"
                style={{ flex: 1, fontSize: "12px" }}
                onClick={onAddImageLayer}
              >
                + Logo / PNG
              </button>
              <button
                type="button"
                className="tool-action-btn"
                style={{ flex: 1, fontSize: "12px" }}
                onClick={onAddTextLayer}
              >
                + Texto
              </button>
            </div>

            {/* Video Layers Stack (rendered top-most first in UI like Photoshop/DaVinci) */}
            <div style={{ fontWeight: 700, color: "var(--text-muted)", fontSize: "12px", marginTop: "2px" }}>
              CAPAS DE VÍDEO / CÁMARAS ({composition.video_layers.length})
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
              {[...composition.video_layers].reverse().map((vl) => {
                const isSel = selectedTarget?.kind === "video" && selectedTarget.id === vl.id;
                return (
                  <div
                    key={vl.id}
                    onClick={() => onSelectTarget({ kind: "video", id: vl.id })}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "7px 8px",
                      borderRadius: "7px",
                      background: isSel ? "rgba(245, 165, 36, 0.14)" : "rgba(255,255,255,0.03)",
                      border: isSel ? "1px solid var(--accent-amber)" : "1px solid var(--border-color)",
                      cursor: "pointer",
                    }}
                  >
                    <span style={{ fontSize: "13px" }}>{vl.mask_shape === "circle" ? "🟢" : "🎥"}</span>
                    <span style={{ flex: 1, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {vl.name}
                    </span>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "2px 5px", fontSize: "12px" }}
                      title="Subir capa"
                      onClick={(e) => {
                        e.stopPropagation();
                        onMoveVideoLayer(vl.id, "up");
                      }}
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "2px 5px", fontSize: "12px" }}
                      title="Bajar capa"
                      onClick={(e) => {
                        e.stopPropagation();
                        onMoveVideoLayer(vl.id, "down");
                      }}
                    >
                      ▼
                    </button>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "2px 5px", fontSize: "12px", opacity: vl.visible ? 1 : 0.45 }}
                      title={vl.visible ? "Ocultar" : "Mostrar"}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateVideoLayer(vl.id, { visible: !vl.visible });
                      }}
                    >
                      👁️
                    </button>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "2px 5px", fontSize: "12px" }}
                      title={vl.locked ? "Desbloquear" : "Bloquear"}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateVideoLayer(vl.id, { locked: !vl.locked });
                      }}
                    >
                      {vl.locked ? "🔒" : "🔓"}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Image Overlay Layers */}
            {composition.image_layers.length > 0 && (
              <>
                <div style={{ fontWeight: 700, color: "var(--text-muted)", fontSize: "12px", marginTop: "4px" }}>
                  LOGOS / OVERLAYS PNG ({composition.image_layers.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                  {composition.image_layers.map((il) => {
                    const isSel = selectedTarget?.kind === "image" && selectedTarget.id === il.id;
                    return (
                      <div
                        key={il.id}
                        onClick={() => onSelectTarget({ kind: "image", id: il.id })}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "6px",
                          padding: "6px 8px",
                          borderRadius: "7px",
                          background: isSel ? "rgba(245, 165, 36, 0.14)" : "rgba(255,255,255,0.03)",
                          border: isSel ? "1px solid var(--accent-amber)" : "1px solid var(--border-color)",
                          cursor: "pointer",
                        }}
                      >
                        <span>🖼️</span>
                        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {il.name}
                        </span>
                        <button
                          type="button"
                          className="tool-action-btn"
                          style={{ padding: "2px 5px", fontSize: "12px", opacity: il.visible ? 1 : 0.45 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateImageLayer(il.id, { visible: !il.visible });
                          }}
                        >
                          👁️
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {/* Text Layers */}
            {composition.text_layers.length > 0 && (
              <>
                <div style={{ fontWeight: 700, color: "var(--text-muted)", fontSize: "12px", marginTop: "4px" }}>
                  TEXTOS ({composition.text_layers.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                  {composition.text_layers.map((tl) => {
                    const isSel = selectedTarget?.kind === "text" && selectedTarget.id === tl.id;
                    return (
                      <div
                        key={tl.id}
                        onClick={() => onSelectTarget({ kind: "text", id: tl.id })}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "6px",
                          padding: "6px 8px",
                          borderRadius: "7px",
                          background: isSel ? "rgba(245, 165, 36, 0.14)" : "rgba(255,255,255,0.03)",
                          border: isSel ? "1px solid var(--accent-amber)" : "1px solid var(--border-color)",
                          cursor: "pointer",
                        }}
                      >
                        <span>🔤</span>
                        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {tl.text || "(Texto vacío)"}
                        </span>
                        <button
                          type="button"
                          className="tool-action-btn"
                          style={{ padding: "2px 5px", fontSize: "12px", opacity: tl.visible ? 1 : 0.45 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateTextLayer(tl.id, { visible: !tl.visible });
                          }}
                        >
                          👁️
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {selectedTarget && selectedTarget.kind !== "background" && (
              <div style={{ display: "flex", gap: "6px", marginTop: "4px" }}>
                <button
                  type="button"
                  className="tool-action-btn"
                  style={{ flex: 1, fontSize: "12px" }}
                  onClick={onDuplicateTarget}
                >
                  📋 Duplicar Seleccionada
                </button>
                <button
                  type="button"
                  className="btn-cancel"
                  style={{ padding: "5px 10px", fontSize: "12px" }}
                  onClick={onDeleteTarget}
                >
                  🗑️ Eliminar
                </button>
              </div>
            )}

            {/* Background as an editable layer when Blur or Image is active */}
            {(composition.background.kind === "blur" || composition.background.kind === "image") && (
              <>
                <div style={{ fontWeight: 700, color: "var(--text-muted)", fontSize: "12px", marginTop: "4px" }}>
                  FONDO MOVIBLE DEL LIENZO
                </div>
                <div
                  onClick={() => onSelectTarget({ kind: "background", id: "canvas_bg" })}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "7px 8px",
                    borderRadius: "7px",
                    background:
                      selectedTarget?.kind === "background"
                        ? "rgba(245, 165, 36, 0.14)"
                        : "rgba(255,255,255,0.03)",
                    border:
                      selectedTarget?.kind === "background"
                        ? "1px solid var(--accent-amber)"
                        : "1px solid var(--border-color)",
                    cursor: "pointer",
                  }}
                >
                  <span>{composition.background.kind === "blur" ? "🌫️" : "🖼️"}</span>
                  <span style={{ flex: 1, fontWeight: 600 }}>
                    Fondo ({composition.background.kind === "blur" ? "Vídeo Blur" : "Imagen"})
                  </span>
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ padding: "2px 6px", fontSize: "12px" }}
                    title={composition.background.bg_locked ? "Desbloquear fondo" : "Bloquear fondo"}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateBackground({ bg_locked: !composition.background.bg_locked });
                    }}
                  >
                    {composition.background.bg_locked ? "🔒" : "🔓"}
                  </button>
                </div>
              </>
            )}

            {/* Quick 1-click layouts */}
            <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "8px", marginTop: "4px" }}>
              <div style={{ fontSize: "12px", color: "var(--text-muted)", fontWeight: 700, marginBottom: "6px" }}>
                ⚡ LAYOUTS RÁPIDOS (editables después):
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px" }}>
                <button type="button" className="tool-action-btn" style={{ fontSize: "12px" }} onClick={() => onApplyLayout("davinci_fit")}>
                  🎬 DaVinci Fit 9:16
                </button>
                <button type="button" className="tool-action-btn" style={{ fontSize: "12px" }} onClick={() => onApplyLayout("split")}>
                  ◫ Split (Cam+Juego)
                </button>
                <button type="button" className="tool-action-btn" style={{ fontSize: "12px" }} onClick={() => onApplyLayout("pip")}>
                  🟢 PiP Flotante
                </button>
                <button type="button" className="tool-action-btn" style={{ fontSize: "12px" }} onClick={() => onApplyLayout("blur")}>
                  🌫️ Blur 9:16
                </button>
              </div>
            </div>
          </>
        )}

        {/* TAB 2: TRANSFORM & SOURCE CROP */}
        {tab === "transform" && (
          <>
            {selectedVideo && (
              <>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    type="text"
                    className="search-input"
                    style={{ flex: 1, padding: "5px 8px", fontSize: "12px" }}
                    value={selectedVideo.name}
                    onChange={(e) => onUpdateVideoLayer(selectedVideo.id, { name: e.target.value })}
                  />
                  <button
                    type="button"
                    className="tool-action-btn purple"
                    style={{ padding: "5px 8px", fontSize: "12px" }}
                    onClick={() => onAutoDetectFace(selectedVideo.id)}
                    title="Enfocar recorte en la cámara/rostro"
                  >
                    ✨ Cara
                  </button>
                </div>

                {/* Source Region Picker Button */}
                <button
                  type="button"
                  className={`tool-action-btn ${sourcePickLayerId === selectedVideo.id ? "active" : ""}`}
                  style={{
                    width: "100%",
                    padding: "7px",
                    fontWeight: 700,
                    background:
                      sourcePickLayerId === selectedVideo.id
                        ? "rgba(245, 165, 36, 0.25)"
                        : "rgba(255,255,255,0.06)",
                    borderColor: "var(--accent-amber)",
                  }}
                  onClick={() => onToggleSourcePick(selectedVideo.id)}
                >
                  {sourcePickLayerId === selectedVideo.id
                    ? "✓ Terminar Recorte en Vídeo Fuente"
                    : "✂️ Elegir Zona en Vídeo Fuente (16:9)"}
                </button>

                {/* Fit / Cover / Center Buttons */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "4px" }}>
                  <button type="button" className="tool-action-btn" style={{ fontSize: "12px", padding: "4px" }} onClick={() => fitSelectedVideo("contain")}>
                    ⛶ Encajar
                  </button>
                  <button type="button" className="tool-action-btn" style={{ fontSize: "12px", padding: "4px" }} onClick={() => fitSelectedVideo("cover")}>
                    ⤢ Rellenar
                  </button>
                  <button type="button" className="tool-action-btn" style={{ fontSize: "12px", padding: "4px" }} onClick={() => onUpdateVideoLayer(selectedVideo.id, { x: 0.5 })}>
                    ↔ Centrar X
                  </button>
                  <button type="button" className="tool-action-btn" style={{ fontSize: "12px", padding: "4px" }} onClick={() => onUpdateVideoLayer(selectedVideo.id, { y: 0.5 })}>
                    ↕ Centrar Y
                  </button>
                </div>

                {/* Transform Sliders */}
                <label style={{ color: "var(--text-muted)" }}>
                  Escala / Zoom ({Math.round(selectedVideo.width_pct * 100)}% del ancho):
                  <input
                    type="range"
                    min="12"
                    max="400"
                    value={Math.round(selectedVideo.width_pct * 100)}
                    onChange={(e) =>
                      onUpdateVideoLayer(selectedVideo.id, {
                        width_pct: (parseInt(e.target.value) || 100) / 100,
                      })
                    }
                    style={{ width: "100%" }}
                  />
                </label>

                <div style={{ display: "flex", gap: "8px" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Pos X ({Math.round(selectedVideo.x * 100)}%):
                    <input
                      type="range"
                      min="-30"
                      max="130"
                      value={Math.round(selectedVideo.x * 100)}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { x: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Pos Y ({Math.round(selectedVideo.y * 100)}%):
                    <input
                      type="range"
                      min="-30"
                      max="130"
                      value={Math.round(selectedVideo.y * 100)}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { y: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>

                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Rotación ({selectedVideo.rotation}°):
                    <input
                      type="range"
                      min="-180"
                      max="180"
                      value={selectedVideo.rotation}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { rotation: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedVideo.flip_h ? "active" : ""}`}
                    style={{ padding: "4px 8px", fontSize: "12px" }}
                    onClick={() => onUpdateVideoLayer(selectedVideo.id, { flip_h: !selectedVideo.flip_h })}
                  >
                    ⇆ Espejo H
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedVideo.flip_v ? "active" : ""}`}
                    style={{ padding: "4px 8px", fontSize: "12px" }}
                    onClick={() => onUpdateVideoLayer(selectedVideo.id, { flip_v: !selectedVideo.flip_v })}
                  >
                    ⇅ V
                  </button>
                </div>

                {/* DaVinci Source Crop Sliders */}
                <div style={{ background: "rgba(255,255,255,0.03)", padding: "8px", borderRadius: "8px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "4px" }}>
                    <span style={{ fontWeight: 700, fontSize: "12px", color: "var(--accent-amber)" }}>
                      ✂️ Recorte DaVinci (Fuente sin estirar)
                    </span>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "1px 6px", fontSize: "12px" }}
                      onClick={() =>
                        onUpdateVideoLayer(selectedVideo.id, {
                          source_crop: { left: 0, right: 0, top: 0, bottom: 0 },
                        })
                      }
                    >
                      Limpiar
                    </button>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                    {(["left", "right", "top", "bottom"] as const).map((side) => {
                      const label =
                        side === "left"
                          ? "Izquierda"
                          : side === "right"
                          ? "Derecha"
                          : side === "top"
                          ? "Arriba"
                          : "Abajo";
                      const val = selectedVideo.source_crop[side];
                      const maxLimit =
                        side === "left"
                          ? Math.round((0.9 - selectedVideo.source_crop.right) * 100)
                          : side === "right"
                          ? Math.round((0.9 - selectedVideo.source_crop.left) * 100)
                          : side === "top"
                          ? Math.round((0.9 - selectedVideo.source_crop.bottom) * 100)
                          : Math.round((0.9 - selectedVideo.source_crop.top) * 100);
                      return (
                        <label key={side} style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                          {label} ({Math.round(val * 100)}%):
                          <input
                            type="range"
                            min="0"
                            max={Math.max(0, maxLimit)}
                            value={Math.round(val * 100)}
                            onChange={(e) =>
                              onUpdateVideoLayer(selectedVideo.id, {
                                source_crop: {
                                  ...selectedVideo.source_crop,
                                  [side]: (parseInt(e.target.value) || 0) / 100,
                                },
                              })
                            }
                            style={{ width: "100%" }}
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Start -> End Keyframe Animation */}
                <div style={{ background: "rgba(255,255,255,0.03)", padding: "8px", borderRadius: "8px" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 700, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={selectedVideo.animate_enabled}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { animate_enabled: e.target.checked })
                      }
                    />
                    <span>🎬 Zoom / Paneo Suave (Inicio → Fin)</span>
                  </label>
                  {selectedVideo.animate_enabled && (
                    <div style={{ marginTop: "6px", display: "flex", flexDirection: "column", gap: "6px" }}>
                      <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                        Escala Final ({Math.round(selectedVideo.end_width_pct * 100)}%):
                        <input
                          type="range"
                          min="15"
                          max="400"
                          value={Math.round(selectedVideo.end_width_pct * 100)}
                          onChange={(e) =>
                            onUpdateVideoLayer(selectedVideo.id, {
                              end_width_pct: (parseInt(e.target.value) || 100) / 100,
                            })
                          }
                          style={{ width: "100%" }}
                        />
                      </label>
                      <div style={{ display: "flex", gap: "8px" }}>
                        <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                          Fin X ({Math.round(selectedVideo.end_x * 100)}%):
                          <input
                            type="range"
                            min="-20"
                            max="120"
                            value={Math.round(selectedVideo.end_x * 100)}
                            onChange={(e) =>
                              onUpdateVideoLayer(selectedVideo.id, {
                                end_x: parseInt(e.target.value) / 100,
                              })
                            }
                            style={{ width: "100%" }}
                          />
                        </label>
                        <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                          Fin Y ({Math.round(selectedVideo.end_y * 100)}%):
                          <input
                            type="range"
                            min="-20"
                            max="120"
                            value={Math.round(selectedVideo.end_y * 100)}
                            onChange={(e) =>
                              onUpdateVideoLayer(selectedVideo.id, {
                                end_y: parseInt(e.target.value) / 100,
                              })
                            }
                            style={{ width: "100%" }}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {selectedImage && (
              <>
                <div style={{ fontWeight: 700, color: "var(--accent-amber)" }}>🖼️ Overlay: {selectedImage.name}</div>
                <label style={{ color: "var(--text-muted)" }}>
                  Tamaño ({Math.round(selectedImage.width_pct * 100)}%):
                  <input
                    type="range"
                    min="5"
                    max="150"
                    value={Math.round(selectedImage.width_pct * 100)}
                    onChange={(e) =>
                      onUpdateImageLayer(selectedImage.id, { width_pct: parseInt(e.target.value) / 100 })
                    }
                    style={{ width: "100%" }}
                  />
                </label>
                <div style={{ display: "flex", gap: "8px" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Opacidad ({Math.round(selectedImage.opacity * 100)}%):
                    <input
                      type="range"
                      min="10"
                      max="100"
                      value={Math.round(selectedImage.opacity * 100)}
                      onChange={(e) =>
                        onUpdateImageLayer(selectedImage.id, { opacity: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Rotación ({selectedImage.rotation}°):
                    <input
                      type="range"
                      min="-180"
                      max="180"
                      value={selectedImage.rotation}
                      onChange={(e) =>
                        onUpdateImageLayer(selectedImage.id, { rotation: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Aparece (s):
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      className="search-input"
                      style={{ width: "100%", padding: "4px 6px", fontSize: "12px" }}
                      placeholder="Inicio"
                      value={selectedImage.start_time ?? ""}
                      onChange={(e) =>
                        onUpdateImageLayer(selectedImage.id, {
                          start_time: e.target.value === "" ? null : parseFloat(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Ocultar (s):
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      className="search-input"
                      style={{ width: "100%", padding: "4px 6px", fontSize: "12px" }}
                      placeholder="Fin"
                      value={selectedImage.end_time ?? ""}
                      onChange={(e) =>
                        onUpdateImageLayer(selectedImage.id, {
                          end_time: e.target.value === "" ? null : parseFloat(e.target.value),
                        })
                      }
                    />
                  </label>
                </div>
              </>
            )}

            {selectedText && (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontWeight: 700, color: "var(--accent-amber)" }}>🔤 Texto Seleccionado</span>
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ padding: "3px 8px", fontSize: "12px", borderColor: "var(--accent-amber)" }}
                    onClick={() => setTab("text_ai")}
                  >
                    🎨 Estilos TikTok/CapCut →
                  </button>
                </div>
                <textarea
                  rows={2}
                  className="search-input"
                  style={{ width: "100%", padding: "6px", resize: "vertical", fontFamily: "inherit" }}
                  value={selectedText.text}
                  onChange={(e) => onUpdateTextLayer(selectedText.id, { text: e.target.value })}
                />
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px" }}>
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ fontSize: "12px", padding: "4px" }}
                    onClick={() => onUpdateTextLayer(selectedText.id, { x: 0.5 })}
                  >
                    ↔ Centrar X
                  </button>
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ fontSize: "12px", padding: "4px" }}
                    onClick={() => onUpdateTextLayer(selectedText.id, { y: 0.5 })}
                  >
                    ↕ Centrar Y
                  </button>
                </div>
                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <div style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)", minWidth: 0 }}>
                    <div style={{ marginBottom: "2px" }}>Fuente:</div>
                    <FontPicker
                      value={selectedText.font_family}
                      onChange={(font) => onUpdateTextLayer(selectedText.id, { font_family: font })}
                    />
                  </div>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Tamaño ({selectedText.font_size}px):
                    <input
                      type="range"
                      min="14"
                      max="150"
                      value={selectedText.font_size}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { font_size: parseInt(e.target.value) || 36 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>
                <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  Rotación ({selectedText.rotation}°):
                  <input
                    type="range"
                    min="-45"
                    max="45"
                    value={selectedText.rotation}
                    onChange={(e) =>
                      onUpdateTextLayer(selectedText.id, { rotation: parseInt(e.target.value) || 0 })
                    }
                    style={{ width: "100%" }}
                  />
                </label>
              </>
            )}

            {selectedTarget?.kind === "background" &&
              (composition.background.kind === "blur" || composition.background.kind === "image") && (() => {
                const bg = composition.background;
                const isBlur = bg.kind === "blur";
                const zoomVal = isBlur ? bg.blur_zoom || 1.25 : bg.image_zoom ?? 1.0;
                const srcCrop = bg.source_crop || { left: 0, right: 0, top: 0, bottom: 0 };
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                      <strong style={{ color: "var(--accent-amber)", fontSize: "12px" }}>
                        {isBlur ? "🌫️ Fondo Vídeo Blur" : "🖼️ Fondo Imagen"}
                      </strong>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ padding: "3px 8px", fontSize: "12px" }}
                        onClick={() => onUpdateBackground({ bg_locked: !bg.bg_locked })}
                      >
                        {bg.bg_locked ? "🔒 Bloqueado" : "🔓 Libre"}
                      </button>
                    </div>

                    {isBlur && (
                      <button
                        type="button"
                        className={`tool-action-btn ${sourcePickLayerId === "__bg__" ? "active" : ""}`}
                        style={{
                          width: "100%",
                          padding: "7px",
                          fontWeight: 700,
                          background:
                            sourcePickLayerId === "__bg__"
                              ? "rgba(245, 165, 36, 0.25)"
                              : "rgba(255,255,255,0.06)",
                          borderColor: "var(--accent-amber)",
                        }}
                        onClick={() => onToggleSourcePick("__bg__")}
                      >
                        {sourcePickLayerId === "__bg__"
                          ? "✓ Terminar Recorte del Fondo"
                          : "✂️ Elegir Parte del Vídeo para el Fondo"}
                      </button>
                    )}

                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "4px" }}>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ fontSize: "12px", padding: "4px" }}
                        onClick={() =>
                          onUpdateBackground(
                            isBlur ? { bg_x: 0.5, bg_y: 0.5, blur_zoom: 1.0 } : { bg_x: 0.5, bg_y: 0.5, image_zoom: 1.0 }
                          )
                        }
                      >
                        ⤢ Llenar
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ fontSize: "12px", padding: "4px" }}
                        onClick={() => onUpdateBackground({ bg_x: 0.5 })}
                      >
                        ↔ Centrar X
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ fontSize: "12px", padding: "4px" }}
                        onClick={() => onUpdateBackground({ bg_y: 0.5 })}
                      >
                        ↕ Centrar Y
                      </button>
                      <button
                        type="button"
                        className="tool-action-btn"
                        style={{ fontSize: "12px", padding: "4px" }}
                        onClick={() =>
                          onUpdateBackground(
                            isBlur
                              ? { bg_x: 0.5, bg_y: 0.5, blur_zoom: 1.25, bg_flip_h: false, bg_flip_v: false, bg_rotation: 0 }
                              : { bg_x: 0.5, bg_y: 0.5, image_zoom: 1.0, bg_flip_h: false, bg_flip_v: false, bg_rotation: 0 }
                          )
                        }
                      >
                        ↺ Reset
                      </button>
                    </div>

                    <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                      <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                        Rotación ({Math.round(bg.bg_rotation || 0)}°):
                        <input
                          type="range"
                          min="-180"
                          max="180"
                          value={Math.round(bg.bg_rotation || 0)}
                          onChange={(e) =>
                            onUpdateBackground({ bg_rotation: parseInt(e.target.value) || 0 })
                          }
                          style={{ width: "100%" }}
                        />
                      </label>
                      <button
                        type="button"
                        className={`tool-action-btn ${bg.bg_flip_h ? "active" : ""}`}
                        style={{ padding: "4px 8px", fontSize: "12px" }}
                        onClick={() => onUpdateBackground({ bg_flip_h: !bg.bg_flip_h })}
                        title="Invertir fondo horizontalmente"
                      >
                        🪞 Espejo H
                      </button>
                      <button
                        type="button"
                        className={`tool-action-btn ${bg.bg_flip_v ? "active" : ""}`}
                        style={{ padding: "4px 8px", fontSize: "12px" }}
                        onClick={() => onUpdateBackground({ bg_flip_v: !bg.bg_flip_v })}
                        title="Invertir fondo verticalmente"
                      >
                        ⇅ V
                      </button>
                    </div>

                    <label style={{ color: "var(--text-muted)", fontSize: "12px" }}>
                      Zoom Fondo ({zoomVal.toFixed(2)}x):
                      <input
                        type="range"
                        min="25"
                        max="350"
                        value={Math.round(zoomVal * 100)}
                        onChange={(e) => {
                          const z = (parseInt(e.target.value) || 100) / 100;
                          onUpdateBackground(isBlur ? { blur_zoom: z } : { image_zoom: z });
                        }}
                        style={{ width: "100%" }}
                      />
                    </label>

                    <div style={{ display: "flex", gap: "8px" }}>
                      <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                        Pos X ({Math.round((bg.bg_x ?? 0.5) * 100)}%):
                        <input
                          type="range"
                          min="-30"
                          max="130"
                          value={Math.round((bg.bg_x ?? 0.5) * 100)}
                          onChange={(e) =>
                            onUpdateBackground({ bg_x: parseInt(e.target.value) / 100 })
                          }
                          style={{ width: "100%" }}
                        />
                      </label>
                      <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                        Pos Y ({Math.round((bg.bg_y ?? 0.5) * 100)}%):
                        <input
                          type="range"
                          min="-30"
                          max="130"
                          value={Math.round((bg.bg_y ?? 0.5) * 100)}
                          onChange={(e) =>
                            onUpdateBackground({ bg_y: parseInt(e.target.value) / 100 })
                          }
                          style={{ width: "100%" }}
                        />
                      </label>
                    </div>

                    {isBlur && (
                      <div style={{ background: "rgba(255,255,255,0.03)", padding: "8px", borderRadius: "8px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "4px" }}>
                          <span style={{ fontWeight: 700, fontSize: "12px", color: "var(--accent-amber)" }}>
                            ✂️ Recorte Fuente del Fondo
                          </span>
                          <button
                            type="button"
                            className="tool-action-btn"
                            style={{ padding: "1px 6px", fontSize: "12px" }}
                            onClick={() =>
                              onUpdateBackground({
                                source_crop: { left: 0, right: 0, top: 0, bottom: 0 },
                              })
                            }
                          >
                            Limpiar
                          </button>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          {(["left", "right", "top", "bottom"] as const).map((side) => {
                            const label =
                              side === "left"
                                ? "Izq"
                                : side === "right"
                                ? "Der"
                                : side === "top"
                                ? "Arriba"
                                : "Abajo";
                            return (
                              <label key={side} style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                                {label}: {Math.round(srcCrop[side] * 100)}%
                                <input
                                  type="range"
                                  min="0"
                                  max="85"
                                  value={Math.round(srcCrop[side] * 100)}
                                  onChange={(e) =>
                                    onUpdateBackground({
                                      source_crop: {
                                        ...srcCrop,
                                        [side]: parseInt(e.target.value) / 100,
                                      },
                                    })
                                  }
                                  style={{ width: "100%" }}
                                />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

            {!selectedTarget && (
              <div style={{ padding: "18px", textAlign: "center", color: "var(--text-muted)" }}>
                Haz clic en una capa del lienzo o en la pestaña <strong>Capas</strong> para ajustarla.
              </div>
            )}
          </>
        )}

        {/* TAB 3: BACKGROUND & EFFECTS */}
        {tab === "bg_fx" && (
          <>
            <div style={{ fontWeight: 700, color: "var(--accent-amber)", fontSize: "12px" }}>
              🖼️ FONDO DEL LIENZO
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "4px" }}>
              {(
                [
                  { id: "black", label: "Negro" },
                  { id: "color", label: "Color" },
                  { id: "gradient", label: "Degrad." },
                  { id: "blur", label: "Blur" },
                  { id: "image", label: "Imagen" },
                ] as { id: StudioBackgroundKind; label: string }[]
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={`tool-action-btn ${composition.background.kind === b.id ? "active" : ""}`}
                  style={{ padding: "5px 2px", fontSize: "12px", fontWeight: 700 }}
                  onClick={() => onUpdateBackground({ kind: b.id })}
                >
                  {b.label}
                </button>
              ))}
            </div>

            {composition.background.kind === "color" && (
              <label style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span>Color de Fondo:</span>
                <input
                  type="color"
                  value={composition.background.color}
                  onChange={(e) => onUpdateBackground({ color: e.target.value })}
                  style={{ width: "44px", height: "26px", border: "none", cursor: "pointer" }}
                />
              </label>
            )}

            {composition.background.kind === "gradient" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <div style={{ display: "flex", gap: "10px" }}>
                  <label style={{ flex: 1 }}>
                    Color 1:
                    <input
                      type="color"
                      value={composition.background.gradient_color_1}
                      onChange={(e) => onUpdateBackground({ gradient_color_1: e.target.value })}
                      style={{ width: "100%", height: "24px", border: "none" }}
                    />
                  </label>
                  <label style={{ flex: 1 }}>
                    Color 2:
                    <input
                      type="color"
                      value={composition.background.gradient_color_2}
                      onChange={(e) => onUpdateBackground({ gradient_color_2: e.target.value })}
                      style={{ width: "100%", height: "24px", border: "none" }}
                    />
                  </label>
                </div>
                <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  Ángulo ({composition.background.gradient_angle}°):
                  <input
                    type="range"
                    min="0"
                    max="360"
                    value={composition.background.gradient_angle}
                    onChange={(e) =>
                      onUpdateBackground({ gradient_angle: parseInt(e.target.value) || 0 })
                    }
                    style={{ width: "100%" }}
                  />
                </label>
              </div>
            )}

            {composition.background.kind === "blur" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button
                    type="button"
                    className={`tool-action-btn ${sourcePickLayerId === "__bg__" ? "active" : ""}`}
                    style={{
                      flex: 1,
                      padding: "6px",
                      fontSize: "12px",
                      fontWeight: 700,
                      borderColor: "var(--accent-amber)",
                    }}
                    onClick={() => onToggleSourcePick("__bg__")}
                  >
                    {sourcePickLayerId === "__bg__"
                      ? "✓ Listo (Recorte)"
                      : "✂️ Elegir Parte del Vídeo"}
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedTarget?.kind === "background" ? "active" : ""}`}
                    style={{ padding: "6px 8px", fontSize: "12px" }}
                    onClick={() => onSelectTarget({ kind: "background", id: "canvas_bg" })}
                    title="Selecciona el fondo para moverlo y escalarlo con el ratón igual que las cámaras"
                  >
                    🎯 Mover en Lienzo
                  </button>
                </div>
                <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  Desenfoque ({composition.background.blur_intensity}):
                  <input
                    type="range"
                    min="4"
                    max="55"
                    value={composition.background.blur_intensity}
                    onChange={(e) =>
                      onUpdateBackground({ blur_intensity: parseInt(e.target.value) || 25 })
                    }
                    style={{ width: "100%" }}
                  />
                </label>
                <div style={{ display: "flex", gap: "8px" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Oscurecer ({composition.background.blur_dimming}%):
                    <input
                      type="range"
                      min="0"
                      max="85"
                      value={composition.background.blur_dimming}
                      onChange={(e) =>
                        onUpdateBackground({ blur_dimming: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Zoom ({composition.background.blur_zoom.toFixed(2)}x):
                    <input
                      type="range"
                      min="25"
                      max="350"
                      value={Math.round(composition.background.blur_zoom * 100)}
                      onChange={(e) =>
                        onUpdateBackground({ blur_zoom: (parseInt(e.target.value) || 120) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>
                <div style={{ display: "flex", gap: "8px", alignItems: "flex-end" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Pos X ({Math.round((composition.background.bg_x ?? 0.5) * 100)}%):
                    <input
                      type="range"
                      min="-30"
                      max="130"
                      value={Math.round((composition.background.bg_x ?? 0.5) * 100)}
                      onChange={(e) =>
                        onUpdateBackground({ bg_x: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Pos Y ({Math.round((composition.background.bg_y ?? 0.5) * 100)}%):
                    <input
                      type="range"
                      min="-30"
                      max="130"
                      value={Math.round((composition.background.bg_y ?? 0.5) * 100)}
                      onChange={(e) =>
                        onUpdateBackground({ bg_y: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ padding: "4px 6px", fontSize: "12px" }}
                    onClick={() =>
                      onUpdateBackground({
                        bg_x: 0.5,
                        bg_y: 0.5,
                        blur_zoom: 1.0,
                        bg_flip_h: false,
                        bg_flip_v: false,
                        bg_rotation: 0,
                        source_crop: { left: 0, right: 0, top: 0, bottom: 0 },
                      })
                    }
                    title="Centrar, llenar lienzo y quitar recorte"
                  >
                    ↺
                  </button>
                </div>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ padding: "3px 6px", fontSize: "12px" }}
                    onClick={() => onUpdateBackground({ bg_x: 0.5, bg_y: 0.5, blur_zoom: 1.0 })}
                  >
                    ⤢ Llenar
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${composition.background.bg_flip_h ? "active" : ""}`}
                    style={{ padding: "3px 6px", fontSize: "12px" }}
                    onClick={() =>
                      onUpdateBackground({ bg_flip_h: !composition.background.bg_flip_h })
                    }
                    title="Espejo horizontal"
                  >
                    🪞 H
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${composition.background.bg_flip_v ? "active" : ""}`}
                    style={{ padding: "3px 6px", fontSize: "12px" }}
                    onClick={() =>
                      onUpdateBackground({ bg_flip_v: !composition.background.bg_flip_v })
                    }
                    title="Espejo vertical"
                  >
                    ⇅ V
                  </button>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Rot ({Math.round(composition.background.bg_rotation || 0)}°):
                    <input
                      type="range"
                      min="-180"
                      max="180"
                      value={Math.round(composition.background.bg_rotation || 0)}
                      onChange={(e) =>
                        onUpdateBackground({ bg_rotation: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>
              </div>
            )}

            {composition.background.kind === "image" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button type="button" className="btn-thumb-save" style={{ flex: 1, padding: "6px" }} onClick={onPickBgImage}>
                    📁 Elegir Imagen de Fondo...
                  </button>
                  <select
                    className="platform-select"
                    style={{ padding: "4px 6px", fontSize: "12px" }}
                    value={composition.background.image_fit}
                    onChange={(e) => onUpdateBackground({ image_fit: e.target.value as "cover" | "contain" })}
                  >
                    <option value="cover">Rellenar</option>
                    <option value="contain">Encajar</option>
                  </select>
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedTarget?.kind === "background" ? "active" : ""}`}
                    style={{ padding: "4px 7px", fontSize: "12px" }}
                    onClick={() => onSelectTarget({ kind: "background", id: "canvas_bg" })}
                    title="Mover/escalar imagen de fondo en el lienzo"
                  >
                    🎯
                  </button>
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Blur ({composition.background.image_blur}):
                    <input
                      type="range"
                      min="0"
                      max="40"
                      value={composition.background.image_blur}
                      onChange={(e) => onUpdateBackground({ image_blur: parseInt(e.target.value) || 0 })}
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Oscurecer ({composition.background.image_dimming}%):
                    <input
                      type="range"
                      min="0"
                      max="85"
                      value={composition.background.image_dimming}
                      onChange={(e) => onUpdateBackground({ image_dimming: parseInt(e.target.value) || 0 })}
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>
                <div style={{ display: "flex", gap: "8px", alignItems: "flex-end" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Zoom ({(composition.background.image_zoom ?? 1).toFixed(2)}x):
                    <input
                      type="range"
                      min="25"
                      max="350"
                      value={Math.round((composition.background.image_zoom ?? 1) * 100)}
                      onChange={(e) =>
                        onUpdateBackground({ image_zoom: (parseInt(e.target.value) || 100) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Pos X ({Math.round((composition.background.bg_x ?? 0.5) * 100)}%):
                    <input
                      type="range"
                      min="-30"
                      max="130"
                      value={Math.round((composition.background.bg_x ?? 0.5) * 100)}
                      onChange={(e) => onUpdateBackground({ bg_x: parseInt(e.target.value) / 100 })}
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Pos Y ({Math.round((composition.background.bg_y ?? 0.5) * 100)}%):
                    <input
                      type="range"
                      min="-30"
                      max="130"
                      value={Math.round((composition.background.bg_y ?? 0.5) * 100)}
                      onChange={(e) => onUpdateBackground({ bg_y: parseInt(e.target.value) / 100 })}
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <button
                    type="button"
                    className="tool-action-btn"
                    style={{ padding: "3px 6px", fontSize: "12px" }}
                    onClick={() => onUpdateBackground({ bg_x: 0.5, bg_y: 0.5, image_zoom: 1.0 })}
                  >
                    ⤢ Llenar
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${composition.background.bg_flip_h ? "active" : ""}`}
                    style={{ padding: "3px 6px", fontSize: "12px" }}
                    onClick={() =>
                      onUpdateBackground({ bg_flip_h: !composition.background.bg_flip_h })
                    }
                  >
                    🪞 H
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${composition.background.bg_flip_v ? "active" : ""}`}
                    style={{ padding: "3px 6px", fontSize: "12px" }}
                    onClick={() =>
                      onUpdateBackground({ bg_flip_v: !composition.background.bg_flip_v })
                    }
                  >
                    ⇅ V
                  </button>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Rot ({Math.round(composition.background.bg_rotation || 0)}°):
                    <input
                      type="range"
                      min="-180"
                      max="180"
                      value={Math.round(composition.background.bg_rotation || 0)}
                      onChange={(e) =>
                        onUpdateBackground({ bg_rotation: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>
              </div>
            )}

            {/* Effects for selected video layer */}
            {selectedVideo && (
              <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "8px", display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ fontWeight: 700, color: "var(--accent-amber)", fontSize: "12px" }}>
                  ✨ EFECTOS DE CAPA: {selectedVideo.name}
                </div>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedVideo.mask_shape === "rect" ? "active" : ""}`}
                    style={{ flex: 1, padding: "4px", fontSize: "12px" }}
                    onClick={() => onUpdateVideoLayer(selectedVideo.id, { mask_shape: "rect" })}
                  >
                    ⬛ Rectangular
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedVideo.mask_shape === "circle" ? "active" : ""}`}
                    style={{ flex: 1, padding: "4px", fontSize: "12px" }}
                    onClick={() => onUpdateVideoLayer(selectedVideo.id, { mask_shape: "circle" })}
                  >
                    🟢 Circular
                  </button>
                </div>

                <div style={{ display: "flex", gap: "8px" }}>
                  {selectedVideo.mask_shape === "rect" && (
                    <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                      Esquinas ({selectedVideo.border_radius}px):
                      <input
                        type="range"
                        min="0"
                        max="80"
                        value={selectedVideo.border_radius}
                        onChange={(e) =>
                          onUpdateVideoLayer(selectedVideo.id, { border_radius: parseInt(e.target.value) || 0 })
                        }
                        style={{ width: "100%" }}
                      />
                    </label>
                  )}
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Opacidad ({Math.round(selectedVideo.opacity * 100)}%):
                    <input
                      type="range"
                      min="10"
                      max="100"
                      value={Math.round(selectedVideo.opacity * 100)}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { opacity: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>

                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Borde ({selectedVideo.border_width}px):
                    <input
                      type="range"
                      min="0"
                      max="20"
                      value={selectedVideo.border_width}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { border_width: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <input
                    type="color"
                    value={selectedVideo.border_color}
                    onChange={(e) => onUpdateVideoLayer(selectedVideo.id, { border_color: e.target.value })}
                    style={{ width: "30px", height: "24px", border: "none", cursor: "pointer" }}
                  />
                  <label style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "12px", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={selectedVideo.shadow}
                      onChange={(e) => onUpdateVideoLayer(selectedVideo.id, { shadow: e.target.checked })}
                    />
                    Sombra
                  </label>
                </div>

                {/* Color DaVinci */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Brillo ({Math.round(selectedVideo.brightness * 100)}%):
                    <input
                      type="range"
                      min="-40"
                      max="40"
                      value={Math.round(selectedVideo.brightness * 100)}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { brightness: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Contraste ({selectedVideo.contrast.toFixed(2)}):
                    <input
                      type="range"
                      min="50"
                      max="180"
                      value={Math.round(selectedVideo.contrast * 100)}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { contrast: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Saturación ({selectedVideo.saturation.toFixed(2)}):
                    <input
                      type="range"
                      min="0"
                      max="220"
                      value={Math.round(selectedVideo.saturation * 100)}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { saturation: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Nitidez ({selectedVideo.sharpness.toFixed(1)}):
                    <input
                      type="range"
                      min="0"
                      max="20"
                      value={Math.round(selectedVideo.sharpness * 10)}
                      onChange={(e) =>
                        onUpdateVideoLayer(selectedVideo.id, { sharpness: parseInt(e.target.value) / 10 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>

                <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={selectedVideo.vignette}
                    onChange={(e) => onUpdateVideoLayer(selectedVideo.id, { vignette: e.target.checked })}
                  />
                  <span>Efecto Viñeta Cinemática</span>
                </label>
              </div>
            )}
          </>
        )}

        {/* TAB 4: TEXT LAYERS & AI SUBTITLES */}
        {tab === "text_ai" && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontWeight: 700, color: "var(--accent-amber)" }}>🔤 Textos en Lienzo</span>
              <button type="button" className="tool-action-btn" style={{ padding: "3px 8px", fontSize: "12px" }} onClick={onAddTextLayer}>
                + Añadir Texto
              </button>
            </div>

            {selectedText ? (
              <div style={{ background: "rgba(255,255,255,0.03)", padding: "8px", borderRadius: "8px", display: "flex", flexDirection: "column", gap: "8px" }}>
                {/* Multiline text input */}
                <textarea
                  rows={2}
                  className="search-input"
                  style={{ width: "100%", padding: "6px", resize: "vertical", fontFamily: "inherit", fontSize: "12px" }}
                  placeholder="Escribe aquí (usa Enter para multilínea)..."
                  value={selectedText.text}
                  onChange={(e) => onUpdateTextLayer(selectedText.id, { text: e.target.value })}
                />

                {/* 1A: One-Click CapCut / TikTok Style Presets */}
                <div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)", fontWeight: 700, marginBottom: "4px" }}>
                    ✨ Estilos Rápidos (TikTok / CapCut):
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "4px" }}>
                    {STUDIO_TEXT_STYLE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="tool-action-btn"
                        style={{
                          padding: "4px 2px",
                          fontSize: "9.5px",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: "2px",
                        }}
                        onClick={() => onUpdateTextLayer(selectedText.id, preset.patch)}
                        title={preset.name}
                      >
                        <span
                          style={{
                            display: "inline-block",
                            padding: "1px 6px",
                            borderRadius: "4px",
                            fontWeight: 800,
                            fontSize: "12px",
                            background:
                              preset.patch.box_style === "none"
                                ? "rgba(255,255,255,0.08)"
                                : preset.badgeColor,
                            color:
                              preset.patch.box_style === "none"
                                ? preset.badgeColor
                                : preset.patch.color || "#000",
                            border:
                              preset.patch.glow_enabled
                                ? `1px solid ${preset.badgeColor}`
                                : "1px solid rgba(255,255,255,0.18)",
                          }}
                        >
                          {preset.previewText}
                        </span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>
                          {preset.name.split(" ")[0]}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Font + B/I/AA + Alignment */}
                <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                  <FontPicker
                    value={selectedText.font_family}
                    onChange={(font) => onUpdateTextLayer(selectedText.id, { font_family: font })}
                  />
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedText.bold ? "active" : ""}`}
                    style={{ padding: "4px 7px", fontSize: "12px", fontWeight: 800 }}
                    onClick={() => onUpdateTextLayer(selectedText.id, { bold: !selectedText.bold })}
                    title="Negrita"
                  >
                    B
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedText.italic ? "active" : ""}`}
                    style={{ padding: "4px 7px", fontSize: "12px", fontStyle: "italic" }}
                    onClick={() => onUpdateTextLayer(selectedText.id, { italic: !selectedText.italic })}
                    title="Cursiva"
                  >
                    I
                  </button>
                  <button
                    type="button"
                    className={`tool-action-btn ${selectedText.uppercase ? "active" : ""}`}
                    style={{ padding: "4px 6px", fontSize: "12px", fontWeight: 700 }}
                    onClick={() => onUpdateTextLayer(selectedText.id, { uppercase: !selectedText.uppercase })}
                    title="Convertir a MAYÚSCULAS"
                  >
                    AA
                  </button>
                </div>

                {/* Alignment + Box Shape Mode */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "4px" }}>
                  {(
                    [
                      { id: "none", label: "Sin Caja" },
                      { id: "tiktok_pill", label: "TikTok Pill" },
                      { id: "full_box", label: "Caja Full" },
                      { id: "tag", label: "Etiqueta" },
                    ] as const
                  ).map((bs) => {
                    const active =
                      (selectedText.box_style ?? (selectedText.bg_opacity > 0.01 ? "full_box" : "none")) ===
                      bs.id;
                    return (
                      <button
                        key={bs.id}
                        type="button"
                        className={`tool-action-btn ${active ? "active" : ""}`}
                        style={{ padding: "4px 2px", fontSize: "12px", fontWeight: 700 }}
                        onClick={() =>
                          onUpdateTextLayer(selectedText.id, {
                            box_style: bs.id,
                            bg_opacity:
                              bs.id === "none" ? 0 : Math.max(0.9, selectedText.bg_opacity || 0.95),
                          })
                        }
                      >
                        {bs.label}
                      </button>
                    );
                  })}
                </div>

                {/* Quick color palettes + individual pickers */}
                <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Paletas:</span>
                  {QUICK_TEXT_PALETTES.map((pal) => (
                    <button
                      key={pal.name}
                      type="button"
                      title={pal.name}
                      onClick={() =>
                        onUpdateTextLayer(selectedText.id, {
                          color: pal.text,
                          bg_color: pal.bg,
                          border_color: pal.border,
                          bg_opacity:
                            (selectedText.box_style ?? "tiktok_pill") === "none"
                              ? selectedText.bg_opacity
                              : Math.max(0.92, selectedText.bg_opacity || 0.95),
                        })
                      }
                      style={{
                        width: "20px",
                        height: "20px",
                        borderRadius: "50%",
                        border: "1.5px solid rgba(255,255,255,0.35)",
                        background: `linear-gradient(135deg, ${pal.bg} 55%, ${pal.text} 55%)`,
                        cursor: "pointer",
                        padding: 0,
                      }}
                    />
                  ))}
                  <div style={{ marginLeft: "auto", display: "flex", gap: "3px" }}>
                    {(["left", "center", "right"] as const).map((al) => (
                      <button
                        key={al}
                        type="button"
                        className={`tool-action-btn ${(selectedText.align || "center") === al ? "active" : ""}`}
                        style={{ padding: "2px 6px", fontSize: "12px" }}
                        onClick={() => onUpdateTextLayer(selectedText.id, { align: al })}
                        title={`Alinear ${al}`}
                      >
                        {al === "left" ? "⫷" : al === "center" ? "☰" : "⫸"}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "5px" }}>
                  <label style={{ fontSize: "12px" }}>
                    Texto
                    <input
                      type="color"
                      value={selectedText.color}
                      onFocus={() => setActiveTextColorField("color")}
                      onChange={(e) => {
                        setActiveTextColorField("color");
                        onUpdateTextLayer(selectedText.id, { color: e.target.value });
                      }}
                      style={{ width: "100%", height: "22px", border: "none", cursor: "pointer" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px" }}>
                    Caja
                    <input
                      type="color"
                      value={selectedText.bg_color}
                      onFocus={() => setActiveTextColorField("bg_color")}
                      onChange={(e) => {
                        setActiveTextColorField("bg_color");
                        onUpdateTextLayer(selectedText.id, { bg_color: e.target.value });
                      }}
                      style={{ width: "100%", height: "22px", border: "none", cursor: "pointer" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px" }}>
                    Borde
                    <input
                      type="color"
                      value={selectedText.border_color}
                      onFocus={() => setActiveTextColorField("border_color")}
                      onChange={(e) => {
                        setActiveTextColorField("border_color");
                        onUpdateTextLayer(selectedText.id, { border_color: e.target.value });
                      }}
                      style={{ width: "100%", height: "22px", border: "none", cursor: "pointer" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px" }}>
                    Neón
                    <input
                      type="color"
                      value={selectedText.glow_color || "#06b6d4"}
                      onFocus={() => setActiveTextColorField("glow_color")}
                      onChange={(e) => {
                        setActiveTextColorField("glow_color");
                        onUpdateTextLayer(selectedText.id, {
                          glow_color: e.target.value,
                          glow_enabled: true,
                        });
                      }}
                      style={{ width: "100%", height: "22px", border: "none", cursor: "pointer" }}
                    />
                  </label>
                </div>

                <SavedColorPalette
                  compact
                  savedColors={savedColors}
                  activeColor={
                    activeTextColorField === "glow_color"
                      ? selectedText.glow_color || "#06b6d4"
                      : selectedText[activeTextColorField]
                  }
                  targets={[
                    { id: "color", label: "Texto" },
                    { id: "bg_color", label: "Caja" },
                    { id: "border_color", label: "Borde" },
                    { id: "glow_color", label: "Neón" },
                  ]}
                  activeTargetId={activeTextColorField}
                  onSelectTarget={(id) =>
                    setActiveTextColorField(id as "color" | "bg_color" | "border_color" | "glow_color")
                  }
                  onApplyColor={(hex) =>
                    onUpdateTextLayer(
                      selectedText.id,
                      activeTextColorField === "glow_color"
                        ? { glow_color: hex, glow_enabled: true }
                        : { [activeTextColorField]: hex }
                    )
                  }
                  onRemoveColor={deleteColor}
                  onSaveActiveColor={() =>
                    saveColor(
                      activeTextColorField === "glow_color"
                        ? selectedText.glow_color || "#06b6d4"
                        : selectedText[activeTextColorField]
                    )
                  }
                />

                {/* Size, Box Opacity, Radius, Padding, Border Width, Max Width */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Tamaño ({selectedText.font_size}px):
                    <input
                      type="range"
                      min="14"
                      max="150"
                      value={selectedText.font_size}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { font_size: parseInt(e.target.value) || 36 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Opacidad Caja ({Math.round(selectedText.bg_opacity * 100)}%):
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={Math.round(selectedText.bg_opacity * 100)}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { bg_opacity: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Redondeo ({selectedText.box_radius ?? 14}px):
                    <input
                      type="range"
                      min="0"
                      max="40"
                      value={selectedText.box_radius ?? 14}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { box_radius: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Relleno Caja ({selectedText.bg_padding}px):
                    <input
                      type="range"
                      min="0"
                      max="42"
                      value={selectedText.bg_padding}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { bg_padding: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Grosor Borde ({selectedText.border_width}px):
                    <input
                      type="range"
                      min="0"
                      max="16"
                      value={selectedText.border_width}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { border_width: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Ancho Máx ({Math.round((selectedText.max_width_pct ?? 0.86) * 100)}%):
                    <input
                      type="range"
                      min="30"
                      max="96"
                      value={Math.round((selectedText.max_width_pct ?? 0.86) * 100)}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { max_width_pct: parseInt(e.target.value) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Interlineado ({(selectedText.line_height ?? 1.2).toFixed(2)}):
                    <input
                      type="range"
                      min="85"
                      max="180"
                      value={Math.round((selectedText.line_height ?? 1.2) * 100)}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { line_height: (parseInt(e.target.value) || 120) / 100 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                  <label style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Espaciado ({selectedText.letter_spacing ?? 0}px):
                    <input
                      type="range"
                      min="-2"
                      max="16"
                      value={selectedText.letter_spacing ?? 0}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { letter_spacing: parseInt(e.target.value) || 0 })
                      }
                      style={{ width: "100%" }}
                    />
                  </label>
                </div>

                {/* Shadow / Neon Glow + Entrance Animation */}
                <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "12px", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={selectedText.shadow}
                      onChange={(e) => onUpdateTextLayer(selectedText.id, { shadow: e.target.checked })}
                    />
                    Sombra
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "12px", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={!!selectedText.glow_enabled}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, { glow_enabled: e.target.checked })
                      }
                    />
                    Brillo Neón
                  </label>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)", marginLeft: "auto" }}>Anim:</span>
                  {(
                    [
                      { id: "none", label: "Fijo" },
                      { id: "pop", label: "⚡Pop" },
                      { id: "fade", label: "Fade" },
                    ] as const
                  ).map((an) => (
                    <button
                      key={an.id}
                      type="button"
                      className={`tool-action-btn ${(selectedText.animation || "none") === an.id ? "active" : ""}`}
                      style={{ padding: "2px 6px", fontSize: "12px" }}
                      onClick={() => onUpdateTextLayer(selectedText.id, { animation: an.id })}
                    >
                      {an.label}
                    </button>
                  ))}
                </div>

                {/* Time range */}
                <div style={{ display: "flex", gap: "8px" }}>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Desde (s):
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      className="search-input"
                      style={{ width: "100%", padding: "4px", fontSize: "12px" }}
                      placeholder="Todo"
                      value={selectedText.start_time ?? ""}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, {
                          start_time: e.target.value === "" ? null : parseFloat(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label style={{ flex: 1, fontSize: "12px", color: "var(--text-muted)" }}>
                    Hasta (s):
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      className="search-input"
                      style={{ width: "100%", padding: "4px", fontSize: "12px" }}
                      placeholder="Todo"
                      value={selectedText.end_time ?? ""}
                      onChange={(e) =>
                        onUpdateTextLayer(selectedText.id, {
                          end_time: e.target.value === "" ? null : parseFloat(e.target.value),
                        })
                      }
                    />
                  </label>
                </div>
              </div>
            ) : (
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                Pulsa "+ Añadir Texto" o haz clic en un texto del lienzo para editarlo.
              </div>
            )}

            {/* Whisper AI Subtitles */}
            <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "8px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                <span style={{ fontWeight: 700, fontSize: "12px", color: "var(--accent-theme, #f5a524)" }}>
                  ✨ Subtítulos Animados (IA Whisper)
                </span>
                {aiSubsPhrases.length > 0 && (
                  <button
                    type="button"
                    className="btn-thumb-save"
                    style={{ padding: "2px 8px", fontSize: "12px", color: "var(--accent-red, #ef4444)" }}
                    onClick={onClearAiSubtitles}
                  >
                    🗑️ Quitar
                  </button>
                )}
              </div>

              <button
                type="button"
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  background: "var(--accent-theme)",
                  color: "#fff",
                  border: "none",
                  borderRadius: "7px",
                  fontWeight: 700,
                  fontSize: "12px",
                  cursor: "pointer",
                  marginBottom: "8px",
                }}
                onClick={onOpenAiSubModal}
              >
                ✨ Diseñar y Subtitular con IA (Whisper)...
              </button>

              {aiSubsPhrases.length > 0 ? (
                <div
                  style={{
                    background: "rgba(34, 197, 94, 0.08)",
                    border: "1px solid rgba(34, 197, 94, 0.25)",
                    borderRadius: "8px",
                    padding: "8px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                    <span style={{ fontSize: "12px", fontWeight: 700, color: "#22c55e" }}>
                      ✓ {aiSubsPhrases.length} Frases Sincronizadas
                    </span>
                    <span style={{ fontSize: "9.5px", color: "var(--text-muted)" }}>
                      {aiSubsSrtPath ? "SRT + ASS" : "En memoria"} ({activeSubConfig.preset.toUpperCase()})
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="tool-action-btn"
                      disabled={isExportingAlpha}
                      style={{ flex: 1, fontSize: "12px", padding: "5px" }}
                      onClick={onExportTransparentSubtitles}
                    >
                      {isExportingAlpha
                        ? `⏳ Alfa (${alphaProgress ? Math.round(alphaProgress.percent) : 0}%)`
                        : "🎞️ Alfa .mov"}
                    </button>
                    <select
                      className="tool-action-btn"
                      disabled={isExportingAlpha}
                      value={subtitleFps}
                      onChange={(e) =>
                        onChangeSubtitleFps(
                          e.target.value === "auto" ? "auto" : parseInt(e.target.value) || 60
                        )
                      }
                      style={{ fontSize: "12px", padding: "4px" }}
                    >
                      <option value="auto">⚡ {Math.round(videoMeta?.fps || 60)}fps</option>
                      <option value="60">60fps</option>
                      <option value="30">30fps</option>
                    </select>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ fontSize: "12px", padding: "5px" }}
                      onClick={onExportSrtAssFiles}
                    >
                      📄 .SRT/.ASS
                    </button>
                  </div>
                </div>
              ) : (
                <input
                  type="text"
                  className="search-input"
                  style={{ width: "100%", padding: "5px 8px", fontSize: "12px" }}
                  value={subtitleText}
                  onChange={(e) => onChangeSubtitleText(e.target.value)}
                  placeholder="Subtítulo fijo opcional..."
                />
              )}
            </div>
          </>
        )}

        {/* TAB 5: SAVED PRESETS */}
        {tab === "presets" && (
          <>
            <div style={{ fontWeight: 700, color: "var(--accent-amber)" }}>
              💾 Guardar Plantilla Actual
            </div>
            <div style={{ display: "flex", gap: "6px" }}>
              <input
                type="text"
                className="search-input"
                style={{ flex: 1, padding: "6px 8px", fontSize: "12px" }}
                placeholder="Ej. Valorant Cam Izquierda"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
              />
              <button
                type="button"
                className="btn-thumb-save"
                style={{ padding: "6px 12px", fontSize: "12px", fontWeight: 700 }}
                onClick={() => {
                  const clean = presetName.trim() || `Plantilla ${presets.length + 1}`;
                  onSavePreset(clean);
                  setPresetName("");
                }}
              >
                💾 Guardar
              </button>
            </div>

            <div style={{ fontWeight: 700, color: "var(--text-muted)", fontSize: "12px", marginTop: "4px" }}>
              TUS PLANTILLAS GUARDADAS ({presets.length})
            </div>
            {presets.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: "12px", padding: "12px", textAlign: "center" }}>
                Aún no has guardado plantillas personalizadas. Configura tus cámaras, fondo y textos y guárdala arriba.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {presets.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "7px 8px",
                      borderRadius: "7px",
                      background: "rgba(255,255,255,0.03)",
                      border: "1px solid var(--border-color)",
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {p.name}
                      </div>
                      <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                        {p.composition.aspect_ratio} • {p.composition.video_layers.length} capas • Fondo {p.composition.background.kind}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "4px 8px", fontSize: "12px" }}
                      onClick={() => onLoadPreset(p)}
                    >
                      Cargar
                    </button>
                    <button
                      type="button"
                      className="btn-cancel"
                      style={{ padding: "4px 7px", fontSize: "12px" }}
                      onClick={() => onDeletePreset(p.id)}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom Export Actions */}
      <div className="studio-bottom-actions" style={{ marginTop: "auto", paddingTop: "8px", borderTop: "1px solid var(--border-color)" }}>
        <button className="btn-cancel" onClick={onResetDefaults}>
          Restablecer
        </button>
        <button
          className="download-action-btn"
          style={{ padding: "10px 18px", fontSize: "13px", flex: 1 }}
          disabled={isClipping}
          onClick={onExport}
        >
          {isClipping ? "Exportando..." : "🚀 Exportar Clip Pro"}
        </button>
      </div>

      {isClipping && (
        <div
          style={{
            padding: "8px 10px",
            background: "rgba(245, 165, 36, 0.08)",
            border: "1px solid rgba(245, 165, 36, 0.3)",
            borderRadius: "8px",
            display: "flex",
            flexDirection: "column",
            gap: "5px",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: "12px", color: "var(--accent-amber)", fontWeight: 700 }}>
              🎬 {proClipProgress ? proClipProgress.status : "Renderizando con FFmpeg..."}
            </span>
            <span style={{ fontFamily: "monospace", fontSize: "12px", color: "var(--accent-amber)", fontWeight: 800 }}>
              {proClipProgress ? `${proClipProgress.percent.toFixed(1)}%` : "0%"}
            </span>
          </div>
          <div className="dl-progress-bar-bg" style={{ height: "7px" }}>
            <div
              className="dl-progress-bar-fill is-active"
              style={{ width: `${proClipProgress ? Math.max(3, proClipProgress.percent) : 3}%` }}
            />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)" }}>
            <span>
              {proClipProgress
                ? `${formatSeconds(proClipProgress.current_seconds)} / ${formatSeconds(proClipProgress.total_seconds)}`
                : "Iniciando..."}
            </span>
            <span>{proClipProgress && proClipProgress.fps > 0 ? `⚡ ${proClipProgress.fps.toFixed(1)} fps` : "GPU/CPU"}</span>
          </div>
        </div>
      )}

      {!isClipping && clipMessage && (
        <div style={{ fontSize: "12px", color: "var(--accent-amber)", textAlign: "center" }}>
          {clipMessage}
        </div>
      )}
    </div>
  );
}
