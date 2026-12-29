import React, { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  RawSubtitleCue,
  buildPhrasesFromImportedCues,
  parseSubtitleContent,
  splitWordsIntoLines,
} from "../utils/subtitleParser";

import {
  PRESET_STYLES,
  type SubtitlePhrase,
  type SubtitleStyleConfig,
  type SubtitleWord,
} from "../types/subtitles";
import {
  normalizeHexColor,
  SaveColorButton,
  SavedColorPalette,
  useSavedColors,
} from "./SavedColorPalette";
export {
  PRESET_STYLES,
  type SubtitlePhrase,
  type SubtitleStyleConfig,
  type SubtitleWord,
};

interface AiSubtitleModalProps {
  isOpen: boolean;
  onClose?: () => void;
  videoPath: string;
  startSeconds: number;
  endSeconds: number;
  currentTime?: number;
  videoFrameUrl?: string | null;
  videoFps?: number;
  onSeekVideo?: (seconds: number) => void;
  onApplySubtitles?: (assPath: string, srtPath: string, phrases: SubtitlePhrase[], config: SubtitleStyleConfig) => void;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
  initialConfig?: SubtitleStyleConfig;
  initialPhrases?: SubtitlePhrase[];
  standalone?: boolean;
  onAlphaExportStateChange?: (exporting: boolean) => void;
}

type SubtitleAspectRatio = "9:16" | "16:9" | "4:5" | "1:1";

const SUBTITLE_ASPECT_OPTIONS: { value: SubtitleAspectRatio; label: string; short: string; width: number; height: number }[] = [
  { value: "9:16", label: "📱 9:16 (TikTok)", short: "📱 9:16", width: 1080, height: 1920 },
  { value: "16:9", label: "🖥️ 16:9 (Estándar)", short: "🖥️ 16:9", width: 1920, height: 1080 },
  { value: "4:5", label: "📷 4:5 (Feed)", short: "📷 4:5", width: 1080, height: 1350 },
  { value: "1:1", label: "⬛ 1:1 (Cuadrado)", short: "⬛ 1:1", width: 1080, height: 1080 },
];

function getSubtitleCanvasDims(ar: SubtitleAspectRatio): { width: number; height: number } {
  const found = SUBTITLE_ASPECT_OPTIONS.find((o) => o.value === ar);
  return found ? { width: found.width, height: found.height } : { width: 1080, height: 1920 };
}

export const AiSubtitleModal: React.FC<AiSubtitleModalProps> = ({
  isOpen,
  onClose,
  videoPath,
  startSeconds,
  endSeconds,
  currentTime: _currentTime = 0,
  videoFrameUrl,
  videoFps = 60,
  onSeekVideo,
  onApplySubtitles,
  showToast,
  initialConfig,
  initialPhrases,
  standalone = false,
  onAlphaExportStateChange,
}) => {
  const [activeTab, setActiveTab] = useState<"transcript" | "style">("transcript");
  const [hardwareInfo, setHardwareInfo] = useState<string>("CPU (Aceleración INT8 Multi-núcleo)");
  const [cachedModels, setCachedModels] = useState<string[]>(["large-v3-turbo", "base", "small", "tiny"]);

  // Whisper, Groq & Gemini transcription state
  const [selectedModel, setSelectedModel] = useState<string>(() => {
    const saved = localStorage.getItem("twikhub_selected_subtitle_model");
    if (saved) {
      if (saved === "gemini-3.8-flash") return "gemini-2.5-flash";
      return saved;
    }
    return "groq-whisper-large-v3";
  });
  const [selectedLanguage, setSelectedLanguage] = useState<string>("auto");
  const [wordsPerPhrase, setWordsPerPhrase] = useState<number>(4);
  const [maxLines, setMaxLines] = useState<number>(1);
  const [lineWrapMode, setLineWrapMode] = useState<"balanced" | "auto">("balanced");
  const [isTranscribing, setIsTranscribing] = useState<boolean>(false);
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [statusText, setStatusText] = useState<string>(
    standalone
      ? "Sube un archivo .srt, .vtt o .ass para editarlo y exportarlo con fondo transparente (Alfa)."
      : "Listo para transcribir con IA."
  );
  const [geminiApiKey, setGeminiApiKey] = useState<string>("");
  const [showApiKey, setShowApiKey] = useState<boolean>(false);

  const [groqApiKey, setGroqApiKey] = useState<string>("");
  const [showGroqApiKey, setShowGroqApiKey] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const legacyGemini = (localStorage.getItem("twikhub_gemini_api_key") || "").trim();
        const legacyGroq = (localStorage.getItem("twikhub_groq_api_key") || "").trim();
        if (legacyGemini) {
          await invoke("set_ai_api_key", { provider: "gemini", value: legacyGemini });
          localStorage.removeItem("twikhub_gemini_api_key");
        }
        if (legacyGroq) {
          await invoke("set_ai_api_key", { provider: "groq", value: legacyGroq });
          localStorage.removeItem("twikhub_groq_api_key");
        }
        const keys = await invoke<{ gemini_api_key: string; groq_api_key: string }>("get_ai_api_keys");
        if (active) {
          setGeminiApiKey(keys.gemini_api_key || "");
          setGroqApiKey(keys.groq_api_key || "");
        }
      } catch (e) {
        console.warn("No se pudieron cargar las claves IA desde el almacén seguro:", e);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleModelChange = (model: string) => {
    setSelectedModel(model);
    localStorage.setItem("twikhub_selected_subtitle_model", model);
  };

  const handleGeminiApiKeyChange = (val: string) => {
    setGeminiApiKey(val);
    invoke("set_ai_api_key", { provider: "gemini", value: val.trim() }).catch(console.warn);
  };

  const handleGroqApiKeyChange = (val: string) => {
    setGroqApiKey(val);
    invoke("set_ai_api_key", { provider: "groq", value: val.trim() }).catch(console.warn);
  };

  // Subtitle phrases & files
  const [phrases, setPhrases] = useState<SubtitlePhrase[]>(initialPhrases || []);
  const [selectedPhraseIdx, setSelectedPhraseIdx] = useState<number>(0);
  const [assPath, setAssPath] = useState<string>("");
  const [srtPath, setSrtPath] = useState<string>("");

  // Imported external subtitles (DaVinci Resolve / SRT / VTT / ASS)
  const [rawImportedCues, setRawImportedCues] = useState<RawSubtitleCue[]>([]);
  const [importedFileName, setImportedFileName] = useState<string | null>(null);
  const [importOffsetSec, setImportOffsetSec] = useState<number>(0);
  const [importSplitWords, setImportSplitWords] = useState<boolean>(true);
  const [importClipToRange, setImportClipToRange] = useState<boolean>(false);

  // Styling state
  const [styleConfig, setStyleConfig] = useState<SubtitleStyleConfig>(initialConfig || PRESET_STYLES.hormozi);
  const [activeColorField, setActiveColorField] = useState<"primaryColor" | "secondaryColor" | "outlineColor">("secondaryColor");
  const { savedColors, saveColor, deleteColor } = useSavedColors();
  const [aspectRatio, setAspectRatio] = useState<SubtitleAspectRatio>("9:16");
  const [exportFps, setExportFps] = useState<number | "auto">("auto");
  const [sampleText, setSampleText] = useState<string>(
    initialPhrases && initialPhrases.length > 0 ? initialPhrases[0].text : "ESTE CLIP ES ÉPICO"
  );
  const [showSafeZones, setShowSafeZones] = useState<boolean>(true);
  const [safeZonePlatform, setSafeZonePlatform] = useState<"tiktok" | "youtube">("tiktok");

  // Transcript Find & Replace
  const [findQuery, setFindQuery] = useState<string>("");
  const [replaceQuery, setReplaceQuery] = useState<string>("");

  // Phone preview dragging state
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const phoneCanvasRef = useRef<HTMLDivElement>(null);
  const restyleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const styleSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transcribeTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const transcribeReqIdRef = useRef(0);
  const previewReqIdRef = useRef(0);
  const latestPhrasesRef = useRef<SubtitlePhrase[]>(initialPhrases || []);
  latestPhrasesRef.current = phrases;

  // Real FFmpeg + libass preview state (Option 3: hybrid live CSS + exact frame)
  const [realPreviewUrl, setRealPreviewUrl] = useState<string | null>(null);
  const [isRenderingPreview, setIsRenderingPreview] = useState<boolean>(false);
  const [useRealPreviewOverlay, setUseRealPreviewOverlay] = useState<boolean>(true);
  const [showRealPreviewModal, setShowRealPreviewModal] = useState<boolean>(false);

  // Alpha export states & progress
  const [isExportingAlpha, setIsExportingAlpha] = useState<boolean>(false);

  useEffect(() => {
    onAlphaExportStateChange?.(isExportingAlpha);
  }, [isExportingAlpha, onAlphaExportStateChange]);
  const [exportingAspect, setExportingAspect] = useState<string | null>(null);
  const [alphaProgress, setAlphaProgress] = useState<{
    percent: number;
    current_seconds: number;
    total_seconds: number;
    fps: number;
    status: string;
  } | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let resetTimer: ReturnType<typeof setTimeout> | null = null;
    listen<any>("subtitle-alpha-progress", (e) => {
      if (e.payload) {
        setAlphaProgress(e.payload);
        if (e.payload.percent >= 100) {
          if (resetTimer) clearTimeout(resetTimer);
          resetTimer = setTimeout(() => {
            setIsExportingAlpha(false);
            setExportingAspect(null);
            setAlphaProgress(null);
          }, 1500);
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
      if (resetTimer) clearTimeout(resetTimer);
      if (restyleTimerRef.current) clearTimeout(restyleTimerRef.current);
      if (styleSyncTimerRef.current) clearTimeout(styleSyncTimerRef.current);
      if (transcribeTimerRef.current) clearInterval(transcribeTimerRef.current);
    };
  }, []);

  const handleToggleAspectRatio = (newAspect: SubtitleAspectRatio) => {
    setAspectRatio(newAspect);
    handleRestyleAss(phrases, styleConfig, newAspect);
  };

  // Sync initialConfig/Phrases when modal is opened
  useEffect(() => {
    if (isOpen) {
      if (initialConfig) {
        setStyleConfig(initialConfig);
      }
      if (initialPhrases && initialPhrases.length > 0) {
        setPhrases(initialPhrases);
        setSampleText(initialPhrases[0].text);
      }
    }
  }, [isOpen]);

  // Load hardware status on open
  useEffect(() => {
    if (isOpen && !standalone) {
      invoke<{ hardware_info: string; is_cuda: boolean; cached_models: string[] }>("get_whisper_status")
        .then((res) => {
          if (res?.hardware_info) setHardwareInfo(res.hardware_info);
          if (res?.cached_models && res.cached_models.length > 0) {
            setCachedModels(res.cached_models);
            const saved = localStorage.getItem("twikhub_selected_subtitle_model");
            if (!saved) {
              if (res.cached_models.includes("large-v3-turbo")) {
                setSelectedModel("large-v3-turbo");
              } else {
                setSelectedModel(res.cached_models[0]);
              }
            }
          }
        })
        .catch(() => {
          // fallback default
        });
    }
  }, [isOpen]);

  // Handle Preset Change
  const handlePresetChange = (presetKey: string) => {
    if (PRESET_STYLES[presetKey]) {
      setStyleConfig({ ...PRESET_STYLES[presetKey] });
    } else {
      setStyleConfig((prev) => ({ ...prev, preset: "custom" }));
    }
  };

  // Transcribe with Whisper, Groq or Gemini
  const handleStartTranscription = async () => {
    if (!videoPath) {
      showToast("Sin vídeo", "Por favor carga un archivo de vídeo válido", "info");
      return;
    }
    if (selectedModel.startsWith("groq") && !groqApiKey.trim()) {
      showToast("Falta API Key de Groq", "Por favor ingresa tu API Key gratuita de Groq (console.groq.com) para continuar", "error");
      return;
    }
    if (selectedModel.startsWith("gemini") && !geminiApiKey.trim()) {
      showToast("Falta API Key de Gemini", "Por favor ingresa tu API Key gratuita de Google Gemini para continuar", "error");
      return;
    }
    const reqId = ++transcribeReqIdRef.current;
    if (transcribeTimerRef.current) clearInterval(transcribeTimerRef.current);

    setIsTranscribing(true);
    setProgressPercent(10);
    const startTs = Date.now();
    const isCloudGroq = selectedModel.startsWith("groq");
    const isCloudGemini = selectedModel.startsWith("gemini");
    const hardwareLabel = isCloudGroq
      ? "Groq LPU Cloud"
      : isCloudGemini
      ? "Google Gemini Cloud"
      : hardwareInfo;

    setStatusText(`Fase 1/3: 🎵 Extrayendo audio en alta fidelidad... (⏱️ 0s)`);

    try {
      transcribeTimerRef.current = setInterval(() => {
        if (reqId !== transcribeReqIdRef.current) return;
        const elapsed = Math.floor((Date.now() - startTs) / 1000);
        if (elapsed < 3) {
          setStatusText(`Fase 1/3: 🎵 Extrayendo audio en alta fidelidad... (⏱️ ${elapsed}s)`);
          setProgressPercent(15 + elapsed * 5);
        } else {
          setStatusText(`Fase 2/3: 🧠 Transcribiendo con IA en ${hardwareLabel}... (⏱️ ${elapsed}s)`);
          setProgressPercent((prev) => (prev < 92 ? prev + 2 : prev));
        }
      }, 1000);

      const res = await invoke<any>("generate_ai_subtitles", {
        videoPath,
        startSeconds,
        endSeconds,
        model: selectedModel,
        language: selectedLanguage,
        style: styleConfig.preset,
        wordsPerPhrase,
        maxLines,
        lineWrapMode,
        positionX: styleConfig.positionX,
        positionY: styleConfig.positionY,
        fontName: styleConfig.fontFamily,
        fontSize: styleConfig.fontSize,
        primaryColor: styleConfig.primaryColor,
        secondaryColor: styleConfig.secondaryColor,
        outlineColor: styleConfig.outlineColor,
        outlineWidth: styleConfig.outlineWidth,
        uppercase: styleConfig.uppercase,
        highlightMode: styleConfig.highlightMode,
        animation: styleConfig.animation,
        aspectRatio: aspectRatio,
        geminiApiKey: selectedModel.startsWith("gemini") ? geminiApiKey.trim() : null,
        groqApiKey: selectedModel.startsWith("groq") ? groqApiKey.trim() : null
      });

      if (transcribeTimerRef.current) {
        clearInterval(transcribeTimerRef.current);
        transcribeTimerRef.current = null;
      }
      if (reqId !== transcribeReqIdRef.current) return;
      const totalElapsed = Math.floor((Date.now() - startTs) / 1000);
      setStatusText(`Fase 3/3: 🎨 Sincronizando palabras y estilos virales Karaoke... (⏱️ ${totalElapsed}s)`);
      setProgressPercent(98);

      if (res && res.success) {
        setRawImportedCues([]);
        setImportedFileName(null);
        setPhrases(res.phrases || []);
        setAssPath(res.ass_path || "");
        setSrtPath(res.srt_path || "");
        const engineLabel = selectedModel.startsWith("groq")
          ? "Groq Cloud Whisper"
          : selectedModel.startsWith("gemini")
          ? "Google Gemini"
          : "IA Whisper Local";
        setProgressPercent(100);
        setStatusText(`✅ ¡Transcripción completada con éxito en ${totalElapsed}s! (${res.total_phrases} frases procesadas con ${engineLabel})`);
        showToast("Subtítulos Generados", `${res.total_phrases} frases procesadas con ${engineLabel}`, "success");
        invoke("send_windows_notification", {
          req: {
            category: "studio_export",
            title: "✨ Subtítulos IA listos",
            body: `${res.total_phrases} frases transcritas con ${engineLabel}`,
            subtext: `Completado en ${totalElapsed}s`,
          },
        }).catch(() => {});

        if (res.phrases && res.phrases.length > 0) {
          setSelectedPhraseIdx(0);
          setSampleText(res.phrases[0].text);
        }
      } else {
        setStatusText("Error en la transcripción");
        showToast("Error Whisper", res?.error || "Error desconocido", "error");
        invoke("send_windows_notification", {
          req: {
            category: "error",
            title: "⚠️ Error en Subtítulos IA",
            body: res?.error || "Error desconocido al transcribir",
          },
        }).catch(() => {});
      }
    } catch (err: any) {
      if (transcribeTimerRef.current) {
        clearInterval(transcribeTimerRef.current);
        transcribeTimerRef.current = null;
      }
      if (reqId !== transcribeReqIdRef.current) return;
      setStatusText(`Error: ${err}`);
      showToast("Error de Transcripción", `${err}`, "error");
      invoke("send_windows_notification", {
        req: {
          category: "error",
          title: "⚠️ Error en Subtítulos IA",
          body: `${err}`,
        },
      }).catch(() => {});
    } finally {
      if (reqId === transcribeReqIdRef.current) {
        setIsTranscribing(false);
      }
    }
  };

  const getEffectiveRange = (targetPhrases: SubtitlePhrase[] = phrases) => {
    if (!standalone) {
      return { start: startSeconds, end: endSeconds };
    }
    const maxEnd = targetPhrases.reduce((max, p) => Math.max(max, p.end), 0);
    return { start: 0, end: Math.max(1, maxEnd) };
  };

  // Re-generate ASS directly from edited phrases and current style config (Zero-latency instant restyling)
  const refreshRealPreview = async (
    targetAssPath?: string | null,
    targetAspect: SubtitleAspectRatio = aspectRatio,
    targetPhraseIdx: number = selectedPhraseIdx ?? 0,
    sourcePhrases: SubtitlePhrase[] = latestPhrasesRef.current
  ) => {
    let resolvedAss = targetAssPath || assPath;
    if (!resolvedAss && sourcePhrases.length > 0) {
      const syncRes = await handleRestyleAss(sourcePhrases, styleConfig, targetAspect);
      if (syncRes?.assPath) {
        resolvedAss = syncRes.assPath;
      }
    }
    if (!resolvedAss) return;

    const p = sourcePhrases[targetPhraseIdx] || sourcePhrases[0];
    let previewTime = 0.5;
    if (p) {
      if (p.words && p.words.length > 0) {
        const w = p.words[Math.min(activeWordIdx, p.words.length - 1)] || p.words[0];
        previewTime = (w.start ?? p.start) + 0.05;
      } else {
        previewTime = (p.start + p.end) / 2;
      }
    }

    const { width, height } = getSubtitleCanvasDims(targetAspect);
    const reqId = ++previewReqIdRef.current;
    setIsRenderingPreview(true);
    try {
      const pngUrl = await invoke<string>("render_subtitle_preview_frame", {
        assPath: resolvedAss,
        timeSeconds: Math.max(0, previewTime),
        width,
        height,
      });
      if (reqId === previewReqIdRef.current) {
        setRealPreviewUrl(pngUrl);
      }
    } catch (e) {
      console.warn("No se pudo renderizar el frame de vista previa real:", e);
    } finally {
      if (reqId === previewReqIdRef.current) {
        setIsRenderingPreview(false);
      }
    }
  };

  const handleRestyleAss = async (
    updatedPhrases = phrases,
    updatedStyle = styleConfig,
    targetAspect = aspectRatio,
    throwOnError = false
  ): Promise<{ assPath: string; srtPath: string } | null> => {
    if (updatedPhrases.length === 0) return null;
    const range = getEffectiveRange(updatedPhrases);
    try {
      const res = await invoke<any>("generate_ai_subtitles", {
        videoPath: "",
        startSeconds: range.start,
        endSeconds: range.end,
        model: selectedModel,
        language: selectedLanguage,
        style: updatedStyle.preset,
        wordsPerPhrase,
        maxLines,
        lineWrapMode,
        positionX: updatedStyle.positionX,
        positionY: updatedStyle.positionY,
        fontName: updatedStyle.fontFamily,
        fontSize: updatedStyle.fontSize,
        primaryColor: updatedStyle.primaryColor,
        secondaryColor: updatedStyle.secondaryColor,
        outlineColor: updatedStyle.outlineColor,
        outlineWidth: updatedStyle.outlineWidth,
        uppercase: updatedStyle.uppercase,
        highlightMode: updatedStyle.highlightMode,
        animation: updatedStyle.animation,
        phrasesJson: JSON.stringify(updatedPhrases),
        aspectRatio: targetAspect,
        geminiApiKey: null,
        groqApiKey: null
      });
      if (res && res.success) {
        setAssPath(res.ass_path);
        setSrtPath(res.srt_path);
        refreshRealPreview(res.ass_path, targetAspect, selectedPhraseIdx ?? 0, updatedPhrases);
        return { assPath: res.ass_path, srtPath: res.srt_path };
      } else if (res && !res.success) {
        console.warn("Restyle error:", res.error);
        if (throwOnError) {
          throw new Error(res.error || "No se pudo generar el archivo .ass de subtítulos");
        }
      }
    } catch (e) {
      console.error("Error al regenerar subtítulos:", e);
      if (throwOnError) throw e;
    }
    return null;
  };

  // Debounced auto-sync for style & line wrapping changes (font, size, colors, outline, lines, etc.) when not dragging
  useEffect(() => {
    if (!isOpen || phrases.length === 0 || isDragging) return;
    if (styleSyncTimerRef.current) clearTimeout(styleSyncTimerRef.current);
    styleSyncTimerRef.current = setTimeout(() => {
      handleRestyleAss(latestPhrasesRef.current, styleConfig, aspectRatio);
    }, 400);
    return () => {
      if (styleSyncTimerRef.current) clearTimeout(styleSyncTimerRef.current);
    };
  }, [styleConfig, maxLines, lineWrapMode, isOpen]);

  const applyImportedCues = async (
    cues: RawSubtitleCue[],
    offsetSec: number,
    splitWords: boolean,
    clipToRange: boolean,
    targetWordsPerPhrase: number,
    fileNameLabel?: string | null,
    syncAss: boolean = true
  ) => {
    const clipDur = Math.max(0.1, endSeconds - startSeconds);
    const built = buildPhrasesFromImportedCues(cues, {
      offsetSeconds: offsetSec,
      splitByWords: splitWords,
      wordsPerPhrase: targetWordsPerPhrase,
      clipToRange: standalone ? false : clipToRange,
      maxDurationSeconds: standalone ? 0 : clipDur,
    });

    setPhrases(built);
    latestPhrasesRef.current = built;
    if (built.length > 0) {
      setSelectedPhraseIdx(0);
      setSampleText(built[0].text);
    } else {
      setAssPath("");
      setSrtPath("");
    }
    setProgressPercent(100);
    const label = fileNameLabel ?? importedFileName ?? "subtítulos";
    setStatusText(
      `📂 Importado "${label}" • ${built.length} frases listas (${cues.length} bloques originales${offsetSec !== 0 ? `, offset ${offsetSec > 0 ? "+" : ""}${offsetSec}s` : ""}).`
    );

    if (syncAss && built.length > 0) {
      await handleRestyleAss(built, styleConfig, aspectRatio);
    }
  };

  const handleImportSubtitleFile = async () => {
    try {
      const picked = await invoke<{ path: string; name: string; content: string } | null>(
        "open_subtitle_file_dialog_and_read"
      );
      if (!picked) return;

      const cues = parseSubtitleContent(picked.content, picked.name);
      if (cues.length === 0) {
        showToast(
          "Archivo vacío o no reconocido",
          "No se encontraron subtítulos válidos en formato SRT, VTT o ASS.",
          "error"
        );
        return;
      }

      // DaVinci Resolve default timeline starts at 01:00:00:00 (3600s)
      const clipDur = Math.max(0.1, endSeconds - startSeconds);
      const detectedDaVinci1h = standalone ? cues[0].start >= 3590 : (cues[0].start >= 3590 && clipDur < 3500);
      const initialOffset = detectedDaVinci1h ? -3600 : 0;

      setRawImportedCues(cues);
      setImportedFileName(picked.name);
      setImportOffsetSec(initialOffset);
      setImportSplitWords(true);
      setImportClipToRange(false);

      await applyImportedCues(
        cues,
        initialOffset,
        true,
        false,
        wordsPerPhrase,
        picked.name,
        true
      );

      showToast(
        "Subtítulos Importados",
        detectedDaVinci1h
          ? `Se cargó ${picked.name} y se aplicó -3600s automáticamente (timecode 01:00:00 de DaVinci).`
          : `Se cargaron ${cues.length} bloques desde ${picked.name}.`,
        "success"
      );
    } catch (err: any) {
      showToast("Error al importar subtítulos", `${err}`, "error");
    }
  };

  // Update a phrase's text from table edit while preserving Whisper word timestamps
  const handlePhraseTextChange = (index: number, newText: string) => {
    const target = phrases[index];
    if (!target) return;
    const newWords = newText.split(/\s+/).filter(Boolean);
    const oldWords = target.words || [];
    const startTime = target.start;
    const endTime = target.end;
    let mappedWords: { word: string; start: number; end: number }[];
    if (oldWords.length === newWords.length && oldWords.length > 0) {
      // Exact word count match (typo fix): preserve original Whisper timestamps
      mappedWords = newWords.map((w, wi) => ({
        word: w,
        start: oldWords[wi].start,
        end: oldWords[wi].end,
      }));
    } else {
      const step = newWords.length > 0 ? Math.max(0.05, (endTime - startTime) / newWords.length) : 0.3;
      mappedWords = newWords.map((w, wi) => ({
        word: w,
        start: Number((startTime + wi * step).toFixed(2)),
        end: Number(Math.min(endTime, startTime + (wi + 1) * step).toFixed(2)),
      }));
    }
    const updated = [...phrases];
    updated[index] = {
      ...target,
      text: newText,
      words: mappedWords,
    };
    setPhrases(updated);
    latestPhrasesRef.current = updated;
    setSampleText(newText);

    // Debounce ASS regeneration by 350ms to keep typing responsive
    if (restyleTimerRef.current) {
      clearTimeout(restyleTimerRef.current);
    }
    restyleTimerRef.current = setTimeout(() => {
      handleRestyleAss(updated, styleConfig);
    }, 350);
  };

  const commitPhrasesUpdate = (updated: SubtitlePhrase[]) => {
    const reindexed = updated.map((p, i) => ({ ...p, index: i + 1 }));
    setPhrases(reindexed);
    latestPhrasesRef.current = reindexed;
    if (restyleTimerRef.current) {
      clearTimeout(restyleTimerRef.current);
    }
    restyleTimerRef.current = setTimeout(() => {
      handleRestyleAss(reindexed, styleConfig);
    }, 250);
  };

  const handleFindReplaceAll = () => {
    const q = findQuery.trim();
    if (!q || phrases.length === 0) return;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "gi");
    let count = 0;
    const updated = phrases.map((p) => {
      if (!regex.test(p.text)) return p;
      regex.lastIndex = 0;
      count += 1;
      const newText = p.text.replace(regex, replaceQuery);
      const newWords = newText.split(/\s+/).filter(Boolean);
      const oldWords = p.words || [];
      const mappedWords =
        oldWords.length === newWords.length && oldWords.length > 0
          ? newWords.map((w, wi) => ({ ...oldWords[wi], word: w }))
          : newWords.map((w, wi) => {
              const step = newWords.length > 0 ? Math.max(0.05, (p.end - p.start) / newWords.length) : 0.3;
              return {
                word: w,
                start: Number((p.start + wi * step).toFixed(2)),
                end: Number(Math.min(p.end, p.start + (wi + 1) * step).toFixed(2)),
              };
            });
      return { ...p, text: newText, words: mappedWords };
    });
    if (count > 0) {
      commitPhrasesUpdate(updated);
      showToast("Reemplazo completado", `Se actualizaron ${count} frase(s)`, "success");
    } else {
      showToast("Sin coincidencias", `No se encontró "${q}" en las frases`, "info");
    }
  };

  const handlePhraseTimeChange = (index: number, field: "start" | "end", rawVal: number) => {
    if (!Number.isFinite(rawVal) || rawVal < 0) return;
    const target = phrases[index];
    if (!target) return;
    const nextStart = field === "start" ? Math.min(rawVal, Math.max(0, target.end - 0.1)) : target.start;
    const nextEnd = field === "end" ? Math.max(rawVal, target.start + 0.1) : target.end;
    const oldSpan = Math.max(0.05, target.end - target.start);
    const newSpan = Math.max(0.1, nextEnd - nextStart);
    const mappedWords = (target.words || []).map((w) => {
      const relS = (w.start - target.start) / oldSpan;
      const relE = (w.end - target.start) / oldSpan;
      return {
        ...w,
        start: Number((nextStart + relS * newSpan).toFixed(2)),
        end: Number((nextStart + relE * newSpan).toFixed(2)),
      };
    });
    const updated = [...phrases];
    updated[index] = {
      ...target,
      start: Number(nextStart.toFixed(2)),
      end: Number(nextEnd.toFixed(2)),
      words: mappedWords,
    };
    commitPhrasesUpdate(updated);
  };

  const handleSplitPhrase = (index: number) => {
    const target = phrases[index];
    if (!target) return;
    const wordsList = (target.words && target.words.length >= 2)
      ? target.words
      : target.text.split(/\s+/).filter(Boolean).map((w, wi, arr) => {
          const step = (target.end - target.start) / Math.max(1, arr.length);
          return {
            word: w,
            start: Number((target.start + wi * step).toFixed(2)),
            end: Number((target.start + (wi + 1) * step).toFixed(2)),
          };
        });
    if (wordsList.length < 2) {
      showToast("No se puede dividir", "La frase debe tener al menos 2 palabras", "info");
      return;
    }
    const mid = Math.floor(wordsList.length / 2);
    const leftWords = wordsList.slice(0, mid);
    const rightWords = wordsList.slice(mid);
    const splitTime = Number(((leftWords[leftWords.length - 1].end + rightWords[0].start) / 2).toFixed(2));
    const leftPhrase: SubtitlePhrase = {
      index: target.index,
      start: target.start,
      end: Math.max(target.start + 0.1, splitTime),
      text: leftWords.map((w) => w.word).join(" "),
      words: leftWords,
    };
    const rightPhrase: SubtitlePhrase = {
      index: target.index + 1,
      start: Math.max(target.start + 0.1, splitTime),
      end: Math.max(splitTime + 0.1, target.end),
      text: rightWords.map((w) => w.word).join(" "),
      words: rightWords,
    };
    const updated = [...phrases];
    updated.splice(index, 1, leftPhrase, rightPhrase);
    commitPhrasesUpdate(updated);
  };

  const handleMergePhraseWithNext = (index: number) => {
    if (index < 0 || index >= phrases.length - 1) return;
    const curr = phrases[index];
    const next = phrases[index + 1];
    const merged: SubtitlePhrase = {
      index: curr.index,
      start: curr.start,
      end: Math.max(curr.end, next.end),
      text: `${curr.text.trim()} ${next.text.trim()}`.trim(),
      words: [...(curr.words || []), ...(next.words || [])],
    };
    const updated = [...phrases];
    updated.splice(index, 2, merged);
    commitPhrasesUpdate(updated);
  };

  const handleDeletePhrase = (index: number) => {
    const updated = phrases.filter((_, i) => i !== index);
    commitPhrasesUpdate(updated);
    if (selectedPhraseIdx === index) {
      setSelectedPhraseIdx(Math.max(0, Math.min(index, updated.length - 1)));
    }
  };

  // Immediate flush on blur
  const handlePhraseInputBlur = () => {
    if (restyleTimerRef.current) {
      clearTimeout(restyleTimerRef.current);
      restyleTimerRef.current = null;
      handleRestyleAss(latestPhrasesRef.current, styleConfig);
    }
  };

  // Select phrase from table
  const handleSelectPhrase = (p: SubtitlePhrase, idx: number) => {
    setSelectedPhraseIdx(idx);
    setSampleText(p.text);
    if (onSeekVideo) {
      onSeekVideo(startSeconds + p.start);
    }
    if (assPath) {
      refreshRealPreview(assPath, aspectRatio, idx);
    }
  };

  // 2D Mouse Dragging on Phone Mockup
  const handlePhonePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!phoneCanvasRef.current) return;
    setIsDragging(true);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    updateCoordsFromPointer(e.clientX, e.clientY);
  };

  const handlePhonePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    updateCoordsFromPointer(e.clientX, e.clientY);
  };

  const handlePhonePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDragging) {
      setIsDragging(false);
      (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
      handleRestyleAss(phrases, styleConfig);
    }
  };

  const updateCoordsFromPointer = (clientX: number, clientY: number) => {
    if (!phoneCanvasRef.current) return;
    const rect = phoneCanvasRef.current.getBoundingClientRect();
    const rx = Math.max(0.08, Math.min(0.92, (clientX - rect.left) / rect.width));
    const ry = Math.max(0.08, Math.min(0.92, (clientY - rect.top) / rect.height));

    setStyleConfig((prev) => ({
      ...prev,
      preset: "custom",
      positionX: Number(rx.toFixed(2)),
      positionY: Number(ry.toFixed(2))
    }));
  };

  const resolveExportDirectory = async (): Promise<string | null> => {
    try {
      const picked = await invoke<string | null>("open_folder_dialog");
      if (picked && picked.trim()) return picked.trim();
      return null;
    } catch {
      if (videoPath) {
        const lastSep = Math.max(videoPath.lastIndexOf("\\"), videoPath.lastIndexOf("/"));
        if (lastSep > 0) return videoPath.slice(0, lastSep);
      }
      try {
        const cfg = await invoke<{ download_dir?: string }>("get_config");
        if (cfg?.download_dir) return cfg.download_dir;
      } catch {}
      return null;
    }
  };

  // Export SRT / ASS to user chosen destination
  const handleExportFiles = async (format: "srt" | "ass") => {
    if (phrases.length === 0 && !assPath) {
      showToast("Sin archivo", "Primero debes transcribir o generar los subtítulos", "info");
      return;
    }
    if (restyleTimerRef.current) {
      clearTimeout(restyleTimerRef.current);
      restyleTimerRef.current = null;
    }
    try {
      let activeAss = assPath;
      let activeSrt = srtPath;
      if (phrases.length > 0) {
        const syncRes = await handleRestyleAss(phrases, styleConfig, aspectRatio, true);
        if (syncRes) {
          activeAss = syncRes.assPath;
          activeSrt = syncRes.srtPath;
        }
      }
      const src = format === "srt" ? activeSrt : activeAss;
      if (!src) {
        showToast("Sin archivo", `No se encontró el archivo .${format}`, "error");
        return;
      }
      const destDir = await resolveExportDirectory();
      if (!destDir) {
        return;
      }
      const sep = destDir.includes("\\") ? "\\" : "/";
      const cleanDir = destDir.replace(/[\\/]+$/, "");
      const fileName = `subtitulos_clip_${Date.now()}.${format}`;
      const defaultDest = `${cleanDir}${sep}${fileName}`;
      await invoke("export_subtitles_to_file", {
        sourcePath: src,
        targetPath: defaultDest
      });
      showToast("Subtítulos Exportados", `Guardado en: ${defaultDest}`, "success");
    } catch (e: any) {
      showToast("Error al exportar", `${e}`, "error");
    }
  };

  // Export ProRes 4444 Transparent MOV for DaVinci Resolve
  const handleExportAlphaMov = async (targetAspect?: SubtitleAspectRatio) => {
    if (phrases.length === 0 && !assPath) {
      showToast(
        "Sin subtítulos",
        standalone
          ? "Primero debes subir un archivo .srt, .vtt o .ass"
          : "Primero debes transcribir o generar los subtítulos con IA",
        "info"
      );
      return;
    }
    if (isExportingAlpha) {
      showToast("En curso", "Ya se está exportando un archivo de subtítulos alfa...", "info");
      return;
    }

    if (restyleTimerRef.current) {
      clearTimeout(restyleTimerRef.current);
      restyleTimerRef.current = null;
    }

    const finalAspect = targetAspect || aspectRatio;
    const { width, height } = getSubtitleCanvasDims(finalAspect);
    const tag = finalAspect.replace(":", "_");
    const finalFps = exportFps === "auto" ? (videoFps || 60) : Number(exportFps) || 60;
    const range = getEffectiveRange(phrases);

    setIsExportingAlpha(true);
    setExportingAspect(finalAspect);
    setAlphaProgress({
      percent: 0,
      current_seconds: 0,
      total_seconds: Math.max(0.1, range.end - range.start),
      fps: 0,
      status: `Sincronizando subtítulos editados y preparando renderizado ProRes 4444...`
    });

    try {
      // FORCED SYNCHRONIZATION: Ensure the ASS file is regenerated with the latest edited phrases and aspect ratio!
      let activeAssPath = assPath;
      if (phrases.length > 0) {
        const syncRes = await handleRestyleAss(phrases, styleConfig, finalAspect, true);
        if (syncRes && syncRes.assPath) {
          activeAssPath = syncRes.assPath;
        }
      }

      if (!activeAssPath) {
        showToast("Error", "No se encontró el archivo de subtítulos para exportar", "error");
        setIsExportingAlpha(false);
        setExportingAspect(null);
        setAlphaProgress(null);
        return;
      }

      let baseName = videoPath ? videoPath.replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, "") : "";
      if (!baseName) {
        const destDir = await resolveExportDirectory();
        if (!destDir) {
          setIsExportingAlpha(false);
          setExportingAspect(null);
          setAlphaProgress(null);
          return;
        }
        const sep = destDir.includes("\\") ? "\\" : "/";
        const cleanStem = importedFileName
          ? importedFileName.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_")
          : standalone
          ? "subtitulos"
          : "clip";
        baseName = `${destDir.replace(/[\\/]+$/, "")}${sep}${cleanStem}`;
      }
      const fileName = `${baseName}_subtitulos_alfa_${tag}_davinci_${Date.now()}.mov`;
      showToast("Exportando Subtítulos", `Generando vídeo transparente ProRes 4444 @ ${Math.round(finalFps)}fps (${finalAspect} ${width}x${height}) para DaVinci...`, "info");
      await invoke("export_subtitles_alpha_clip", {
        assPath: activeAssPath,
        subtitleText: null,
        startSeconds: range.start,
        endSeconds: range.end,
        width: width,
        height: height,
        fps: finalFps,
        outputPath: fileName,
      });
      showToast("¡Subtítulos Transparentes Listos!", `Guardado (${finalAspect} @ ${Math.round(finalFps)}fps): ${fileName}`, "success");
      invoke("send_windows_notification", {
        req: {
          category: "studio_export",
          title: "🎬 Subtítulos Alfa exportados",
          body: fileName.split(/[\\/]/).pop() || fileName,
          subtext: `ProRes 4444 (${finalAspect} @ ${Math.round(finalFps)}fps)`,
        },
      }).catch(() => {});
    } catch (e: any) {
      showToast("Error al exportar", `${e}`, "error");
      invoke("send_windows_notification", {
        req: {
          category: "error",
          title: "⚠️ Error al exportar subtítulos",
          body: `${e}`,
        },
      }).catch(() => {});
    } finally {
      setIsExportingAlpha(false);
      setExportingAspect(null);
      setAlphaProgress(null);
    }
  };

  // Cancel ongoing Alpha MOV export immediately
  const handleCancelAlphaExport = async () => {
    try {
      await invoke("cancel_subtitles_alpha_export");
      showToast("Exportación Cancelada", "Se ha detenido la exportación de subtítulos alfa", "info");
    } catch (e: any) {
      console.warn("Error canceling alpha export:", e);
    } finally {
      setIsExportingAlpha(false);
      setExportingAspect(null);
      setAlphaProgress(null);
    }
  };

  // Apply to Clip Studio
  const handleApply = async () => {
    if (phrases.length === 0 && !assPath) {
      showToast("Atención", "Genera o aplica subtítulos primero", "info");
      return;
    }
    if (restyleTimerRef.current) {
      clearTimeout(restyleTimerRef.current);
      restyleTimerRef.current = null;
    }

    let activeAssPath = assPath;
    let activeSrtPath = srtPath;
    if (phrases.length > 0) {
      const syncRes = await handleRestyleAss(phrases, styleConfig, aspectRatio);
      if (syncRes) {
        activeAssPath = syncRes.assPath;
        activeSrtPath = syncRes.srtPath;
      }
    }

    onApplySubtitles?.(activeAssPath, activeSrtPath, phrases, styleConfig);
    showToast("Subtítulos Aplicados", "Subtítulos incrustados listos para exportar con Clip Pro", "success");
    onClose?.();
  };

  if (!isOpen && !standalone) return null;

  const effectiveRange = getEffectiveRange(phrases);
  const clipDuration = Math.max(0.1, effectiveRange.end - effectiveRange.start);

  // Render Sample Words with highlighting and bounce
  const sampleWords = (styleConfig.uppercase ? sampleText.toUpperCase() : sampleText).split(" ").filter(Boolean);
  const sampleLines = splitWordsIntoLines(sampleWords, maxLines, lineWrapMode, styleConfig.fontSize, aspectRatio);
  const activeWordIdx = sampleWords.length > 0 ? sampleWords.length - 1 : -1;

  const content = (
    <div className={standalone ? "ai-standalone-container" : "ai-modal-container"}>
      {/* MODAL HEADER */}
      <div className="ai-modal-header">
        <div className="ai-modal-title">
          <span>
            {standalone
              ? "💬 Estudio de Subtítulos Alfa (SRT ➔ ProRes 4444)"
              : "✨ Subtítulos con IA (Whisper, Groq & Gemini)"}
          </span>
        </div>
        <div className="ai-modal-hardware-badge">
          <span>
            {standalone
              ? phrases.length > 0
                ? `📄 ${phrases.length} frases • ${clipDuration.toFixed(1)}s`
                : "📂 Sube un archivo .SRT / .VTT / .ASS"
              : selectedModel.startsWith("groq")
              ? "⚡ Groq Cloud Whisper (100% Gratis / ~2s)"
              : selectedModel.startsWith("gemini")
              ? "☁️ Google Gemini Cloud (100% Gratis)"
              : `⚡ ${hardwareInfo}`}
          </span>
        </div>
      </div>

        {/* SUBTABS */}
        <div className="ai-modal-tabs">
          <button
            className={`ai-tab-btn ${activeTab === "transcript" ? "active" : ""}`}
            onClick={() => setActiveTab("transcript")}
          >
            📄 Transcripción & Frases
          </button>
          <button
            className={`ai-tab-btn ${activeTab === "style" ? "active" : ""}`}
            onClick={() => setActiveTab("style")}
          >
            🎨 Diseño & Personalización
          </button>
        </div>

        {/* 2-COLUMN MAIN BODY */}
        <div className="ai-modal-body">
          {/* ================= LEFT COLUMN ================= */}
          <div className="ai-modal-left-col">
            {activeTab === "transcript" && (
              <div className="ai-tab-content">
                {/* CONFIGURATION GROUP */}
                <div className="ai-group-box">
                  <div className="ai-group-title">
                    {standalone ? "Configuración de Subtítulos SRT" : "Configuración"}
                  </div>

                  {standalone ? (
                    <div className="ai-form-grid">
                      <div style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="ai-btn-primary"
                          disabled={isExportingAlpha}
                          onClick={handleImportSubtitleFile}
                          style={{ padding: "8px 14px" }}
                        >
                          📂 {importedFileName ? `Cambiar SRT (${importedFileName})` : "Subir Archivo .SRT / .VTT / .ASS"}
                        </button>
                        <button
                          type="button"
                          className="ai-btn-secondary"
                          disabled={isExportingAlpha}
                          onClick={() => {
                            setWordsPerPhrase(1);
                            setMaxLines(1);
                            setImportSplitWords(true);
                            setStyleConfig((prev) => ({ ...prev, highlightActive: true }));
                            if (rawImportedCues.length > 0) {
                              applyImportedCues(rawImportedCues, importOffsetSec, true, false, 1, importedFileName, true);
                            }
                          }}
                          style={{
                            borderColor: wordsPerPhrase === 1 && importSplitWords ? "var(--accent-theme)" : "#334155",
                            background: wordsPerPhrase === 1 && importSplitWords ? "rgba(56, 189, 248, 0.22)" : undefined,
                            color: wordsPerPhrase === 1 && importSplitWords ? "#7dd3fc" : undefined,
                          }}
                          title="Dividir automáticamente los subtítulos en 1 palabra por bloque (estilo TikTok/Shorts)"
                        >
                          ⚡ Palabra por palabra (1 pal.)
                        </button>
                      </div>

                      <div>
                        <label className="ai-label">🎨 Preset Popular:</label>
                        <select
                          className="ai-select"
                          value={styleConfig.preset}
                          onChange={(e) => handlePresetChange(e.target.value)}
                        >
                          <option value="hormozi">⭐ Hormozi Viral Yellow</option>
                          <option value="mrbeast">🔥 MrBeast Viral Bounce</option>
                          <option value="purple_badge">🟣 Purple Box Badge (Gamer)</option>
                          <option value="kick">🟢 Kick Neón Green</option>
                          <option value="twitch">🟣 Twitch Purple Glitch</option>
                          <option value="classic">⚪ Classic TikTok White</option>
                          <option value="custom">⚙️ Personalizado (Custom)</option>
                        </select>
                      </div>

                      <div>
                        <label className="ai-label">✂ Palabras/Frase:</label>
                        <input
                          type="number"
                          min="1"
                          max="20"
                          className="ai-input"
                          value={wordsPerPhrase}
                          onChange={(e) => {
                            const nextVal = Math.max(1, Math.min(20, parseInt(e.target.value) || 4));
                            setWordsPerPhrase(nextVal);
                            if (rawImportedCues.length > 0 && importSplitWords) {
                              applyImportedCues(
                                rawImportedCues,
                                importOffsetSec,
                                importSplitWords,
                                false,
                                nextVal,
                                importedFileName,
                                true
                              );
                            }
                          }}
                        />
                      </div>

                      <div>
                        <label className="ai-label">📏 Líneas/Frase:</label>
                        <div style={{ display: "flex", gap: "6px" }}>
                          <select
                            className="ai-select"
                            style={{ flex: 1 }}
                            value={maxLines}
                            onChange={(e) => setMaxLines(Math.max(1, Math.min(4, parseInt(e.target.value) || 1)))}
                            title="Número máximo de líneas en pantalla por cada frase (texto centrado)"
                          >
                            <option value={1}>1 línea</option>
                            <option value={2}>2 líneas</option>
                            <option value={3}>3 líneas</option>
                            <option value={4}>4 líneas</option>
                          </select>
                          {maxLines > 1 && (
                            <select
                              className="ai-select"
                              style={{ flex: 1 }}
                              value={lineWrapMode}
                              onChange={(e) => setLineWrapMode(e.target.value === "auto" ? "auto" : "balanced")}
                              title="Equilibrado: reparte las palabras en las líneas elegidas. Auto-ancho: salta de línea según el ancho del texto."
                            >
                              <option value="balanced">⚖️ Equilibrado</option>
                              <option value="auto">📐 Auto-ancho</option>
                            </select>
                          )}
                        </div>
                      </div>

                      <div>
                        <label className="ai-label">📐 Formato de Pantalla:</label>
                        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                          {SUBTITLE_ASPECT_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              className="ai-btn-secondary"
                              style={{
                                flex: "1 1 45%",
                                padding: "6px 8px",
                                fontSize: "12px",
                                fontWeight: 600,
                                borderRadius: "6px",
                                border: "1px solid",
                                cursor: "pointer",
                                borderColor: aspectRatio === opt.value ? "var(--accent-theme)" : "#334155",
                                background: aspectRatio === opt.value ? "rgba(56, 189, 248, 0.25)" : "transparent",
                                color: aspectRatio === opt.value ? "var(--accent-theme)" : "#94a3b8",
                              }}
                              onClick={() => handleToggleAspectRatio(opt.value)}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="ai-label">🎯 Tasa de Fotogramas (FPS):</label>
                        <select
                          className="ai-select"
                          value={exportFps}
                          onChange={(e) => setExportFps(e.target.value === "auto" ? "auto" : parseInt(e.target.value) || 60)}
                        >
                          <option value="auto">⚡ 60 FPS (Recomendado)</option>
                          <option value="60">60 FPS (Ultra Fluido / 60Hz)</option>
                          <option value="50">50 FPS (PAL)</option>
                          <option value="30">30 FPS (Rápido / Edición)</option>
                          <option value="24">24 FPS (Cinemático)</option>
                        </select>
                      </div>

                      <div style={{ display: "flex", alignItems: "flex-end" }}>
                        <label className="ai-checkbox-label">
                          <input
                            type="checkbox"
                            checked={styleConfig.highlightActive}
                            onChange={(e) => setStyleConfig((prev) => ({ ...prev, highlightActive: e.target.checked }))}
                          />
                          <span>Resaltar palabra activa (Hormozi / Shorts)</span>
                        </label>
                      </div>
                    </div>
                  ) : (
                    <>
                  <div className="ai-form-grid">
                    <div>
                      <label className="ai-label">🧠 Modelo de IA:</label>
                      <select
                        className="ai-select"
                        value={selectedModel}
                        onChange={(e) => handleModelChange(e.target.value)}
                      >
                        <optgroup label="⚡ Groq Cloud (OpenAI Whisper en la Nube / 100% Gratis - Ultra Rápido)">
                          <option value="groq-whisper-large-v3">
                            ⚡ Whisper Large v3 (Máxima Precisión SOTA / ~2 segundos)
                          </option>
                          <option value="groq-whisper-large-v3-turbo">
                            🚀 Whisper Large v3 Turbo (Ultra Veloz / Palabra por palabra)
                          </option>
                        </optgroup>
                        <optgroup label="☁️ Google Gemini (Nube / 100% Gratis en Google AI Studio)">
                          <option value="gemini-2.5-flash">
                            ⚡ Gemini 2.5 Flash (Recomendado - Máxima Velocidad y Precisión)
                          </option>
                          <option value="gemini-2.0-flash">
                            🚀 Gemini 2.0 Flash (Rápido y Estable)
                          </option>
                          <option value="gemini-1.5-flash">
                            🪶 Gemini 1.5 Flash (Clásico / Compatible)
                          </option>
                        </optgroup>
                        <optgroup label="🖥️ Whisper Local (Offline / En tu PC)">
                          <option value="large-v3-turbo">
                            Large-v3-Turbo (Máxima Precisión / OpenAI SOTA) {cachedModels.includes("large-v3-turbo") ? "[⚡ Listo]" : "[🌐 Requiere descarga]"}
                          </option>
                          <option value="medium">
                            Medium (Alta fidelidad equilibrada) {cachedModels.includes("medium") ? "[⚡ Listo]" : "[🌐 Requiere descarga]"}
                          </option>
                          <option value="small">
                            Small (Rápido y preciso) {cachedModels.includes("small") ? "[⚡ Listo]" : "[🌐 Requiere descarga]"}
                          </option>
                          <option value="base">
                            Base (Ligero) {cachedModels.includes("base") ? "[⚡ Listo]" : "[🌐 Requiere descarga]"}
                          </option>
                          <option value="tiny">
                            Tiny (Ultra rápido) {cachedModels.includes("tiny") ? "[⚡ Listo]" : "[🌐 Requiere descarga]"}
                          </option>
                        </optgroup>
                      </select>
                    </div>

                    <div>
                      <label className="ai-label">🌐 Idioma:</label>
                      <select
                        className="ai-select"
                        value={selectedLanguage}
                        onChange={(e) => setSelectedLanguage(e.target.value)}
                      >
                        <option value="auto">Auto (Detección automática)</option>
                        <option value="es">Español (es)</option>
                        <option value="en">English (en)</option>
                        <option value="pt">Português (pt)</option>
                      </select>
                    </div>

                    <div>
                      <label className="ai-label">✂ Palabras/Frase:</label>
                      <input
                        type="number"
                        min="1"
                        max="20"
                        className="ai-input"
                        value={wordsPerPhrase}
                        onChange={(e) => {
                          const nextVal = Math.max(1, Math.min(20, parseInt(e.target.value) || 4));
                          setWordsPerPhrase(nextVal);
                          if (rawImportedCues.length > 0 && importSplitWords) {
                            applyImportedCues(
                              rawImportedCues,
                              importOffsetSec,
                              importSplitWords,
                              importClipToRange,
                              nextVal,
                              importedFileName,
                              true
                            );
                          }
                        }}
                      />
                    </div>

                    <div>
                      <label className="ai-label">📏 Líneas/Frase:</label>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <select
                          className="ai-select"
                          style={{ flex: 1 }}
                          value={maxLines}
                          onChange={(e) => setMaxLines(Math.max(1, Math.min(4, parseInt(e.target.value) || 1)))}
                          title="Número máximo de líneas en pantalla por cada frase (texto centrado)"
                        >
                          <option value={1}>1 línea</option>
                          <option value={2}>2 líneas</option>
                          <option value={3}>3 líneas</option>
                          <option value={4}>4 líneas</option>
                        </select>
                        {maxLines > 1 && (
                          <select
                            className="ai-select"
                            style={{ flex: 1 }}
                            value={lineWrapMode}
                            onChange={(e) => setLineWrapMode(e.target.value === "auto" ? "auto" : "balanced")}
                            title="Equilibrado: reparte las palabras en las líneas elegidas. Auto-ancho: salta de línea según el ancho del texto."
                          >
                            <option value="balanced">⚖️ Equilibrado</option>
                            <option value="auto">📐 Auto-ancho</option>
                          </select>
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="ai-label">📐 Formato de Pantalla:</label>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button
                          type="button"
                          className="ai-btn-secondary"
                          style={{
                            flex: 1,
                            padding: "6px 8px",
                            fontSize: "12px",
                            fontWeight: 600,
                            borderRadius: "6px",
                            border: "1px solid",
                            cursor: "pointer",
                            borderColor: aspectRatio === "9:16" ? "var(--accent-theme)" : "#334155",
                            background: aspectRatio === "9:16" ? "rgba(56, 189, 248, 0.25)" : "transparent",
                            color: aspectRatio === "9:16" ? "var(--accent-theme)" : "#94a3b8"
                          }}
                          onClick={() => handleToggleAspectRatio("9:16")}
                        >
                          📱 9:16 (TikTok)
                        </button>
                        <button
                          type="button"
                          className="ai-btn-secondary"
                          style={{
                            flex: 1,
                            padding: "6px 8px",
                            fontSize: "12px",
                            fontWeight: 600,
                            borderRadius: "6px",
                            border: "1px solid",
                            cursor: "pointer",
                            borderColor: aspectRatio === "16:9" ? "var(--accent-theme)" : "#334155",
                            background: aspectRatio === "16:9" ? "rgba(56, 189, 248, 0.25)" : "transparent",
                            color: aspectRatio === "16:9" ? "var(--accent-theme)" : "#94a3b8"
                          }}
                          onClick={() => handleToggleAspectRatio("16:9")}
                        >
                          🖥️ 16:9 (Estándar)
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="ai-label">🎯 Tasa de Fotogramas (FPS):</label>
                      <select
                        className="ai-select"
                        value={exportFps}
                        onChange={(e) => setExportFps(e.target.value === "auto" ? "auto" : parseInt(e.target.value) || 60)}
                      >
                        <option value="auto">⚡ Original ({Math.round(videoFps || 60)} fps del vídeo)</option>
                        <option value="60">60 FPS (Ultra Fluido / 60Hz)</option>
                        <option value="50">50 FPS (PAL)</option>
                        <option value="30">30 FPS (Rápido / Edición)</option>
                        <option value="24">24 FPS (Cinemático)</option>
                      </select>
                    </div>

                    <div style={{ display: "flex", alignItems: "flex-end" }}>
                      <label className="ai-checkbox-label">
                        <input
                          type="checkbox"
                          checked={styleConfig.highlightActive}
                          onChange={(e) => setStyleConfig((prev) => ({ ...prev, highlightActive: e.target.checked }))}
                        />
                        <span>Palabra por palabra (Hormozi / Shorts)</span>
                      </label>
                    </div>
                  </div>

                  {selectedModel.startsWith("groq") && (
                    <div style={{
                      marginTop: "12px",
                      padding: "10px 14px",
                      background: "rgba(249, 115, 22, 0.08)",
                      borderRadius: "8px",
                      border: "1px solid rgba(249, 115, 22, 0.3)"
                    }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                        <label className="ai-label" style={{ margin: 0, color: "#fb923c", fontWeight: 700, display: "flex", alignItems: "center", gap: "6px" }}>
                          <span>⚡ Groq API Key (100% Gratis sin tarjeta):</span>
                        </label>
                        <a
                          href="https://console.groq.com/keys"
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: "12px", color: "#fb923c", textDecoration: "underline", cursor: "pointer" }}
                          onClick={(e) => {
                            e.preventDefault();
                            invoke("open_in_browser", { url: "https://console.groq.com/keys" });
                          }}
                        >
                          Obtener clave gratis en Groq Console ↗
                        </a>
                      </div>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <input
                          type={showGroqApiKey ? "text" : "password"}
                          className="ai-input"
                          placeholder="Pega aquí tu API Key de Groq (gsk_...)"
                          value={groqApiKey}
                          onChange={(e) => handleGroqApiKeyChange(e.target.value)}
                          style={{ flex: 1, fontSize: "12px", fontFamily: "monospace" }}
                        />
                        <button
                          type="button"
                          className="ai-btn-secondary"
                          style={{ padding: "0 10px", fontSize: "14px" }}
                          onClick={() => setShowGroqApiKey(!showGroqApiKey)}
                          title={showGroqApiKey ? "Ocultar clave" : "Mostrar clave"}
                        >
                          {showGroqApiKey ? "🙈" : "👁️"}
                        </button>
                      </div>
                      <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                        ⚡ 0% de uso de CPU/GPU. Transcribe 8 minutos de audio en solo 2 segundos en chips LPU de Groq con Whisper Large v3.
                      </div>
                    </div>
                  )}

                  {selectedModel.startsWith("gemini") && (
                    <div style={{
                      marginTop: "12px",
                      padding: "10px 14px",
                      background: "rgba(56, 189, 248, 0.08)",
                      borderRadius: "8px",
                      border: "1px solid rgba(56, 189, 248, 0.25)"
                    }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                        <label className="ai-label" style={{ margin: 0, color: "var(--accent-theme)", fontWeight: 700, display: "flex", alignItems: "center", gap: "6px" }}>
                          <span>🔑 Gemini API Key (100% Gratis):</span>
                        </label>
                        <a
                          href="https://aistudio.google.com/app/apikey"
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: "12px", color: "#60a5fa", textDecoration: "underline", cursor: "pointer" }}
                          onClick={(e) => {
                            e.preventDefault();
                            invoke("open_in_browser", { url: "https://aistudio.google.com/app/apikey" });
                          }}
                        >
                          Obtener clave gratis en Google AI Studio ↗
                        </a>
                      </div>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <input
                          type={showApiKey ? "text" : "password"}
                          className="ai-input"
                          placeholder="Pega aquí tu API Key de Google (AIzaSy...)"
                          value={geminiApiKey}
                          onChange={(e) => handleGeminiApiKeyChange(e.target.value)}
                          style={{ flex: 1, fontSize: "12px", fontFamily: "monospace" }}
                        />
                        <button
                          type="button"
                          className="ai-btn-secondary"
                          style={{ padding: "0 10px", fontSize: "14px" }}
                          onClick={() => setShowApiKey(!showApiKey)}
                          title={showApiKey ? "Ocultar clave" : "Mostrar clave"}
                        >
                          {showApiKey ? "🙈" : "👁️"}
                        </button>
                      </div>
                      <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                        ⚡ 0% de uso de CPU/GPU en tu equipo. Transcripción ultrarrápida en la nube de Google.
                      </div>
                    </div>
                  )}

                  <div className="ai-segment-info">
                    ⏱ Segmento a procesar: <b>{clipDuration.toFixed(1)} s</b> ({startSeconds.toFixed(1)}s ➔ {endSeconds.toFixed(1)}s)
                  </div>
                    </>
                  )}
                </div>

                {/* PROGRESS & STATUS */}
                <div style={{ margin: "10px 0" }}>
                  <div className="ai-status-text">{statusText}</div>
                  <div className="ai-progress-track">
                    <div className={`ai-progress-fill ${isTranscribing ? "is-active" : ""}`} style={{ width: `${progressPercent}%` }}>
                      {progressPercent > 0 && <span>{progressPercent}%</span>}
                    </div>
                  </div>
                </div>

                {/* DETECTED PHRASES TABLE */}
                <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: "220px" }}>
                  {importedFileName && rawImportedCues.length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        flexWrap: "wrap",
                        padding: "7px 10px",
                        marginBottom: "8px",
                        background: "rgba(56, 189, 248, 0.08)",
                        border: "1px solid rgba(56, 189, 248, 0.28)",
                        borderRadius: "8px",
                        fontSize: "12px",
                      }}
                    >
                      <span style={{ fontWeight: 700, color: "var(--accent-theme)" }} title={importedFileName}>
                        📂 {importedFileName}
                      </span>

                      <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                        <span style={{ color: "var(--text-muted)" }}>Offset (s):</span>
                        <input
                          type="number"
                          step="0.5"
                          className="ai-input"
                          style={{ width: "74px", padding: "3px 6px", fontSize: "12px" }}
                          value={importOffsetSec}
                          onChange={(e) => {
                            const nextOff = parseFloat(e.target.value) || 0;
                            setImportOffsetSec(nextOff);
                            applyImportedCues(
                              rawImportedCues,
                              nextOff,
                              importSplitWords,
                              importClipToRange,
                              wordsPerPhrase,
                              importedFileName,
                              false
                            );
                            if (restyleTimerRef.current) clearTimeout(restyleTimerRef.current);
                            restyleTimerRef.current = setTimeout(() => {
                              applyImportedCues(
                                rawImportedCues,
                                nextOff,
                                importSplitWords,
                                importClipToRange,
                                wordsPerPhrase,
                                importedFileName,
                                true
                              );
                            }, 350);
                          }}
                        />
                        <button
                          type="button"
                          className="ai-btn-secondary"
                          style={{ padding: "2px 7px", fontSize: "12px" }}
                          onClick={() => {
                            setImportOffsetSec(0);
                            applyImportedCues(rawImportedCues, 0, importSplitWords, importClipToRange, wordsPerPhrase, importedFileName, true);
                          }}
                          title="Restablecer offset a 0s"
                        >
                          0s
                        </button>
                        <button
                          type="button"
                          className="ai-btn-secondary"
                          style={{ padding: "2px 7px", fontSize: "12px" }}
                          onClick={() => {
                            setImportOffsetSec(-3600);
                            applyImportedCues(rawImportedCues, -3600, importSplitWords, importClipToRange, wordsPerPhrase, importedFileName, true);
                          }}
                          title="Restar 1 hora (timeline por defecto 01:00:00 de DaVinci Resolve)"
                        >
                          -1h DaVinci
                        </button>
                        {!standalone && startSeconds > 0 && (
                          <button
                            type="button"
                            className="ai-btn-secondary"
                            style={{ padding: "2px 7px", fontSize: "12px" }}
                            onClick={() => {
                              const nextOff = Number((-startSeconds).toFixed(2));
                              setImportOffsetSec(nextOff);
                              applyImportedCues(rawImportedCues, nextOff, importSplitWords, importClipToRange, wordsPerPhrase, importedFileName, true);
                            }}
                            title={`Desplazar según inicio del recorte (-${startSeconds.toFixed(1)}s)`}
                          >
                            -Inicio ({startSeconds.toFixed(1)}s)
                          </button>
                        )}
                      </div>

                      <label style={{ display: "inline-flex", alignItems: "center", gap: "4px", cursor: "pointer", color: "var(--text-main)" }}>
                        <input
                          type="checkbox"
                          checked={importSplitWords}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setImportSplitWords(checked);
                            applyImportedCues(rawImportedCues, importOffsetSec, checked, importClipToRange, wordsPerPhrase, importedFileName, true);
                          }}
                        />
                        <span>✂️ Dividir ({wordsPerPhrase} pal.)</span>
                      </label>

                      {!standalone && (
                        <label style={{ display: "inline-flex", alignItems: "center", gap: "4px", cursor: "pointer", color: "var(--text-main)" }}>
                          <input
                            type="checkbox"
                            checked={importClipToRange}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setImportClipToRange(checked);
                              applyImportedCues(rawImportedCues, importOffsetSec, importSplitWords, checked, wordsPerPhrase, importedFileName, true);
                            }}
                          />
                          <span>⏱️ Solo tramo</span>
                        </label>
                      )}

                      <button
                        type="button"
                        className="ai-btn-secondary"
                        style={{ marginLeft: "auto", padding: "2px 7px", fontSize: "12px" }}
                        onClick={() => {
                          setRawImportedCues([]);
                          setImportedFileName(null);
                        }}
                        title="Ocultar barra de importación"
                      >
                        ✕
                      </button>
                    </div>
                  )}

                  <div className="ai-table-hint" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <span>📝 Frases ({phrases.length}) — Edita texto, tiempos, divide o fusiona:</span>
                  </div>

                  {phrases.length > 0 && (
                    <div style={{ display: "flex", gap: "6px", alignItems: "center", marginBottom: "8px", flexWrap: "wrap" }}>
                      <input
                        type="text"
                        className="ai-table-edit-input"
                        style={{ flex: 1, minWidth: "110px", padding: "5px 8px", border: "1px solid var(--border-color)", borderRadius: "6px" }}
                        placeholder="Buscar texto..."
                        value={findQuery}
                        onChange={(e) => setFindQuery(e.target.value)}
                      />
                      <input
                        type="text"
                        className="ai-table-edit-input"
                        style={{ flex: 1, minWidth: "110px", padding: "5px 8px", border: "1px solid var(--border-color)", borderRadius: "6px" }}
                        placeholder="Reemplazar con..."
                        value={replaceQuery}
                        onChange={(e) => setReplaceQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleFindReplaceAll();
                        }}
                      />
                      <button
                        type="button"
                        className="ai-btn-secondary"
                        style={{ padding: "5px 10px", fontSize: "12px" }}
                        onClick={handleFindReplaceAll}
                        disabled={!findQuery.trim()}
                      >
                        🔁 Reemplazar Todo
                      </button>
                    </div>
                  )}

                  <div className="ai-table-container">
                    <table className="ai-table">
                      <thead>
                        <tr>
                          <th style={{ width: "128px" }}>Inicio / Fin (s)</th>
                          <th>Texto del Subtítulo</th>
                          <th style={{ width: "92px" }}>Acciones</th>
                        </tr>
                      </thead>
                      <tbody>
                        {phrases.length === 0 ? (
                          <tr>
                            <td colSpan={3} style={{ textAlign: "center", color: "var(--text-muted)", padding: "30px" }}>
                              {standalone
                                ? 'No hay subtítulos cargados. Pulsa "📂 Subir Archivo SRT / VTT / ASS" para cargar tu archivo, editarlo palabra por palabra o aplicar un preset.'
                                : 'No hay frases cargadas. Pulsa "Iniciar Transcripción con IA" o importa un archivo `.srt / .vtt / .ass` de DaVinci Resolve.'}
                            </td>
                          </tr>
                        ) : (
                          phrases.map((p, idx) => (
                            <tr
                              key={p.index || idx}
                              className={selectedPhraseIdx === idx ? "selected-row" : ""}
                              onClick={() => handleSelectPhrase(p, idx)}
                            >
                              <td style={{ fontFamily: "monospace", color: "var(--accent-theme)" }} onClick={(e) => e.stopPropagation()}>
                                <div style={{ display: "flex", gap: "3px", alignItems: "center" }}>
                                  <input
                                    type="number"
                                    step={0.05}
                                    min={0}
                                    className="ai-table-edit-input"
                                    style={{ width: "54px", padding: "2px 4px", fontSize: "12px", textAlign: "right" }}
                                    value={p.start}
                                    onChange={(e) => handlePhraseTimeChange(idx, "start", parseFloat(e.target.value))}
                                    title="Inicio (segundos)"
                                  />
                                  <span style={{ opacity: 0.6 }}>–</span>
                                  <input
                                    type="number"
                                    step={0.05}
                                    min={0.1}
                                    className="ai-table-edit-input"
                                    style={{ width: "54px", padding: "2px 4px", fontSize: "12px", textAlign: "right" }}
                                    value={p.end}
                                    onChange={(e) => handlePhraseTimeChange(idx, "end", parseFloat(e.target.value))}
                                    title="Fin (segundos)"
                                  />
                                </div>
                              </td>
                              <td>
                                <input
                                  type="text"
                                  className="ai-table-edit-input"
                                  value={p.text}
                                  onChange={(e) => handlePhraseTextChange(idx, e.target.value)}
                                  onBlur={handlePhraseInputBlur}
                                  onClick={(e) => e.stopPropagation()}
                                />
                              </td>
                              <td onClick={(e) => e.stopPropagation()}>
                                <div style={{ display: "flex", gap: "4px", justifyContent: "center" }}>
                                  <button
                                    type="button"
                                    className="ai-btn-secondary"
                                    style={{ padding: "2px 6px", fontSize: "12px" }}
                                    title="Dividir frase en dos"
                                    onClick={() => handleSplitPhrase(idx)}
                                  >
                                    ✂️
                                  </button>
                                  <button
                                    type="button"
                                    className="ai-btn-secondary"
                                    style={{ padding: "2px 6px", fontSize: "12px" }}
                                    title="Unir con la siguiente frase"
                                    disabled={idx >= phrases.length - 1}
                                    onClick={() => handleMergePhraseWithNext(idx)}
                                  >
                                    🔗
                                  </button>
                                  <button
                                    type="button"
                                    className="ai-btn-secondary"
                                    style={{ padding: "2px 6px", fontSize: "12px", color: "#f87171" }}
                                    title="Eliminar frase"
                                    onClick={() => handleDeletePhrase(idx)}
                                  >
                                    🗑️
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {activeTab === "style" && (
              <div className="ai-tab-content">
                {/* PRESETS */}
                <div className="ai-group-box">
                  <div className="ai-group-title">🎨 Plantillas de Estilo Populares</div>
                  <select
                    className="ai-select"
                    value={styleConfig.preset}
                    onChange={(e) => handlePresetChange(e.target.value)}
                  >
                    <option value="hormozi">⭐ Hormozi Viral Yellow (Impact + Amarillo + Contorno)</option>
                    <option value="purple_badge">🟣 Purple Box Badge (Estilo Gamer / Streamer)</option>
                    <option value="kick">🟢 Kick Neón Green (Impact + Verde Kick)</option>
                    <option value="twitch">🟣 Twitch Purple Glitch (Montserrat + Morado)</option>
                    <option value="classic">⚪ Classic TikTok White (Plus Jakarta + Blanco)</option>
                    <option value="mrbeast">🔥 MrBeast Viral Bounce (Impact + Cian + Pop-in Bounce)</option>
                    <option value="custom">⚙️ Personalizado (Custom)</option>
                  </select>
                </div>

                {/* TYPOGRAPHY */}
                <div className="ai-group-box">
                  <div className="ai-group-title">🔤 Tipografía y Formato de Texto</div>
                  <div className="ai-form-grid">
                    <div>
                      <label className="ai-label">Fuente / Tipografía:</label>
                      <select
                        className="ai-select"
                        value={styleConfig.fontFamily}
                        onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", fontFamily: e.target.value }))}
                      >
                        <optgroup label="🔥 TikTok / Reels / CapCut (Más usadas)">
                          <option value="Poppins">Poppins (TikTok Pill / Viral)</option>
                          <option value="Montserrat">Montserrat (CapCut / Hormozi)</option>
                          <option value="Impact">Impact (Viral Shorts Clásica)</option>
                          <option value="Anton">Anton (YouTube / Impacto Pro)</option>
                          <option value="Bebas Neue">Bebas Neue (Reels / Condensada)</option>
                          <option value="Archivo Black">Archivo Black (Titular Ancho)</option>
                          <option value="Rubik">Rubik (Redondeada / Moderna)</option>
                          <option value="Outfit">Outfit (Limpia / Moderna)</option>
                          <option value="Roboto">Roboto (Limpia / Shorts)</option>
                        </optgroup>
                        <optgroup label="🎮 Gaming / MrBeast / Cómic">
                          <option value="Komika Axis">Komika Axis (MrBeast / Gaming)</option>
                          <option value="Bangers">Bangers (Cómic / Meme)</option>
                          <option value="Luckiest Guy">Luckiest Guy (Cartoon)</option>
                          <option value="Titan One">Titan One (Gruesa / Humor)</option>
                        </optgroup>
                        <optgroup label="🎬 Editorial / Vlog / Manuscrita">
                          <option value="Oswald">Oswald (Editorial / Datos)</option>
                          <option value="Playfair Display">Playfair Display (Elegante)</option>
                          <option value="Permanent Marker">Permanent Marker (Rotulador)</option>
                          <option value="Caveat">Caveat (A Mano)</option>
                        </optgroup>
                        <optgroup label="🖥️ Sistema Windows">
                          <option value="Arial Black">Arial Black (Bold)</option>
                          <option value="Plus Jakarta Sans">Plus Jakarta Sans (Clean)</option>
                          <option value="Segoe UI">Segoe UI</option>
                          <option value="Trebuchet MS">Trebuchet MS</option>
                          <option value="Verdana">Verdana</option>
                        </optgroup>
                      </select>
                    </div>

                    <div>
                      <label className="ai-label">Tamaño de Fuente (px):</label>
                      <input
                        type="number"
                        min="20"
                        max="140"
                        className="ai-input"
                        value={styleConfig.fontSize}
                        onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", fontSize: parseInt(e.target.value) || 68 }))}
                      />
                    </div>

                    <div>
                      <label className="ai-checkbox-label">
                        <input
                          type="checkbox"
                          checked={styleConfig.uppercase}
                          onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", uppercase: e.target.checked }))}
                        />
                        <span>Convertir a MAYÚSCULAS (Estilo viral)</span>
                      </label>
                    </div>

                    <div>
                      <label className="ai-checkbox-label">
                        <input
                          type="checkbox"
                          checked={styleConfig.highlightActive}
                          onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", highlightActive: e.target.checked }))}
                        />
                        <span>Resaltar palabra clave activa</span>
                      </label>
                    </div>
                  </div>

                  <div className="ai-form-grid" style={{ marginTop: "8px" }}>
                    <div>
                      <label className="ai-label">Modo de Resalte:</label>
                      <select
                        className="ai-select"
                        value={styleConfig.highlightMode}
                        onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", highlightMode: e.target.value as any }))}
                      >
                        <option value="text_color">🔤 Texto Coloreado (Hormozi / Clásico)</option>
                        <option value="box">🏷️ Píldora / Caja de Fondo (Badge Gamer)</option>
                      </select>
                    </div>

                    <div>
                      <label className="ai-label">Animación Palabra Activa (Estilo MrBeast):</label>
                      <select
                        className="ai-select"
                        value={styleConfig.animation}
                        onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", animation: e.target.value as any }))}
                      >
                        <option value="bounce">🔥 Pop-in / Bounce (Rebote Elástico MrBeast)</option>
                        <option value="pop_in">⚡ Pop-in Zoom (Escalado Suave 120%)</option>
                        <option value="none">Sin Animación (Plano)</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* COLORS & BORDER */}
                <div className="ai-group-box">
                  <div className="ai-group-title">🎨 Paleta de Colores y Borde</div>
                  <div className="ai-form-grid">
                    <div>
                      <label className="ai-label">Color Principal (Texto):</label>
                      <div className="ai-color-picker-row">
                        <input
                          type="color"
                          className="ai-color-btn"
                          value={styleConfig.primaryColor}
                          onFocus={() => setActiveColorField("primaryColor")}
                          onChange={(e) => {
                            setActiveColorField("primaryColor");
                            setStyleConfig((prev) => ({ ...prev, preset: "custom", primaryColor: e.target.value.toUpperCase() }));
                          }}
                        />
                        <input
                          type="text"
                          className="ai-hex-input"
                          value={styleConfig.primaryColor}
                          onFocus={() => setActiveColorField("primaryColor")}
                          onChange={(e) => {
                            setActiveColorField("primaryColor");
                            setStyleConfig((prev) => ({ ...prev, preset: "custom", primaryColor: e.target.value.toUpperCase() }));
                          }}
                        />
                        <SaveColorButton
                          color={styleConfig.primaryColor}
                          isSaved={savedColors.includes(normalizeHexColor(styleConfig.primaryColor) || "")}
                          onSave={(hex) => {
                            saveColor(hex);
                            showToast("Color Guardado", `${hex.toUpperCase()} añadido a tus colores favoritos.`, "success");
                          }}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="ai-label">Color de Resalte / Badge:</label>
                      <div className="ai-color-picker-row">
                        <input
                          type="color"
                          className="ai-color-btn"
                          value={styleConfig.secondaryColor}
                          onFocus={() => setActiveColorField("secondaryColor")}
                          onChange={(e) => {
                            setActiveColorField("secondaryColor");
                            setStyleConfig((prev) => ({ ...prev, preset: "custom", secondaryColor: e.target.value.toUpperCase() }));
                          }}
                        />
                        <input
                          type="text"
                          className="ai-hex-input"
                          value={styleConfig.secondaryColor}
                          onFocus={() => setActiveColorField("secondaryColor")}
                          onChange={(e) => {
                            setActiveColorField("secondaryColor");
                            setStyleConfig((prev) => ({ ...prev, preset: "custom", secondaryColor: e.target.value.toUpperCase() }));
                          }}
                        />
                        <SaveColorButton
                          color={styleConfig.secondaryColor}
                          isSaved={savedColors.includes(normalizeHexColor(styleConfig.secondaryColor) || "")}
                          onSave={(hex) => {
                            saveColor(hex);
                            showToast("Color Guardado", `${hex.toUpperCase()} añadido a tus colores favoritos.`, "success");
                          }}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="ai-label">Color del Contorno / Borde:</label>
                      <div className="ai-color-picker-row">
                        <input
                          type="color"
                          className="ai-color-btn"
                          value={styleConfig.outlineColor}
                          onFocus={() => setActiveColorField("outlineColor")}
                          onChange={(e) => {
                            setActiveColorField("outlineColor");
                            setStyleConfig((prev) => ({ ...prev, preset: "custom", outlineColor: e.target.value.toUpperCase() }));
                          }}
                        />
                        <input
                          type="text"
                          className="ai-hex-input"
                          value={styleConfig.outlineColor}
                          onFocus={() => setActiveColorField("outlineColor")}
                          onChange={(e) => {
                            setActiveColorField("outlineColor");
                            setStyleConfig((prev) => ({ ...prev, preset: "custom", outlineColor: e.target.value.toUpperCase() }));
                          }}
                        />
                        <SaveColorButton
                          color={styleConfig.outlineColor}
                          isSaved={savedColors.includes(normalizeHexColor(styleConfig.outlineColor) || "")}
                          onSave={(hex) => {
                            saveColor(hex);
                            showToast("Color Guardado", `${hex.toUpperCase()} añadido a tus colores favoritos.`, "success");
                          }}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="ai-label">Grosor del Contorno:</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        max="15"
                        className="ai-input"
                        value={styleConfig.outlineWidth}
                        onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", outlineWidth: parseFloat(e.target.value) || 0 }))}
                      />
                    </div>
                  </div>

                  <SavedColorPalette
                    savedColors={savedColors}
                    activeColor={styleConfig[activeColorField]}
                    targets={[
                      { id: "primaryColor", label: "Texto" },
                      { id: "secondaryColor", label: "Resalte" },
                      { id: "outlineColor", label: "Borde" },
                    ]}
                    activeTargetId={activeColorField}
                    onSelectTarget={(id) =>
                      setActiveColorField(id as "primaryColor" | "secondaryColor" | "outlineColor")
                    }
                    onApplyColor={(hex) =>
                      setStyleConfig((prev) => ({ ...prev, preset: "custom", [activeColorField]: hex }))
                    }
                    onRemoveColor={deleteColor}
                    onSaveActiveColor={() => {
                      const hex = styleConfig[activeColorField];
                      saveColor(hex);
                      showToast("Color Guardado", `${hex.toUpperCase()} añadido a tus colores favoritos.`, "success");
                    }}
                  />
                </div>

                {/* 2D POSITIONING */}
                <div className="ai-group-box">
                  <div className="ai-group-title">📍 Posición Libre en Pantalla (Arrastre 2D o Sliders)</div>

                  <div className="ai-form-grid" style={{ marginBottom: "8px" }}>
                    <div>
                      <label className="ai-label">Zona de Posicionamiento:</label>
                      <select
                        className="ai-select"
                        value={
                          styleConfig.positionY === 0.8 && styleConfig.positionX === 0.5
                            ? "bottom"
                            : styleConfig.positionY === 0.75 && styleConfig.positionX === 0.5
                            ? "youtube_shorts"
                            : styleConfig.positionY === 0.88 && styleConfig.positionX === 0.5
                            ? "youtube_16_9"
                            : styleConfig.positionY === 0.5 && styleConfig.positionX === 0.5
                            ? "center"
                            : styleConfig.positionY === 0.2 && styleConfig.positionX === 0.5
                            ? "top"
                            : "custom"
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === "bottom") {
                            setStyleConfig((p) => ({ ...p, positionX: 0.5, positionY: 0.8 }));
                            setSafeZonePlatform("tiktok");
                          } else if (val === "youtube_shorts") {
                            setStyleConfig((p) => ({ ...p, positionX: 0.5, positionY: 0.75 }));
                            setSafeZonePlatform("youtube");
                          } else if (val === "youtube_16_9") {
                            setStyleConfig((p) => ({ ...p, positionX: 0.5, positionY: 0.88 }));
                            setSafeZonePlatform("youtube");
                          } else if (val === "center") {
                            setStyleConfig((p) => ({ ...p, positionX: 0.5, positionY: 0.5 }));
                          } else if (val === "top") {
                            setStyleConfig((p) => ({ ...p, positionX: 0.5, positionY: 0.2 }));
                          }
                        }}
                      >
                        <option value="bottom">Inferior (Zona Segura TikTok / Reels - 80%)</option>
                        <option value="youtube_shorts">YouTube Shorts (Zona Segura - 75%)</option>
                        <option value="youtube_16_9">YouTube Horizontal 16:9 (88%)</option>
                        <option value="center">Centro de la pantalla (50%)</option>
                        <option value="top">Superior (20%)</option>
                        <option value="custom">Personalizada (Arrastra libremente en el móvil)</option>
                      </select>
                    </div>

                    <div>
                      <label className="ai-label">Alineación del Texto:</label>
                      <select
                        className="ai-select"
                        value={styleConfig.alignment}
                        onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", alignment: parseInt(e.target.value) || 2 }))}
                      >
                        <option value={2}>Centro (Recomendado)</option>
                        <option value={1}>Izquierda</option>
                        <option value={3}>Derecha</option>
                      </select>
                    </div>
                  </div>

                  <div className="ai-slider-row">
                    <label className="ai-label" style={{ width: "130px" }}>Altura Vertical (Y %):</label>
                    <input
                      type="range"
                      min="8"
                      max="92"
                      value={Math.round(styleConfig.positionY * 100)}
                      onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", positionY: Number((parseInt(e.target.value) / 100).toFixed(2)) }))}
                      className="ai-slider"
                    />
                    <span className="ai-slider-val">{Math.round(styleConfig.positionY * 100)} %</span>
                  </div>

                  <div className="ai-slider-row" style={{ marginTop: "6px" }}>
                    <label className="ai-label" style={{ width: "130px" }}>Posición Horizontal (X %):</label>
                    <input
                      type="range"
                      min="8"
                      max="92"
                      value={Math.round(styleConfig.positionX * 100)}
                      onChange={(e) => setStyleConfig((prev) => ({ ...prev, preset: "custom", positionX: Number((parseInt(e.target.value) / 100).toFixed(2)) }))}
                      className="ai-slider"
                    />
                    <span className="ai-slider-val">{Math.round(styleConfig.positionX * 100)} %</span>
                    <button
                      type="button"
                      className="ai-center-btn"
                      onClick={() => setStyleConfig((prev) => ({ ...prev, positionX: 0.5 }))}
                    >
                      ↺ Centrar
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ================= RIGHT COLUMN (LIVE PREVIEW) ================= */}
          <div className="ai-modal-right-col">
            <div className="ai-preview-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>Previsualización en Vivo ({aspectRatio})</span>
              <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                {SUBTITLE_ASPECT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    style={{
                      padding: "2px 8px",
                      fontSize: "12px",
                      fontWeight: 600,
                      borderRadius: "4px",
                      border: "1px solid",
                      cursor: "pointer",
                      borderColor: aspectRatio === opt.value ? "var(--accent-theme)" : "#334155",
                      background: aspectRatio === opt.value ? "rgba(56, 189, 248, 0.25)" : "transparent",
                      color: aspectRatio === opt.value ? "var(--accent-theme)" : "#94a3b8",
                    }}
                    onClick={() => handleToggleAspectRatio(opt.value)}
                  >
                    {opt.short}
                  </button>
                ))}
              </div>
            </div>

            <div
              className={`ai-phone-canvas ${aspectRatio === "16:9" ? "aspect-16-9" : "aspect-9-16"} ${isDragging ? "dragging" : ""}`}
              style={
                aspectRatio === "4:5"
                  ? { aspectRatio: "4 / 5", width: "min(100%, 340px)" }
                  : aspectRatio === "1:1"
                  ? { aspectRatio: "1 / 1", width: "min(100%, 360px)" }
                  : undefined
              }
              ref={phoneCanvasRef}
              onPointerDown={handlePhonePointerDown}
              onPointerMove={handlePhonePointerMove}
              onPointerUp={handlePhonePointerUp}
              title="Arrastra con el ratón directamente sobre la pantalla para posicionar el subtítulo"
            >
              {/* Background frame or gradient */}
              {videoFrameUrl ? (
                <img src={videoFrameUrl} alt="Frame" className="ai-phone-bg-img" />
              ) : (
                <div className="ai-phone-bg-gradient" />
              )}

              {/* TikTok / Reels / YouTube Shorts Safe Zones (only in 9:16) */}
              {showSafeZones && aspectRatio === "9:16" && (
                <>
                  <div
                    className="ai-safe-zone-top"
                    style={safeZonePlatform === "youtube" ? { height: "10%" } : undefined}
                  >
                    <span>{safeZonePlatform === "youtube" ? "Zona Segura Superior (YouTube Shorts)" : "Zona Segura Superior"}</span>
                  </div>
                  <div
                    className="ai-safe-zone-right"
                    style={safeZonePlatform === "youtube" ? { width: "16%" } : undefined}
                  />
                  <div
                    className="ai-safe-zone-bottom"
                    style={safeZonePlatform === "youtube" ? { height: "22%" } : undefined}
                  >
                    <span>{safeZonePlatform === "youtube" ? "Zona Peligrosa (UI YouTube Shorts)" : "Zona Peligrosa (Botones TikTok)"}</span>
                  </div>
                </>
              )}

              {/* Title safe margins for 16:9 */}
              {showSafeZones && aspectRatio === "16:9" && (
                <>
                  <div className="ai-safe-zone-16-9" title="Margen seguro de títulos (Title Safe)">
                    <span>{safeZonePlatform === "youtube" ? "Margen Seguro YouTube 16:9" : "Margen Seguro 16:9"}</span>
                  </div>
                  {safeZonePlatform === "youtube" && (
                    <div className="ai-safe-zone-bottom" style={{ height: "12%" }}>
                      <span>Barra de controles YouTube</span>
                    </div>
                  )}
                </>
              )}

              {/* Real FFmpeg + libass rendered frame overlay (when available and not dragging) */}
              {useRealPreviewOverlay && realPreviewUrl && !isDragging ? (
                <img
                  src={realPreviewUrl}
                  alt="Vista previa exacta DaVinci"
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    pointerEvents: "none",
                    zIndex: 3,
                  }}
                />
              ) : (
                /* Instant CSS Subtitle Drag Box (used while dragging or before first FFmpeg render) */
                <div
                  className="ai-subtitle-drag-element"
                  style={{
                    top: `${styleConfig.positionY * 100}%`,
                    left: `${styleConfig.positionX * 100}%`,
                    fontFamily: styleConfig.fontFamily,
                    fontSize: aspectRatio === "16:9"
                      ? `${Math.max(6, Number(((styleConfig.fontSize >= 64 ? styleConfig.fontSize * 0.75 : styleConfig.fontSize) * (340 / 1920)).toFixed(1)))}px`
                      : `${Math.max(6, Number((styleConfig.fontSize * (260 / 1080)).toFixed(1)))}px`,
                    textAlign: "center",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: "2px",
                    textShadow: `0 0 ${styleConfig.outlineWidth}px ${styleConfig.outlineColor}, 0 2px 4px rgba(0,0,0,0.8)`
                  }}
                >
                  {(() => {
                    let globalIdx = 0;
                    return sampleLines.map((lineWords, lineIdx) => (
                      <div
                        key={lineIdx}
                        style={{
                          display: "flex",
                          flexWrap: "nowrap",
                          justifyContent: "center",
                          alignItems: "center",
                        }}
                      >
                        {lineWords.map((word) => {
                          const i = globalIdx++;
                          const isActive = styleConfig.highlightActive && (i === activeWordIdx || sampleWords.length === 1);
                          if (isActive) {
                            if (styleConfig.highlightMode === "box") {
                              return (
                                <span
                                  key={i}
                                  className={`ai-badge-word ${styleConfig.animation === "bounce" ? "bounce-anim" : styleConfig.animation === "pop_in" ? "pop-anim" : ""}`}
                                  style={{
                                    backgroundColor: styleConfig.secondaryColor,
                                    color: styleConfig.primaryColor,
                                    padding: "2px 6px",
                                    borderRadius: "5px",
                                    margin: "0 2px"
                                  }}
                                >
                                  {word}
                                </span>
                              );
                            } else {
                              return (
                                <span
                                  key={i}
                                  className={`ai-color-word ${styleConfig.animation === "bounce" ? "bounce-anim" : styleConfig.animation === "pop_in" ? "pop-anim" : ""}`}
                                  style={{
                                    color: styleConfig.secondaryColor,
                                    margin: "0 2px"
                                  }}
                                >
                                  {word}
                                </span>
                              );
                            }
                          }
                          return (
                            <span
                              key={i}
                              style={{
                                color: styleConfig.primaryColor,
                                margin: "0 2px"
                              }}
                            >
                              {word}
                            </span>
                          );
                        })}
                      </div>
                    ));
                  })()}
                </div>
              )}

              {isRenderingPreview && (
                <div
                  style={{
                    position: "absolute",
                    top: "6px",
                    left: "6px",
                    fontSize: "12px",
                    fontWeight: 700,
                    color: "var(--accent-theme)",
                    background: "rgba(15, 23, 42, 0.85)",
                    border: "1px solid rgba(56, 189, 248, 0.4)",
                    padding: "2px 6px",
                    borderRadius: "4px",
                    pointerEvents: "none",
                    zIndex: 5,
                  }}
                >
                  ⏳ Renderizando frame real...
                </div>
              )}

              {/* Coordinates overlay indicator */}
              <div className="ai-coords-indicator">
                X:{Math.round(styleConfig.positionX * 100)}% Y:{Math.round(styleConfig.positionY * 100)}%
              </div>
            </div>

            {/* Controls under phone */}
            <div className="ai-preview-controls">
              <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
                <button
                  type="button"
                  className="ai-btn-secondary"
                  disabled={phrases.length === 0 || isRenderingPreview}
                  onClick={() => {
                    setShowRealPreviewModal(true);
                    refreshRealPreview(assPath, aspectRatio, selectedPhraseIdx ?? 0);
                  }}
                  style={{
                    flex: 1,
                    padding: "6px 10px",
                    fontSize: "12px",
                    fontWeight: 700,
                    background: "rgba(56, 189, 248, 0.14)",
                    borderColor: "var(--accent-theme)",
                    color: "#e0f2fe",
                    cursor: phrases.length === 0 ? "not-allowed" : "pointer",
                  }}
                  title="Abre una ventana grande con el render exacto de FFmpeg (idéntico a DaVinci Resolve)"
                >
                  🔍 Ver Preview Real en Grande (Render)
                </button>
              </div>

              <label className="ai-checkbox-label" style={{ marginBottom: "6px" }}>
                <input
                  type="checkbox"
                  checked={useRealPreviewOverlay}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setUseRealPreviewOverlay(next);
                    if (next && !realPreviewUrl && phrases.length > 0) {
                      refreshRealPreview(assPath, aspectRatio, selectedPhraseIdx ?? 0);
                    }
                  }}
                />
                <span>🎯 Usar render exacto FFmpeg en el preview</span>
              </label>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: "6px", flexWrap: "wrap" }}>
                <label className="ai-checkbox-label" style={{ marginBottom: 0 }}>
                  <input
                    type="checkbox"
                    checked={showSafeZones}
                    onChange={(e) => setShowSafeZones(e.target.checked)}
                  />
                  <span>Mostrar guías de zonas seguras</span>
                </label>
                {showSafeZones && (
                  <select
                    className="ai-select"
                    style={{ width: "auto", padding: "2px 8px", fontSize: "11.5px" }}
                    value={safeZonePlatform}
                    onChange={(e) => setSafeZonePlatform(e.target.value as "tiktok" | "youtube")}
                    title="Plataforma de referencia para las guías de zona segura"
                  >
                    <option value="tiktok">TikTok / Reels</option>
                    <option value="youtube">YouTube / Shorts</option>
                  </select>
                )}
              </div>

              <div style={{ display: "flex", gap: "6px", alignItems: "center", marginBottom: "6px" }}>
                <span style={{ fontSize: "12px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>Texto prueba:</span>
                <input
                  type="text"
                  className="ai-input"
                  style={{ flex: 1, padding: "4px 8px", fontSize: "12px" }}
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                />
              </div>

              <div className="ai-drag-tip">
                💡 Puedes arrastrar el texto con el ratón directamente sobre el teléfono para cambiar su altura y posición.
              </div>
            </div>
          </div>
        </div>

        {/* Banner de progreso de exportación alfa */}
        {isExportingAlpha && (
          <div style={{
            background: "rgba(168, 85, 247, 0.15)",
            borderTop: "1px solid var(--accent-theme)",
            padding: "8px 20px",
            display: "flex",
            flexDirection: "column",
            gap: "5px"
          }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px", color: "#e9d5ff", fontWeight: 700 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span>⏳ {alphaProgress?.status || "Exportando vídeo ProRes 4444 transparente..."}</span>
                <button
                  type="button"
                  onClick={handleCancelAlphaExport}
                  style={{
                    background: "rgba(239, 68, 68, 0.2)",
                    border: "1px solid #ef4444",
                    color: "#fca5a5",
                    fontSize: "12px",
                    fontWeight: 700,
                    padding: "2px 10px",
                    borderRadius: "4px",
                    cursor: "pointer",
                    transition: "all 0.2s ease"
                  }}
                  title="Detener inmediatamente la exportación de subtítulos alfa"
                >
                  🛑 Cancelar Exportación
                </button>
              </div>
              <span style={{ fontFamily: "monospace", fontSize: "13px", color: "var(--accent-theme)", fontWeight: 800 }}>
                {alphaProgress ? `${alphaProgress.percent.toFixed(1)}%` : "0%"}
              </span>
            </div>
            <div style={{ height: "6px", background: "rgba(255, 255, 255, 0.1)", borderRadius: "3px", overflow: "hidden" }}>
              <div style={{
                height: "100%",
                background: "var(--accent-theme)",
                width: `${alphaProgress ? Math.max(2, alphaProgress.percent) : 2}%`,
                transition: "width 0.25s ease"
              }} />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: "var(--text-muted)" }}>
              <span>{alphaProgress ? `Tiempo procesado: ${Math.floor(alphaProgress.current_seconds / 60)}:${Math.floor(alphaProgress.current_seconds % 60).toString().padStart(2, "0")} / ${Math.floor(alphaProgress.total_seconds / 60)}:${Math.floor(alphaProgress.total_seconds % 60).toString().padStart(2, "0")}` : "Iniciando FFmpeg..."}</span>
              <span>{alphaProgress && alphaProgress.fps > 0 ? `⚡ Velocidad: ${alphaProgress.fps.toFixed(1)} fps` : "Códec: Apple ProRes 4444 (Alfa Transparente)"}</span>
            </div>
          </div>
        )}

        {/* MODAL BOTTOM BAR */}
        <div className="ai-modal-footer">
          <div className="ai-modal-footer-left">
            {!standalone && (
              <button
                type="button"
                className="ai-btn-primary"
                disabled={isTranscribing || isExportingAlpha}
                onClick={handleStartTranscription}
              >
                {isTranscribing ? "⏳ Transcribiendo..." : "🚀 Iniciar Transcripción con IA"}
              </button>
            )}
            {!standalone && (
              <button
                type="button"
                className="ai-btn-secondary"
                disabled={isTranscribing || isExportingAlpha}
                onClick={handleImportSubtitleFile}
                title="Cargar subtítulos (.srt, .vtt, .ass) para editarlos, hacerlos palabra por palabra o exportarlos con Alfa"
              >
                Importar SRT / VTT / ASS
              </button>
            )}
            {(!standalone || isExportingAlpha) && (
              <button
                type="button"
                className="ai-btn-secondary"
                disabled={!isTranscribing && !isExportingAlpha}
                onClick={
                  isExportingAlpha
                    ? handleCancelAlphaExport
                    : () => {
                        transcribeReqIdRef.current += 1;
                        if (transcribeTimerRef.current) {
                          clearInterval(transcribeTimerRef.current);
                          transcribeTimerRef.current = null;
                        }
                        setIsTranscribing(false);
                        setStatusText("Transcripción cancelada por el usuario.");
                      }
                }
                style={isExportingAlpha ? { borderColor: "#ef4444", color: "#fca5a5" } : {}}
                title={isExportingAlpha ? "Cancelar exportación de subtítulos" : "Cancelar transcripción"}
              >
                {isExportingAlpha ? "🛑 Cancelar Exportación" : "✕ Cancelar"}
              </button>
            )}
          </div>

          <div className="ai-modal-footer-right">
            <button
              type="button"
              className={aspectRatio === "16:9" ? "ai-btn-primary" : "ai-btn-secondary"}
              disabled={isExportingAlpha}
              onClick={() => handleExportAlphaMov("16:9")}
              title="Exportar vídeo ProRes 4444 horizontal 16:9 (1920x1080) con fondo transparente para tu editor de vídeo"
            >
              {isExportingAlpha && exportingAspect === "16:9"
                ? `Exportando Alfa (${alphaProgress ? Math.round(alphaProgress.percent) : 0}%)...`
                : "Exportar Alfa 16:9 (.mov ProRes)"}
            </button>
            <button
              type="button"
              className={aspectRatio === "9:16" ? "ai-btn-primary" : "ai-btn-secondary"}
              disabled={isExportingAlpha}
              onClick={() => handleExportAlphaMov("9:16")}
              title="Exportar vídeo ProRes 4444 vertical 9:16 (1080x1920) con fondo transparente para TikTok / Shorts"
            >
              {isExportingAlpha && exportingAspect === "9:16"
                ? `Exportando Alfa (${alphaProgress ? Math.round(alphaProgress.percent) : 0}%)...`
                : "Exportar Alfa 9:16 (.mov)"}
            </button>
            <button
              type="button"
              className="ai-btn-secondary"
              disabled={isExportingAlpha}
              onClick={() => handleExportFiles("srt")}
              title="Guardar archivo de subtítulos en disco (.srt / .ass)"
            >
              Exportar SRT/ASS
            </button>
            {!standalone && (
              <>
                <button
                  type="button"
                  className="ai-btn-success"
                  onClick={handleApply}
                >
                  ✓ Aplicar Subtítulos al Clip
                </button>
                <button
                  type="button"
                  className="ai-btn-secondary"
                  onClick={onClose}
                >
                  Cerrar
                </button>
              </>
            )}
          </div>
        </div>

        {/* Ventana ampliada de Vista Previa Real (idéntica a DaVinci Resolve) */}
        {showRealPreviewModal && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              background: "rgba(2, 6, 23, 0.88)",
              backdropFilter: "blur(6px)",
              zIndex: 10000,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "20px",
            }}
            onClick={() => setShowRealPreviewModal(false)}
          >
            <div
              style={{
                background: "#0f172a",
                border: "1px solid #334155",
                borderRadius: "12px",
                padding: "16px",
                maxWidth: "92vw",
                maxHeight: "94vh",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
                boxShadow: "0 25px 50px -12px rgba(0,0,0,0.8)",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "16px" }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: "14px", color: "#f8fafc" }}>
                    🎬 Vista Previa Real — Render Exacto ({getSubtitleCanvasDims(aspectRatio).width}×{getSubtitleCanvasDims(aspectRatio).height})
                  </div>
                  <div style={{ fontSize: "12px", color: "#94a3b8" }}>
                    Renderizado con el mismo motor FFmpeg + libass que genera el ProRes 4444 transparente
                  </div>
                </div>
                <button
                  type="button"
                  className="ai-btn-secondary"
                  onClick={() => setShowRealPreviewModal(false)}
                  style={{ padding: "4px 10px", fontSize: "12px" }}
                >
                  ✕ Cerrar
                </button>
              </div>

              <div
                style={{
                  position: "relative",
                  margin: "0 auto",
                  aspectRatio: aspectRatio.replace(":", " / "),
                  height: aspectRatio === "16:9" ? "auto" : "72vh",
                  width: aspectRatio === "16:9" ? "min(78vw, 960px)" : "auto",
                  background: "#000000",
                  borderRadius: "10px",
                  border: "2px solid var(--accent-theme)",
                  overflow: "hidden",
                }}
              >
                {videoFrameUrl ? (
                  <img
                    src={videoFrameUrl}
                    alt="Frame de vídeo"
                    style={{ width: "100%", height: "100%", objectFit: "cover" }}
                  />
                ) : (
                  <div
                    style={{
                      width: "100%",
                      height: "100%",
                      background: "linear-gradient(180deg, #0f172a 0%, #1e293b 50%, #0b0f19 100%)",
                    }}
                  />
                )}

                {showSafeZones && aspectRatio === "9:16" && (
                  <>
                    <div
                      className="ai-safe-zone-top"
                      style={safeZonePlatform === "youtube" ? { height: "10%" } : undefined}
                    >
                      <span>{safeZonePlatform === "youtube" ? "Zona Segura Superior (YouTube Shorts)" : "Zona Segura Superior"}</span>
                    </div>
                    <div
                      className="ai-safe-zone-right"
                      style={safeZonePlatform === "youtube" ? { width: "16%" } : undefined}
                    />
                    <div
                      className="ai-safe-zone-bottom"
                      style={safeZonePlatform === "youtube" ? { height: "22%" } : undefined}
                    >
                      <span>{safeZonePlatform === "youtube" ? "Zona Peligrosa (UI YouTube Shorts)" : "Zona Peligrosa (Botones TikTok)"}</span>
                    </div>
                  </>
                )}

                {showSafeZones && aspectRatio === "16:9" && (
                  <>
                    <div className="ai-safe-zone-16-9">
                      <span>{safeZonePlatform === "youtube" ? "Margen Seguro YouTube 16:9" : "Margen Seguro 16:9"}</span>
                    </div>
                    {safeZonePlatform === "youtube" && (
                      <div className="ai-safe-zone-bottom" style={{ height: "12%" }}>
                        <span>Barra de controles YouTube</span>
                      </div>
                    )}
                  </>
                )}

                {realPreviewUrl && (
                  <img
                    src={realPreviewUrl}
                    alt="Subtítulo real FFmpeg"
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: "100%",
                      height: "100%",
                      objectFit: "contain",
                      pointerEvents: "none",
                      zIndex: 3,
                    }}
                  />
                )}

                {isRenderingPreview && (
                  <div
                    style={{
                      position: "absolute",
                      top: "12px",
                      left: "12px",
                      fontSize: "12px",
                      fontWeight: 700,
                      color: "var(--accent-theme)",
                      background: "rgba(15, 23, 42, 0.9)",
                      border: "1px solid var(--accent-theme)",
                      padding: "4px 10px",
                      borderRadius: "6px",
                      zIndex: 5,
                    }}
                  >
                    ⏳ Renderizando frame real con FFmpeg...
                  </div>
                )}
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <button
                    type="button"
                    className="ai-btn-secondary"
                    disabled={phrases.length === 0 || (selectedPhraseIdx ?? 0) <= 0 || isRenderingPreview}
                    onClick={() => {
                      const nextIdx = Math.max(0, (selectedPhraseIdx ?? 0) - 1);
                      handleSelectPhrase(phrases[nextIdx], nextIdx);
                    }}
                    style={{ padding: "5px 10px", fontSize: "12px" }}
                  >
                    ◀ Frase anterior
                  </button>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Frase {(selectedPhraseIdx ?? 0) + 1} / {Math.max(1, phrases.length)}
                  </span>
                  <button
                    type="button"
                    className="ai-btn-secondary"
                    disabled={phrases.length === 0 || (selectedPhraseIdx ?? 0) >= phrases.length - 1 || isRenderingPreview}
                    onClick={() => {
                      const nextIdx = Math.min(phrases.length - 1, (selectedPhraseIdx ?? 0) + 1);
                      handleSelectPhrase(phrases[nextIdx], nextIdx);
                    }}
                    style={{ padding: "5px 10px", fontSize: "12px" }}
                  >
                    Frase siguiente ▶
                  </button>
                </div>

                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <label className="ai-checkbox-label" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={showSafeZones}
                      onChange={(e) => setShowSafeZones(e.target.checked)}
                    />
                    <span>Zonas seguras</span>
                  </label>
                  <button
                    type="button"
                    className="ai-btn-secondary"
                    disabled={isRenderingPreview || phrases.length === 0}
                    onClick={() => refreshRealPreview(assPath, aspectRatio, selectedPhraseIdx ?? 0)}
                    style={{ padding: "5px 12px", fontSize: "12px" }}
                  >
                    🔄 Actualizar Frame
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
    </div>
  );

  if (standalone) return content;
  return <div className="ai-modal-overlay">{content}</div>;
};
