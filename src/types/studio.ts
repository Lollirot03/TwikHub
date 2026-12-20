export type StudioAspectRatio = "9:16" | "16:9" | "4:5" | "1:1";

export type StudioBackgroundKind = "black" | "color" | "gradient" | "blur" | "image";

export interface StudioBackground {
  kind: StudioBackgroundKind;
  color: string;
  gradient_color_1: string;
  gradient_color_2: string;
  gradient_angle: number;
  blur_intensity: number;
  blur_dimming: number;
  blur_zoom: number;
  image_path: string | null;
  image_fit: "cover" | "contain";
  image_blur: number;
  image_dimming: number;
  image_opacity: number;
  image_zoom?: number;
  bg_x?: number;
  bg_y?: number;
  bg_locked?: boolean;
  bg_flip_h?: boolean;
  bg_flip_v?: boolean;
  bg_rotation?: number;
  source_crop?: StudioSourceCrop;
}

export interface StudioSourceCrop {
  left: number;   // 0..0.9
  right: number;  // 0..0.9
  top: number;    // 0..0.9
  bottom: number; // 0..0.9
}

export interface StudioVideoLayer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  source_crop: StudioSourceCrop;
  // Normalized position of layer center on output canvas (0..1)
  x: number;
  y: number;
  // Width as fraction of output canvas width (0.05..4.0). Height is ALWAYS derived from aspect ratio!
  width_pct: number;
  // Optional Start -> End keyframe animation
  animate_enabled: boolean;
  end_x: number;
  end_y: number;
  end_width_pct: number;
  // Transform & Geometry
  rotation: number; // degrees (-180..180)
  flip_h: boolean;
  flip_v: boolean;
  mask_shape: "rect" | "circle";
  border_radius: number; // px at 1080p scale
  border_width: number;  // px at 1080p scale
  border_color: string;
  opacity: number; // 0..1
  shadow: boolean;
  // Color & Image Effects
  brightness: number; // -0.5..0.5
  contrast: number;   // 0.5..2.0
  saturation: number; // 0..2.5
  sharpness: number;  // 0..2.0
  vignette: boolean;
}

export interface StudioImageLayer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  image_path: string;
  x: number;
  y: number;
  width_pct: number;
  rotation: number;
  flip_h: boolean;
  border_radius: number;
  opacity: number;
  start_time: number | null; // seconds relative to clip start
  end_time: number | null;
}

export type StudioTextBoxStyle = "none" | "tiktok_pill" | "full_box" | "tag";
export type StudioTextAlign = "left" | "center" | "right";
export type StudioTextAnimation = "none" | "pop" | "fade";

export interface StudioTextLayer {
  id: string;
  text: string;
  visible: boolean;
  locked: boolean;
  x: number;
  y: number;
  font_family: string;
  font_size: number; // px at 1080p scale
  bold: boolean;
  italic?: boolean;
  uppercase?: boolean;
  align?: StudioTextAlign;
  letter_spacing?: number;
  line_height?: number;
  max_width_pct?: number;
  color: string;
  border_color: string;
  border_width: number;
  bg_color: string;
  bg_opacity: number;
  bg_padding: number;
  box_style?: StudioTextBoxStyle;
  box_radius?: number;
  shadow: boolean;
  shadow_color?: string;
  glow_enabled?: boolean;
  glow_color?: string;
  glow_blur?: number;
  animation?: StudioTextAnimation;
  rotation: number;
  start_time: number | null; // seconds relative to clip start
  end_time: number | null;
  rendered_png_base64?: string | null;
}

export interface StudioClipSegment {
  id: string;
  start: number;
  end: number;
}

export interface StudioComposition {
  aspect_ratio: StudioAspectRatio;
  background: StudioBackground;
  video_layers: StudioVideoLayer[];
  image_layers: StudioImageLayer[];
  text_layers: StudioTextLayer[];
  normalize_audio_lufs?: boolean;
}

export interface StudioPreset {
  id: string;
  name: string;
  created_at: string;
  composition: StudioComposition;
}

export type StudioShortcutAction =
  | "play_pause"
  | "play_range"
  | "shuttle_back"
  | "shuttle_pause"
  | "shuttle_forward"
  | "seek_back"
  | "seek_forward"
  | "mark_in"
  | "mark_out"
  | "split_cut"
  | "zoom_selection"
  | "duplicate_layer"
  | "delete_layer";

export type StudioShortcutsConfig = Record<StudioShortcutAction, string>;

export const DEFAULT_STUDIO_SHORTCUTS: StudioShortcutsConfig = {
  play_pause: "Space",
  play_range: "Shift+Space",
  shuttle_back: "KeyJ",
  shuttle_pause: "KeyK",
  shuttle_forward: "KeyL",
  seek_back: "ArrowLeft",
  seek_forward: "ArrowRight",
  mark_in: "KeyI",
  mark_out: "KeyO",
  split_cut: "Control+KeyB",
  zoom_selection: "KeyZ",
  duplicate_layer: "Control+KeyD",
  delete_layer: "Delete",
};

export const STUDIO_SHORTCUT_LABELS: Record<StudioShortcutAction, { label: string; desc: string }> = {
  play_pause: { label: "Reproducir / Pausar", desc: "Alterna reproducción continua del vídeo" },
  play_range: { label: "Reproducir Tramo IN-OUT", desc: "Reproduce solo los tramos seleccionados" },
  shuttle_back: { label: "Retroceder rápido (J)", desc: "Salta 2 segundos hacia atrás" },
  shuttle_pause: { label: "Pausar (K)", desc: "Detiene la reproducción al instante" },
  shuttle_forward: { label: "Adelantar rápido (L)", desc: "Salta 2 segundos hacia adelante" },
  seek_back: { label: "Retroceder 1s", desc: "Con Shift retrocede 5s" },
  seek_forward: { label: "Adelantar 1s", desc: "Con Shift adelanta 5s" },
  mark_in: { label: "Marcar Inicio (IN)", desc: "Fija el inicio del tramo actual al cursor" },
  mark_out: { label: "Marcar Fin (OUT)", desc: "Fija el final del tramo actual al cursor" },
  split_cut: { label: "Cuchilla / Dividir Tramo", desc: "Divide el tramo en el segundo actual (multi-corte)" },
  zoom_selection: { label: "Zoom a Selección", desc: "Ajusta el zoom de la línea de tiempo al tramo" },
  duplicate_layer: { label: "Duplicar Capa", desc: "Duplica la capa de cámara, imagen o texto activa" },
  delete_layer: { label: "Eliminar Capa / Texto", desc: "Elimina la capa seleccionada (si no es la única)" },
};

export function formatShortcutCombo(combo: string): string {
  if (!combo) return "Sin asignar";
  return combo
    .split("+")
    .map((part) => {
      if (part === "Control") return "Ctrl";
      if (part === "Meta") return "Win";
      if (part === "Space") return "Espacio";
      if (part === "Delete") return "Supr";
      if (part === "Backspace") return "Retroceso";
      if (part === "ArrowLeft") return "←";
      if (part === "ArrowRight") return "→";
      if (part === "ArrowUp") return "↑";
      if (part === "ArrowDown") return "↓";
      if (part.startsWith("Key")) return part.slice(3);
      if (part.startsWith("Digit")) return part.slice(5);
      return part;
    })
    .join(" + ");
}

export function eventToShortcutCombo(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Control");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(e.code || e.key);
  return parts.join("+");
}

export function matchesShortcut(e: KeyboardEvent, configured: string): boolean {
  if (!configured) return false;
  const pressed = eventToShortcutCombo(e);
  if (!pressed) return false;
  return pressed.toLowerCase() === configured.toLowerCase();
}

export function getCanvasDimensions(aspect: StudioAspectRatio): { width: number; height: number } {
  switch (aspect) {
    case "16:9":
      return { width: 1920, height: 1080 };
    case "4:5":
      return { width: 1080, height: 1350 };
    case "1:1":
      return { width: 1080, height: 1080 };
    case "9:16":
    default:
      return { width: 1080, height: 1920 };
  }
}

export function getCroppedSourceAspect(
  crop: StudioSourceCrop,
  videoWidth: number,
  videoHeight: number
): number {
  const cw = Math.max(0.05, 1 - crop.left - crop.right);
  const ch = Math.max(0.05, 1 - crop.top - crop.bottom);
  return (cw * (videoWidth || 1920)) / (ch * (videoHeight || 1080));
}

export function getLayerCanvasRect(
  layer: Pick<StudioVideoLayer, "source_crop" | "x" | "y" | "width_pct" | "mask_shape">,
  canvasW: number,
  canvasH: number,
  videoW: number,
  videoH: number
): { cx: number; cy: number; w: number; h: number; left: number; top: number } {
  const w = Math.max(20, layer.width_pct * canvasW);
  const h =
    layer.mask_shape === "circle"
      ? w
      : Math.max(20, w / getCroppedSourceAspect(layer.source_crop, videoW, videoH));
  const cx = layer.x * canvasW;
  const cy = layer.y * canvasH;
  return { cx, cy, w, h, left: cx - w / 2, top: cy - h / 2 };
}

export function createDefaultBackground(kind: StudioBackgroundKind = "blur"): StudioBackground {
  return {
    kind,
    color: "#090b10",
    gradient_color_1: "#1e1b4b",
    gradient_color_2: "#0f172a",
    gradient_angle: 135,
    blur_intensity: 28,
    blur_dimming: 42,
    blur_zoom: 1.25,
    image_path: null,
    image_fit: "cover",
    image_blur: 0,
    image_dimming: 20,
    image_opacity: 1.0,
    image_zoom: 1.0,
    bg_x: 0.5,
    bg_y: 0.5,
    bg_locked: false,
    bg_flip_h: false,
    bg_flip_v: false,
    bg_rotation: 0,
    source_crop: { left: 0, right: 0, top: 0, bottom: 0 },
  };
}

export function createVideoLayer(partial?: Partial<StudioVideoLayer>): StudioVideoLayer {
  const x = partial?.x ?? 0.5;
  const y = partial?.y ?? 0.5;
  const width_pct = partial?.width_pct ?? 1.0;
  return {
    id: `vlayer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: "Capa de Vídeo",
    visible: true,
    locked: false,
    source_crop: { left: 0, right: 0, top: 0, bottom: 0 },
    x,
    y,
    width_pct,
    animate_enabled: false,
    end_x: x,
    end_y: y,
    end_width_pct: Math.min(4.0, width_pct * 1.15),
    rotation: 0,
    flip_h: false,
    flip_v: false,
    mask_shape: "rect",
    border_radius: 0,
    border_width: 0,
    border_color: "#f5a524",
    opacity: 1.0,
    shadow: false,
    brightness: 0,
    contrast: 1.0,
    saturation: 1.0,
    sharpness: 0,
    vignette: false,
    ...partial,
  };
}

export function createTextLayer(partial?: Partial<StudioTextLayer>): StudioTextLayer {
  return {
    id: `tlayer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    text: "ESTE CLIP ES ÉPICO",
    visible: true,
    locked: false,
    x: 0.5,
    y: 0.14,
    font_family: "Poppins",
    font_size: 46,
    bold: true,
    italic: false,
    uppercase: false,
    align: "center",
    letter_spacing: 0,
    line_height: 1.2,
    max_width_pct: 0.86,
    color: "#ffffff",
    border_color: "#000000",
    border_width: 0,
    bg_color: "#f5a524",
    bg_opacity: 0.95,
    bg_padding: 16,
    box_style: "tiktok_pill",
    box_radius: 16,
    shadow: false,
    shadow_color: "#000000",
    glow_enabled: false,
    glow_color: "#f43f5e",
    glow_blur: 18,
    animation: "none",
    rotation: 0,
    start_time: null,
    end_time: null,
    ...partial,
  };
}

export function createImageLayer(imagePath: string, name?: string): StudioImageLayer {
  return {
    id: `ilayer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: name || imagePath.split(/[\\/]/).pop() || "Imagen / Logo",
    visible: true,
    locked: false,
    image_path: imagePath,
    x: 0.5,
    y: 0.15,
    width_pct: 0.28,
    rotation: 0,
    flip_h: false,
    border_radius: 0,
    opacity: 1.0,
    start_time: null,
    end_time: null,
  };
}

export type QuickLayoutId = "davinci_fit" | "split" | "pip" | "blur" | "single" | "crop_16_9";

export function buildPresetComposition(
  layout: QuickLayoutId,
  existingTexts: StudioTextLayer[] = [],
  existingImages: StudioImageLayer[] = []
): StudioComposition {
  if (layout === "davinci_fit") {
    return {
      aspect_ratio: "9:16",
      background: createDefaultBackground("black"),
      video_layers: [
        createVideoLayer({
          id: "base_full",
          name: "Vídeo Completo",
          x: 0.5,
          y: 0.5,
          width_pct: 1.0,
        }),
      ],
      image_layers: existingImages,
      text_layers: existingTexts,
    };
  }

  if (layout === "split") {
    return {
      aspect_ratio: "9:16",
      background: createDefaultBackground("black"),
      video_layers: [
        createVideoLayer({
          id: "split_game",
          name: "Juego / Pantalla",
          source_crop: { left: 0.06, right: 0.06, top: 0.1, bottom: 0.1 },
          x: 0.5,
          y: 0.69,
          width_pct: 1.72,
        }),
        createVideoLayer({
          id: "split_cam",
          name: "Cámara",
          source_crop: { left: 0.68, right: 0.04, top: 0.04, bottom: 0.62 },
          x: 0.5,
          y: 0.19,
          width_pct: 1.25,
          border_width: 3,
          border_color: "#f5a524",
        }),
      ],
      image_layers: existingImages,
      text_layers: existingTexts,
    };
  }

  if (layout === "pip") {
    return {
      aspect_ratio: "9:16",
      background: createDefaultBackground("black"),
      video_layers: [
        createVideoLayer({
          id: "pip_game",
          name: "Juego (Fondo)",
          source_crop: { left: 0.28, right: 0.28, top: 0.0, bottom: 0.0 },
          x: 0.5,
          y: 0.5,
          width_pct: 2.35,
        }),
        createVideoLayer({
          id: "pip_cam",
          name: "Cámara Flotante",
          source_crop: { left: 0.68, right: 0.04, top: 0.04, bottom: 0.62 },
          x: 0.77,
          y: 0.15,
          width_pct: 0.34,
          mask_shape: "circle",
          border_width: 4,
          border_color: "#f5a524",
          shadow: true,
        }),
      ],
      image_layers: existingImages,
      text_layers: existingTexts,
    };
  }

  if (layout === "blur") {
    return {
      aspect_ratio: "9:16",
      background: createDefaultBackground("blur"),
      video_layers: [
        createVideoLayer({
          id: "blur_fg",
          name: "Vídeo Principal",
          x: 0.5,
          y: 0.5,
          width_pct: 0.94,
          border_radius: 18,
          shadow: true,
        }),
      ],
      image_layers: existingImages,
      text_layers: existingTexts,
    };
  }

  if (layout === "single") {
    return {
      aspect_ratio: "9:16",
      background: createDefaultBackground("black"),
      video_layers: [
        createVideoLayer({
          id: "single_cam",
          name: "Encuadre 9:16",
          x: 0.5,
          y: 0.5,
          width_pct: 3.16,
        }),
      ],
      image_layers: existingImages,
      text_layers: existingTexts,
    };
  }

  // crop_16_9
  return {
    aspect_ratio: "16:9",
    background: createDefaultBackground("black"),
    video_layers: [
      createVideoLayer({
        id: "main_16_9",
        name: "Vídeo 16:9",
        x: 0.5,
        y: 0.5,
        width_pct: 1.0,
      }),
    ],
    image_layers: existingImages,
    text_layers: existingTexts,
  };
}
