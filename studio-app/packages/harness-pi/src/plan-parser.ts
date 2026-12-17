import type { TaskPlanStep, TaskPlanStepStatus } from "@chat-sop/sop-kernel";

const PLAN_TOOL_NAMES = new Set([
  "update_plan",
  "update_steps",
  "todowrite",
  "todo_write",
  "write_todos",
  "set_plan",
  "plan_update",
]);

export function isPlanToolName(toolName: string | undefined | null): boolean {
  if (!toolName) return false;
  const normalized = toolName.trim().toLowerCase();
  if (PLAN_TOOL_NAMES.has(normalized)) return true;
  // Also tolerate namespaced tool names such as "default_api:update_steps" or "mcp__update_plan"
  const tail = normalized.split(/[:/.]/).pop() || normalized;
  return PLAN_TOOL_NAMES.has(tail);
}

export function normalizePlanStatus(raw: unknown): TaskPlanStepStatus {
  if (typeof raw !== "string") return "pending";
  const s = raw.trim().toLowerCase();
  if (s === "done" || s === "completed" || s === "complete" || s === "finished" || s === "success") {
    return "done";
  }
  if (
    s === "in_progress" ||
    s === "in-progress" ||
    s === "inprogress" ||
    s === "active" ||
    s === "running" ||
    s === "doing" ||
    s === "working"
  ) {
    return "in_progress";
  }
  if (s === "failed" || s === "error" || s === "blocked") {
    return "failed";
  }
  if (s === "skipped" || s === "cancelled" || s === "canceled") {
    return "skipped";
  }
  return "pending";
}

function extractItemTitle(item: unknown): string {
  if (typeof item === "string") return item.trim();
  if (!item || typeof item !== "object") return "";
  const rec = item as Record<string, unknown>;
  const candidates = [rec.title, rec.step, rec.content, rec.label, rec.text, rec.task, rec.name];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) {
      return c.trim();
    }
  }
  return "";
}

/**
 * Normalizes heterogeneous plan/checklist payloads across:
 * - Tedcub Pi `update_plan` ({ steps: [{ title, status }] })
 * - Antigravity `update_steps` ({ steps: [{ title, status }] })
 * - Codex `update_plan` ({ plan: [{ step, status }] })
 * - Claude Code / Gemini CLI / OpenCode `TodoWrite` ({ todos: [{ content, status }] })
 * - ACP native `sessionUpdate: "plan"` ({ entries: [{ content, status }] })
 */
export function normalizePlanPayload(payload: unknown): TaskPlanStep[] | null {
  if (!payload) return null;
  let rawList: unknown[] | null = null;

  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    const listCandidate =
      rec.steps ?? rec.entries ?? rec.todos ?? rec.plan ?? rec.items ?? rec.tasks;
    if (Array.isArray(listCandidate)) {
      rawList = listCandidate;
    } else if (rec.parameters && typeof rec.parameters === "object") {
      return normalizePlanPayload(rec.parameters);
    } else if (rec.args && typeof rec.args === "object") {
      return normalizePlanPayload(rec.args);
    } else if (rec.rawInput && typeof rec.rawInput === "object") {
      return normalizePlanPayload(rec.rawInput);
    }
  }

  if (!rawList || rawList.length === 0) return null;

  const steps: TaskPlanStep[] = [];
  for (let i = 0; i < rawList.length && steps.length < 12; i += 1) {
    const item = rawList[i];
    const title = extractItemTitle(item);
    if (!title) continue;
    const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const rawId = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `step_${steps.length + 1}`;
    steps.push({
      id: rawId,
      title: title.slice(0, 80),
      status: normalizePlanStatus(rec.status ?? rec.state),
    });
  }

  return steps.length > 0 ? steps : null;
}

export function planSignature(steps: TaskPlanStep[]): string {
  return steps.map((s) => `${s.status}:${s.title}`).join("|");
}

export function finalizePlanOnTurnComplete(
  steps: TaskPlanStep[],
  outcome: "done" | "aborted" | "error",
): TaskPlanStep[] {
  if (outcome === "done") {
    return steps.map((s) =>
      s.status === "in_progress" ? { ...s, status: "done" } : s,
    );
  }
  return steps.map((s) =>
    s.status === "in_progress" ? { ...s, status: "failed" } : s,
  );
}
