import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  BookmarkPlus,
  CheckCircle2,
  FolderArchive,
  ListPlus,
  Play,
  Sliders,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react";
import { StudioClipSegment, StudioComposition } from "../types/studio";
import { formatSeconds } from "../utils/formatters";

export interface StudioTemplate {
  id: string;
  name: string;
  composition: StudioComposition;
  exportFormat: "mp4" | "mov_pcm" | "mov_pcm24";
  subtitleStyle: string;
  subtitleY: number;
}

export interface StudioRenderJob {
  id: string;
  label: string;
  inputPath: string;
  outputPath: string;
  segments: { start: number; end: number }[];
  composition: StudioComposition;
  subtitleAssPath: string | null;
  subtitleText: string | null;
  subtitleStyle: string;
  subtitleY: number;
  outputFormat: "mp4" | "mov_pcm" | "mov_pcm24";
  status: "pending" | "running" | "done" | "error";
  error?: string;
}

const TEMPLATES_KEY = "twikhub_studio_templates_v1";

function loadTemplates(): StudioTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveTemplates(list: StudioTemplate[]) {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list));
  } catch {
    // ignore storage errors
  }
}

interface StudioProToolsBarProps {
  clipInput: string;
  clipStart: number;
  clipEnd: number;
  clipSegments: StudioClipSegment[];
  studioComp: StudioComposition;
  studioExportFormat: "mp4" | "mov_pcm" | "mov_pcm24";
  subtitleStyle: string;
  subtitleY: number;
  subtitleText: string;
  aiSubsAssPath: string | null;
  aiSubsSrtPath: string | null;
  hasAiPhrases: boolean;
  videoCodec: string;
  compressionCrf: number;
  downloadDir: string;
  isClipping: boolean;
  buildExportComposition: (comp: StudioComposition) => StudioComposition;
  onApplyTemplate: (tpl: StudioTemplate) => void;
  onLoadProcessedVideo: (path: string) => void;
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

export function StudioProToolsBar({
  clipInput,
  clipStart,
  clipEnd,
  clipSegments,
  studioComp,
  studioExportFormat,
  subtitleStyle,
  subtitleY,
  subtitleText,
  aiSubsAssPath,
  aiSubsSrtPath,
  hasAiPhrases,
  videoCodec,
  compressionCrf,
  downloadDir,
  isClipping,
  buildExportComposition,
  onApplyTemplate,
  onLoadProcessedVideo,
  showToast,
}: StudioProToolsBarProps) {
  const [templates, setTemplates] = useState<StudioTemplate[]>(() => loadTemplates());
  const [selectedTplId, setSelectedTplId] = useState<string>("");
  const [tplName, setTplName] = useState<string>("");
  const [showTplPanel, setShowTplPanel] = useState<boolean>(false);

  const [renderQueue, setRenderQueue] = useState<StudioRenderJob[]>([]);
  const [isRunningQueue, setIsRunningQueue] = useState<boolean>(false);
  const [showQueuePanel, setShowQueuePanel] = useState<boolean>(false);

  const [showAudioPanel, setShowAudioPanel] = useState<boolean>(false);
  const [audioRemoveSilences, setAudioRemoveSilences] = useState<boolean>(false);
  const [audioVoiceLeveling, setAudioVoiceLeveling] = useState<boolean>(true);
  const [audioTargetLufs, setAudioTargetLufs] = useState<string>("-14");
  const [isProcessingAudio, setIsProcessingAudio] = useState<boolean>(false);
  const [isSeparatingAudio, setIsSeparatingAudio] = useState<boolean>(false);

  const [isExportingPack, setIsExportingPack] = useState<boolean>(false);

  useEffect(() => {
    saveTemplates(templates);
  }, [templates]);

  const handleSaveTemplate = () => {
    const cleanName = tplName.trim() || `Plantilla ${studioComp.aspect_ratio} #${templates.length + 1}`;
    const next: StudioTemplate = {
      id: `tpl_${Date.now()}`,
      name: cleanName,
      composition: JSON.parse(JSON.stringify(studioComp)),
      exportFormat: studioExportFormat,
      subtitleStyle,
      subtitleY,
    };
    setTemplates((prev) => [next, ...prev]);
    setSelectedTplId(next.id);
    setTplName("");
    showToast("Plantilla guardada", `"${cleanName}" lista para reutilizar.`, "success");
  };

  const handleExportTwikProj = () => {
    const data: StudioTemplate = {
      id: `proj_${Date.now()}`,
      name: tplName.trim() || "Proyecto_TwikHub",
      composition: studioComp,
      exportFormat: studioExportFormat,
      subtitleStyle,
      subtitleY,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${data.name.replace(/[^a-z0-9_-]/gi, "_")}.twikproj.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportTwikProj = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        if (!parsed || !parsed.composition) throw new Error("Archivo .twikproj inválido");
        const tpl: StudioTemplate = {
          id: `tpl_${Date.now()}`,
          name: parsed.name || file.name.replace(/\.twikproj\.json$/i, ""),
          composition: parsed.composition,
          exportFormat: parsed.exportFormat || "mp4",
          subtitleStyle: parsed.subtitleStyle || "hormozi",
          subtitleY: typeof parsed.subtitleY === "number" ? parsed.subtitleY : 1536,
        };
        setTemplates((prev) => [tpl, ...prev]);
        setSelectedTplId(tpl.id);
        onApplyTemplate(tpl);
        showToast("Proyecto cargado", `Se aplicó "${tpl.name}".`, "success");
      } catch (e) {
        showToast("Error al importar", String(e), "error");
      }
    };
    reader.readAsText(file);
  };

  const enqueueCurrentClip = () => {
    if (!clipInput.trim()) {
      showToast("Falta vídeo", "Carga un vídeo en Estudio antes de encolar.", "info");
      return;
    }
    const validSegs = clipSegments.filter((s) => s.end > s.start + 0.05);
    const exportSegs = validSegs.length > 0 ? validSegs : [{ id: "seg_0", start: clipStart, end: clipEnd }];
    const arTag = studioComp.aspect_ratio.replace(":", "x");
    const ext = studioExportFormat === "mov_pcm" || studioExportFormat === "mov_pcm24" ? "mov" : "mp4";
    const base = clipInput.trim().replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, "");
    const outputPath = `${base}_batch_${arTag}_${Date.now()}.${ext}`;
    const totalSec = exportSegs.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);

    const job: StudioRenderJob = {
      id: `sjob_${Date.now()}`,
      label: `${clipInput.split(/[\\/]/).pop()} (${studioComp.aspect_ratio} • ${formatSeconds(Math.round(totalSec))})`,
      inputPath: clipInput.trim(),
      outputPath,
      segments: exportSegs.map((s) => ({ start: s.start, end: s.end })),
      composition: buildExportComposition(studioComp),
      subtitleAssPath: aiSubsAssPath || null,
      subtitleText: !hasAiPhrases && subtitleText.trim() ? subtitleText.trim() : null,
      subtitleStyle,
      subtitleY,
      outputFormat: studioExportFormat,
      status: "pending",
    };

    setRenderQueue((prev) => [...prev, job]);
    setShowQueuePanel(true);
    showToast("Añadido a Cola de Render", job.label, "info");
  };

  const runRenderQueue = async () => {
    if (isRunningQueue) return;
    const pendingJobs = renderQueue.filter((j) => j.status === "pending");
    if (pendingJobs.length === 0) return;

    setIsRunningQueue(true);
    let okCount = 0;
    try {
      for (const job of pendingJobs) {
        setRenderQueue((prev) =>
          prev.map((j) => (j.id === job.id ? { ...j, status: "running" } : j))
        );
        try {
          await invoke("export_studio_composition", {
            params: {
              input_path: job.inputPath,
              output_path: job.outputPath,
              segments: job.segments,
              composition: job.composition,
              subtitle_ass_path: job.subtitleAssPath,
              subtitle_text: job.subtitleText,
              subtitle_style: job.subtitleStyle,
              subtitle_y: job.subtitleY,
              output_format: job.outputFormat,
              video_codec: videoCodec || "h264",
              compression_crf: compressionCrf ?? 21,
            },
          });
          okCount += 1;
          setRenderQueue((prev) =>
            prev.map((j) => (j.id === job.id ? { ...j, status: "done" } : j))
          );
        } catch (err) {
          setRenderQueue((prev) =>
            prev.map((j) => (j.id === job.id ? { ...j, status: "error", error: String(err) } : j))
          );
        }
      }
      showToast("Cola de Render terminada", `Se exportaron ${okCount} de ${pendingJobs.length} clips.`, "success");
    } finally {
      setIsRunningQueue(false);
    }
  };

  const handleExportDaVinciPack = async () => {
    if (!clipInput.trim() || isExportingPack) {
      if (!clipInput.trim()) showToast("Falta vídeo", "Carga un vídeo primero.", "info");
      return;
    }
    setIsExportingPack(true);
    try {
      const validSegs = clipSegments.filter((s) => s.end > s.start + 0.05);
      const exportSegs = validSegs.length > 0 ? validSegs : [{ id: "seg_0", start: clipStart, end: clipEnd }];
      const baseName = (clipInput.split(/[\\/]/).pop() || "clip").replace(/\.[^.]+$/, "");
      const arTag = studioComp.aspect_ratio.replace(":", "x");
      const packName = `${baseName}_DaVinci_${arTag}`;
      const packDir = downloadDir || clipInput.replace(/[\\/][^\\/]+$/, "") || "C:\\Downloads";
      const lufsVal = audioTargetLufs !== "off" ? parseFloat(audioTargetLufs) : null;

      const createdFolder = await invoke<string>("export_davinci_resolve_pack", {
        req: {
          composition_params: {
            input_path: clipInput.trim(),
            output_path: "",
            segments: exportSegs.map((s) => ({ start: s.start, end: s.end })),
            composition: buildExportComposition(studioComp),
            subtitle_ass_path: aiSubsAssPath || null,
            subtitle_text: !hasAiPhrases && subtitleText.trim() ? subtitleText.trim() : null,
            subtitle_style: subtitleStyle,
            subtitle_y: subtitleY,
            output_format: studioExportFormat === "mov_pcm24" ? "mov_pcm24" : "mov_pcm",
            video_codec: videoCodec || "h264",
            compression_crf: compressionCrf ?? 21,
          },
          pack_dir: packDir,
          pack_name: packName,
          srt_path: aiSubsSrtPath || null,
          normalize_lufs: Number.isFinite(lufsVal) ? lufsVal : null,
          include_alpha_subs: Boolean(aiSubsAssPath || (!hasAiPhrases && subtitleText.trim())),
          alpha_width: studioComp.aspect_ratio === "9:16" ? 1080 : 1920,
          alpha_height: studioComp.aspect_ratio === "9:16" ? 1920 : 1080,
          alpha_fps: 60,
        },
      });
      showToast("DaVinci Pack listo", `Exportado en: ${createdFolder}`, "success");
      invoke("open_in_file_manager", { path: createdFolder }).catch(() => {});
    } catch (e) {
      showToast("Error en DaVinci Pack", String(e), "error");
    } finally {
      setIsExportingPack(false);
    }
  };

  const handleRunAudioPro = async () => {
    if (!clipInput.trim() || isProcessingAudio) {
      if (!clipInput.trim()) showToast("Falta vídeo", "Carga un vídeo primero.", "info");
      return;
    }
    setIsProcessingAudio(true);
    try {
      const ext = studioExportFormat === "mov_pcm" || studioExportFormat === "mov_pcm24" ? "mov" : "mp4";
      const base = clipInput.trim().replace(/\.(mp4|ts|mkv|mov|webm|flv|avi|m4v)$/i, "");
      const outPath = `${base}_audio_pro_${Date.now()}.${ext}`;
      const lufsVal = audioTargetLufs !== "off" ? parseFloat(audioTargetLufs) : null;

      await invoke<string>("process_audio_pro", {
        req: {
          input_path: clipInput.trim(),
          output_path: outPath,
          target_lufs: Number.isFinite(lufsVal) ? lufsVal : null,
          voice_leveling: audioVoiceLeveling,
          remove_silences: audioRemoveSilences,
          silence_noise_db: -32.0,
          min_silence_sec: 1.2,
        },
      });

      showToast("Audio Pro completado", `Archivo limpio guardado: ${outPath}`, "success");
      onLoadProcessedVideo(outPath);
    } catch (e) {
      showToast("Error en Audio Pro", String(e), "error");
    } finally {
      setIsProcessingAudio(false);
    }
  };

  const handleSeparateAudioStems = async () => {
    if (!clipInput.trim() || isSeparatingAudio) {
      if (!clipInput.trim()) showToast("Falta vídeo", "Carga un vídeo primero.", "info");
      return;
    }
    setIsSeparatingAudio(true);
    try {
      const res = await invoke<{ engine: string; vocals_path: string; instrumental_path: string | null }>(
        "separate_audio_stems",
        {
          inputPath: clipInput.trim(),
          outputDir: downloadDir || null,
        }
      );
      showToast(`Pistas separadas (${res.engine})`, `Voz guardada en: ${res.vocals_path}`, "success");
      invoke("open_in_file_manager", { path: res.vocals_path }).catch(() => {});
    } catch (e) {
      showToast("Error separando audio", String(e), "error");
    } finally {
      setIsSeparatingAudio(false);
    }
  };

  const pendingCount = renderQueue.filter((j) => j.status === "pending").length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "8px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          flexWrap: "wrap",
          padding: "7px 10px",
          background: "var(--bg-secondary)",
          border: "1px solid var(--border-color)",
          borderRadius: "8px",
          fontSize: "12px",
        }}
      >
        <button
          type="button"
          className={`tool-action-btn ${showTplPanel ? "active" : ""}`}
          style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
          onClick={() => setShowTplPanel((p) => !p)}
        >
          <Sliders size={13} />
          <span>Plantillas ({templates.length})</span>
        </button>

        <button
          type="button"
          className="tool-action-btn"
          style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
          onClick={enqueueCurrentClip}
          disabled={!clipInput}
        >
          <ListPlus size={13} />
          <span>Encolar Clip</span>
        </button>

        {renderQueue.length > 0 && (
          <button
            type="button"
            className={`tool-action-btn ${showQueuePanel ? "active" : ""}`}
            style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
            onClick={() => setShowQueuePanel((p) => !p)}
          >
            <Play size={13} />
            <span>Cola ({pendingCount}/{renderQueue.length})</span>
          </button>
        )}

        <button
          type="button"
          className="tool-action-btn"
          style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
          disabled={!clipInput || isExportingPack || isClipping}
          onClick={handleExportDaVinciPack}
          title="Exporta en una carpeta: Clip MOV (CFR+PCM), Subtítulos Alfa ProRes 4444 y .srt/.ass"
        >
          <FolderArchive size={13} />
          <span>{isExportingPack ? "Empaquetando..." : "Pack DaVinci"}</span>
        </button>

        <button
          type="button"
          className={`tool-action-btn ${showAudioPanel ? "active" : ""}`}
          style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
          onClick={() => setShowAudioPanel((p) => !p)}
        >
          <Volume2 size={13} />
          <span>Audio Pro</span>
        </button>
      </div>

      {showTplPanel && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            flexWrap: "wrap",
            padding: "8px 10px",
            background: "var(--bg-card)",
            border: "1px solid var(--border-color)",
            borderRadius: "8px",
            fontSize: "12px",
          }}
        >
          <input
            type="text"
            className="search-input"
            style={{ width: "180px", padding: "5px 8px", fontSize: "12px" }}
            placeholder="Nombre de plantilla..."
            value={tplName}
            onChange={(e) => setTplName(e.target.value)}
          />
          <button
            type="button"
            className="ai-btn-primary"
            style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}
            onClick={handleSaveTemplate}
          >
            <BookmarkPlus size={13} />
            <span>Guardar layout</span>
          </button>

          {templates.length > 0 && (
            <>
              <select
                className="platform-select"
                style={{ padding: "5px 8px", fontSize: "12px" }}
                value={selectedTplId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedTplId(id);
                  const found = templates.find((t) => t.id === id);
                  if (found) {
                    onApplyTemplate(found);
                    showToast("Plantilla aplicada", found.name, "info");
                  }
                }}
              >
                <option value="">Cargar plantilla guardada...</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.composition.aspect_ratio})
                  </option>
                ))}
              </select>
              {selectedTplId && (
                <button
                  type="button"
                  className="dl-action-btn"
                  style={{ padding: "5px 8px", fontSize: "12px" }}
                  onClick={() => {
                    setTemplates((prev) => prev.filter((t) => t.id !== selectedTplId));
                    setSelectedTplId("");
                  }}
                  title="Eliminar plantilla seleccionada"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </>
          )}

          <button
            type="button"
            className="tool-action-btn"
            style={{ padding: "5px 9px", fontSize: "12px", marginLeft: "auto" }}
            onClick={handleExportTwikProj}
          >
            Exportar .twikproj
          </button>
          <label
            className="tool-action-btn"
            style={{ padding: "5px 9px", fontSize: "12px", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "4px" }}
          >
            <Upload size={12} />
            <span>Importar .twikproj</span>
            <input
              type="file"
              accept=".json,.twikproj"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleImportTwikProj(f);
                e.currentTarget.value = "";
              }}
            />
          </label>
        </div>
      )}

      {showAudioPanel && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "12px",
            flexWrap: "wrap",
            padding: "8px 10px",
            background: "var(--bg-card)",
            border: "1px solid var(--border-color)",
            borderRadius: "8px",
            fontSize: "12px",
          }}
        >
          <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={audioRemoveSilences}
              onChange={(e) => setAudioRemoveSilences(e.target.checked)}
            />
            <span>Cortar silencios (&gt;1.2s)</span>
          </label>
          <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={audioVoiceLeveling}
              onChange={(e) => setAudioVoiceLeveling(e.target.checked)}
            />
            <span>Nivelar voz (Compresor + Limitador)</span>
          </label>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <span style={{ color: "var(--text-muted)" }}>Loudness:</span>
            <select
              className="platform-select"
              style={{ padding: "4px 8px", fontSize: "12px" }}
              value={audioTargetLufs}
              onChange={(e) => setAudioTargetLufs(e.target.value)}
            >
              <option value="-14">-14 LUFS (YouTube)</option>
              <option value="-16">-16 LUFS (Shorts / TikTok)</option>
              <option value="off">Sin normalizar</option>
            </select>
          </div>
          <button
            type="button"
            className="tool-action-btn"
            style={{ padding: "5px 10px", fontSize: "12px" }}
            disabled={!clipInput || isSeparatingAudio}
            onClick={handleSeparateAudioStems}
            title="Separa Voz vs Música/Fondo en dos archivos .wav (usa Demucs IA si está instalado, o FFmpeg Vocal Isolation)"
          >
            {isSeparatingAudio ? "Separando pistas..." : "Aislar Voz / Quitar Música"}
          </button>
          <button
            type="button"
            className="ai-btn-primary"
            style={{ padding: "5px 12px", fontSize: "12px", marginLeft: "auto" }}
            disabled={!clipInput || isProcessingAudio}
            onClick={handleRunAudioPro}
          >
            {isProcessingAudio ? "Procesando audio..." : "Procesar y cargar en Estudio"}
          </button>
        </div>
      )}

      {showQueuePanel && renderQueue.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            padding: "8px 10px",
            background: "var(--bg-card)",
            border: "1px solid var(--border-color)",
            borderRadius: "8px",
            fontSize: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <strong>Cola de Render en Estudio ({renderQueue.length})</strong>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                className="dl-action-btn"
                style={{ padding: "4px 8px", fontSize: "12px" }}
                disabled={isRunningQueue}
                onClick={() => setRenderQueue((prev) => prev.filter((j) => j.status === "running"))}
              >
                Limpiar
              </button>
              <button
                type="button"
                className="ai-btn-primary"
                style={{ padding: "4px 10px", fontSize: "12px" }}
                disabled={isRunningQueue || pendingCount === 0}
                onClick={runRenderQueue}
              >
                {isRunningQueue ? "Renderizando..." : `Iniciar Cola (${pendingCount})`}
              </button>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "4px", maxHeight: "140px", overflowY: "auto" }}>
            {renderQueue.map((job) => (
              <div
                key={job.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "4px 8px",
                  background: "var(--bg-secondary)",
                  borderRadius: "6px",
                  gap: "8px",
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {job.label}
                </span>
                <span
                  style={{
                    fontWeight: 700,
                    color:
                      job.status === "done"
                        ? "#4ade80"
                        : job.status === "error"
                        ? "#f87171"
                        : job.status === "running"
                        ? "var(--accent-theme)"
                        : "var(--text-muted)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                  }}
                >
                  {job.status === "done" && <CheckCircle2 size={12} />}
                  {job.status === "pending"
                    ? "Pendiente"
                    : job.status === "running"
                    ? "Renderizando..."
                    : job.status === "done"
                    ? "Listo"
                    : "Error"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
