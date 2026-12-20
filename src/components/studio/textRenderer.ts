import { StudioTextLayer } from "../../types/studio";

export interface StudioTextStylePreset {
  id: string;
  name: string;
  badgeColor: string;
  previewText: string;
  patch: Partial<StudioTextLayer>;
}

export type StudioFontCategory = "all" | "tiktok" | "gaming" | "cine" | "vlog" | "sistema";

export interface StudioFontOption {
  value: string;
  label: string;
  tag: string;
  category: Exclude<StudioFontCategory, "all">;
}

export const STUDIO_FONT_CATEGORIES: { id: StudioFontCategory; label: string }[] = [
  { id: "all", label: "Todas" },
  { id: "tiktok", label: "TikTok/CapCut" },
  { id: "gaming", label: "Gaming/MrBeast" },
  { id: "cine", label: "Cine" },
  { id: "vlog", label: "Vlog" },
  { id: "sistema", label: "PC" },
];

export const STUDIO_FONT_OPTIONS: StudioFontOption[] = [
  // TikTok / CapCut / Hormozi
  { value: "Poppins", label: "Poppins", tag: "TikTok Pill", category: "tiktok" },
  { value: "Montserrat", label: "Montserrat", tag: "CapCut / Hormozi", category: "tiktok" },
  { value: "Roboto", label: "Roboto", tag: "Limpia / Shorts", category: "tiktok" },
  { value: "Rubik", label: "Rubik", tag: "Redondeada", category: "tiktok" },
  { value: "Outfit", label: "Outfit", tag: "Moderna", category: "tiktok" },
  // Gaming / MrBeast / Memes
  { value: "Komika Axis", label: "Komika Axis", tag: "MrBeast / Gaming", category: "gaming" },
  { value: "Anton", label: "Anton", tag: "Impacto Pro", category: "gaming" },
  { value: "Archivo Black", label: "Archivo Black", tag: "Titular Ancho", category: "gaming" },
  { value: "Bangers", label: "Bangers", tag: "Cómic / Meme", category: "gaming" },
  { value: "Luckiest Guy", label: "Luckiest Guy", tag: "Cartoon", category: "gaming" },
  { value: "Titan One", label: "Titan One", tag: "Gruesa Humor", category: "gaming" },
  // Cine / Condensadas
  { value: "Bebas Neue", label: "Bebas Neue", tag: "Reels / Cine", category: "cine" },
  { value: "Oswald", label: "Oswald", tag: "Editorial / Datos", category: "cine" },
  { value: "Playfair Display", label: "Playfair Display", tag: "Elegante", category: "cine" },
  // Vlog / Manuscrita
  { value: "Permanent Marker", label: "Permanent Marker", tag: "Rotulador", category: "vlog" },
  { value: "Caveat", label: "Caveat", tag: "A Mano", category: "vlog" },
  // Windows System
  { value: "Arial Black", label: "Arial Black", tag: "Sistema", category: "sistema" },
  { value: "Impact", label: "Impact", tag: "Sistema", category: "sistema" },
  { value: "Bahnschrift", label: "Bahnschrift", tag: "Sistema", category: "sistema" },
  { value: "Segoe UI", label: "Segoe UI", tag: "Sistema", category: "sistema" },
  { value: "Verdana", label: "Verdana", tag: "Sistema", category: "sistema" },
  { value: "Georgia", label: "Georgia", tag: "Sistema", category: "sistema" },
  { value: "Consolas", label: "Consolas", tag: "Mono", category: "sistema" },
];

export const STUDIO_TEXT_STYLE_PRESETS: StudioTextStylePreset[] = [
  {
    id: "tiktok_classic",
    name: "TikTok Blanco",
    badgeColor: "#ffffff",
    previewText: "Aa",
    patch: {
      font_family: "Poppins",
      bold: true,
      italic: false,
      color: "#0b0e14",
      border_width: 0,
      box_style: "tiktok_pill",
      bg_color: "#ffffff",
      bg_opacity: 1.0,
      bg_padding: 18,
      box_radius: 16,
      shadow: false,
      glow_enabled: false,
    },
  },
  {
    id: "tiktok_dark",
    name: "TikTok Negro",
    badgeColor: "#111827",
    previewText: "Aa",
    patch: {
      font_family: "Poppins",
      bold: true,
      italic: false,
      color: "#ffffff",
      border_width: 0,
      box_style: "tiktok_pill",
      bg_color: "#090b10",
      bg_opacity: 0.94,
      bg_padding: 18,
      box_radius: 16,
      shadow: false,
      glow_enabled: false,
    },
  },
  {
    id: "capcut_amber",
    name: "CapCut Ámbar",
    badgeColor: "#f5a524",
    previewText: "Aa",
    patch: {
      font_family: "Montserrat",
      bold: true,
      italic: false,
      color: "#0b0e14",
      border_width: 0,
      box_style: "tiktok_pill",
      bg_color: "#f5a524",
      bg_opacity: 0.98,
      bg_padding: 18,
      box_radius: 14,
      shadow: true,
      glow_enabled: false,
    },
  },
  {
    id: "capcut_pink",
    name: "TikTok Rosa",
    badgeColor: "#ec4899",
    previewText: "Aa",
    patch: {
      font_family: "Rubik",
      bold: true,
      italic: false,
      color: "#ffffff",
      border_width: 0,
      box_style: "tiktok_pill",
      bg_color: "#db2777",
      bg_opacity: 0.96,
      bg_padding: 18,
      box_radius: 16,
      shadow: true,
      glow_enabled: false,
    },
  },
  {
    id: "mrbeast",
    name: "MrBeast / Komika",
    badgeColor: "#facc15",
    previewText: "Aa",
    patch: {
      font_family: "Komika Axis",
      bold: true,
      italic: false,
      color: "#facc15",
      border_color: "#000000",
      border_width: 7,
      box_style: "none",
      bg_opacity: 0,
      shadow: true,
      shadow_color: "#000000",
      glow_enabled: false,
    },
  },
  {
    id: "neon_cyan",
    name: "Neón Cian",
    badgeColor: "#22d3ee",
    previewText: "Aa",
    patch: {
      font_family: "Outfit",
      bold: true,
      italic: false,
      color: "#ecfeff",
      border_color: "#0891b2",
      border_width: 2,
      box_style: "none",
      bg_opacity: 0,
      shadow: false,
      glow_enabled: true,
      glow_color: "#06b6d4",
      glow_blur: 24,
    },
  },
  {
    id: "twitch_tag",
    name: "Etiqueta Twitch",
    badgeColor: "#9146ff",
    previewText: "Aa",
    patch: {
      font_family: "Roboto",
      bold: true,
      italic: false,
      color: "#ffffff",
      border_color: "#9146ff",
      border_width: 0,
      box_style: "tag",
      bg_color: "#111827",
      bg_opacity: 0.92,
      bg_padding: 18,
      box_radius: 12,
      shadow: true,
      glow_enabled: false,
    },
  },
  {
    id: "cine_clean",
    name: "Cine Minimal",
    badgeColor: "#94a3b8",
    previewText: "Aa",
    patch: {
      font_family: "Playfair Display",
      bold: false,
      italic: true,
      color: "#f8fafc",
      border_width: 0,
      box_style: "none",
      bg_opacity: 0,
      shadow: true,
      shadow_color: "#000000",
      glow_enabled: false,
    },
  },
];

export const QUICK_TEXT_PALETTES = [
  { name: "Blanco / Negro", text: "#0b0e14", bg: "#ffffff", border: "#000000" },
  { name: "Negro / Blanco", text: "#ffffff", bg: "#090b10", border: "#000000" },
  { name: "Amarillo / Negro", text: "#facc15", bg: "#000000", border: "#000000" },
  { name: "Morado Twitch", text: "#ffffff", bg: "#9146ff", border: "#000000" },
  { name: "Verde Kick", text: "#041204", bg: "#53fc18", border: "#000000" },
  { name: "Rojo Alerta", text: "#ffffff", bg: "#ef4444", border: "#000000" },
  { name: "Azul Cian", text: "#ffffff", bg: "#0284c7", border: "#000000" },
];

export function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, radius);
  } else {
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }
}

function measureTrackedTextWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  trackingPx: number
): number {
  if (!text) return 0;
  if (Math.abs(trackingPx) < 0.05) {
    return ctx.measureText(text).width;
  }
  const chars = Array.from(text);
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    total += ctx.measureText(chars[i]).width;
    if (i < chars.length - 1) total += trackingPx;
  }
  return total;
}

function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  xLeft: number,
  yCenter: number,
  trackingPx: number,
  stroke: boolean
) {
  if (Math.abs(trackingPx) < 0.05) {
    if (stroke) ctx.strokeText(text, xLeft, yCenter);
    else ctx.fillText(text, xLeft, yCenter);
    return;
  }
  const chars = Array.from(text);
  let cursor = xLeft;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (stroke) ctx.strokeText(ch, cursor, yCenter);
    else ctx.fillText(ch, cursor, yCenter);
    cursor += ctx.measureText(ch).width + trackingPx;
  }
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  rawText: string,
  maxWidthPx: number,
  trackingPx: number
): string[] {
  const paragraphs = rawText.split(/\r?\n/);
  const result: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      result.push(" ");
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (measureTrackedTextWidth(ctx, candidate, trackingPx) <= maxWidthPx) {
        current = candidate;
      } else {
        result.push(current);
        current = words[i];
      }
    }
    result.push(current);
  }
  return result.length > 0 ? result : [" "];
}

export interface TextLayoutMetrics {
  lines: string[];
  lineWidths: number[];
  fontSize: number;
  lineH: number;
  padX: number;
  padY: number;
  boxW: number;
  boxH: number;
  trackingPx: number;
  radiusPx: number;
  borderW: number;
  boxStyle: "none" | "tiktok_pill" | "full_box" | "tag";
  align: "left" | "center" | "right";
  fontStr: string;
}

export function computeTextLayoutMetrics(
  ctx: CanvasRenderingContext2D,
  tlayer: StudioTextLayer,
  canvasW: number,
  renderScale: number
): TextLayoutMetrics {
  const fontSize = Math.max(10, tlayer.font_size * renderScale);
  const family = tlayer.font_family || "Arial Black";
  const weight = tlayer.bold ? "800" : "500";
  const style = tlayer.italic ? "italic" : "normal";
  const fontStr = `${style} ${weight} ${fontSize}px "${family}", sans-serif`;
  ctx.font = fontStr;

  const displayText = tlayer.uppercase ? tlayer.text.toUpperCase() : tlayer.text;
  const trackingPx = (tlayer.letter_spacing || 0) * renderScale;
  const maxWidthPx = Math.max(60, (tlayer.max_width_pct ?? 0.86) * canvasW);
  const lines = wrapLines(ctx, displayText, maxWidthPx, trackingPx);
  const lineWidths = lines.map((line) => measureTrackedTextWidth(ctx, line, trackingPx));
  const maxLineW = Math.max(20, ...lineWidths);

  const lineH = fontSize * (tlayer.line_height ?? 1.2);
  const boxStyle =
    tlayer.box_style ?? (tlayer.bg_opacity > 0.01 ? "full_box" : "none");
  const hasBox = boxStyle !== "none" && (tlayer.bg_opacity > 0.01 || boxStyle === "tag");
  const padX = hasBox ? (tlayer.bg_padding ?? 14) * renderScale : 6 * renderScale;
  const padY = hasBox ? Math.max(6 * renderScale, (tlayer.bg_padding ?? 14) * 0.55 * renderScale) : 4 * renderScale;
  const borderW = (tlayer.border_width || 0) * renderScale;

  const tagExtra = boxStyle === "tag" ? 10 * renderScale : 0;
  const boxW = maxLineW + padX * 2 + borderW * 2 + tagExtra;
  const boxH = lines.length * lineH + padY * 2 + borderW * 2;
  const radiusPx = (tlayer.box_radius ?? 14) * renderScale;

  return {
    lines,
    lineWidths,
    fontSize,
    lineH,
    padX,
    padY,
    boxW,
    boxH,
    trackingPx,
    radiusPx,
    borderW,
    boxStyle,
    align: tlayer.align || "center",
    fontStr,
  };
}

export function drawTextLayerAtOrigin(
  ctx: CanvasRenderingContext2D,
  tlayer: StudioTextLayer,
  m: TextLayoutMetrics,
  renderScale: number
) {
  ctx.font = m.fontStr;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  const totalTextH = m.lines.length * m.lineH;
  const startY = -totalTextH / 2 + m.lineH / 2;

  // 1. Background Box / TikTok Pill / Tag
  if (m.boxStyle !== "none" && tlayer.bg_opacity > 0.01) {
    ctx.save();
    ctx.globalAlpha *= tlayer.bg_opacity;
    ctx.fillStyle = tlayer.bg_color || "#ffffff";

    if (m.boxStyle === "tiktok_pill") {
      // Draw tight rounded pill per line with slight vertical overlap so adjacent lines merge seamlessly!
      const pillOverlap = Math.max(2, m.lineH * 0.14);
      for (let i = 0; i < m.lines.length; i++) {
        const lw = m.lineWidths[i];
        const pw = lw + m.padX * 2;
        const ph = m.lineH + m.padY * 1.15 + pillOverlap;
        const ly = startY + i * m.lineH;
        const px =
          m.align === "left"
            ? -m.boxW / 2 + m.borderW
            : m.align === "right"
            ? m.boxW / 2 - m.borderW - pw
            : -pw / 2;
        roundedRectPath(ctx, px, ly - ph / 2, pw, ph, m.radiusPx);
        ctx.fill();
      }
    } else if (m.boxStyle === "tag") {
      roundedRectPath(ctx, -m.boxW / 2, -m.boxH / 2, m.boxW, m.boxH, m.radiusPx);
      ctx.fill();
      // Left accent bar
      ctx.save();
      roundedRectPath(ctx, -m.boxW / 2, -m.boxH / 2, m.boxW, m.boxH, m.radiusPx);
      ctx.clip();
      ctx.fillStyle =
        tlayer.border_color && tlayer.border_color !== "#000000"
          ? tlayer.border_color
          : "#9146ff";
      ctx.fillRect(-m.boxW / 2, -m.boxH / 2, 10 * renderScale, m.boxH);
      ctx.restore();
    } else {
      roundedRectPath(ctx, -m.boxW / 2, -m.boxH / 2, m.boxW, m.boxH, m.radiusPx);
      ctx.fill();
    }
    ctx.restore();
  }

  // 2. Shadow / Neon Glow
  ctx.save();
  if (tlayer.glow_enabled) {
    ctx.shadowColor = tlayer.glow_color || "#06b6d4";
    ctx.shadowBlur = Math.max(4, (tlayer.glow_blur ?? 18) * renderScale);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  } else if (tlayer.shadow) {
    ctx.shadowColor = tlayer.shadow_color || "rgba(0,0,0,0.85)";
    ctx.shadowBlur = 8 * renderScale;
    ctx.shadowOffsetX = 3 * renderScale;
    ctx.shadowOffsetY = 3 * renderScale;
  }

  // 3. Draw Text Lines (Border stroke first, then fill)
  const innerOffset = m.boxStyle === "tag" ? 5 * renderScale : 0;
  const contentLeft = -m.boxW / 2 + m.padX + m.borderW + (m.boxStyle === "tag" ? 10 * renderScale : 0);
  const contentRight = m.boxW / 2 - m.padX - m.borderW;

  for (let i = 0; i < m.lines.length; i++) {
    const line = m.lines[i];
    const lw = m.lineWidths[i];
    const ly = startY + i * m.lineH;
    const lx =
      m.align === "left"
        ? contentLeft
        : m.align === "right"
        ? contentRight - lw
        : -lw / 2 + innerOffset;

    if (m.borderW > 0) {
      ctx.lineWidth = m.borderW * 2;
      ctx.strokeStyle = tlayer.border_color || "#000000";
      ctx.lineJoin = "round";
      drawTrackedText(ctx, line, lx, ly, m.trackingPx, true);
    }
    ctx.fillStyle = tlayer.color || "#ffffff";
    drawTrackedText(ctx, line, lx, ly, m.trackingPx, false);
  }
  ctx.restore();
}

/**
 * Computes normalized pop/fade animation scale & opacity for a text layer at `clipElapsedSec`.
 */
export function getTextAnimationTransform(
  tlayer: StudioTextLayer,
  clipElapsedSec: number
): { scale: number; alpha: number } {
  const anim = tlayer.animation || "none";
  if (anim === "none") return { scale: 1, alpha: 1 };
  const startT = tlayer.start_time ?? 0;
  const localT = Math.max(0, clipElapsedSec - startT);

  if (anim === "fade") {
    const dur = 0.28;
    const alpha = Math.min(1, localT / dur);
    return { scale: 1, alpha };
  }

  // "pop": brisk overshoot bounce in first 0.25s
  const dur = 0.24;
  if (localT >= dur) return { scale: 1, alpha: 1 };
  const p = localT / dur;
  let scale = 1;
  if (p < 0.65) {
    const u = p / 0.65;
    scale = 0.55 + 0.57 * (1 - (1 - u) * (1 - u));
  } else {
    const u = (p - 0.65) / 0.35;
    scale = 1.12 - 0.12 * u;
  }
  return { scale, alpha: Math.min(1, p * 2.5) };
}

/**
 * Renders a static full-resolution (1080p scale) transparent PNG (base64, without data URL prefix)
 * of a text layer so FFmpeg export matches Canvas preview 100% pixel-for-pixel!
 */
export function renderTextLayerExportPngBase64(
  tlayer: StudioTextLayer,
  canvasW: number
): string | null {
  if (!tlayer.visible || !tlayer.text.trim()) return null;
  if (typeof document === "undefined") return null;

  const probe = document.createElement("canvas");
  const pctx = probe.getContext("2d");
  if (!pctx) return null;

  const m = computeTextLayoutMetrics(pctx, tlayer, canvasW, 1.0);
  const extraGlow = tlayer.glow_enabled ? (tlayer.glow_blur ?? 18) * 1.8 : tlayer.shadow ? 18 : 6;
  const baseW = Math.ceil(m.boxW + extraGlow * 2);
  const baseH = Math.ceil(m.boxH + extraGlow * 2);

  // Expand bounding box if rotated so corners are never clipped
  const rad = Math.abs((tlayer.rotation * Math.PI) / 180);
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  let outW = Math.ceil(baseW * cos + baseH * sin);
  let outH = Math.ceil(baseW * sin + baseH * cos);
  if (outW % 2 !== 0) outW += 1;
  if (outH % 2 !== 0) outH += 1;
  outW = Math.max(16, outW);
  outH = Math.max(16, outH);

  const c = document.createElement("canvas");
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext("2d");
  if (!ctx) return null;

  ctx.clearRect(0, 0, outW, outH);
  ctx.translate(outW / 2, outH / 2);
  if (Math.abs(tlayer.rotation) > 0.05) {
    ctx.rotate((tlayer.rotation * Math.PI) / 180);
  }
  drawTextLayerAtOrigin(ctx, tlayer, m, 1.0);

  const url = c.toDataURL("image/png");
  const idx = url.indexOf(",");
  return idx >= 0 ? url.slice(idx + 1) : null;
}
