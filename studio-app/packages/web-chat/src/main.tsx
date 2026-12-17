import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AppPreferencesProvider, bootstrapAppPreferences } from "./preferences";
import { installOverlayScrollbars } from "./utils/overlay-scrollbars";
import "./styles.css";

bootstrapAppPreferences();
installOverlayScrollbars();

interface BoundaryState {
  error: Error | null;
  componentStack: string;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  BoundaryState
> {
  state: BoundaryState = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const stack = info.componentStack || "";
    this.setState({ componentStack: stack });
    console.error("[Tedcub:AppErrorBoundary]", error, stack);
    try {
      window.localStorage.setItem(
        "tedcub_last_render_crash_v1",
        JSON.stringify({
          at: new Date().toISOString(),
          message: error?.message || String(error),
          stack: error?.stack || "",
          componentStack: stack,
        }),
      );
    } catch {
      // ignore storage failure
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full w-full items-center justify-center bg-slate-900 p-6 text-slate-100">
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-800/95 p-5 shadow-2xl">
            <h2 className="text-sm font-semibold text-white">界面渲染异常（已自动拦截，未丢失数据）</h2>
            <p className="mt-2 break-all rounded-lg bg-slate-900/80 p-2.5 font-mono text-xs text-rose-300">
              {this.state.error.message || String(this.state.error)}
            </p>
            {this.state.componentStack && (
              <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-slate-950/70 p-2.5 font-mono text-[11px] text-slate-400">
                {this.state.componentStack.trim()}
              </pre>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => this.setState({ error: null, componentStack: "" })}
                className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                尝试恢复
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
              >
                重新加载
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <AppPreferencesProvider>
        <App />
      </AppPreferencesProvider>
    </AppErrorBoundary>
  </React.StrictMode>,
);
