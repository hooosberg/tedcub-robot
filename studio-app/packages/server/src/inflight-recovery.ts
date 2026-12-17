import type {
  ExecutionStep,
  InteractivePromptPayload,
  SopKernel,
  TaskPlanStep,
} from "@chat-sop/sop-kernel";
import type { ActiveTurnHubHooks, ActiveTurnRun, HubTurnEvent } from "./active-turns.js";

const CHECKPOINT_MIN_INTERVAL_MS = 2_000;
const CHECKPOINT_MIN_DELTA_CHARS = 400;

/**
 * Lightweight SQLite checkpoint tracker for 1v1 / single-room turns.
 * Persists only on turn start, phase milestones (steps/plan/speaker), and throttled text progress,
 * then deletes cleanly on normal completion or abort so steady-state overhead is near zero.
 */
export function createInflightTurnHooks(kernel: SopKernel): ActiveTurnHubHooks {
  const lastPersistAtByRoom = new Map<string, number>();
  const lastPersistLenByRoom = new Map<string, number>();

  const persistCheckpoint = (run: ActiveTurnRun): void => {
    if (run.kind !== "chat" || !run.roomId) return;
    const room = kernel.getRoom(run.roomId);
    if (!room || room.parentGroupId) return;

    const now = Date.now();
    lastPersistAtByRoom.set(run.roomId, now);
    lastPersistLenByRoom.set(run.roomId, run.text.length);

    kernel.upsertInflightTurn({
      roomId: run.roomId,
      runId: run.runId,
      segmentId: room.activeSegmentId || "seg_001",
      userText: run.userText,
      partialText: run.text || "",
      ...(run.steps.length > 0 ? { steps: run.steps.map((s) => ({ ...s })) } : {}),
      ...(run.plan && run.plan.length > 0 ? { plan: run.plan.map((p) => ({ ...p })) } : {}),
      ...(run.persona?.id ? { personaId: run.persona.id } : {}),
      status: "running",
      startedAt: run.startedAt,
      updatedAt: now,
    });
  };

  return {
    onRunBound: (run) => {
      persistCheckpoint(run);
    },
    onRunEvent: (run, ev: HubTurnEvent) => {
      if (run.kind !== "chat" || !run.roomId) return;
      if (
        ev.type === "speaker_resolved" ||
        ev.type === "persona_initialized" ||
        ev.type === "plan_update" ||
        (ev.type === "step_upsert" && (ev.step.state !== "active" || run.steps.length <= 1))
      ) {
        persistCheckpoint(run);
        return;
      }
      if (ev.type === "delta") {
        const lastAt = lastPersistAtByRoom.get(run.roomId) ?? 0;
        const lastLen = lastPersistLenByRoom.get(run.roomId) ?? 0;
        if (
          Date.now() - lastAt >= CHECKPOINT_MIN_INTERVAL_MS ||
          run.text.length - lastLen >= CHECKPOINT_MIN_DELTA_CHARS
        ) {
          persistCheckpoint(run);
        }
      }
    },
    onRunFinished: (roomId) => {
      lastPersistAtByRoom.delete(roomId);
      lastPersistLenByRoom.delete(roomId);
      kernel.deleteInflightTurn(roomId);
    },
  };
}

/**
 * Reconciles any unclosed 1v1 / single-room turns left behind by a server restart or crash.
 * Converts each interrupted checkpoint into a persisted assistant message carrying a native
 * `InteractivePromptTray` resume card so the user can continue seamlessly with one click.
 */
export function reconcileInterruptedTurns(kernel: SopKernel): number {
  const rows = kernel.listInflightTurns();
  if (rows.length === 0) return 0;

  let recovered = 0;
  for (const row of rows) {
    if (row.status !== "running") {
      kernel.deleteInflightTurn(row.roomId);
      continue;
    }

    const room = kernel.getRoom(row.roomId);
    if (
      !room ||
      room.archived ||
      room.parentGroupId ||
      (typeof room.clearedTs === "number" && row.startedAt < room.clearedTs)
    ) {
      kernel.deleteInflightTurn(row.roomId);
      continue;
    }

    try {
      const recent = kernel.getRoomMessagesWindow(row.roomId, { limit: 6 });
      const latestNonSystem = [...recent.messages]
        .reverse()
        .find((m) => m.role !== "system");
      if (
        latestNonSystem &&
        latestNonSystem.role === "assistant" &&
        Date.parse(latestNonSystem.createdAt) >= row.startedAt
      ) {
        kernel.deleteInflightTurn(row.roomId);
        continue;
      }
    } catch {
      // fall through and recover cleanly
    }

    const isEn = !/[\u4e00-\u9fff]/.test(`${row.userText}\n${row.partialText}`);
    const finishedSteps: ExecutionStep[] = (row.steps || []).map((s) =>
      s.state === "active"
        ? {
            ...s,
            state: "done",
            detail: s.detail
              ? `${s.detail} · ${isEn ? "Interrupted" : "已中断"}`
              : isEn
                ? "Interrupted"
                : "已中断",
          }
        : s,
    );
    const finalizedPlan: TaskPlanStep[] | undefined =
      row.plan && row.plan.length > 0
        ? row.plan.map((p) =>
            p.status === "in_progress" ? { ...p, status: "pending" } : p,
          )
        : undefined;

    const partial = row.partialText.trim();
    const doneSteps = finishedSteps.filter((s) => s.state === "done").length;
    const content = partial
      ? partial
      : doneSteps > 0
        ? isEn
          ? `App restarted (${doneSteps} step(s) completed).`
          : `任务因软件重启中断（已完成 ${doneSteps} 步）。`
        : isEn
          ? "App restarted while processing."
          : "任务因软件重启中断。";

    const interactivePrompt: InteractivePromptPayload = {
      id: `inflight_resume:${row.runId}`,
      source: "harness-pi",
      title: isEn ? "Task interrupted by restart" : "任务因软件重启中断",
      questions: [
        {
          id: "resume_choice",
          kind: "confirm",
          question: isEn
            ? "Task interrupted by restart. Continue?"
            : "任务因软件重启中断，是否继续？",
          options: [
            {
              id: "continue",
              label: isEn ? "Continue" : "继续执行",
              confirmValue: "yes",
              recommended: true,
            },
            {
              id: "dismiss",
              label: isEn ? "Not now" : "暂不继续",
              confirmValue: "no",
            },
          ],
          allowCustom: false,
        },
      ],
    };

    try {
      kernel.recordRoomMessage(row.roomId, {
        role: "assistant",
        content,
        personaId: row.personaId,
        meta: {
          kind: "normal",
          aborted: true,
          ...(finishedSteps.length > 0 ? { steps: finishedSteps } : {}),
          ...(finalizedPlan ? { plan: finalizedPlan } : {}),
          interactivePrompt,
        },
      });
      recovered += 1;
      console.log(
        `[InflightRecovery] reconciled interrupted turn room=${row.roomId} run=${row.runId}`,
      );
    } finally {
      kernel.deleteInflightTurn(row.roomId);
    }
  }
  return recovered;
}
