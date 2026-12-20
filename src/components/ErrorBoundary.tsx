import React from "react";

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "Error inesperado en la interfaz",
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[TwikHub ErrorBoundary]", error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            minHeight: "100vh",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "12px",
            padding: "24px",
            background: "#0f1117",
            color: "#e5e7eb",
            textAlign: "center",
            userSelect: "text",
          }}
        >
          <h2 style={{ margin: 0, fontSize: "1.25rem", color: "#f87171" }}>
            Algo salió mal en TwikHub
          </h2>
          <p style={{ margin: 0, maxWidth: "560px", opacity: 0.85, fontSize: "0.92rem" }}>
            {this.state.errorMessage}
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, errorMessage: "" })}
            style={{
              padding: "8px 16px",
              borderRadius: "8px",
              border: "1px solid rgba(255,255,255,0.2)",
              background: "#1f2937",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            Reintentar
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
