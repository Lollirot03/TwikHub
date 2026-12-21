import { useCallback, useState } from "react";
import { ToastItem } from "../types/twikhub";

export function useToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback(
    (
      title: string,
      message: string,
      type: "success" | "error" | "info" = "info",
      options?: { actionLabel?: string; onClick?: () => void; durationMs?: number }
    ) => {
      const id = Date.now().toString() + Math.random().toString(36).substring(2, 5);
      setToasts((prev) => [
        ...prev,
        { id, title, message, type, actionLabel: options?.actionLabel, onClick: options?.onClick },
      ]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, options?.durationMs ?? (options?.onClick ? 7000 : 4500));
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  return { toasts, showToast, dismissToast };
}
