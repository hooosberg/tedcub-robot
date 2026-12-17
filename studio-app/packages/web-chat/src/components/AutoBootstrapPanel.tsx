import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import { api, type LlmProviderMode } from "../api";
import { useAppPreferences } from "../preferences";
import { TedcubLogo } from "./TedcubLogo";

type NodeId = "cli" | "ninerouter" | "zengate" | "ollama";
type NodeStatus = "pending" | "checking" | "installing" | "ready" | "skipped" | "error";

interface TerminalLogLine {
  id: number;
  level: "cmd" | "info" | "ok" | "warn" | "error";
  tag: string;
  text: string;
  ts: number;
}

interface BootstrapSummaryView {
  ready: boolean;
  activeMode: LlmProviderMode;
  activeModel: string;
  enabledModules: LlmProviderMode[];
  detectedClis: Array<{ id: LlmProviderMode; label: string; version?: string }>;
  freeFallbackChain: Array<"ninerouter" | "zengate">;
  fallbackModule: LlmProviderMode | null;
  installedNineRouterNow: boolean;
  durationMs: number;
}

const PROVIDER_SHORT_ZH: Record<string, string> = {
  ninerouter: "9Router",
  zengate: "ZenGate",
  ollama: "Ollama 本地/云端",
  "gemini-cli": "Antigravity CLI",
  "gemini-robotics": "Gemini Robotics-ER",
  "claude-cli": "Claude Code CLI",
  "codex-cli": "Codex CLI",
  "opencode-cli": "OpenCode CLI",
  "openai-compatible": "独立 API",
  demo: "离线演示",
};

const PROVIDER_SHORT_EN: Record<string, string> = {
  ninerouter: "9Router",
  zengate: "ZenGate",
  ollama: "Ollama Local/Cloud",
  "gemini-cli": "Antigravity CLI",
  "gemini-robotics": "Gemini Robotics-ER",
  "claude-cli": "Claude Code CLI",
  "codex-cli": "Codex CLI",
  "opencode-cli": "OpenCode CLI",
  "openai-compatible": "Custom API",
  demo: "Offline Demo",
};

function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function AutoBootstrapPanel({
  preserveActiveMode = false,
  autoStart = false,
  autoEnterOnDone = false,
  compact = false,
  onStart,
  onRefreshHealth,
  onComplete,
  onOpenManualGuide,
  onSkip,
}: {
  preserveActiveMode?: boolean;
  autoStart?: boolean;
  autoEnterOnDone?: boolean;
  compact?: boolean;
  onStart?: () => void;
  onRefreshHealth?: () => Promise<void> | void;
  onComplete?: (summary: BootstrapSummaryView) => void;
  onOpenManualGuide?: () => void;
  onSkip?: () => void;
}) {
  const { language } = useAppPreferences();
  const isZh = language !== "en";

  const [phase, setPhase] = useState<"idle" | "running" | "done" | "error">("idle");
  const [percent, setPercent] = useState(0);
  const [stageMessage, setStageMessage] = useState("");
  const [logs, setLogs] = useState<TerminalLogLine[]>([]);
  const [nodes, setNodes] = useState<Record<NodeId, { status: NodeStatus; detail: string }>>({
    cli: { status: "pending", detail: isZh ? "自动扫描本机 CLI" : "Auto-scan local CLIs" },
    ninerouter: { status: "pending", detail: isZh ? "#1 免费保底" : "#1 Free Fallback" },
    zengate: { status: "pending", detail: isZh ? "#2 免费保底" : "#2 Free Fallback" },
    ollama: { status: "pending", detail: isZh ? "离线模型（可选）" : "Offline AI (Optional)" },
  });
  const [summary, setSummary] = useState<BootstrapSummaryView | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [autoEnterPaused, setAutoEnterPaused] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const logSeqRef = useRef(0);
  const terminalEndRef = useRef<HTMLDivElement | null>(null);
  const autoStartFiredRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    terminalEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [logs.length, phase]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const startBootstrap = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    onStart?.();
    setPhase("running");
    setPercent(2);
    setErrorText(null);
    setSummary(null);
    setAutoEnterPaused(false);
    setLogs([]);
    setStageMessage(
      isZh ? "正在连接本机自驱动配置引擎…" : "Connecting to local auto-bootstrap engine…",
    );
    setNodes({
      cli: { status: "pending", detail: isZh ? "待扫描" : "Queued" },
      ninerouter: { status: "pending", detail: isZh ? "#1 免费保底" : "#1 Free Fallback" },
      zengate: { status: "pending", detail: isZh ? "#2 免费保底" : "#2 Free Fallback" },
      ollama: { status: "pending", detail: isZh ? "离线模型（可选）" : "Offline AI (Optional)" },
    });

    let finalSummary: BootstrapSummaryView | null = null;

    try {
      await api.runAutoBootstrapStream(
        {
          allowAutoInstall: true,
          preserveActiveMode,
          lang: isZh ? "zh" : "en",
        },
        {
          onProgress: (ev) => {
            setPercent(Math.max(0, Math.min(100, ev.percent)));
            if (ev.message) setStageMessage(ev.message);
          },
          onLog: (ev) => {
            logSeqRef.current += 1;
            const line: TerminalLogLine = {
              id: logSeqRef.current,
              level: ev.level,
              tag: ev.tag,
              text: ev.text,
              ts: ev.ts,
            };
            setLogs((prev) => [...prev.slice(-160), line]);
          },
          onNode: (ev) => {
            setNodes((prev) => ({
              ...prev,
              [ev.nodeId]: {
                status: ev.status,
                detail: ev.detail,
              },
            }));
          },
          onDone: (sum) => {
            finalSummary = sum;
            setSummary(sum);
            setPercent(100);
            setPhase("done");
          },
          onSnapshot: async () => {
            await onRefreshHealth?.();
          },
          onError: (msg) => {
            setErrorText(msg);
            setPhase("error");
          },
        },
        controller.signal,
      );

      if (!controller.signal.aborted && finalSummary) {
        await onRefreshHealth?.();
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setErrorText((err as Error)?.message || (isZh ? "自动配置连接中断" : "Bootstrap stream interrupted"));
        setPhase("error");
      }
    }
  };

  useEffect(() => {
    if (autoStart && !autoStartFiredRef.current) {
      autoStartFiredRef.current = true;
      void startBootstrap();
    }
  }, [autoStart]);

  // Smooth auto-enter into chat on first-run once bootstrap succeeds (hold 2s so user sees the 100% summary)
  useEffect(() => {
    if (!autoEnterOnDone || phase !== "done" || !summary?.ready || autoEnterPaused) {
      return;
    }
    const timer = window.setTimeout(() => {
      onCompleteRef.current?.(summary);
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [autoEnterOnDone, phase, summary, autoEnterPaused]);

  const providerLabel = (id: string) =>
    isZh ? PROVIDER_SHORT_ZH[id] || id : PROVIDER_SHORT_EN[id] || id;

  const nodeDefs: Array<{ id: NodeId; title: string; rank?: string }> = [
    { id: "cli", title: isZh ? "本机 CLI" : "Local CLIs" },
    { id: "ninerouter", title: "9Router", rank: "#1" },
    { id: "zengate", title: "ZenGate", rank: "#2" },
    { id: "ollama", title: isZh ? "Ollama 离线" : "Ollama", rank: isZh ? "离线" : "Offline" },
  ];

  // -------------------------------------------------------------------------
  // IDLE STATE: Ultra-clean single-button onboarding experience
  // -------------------------------------------------------------------------
  if (phase === "idle") {
    return (
      <div
        className={`w-full rounded-2xl border border-slate-200/90 bg-white ${
          compact ? "px-6 py-7" : "px-7 py-9"
        } text-center shadow-xs`}
      >
        {!compact && (
          <div className="mx-auto mb-4 inline-flex overflow-hidden rounded-2xl shadow-md ring-1 ring-slate-900/10">
            <TedcubLogo className="h-14 w-14" title="Tedcub Robot" />
          </div>
        )}

        <h2 className="text-lg font-semibold tracking-tight text-slate-900">
          {isZh ? "零配置 · 一键自驱动启动" : "Zero-Config One-Click Setup"}
        </h2>
        <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-slate-500">
          {isZh
            ? "支持接入 Gemini Robotics-ER API 或本机模型通道。点击下方按钮后，Tedcub Robot 会自动识别本机可用 AI 工具并完成基础通道配置（如有本机 Ollama 则同步挂载为离线模型）。"
            : "Connect Gemini Robotics-ER or local AI models. Click once and Tedcub Robot will auto-detect local AI CLIs and attach Ollama if installed for offline execution."}
        </p>

        {/* Visual 2-tier fallback route preview pill */}
        <div className="mx-auto mt-4 inline-flex flex-wrap items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-50/90 px-3 py-1.5 text-[11px] text-slate-600">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
          <span className="font-medium text-slate-800">9Router</span>
          <span className="text-slate-400">→</span>
          <span className="font-medium text-slate-700">ZenGate</span>
          <span className="ml-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
            {isZh ? "双路免费保底" : "2-Tier Fallback"}
          </span>
        </div>

        {/* Single primary action button */}
        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={() => void startBootstrap()}
            className="group inline-flex items-center gap-2.5 rounded-2xl bg-slate-900 px-6 py-3 text-sm font-medium text-white shadow-sm transition hover:bg-slate-800 active:scale-[0.99]"
          >
            <Sparkles className="h-4 w-4 text-sky-300 transition group-hover:rotate-12" />
            <span>{isZh ? "一键自动配置并启动" : "Auto-Configure & Launch"}</span>
            <ArrowRight className="h-4 w-4 opacity-80 transition group-hover:translate-x-0.5" />
          </button>
        </div>

        {/* Quiet secondary links */}
        {(onOpenManualGuide || onSkip) && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-4 text-[11.5px] text-slate-400">
            {onOpenManualGuide && (
              <button
                type="button"
                onClick={onOpenManualGuide}
                className="inline-flex items-center gap-1 transition hover:text-slate-600 hover:underline underline-offset-4"
              >
                <Wrench className="h-3 w-3" />
                <span>{isZh ? "打开模型设置手动配置" : "Open Model Settings"}</span>
              </button>
            )}
            {onSkip && (
              <button
                type="button"
                onClick={onSkip}
                className="transition hover:text-slate-600 hover:underline underline-offset-4"
              >
                {isZh ? "暂先跳过体验演示" : "Skip to offline demo"}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // RUNNING / DONE / ERROR STATE: Terminal-style live progress view
  // -------------------------------------------------------------------------
  return (
    <div className="w-full space-y-3 text-left">
      {/* 4-Node Live Routing Pipeline Strip */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {nodeDefs.map((item) => {
          const st = nodes[item.id];
          const isReady = st.status === "ready";
          const isWorking = st.status === "checking" || st.status === "installing";
          return (
            <div
              key={item.id}
              className={`rounded-xl border px-2.5 py-2 transition ${
                isReady
                  ? "border-emerald-200 bg-emerald-50/70"
                  : isWorking
                    ? "border-sky-200 bg-sky-50/70"
                    : "border-slate-200/80 bg-slate-50/70"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  {item.rank && (
                    <span className="rounded bg-slate-900/10 px-1 py-0.5 text-[9.5px] font-semibold text-slate-700">
                      {item.rank}
                    </span>
                  )}
                  <span className="truncate text-[11.5px] font-semibold text-slate-800">
                    {item.title}
                  </span>
                </div>
                {isReady ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                ) : isWorking ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-600" />
                ) : (
                  <span className="h-2 w-2 shrink-0 rounded-full bg-slate-300" />
                )}
              </div>
              <div className="mt-1 truncate text-[10.5px] text-slate-500" title={st.detail}>
                {st.detail}
              </div>
            </div>
          );
        })}
      </div>

      {/* macOS-style Dark Terminal Progress Window */}
      <div className="overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0d1117] text-slate-100 shadow-lg">
        {/* Terminal Title Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/90 bg-[#161b22] px-3.5 py-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
            </div>
            <Terminal className="ml-1 h-3.5 w-3.5 text-slate-400" />
            <span className="truncate font-mono text-[11px] text-slate-300">
              tedcub-bootstrap — auto-setup
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
            {phase === "running" && (
              <span className="inline-flex items-center gap-1 text-sky-300">
                <Loader2 className="h-3 w-3 animate-spin" />
                {percent}%
              </span>
            )}
            {phase === "done" && (
              <span className="text-emerald-400">100% · {((summary?.durationMs || 0) / 1000).toFixed(1)}s</span>
            )}
            {phase === "error" && <span className="text-rose-400">ERROR</span>}
          </div>
        </div>

        {/* Thin Progress Rail */}
        <div className="h-1 w-full bg-slate-800">
          <div
            className={`h-full transition-all duration-300 ${
              phase === "error"
                ? "bg-rose-500"
                : phase === "done" && summary?.ready
                  ? "bg-emerald-400"
                  : "bg-sky-400"
            }`}
            style={{ width: `${Math.max(4, percent)}%` }}
          />
        </div>

        {/* Status Subheader */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/60 px-3.5 py-1.5 text-[11px] text-slate-400">
          <span className="truncate">{stageMessage || (isZh ? "准备中…" : "Preparing…")}</span>
          {phase === "running" && (
            <span className="shrink-0 font-mono text-[10px] text-slate-500">LIVE</span>
          )}
        </div>

        {/* Live Scrolling Monospace Output */}
        <div className="max-h-56 min-h-[168px] overflow-y-auto px-3.5 py-2.5 font-mono text-[11px] leading-[1.6]">
          {logs.map((line) => {
            const tagColor =
              line.level === "ok"
                ? "bg-emerald-500/20 text-emerald-300"
                : line.level === "cmd"
                  ? "bg-sky-500/20 text-sky-300"
                  : line.level === "warn"
                    ? "bg-amber-500/20 text-amber-300"
                    : line.level === "error"
                      ? "bg-rose-500/20 text-rose-300"
                      : "bg-slate-700/70 text-slate-300";
            const textColor =
              line.level === "ok"
                ? "text-emerald-200"
                : line.level === "cmd"
                  ? "text-sky-200"
                  : line.level === "warn"
                    ? "text-amber-200"
                    : line.level === "error"
                      ? "text-rose-200"
                      : "text-slate-300";
            return (
              <div key={line.id} className="flex items-start gap-2 py-0.5">
                <span className="shrink-0 select-none text-[10px] text-slate-500">
                  {formatClock(line.ts)}
                </span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0 text-[9.5px] font-semibold tracking-wide ${tagColor}`}
                >
                  {line.tag}
                </span>
                <span className={`min-w-0 break-words ${textColor}`}>{line.text}</span>
              </div>
            );
          })}
          {phase === "running" && (
            <div className="mt-1 flex items-center gap-1.5 text-slate-400">
              <span className="inline-block h-3.5 w-1.5 animate-pulse bg-sky-400" />
              <span className="text-[10.5px]">{isZh ? "正在执行中…" : "Working…"}</span>
            </div>
          )}
          {errorText && (
            <div className="mt-1 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-rose-200">
              {errorText}
            </div>
          )}
          <div ref={terminalEndRef} />
        </div>
      </div>

      {/* Completion / Recovery Action Footer */}
      {phase === "done" && summary?.ready && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-emerald-200/90 bg-emerald-50/80 px-3.5 py-2.5 text-xs">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>
                {isZh
                  ? `已就绪 ${summary.enabledModules.length} 个通道 · 主力：${providerLabel(summary.activeMode)}`
                  : `${summary.enabledModules.length} modules ready · Primary: ${providerLabel(summary.activeMode)}`}
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-emerald-800/80">
              {summary.freeFallbackChain.length > 0
                ? isZh
                  ? `循环保底路由：${summary.freeFallbackChain.map(providerLabel).join(" → ")}`
                  : `Fallback chain: ${summary.freeFallbackChain.map(providerLabel).join(" → ")}`
                : isZh
                  ? `当前模型：${summary.activeModel}`
                  : `Model: ${summary.activeModel}`}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {autoEnterOnDone && !autoEnterPaused && (
              <button
                type="button"
                onClick={() => setAutoEnterPaused(true)}
                className="rounded-lg border border-emerald-300/80 bg-white px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-50"
              >
                {isZh ? "查看日志" : "Stay"}
              </button>
            )}
            <button
              type="button"
              onClick={() => void startBootstrap()}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-300/80 bg-white px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-50"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{isZh ? "重新体检" : "Re-scan"}</span>
            </button>
            {onComplete && (
              <button
                type="button"
                onClick={() => onComplete(summary)}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800"
              >
                <span>{autoEnterOnDone ? (isZh ? "立即开始对话" : "Start Chatting") : (isZh ? "完成" : "Done")}</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {(phase === "error" || (phase === "done" && !summary?.ready)) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-900">
          <div className="min-w-0 text-[11.5px]">
            {isZh
              ? "未自动打通免费通道（可能本机未安装 npm / 网络受限），可重试或改用手动引导。"
              : "Could not auto-configure a free channel (npm missing or offline). Retry or switch to manual setup."}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void startBootstrap()}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-amber-900 hover:bg-amber-50"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{isZh ? "重试" : "Retry"}</span>
            </button>
            {onOpenManualGuide && (
              <button
                type="button"
                onClick={onOpenManualGuide}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800"
              >
                <Wrench className="h-3 w-3" />
                <span>{isZh ? "打开模型设置" : "Model Settings"}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
