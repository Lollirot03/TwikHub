import { ToastItem } from "../types/twikhub";

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  return (
    <div className="toast-container">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast-item ${t.type}${t.onClick ? " clickable" : ""}`}
          role={t.onClick ? "button" : undefined}
          tabIndex={t.onClick ? 0 : undefined}
          onClick={() => {
            if (t.onClick) {
              t.onClick();
              onDismiss(t.id);
            }
          }}
          onKeyDown={(e) => {
            if (t.onClick && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              t.onClick();
              onDismiss(t.id);
            }
          }}
        >
          <span className="toast-icon">
            {t.type === "success" ? "✅" : t.type === "error" ? "⚠️" : "ℹ️"}
          </span>
          <div className="toast-content">
            <div className="toast-title">{t.title}</div>
            <div className="toast-msg">{t.message}</div>
            {t.onClick && (
              <div className="toast-action-hint">
                {t.actionLabel || "Haz clic para abrir"} →
              </div>
            )}
          </div>
          <button
            type="button"
            className="toast-close"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss(t.id);
            }}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
