import { useEffect, useMemo, useState } from "react";
import { StreamQuality } from "../types/twikhub";
import { CustomVideoSurface, pickBestQualityUrl, sortQualitiesDesc } from "./CustomVideoSurface";

interface InlineLivePlayerProps {
  qualities: StreamQuality[];
  posterUrl?: string;
  onMinimizeToMini: (activeUrl: string) => void;
  onExpandToModal: (activeUrl: string) => void;
  onClose: () => void;
}

export function InlineLivePlayer({
  qualities,
  posterUrl,
  onMinimizeToMini,
  onExpandToModal,
  onClose,
}: InlineLivePlayerProps) {
  const sortedQualities = useMemo(() => sortQualitiesDesc(qualities), [qualities]);
  const bestDefault = useMemo(() => pickBestQualityUrl(sortedQualities), [sortedQualities]);
  const [selectedUrl, setSelectedUrl] = useState<string>(bestDefault);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!bestDefault) {
      setSelectedUrl("");
      return;
    }
    const stillValid = sortedQualities.some((q) => q.url === selectedUrl);
    if (!selectedUrl || !stillValid) {
      setSelectedUrl(bestDefault);
      setErrorMsg(null);
    }
  }, [bestDefault, qualities, selectedUrl, sortedQualities]);

  const effectiveUrl = selectedUrl || bestDefault || null;

  return (
    <div className="native-player-inline-wrap" onClick={(e) => e.stopPropagation()}>
      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
        {errorMsg ? (
          <div style={{ padding: "16px", textAlign: "center", color: "#fbbf24", fontSize: "12px" }}>
            {errorMsg}
          </div>
        ) : !effectiveUrl ? (
          <div style={{ padding: "16px", textAlign: "center", color: "#cbd5e1", fontSize: "12px" }}>
            Cargando flujo en directo...
          </div>
        ) : (
          <CustomVideoSurface
            url={effectiveUrl}
            isHls={Boolean(effectiveUrl)}
            posterUrl={posterUrl}
            isLive
            compact
            onError={(msg) => setErrorMsg(msg)}
          />
        )}
      </div>
      <div className="native-player-inline-bar">
        {sortedQualities.length > 0 ? (
          <select
            className="platform-select"
            style={{ padding: "2px 6px", fontSize: "10.5px", maxWidth: "150px" }}
            value={effectiveUrl || ""}
            onChange={(e) => {
              setErrorMsg(null);
              setSelectedUrl(e.target.value);
            }}
          >
            {sortedQualities.map((q, idx) => (
              <option key={`${q.name}_${idx}`} value={q.url}>
                {q.name || q.resolution}
              </option>
            ))}
          </select>
        ) : (
          <span style={{ color: "#94a3b8" }}>En vivo</span>
        )}
        <div style={{ display: "flex", gap: "4px", marginLeft: "auto" }}>
          <button
            type="button"
            className="tool-action-btn"
            style={{ padding: "2px 7px", fontSize: "10.5px" }}
            onClick={() => effectiveUrl && onMinimizeToMini(effectiveUrl)}
            title="Pasar a Mini-Reproductor flotante arrastrable"
          >
            🗕 Mini
          </button>
          <button
            type="button"
            className="tool-action-btn"
            style={{ padding: "2px 7px", fontSize: "10.5px" }}
            onClick={() => effectiveUrl && onExpandToModal(effectiveUrl)}
            title="Abrir reproductor en grande"
          >
            🗖
          </button>
          <button
            type="button"
            className="btn-cancel"
            style={{ padding: "2px 7px", fontSize: "10.5px" }}
            onClick={onClose}
            title="Cerrar reproductor incrustado"
          >
            ✕
          </button>
        </div>
      </div>
    </div>
  );
}
