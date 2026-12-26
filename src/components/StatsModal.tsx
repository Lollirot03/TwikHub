import { AppStats } from "../types/twikhub";

interface StatsModalProps {
  isOpen: boolean;
  appStats: AppStats | null;
  onClose: () => void;
}

export function StatsModal({ isOpen, appStats, onClose }: StatsModalProps) {
  if (!isOpen) return null;

  return (
    <div className="stats-modal-overlay" onClick={onClose}>
      <div className="stats-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header" style={{ padding: "16px 20px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "20px" }}>📊</span>
            <h3 style={{ fontSize: "16px" }}>Estadísticas de Descarga y Uso de TwikHub</h3>
          </div>
          <button className="btn-cancel" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="stats-grid">
          <div className="stats-item-card">
            <div className="stats-item-val">{appStats?.total_downloads || 0}</div>
            <div className="stats-item-label">Total de Descargas Realizadas</div>
          </div>
          <div className="stats-item-card">
            <div className="stats-item-val">
              {appStats ? (appStats.total_bytes_downloaded / (1024 * 1024 * 1024)).toFixed(2) : "0.00"} GB
            </div>
            <div className="stats-item-label">Datos Transferidos en Memoria</div>
          </div>
          <div className="stats-item-card">
            <div className="stats-item-val">{appStats?.total_clips_exported || 0}</div>
            <div className="stats-item-label">Clips Pro 9:16 Exportados</div>
          </div>
          <div className="stats-item-card">
            <div className="stats-item-val">
              {appStats ? ((appStats.total_seconds_recorded || 0) / 3600).toFixed(1) : "0.0"} h
            </div>
            <div className="stats-item-label">Horas de Directo Grabadas (Daemon)</div>
          </div>
        </div>

        <div style={{ padding: "0 20px 20px 20px" }}>
          <div style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "8px" }}>
            Desglose por Plataforma:
          </div>
          <div style={{ display: "flex", gap: "10px" }}>
            <div
              style={{
                flex: 1,
                padding: "10px",
                background: "var(--bg-card)",
                borderRadius: "8px",
                border: "1px solid var(--border-color)",
                textAlign: "center",
              }}
            >
              <div style={{ fontSize: "16px", fontWeight: 700, color: "var(--twitch-purple)" }}>
                {appStats?.twitch_downloads || 0}
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Twitch VODs & Streams</div>
            </div>
            <div
              style={{
                flex: 1,
                padding: "10px",
                background: "var(--bg-card)",
                borderRadius: "8px",
                border: "1px solid var(--border-color)",
                textAlign: "center",
              }}
            >
              <div style={{ fontSize: "16px", fontWeight: 700, color: "var(--kick-green)" }}>
                {appStats?.kick_downloads || 0}
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Kick Streams & Clips</div>
            </div>
            <div
              style={{
                flex: 1,
                padding: "10px",
                background: "var(--bg-card)",
                borderRadius: "8px",
                border: "1px solid var(--border-color)",
                textAlign: "center",
              }}
            >
              <div style={{ fontSize: "16px", fontWeight: 700, color: "#38bdf8" }}>
                {appStats?.web_downloads || 0}
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Web & Redes Sociales</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
