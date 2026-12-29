import React from "react";
import { reportCrashError } from "../utils/crashReporter";

type Props = {
  children: React.ReactNode;
};

type State = {
  hasError: boolean;
  message: string;
};

export default class ErrorBoundary extends React.Component<Props, State> {
  state: State = {
    hasError: false,
    message: "",
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || "An unexpected UI error occurred.",
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    const stack = [error?.stack, errorInfo?.componentStack]
      .filter((part): part is string => Boolean(part && part.trim()))
      .join("\n");

    void reportCrashError({
      category: "react_render_error",
      message: error?.message || "React render error",
      stack: stack || undefined,
    });
  }

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          background: "#0f1115",
          color: "#f3f4f6",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: "460px",
            width: "100%",
            padding: "24px",
            borderRadius: "12px",
            border: "1px solid rgba(255,255,255,0.12)",
            background: "#171a21",
          }}
        >
          <h2 style={{ margin: "0 0 8px", fontSize: "18px" }}>AMVerge ran into an error</h2>
          <p style={{ margin: "0 0 16px", fontSize: "13px", color: "#9ca3af", wordBreak: "break-word" }}>
            {this.state.message}
          </p>
          <button
            type="button"
            onClick={this.handleReload}
            style={{
              padding: "8px 14px",
              borderRadius: "8px",
              border: "none",
              background: "#6366f1",
              color: "#ffffff",
              fontSize: "13px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Reload AMVerge
          </button>
        </div>
      </div>
    );
  }
}
