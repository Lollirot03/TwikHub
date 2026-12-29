import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { CheckCircle2, KeyRound, LogOut, RefreshCw, ShieldCheck, XCircle } from "lucide-react";

interface WebAccountStatusItem {
  platform: string;
  label: string;
  connected: boolean;
}

interface WebAccountTestResult {
  platform: string;
  valid: boolean;
  message: string;
}

interface WebAccountsPanelProps {
  showToast: (title: string, message: string, type?: "success" | "error" | "info") => void;
}

export function WebAccountsPanel({ showToast }: WebAccountsPanelProps) {
  const [accounts, setAccounts] = useState<WebAccountStatusItem[]>([]);
  const [tiktokConnected, setTiktokConnected] = useState<boolean>(false);
  const [testingMap, setTestingMap] = useState<Record<string, boolean>>({});
  const [testMessages, setTestMessages] = useState<Record<string, { valid: boolean; text: string }>>({});

  const refreshAll = useCallback(async () => {
    try {
      const [webList, tkStatus] = await Promise.all([
        invoke<WebAccountStatusItem[]>("get_web_accounts_status"),
        invoke<boolean>("get_tiktok_auth_status"),
      ]);
      setAccounts(webList);
      setTiktokConnected(tkStatus);
    } catch (e) {
      console.warn("Error cargando estado de cuentas:", e);
    }
  }, []);

  useEffect(() => {
    refreshAll();
    const u1 = listen<string>("web-account-login-success", (ev) => {
      refreshAll();
      showToast("Cuenta conectada", `Sesión de ${ev.payload} cifrada con DPAPI.`, "success");
    });
    const u2 = listen<boolean>("tiktok-login-success", () => {
      refreshAll();
      showToast("TikTok conectado", "Cookies esenciales cifradas con DPAPI.", "success");
    });
    return () => {
      u1.then((f) => f());
      u2.then((f) => f());
    };
  }, [refreshAll, showToast]);

  const handleTest = async (platform: string) => {
    setTestingMap((prev) => ({ ...prev, [platform]: true }));
    try {
      const res = await invoke<WebAccountTestResult>("test_web_account_session", { platform });
      setTestMessages((prev) => ({
        ...prev,
        [platform]: { valid: res.valid, text: res.message },
      }));
      showToast(
        res.valid ? "Sesión válida" : "Sesión caducada o inválida",
        res.message,
        res.valid ? "success" : "error"
      );
    } catch (e) {
      showToast("Error probando sesión", String(e), "error");
    } finally {
      setTestingMap((prev) => ({ ...prev, [platform]: false }));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          padding: "10px 12px",
          borderRadius: "8px",
          background: "rgba(34, 197, 94, 0.08)",
          border: "1px solid rgba(34, 197, 94, 0.25)",
          fontSize: "12px",
          color: "var(--text-main)",
        }}
      >
        <ShieldCheck size={16} style={{ color: "#4ade80", flexShrink: 0 }} />
        <span>
          Las cookies esenciales de sesión se guardan <strong>cifradas con DPAPI de Windows</strong> (nunca en texto plano) y solo se montan en un archivo temporal privado que se limpia al terminar y al iniciar la app.
        </span>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          padding: "9px 12px",
          borderRadius: "8px",
          background: "rgba(245, 158, 11, 0.1)",
          border: "1px solid rgba(245, 158, 11, 0.35)",
          fontSize: "12px",
          color: "#fde68a",
        }}
      >
        <span>
          ⚠️ <strong>Recomendación:</strong> El modo anónimo funciona para la mayoría de descargas públicas. Si conectas una cuenta (especialmente Google/YouTube, Instagram o X), usa una <strong>cuenta secundaria</strong> para evitar avisos o restricciones por actividad automatizada.
        </span>
      </div>

      {/* TikTok Card */}
      <div className="settings-card">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: "14px" }}>TikTok</div>
            <div style={{ fontSize: "12px", color: tiktokConnected ? "#4ade80" : "var(--text-muted)" }}>
              {tiktokConnected ? "Conectada (Cifrado DPAPI)" : "Sin conectar • Necesaria para Lives/restricciones"}
            </div>
          </div>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="ai-btn-primary"
              style={{ padding: "5px 12px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
              onClick={() => invoke("open_tiktok_internal_login").catch((e) => showToast("Error", String(e), "error"))}
            >
              <KeyRound size={13} />
              <span>{tiktokConnected ? "Reconectar" : "Conectar"}</span>
            </button>
            {tiktokConnected && (
              <button
                type="button"
                className="btn-cancel"
                style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                onClick={async () => {
                  await invoke("logout_tiktok");
                  refreshAll();
                  showToast("TikTok desconectado", "Se eliminaron las cookies de sesión.", "info");
                }}
              >
                <LogOut size={13} />
                <span>Cerrar sesión</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Web Platforms: Instagram, Facebook, X, YouTube, Reddit */}
      {accounts.map((acc) => {
        const testMsg = testMessages[acc.platform];
        const isTesting = Boolean(testingMap[acc.platform]);
        return (
          <div key={acc.platform} className="settings-card">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: "14px" }}>{acc.label}</div>
                <div style={{ fontSize: "12px", color: acc.connected ? "#4ade80" : "var(--text-muted)" }}>
                  {acc.connected
                    ? "Conectada (Cifrado DPAPI)"
                    : "Sin conectar • Desbloquea contenido restringido o privado"}
                </div>
              </div>

              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="ai-btn-primary"
                  style={{ padding: "5px 12px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                  onClick={() =>
                    invoke("open_web_account_login", { platform: acc.platform }).catch((e) =>
                      showToast("Error", String(e), "error")
                    )
                  }
                >
                  <KeyRound size={13} />
                  <span>{acc.connected ? "Reconectar" : "Conectar"}</span>
                </button>

                {acc.connected && (
                  <>
                    <button
                      type="button"
                      className="tool-action-btn"
                      style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                      disabled={isTesting}
                      onClick={() => handleTest(acc.platform)}
                    >
                      <RefreshCw size={13} />
                      <span>{isTesting ? "Probando..." : "Probar sesión"}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-cancel"
                      style={{ padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                      onClick={async () => {
                        await invoke("logout_web_account", { platform: acc.platform });
                        setTestMessages((prev) => {
                          const next = { ...prev };
                          delete next[acc.platform];
                          return next;
                        });
                        refreshAll();
                        showToast(`${acc.label} desconectado`, "Sesión eliminada del disco.", "info");
                      }}
                    >
                      <LogOut size={13} />
                      <span>Cerrar sesión</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {testMsg && (
              <div
                style={{
                  marginTop: "8px",
                  fontSize: "12px",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  color: testMsg.valid ? "#4ade80" : "#f87171",
                }}
              >
                {testMsg.valid ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                <span>{testMsg.text}</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
