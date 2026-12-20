import React, { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  getCanvasDimensions,
  getLayerCanvasRect,
  StudioBackground,
  StudioComposition,
  StudioImageLayer,
  StudioTextLayer,
  StudioVideoLayer,
} from "../../types/studio";
import {
  computeTextLayoutMetrics,
  drawTextLayerAtOrigin,
  getTextAnimationTransform,
  roundedRectPath,
} from "./textRenderer";

export type StudioSelection =
  | { kind: "video"; id: string }
  | { kind: "image"; id: string }
  | { kind: "text"; id: string }
  | { kind: "background"; id: "canvas_bg" }
  | null;

interface StudioCanvasProps {
  composition: StudioComposition;
  selectedTarget: StudioSelection;
  sourcePickLayerId: string | null;
  videoPlayerRef: React.RefObject<HTMLVideoElement | null>;
  videoAssetUrl: string | null;
  videoMeta: { width: number; height: number; fps: number; duration_seconds: number } | null;
  currentFrameBase64: string | null;
  currentTimeSec: number;
  clipElapsedSec: number;
  totalClipDuration: number;
  showSafeZones: boolean;
  showCenterGuides: boolean;
  showThirdsGuides: boolean;
  isPlaying?: boolean;
  subtitleOverlay?: React.ReactNode;
  renderSubtitleOverlay?: (displayW: number, displayH: number) => React.ReactNode;
  onSelectTarget: (target: StudioSelection) => void;
  onUpdateBackground: (patch: Partial<StudioBackground>) => void;
  onUpdateVideoLayer: (id: string, patch: Partial<StudioVideoLayer>) => void;
  onUpdateImageLayer: (id: string, patch: Partial<StudioImageLayer>) => void;
  onUpdateTextLayer: (id: string, patch: Partial<StudioTextLayer>) => void;
  onFinishSourcePick: () => void;
  onVideoTimeUpdate: () => void;
  onVideoPlay: () => void;
  onVideoPause: () => void;
  onVideoLoadedMetadata: () => void;
}

interface LayerBox {
  kind: "video" | "image" | "text" | "background";
  id: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  locked: boolean;
  rotation?: number;
}

type DragAction =
  | {
      mode: "move";
      kind: "video" | "image" | "text" | "background";
      id: string;
      startClientX: number;
      startClientY: number;
      initX: number;
      initY: number;
    }
  | {
      mode: "scale";
      kind: "video" | "image" | "text" | "background";
      id: string;
      handle: "tl" | "tr" | "bl" | "br";
      startClientX: number;
      startClientY: number;
      initX: number;
      initY: number;
      initW: number;
      initH: number;
      initWidthPct: number;
      initFontSize: number;
    }
  | {
      mode: "src_move" | "src_resize";
      handle: string | null;
      startClientX: number;
      startClientY: number;
      initCrop: { left: number; right: number; top: number; bottom: number };
    };

export function StudioCanvas({
  composition,
  selectedTarget,
  sourcePickLayerId,
  videoPlayerRef,
  videoAssetUrl,
  videoMeta,
  currentFrameBase64,
  clipElapsedSec,
  totalClipDuration,
  showSafeZones,
  showCenterGuides,
  showThirdsGuides,
  isPlaying = false,
  subtitleOverlay,
  renderSubtitleOverlay,
  onSelectTarget,
  onUpdateBackground,
  onUpdateVideoLayer,
  onUpdateImageLayer,
  onUpdateTextLayer,
  onFinishSourcePick,
  onVideoTimeUpdate,
  onVideoPlay,
  onVideoPause,
  onVideoLoadedMetadata,
}: StudioCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const fallbackImgRef = useRef<HTMLImageElement | null>(null);
  const renderedBoxesRef = useRef<LayerBox[]>([]);
  const bgBoxRef = useRef<LayerBox | null>(null);
  const drawFrameRef = useRef<() => void>(() => {});
  const [drag, setDrag] = useState<DragAction | null>(null);
  const [snapGuides, setSnapGuides] = useState<{ vx: number | null; hy: number | null }>({
    vx: null,
    hy: null,
  });
  const [selectedBoxUi, setSelectedBoxUi] = useState<LayerBox | null>(null);
  const [videoDecodeError, setVideoDecodeError] = useState(false);

  useEffect(() => {
    setVideoDecodeError(false);
  }, [videoAssetUrl]);

  useEffect(() => {
    return () => {
      imageCacheRef.current.clear();
    };
  }, []);

  const dims = getCanvasDimensions(composition.aspect_ratio);
  // Render internally at half resolution (540px base) for silky-smooth 60fps real-time blur & effects
  const renderScale = 0.5;
  const cw = Math.round(dims.width * renderScale);
  const ch = Math.round(dims.height * renderScale);
  const [stageCssSize, setStageCssSize] = useState<{ width: number; height: number }>(() => ({
    width: composition.aspect_ratio === "16:9" ? 620 : Math.round((500 * dims.width) / Math.max(1, dims.height)),
    height: composition.aspect_ratio === "16:9" ? 349 : 500,
  }));

  useEffect(() => {
    const el = stageContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        setStageCssSize((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: rect.width, height: rect.height }
        );
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [composition.aspect_ratio, sourcePickLayerId]);

  const videoW = videoMeta?.width || 1920;
  const videoH = videoMeta?.height || 1080;

  // Preload fallback snapshot frame
  useEffect(() => {
    if (!currentFrameBase64) {
      fallbackImgRef.current = null;
      drawFrameRef.current();
      return;
    }
    const img = new Image();
    img.src = currentFrameBase64;
    img.onload = () => {
      fallbackImgRef.current = img;
      drawFrameRef.current();
    };
  }, [currentFrameBase64]);

  const getCachedImage = useCallback((filePath: string | null | undefined): HTMLImageElement | null => {
    if (!filePath || !filePath.trim()) return null;
    const key = filePath.trim();
    const existing = imageCacheRef.current.get(key);
    if (existing) {
      return existing.complete && existing.naturalWidth > 0 ? existing : null;
    }
    const img = new Image();
    img.onload = () => {
      drawFrameRef.current();
    };
    try {
      img.src = key.startsWith("data:") || key.startsWith("http") ? key : convertFileSrc(key);
    } catch {
      img.src = key;
    }
    imageCacheRef.current.set(key, img);
    return null;
  }, []);

  const drawFrame = useCallback(() => {
    if (sourcePickLayerId) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const video = videoPlayerRef.current;
    const hasVideoFrame = !!(video && video.readyState >= 2 && video.videoWidth > 0);
    const sourceEl: CanvasImageSource | null = hasVideoFrame
      ? video
      : fallbackImgRef.current;
    const srcW = hasVideoFrame ? video!.videoWidth : fallbackImgRef.current?.naturalWidth || videoW;
    const srcH = hasVideoFrame ? video!.videoHeight : fallbackImgRef.current?.naturalHeight || videoH;

    ctx.clearRect(0, 0, cw, ch);

    // 1. Background
    const bg = composition.background;
    let nextBgBox: LayerBox | null = null;
    if (bg.kind === "color") {
      ctx.fillStyle = bg.color || "#000000";
      ctx.fillRect(0, 0, cw, ch);
    } else if (bg.kind === "gradient") {
      const rad = ((bg.gradient_angle || 0) * Math.PI) / 180;
      const dx = Math.sin(rad);
      const dy = -Math.cos(rad);
      const len = Math.max(cw, ch) * 0.7;
      const grad = ctx.createLinearGradient(
        cw / 2 - dx * len,
        ch / 2 - dy * len,
        cw / 2 + dx * len,
        ch / 2 + dy * len
      );
      grad.addColorStop(0, bg.gradient_color_1 || "#1e1b4b");
      grad.addColorStop(1, bg.gradient_color_2 || "#0f172a");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, cw, ch);
    } else if (bg.kind === "blur") {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, cw, ch);
      const bgCrop = bg.source_crop || { left: 0, right: 0, top: 0, bottom: 0 };
      const cropL = Math.max(0, Math.min(0.9, bgCrop.left));
      const cropR = Math.max(0, Math.min(0.9 - cropL, bgCrop.right));
      const cropT = Math.max(0, Math.min(0.9, bgCrop.top));
      const cropB = Math.max(0, Math.min(0.9 - cropT, bgCrop.bottom));
      const sx = cropL * srcW;
      const sy = cropT * srcH;
      const sw = Math.max(8, (1 - cropL - cropR) * srcW);
      const sh = Math.max(8, (1 - cropT - cropB) * srcH);

      const cropAsp = sw / sh;
      const canvasAspect = cw / ch;
      let baseW = cw;
      let baseH = ch;
      if (cropAsp > canvasAspect) {
        baseH = ch;
        baseW = ch * cropAsp;
      } else {
        baseW = cw;
        baseH = cw / cropAsp;
      }
      const zoom = Math.max(0.2, Math.min(4.5, bg.blur_zoom || 1.25));
      const drawW = baseW * zoom;
      const drawH = baseH * zoom;
      const cx = (bg.bg_x ?? 0.5) * cw;
      const cy = (bg.bg_y ?? 0.5) * ch;

      if (sourceEl) {
        ctx.save();
        ctx.filter = `blur(${Math.max(1, (bg.blur_intensity || 25) * 0.35)}px) brightness(${Math.max(
          0.1,
          1 - (bg.blur_dimming || 0) / 100
        )})`;
        ctx.translate(cx, cy);
        if (Math.abs(bg.bg_rotation || 0) > 0.05) {
          ctx.rotate(((bg.bg_rotation || 0) * Math.PI) / 180);
        }
        if (bg.bg_flip_h || bg.bg_flip_v) {
          ctx.scale(bg.bg_flip_h ? -1 : 1, bg.bg_flip_v ? -1 : 1);
        }
        ctx.drawImage(sourceEl, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
        ctx.restore();
      }
      nextBgBox = {
        kind: "background",
        id: "canvas_bg",
        cx,
        cy,
        w: drawW,
        h: drawH,
        locked: !!bg.bg_locked,
      };
    } else if (bg.kind === "image") {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, cw, ch);
      const bgImg = getCachedImage(bg.image_path);
      if (bgImg) {
        const imgAsp = bgImg.naturalWidth / bgImg.naturalHeight;
        const canAsp = cw / ch;
        let baseW = cw;
        let baseH = ch;
        if (bg.image_fit === "contain") {
          if (imgAsp > canAsp) baseH = cw / imgAsp;
          else baseW = ch * imgAsp;
        } else {
          if (imgAsp > canAsp) baseW = ch * imgAsp;
          else baseH = cw / imgAsp;
        }
        const zoom = Math.max(0.2, Math.min(4.5, bg.image_zoom ?? 1.0));
        const dw = baseW * zoom;
        const dh = baseH * zoom;
        const cx = (bg.bg_x ?? 0.5) * cw;
        const cy = (bg.bg_y ?? 0.5) * ch;

        ctx.save();
        ctx.globalAlpha = bg.image_opacity ?? 1.0;
        const blurPx = bg.image_blur > 0 ? `blur(${bg.image_blur * 0.35}px) ` : "";
        ctx.filter = `${blurPx}brightness(${Math.max(0.1, 1 - (bg.image_dimming || 0) / 100)})`;
        ctx.translate(cx, cy);
        if (Math.abs(bg.bg_rotation || 0) > 0.05) {
          ctx.rotate(((bg.bg_rotation || 0) * Math.PI) / 180);
        }
        if (bg.bg_flip_h || bg.bg_flip_v) {
          ctx.scale(bg.bg_flip_h ? -1 : 1, bg.bg_flip_v ? -1 : 1);
        }
        ctx.drawImage(bgImg, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();

        nextBgBox = {
          kind: "background",
          id: "canvas_bg",
          cx,
          cy,
          w: dw,
          h: dh,
          locked: !!bg.bg_locked,
        };
      }
    } else {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, cw, ch);
    }
    bgBoxRef.current = nextBgBox;

    const boxes: LayerBox[] = [];
    const animT = totalClipDuration > 0.05 ? Math.max(0, Math.min(1, clipElapsedSec / totalClipDuration)) : 0;

    // 2. Video Layers
    for (const layer of composition.video_layers) {
      if (!layer.visible) continue;
      const effX = layer.animate_enabled ? layer.x + (layer.end_x - layer.x) * animT : layer.x;
      const effY = layer.animate_enabled ? layer.y + (layer.end_y - layer.y) * animT : layer.y;
      const effW = layer.animate_enabled
        ? layer.width_pct + (layer.end_width_pct - layer.width_pct) * animT
        : layer.width_pct;

      const rect = getLayerCanvasRect(
        { ...layer, x: effX, y: effY, width_pct: effW },
        cw,
        ch,
        srcW,
        srcH
      );

      boxes.push({
        kind: "video",
        id: layer.id,
        cx: rect.cx,
        cy: rect.cy,
        w: rect.w,
        h: rect.h,
        locked: layer.locked,
        rotation: layer.rotation,
      });

      const isCircle = layer.mask_shape === "circle";
      const radPx = isCircle ? rect.w / 2 : layer.border_radius * renderScale;

      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.translate(rect.cx, rect.cy);
      if (Math.abs(layer.rotation) > 0.05) {
        ctx.rotate((layer.rotation * Math.PI) / 180);
      }

      // Drop shadow pass (drawn outside clip so shadow shows around edges)
      if (layer.shadow) {
        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
        ctx.shadowBlur = 16;
        ctx.shadowOffsetY = 6;
        ctx.fillStyle = "rgba(0,0,0,0.85)";
        if (isCircle) {
          ctx.beginPath();
          ctx.arc(0, 0, rect.w / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          roundedRectPath(ctx, -rect.w / 2, -rect.h / 2, rect.w, rect.h, radPx);
          ctx.fill();
        }
        ctx.restore();
      }

      // Clipping mask
      ctx.save();
      if (isCircle) {
        ctx.beginPath();
        ctx.arc(0, 0, rect.w / 2, 0, Math.PI * 2);
        ctx.clip();
      } else if (radPx > 0) {
        roundedRectPath(ctx, -rect.w / 2, -rect.h / 2, rect.w, rect.h, radPx);
        ctx.clip();
      } else {
        ctx.beginPath();
        ctx.rect(-rect.w / 2, -rect.h / 2, rect.w, rect.h);
        ctx.clip();
      }

      if (layer.flip_h || layer.flip_v) {
        ctx.scale(layer.flip_h ? -1 : 1, layer.flip_v ? -1 : 1);
      }

      const bVal = 1 + (layer.brightness || 0);
      const cVal = layer.contrast ?? 1;
      const sVal = layer.saturation ?? 1;
      if (Math.abs(bVal - 1) > 0.01 || Math.abs(cVal - 1) > 0.01 || Math.abs(sVal - 1) > 0.01) {
        ctx.filter = `brightness(${bVal}) contrast(${cVal}) saturate(${sVal})`;
      }

      if (sourceEl) {
        const cropL = Math.max(0, Math.min(0.9, layer.source_crop.left));
        const cropR = Math.max(0, Math.min(0.9 - cropL, layer.source_crop.right));
        const cropT = Math.max(0, Math.min(0.9, layer.source_crop.top));
        const cropB = Math.max(0, Math.min(0.9 - cropT, layer.source_crop.bottom));
        const sx = cropL * srcW;
        const sy = cropT * srcH;
        const sw = Math.max(8, (1 - cropL - cropR) * srcW);
        const sh = Math.max(8, (1 - cropT - cropB) * srcH);

        if (isCircle) {
          // Cover inside circle without stretching
          const cropAsp = sw / sh;
          let drawW = rect.w;
          let drawH = rect.h;
          if (cropAsp > 1) drawW = drawH * cropAsp;
          else drawH = drawW / cropAsp;
          ctx.drawImage(sourceEl, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
        } else {
          ctx.drawImage(sourceEl, sx, sy, sw, sh, -rect.w / 2, -rect.h / 2, rect.w, rect.h);
        }
      } else {
        ctx.fillStyle = "#181c28";
        ctx.fillRect(-rect.w / 2, -rect.h / 2, rect.w, rect.h);
      }

      // Vignette overlay inside clip
      if (layer.vignette) {
        ctx.filter = "none";
        const vig = ctx.createRadialGradient(
          0,
          0,
          Math.min(rect.w, rect.h) * 0.25,
          0,
          0,
          Math.max(rect.w, rect.h) * 0.72
        );
        vig.addColorStop(0, "rgba(0,0,0,0)");
        vig.addColorStop(1, "rgba(0,0,0,0.65)");
        ctx.fillStyle = vig;
        ctx.fillRect(-rect.w / 2, -rect.h / 2, rect.w, rect.h);
      }

      ctx.restore(); // end clip

      // Border stroke
      if (layer.border_width > 0) {
        const bw = layer.border_width * renderScale;
        ctx.strokeStyle = layer.border_color || "#f5a524";
        ctx.lineWidth = bw;
        if (isCircle) {
          ctx.beginPath();
          ctx.arc(0, 0, rect.w / 2 - bw / 2, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          roundedRectPath(
            ctx,
            -rect.w / 2 + bw / 2,
            -rect.h / 2 + bw / 2,
            rect.w - bw,
            rect.h - bw,
            Math.max(0, radPx - bw / 2)
          );
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    // 3. Image / Logo Overlay Layers
    for (const imgLayer of composition.image_layers) {
      if (!imgLayer.visible) continue;
      if (imgLayer.start_time !== null && clipElapsedSec < imgLayer.start_time) continue;
      if (imgLayer.end_time !== null && clipElapsedSec > imgLayer.end_time) continue;

      const img = getCachedImage(imgLayer.image_path);
      const imgAsp = img ? img.naturalWidth / Math.max(1, img.naturalHeight) : 1;
      const w = Math.max(16, imgLayer.width_pct * cw);
      const h = Math.max(16, w / imgAsp);
      const cx = imgLayer.x * cw;
      const cy = imgLayer.y * ch;

      boxes.push({
        kind: "image",
        id: imgLayer.id,
        cx,
        cy,
        w,
        h,
        locked: imgLayer.locked,
        rotation: imgLayer.rotation,
      });

      if (img) {
        ctx.save();
        ctx.globalAlpha = imgLayer.opacity;
        ctx.translate(cx, cy);
        if (Math.abs(imgLayer.rotation) > 0.05) {
          ctx.rotate((imgLayer.rotation * Math.PI) / 180);
        }
        if (imgLayer.flip_h) ctx.scale(-1, 1);
        if (imgLayer.border_radius > 0) {
          roundedRectPath(ctx, -w / 2, -h / 2, w, h, imgLayer.border_radius * renderScale);
          ctx.clip();
        }
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
        ctx.restore();
      }
    }

    // 4. Text Layers (with CapCut/TikTok boxes, fonts, neon glow & pop/fade animation)
    for (const tlayer of composition.text_layers) {
      if (!tlayer.visible || !tlayer.text.trim()) continue;
      if (tlayer.start_time !== null && clipElapsedSec < tlayer.start_time) continue;
      if (tlayer.end_time !== null && clipElapsedSec > tlayer.end_time) continue;

      ctx.save();
      const metrics = computeTextLayoutMetrics(ctx, tlayer, cw, renderScale);
      const cx = tlayer.x * cw;
      const cy = tlayer.y * ch;

      boxes.push({
        kind: "text",
        id: tlayer.id,
        cx,
        cy,
        w: Math.max(40, metrics.boxW),
        h: Math.max(24, metrics.boxH),
        locked: tlayer.locked,
        rotation: tlayer.rotation,
      });

      const anim = getTextAnimationTransform(tlayer, clipElapsedSec);
      ctx.globalAlpha = anim.alpha;
      ctx.translate(cx, cy);
      if (Math.abs(tlayer.rotation) > 0.05) {
        ctx.rotate((tlayer.rotation * Math.PI) / 180);
      }
      if (Math.abs(anim.scale - 1) > 0.002) {
        ctx.scale(anim.scale, anim.scale);
      }
      drawTextLayerAtOrigin(ctx, tlayer, metrics, renderScale);
      ctx.restore();
    }

    renderedBoxesRef.current = boxes;

    if (selectedTarget) {
      const found =
        selectedTarget.kind === "background"
          ? bgBoxRef.current
          : boxes.find((b) => b.kind === selectedTarget.kind && b.id === selectedTarget.id) || null;
      setSelectedBoxUi((prev) => {
        if (!prev && !found) return prev;
        if (
          prev &&
          found &&
          prev.id === found.id &&
          prev.kind === found.kind &&
          Math.abs(prev.cx - found.cx) < 0.5 &&
          Math.abs(prev.cy - found.cy) < 0.5 &&
          Math.abs(prev.w - found.w) < 0.5 &&
          Math.abs(prev.h - found.h) < 0.5 &&
          Math.abs((prev.rotation || 0) - (found.rotation || 0)) < 0.1
        ) {
          return prev;
        }
        return found;
      });
    } else {
      setSelectedBoxUi(null);
    }
  }, [
    sourcePickLayerId,
    videoPlayerRef,
    videoW,
    videoH,
    cw,
    ch,
    composition,
    clipElapsedSec,
    totalClipDuration,
    getCachedImage,
    selectedTarget,
  ]);

  drawFrameRef.current = drawFrame;

  // Run 60fps rAF loop only while playing or actively dragging; render on-demand while idle
  useEffect(() => {
    if (!isPlaying && !drag) {
      drawFrame();
      return;
    }
    let rafId = 0;
    const loop = () => {
      drawFrame();
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [drawFrame, isPlaying, drag]);

  // Source-region picker layer (video layer id or "__bg__" for blur background)
  const sourcePickIsBg = sourcePickLayerId === "__bg__";
  const sourcePickLayer =
    sourcePickLayerId && !sourcePickIsBg
      ? composition.video_layers.find((l) => l.id === sourcePickLayerId) || null
      : null;
  const isSourcePickMode = sourcePickIsBg || !!sourcePickLayer;

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isSourcePickMode) return;
    const el = stageContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * cw;
    const py = ((e.clientY - rect.top) / rect.height) * ch;

    // Hit test topmost layer first (transforming point into layer-local space when rotated)
    const boxes = renderedBoxesRef.current;
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      const dx = px - b.cx;
      const dy = py - b.cy;
      let lx = dx;
      let ly = dy;
      if (b.rotation && Math.abs(b.rotation) > 0.05) {
        const rad = (-b.rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        lx = dx * cos - dy * sin;
        ly = dx * sin + dy * cos;
      }
      if (Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2) {
        onSelectTarget({ kind: b.kind, id: b.id } as StudioSelection);
        if (b.locked) return;

        let initX = 0.5;
        let initY = 0.5;
        if (b.kind === "video") {
          const vl = composition.video_layers.find((l) => l.id === b.id);
          if (vl) {
            initX = vl.x;
            initY = vl.y;
          }
        } else if (b.kind === "image") {
          const il = composition.image_layers.find((l) => l.id === b.id);
          if (il) {
            initX = il.x;
            initY = il.y;
          }
        } else if (b.kind === "text") {
          const tl = composition.text_layers.find((l) => l.id === b.id);
          if (tl) {
            initX = tl.x;
            initY = tl.y;
          }
        }

        setDrag({
          mode: "move",
          kind: b.kind,
          id: b.id,
          startClientX: e.clientX,
          startClientY: e.clientY,
          initX,
          initY,
        });
        return;
      }
    }

    // If user clicked outside foreground layers and blur/image background is active, select & move background!
    const bgBox = bgBoxRef.current;
    if (bgBox) {
      onSelectTarget({ kind: "background", id: "canvas_bg" });
      if (!bgBox.locked) {
        setDrag({
          mode: "move",
          kind: "background",
          id: "canvas_bg",
          startClientX: e.clientX,
          startClientY: e.clientY,
          initX: composition.background.bg_x ?? 0.5,
          initY: composition.background.bg_y ?? 0.5,
        });
      }
      return;
    }
    onSelectTarget(null);
  };

  const handleCornerMouseDown = (
    e: React.MouseEvent,
    handle: "tl" | "tr" | "bl" | "br",
    box: LayerBox
  ) => {
    e.stopPropagation();
    if (box.locked) return;

    let initX = 0.5;
    let initY = 0.5;
    let initWidthPct = 1.0;
    let initFontSize = 46;

    if (box.kind === "video") {
      const vl = composition.video_layers.find((l) => l.id === box.id);
      if (!vl) return;
      initX = vl.x;
      initY = vl.y;
      initWidthPct = vl.width_pct;
    } else if (box.kind === "image") {
      const il = composition.image_layers.find((l) => l.id === box.id);
      if (!il) return;
      initX = il.x;
      initY = il.y;
      initWidthPct = il.width_pct;
    } else if (box.kind === "background") {
      initX = composition.background.bg_x ?? 0.5;
      initY = composition.background.bg_y ?? 0.5;
      initWidthPct =
        composition.background.kind === "blur"
          ? composition.background.blur_zoom || 1.25
          : composition.background.image_zoom ?? 1.0;
    } else {
      const tl = composition.text_layers.find((l) => l.id === box.id);
      if (!tl) return;
      initX = tl.x;
      initY = tl.y;
      initFontSize = tl.font_size;
    }

    setDrag({
      mode: "scale",
      kind: box.kind,
      id: box.id,
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      initX,
      initY,
      initW: box.w / cw,
      initH: box.h / ch,
      initWidthPct,
      initFontSize,
    });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!drag) return;
    const el = stageContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();

    if (drag.mode === "move") {
      const dx = (e.clientX - drag.startClientX) / rect.width;
      const dy = (e.clientY - drag.startClientY) / rect.height;
      let nextX = Math.max(-0.5, Math.min(1.5, drag.initX + dx));
      let nextY = Math.max(-0.5, Math.min(1.5, drag.initY + dy));

      // Magnetic snapping to canvas center, optional thirds, and other layers' centers/edges
      const snapThreshold = 0.016;
      const movedBox =
        drag.kind === "background"
          ? bgBoxRef.current
          : renderedBoxesRef.current.find((b) => b.kind === drag.kind && b.id === drag.id) || null;
      const halfW = movedBox ? movedBox.w / (2 * cw) : 0;
      const halfH = movedBox ? movedBox.h / (2 * ch) : 0;

      const xTargets: number[] = [0.5];
      const yTargets: number[] = [0.5];
      if (showThirdsGuides) {
        xTargets.push(1 / 3, 2 / 3);
        yTargets.push(1 / 3, 2 / 3);
      }
      for (const b of renderedBoxesRef.current) {
        if (b.kind === drag.kind && b.id === drag.id) continue;
        xTargets.push(b.cx / cw, (b.cx - b.w / 2) / cw, (b.cx + b.w / 2) / cw);
        yTargets.push(b.cy / ch, (b.cy - b.h / 2) / ch, (b.cy + b.h / 2) / ch);
      }

      let bestDx = snapThreshold;
      let snappedX = nextX;
      let snapLineX: number | null = null;
      for (const tx of xTargets) {
        const dc = Math.abs(nextX - tx);
        if (dc < bestDx) {
          bestDx = dc;
          snappedX = tx;
          snapLineX = tx;
        }
        if (halfW > 0.01) {
          const dl = Math.abs(nextX - halfW - tx);
          if (dl < bestDx) {
            bestDx = dl;
            snappedX = tx + halfW;
            snapLineX = tx;
          }
          const dr = Math.abs(nextX + halfW - tx);
          if (dr < bestDx) {
            bestDx = dr;
            snappedX = tx - halfW;
            snapLineX = tx;
          }
        }
      }
      // Edge-to-canvas borders (0 and 1)
      if (halfW > 0.01) {
        const dLeft = Math.abs(nextX - halfW);
        if (dLeft < bestDx) {
          bestDx = dLeft;
          snappedX = halfW;
          snapLineX = 0;
        }
        const dRight = Math.abs(nextX + halfW - 1);
        if (dRight < bestDx) {
          bestDx = dRight;
          snappedX = 1 - halfW;
          snapLineX = 1;
        }
      }
      nextX = snappedX;

      let bestDy = snapThreshold;
      let snappedY = nextY;
      let snapLineY: number | null = null;
      for (const ty of yTargets) {
        const dc = Math.abs(nextY - ty);
        if (dc < bestDy) {
          bestDy = dc;
          snappedY = ty;
          snapLineY = ty;
        }
        if (halfH > 0.01) {
          const dt = Math.abs(nextY - halfH - ty);
          if (dt < bestDy) {
            bestDy = dt;
            snappedY = ty + halfH;
            snapLineY = ty;
          }
          const db = Math.abs(nextY + halfH - ty);
          if (db < bestDy) {
            bestDy = db;
            snappedY = ty - halfH;
            snapLineY = ty;
          }
        }
      }
      if (halfH > 0.01) {
        const dTop = Math.abs(nextY - halfH);
        if (dTop < bestDy) {
          bestDy = dTop;
          snappedY = halfH;
          snapLineY = 0;
        }
        const dBot = Math.abs(nextY + halfH - 1);
        if (dBot < bestDy) {
          bestDy = dBot;
          snappedY = 1 - halfH;
          snapLineY = 1;
        }
      }
      nextY = snappedY;

      setSnapGuides({ vx: snapLineX, hy: snapLineY });

      if (drag.kind === "video") {
        onUpdateVideoLayer(drag.id, { x: nextX, y: nextY });
      } else if (drag.kind === "image") {
        onUpdateImageLayer(drag.id, { x: nextX, y: nextY });
      } else if (drag.kind === "background") {
        onUpdateBackground({ bg_x: nextX, bg_y: nextY });
      } else {
        onUpdateTextLayer(drag.id, { x: nextX, y: nextY });
      }
      return;
    }

    if (drag.mode === "scale") {
      // Proportional uniform scaling anchored at the opposite corner!
      // NEVER distorts or stretches the video/image!
      const rawDxNorm = (e.clientX - drag.startClientX) / rect.width;
      const rawDyNorm = (e.clientY - drag.startClientY) / rect.height;
      const rotDeg =
        drag.kind === "video"
          ? composition.video_layers.find((v) => v.id === drag.id)?.rotation || 0
          : drag.kind === "image"
          ? composition.image_layers.find((im) => im.id === drag.id)?.rotation || 0
          : drag.kind === "text"
          ? composition.text_layers.find((tx) => tx.id === drag.id)?.rotation || 0
          : composition.background.bg_rotation || 0;
      const rotRad = (-rotDeg * Math.PI) / 180;
      const cosR = Math.cos(rotRad);
      const sinR = Math.sin(rotRad);
      const dxNorm = rawDxNorm * cosR - rawDyNorm * sinR;
      const dyNorm = rawDxNorm * sinR + rawDyNorm * cosR;

      // Signed outward delta depending on which corner is dragged
      const signX = drag.handle.includes("r") ? 1 : -1;
      const signY = drag.handle.includes("b") ? 1 : -1;
      const deltaW = dxNorm * signX;
      const deltaH = dyNorm * signY;

      // Pick dominant axis scale factor so scaling feels smooth & natural from any corner
      const scaleByW = (drag.initW + deltaW) / Math.max(0.02, drag.initW);
      const scaleByH = (drag.initH + deltaH) / Math.max(0.02, drag.initH);
      const scaleFactor = Math.max(
        0.12,
        Math.min(6.0, Math.abs(deltaW) >= Math.abs(deltaH) ? scaleByW : scaleByH)
      );

      // Anchor opposite corner in normalized canvas coordinates
      const newW = drag.initW * scaleFactor;
      const newH = drag.initH * scaleFactor;
      const anchorX = drag.handle.includes("r")
        ? drag.initX - drag.initW / 2
        : drag.initX + drag.initW / 2;
      const anchorY = drag.handle.includes("b")
        ? drag.initY - drag.initH / 2
        : drag.initY + drag.initH / 2;

      const nextX = drag.handle.includes("r") ? anchorX + newW / 2 : anchorX - newW / 2;
      const nextY = drag.handle.includes("b") ? anchorY + newH / 2 : anchorY - newH / 2;

      if (drag.kind === "video") {
        const nextWidthPct = Math.max(0.08, Math.min(4.5, drag.initWidthPct * scaleFactor));
        onUpdateVideoLayer(drag.id, {
          width_pct: Number(nextWidthPct.toFixed(3)),
          x: nextX,
          y: nextY,
        });
      } else if (drag.kind === "image") {
        const nextWidthPct = Math.max(0.04, Math.min(2.0, drag.initWidthPct * scaleFactor));
        onUpdateImageLayer(drag.id, {
          width_pct: Number(nextWidthPct.toFixed(3)),
          x: nextX,
          y: nextY,
        });
      } else if (drag.kind === "background") {
        const nextZoom = Number(Math.max(0.2, Math.min(4.5, drag.initWidthPct * scaleFactor)).toFixed(2));
        if (composition.background.kind === "blur") {
          onUpdateBackground({ blur_zoom: nextZoom, bg_x: nextX, bg_y: nextY });
        } else {
          onUpdateBackground({ image_zoom: nextZoom, bg_x: nextX, bg_y: nextY });
        }
      } else {
        const nextFontSize = Math.round(Math.max(12, Math.min(180, drag.initFontSize * scaleFactor)));
        onUpdateTextLayer(drag.id, {
          font_size: nextFontSize,
          x: nextX,
          y: nextY,
        });
      }
      return;
    }

    if ((drag.mode === "src_move" || drag.mode === "src_resize") && isSourcePickMode) {
      const dx = (e.clientX - drag.startClientX) / rect.width;
      const dy = (e.clientY - drag.startClientY) / rect.height;
      const ic = drag.initCrop;
      const applySrcCrop = (nextCrop: { left: number; right: number; top: number; bottom: number }) => {
        if (sourcePickIsBg) {
          onUpdateBackground({ source_crop: nextCrop });
        } else if (sourcePickLayer) {
          onUpdateVideoLayer(sourcePickLayer.id, { source_crop: nextCrop });
        }
      };

      if (drag.mode === "src_move") {
        const w = 1 - ic.left - ic.right;
        const h = 1 - ic.top - ic.bottom;
        const nextL = Math.max(0, Math.min(1 - w, ic.left + dx));
        const nextT = Math.max(0, Math.min(1 - h, ic.top + dy));
        applySrcCrop({
          left: Number(nextL.toFixed(3)),
          right: Number((1 - nextL - w).toFixed(3)),
          top: Number(nextT.toFixed(3)),
          bottom: Number((1 - nextT - h).toFixed(3)),
        });
      } else if (drag.handle) {
        let l = ic.left;
        let r = ic.right;
        let t = ic.top;
        let b = ic.bottom;
        if (drag.handle.includes("l")) l = Math.max(0, Math.min(0.92 - r, ic.left + dx));
        if (drag.handle.includes("r")) r = Math.max(0, Math.min(0.92 - l, ic.right - dx));
        if (drag.handle.includes("t")) t = Math.max(0, Math.min(0.92 - b, ic.top + dy));
        if (drag.handle.includes("b")) b = Math.max(0, Math.min(0.92 - t, ic.bottom - dy));
        applySrcCrop({
          left: Number(l.toFixed(3)),
          right: Number(r.toFixed(3)),
          top: Number(t.toFixed(3)),
          bottom: Number(b.toFixed(3)),
        });
      }
    }
  };

  const endDrag = () => {
    setDrag(null);
    setSnapGuides({ vx: null, hy: null });
  };

  const handleWheelRef = useRef<(e: WheelEvent) => void>(() => {});
  handleWheelRef.current = (e: WheelEvent) => {
    if (isSourcePickMode || !selectedTarget) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.05 : 1 / 1.05;
    if (selectedTarget.kind === "video") {
      const vl = composition.video_layers.find((l) => l.id === selectedTarget.id);
      if (vl && !vl.locked) {
        onUpdateVideoLayer(vl.id, {
          width_pct: Number(Math.max(0.08, Math.min(4.5, vl.width_pct * factor)).toFixed(3)),
        });
      }
    } else if (selectedTarget.kind === "image") {
      const il = composition.image_layers.find((l) => l.id === selectedTarget.id);
      if (il && !il.locked) {
        onUpdateImageLayer(il.id, {
          width_pct: Number(Math.max(0.04, Math.min(2.0, il.width_pct * factor)).toFixed(3)),
        });
      }
    } else if (selectedTarget.kind === "background") {
      if (!composition.background.bg_locked) {
        if (composition.background.kind === "blur") {
          const cur = composition.background.blur_zoom || 1.25;
          onUpdateBackground({
            blur_zoom: Number(Math.max(0.2, Math.min(4.5, cur * factor)).toFixed(2)),
          });
        } else if (composition.background.kind === "image") {
          const cur = composition.background.image_zoom ?? 1.0;
          onUpdateBackground({
            image_zoom: Number(Math.max(0.2, Math.min(4.5, cur * factor)).toFixed(2)),
          });
        }
      }
    } else if (selectedTarget.kind === "text") {
      const tl = composition.text_layers.find((l) => l.id === selectedTarget.id);
      if (tl && !tl.locked) {
        onUpdateTextLayer(tl.id, {
          font_size: Math.round(Math.max(12, Math.min(180, tl.font_size * factor))),
        });
      }
    }
  };

  useEffect(() => {
    const el = stageContainerRef.current;
    if (!el) return;
    const listener = (e: WheelEvent) => handleWheelRef.current(e);
    el.addEventListener("wheel", listener, { passive: false });
    return () => el.removeEventListener("wheel", listener);
  }, []);

  const sourceAspectRatio = isSourcePickMode ? `${videoW} / ${videoH}` : `${dims.width} / ${dims.height}`;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        background: "#07090e",
        borderRadius: "10px",
        padding: "10px",
        minHeight: "430px",
        position: "relative",
        border: "1px solid var(--border-color)",
      }}
    >
      {isSourcePickMode && (
        <div
          style={{
            width: "100%",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            background: "rgba(245, 165, 36, 0.14)",
            border: "1px solid rgba(245, 165, 36, 0.4)",
            borderRadius: "8px",
            padding: "6px 12px",
            marginBottom: "10px",
            fontSize: "12px",
          }}
        >
          <span>
            ✂️ <strong>Modo Recorte de Fuente:</strong> arrastra el recuadro sobre{" "}
            <strong style={{ color: "var(--accent-amber)" }}>
              {sourcePickIsBg ? "Fondo Blur del Lienzo" : sourcePickLayer?.name}
            </strong>{" "}
            en el vídeo original
          </span>
          <button
            type="button"
            className="btn-thumb-save"
            style={{ padding: "4px 12px", fontSize: "12px", fontWeight: 700 }}
            onClick={onFinishSourcePick}
          >
            ✓ Listo (Volver al Lienzo)
          </button>
        </div>
      )}

      <div
        ref={stageContainerRef}
        onMouseDown={handleCanvasMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={endDrag}
        onMouseLeave={endDrag}
        style={{
          position: "relative",
          aspectRatio: sourceAspectRatio,
          width: isSourcePickMode
            ? "100%"
            : composition.aspect_ratio === "16:9"
            ? "100%"
            : undefined,
          height:
            !isSourcePickMode && composition.aspect_ratio !== "16:9" ? "500px" : undefined,
          maxWidth: "100%",
          maxHeight: "520px",
          background: "#000",
          borderRadius: "6px",
          overflow: "hidden",
          boxShadow: "0 10px 30px rgba(0,0,0,0.65)",
          border: "1px solid rgba(255,255,255,0.12)",
          userSelect: "none",
          cursor: drag ? "grabbing" : "default",
        }}
      >
        {/* Master video element: visible in source-pick mode, hidden 1px driver in DaVinci canvas mode */}
        {videoAssetUrl ? (
          <video
            ref={videoPlayerRef}
            src={videoAssetUrl}
            style={
              isSourcePickMode
                ? { width: "100%", height: "100%", objectFit: "contain", display: "block" }
                : { position: "absolute", width: "1px", height: "1px", opacity: 0, pointerEvents: "none" }
            }
            playsInline
            preload="auto"
            onTimeUpdate={onVideoTimeUpdate}
            onPlay={onVideoPlay}
            onPause={onVideoPause}
            onError={() => setVideoDecodeError(true)}
            onSeeked={() => drawFrameRef.current()}
            onLoadedData={() => drawFrameRef.current()}
            onLoadedMetadata={() => {
              onVideoLoadedMetadata();
              drawFrameRef.current();
            }}
          />
        ) : (
          isSourcePickMode &&
          currentFrameBase64 && (
            <img
              src={currentFrameBase64}
              alt="Frame"
              style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
            />
          )
        )}

        {/* DaVinci Real-Time Composite Canvas */}
        {!isSourcePickMode && (
          <>
            <canvas
              ref={canvasRef}
              width={cw}
              height={ch}
              style={{ width: "100%", height: "100%", display: "block" }}
            />

            {/* Dynamic Subtitle Overlay (AI Whisper) scaled 1:1 to real CSS display width */}
            {renderSubtitleOverlay
              ? renderSubtitleOverlay(stageCssSize.width, stageCssSize.height)
              : subtitleOverlay}

            {/* Always-on Canvas Center Reference Guides (toggleable) */}
            {showCenterGuides && (
              <>
                <div
                  style={{
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: "50%",
                    transform: "translateX(-0.5px)",
                    borderLeft: "1px dashed rgba(56, 189, 248, 0.58)",
                    boxShadow: "0 0 2px rgba(0, 0, 0, 0.75)",
                    pointerEvents: "none",
                    zIndex: 23,
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: "50%",
                    transform: "translateY(-0.5px)",
                    borderTop: "1px dashed rgba(56, 189, 248, 0.58)",
                    boxShadow: "0 0 2px rgba(0, 0, 0, 0.75)",
                    pointerEvents: "none",
                    zIndex: 23,
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    left: "50%",
                    top: "50%",
                    width: "18px",
                    height: "18px",
                    borderRadius: "50%",
                    border: "1.5px solid rgba(56, 189, 248, 0.75)",
                    boxShadow: "0 0 4px rgba(0, 0, 0, 0.8)",
                    transform: "translate(-50%, -50%)",
                    pointerEvents: "none",
                    zIndex: 23,
                  }}
                >
                  <div
                    style={{
                      position: "absolute",
                      left: "50%",
                      top: "50%",
                      width: "4px",
                      height: "4px",
                      borderRadius: "50%",
                      background: "rgba(56, 189, 248, 0.9)",
                      transform: "translate(-50%, -50%)",
                    }}
                  />
                </div>
              </>
            )}

            {/* Rule of Thirds Grid (3x3, toggleable) */}
            {showThirdsGuides && (
              <>
                {[33.333, 66.667].map((pct) => (
                  <div
                    key={`tv-${pct}`}
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: `${pct}%`,
                      borderLeft: "1px dashed rgba(245, 165, 36, 0.42)",
                      pointerEvents: "none",
                      zIndex: 22,
                    }}
                  />
                ))}
                {[33.333, 66.667].map((pct) => (
                  <div
                    key={`th-${pct}`}
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      top: `${pct}%`,
                      borderTop: "1px dashed rgba(245, 165, 36, 0.42)",
                      pointerEvents: "none",
                      zIndex: 22,
                    }}
                  />
                ))}
              </>
            )}

            {/* Magnetic Center / Layer / Edge Snap Guides */}
            {snapGuides.vx !== null && (
              <div
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: `${snapGuides.vx * 100}%`,
                  width: "1.5px",
                  background: Math.abs(snapGuides.vx - 0.5) < 0.005 ? "#f43f5e" : "#f5a524",
                  boxShadow: "0 0 6px rgba(244, 63, 94, 0.8)",
                  pointerEvents: "none",
                  zIndex: 28,
                }}
              />
            )}
            {snapGuides.hy !== null && (
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: `${snapGuides.hy * 100}%`,
                  height: "1.5px",
                  background: Math.abs(snapGuides.hy - 0.5) < 0.005 ? "#f43f5e" : "#f5a524",
                  boxShadow: "0 0 6px rgba(244, 63, 94, 0.8)",
                  pointerEvents: "none",
                  zIndex: 28,
                }}
              />
            )}

            {/* DaVinci Resolve Style White Transform Box + Center Crosshair (+) + Corner Handles */}
            {selectedBoxUi && (
              <div
                style={{
                  position: "absolute",
                  left: `${((selectedBoxUi.cx - selectedBoxUi.w / 2) / cw) * 100}%`,
                  top: `${((selectedBoxUi.cy - selectedBoxUi.h / 2) / ch) * 100}%`,
                  width: `${(selectedBoxUi.w / cw) * 100}%`,
                  height: `${(selectedBoxUi.h / ch) * 100}%`,
                  transform: selectedBoxUi.rotation
                    ? `rotate(${selectedBoxUi.rotation}deg)`
                    : undefined,
                  transformOrigin: "center center",
                  border: selectedBoxUi.locked
                    ? "1.5px dashed rgba(148, 163, 184, 0.7)"
                    : "1.5px solid rgba(255, 255, 255, 0.92)",
                  boxShadow: "0 0 0 1px rgba(0,0,0,0.65)",
                  pointerEvents: "none",
                  zIndex: 24,
                }}
              >
                {/* Center Crosshair (+) */}
                <div
                  style={{
                    position: "absolute",
                    left: "50%",
                    top: "50%",
                    transform: "translate(-50%, -50%)",
                    width: "14px",
                    height: "14px",
                    pointerEvents: "none",
                  }}
                >
                  <div
                    style={{
                      position: "absolute",
                      left: "50%",
                      top: 0,
                      bottom: 0,
                      width: "1.5px",
                      background: "#fff",
                      transform: "translateX(-50%)",
                      boxShadow: "0 0 2px #000",
                    }}
                  />
                  <div
                    style={{
                      position: "absolute",
                      top: "50%",
                      left: 0,
                      right: 0,
                      height: "1.5px",
                      background: "#fff",
                      transform: "translateY(-50%)",
                      boxShadow: "0 0 2px #000",
                    }}
                  />
                </div>

                {/* 4 Proportional Corner Scale Handles */}
                {!selectedBoxUi.locked &&
                  (["tl", "tr", "bl", "br"] as const).map((corner) => (
                    <div
                      key={corner}
                      onMouseDown={(e) => handleCornerMouseDown(e, corner, selectedBoxUi)}
                      style={{
                        position: "absolute",
                        width: "11px",
                        height: "11px",
                        background: "#ffffff",
                        border: "1.5px solid #0b0e14",
                        borderRadius: "2px",
                        pointerEvents: "auto",
                        cursor: corner === "tl" || corner === "br" ? "nwse-resize" : "nesw-resize",
                        top: corner.includes("t") ? "-6px" : undefined,
                        bottom: corner.includes("b") ? "-6px" : undefined,
                        left: corner.includes("l") ? "-6px" : undefined,
                        right: corner.includes("r") ? "-6px" : undefined,
                      }}
                      title="Arrastra desde la esquina para escalar proporcionalmente (sin estirar)"
                    />
                  ))}
              </div>
            )}

            {/* Safe Zones Overlay */}
            {showSafeZones && (
              <div className="safe-area-overlay">
                <div className="safe-area-label">SAFE AREA</div>
                <div className="safe-area-header">ZONA OCULTA</div>
                <div className="safe-area-right">BOTONES</div>
                <div className="safe-area-footer">TEXTO</div>
              </div>
            )}
          </>
        )}

        {/* Source Region Picker Overlay */}
        {isSourcePickMode && (() => {
          const c = sourcePickIsBg
            ? composition.background.source_crop || { left: 0, right: 0, top: 0, bottom: 0 }
            : sourcePickLayer!.source_crop;
          const x = c.left;
          const y = c.top;
          const w = Math.max(0.05, 1 - c.left - c.right);
          const h = Math.max(0.05, 1 - c.top - c.bottom);
          return (
            <div
              onMouseDown={(e) => {
                e.stopPropagation();
                setDrag({
                  mode: "src_move",
                  handle: null,
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  initCrop: { ...c },
                });
              }}
              style={{
                position: "absolute",
                left: `${x * 100}%`,
                top: `${y * 100}%`,
                width: `${w * 100}%`,
                height: `${h * 100}%`,
                border: "2px solid var(--accent-amber, #f5a524)",
                boxShadow: "0 0 0 9999px rgba(0,0,0,0.55)",
                cursor: "move",
                zIndex: 30,
              }}
            >
              <div className="crop-badge-label">
                {sourcePickIsBg ? "Fondo Blur" : sourcePickLayer?.name}
              </div>
              {["tl", "tr", "bl", "br", "t", "b", "l", "r"].map((hKey) => (
                <div
                  key={hKey}
                  className={`crop-handle handle-${hKey}`}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setDrag({
                      mode: "src_resize",
                      handle: hKey,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      initCrop: { ...c },
                    });
                  }}
                />
              ))}
            </div>
          );
        })()}

        {!videoAssetUrl && !currentFrameBase64 && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--text-muted)",
              textAlign: "center",
              padding: "20px",
              pointerEvents: "none",
            }}
          >
            <span style={{ fontSize: "34px", marginBottom: "8px" }}>🎬</span>
            <strong style={{ color: "#e2e8f0" }}>Lienzo DaVinci ({composition.aspect_ratio})</strong>
            <span style={{ fontSize: "12px", marginTop: "4px" }}>
              Carga un vídeo para editar múltiples cámaras, fondos, efectos, textos y recortes en tiempo real.
            </span>
          </div>
        )}
        {videoDecodeError && (
          <div
            style={{
              position: "absolute",
              bottom: "10px",
              left: "10px",
              right: "10px",
              padding: "8px 12px",
              borderRadius: "6px",
              background: "rgba(239, 68, 68, 0.85)",
              color: "#fff",
              fontSize: "11.5px",
              textAlign: "center",
              zIndex: 35,
            }}
          >
            El visor interno no pudo decodificar este archivo (puede usar códec no compatible con WebView2; la exportación FFmpeg seguirá funcionando).
          </div>
        )}
      </div>
    </div>
  );
}
