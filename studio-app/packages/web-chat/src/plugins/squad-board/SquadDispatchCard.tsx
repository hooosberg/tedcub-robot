import React, { useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  GitBranch,
  Loader2,
  Play,
  UserMinus,
  Users,
} from "lucide-react";
import { PersonaAvatar } from "../../components/PersonaAvatar";
import { useAppPreferences } from "../../preferences";
import {
  getSquadDispatchRecord,
  subscribeSquadProgress,
} from "./orchestrator";
import type {
  SquadDelegateSpec,
  SquadDispatchRunRecord,
  SquadPlanSpec,
  SquadRemoveSpec,
} from "./types";

export function SquadDispatchCard({
  recordKey,
  plan,
  disabled = false,
  onExecute,
  onOpenBoard,
}: {
  recordKey: string;
  plan: SquadPlanSpec;
  disabled?: boolean;
  onExecute?: (
    plan: SquadPlanSpec,
    selectedDelegates: SquadDelegateSpec[],
    selectedRemovals: SquadRemoveSpec[],
  ) => Promise<void>;
  onOpenBoard?: (groupRoomId?: string) => void;
}) {
  const { language } = useAppPreferences();
  const isEn = language === "en";

  const [selectedNames, setSelectedNames] = useState<string[]>(() =>
    plan.delegates.map((d) => d.name),
  );
  const [selectedRemovals, setSelectedRemovals] = useState<string[]>(() =>
    (plan.removeMembers || []).map((r) => r.name),
  );
  const [runRecord, setRunRecord] = useState<SquadDispatchRunRecord | null>(() =>
    getSquadDispatchRecord(recordKey),
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setRunRecord(getSquadDispatchRecord(recordKey));
    return subscribeSquadProgress((rec) => {
      if (rec.key === recordKey) {
        setRunRecord({ ...rec, members: [...rec.members] });
      }
    });
  }, [recordKey]);

  const phase = runRecord?.phase || "idle";
  const isRunning =
    submitting || phase === "assembling" || phase === "dispatching" || phase === "summarizing";
  const isDone = phase === "done";
  const removeList = plan.removeMembers || [];
  const totalChosen = selectedNames.length + selectedRemovals.length;

  const toggleDelegate = (name: string) => {
    if (isRunning || isDone) return;
    setSelectedNames((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name],
    );
  };

  const toggleRemoval = (name: string) => {
    if (isRunning || isDone) return;
    setSelectedRemovals((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name],
    );
  };

  const handleConfirm = async () => {
    if (!onExecute || isRunning || totalChosen === 0) return;
    const chosenDelegates = plan.delegates.filter((d) => selectedNames.includes(d.name));
    const chosenRemovals = removeList.filter((r) => selectedRemovals.includes(r.name));
    if (chosenDelegates.length === 0 && chosenRemovals.length === 0) return;
    setSubmitting(true);
    try {
      await onExecute(plan, chosenDelegates, chosenRemovals);
    } finally {
      setSubmitting(false);
    }
  };

  const isMerge = plan.mode === "merge";
  const keepCompletedList = plan.keepCompleted || [];

  const confirmButtonText = (() => {
    if (selectedNames.length > 0 && selectedRemovals.length > 0) {
      return isEn
        ? `Confirm & Run (${selectedNames.length} assigned, ${selectedRemovals.length} removed)`
        : `确认调整并开始（派活 ${selectedNames.length} 人 · 请出 ${selectedRemovals.length} 人）`;
    }
    if (selectedRemovals.length > 0 && selectedNames.length === 0) {
      return isEn
        ? `Confirm Removal (${selectedRemovals.length})`
        : `确认请出群（${selectedRemovals.length} 人）`;
    }
    if (isMerge) {
      return isEn
        ? `Update Task Map & Continue (${selectedNames.length})`
        : `确认更新任务脑图并继续（${selectedNames.length} 人）`;
    }
    return isEn
      ? `Start Group & Assign (${selectedNames.length})`
      : `确认拉群并分派（${selectedNames.length} 人）`;
  })();

  return (
    <div className="mt-3 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_2px_10px_rgba(15,23,42,0.04)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/85 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
            <Users className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <div className="truncate text-xs font-semibold text-slate-900">
                {plan.projectTitle}
              </div>
              {isMerge && (
                <span className="shrink-0 rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                  {isEn ? "Merge Update" : "合并更新"}
                </span>
              )}
            </div>
            <div className="truncate text-[11px] text-slate-500">
              {plan.mainBrief}
            </div>
          </div>
        </div>

        {onOpenBoard && (isRunning || isDone) && (
          <button
            type="button"
            onClick={() => onOpenBoard(runRecord?.groupRoomId)}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
          >
            <GitBranch className="h-3 w-3 text-slate-500" />
            <span>{isEn ? "Task Map" : "任务脑图"}</span>
          </button>
        )}
      </div>

      {/* Preserved Completed Members (Merge Mode) */}
      {keepCompletedList.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-emerald-100/80 bg-emerald-50/45 px-3.5 py-2 text-[11px] text-emerald-800">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <span className="font-medium">
            {isEn ? "Preserved completed:" : "保留已完成节点："}
          </span>
          <span>{keepCompletedList.join(isEn ? ", " : "、")}</span>
        </div>
      )}

      {/* Delegate Role List (Invite & Assign) */}
      {plan.delegates.length > 0 && (
        <div className="divide-y divide-slate-100">
          {plan.delegates.map((d) => {
            const checked = selectedNames.includes(d.name);
            const memberRun = runRecord?.members.find((m) => m.specName === d.name);
            return (
              <div
                key={d.name}
                onClick={() => toggleDelegate(d.name)}
                className={`flex items-start gap-2.5 px-3.5 py-2.5 transition ${
                  isRunning || isDone ? "cursor-default" : "cursor-pointer hover:bg-slate-50/80"
                } ${!checked && !isDone ? "opacity-50" : ""}`}
              >
                {!isDone ? (
                  <span
                    className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                      checked
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white"
                    }`}
                  >
                    {checked && <Check className="h-2.5 w-2.5" />}
                  </span>
                ) : (
                  <span className="mt-1 flex h-4 w-4 shrink-0 items-center justify-center text-emerald-600">
                    <CheckCircle2 className="h-4 w-4" />
                  </span>
                )}

                <PersonaAvatar
                  avatar={memberRun?.personaAvatar || d.avatar}
                  name={d.name}
                  className="mt-0.5 h-8 w-8 shrink-0 rounded-xl ring-1 ring-slate-200/70"
                  emojiClassName="text-sm"
                />

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-slate-900">
                        {d.name}
                      </span>
                      <span className="truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                        {d.role}
                      </span>
                    </div>

                    {memberRun?.status === "running" && (
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-indigo-600">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>{isEn ? "Working" : "处理中"}</span>
                      </span>
                    )}
                    {memberRun?.status === "paused" && (
                      <span className="text-[10.5px] font-medium text-amber-600">
                        {isEn ? "Paused" : "已暂停"}
                      </span>
                    )}
                    {memberRun?.status === "skipped" && (
                      <span className="text-[10.5px] font-medium text-slate-400">
                        {isEn ? "Skipped" : "已跳过"}
                      </span>
                    )}
                    {memberRun?.status === "done" && (
                      <span className="text-[10.5px] font-medium text-emerald-600">
                        {isEn ? "Done" : "已完成"}
                      </span>
                    )}
                  </div>

                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-600">
                    {d.task}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Removal List (Dismiss unneeded members) */}
      {removeList.length > 0 && (
        <div className="divide-y divide-rose-100/70 border-t border-slate-100 bg-rose-50/35">
          {removeList.map((r) => {
            const checked = selectedRemovals.includes(r.name);
            return (
              <div
                key={r.name}
                onClick={() => toggleRemoval(r.name)}
                className={`flex items-start gap-2.5 px-3.5 py-2.5 transition ${
                  isRunning || isDone ? "cursor-default" : "cursor-pointer hover:bg-rose-50/70"
                } ${!checked && !isDone ? "opacity-50" : ""}`}
              >
                {!isDone ? (
                  <span
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                      checked
                        ? "border-rose-600 bg-rose-600 text-white"
                        : "border-slate-300 bg-white"
                    }`}
                  >
                    {checked && <Check className="h-2.5 w-2.5" />}
                  </span>
                ) : (
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center text-rose-500">
                    <UserMinus className="h-3.5 w-3.5" />
                  </span>
                )}
                <div className="min-w-0 flex-1 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-slate-800">{r.name}</span>
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                      {isEn ? "Remove" : "请出群"}
                    </span>
                  </div>
                  {r.reason && (
                    <p className="mt-0.5 text-[11px] text-slate-500">{r.reason}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Footer Action Bar */}
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2.5">
        {isRunning ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-indigo-700">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span className="truncate">
              {runRecord?.statusText || (isEn ? "Running…" : "正在执行…")}
            </span>
          </div>
        ) : phase === "paused" ? (
          <div className="flex w-full items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-amber-700">
              {runRecord?.statusText || (isEn ? "Paused" : "流程已暂停")}
            </span>
            {onOpenBoard && (
              <button
                type="button"
                onClick={() => onOpenBoard(runRecord?.groupRoomId)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-slate-800"
              >
                <GitBranch className="h-3 w-3 shrink-0" />
                <span>{isEn ? "Task Map" : "看脑图"}</span>
              </button>
            )}
          </div>
        ) : isDone ? (
          <div className="flex w-full items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>{runRecord?.statusText || (isEn ? "Completed" : "已完成")}</span>
            </span>
            {onOpenBoard && (
              <button
                type="button"
                onClick={() => onOpenBoard(runRecord?.groupRoomId)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-slate-800"
              >
                <GitBranch className="h-3 w-3 shrink-0" />
                <span>{isEn ? "Task Map" : "看脑图"}</span>
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            disabled={disabled || totalChosen === 0 || !onExecute}
            onClick={() => void handleConfirm()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            <span>{confirmButtonText}</span>
          </button>
        )}
      </div>
    </div>
  );
}
