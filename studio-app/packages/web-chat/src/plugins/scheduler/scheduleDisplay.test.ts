import assert from "node:assert/strict";
import test from "node:test";
import type { ScheduledTask } from "../../api";
import {
  computeElapsedCalendarDays,
  computeRoomResourceActivityByRoom,
  computeScheduleIndicator,
  computeWaitingScheduleByRoom,
  filterVisibleScheduledTasks,
  formatCountdownCapsule,
  formatDateTimeFull,
  formatElapsedDayBadge,
  formatElapsedStopwatch,
  getTaskStatusBadge,
  getTaskUnreadTone,
  isProgrammaticWaitTask,
  PROGRAMMATIC_WAIT_MAX_SPAN_MS,
  sortScheduledTasks,
} from "./scheduleDisplay";

function makeTask(overrides: Partial<ScheduledTask>): ScheduledTask {
  return {
    id: "sched_1",
    title: "测试提醒",
    mode: "notify",
    purpose: "user_task",
    roomId: "room_1",
    roomName: "林致远",
    prompt: "记得检查版本",
    kind: "once",
    status: "active",
    runCount: 0,
    nextRunAt: null,
    lastRunAt: null,
    createdBy: "ai",
    createdAt: "2026-12-12T01:00:00.000Z",
    updatedAt: "2026-12-12T01:00:00.000Z",
    ...overrides,
  };
}

test("filterVisibleScheduledTasks retains completed user/long-term tasks and hides completed programmatic wait tasks", () => {
  const userCompleted = makeTask({ id: "u1", status: "completed", purpose: "user_task" });
  const userError = makeTask({ id: "u2", status: "error", purpose: "user_task" });
  const selfCheckCompleted = makeTask({ id: "s1", status: "completed", purpose: "self_check" });
  const selfCheckActive = makeTask({ id: "s2", status: "active", purpose: "self_check" });
  const shortAiWaitCompleted = makeTask({
    id: "s3",
    status: "completed",
    mode: "execute",
    kind: "once",
    createdBy: "ai",
    createdAt: "2026-12-13T10:00:00.000Z",
    runAt: "2026-12-13T10:05:00.000Z",
  });
  const longAiExecCompleted = makeTask({
    id: "u3",
    status: "completed",
    mode: "execute",
    kind: "once",
    createdBy: "ai",
    createdAt: "2026-12-13T01:00:00.000Z",
    runAt: "2026-12-13T10:00:00.000Z",
  });

  const visible = filterVisibleScheduledTasks([
    userCompleted,
    userError,
    selfCheckCompleted,
    selfCheckActive,
    shortAiWaitCompleted,
    longAiExecCompleted,
  ]);
  assert.deepEqual(
    visible.map((t) => t.id),
    ["u1", "u2", "s2", "u3"],
  );
});

test("isProgrammaticWaitTask enforces self_check or AI once+execute within 5h boundary", () => {
  const baseMs = Date.parse("2026-12-13T10:00:00.000Z");
  const baseIso = new Date(baseMs).toISOString();
  const exact5hIso = new Date(baseMs + PROGRAMMATIC_WAIT_MAX_SPAN_MS).toISOString();
  const over5hIso = new Date(baseMs + PROGRAMMATIC_WAIT_MAX_SPAN_MS + 1000).toISOString();

  assert.equal(isProgrammaticWaitTask(makeTask({ purpose: "self_check", mode: "execute" })), true);
  assert.equal(
    isProgrammaticWaitTask(
      makeTask({
        mode: "execute",
        kind: "once",
        createdBy: "ai",
        createdAt: baseIso,
        runAt: exact5hIso,
      }),
    ),
    true,
  );
  assert.equal(
    isProgrammaticWaitTask(
      makeTask({
        mode: "execute",
        kind: "once",
        createdBy: "ai",
        createdAt: baseIso,
        runAt: over5hIso,
      }),
    ),
    false,
  );
  assert.equal(
    isProgrammaticWaitTask(
      makeTask({
        mode: "execute",
        kind: "cron",
        cronExpr: "0 9 * * *",
        createdBy: "ai",
        createdAt: baseIso,
        nextRunAt: exact5hIso,
      }),
    ),
    false,
  );
  assert.equal(
    isProgrammaticWaitTask(
      makeTask({
        mode: "execute",
        kind: "interval",
        intervalSeconds: 300,
        createdBy: "ai",
        createdAt: baseIso,
        nextRunAt: exact5hIso,
      }),
    ),
    false,
  );
  assert.equal(
    isProgrammaticWaitTask(
      makeTask({
        mode: "notify",
        kind: "once",
        createdBy: "ai",
        createdAt: baseIso,
        runAt: exact5hIso,
      }),
    ),
    false,
  );
  assert.equal(
    isProgrammaticWaitTask(
      makeTask({
        mode: "execute",
        kind: "once",
        createdBy: "user",
        createdAt: baseIso,
        runAt: exact5hIso,
      }),
    ),
    false,
  );
});

test("formatElapsedDayBadge never marks completed or paused tasks as expired, and flags errors/overdue active tasks", () => {
  const now = new Date(2026, 11, 12, 16, 0, 0).getTime(); // 2026-12-12 16:00 local
  const todayIso = new Date(2026, 11, 12, 9, 30, 0).toISOString();
  const yesterdayIso = new Date(2026, 11, 11, 22, 0, 0).toISOString();
  const threeDaysAgoIso = new Date(2026, 11, 9, 8, 0, 0).toISOString();

  assert.equal(computeElapsedCalendarDays(todayIso, now), 0);
  assert.equal(computeElapsedCalendarDays(yesterdayIso, now), 1);
  assert.equal(computeElapsedCalendarDays(threeDaysAgoIso, now), 3);

  const todayDone = makeTask({ status: "completed", lastRunAt: todayIso });
  assert.equal(formatElapsedDayBadge(todayDone, now, false), null);

  const yesterdayDone = makeTask({ status: "completed", lastRunAt: yesterdayIso });
  assert.equal(formatElapsedDayBadge(yesterdayDone, now, false), null);

  const pausedOld = makeTask({ status: "paused", nextRunAt: yesterdayIso });
  assert.equal(formatElapsedDayBadge(pausedOld, now, false), null);

  const overdueActive = makeTask({ status: "active", nextRunAt: yesterdayIso });
  assert.deepEqual(formatElapsedDayBadge(overdueActive, now, false), {
    label: "已超期 1 天",
    tone: "expired",
  });

  const threeDaysError = makeTask({ status: "error", lastRunAt: threeDaysAgoIso });
  assert.deepEqual(formatElapsedDayBadge(threeDaysError, now, false), {
    label: "3 天前异常",
    tone: "expired",
  });
  assert.deepEqual(formatElapsedDayBadge(threeDaysError, now, true), {
    label: "Failed 3d ago",
    tone: "expired",
  });

  assert.ok(formatDateTimeFull(yesterdayIso, false, now).startsWith("昨天 "));
});

test("getTaskStatusBadge and sortScheduledTasks place errors & today first, upcoming next, completed history last", () => {
  const now = new Date(2026, 11, 12, 16, 0, 0).getTime();
  const t1ActiveSoon = makeTask({
    id: "active_soon",
    status: "active",
    nextRunAt: new Date(2026, 11, 12, 18, 0, 0).toISOString(),
  });
  const t2DoneOlder = makeTask({
    id: "done_old",
    status: "completed",
    mode: "notify",
    lastRunAt: new Date(2026, 11, 11, 10, 0, 0).toISOString(),
  });
  const t3DoneToday = makeTask({
    id: "done_today",
    status: "completed",
    mode: "execute",
    lastRunAt: new Date(2026, 11, 12, 15, 0, 0).toISOString(),
  });
  const t4Failed = makeTask({
    id: "failed",
    status: "error",
    mode: "notify",
    lastRunAt: new Date(2026, 11, 12, 12, 0, 0).toISOString(),
  });

  assert.deepEqual(getTaskStatusBadge(t2DoneOlder, now, false), {
    label: "已通知",
    variant: "completed",
  });
  assert.deepEqual(getTaskStatusBadge(t3DoneToday, now, false), {
    label: "已执行",
    variant: "completed",
  });
  assert.deepEqual(getTaskStatusBadge(t4Failed, now, false), {
    label: "未通知到",
    variant: "error",
  });

  const tFuture = makeTask({
    id: "future_far",
    status: "active",
    nextRunAt: new Date(2026, 11, 20, 9, 0, 0).toISOString(),
  });
  const sorted = sortScheduledTasks([tFuture, t2DoneOlder, t4Failed, t1ActiveSoon, t3DoneToday], now);
  assert.deepEqual(
    sorted.map((t) => t.id),
    ["failed", "active_soon", "future_far", "done_today", "done_old"],
  );
});

test("computeScheduleIndicator clears dots for completed/paused/self-check tasks, keeps amber for today-pending, and red for unread errors/overdue", () => {
  const now = new Date(2026, 11, 12, 16, 0, 0).getTime(); // 2026-12-12 16:00
  const futureTask = makeTask({
    id: "future",
    status: "active",
    nextRunAt: new Date(2026, 11, 15, 9, 0, 0).toISOString(),
  });
  const todayPending = makeTask({
    id: "today_pending",
    status: "active",
    nextRunAt: new Date(2026, 11, 12, 20, 0, 0).toISOString(),
  });
  const todayCompleted = makeTask({
    id: "today_done",
    status: "completed",
    lastRunAt: new Date(2026, 11, 12, 10, 0, 0).toISOString(),
  });
  const pastCompletedUnviewed = makeTask({
    id: "past_done",
    status: "completed",
    lastRunAt: new Date(2026, 11, 10, 10, 0, 0).toISOString(),
    viewedAt: null,
  });
  const pausedOverdue = makeTask({
    id: "paused_old",
    status: "paused",
    nextRunAt: new Date(2026, 11, 10, 10, 0, 0).toISOString(),
  });
  const cronRanTodayNextTomorrow = makeTask({
    id: "cron_done_today",
    kind: "cron",
    cronExpr: "0 9 * * *",
    status: "active",
    runCount: 1,
    lastRunAt: new Date(2026, 11, 12, 9, 0, 0).toISOString(),
    nextRunAt: new Date(2026, 11, 13, 9, 0, 0).toISOString(),
  });
  const selfCheckWaitToday = makeTask({
    id: "self_check_today",
    mode: "execute",
    purpose: "self_check",
    status: "active",
    nextRunAt: new Date(2026, 11, 12, 16, 3, 0).toISOString(),
  });
  const failedUnread = makeTask({
    id: "failed_unread",
    status: "error",
    lastRunAt: new Date(2026, 11, 11, 10, 0, 0).toISOString(),
  });

  // 1. Future + completed (today or days ago) + paused + cron already done today + self_check -> NO dot!
  assert.equal(
    computeScheduleIndicator(
      [futureTask, todayCompleted, pastCompletedUnviewed, pausedOverdue, cronRanTodayNextTomorrow, selfCheckWaitToday],
      now,
    ).dotTone,
    null,
  );
  assert.equal(getTaskUnreadTone(pastCompletedUnviewed, now), null);
  assert.equal(getTaskUnreadTone(todayCompleted, now), null);

  // 2. Today pending -> amber dot; once completed -> NO dot
  const withPending = computeScheduleIndicator([futureTask, pastCompletedUnviewed, todayPending], now);
  assert.equal(withPending.dotTone, "today");
  assert.equal(withPending.todayPendingCount, 1);

  // 3. Failed unread -> red dot (overrides today's amber); once viewed -> falls back to today or null
  assert.equal(getTaskUnreadTone(failedUnread, now), "expired");
  const mixed = computeScheduleIndicator([futureTask, todayPending, failedUnread], now);
  assert.equal(mixed.dotTone, "expired_unread");
  assert.equal(mixed.unreadExpiredCount, 1);

  const failedViewed = { ...failedUnread, viewedAt: new Date(now).toISOString() };
  assert.equal(
    computeScheduleIndicator([futureTask, todayPending, failedViewed], now).dotTone,
    "today",
  );
  assert.equal(
    computeScheduleIndicator([futureTask, pastCompletedUnviewed, failedViewed], now).dotTone,
    null,
  );
});

test("computeWaitingScheduleByRoom tracks active programmatic waits, ignores cron/interval/notify/>5h/user tasks, and projects sub-rooms to parent group", () => {
  const notifyOnly = makeTask({
    id: "n1",
    mode: "notify",
    status: "active",
    roomId: "room_notify",
    createdAt: "2026-12-13T09:50:00.000Z",
    runAt: "2026-12-13T10:00:00.000Z",
    nextRunAt: "2026-12-13T10:00:00.000Z",
  });
  const cronOpsTask = makeTask({
    id: "cron_ops",
    mode: "execute",
    kind: "cron",
    cronExpr: "0 10 * * *",
    status: "active",
    roomId: "room_cron",
    createdAt: "2026-12-13T09:00:00.000Z",
    nextRunAt: "2026-12-13T10:00:00.000Z",
  });
  const farFutureExec = makeTask({
    id: "far_exec",
    mode: "execute",
    kind: "once",
    createdBy: "ai",
    status: "active",
    roomId: "room_far",
    createdAt: "2026-12-13T01:00:00.000Z",
    runAt: "2026-12-13T10:00:00.000Z",
    nextRunAt: "2026-12-13T10:00:00.000Z",
  });
  const userShortExec = makeTask({
    id: "user_exec",
    mode: "execute",
    kind: "once",
    createdBy: "user",
    status: "active",
    roomId: "room_user",
    createdAt: "2026-12-13T09:50:00.000Z",
    runAt: "2026-12-13T10:00:00.000Z",
    nextRunAt: "2026-12-13T10:00:00.000Z",
  });
  const completedExec = makeTask({
    id: "e_done",
    mode: "execute",
    purpose: "self_check",
    status: "completed",
    roomId: "room_done",
    nextRunAt: "2026-12-13T10:00:00.000Z",
  });
  const laterExec = makeTask({
    id: "e_later",
    title: "Later build",
    mode: "execute",
    kind: "once",
    createdBy: "ai",
    status: "active",
    roomId: "room_a",
    createdAt: "2026-12-13T10:00:00.000Z",
    runAt: "2026-12-13T10:15:00.000Z",
    nextRunAt: "2026-12-13T10:15:00.000Z",
  });
  const soonerSelfCheck = makeTask({
    id: "e_sooner",
    title: "TateHub upload check",
    mode: "execute",
    purpose: "self_check",
    status: "active",
    roomId: "room_a",
    createdAt: "2026-12-13T10:00:00.000Z",
    nextRunAt: "2026-12-13T10:02:00.000Z",
  });
  const subRoomExec = makeTask({
    id: "e_sub",
    title: "Sub-agent upload",
    mode: "execute",
    purpose: "self_check",
    status: "active",
    roomId: "sub_1",
    createdAt: "2026-12-13T10:00:00.000Z",
    nextRunAt: "2026-12-13T10:01:30.000Z",
  });

  const waiting = computeWaitingScheduleByRoom(
    [
      notifyOnly,
      cronOpsTask,
      farFutureExec,
      userShortExec,
      completedExec,
      laterExec,
      soonerSelfCheck,
      subRoomExec,
    ],
    [
      { id: "group_1", kind: "group", archived: false },
      { id: "sub_1", kind: "direct", parentGroupId: "group_1", archived: false },
    ],
  );

  assert.equal(waiting.room_notify, undefined);
  assert.equal(waiting.room_cron, undefined);
  assert.equal(waiting.room_far, undefined);
  assert.equal(waiting.room_user, undefined);
  assert.equal(waiting.room_done, undefined);
  assert.equal(waiting.room_a?.taskId, "e_sooner");
  assert.equal(waiting.room_a?.count, 2);
  assert.equal(waiting.sub_1?.taskId, "e_sub");
  assert.equal(waiting.group_1?.taskId, "e_sub");
});

test("formatCountdownCapsule formats seconds, hours, days, and due state cleanly", () => {
  const base = Date.parse("2026-12-13T10:00:00.000Z");
  assert.equal(formatCountdownCapsule(base - 1000, base, false), "即将");
  assert.equal(formatCountdownCapsule(base, base, true), "Due");
  assert.equal(formatCountdownCapsule(base + 102_000, base, false), "01:42");
  assert.equal(formatCountdownCapsule(base + 3_905_000, base, false), "1:05:05");
  assert.equal(formatCountdownCapsule(base + (2 * 86_400 + 3 * 3600) * 1000, base, false), "2天3时");
  assert.equal(formatCountdownCapsule(base + (2 * 86_400 + 3 * 3600) * 1000, base, true), "2d 3h");
});

test("formatElapsedStopwatch and computeRoomResourceActivityByRoom distinguish background jobs vs traffic-light queue", () => {
  const base = Date.parse("2026-12-13T10:00:00.000Z");
  assert.equal(formatElapsedStopwatch(base - 138_000, base), "02:18");
  assert.equal(formatElapsedStopwatch(base - 3_725_000, base), "1:02:05");

  const queuedTaskA = makeTask({
    id: "q_a",
    title: "等待渲染槽位 A",
    mode: "execute",
    purpose: "self_check",
    status: "active",
    roomId: "room_q1",
    createdAt: "2026-12-13T09:58:00.000Z",
    nextRunAt: "2026-12-13T10:02:00.000Z",
    selfCheckMeta: {
      attempt: 1,
      maxAttempts: 24,
      waitForResource: "heavy",
    },
  });
  const queuedTaskB = makeTask({
    id: "q_b",
    title: "等待渲染槽位 B",
    mode: "execute",
    purpose: "self_check",
    status: "active",
    roomId: "room_q2",
    createdAt: "2026-12-13T09:59:00.000Z",
    nextRunAt: "2026-12-13T10:02:30.000Z",
    selfCheckMeta: {
      attempt: 1,
      maxAttempts: 24,
      waitForResource: "heavy",
    },
  });

  const waiting = computeWaitingScheduleByRoom([queuedTaskA, queuedTaskB], []);
  const activity = computeRoomResourceActivityByRoom(
    waiting,
    {
      light: "yellow",
      reason: "重算力槽位 1/1 已占满",
      host: {
        platform: "darwin",
        arch: "arm64",
        cpuCores: 8,
        totalMemGB: 16,
        freeMemGB: 4,
        load1m: 2.1,
        heavySlots: 1,
        scanSlots: 1,
      },
      heavyUsed: 1,
      heavyLimit: 1,
      scanUsed: 0,
      scanLimit: 1,
      queueLength: 0,
      holders: [
        {
          id: "job_render",
          source: "detached",
          kind: "heavy",
          roomId: "room_renderer",
          ownerName: "Tedcub · 宣传片制作",
          label: "assemble_master.py",
          pid: 98765,
          startedAt: "2026-12-13T09:57:00.000Z",
          elapsedMs: 180_000,
        },
      ],
    },
    [
      { id: "room_renderer", name: "Tedcub · 宣传片制作", kind: "direct" },
      { id: "room_q1", name: "齐衡", kind: "direct" },
      { id: "room_q2", name: "苏砚秋", kind: "direct" },
    ],
  );

  // Detached render room lights up as background_running even without a self_check task
  assert.equal(activity.room_renderer?.kind, "background_running");
  assert.equal(activity.room_renderer?.pid, 98765);
  // Queued rooms preserve FIFO queue positions & blocker name
  assert.equal(activity.room_q1?.kind, "resource_queued");
  assert.equal(activity.room_q1?.queuePosition, 1);
  assert.deepEqual(activity.room_q1?.blockerNames, ["Tedcub · 宣传片制作"]);
  assert.equal(activity.room_q2?.kind, "resource_queued");
  assert.equal(activity.room_q2?.queuePosition, 2);
});
