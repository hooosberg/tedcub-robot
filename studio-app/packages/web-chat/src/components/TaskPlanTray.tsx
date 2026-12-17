import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Loader2,
  MinusCircle,
} from "lucide-react";
import type { TaskPlanStep } from "../api";

export type TaskPlanPhase = "running" | "completing" | "stopped";

export interface LiveTaskPlanState {
  roomId: string;
  steps: TaskPlanStep[];
  phase: TaskPlanPhase;
}

interface TaskPlanTrayProps {
  plan: LiveTaskPlanState | null;
  onDismiss: () => void;
}

const COMPLETE_HOLD_MS = 1200;
const DRAWER_RETRACT_MS = 280;

function StepStatusIcon({ status }: { status: TaskPlanStep["status"] }) {
  if (status === "done") {
    return (
      <CheckCircle2
        className="plan-check-pop h-3.5 w-3.5 shrink-0 text-emerald-500"
        aria-label="已完成"
      />
    );
  }
  if (status === "in_progress") {
    return (
      <Loader2
        className="h-3.5 w-3.5 shrink-0 animate-spin text-slate-800"
        aria-label="进行中"
      />
    );
  }
  if (status === "failed") {
    return (
      <AlertCircle
        className="h-3.5 w-3.5 shrink-0 text-rose-400"
        aria-label="已终止"
      />
    );
  }
  if (status === "skipped") {
    return (
      <MinusCircle
        className="h-3.5 w-3.5 shrink-0 text-slate-300"
        aria-label="已跳过"
      />
    );
  }
  return <Circle className="h-3.5 w-3.5 shrink-0 text-slate-300" aria-label="待执行" />;
}

/**
 * Ultra-minimalist composer top-drawer ("输入框上方伸出的步骤抽屉"):
 * - Docked flush behind/above ChatComposer's flat top edge (no floating gap, no progress bar, no header chrome).
 * - Smoothly slides UP out of the composer when a multi-step plan starts.
 * - Shows ONLY clean left status icons + numbered steps (1. 2. 3.).
 * - Smoothly retracts DOWN back into the composer on completion (after a brief checkmark beat) or immediately when stopped.
 */
export function TaskPlanTray({ plan, onDismiss }: TaskPlanTrayProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const activeRowRef = useRef<HTMLLIElement | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const steps = plan?.steps || [];
  const phase = plan?.phase || "running";
  const total = steps.length;

  const activeStep = useMemo(() => {
    for (const s of steps) {
      if (s.status === "in_progress") return s;
    }
    return null;
  }, [steps]);

  const clearTimers = () => {
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (exitTimerRef.current) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  };

  // Slide UP smoothly out of the composer whenever a running plan appears
  useEffect(() => {
    if (!plan || total === 0) {
      setIsOpen(false);
      return;
    }
    if (phase === "running") {
      clearTimers();
      const raf = window.requestAnimationFrame(() => {
        setIsOpen(true);
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [plan, total, phase, plan?.roomId]);

  // Slide DOWN smoothly back into the composer on completion or immediate user stop
  useEffect(() => {
    if (!plan || total === 0 || phase === "running") return;

    if (phase === "stopped") {
      clearTimers();
      setIsOpen(false);
      exitTimerRef.current = window.setTimeout(() => {
        onDismissRef.current();
      }, DRAWER_RETRACT_MS);
      return () => clearTimers();
    }

    // phase === "completing": pause auto-retract if hovered so user can glance at final checks
    if (hovered) {
      clearTimers();
      return;
    }

    setIsOpen(true);
    holdTimerRef.current = window.setTimeout(() => {
      setIsOpen(false);
      exitTimerRef.current = window.setTimeout(() => {
        onDismissRef.current();
      }, DRAWER_RETRACT_MS);
    }, COMPLETE_HOLD_MS);

    return () => clearTimers();
  }, [plan, total, phase, hovered]);

  // Keep currently active step scrolled cleanly into view for longer checklists
  useEffect(() => {
    if (!isOpen || !activeRowRef.current) return;
    activeRowRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [isOpen, activeStep?.id, activeStep?.title]);

  if (!plan || total === 0) {
    return null;
  }

  const isCompleting = phase === "completing";

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="任务执行步骤"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`relative z-0 mx-[22px] -mb-px grid transition-[grid-template-rows,opacity] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isOpen ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0"
      }`}
    >
      <div className="overflow-hidden">
        <div
          className={`rounded-t-[15px] border border-b-0 bg-[#f4f6f9] transition-[transform,border-color] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isOpen ? "translate-y-0" : "translate-y-2.5"
          } ${
            isCompleting
              ? "border-emerald-200/80 shadow-[0_-4px_16px_rgba(16,185,129,0.06)]"
              : "border-slate-200/85 shadow-[0_-4px_16px_rgba(15,23,42,0.035)]"
          }`}
        >
          <ol className="max-h-40 space-y-0.5 overflow-y-auto px-3 py-2">
            {steps.map((step, idx) => {
              const isActive = step.status === "in_progress" && phase === "running";
              const isDone =
                step.status === "done" || (isCompleting && step.status === "in_progress");
              const effectiveStatus: TaskPlanStep["status"] = isDone ? "done" : step.status;

              return (
                <li
                  key={`${step.id}_${idx}`}
                  ref={isActive ? activeRowRef : undefined}
                  className={`flex items-center gap-2 rounded-lg px-1.5 py-1 text-[12.5px] leading-snug transition-colors duration-200 ${
                    isActive ? "bg-white/80 shadow-[0_1px_2px_rgba(15,23,42,0.03)]" : ""
                  }`}
                >
                  <StepStatusIcon status={effectiveStatus} />
                  <span
                    className={`shrink-0 text-[11.5px] tabular-nums transition-colors duration-200 ${
                      isActive
                        ? "font-medium text-slate-600"
                        : effectiveStatus === "done"
                          ? "text-slate-300"
                          : "text-slate-400"
                    }`}
                  >
                    {idx + 1}.
                  </span>
                  <span
                    className={`min-w-0 flex-1 truncate transition-colors duration-200 ${
                      isActive
                        ? "font-medium text-slate-900"
                        : effectiveStatus === "done"
                          ? "text-slate-400"
                          : effectiveStatus === "failed"
                            ? "text-rose-500"
                            : effectiveStatus === "skipped"
                              ? "text-slate-400 line-through decoration-slate-300"
                              : "text-slate-500"
                    }`}
                  >
                    {step.title}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </div>
  );
}
