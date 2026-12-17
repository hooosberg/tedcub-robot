import React, { useEffect, useMemo, useRef, useState } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  FlaskConical,
  Globe,
  Hammer,
  Pencil,
  Search,
  ShieldAlert,
  Sparkles,
  Terminal,
} from "lucide-react";
import type { ExecutionStep, SopActivationSummary } from "../api";
import { useAppPreferences } from "../preferences";
import type { AppLanguage } from "../i18n";
import { splitStreamTokens, useFramePacedText } from "../utils/streaming-motion";
import {
  buildDoneSummary,
  classifyExecutionPhase,
  classifyToolStepPhase,
  formatDurationCompact,
  formatExecutionStepTitle,
  getPhasePhrases,
} from "../utils/execution-status";

interface WaterfallLine {
  key: string;
  text: string;
  active?: boolean;
  wrap?: boolean;
  tone?: "normal" | "muted" | "warn" | "error";
}

function StepIcon({ step }: { step: ExecutionStep }) {
  if (step.state === "active") {
    return <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-slate-500" />;
  }
  if (step.state === "blocked") {
    return <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" />;
  }
  if (step.state === "error") {
    return <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />;
  }
  if (step.kind === "sop") {
    return <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600" />;
  }
  if (step.kind === "thinking") {
    return <Brain className="h-3.5 w-3.5 shrink-0 text-violet-500" />;
  }
  if (step.kind === "tool") {
    const toolPhase = classifyToolStepPhase(step);
    if (toolPhase === "waiting_approval") {
      return <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" />;
    }
    if (toolPhase === "scheduling_waiting") {
      return <Clock className="h-3.5 w-3.5 shrink-0 text-sky-600" />;
    }
    if (toolPhase === "testing") {
      return <FlaskConical className="h-3.5 w-3.5 shrink-0 text-emerald-600" />;
    }
    if (toolPhase === "building_checking") {
      return <Hammer className="h-3.5 w-3.5 shrink-0 text-slate-600" />;
    }
    if (toolPhase === "reading") {
      return <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />;
    }
    if (toolPhase === "editing") {
      return <Pencil className="h-3.5 w-3.5 shrink-0 text-slate-500" />;
    }
    if (toolPhase === "searching") {
      return <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />;
    }
    if (toolPhase === "web_research" || toolPhase === "gui_automation") {
      return <Globe className="h-3.5 w-3.5 shrink-0 text-slate-500" />;
    }
    if (toolPhase === "sop_context") {
      return <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600" />;
    }
    return <Terminal className="h-3.5 w-3.5 shrink-0 text-slate-600" />;
  }
  return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />;
}

/**
 * Turns structured execution steps (SOP sniff, streaming thinking text, tool invocations)
 * into a clean plain-text stream for the 4~5 line Codex-style frameless waterfall viewport.
 */
function buildWaterfallLines(steps: ExecutionStep[], language: AppLanguage): WaterfallLine[] {
  const lines: WaterfallLine[] = [];
  const isEn = language === "en";

  for (const step of steps) {
    const isStepActive = step.state === "active";
    const stepTitle = formatExecutionStepTitle(step.title, language);

    if (step.kind === "thinking") {
      const rawThought = step.outputPreview?.trim();
      if (rawThought) {
        const thoughtLines = rawThought
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        // Keep a generous rolling window so mid-stream lines aren't dropped from the top
        // (dropping top lines shifts track scrollHeight and causes visual jumps).
        const startOffset = Math.max(0, thoughtLines.length - 150);
        const recentLines = thoughtLines.slice(startOffset);
        recentLines.forEach((line, idx) => {
          lines.push({
            key: `${step.id}_p_${startOffset + idx}`,
            text: line,
            active: isStepActive && idx === recentLines.length - 1,
            wrap: true,
            tone: "normal",
          });
        });
      } else if (step.detail) {
        lines.push({
          key: `${step.id}_d`,
          text: `${stepTitle} · ${step.detail}`,
          active: isStepActive,
          wrap: true,
          tone: isStepActive ? "normal" : "muted",
        });
      } else {
        lines.push({
          key: `${step.id}_h`,
          text: stepTitle,
          active: isStepActive,
          wrap: false,
          tone: isStepActive ? "normal" : "muted",
        });
      }
      continue;
    }

    if (step.kind === "tool") {
      const suffix =
        step.state === "blocked"
          ? isEn
            ? " · Blocked"
            : " · 已拦截"
          : step.state === "error"
            ? isEn
              ? " · Error"
              : " · 异常"
              : step.durationMs !== undefined
                ? ` · ${formatDurationCompact(step.durationMs)}`
                : "";
      const text = step.detail
        ? `${stepTitle}${isEn ? ": " : "："}${step.detail}${suffix}`
        : `${stepTitle}${suffix}`;
      lines.push({
        key: `${step.id}_tool`,
        text,
        active: isStepActive,
        wrap: false,
        tone: step.state === "blocked" ? "warn" : step.state === "error" ? "error" : "normal",
      });
      if (step.outputPreview && step.state !== "active") {
        const previewLines = step.outputPreview
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const previewFirstLine =
          previewLines.find((l) => !/^Command exited/i.test(l) && !/^Command output:?$/i.test(l)) ||
          previewLines[0];
        if (previewFirstLine) {
          lines.push({
            key: `${step.id}_tool_out`,
            text: `↳ ${previewFirstLine.slice(0, 120)}`,
            active: false,
            wrap: false,
            tone:
              step.state === "blocked"
                ? "warn"
                : step.state === "error"
                  ? "error"
                  : "muted",
          });
        }
      }
      continue;
    }

    // SOP / system step
    const summary = step.detail ? `${stepTitle} · ${step.detail}` : stepTitle;
    lines.push({
      key: `${step.id}_sop`,
      text: summary,
      active: isStepActive,
      wrap: false,
      tone: "muted",
    });
  }

  return lines;
}

const MAX_WATERFALL_HEIGHT_PX = 88;
const SOFT_TAIL_CHARS = 24;

function LiveElapsedTimer({ startedAt }: { startedAt: number | null }) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const origin = startedAt && startedAt > 0 ? startedAt : Date.now();
    let timer: number | null = null;

    const syncNow = () => setElapsedMs(Math.max(0, Date.now() - origin));
    const stopTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      if (timer !== null || document.hidden) return;
      timer = window.setInterval(syncNow, 1_000);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stopTimer();
      } else {
        syncNow();
        startTimer();
      }
    };

    syncNow();
    startTimer();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [startedAt]);

  if (elapsedMs < 600) return null;
  return (
    <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
      {formatDurationCompact(elapsedMs)}
    </span>
  );
}

/**
 * Renders an actively streaming plain-text line with prefix-stable token fade-in
 * so newly revealed words soften into view instead of popping abruptly.
 */
function SoftStreamingLineText({
  text,
  active,
}: {
  text: string;
  active: boolean;
}) {
  const rendered = useMemo(() => {
    if (!active || !text) return text;
    const tokens = splitStreamTokens(text);
    const tailCutoff = Math.max(0, text.length - SOFT_TAIL_CHARS);
    let prefix = "";
    const tail: Array<{ start: number; text: string }> = [];
    let cursor = 0;

    for (const token of tokens) {
      const start = cursor;
      cursor += token.length;
      if (cursor <= tailCutoff) {
        prefix += token;
      } else {
        tail.push({ start, text: token });
      }
    }

    return (
      <>
        {prefix && <span key="prefix">{prefix}</span>}
        {tail.map((t) => (
          <span key={t.start} className="stream-token-fade">
            {t.text}
          </span>
        ))}
      </>
    );
  }, [text, active]);

  return <>{rendered}</>;
}

/**
 * Codex / Claude-inspired frameless live activity & thinking waterfall:
 * - Provider-agnostic: renders SOP guardrails, model phase, tool invocations (+ 1-line result),
 *   and (whenever the underlying engine provides it) smoothly paced live thinking text.
 * - While live (before final text starts): grows smoothly line-by-line up to ~4.5 lines,
 *   glides upward with GPU-composited subpixel translate3d damping, softly fades older top lines,
 *   and folds smoothly away once the main reply begins.
 * - Clicking anywhere expands the full chronological trace on demand.
 */
export const ExecutionTimeline = React.memo(function ExecutionTimeline({
  steps,
  sopActivation,
  live = false,
  startedAt = null,
  hasStartedText = false,
  hasPendingApproval = false,
  totalDurationMs,
}: {
  steps: ExecutionStep[];
  sopActivation?: SopActivationSummary;
  live?: boolean;
  startedAt?: number | null;
  hasStartedText?: boolean;
  hasPendingApproval?: boolean;
  totalDurationMs?: number;
}) {
  const [open, setOpen] = useState(false);
  const wantWaterfall = live && !hasStartedText && !open;
  const [renderWaterfall, setRenderWaterfall] = useState(wantWaterfall);
  const waterfallRef = useRef<HTMLDivElement | null>(null);
  const waterfallTrackRef = useRef<HTMLDivElement | null>(null);
  const wantWaterfallRef = useRef(wantWaterfall);
  wantWaterfallRef.current = wantWaterfall;

  useEffect(() => {
    if (wantWaterfall) {
      setRenderWaterfall(true);
    } else if (!live || open) {
      // Collapse immediately when streaming ends or user expands full trace
      setRenderWaterfall(false);
    }
  }, [wantWaterfall, live, open]);

  // Identify the latest active thinking step with streaming outputPreview for smooth typewriter pacing
  const latestThinkingStep = useMemo(() => {
    if (!renderWaterfall || !steps) return null;
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i];
      if (s.kind === "thinking" && s.outputPreview?.trim()) return s;
    }
    return null;
  }, [renderWaterfall, steps]);

  const pacedThoughtText = useFramePacedText(
    latestThinkingStep?.outputPreview?.trim() || "",
    wantWaterfall && Boolean(latestThinkingStep),
    { baseCps: 75, backlogFactor: 3.2, maxCps: 1200, minIntervalMs: 16, resetOnPrefixMismatch: true },
  );

  const displaySteps = useMemo(() => {
    if (!latestThinkingStep || !renderWaterfall) return steps || [];
    return (steps || []).map((s) =>
      s.id === latestThinkingStep.id
        ? { ...s, outputPreview: pacedThoughtText || s.outputPreview?.slice(0, 1) }
        : s,
    );
  }, [steps, latestThinkingStep, pacedThoughtText, renderWaterfall]);

  const { language, fontScale } = useAppPreferences();
  const isEn = language === "en";
  const maxWaterfallHeightPx = Math.round(MAX_WATERFALL_HEIGHT_PX * fontScale);
  const maxWaterfallHeightPxRef = useRef(maxWaterfallHeightPx);
  maxWaterfallHeightPxRef.current = maxWaterfallHeightPx;
  const waterfallLines = useMemo(
    () => buildWaterfallLines(displaySteps, language),
    [displaySteps, language],
  );
  const waterfallLinesCount = waterfallLines.length;

  // Sub-pixel damped height + translate3d upward glide (no scrollTop integer quantization, no React re-renders per frame)
  const animStateRef = useRef({
    height: 0,
    offset: 0,
    peakOpenHeight: 24,
    lastTs: null as number | null,
    rafId: null as number | null,
  });

  const ensureLoopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!renderWaterfall) {
      ensureLoopRef.current = null;
      if (animStateRef.current.rafId !== null) {
        cancelAnimationFrame(animStateRef.current.rafId);
        animStateRef.current.rafId = null;
      }
      animStateRef.current.height = 0;
      animStateRef.current.offset = 0;
      animStateRef.current.lastTs = null;
      return;
    }

    const viewportEl = waterfallRef.current;
    const trackEl = waterfallTrackRef.current;
    if (!viewportEl || !trackEl) return;

    const stepMotion = (now: number) => {
      const state = animStateRef.current;
      const prevTs = state.lastTs;
      state.lastTs = now;
      const dt = prevTs === null ? 1 / 60 : Math.min(0.05, Math.max(0.001, (now - prevTs) / 1000));

      const contentH = trackEl.scrollHeight;
      const isWanting = wantWaterfallRef.current;
      const maxH = maxWaterfallHeightPxRef.current;
      const targetHeight = isWanting ? Math.min(contentH, maxH) : 0;
      if (isWanting && targetHeight > 0) {
        state.peakOpenHeight = Math.max(24, targetHeight);
      }
      const targetOffset = Math.max(0, contentH - maxH);

      const heightLambda = isWanting ? 15 : 18;
      const offsetLambda = 11;
      const alphaH = 1 - Math.exp(-heightLambda * dt);
      const alphaY = 1 - Math.exp(-offsetLambda * dt);

      const diffH = targetHeight - state.height;
      const diffY = targetOffset - state.offset;

      state.height = Math.abs(diffH) <= 0.35 ? targetHeight : state.height + diffH * alphaH;
      state.offset = Math.abs(diffY) <= 0.35 ? targetOffset : state.offset + diffY * alphaY;

      viewportEl.style.height = `${Math.max(0, state.height).toFixed(2)}px`;
      viewportEl.style.opacity = isWanting
        ? "1"
        : Math.max(0, Math.min(1, state.height / Math.max(1, state.peakOpenHeight))).toFixed(3);
      viewportEl.classList.toggle("thinking-waterfall-viewport--faded", targetOffset > 2);
      trackEl.style.transform = `translate3d(0, -${Math.max(0, state.offset).toFixed(2)}px, 0)`;

      const settled = Math.abs(targetHeight - state.height) <= 0.35 && Math.abs(targetOffset - state.offset) <= 0.35;
      if (settled) {
        state.rafId = null;
        state.lastTs = null;
        if (!isWanting && state.height <= 0.4) {
          setRenderWaterfall(false);
        }
        return;
      }

      state.rafId = requestAnimationFrame(stepMotion);
    };

    const ensureLoop = () => {
      if (typeof document !== "undefined" && document.hidden) {
        const state = animStateRef.current;
        if (state.rafId !== null) {
          cancelAnimationFrame(state.rafId);
          state.rafId = null;
        }
        const contentH = trackEl.scrollHeight;
        const isWanting = wantWaterfallRef.current;
        const maxH = maxWaterfallHeightPxRef.current;
        const targetHeight = isWanting ? Math.min(contentH, maxH) : 0;
        const targetOffset = Math.max(0, contentH - maxH);
        state.height = targetHeight;
        state.offset = targetOffset;
        state.lastTs = null;
        viewportEl.style.height = `${Math.max(0, targetHeight).toFixed(2)}px`;
        viewportEl.style.opacity = isWanting ? "1" : "0";
        viewportEl.classList.toggle("thinking-waterfall-viewport--faded", targetOffset > 2);
        trackEl.style.transform = `translate3d(0, -${Math.max(0, targetOffset).toFixed(2)}px, 0)`;
        if (!isWanting && targetHeight <= 0.4) {
          setRenderWaterfall(false);
        }
        return;
      }
      if (animStateRef.current.rafId === null) {
        animStateRef.current.lastTs = null;
        animStateRef.current.rafId = requestAnimationFrame(stepMotion);
      }
    };
    ensureLoopRef.current = ensureLoop;
    // When restoring an already-populated live thinking waterfall (e.g., switching back to a running room),
    // snap immediately to its current height/offset on mount instead of animating up from 0px.
    if (wantWaterfallRef.current && animStateRef.current.height === 0 && trackEl.scrollHeight > 30) {
      const contentH = trackEl.scrollHeight;
      const maxH = maxWaterfallHeightPxRef.current;
      const targetHeight = Math.min(contentH, maxH);
      const targetOffset = Math.max(0, contentH - maxH);
      animStateRef.current.height = targetHeight;
      animStateRef.current.offset = targetOffset;
      animStateRef.current.peakOpenHeight = Math.max(24, targetHeight);
      viewportEl.style.height = `${targetHeight.toFixed(2)}px`;
      viewportEl.style.opacity = "1";
      viewportEl.classList.toggle("thinking-waterfall-viewport--faded", targetOffset > 2);
      trackEl.style.transform = `translate3d(0, -${targetOffset.toFixed(2)}px, 0)`;
    }
    ensureLoop();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => ensureLoop());
      ro.observe(trackEl);
    }

    const onVisibility = () => {
      if (!document.hidden) {
        ensureLoop();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      ensureLoopRef.current = null;
      ro?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      if (animStateRef.current.rafId !== null) {
        cancelAnimationFrame(animStateRef.current.rafId);
        animStateRef.current.rafId = null;
      }
    };
  }, [renderWaterfall]);

  useEffect(() => {
    if (renderWaterfall) {
      ensureLoopRef.current?.();
    }
  }, [renderWaterfall, wantWaterfall, waterfallLinesCount, maxWaterfallHeightPx]);

  const phase = useMemo(
    () =>
      classifyExecutionPhase({
        live,
        hasStartedText,
        hasPendingApproval,
        steps: steps || [],
      }),
    [live, hasStartedText, hasPendingApproval, steps],
  );
  const phasePhrases = useMemo(
    () => getPhasePhrases(phase, language),
    [phase, language],
  );
  const [phraseIdx, setPhraseIdx] = useState(0);

  useEffect(() => {
    setPhraseIdx(0);
    if (!live || phasePhrases.length <= 1) return;

    let timer: number | null = null;
    const tick = () => setPhraseIdx((prev) => (prev + 1) % phasePhrases.length);
    const stopTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      if (timer !== null || document.hidden) return;
      timer = window.setInterval(tick, 3_600);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stopTimer();
      } else {
        startTimer();
      }
    };

    startTimer();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [live, phase, phasePhrases]);

  if (!steps || steps.length === 0) return null;

  const blockedCount = steps.filter((s) => s.state === "blocked").length;
  const toolCount = steps.filter((s) => s.kind === "tool").length;

  const liveLabel = phasePhrases[phraseIdx % phasePhrases.length] || phasePhrases[0];
  const doneLabel = buildDoneSummary({
    steps,
    sopActivation,
    totalDurationMs,
    language,
  });

  const liveDotColorClass =
    phase === "waiting_approval" || phase === "error_recovery"
      ? "bg-amber-500"
      : phase === "scheduling_waiting"
        ? "bg-sky-500"
        : phase === "testing"
          ? "bg-emerald-500"
          : "bg-slate-500";

  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className="mb-1.5 w-full max-w-full">
      {/* Ultra-light frameless trigger row (vertically centered with 32px avatar when live) */}
      <Collapsible.Trigger asChild>
        <button
          type="button"
          className={`group/think inline-flex max-w-full items-center gap-1.5 text-left text-[12px] text-slate-400 transition hover:text-slate-700 ${
            live && !hasStartedText ? "min-h-[32px] py-1" : "py-0.5"
          }`}
        >
          {live ? (
            <span className="flex items-center pr-0.5">
              <span className={`h-1.5 w-1.5 animate-pulse rounded-full ${liveDotColorClass}`} />
            </span>
          ) : blockedCount > 0 ? (
            <ShieldAlert className="h-3 w-3 shrink-0 text-amber-600" />
          ) : null}

          <span
            className={`truncate font-medium ${
              live
                ? "thinking-shimmer-text"
                : "text-slate-400 group-hover/think:text-slate-600"
            }`}
          >
            {live ? (
              <span key={`${phase}:${phraseIdx}`} className="thinking-phrase-swap inline-block">
                {liveLabel}
              </span>
            ) : (
              doneLabel
            )}
          </span>

          {live && <LiveElapsedTimer startedAt={startedAt} />}

          {live && toolCount > 0 && (
            <span className="shrink-0 text-[11px] text-slate-400">
              · {isEn ? `${toolCount} tool${toolCount > 1 ? "s" : ""}` : `${toolCount} 步工具`}
            </span>
          )}

          <ChevronRight
            className={`h-3 w-3 shrink-0 text-slate-400 transition-transform duration-150 ${
              open ? "rotate-90" : ""
            }`}
          />
        </button>
      </Collapsible.Trigger>

      {/* Frameless 4~5 line max-height plain-text live activity window (zero scrollbar, smooth upward glide) */}
      {renderWaterfall && (
        <div
          ref={waterfallRef}
          onClick={() => setOpen(true)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setOpen(true);
            }
          }}
          title={isEn ? "Click to expand full reasoning trace" : "点击展开完整思考与执行过程"}
          className="thinking-waterfall-viewport mt-0.5 w-full max-w-full cursor-pointer select-none"
        >
          <div ref={waterfallTrackRef} className="thinking-waterfall-track flex flex-col space-y-1">
            {waterfallLines.map((line, idx) => {
              const isLatest = idx === waterfallLines.length - 1;
              const isTypingThought =
                wantWaterfall && isLatest && Boolean(latestThinkingStep) && Boolean(pacedThoughtText);
              const colorClass =
                line.tone === "error"
                  ? "text-rose-600"
                  : line.tone === "warn"
                    ? "text-amber-700"
                    : line.tone === "muted"
                      ? isLatest
                        ? "text-slate-500"
                        : "text-slate-400"
                      : isLatest
                        ? "text-slate-700"
                        : "text-slate-500";
              return (
                <div
                  key={line.key}
                  className={`thinking-line-enter text-[12.5px] leading-[1.58] transition-colors duration-200 ${
                    line.wrap
                      ? "whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                      : "truncate"
                  } ${colorClass}`}
                >
                  <SoftStreamingLineText text={line.text} active={isTypingThought} />
                  {isTypingThought && <span className="thinking-caret" aria-hidden="true" />}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Full expanded view (only shown when user explicitly clicks to inspect the entire trace) */}
      <Collapsible.Content className="mt-1.5 max-w-full overflow-hidden">
        <div className="max-h-80 space-y-1.5 overflow-y-auto border-l-2 border-slate-200/90 pl-3 pr-1 py-0.5 text-xs">
          {steps.map((step) => (
            <div key={step.id} className="py-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <StepIcon step={step} />
                  <span className="truncate font-medium text-slate-700">
                    {formatExecutionStepTitle(step.title, language)}
                  </span>
                  {step.state === "blocked" && (
                    <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                      {isEn ? "Blocked" : "已拦截"}
                    </span>
                  )}
                  {step.state === "error" && (
                    <span className="shrink-0 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                      {isEn ? "Error" : "异常"}
                    </span>
                  )}
                </div>
                {step.durationMs !== undefined && (
                  <span className="shrink-0 font-mono text-[10.5px] text-slate-400">
                    {formatDurationCompact(step.durationMs)}
                  </span>
                )}
              </div>

              {step.detail && (
                <div className="mt-0.5 pl-5 font-mono text-[11px] leading-relaxed text-slate-500 break-words">
                  {step.detail}
                </div>
              )}

              {step.outputPreview && (
                <pre className="mt-1 max-h-40 overflow-auto pl-5 font-mono text-[10.5px] leading-relaxed text-slate-600 whitespace-pre-wrap break-words">
                  {step.outputPreview}
                </pre>
              )}
            </div>
          ))}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
});
