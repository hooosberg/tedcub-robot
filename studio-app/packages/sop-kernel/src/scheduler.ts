import type {
  CreateScheduledTaskInput,
  ScheduledTask,
  ScheduledTaskKind,
  UpdateScheduledTaskPatch,
} from "./types.js";

const CRON_ALIASES: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
};

interface ParsedCronField {
  wildcard: boolean;
  values: Set<number>;
}

interface ParsedCron {
  minute: ParsedCronField;
  hour: ParsedCronField;
  dayOfMonth: ParsedCronField;
  month: ParsedCronField;
  dayOfWeek: ParsedCronField;
}

function parseFieldToken(
  token: string,
  min: number,
  max: number,
  mapValue?: (v: number) => number,
): number[] {
  const trimmed = token.trim();
  if (!trimmed) throw new Error("Empty cron field token");

  const [rangePart, stepPart] = trimmed.split("/");
  if (trimmed.split("/").length > 2) {
    throw new Error(`Invalid cron step syntax: ${trimmed}`);
  }

  const step = stepPart !== undefined ? Number.parseInt(stepPart, 10) : 1;
  if (!Number.isInteger(step) || step <= 0) {
    throw new Error(`Invalid cron step value: ${trimmed}`);
  }

  let start = min;
  let end = max;
  if (rangePart !== "*") {
    if (rangePart.includes("-")) {
      const [rawA, rawB] = rangePart.split("-");
      if (rangePart.split("-").length !== 2) {
        throw new Error(`Invalid cron range: ${trimmed}`);
      }
      start = Number.parseInt(rawA, 10);
      end = Number.parseInt(rawB, 10);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
        throw new Error(`Invalid cron range bounds: ${trimmed}`);
      }
    } else {
      const single = Number.parseInt(rangePart, 10);
      if (!Number.isInteger(single)) {
        throw new Error(`Invalid cron number: ${trimmed}`);
      }
      start = single;
      end = stepPart !== undefined ? max : single;
    }
  }

  if (start < min || end > max) {
    throw new Error(`Cron value out of range [${min}-${max}]: ${trimmed}`);
  }

  const out: number[] = [];
  for (let v = start; v <= end; v += step) {
    out.push(mapValue ? mapValue(v) : v);
  }
  return out;
}

function parseCronField(
  expr: string,
  min: number,
  max: number,
  mapValue?: (v: number) => number,
): ParsedCronField {
  const clean = expr.trim();
  const values = new Set<number>();
  for (const part of clean.split(",")) {
    for (const v of parseFieldToken(part, min, max, mapValue)) {
      values.add(v);
    }
  }
  if (values.size === 0) {
    throw new Error(`Cron field matched no values: ${expr}`);
  }
  return {
    wildcard: clean === "*",
    values,
  };
}

export function normalizeCronExpr(raw: string): string {
  const trimmed = raw.trim();
  const alias = CRON_ALIASES[trimmed.toLowerCase()];
  return (alias || trimmed).replace(/\s+/g, " ");
}

export function parseCronExpr(raw: string): ParsedCron {
  const normalized = normalizeCronExpr(raw);
  const parts = normalized.split(" ");
  if (parts.length !== 5) {
    throw new Error(
      `Cron expression must have 5 fields (minute hour day-of-month month day-of-week), got: "${raw}"`,
    );
  }
  return {
    minute: parseCronField(parts[0], 0, 59),
    hour: parseCronField(parts[1], 0, 23),
    dayOfMonth: parseCronField(parts[2], 1, 31),
    month: parseCronField(parts[3], 1, 12),
    dayOfWeek: parseCronField(parts[4], 0, 7, (v) => (v === 7 ? 0 : v)),
  };
}

export function validateCronExpr(raw: string): { valid: boolean; normalized?: string; error?: string } {
  try {
    const normalized = normalizeCronExpr(raw);
    parseCronExpr(normalized);
    return { valid: true, normalized };
  } catch (err) {
    return { valid: false, error: (err as Error).message };
  }
}

function matchesDay(parsed: ParsedCron, d: Date): boolean {
  const dom = d.getDate();
  const dow = d.getDay();
  const domMatch = parsed.dayOfMonth.values.has(dom);
  const dowMatch = parsed.dayOfWeek.values.has(dow);
  // Vixie cron: if both day-of-month and day-of-week are non-wildcard, either matching triggers
  if (!parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

/**
 * Computes the next local-time occurrence strictly after `afterMs` for a 5-field cron expression.
 * Uses coarse calendar jumps (month/day/hour) so even sparse yearly crons resolve in < 1ms.
 */
export function computeNextCronTime(rawExpr: string, afterMs = Date.now()): Date {
  const parsed = parseCronExpr(rawExpr);
  const cursor = new Date(Math.floor(afterMs / 60_000) * 60_000 + 60_000);
  cursor.setSeconds(0, 0);

  const maxLimitMs = afterMs + 366 * 24 * 60 * 60 * 1000;
  while (cursor.getTime() <= maxLimitMs) {
    if (!parsed.month.values.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!matchesDay(parsed, cursor)) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.hour.values.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!parsed.minute.values.has(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
      continue;
    }
    return new Date(cursor.getTime());
  }

  throw new Error(`No matching execution time found within 366 days for cron "${rawExpr}"`);
}

export function resolveNormalizedScheduleInput(
  input: Pick<
    CreateScheduledTaskInput | UpdateScheduledTaskPatch,
    "kind" | "runAt" | "delaySeconds" | "intervalSeconds" | "cronExpr"
  >,
  kind: ScheduledTaskKind,
  nowMs = Date.now(),
): {
  runAt?: string;
  intervalSeconds?: number;
  cronExpr?: string;
  nextRunAt: string;
} {
  if (kind === "once") {
    let targetMs: number;
    if (typeof input.delaySeconds === "number" && Number.isFinite(input.delaySeconds)) {
      const delay = Math.max(5, Math.round(input.delaySeconds));
      targetMs = nowMs + delay * 1000;
    } else if (typeof input.runAt === "string" && input.runAt.trim()) {
      const parsed = Date.parse(input.runAt.trim());
      if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid runAt timestamp: "${input.runAt}"`);
      }
      targetMs = parsed;
    } else {
      throw new Error("One-time schedule requires `runAt` (ISO timestamp) or `delaySeconds`");
    }
    const iso = new Date(targetMs).toISOString();
    return { runAt: iso, nextRunAt: iso };
  }

  if (kind === "interval") {
    const rawSec = Number(input.intervalSeconds);
    if (!Number.isFinite(rawSec) || rawSec < 10) {
      throw new Error("Interval schedule requires `intervalSeconds` >= 10");
    }
    const intervalSeconds = Math.round(rawSec);
    const nextRunAt = new Date(nowMs + intervalSeconds * 1000).toISOString();
    return { intervalSeconds, nextRunAt };
  }

  // kind === "cron"
  const rawCron = String(input.cronExpr || "").trim();
  if (!rawCron) {
    throw new Error("Cron schedule requires a 5-field `cronExpr` (e.g. '0 9 * * *')");
  }
  const check = validateCronExpr(rawCron);
  if (!check.valid || !check.normalized) {
    throw new Error(check.error || `Invalid cronExpr: "${rawCron}"`);
  }
  const nextDate = computeNextCronTime(check.normalized, nowMs);
  return {
    cronExpr: check.normalized,
    nextRunAt: nextDate.toISOString(),
  };
}

export const PROGRAMMATIC_WAIT_MAX_SPAN_MS = 5 * 60 * 60 * 1000;

/**
 * Classifies whether a scheduled task is a short-lived programmatic continuity wait
 * ("AI temporary self-wait / self_check") vs an independent long-term/user schedule:
 * - Explicit `purpose === "self_check"` is always programmatic continuity wait.
 * - An AI-created one-shot `execute` task whose scheduled span (`runAt - createdAt`)
 *   is within `PROGRAMMATIC_WAIT_MAX_SPAN_MS` (5 hours) is also treated as a temporary
 *   continuity wait so it surfaces a live countdown capsule and auto-cleans on success.
 * - Recurring (`cron`/`interval`), `notify` reminders, `user`-created tasks, and >5h
 *   one-shot tasks remain independent user-facing schedules.
 */
export function isProgrammaticWaitTask(
  task: Pick<
    ScheduledTask,
    "purpose" | "kind" | "mode" | "createdBy" | "runAt" | "nextRunAt" | "createdAt"
  >,
): boolean {
  if (task.purpose === "self_check") return true;
  if (task.kind !== "once") return false;
  if (task.mode !== "execute") return false;
  if (task.createdBy !== "ai") return false;
  const targetIso = task.runAt || task.nextRunAt;
  if (!targetIso || !task.createdAt) return false;
  const targetMs = Date.parse(targetIso);
  const createdMs = Date.parse(task.createdAt);
  if (!Number.isFinite(targetMs) || !Number.isFinite(createdMs)) return false;
  return targetMs - createdMs <= PROGRAMMATIC_WAIT_MAX_SPAN_MS;
}

export function computeNextRunAfterExecution(
  task: Pick<ScheduledTask, "kind" | "intervalSeconds" | "cronExpr" | "maxRuns" | "runCount">,
  executedAtMs = Date.now(),
): { nextStatus: "active" | "completed"; nextRunAt: string | null } {
  const nextRunCount = task.runCount + 1;
  if (task.kind === "once") {
    return { nextStatus: "completed", nextRunAt: null };
  }
  if (typeof task.maxRuns === "number" && task.maxRuns > 0 && nextRunCount >= task.maxRuns) {
    return { nextStatus: "completed", nextRunAt: null };
  }
  if (task.kind === "interval") {
    const sec = Math.max(10, Math.round(task.intervalSeconds || 60));
    return {
      nextStatus: "active",
      nextRunAt: new Date(executedAtMs + sec * 1000).toISOString(),
    };
  }
  const nextDate = computeNextCronTime(task.cronExpr || "0 * * * *", executedAtMs);
  return {
    nextStatus: "active",
    nextRunAt: nextDate.toISOString(),
  };
}
