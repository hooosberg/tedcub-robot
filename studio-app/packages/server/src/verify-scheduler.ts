import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HarnessAuthManager } from "@chat-sop/harness-auth";
import {
  ChatSopEngine,
  createNativeSopTools,
  handleTedcubMcpRequest,
  ResourceTrafficLightGate,
  resolveToolProfile,
  TEDCUB_MCP_TOOLS,
} from "@chat-sop/harness-pi";
import {
  computeNextCronTime,
  isProgrammaticWaitTask,
  SopKernel,
  validateCronExpr,
} from "@chat-sop/sop-kernel";
import { ActiveTurnHub } from "./active-turns.js";
import { buildScheduledExecuteTriggerText, SchedulerRunner } from "./scheduler-runner.js";

async function waitFor(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("Timed out waiting for condition");
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-sched-verify-"));
  try {
    // 1. Pure Cron validation & next-run math
    assert.equal(validateCronExpr("0 9 * * *").valid, true);
    assert.equal(validateCronExpr("@daily").normalized, "0 0 * * *");
    assert.equal(validateCronExpr("bad cron").valid, false);
    const base = new Date(2026, 11, 11, 8, 30, 0, 0).getTime();
    const nextNine = computeNextCronTime("0 9 * * *", base);
    assert.equal(nextNine.getHours(), 9);
    assert.equal(nextNine.getMinutes(), 0);
    assert.equal(nextNine.getDate(), 11);

    // 2. Kernel persistence across restart
    let kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 60000,
      rolloverWindowTurns: 6,
    });
    const persona = kernel.createPersona({
      name: "林致远",
      role: "自我迭代程序员",
      systemPrompt: "务实简洁。",
    });
    const room = kernel.createRoom({
      kind: "direct",
      name: "林致远",
      personas: [persona],
    });

    const cronTask = kernel.createScheduledTask({
      title: "每日巡检",
      roomId: room.id,
      prompt: "检查今天的新消息",
      kind: "cron",
      cronExpr: "0 9 * * *",
      createdBy: "user",
    });
    assert.equal(cronTask.status, "active");
    assert.ok(cronTask.nextRunAt);
    kernel.dispose();

    kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 60000,
      rolloverWindowTurns: 6,
    });
    const reloaded = kernel.getScheduledTask(cronTask.id);
    assert.ok(reloaded, "Scheduled task must survive kernel restart in chat.db");
    assert.equal(reloaded.cronExpr, "0 9 * * *");
    assert.equal(reloaded.roomId, room.id);

    // 3. Tool profile gating (0 everyday token overhead in casual chat, instant wake on schedule intent)
    assert.equal(resolveToolProfile("晚上好，最近怎么样", room), "chat");
    assert.equal(resolveToolProfile("明天早上9点提醒我发新版本", room), "work");
    assert.equal(resolveToolProfile("帮我记一下备忘周五下午取快递", room), "work");

    const chatTools = createNativeSopTools(kernel, room.id, { profile: "chat" });
    assert.equal(chatTools.some((t) => t.name === "tedcub_schedule"), false);

    const workTools = createNativeSopTools(kernel, room.id, { profile: "work", personaId: persona.id });
    assert.equal(workTools.some((t) => t.name === "tedcub_schedule"), true);

    const disabledTools = createNativeSopTools(kernel, room.id, {
      profile: "work",
      enableScheduler: false,
    });
    assert.equal(disabledTools.some((t) => t.name === "tedcub_schedule"), false);

    // 4. Native Pi tool & MCP Bridge parity + mode & persona attribution + Auth auto-allow
    assert.equal(TEDCUB_MCP_TOOLS.some((t) => t.name === "tedcub_schedule"), true);
    const mcpCreate = handleTedcubMcpRequest(
      kernel,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "tedcub_schedule",
          arguments: {
            action: "create",
            title: "MCP提醒",
            mode: "notify",
            prompt: "记得发版前核对版本号",
            kind: "once",
            delaySeconds: 600,
          },
        },
      },
      { defaultRoomId: room.id, defaultPersonaId: persona.id },
    );
    assert.equal((mcpCreate.body?.result as any)?.isError, false);
    const listAfterMcp = kernel.listScheduledTasks({ roomId: room.id });
    assert.equal(listAfterMcp.length, 2);
    const mcpTask = listAfterMcp.find((t) => t.title === "MCP提醒")!;
    assert.equal(mcpTask.mode, "notify");
    assert.equal(mcpTask.personaId, persona.id);
    assert.equal(mcpTask.personaName, "林致远");

    const authMgr = new HarnessAuthManager({ dataDir: tmpDir });
    const authRes = await authMgr.authorize({
      roomId: room.id,
      source: "agy-acp",
      toolName: "mcp__tedcub-memory__tedcub_schedule",
      title: "tedcub_schedule",
      detail: "tedcub-memory:tedcub_schedule",
    });
    assert.equal(authRes.allowed, true, "tedcub_schedule must auto-allow without prompting");

    // 5. Real SchedulerRunner execution: both notify (0-LLM reminder) & execute (AI wake-up) + busy-room deferral
    const engine = new ChatSopEngine(kernel, { mode: "demo", model: "demo" });
    const activeTurnHub = new ActiveTurnHub();
    const runner = new SchedulerRunner({ kernel, engine, activeTurnHub });
    const triggeredEvents: Array<{ taskId: string; mode: string; personaName?: string }> = [];
    runner.subscribeTriggered((ev) => {
      triggeredEvents.push({ taskId: ev.taskId, mode: ev.mode, personaName: ev.personaName });
    });
    runner.start();

    // Pause cronTask so only short due tasks fire during test
    kernel.updateScheduledTask(cronTask.id, { status: "paused" });
    kernel.deleteScheduledTask(mcpTask.id);

    // 5a. Notify mode: posts reminder card under assigned persona with zero AI turn
    const notifyTask = kernel.createScheduledTask({
      title: "取快递提醒",
      mode: "notify",
      roomId: room.id,
      personaId: persona.id,
      prompt: "下午记得去驿站取快递",
      kind: "once",
      runAt: new Date(Date.now() - 1000).toISOString(),
      createdBy: "user",
    });
    await waitFor(() => {
      const saved = kernel.getScheduledTask(notifyTask.id);
      return Boolean(
        saved &&
          saved.status === "completed" &&
          saved.lastRunStatus === "ok" &&
          triggeredEvents.some(
            (e) => e.taskId === notifyTask.id && e.mode === "notify" && e.personaName === "林致远",
          ),
      );
    }, 6000);
    const msgsAfterNotify = kernel.getRoomMessagesWindow(room.id, { limit: 50 }).messages;
    const reminderMsg = msgsAfterNotify.find(
      (m) => m.role === "assistant" && m.content.includes("定时提醒 · 取快递提醒"),
    );
    assert.ok(reminderMsg, "Notify mode must post reminder directly without waking LLM");
    assert.equal(reminderMsg.personaName, "林致远");
    const retainedNotify = kernel.getScheduledTask(notifyTask.id);
    assert.ok(retainedNotify, "Completed one-time notify task must stay retained until manually deleted");
    assert.equal(retainedNotify.status, "completed");
    assert.equal(retainedNotify.nextRunAt, null);
    assert.equal(retainedNotify.runCount, 1);
    assert.equal(
      kernel.purgeCompletedScheduledTasks(),
      0,
      "Startup purge must preserve completed user_task notifications",
    );

    // 5b. Busy room deferral check + short AI once+execute continuity task auto-cleanup
    const blockingRun = activeTurnHub.createRun(room.id, "occupy room", undefined, "demo-local");
    const dueTask = kernel.createScheduledTask({
      title: "立即触发测试",
      mode: "execute",
      roomId: room.id,
      personaId: persona.id,
      prompt: "汇报当前进度",
      kind: "once",
      runAt: new Date(Date.now() - 1000).toISOString(),
      createdBy: "ai",
    });
    assert.equal(
      isProgrammaticWaitTask(dueTask),
      true,
      "Short-span AI once+execute task must classify as programmatic continuity wait",
    );

    await new Promise((r) => setTimeout(r, 350));
    const stillWaiting = kernel.getScheduledTask(dueTask.id)!;
    assert.equal(stillWaiting.runCount, 0, "Must defer while room has an active running turn");

    // Release busy room -> SchedulerRunner picks it up cleanly and auto-cleans short programmatic wait
    activeTurnHub.pushEvent(blockingRun, {
      type: "aborted",
      roomId: room.id,
      partialSaved: false,
    });
    activeTurnHub.markRunSettled(blockingRun);
    await waitFor(() => {
      return (
        kernel.getScheduledTask(dueTask.id) === null &&
        triggeredEvents.some((e) => e.taskId === dueTask.id && e.mode === "execute")
      );
    }, 8000);

    // Long-span (>5h) one-time execute task MUST remain retained after completion
    const longExecTask = kernel.createScheduledTask({
      title: "明日远期巡检",
      mode: "execute",
      roomId: room.id,
      personaId: persona.id,
      prompt: "检查明日发布状态",
      kind: "once",
      delaySeconds: 6 * 3600,
      createdBy: "ai",
    });
    assert.equal(isProgrammaticWaitTask(longExecTask), false);
    const runLong = await runner.runTaskNow(longExecTask.id);
    assert.equal(runLong.started, true);
    await waitFor(() => {
      const saved = kernel.getScheduledTask(longExecTask.id);
      return Boolean(
        saved &&
          saved.status === "completed" &&
          saved.lastRunStatus === "ok" &&
          triggeredEvents.some((e) => e.taskId === longExecTask.id && e.mode === "execute"),
      );
    }, 8000);
    const retainedExec = kernel.getScheduledTask(longExecTask.id);
    assert.ok(retainedExec, "Completed >5h one-time execute task must stay retained until manually deleted");
    assert.equal(retainedExec.status, "completed");
    assert.equal(retainedExec.nextRunAt, null);
    assert.equal(retainedExec.runCount, 1);
    assert.equal(
      kernel.purgeCompletedScheduledTasks(),
      0,
      "Startup purge must preserve completed >5h execute tasks",
    );

    const roomMsgs = kernel.getRoomMessagesWindow(room.id, { limit: 50 }).messages;
    assert.ok(
      roomMsgs.some((m) => m.role === "user" && m.content.includes("[定时执行 · 立即触发测试]")),
      "Scheduled execute message must be recorded in target room",
    );
    assert.ok(
      triggeredEvents.some((e) => e.taskId === dueTask.id && e.mode === "execute"),
      "Execute trigger must emit scheduler_triggered SSE payload",
    );

    // Manual Run Now on paused recurring task preserves paused status
    const manualRes = await runner.runTaskNow(cronTask.id);
    assert.equal(manualRes.started, true);
    await waitFor(() => {
      const latest = kernel.getScheduledTask(cronTask.id);
      return Boolean(latest && latest.runCount === 1);
    }, 6000);
    const pausedAfterManual = kernel.getScheduledTask(cronTask.id)!;
    assert.equal(pausedAfterManual.status, "paused");

    // 6. AI self_check timer: forces mode='execute' + kind='once', deduplicates same PID/logPath,
    // clamps delaySeconds (15..3600), blocks attempt > maxAttempts, and injects anchors on wake-up
    const selfCheck1 = handleTedcubMcpRequest(
      kernel,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "tedcub_schedule",
          arguments: {
            action: "create",
            purpose: "self_check",
            mode: "notify", // must be forced to execute
            kind: "interval", // must be forced to once
            title: "渲染长视频复查",
            prompt: "检查视频渲染后台进程并读取进度",
            delaySeconds: 5, // must clamp up to >= 15
            pid: 424242,
            logPath: "/tmp/render-test.log",
            attempt: 1,
            maxAttempts: 4,
            estimatedSeconds: 1200,
          },
        },
      },
      { defaultRoomId: room.id, defaultPersonaId: persona.id },
    );
    assert.equal((selfCheck1.body?.result as any)?.isError, false);
    const activeSelfChecks1 = kernel
      .listScheduledTasks({ roomId: room.id })
      .filter((t) => t.purpose === "self_check");
    assert.equal(activeSelfChecks1.length, 1);
    assert.equal(activeSelfChecks1[0].mode, "execute");
    assert.equal(activeSelfChecks1[0].kind, "once");
    assert.equal(activeSelfChecks1[0].selfCheckMeta?.pid, 424242);
    assert.equal(activeSelfChecks1[0].selfCheckMeta?.attempt, 1);
    assert.equal(activeSelfChecks1[0].selfCheckMeta?.maxAttempts, 4);

    // Supersede with hop #2 sharing same pid/logPath -> old hop #1 is deduplicated cleanly
    const selfCheck2 = handleTedcubMcpRequest(
      kernel,
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "tedcub_schedule",
          arguments: {
            action: "create",
            purpose: "self_check",
            title: "渲染长视频复查",
            prompt: "继续复查视频渲染进度",
            delaySeconds: 120,
            pid: 424242,
            logPath: "/tmp/render-test.log",
            attempt: 2,
            maxAttempts: 4,
            estimatedSeconds: 700,
          },
        },
      },
      { defaultRoomId: room.id, defaultPersonaId: persona.id },
    );
    assert.equal((selfCheck2.body?.result as any)?.isError, false);
    const activeSelfChecks2 = kernel
      .listScheduledTasks({ roomId: room.id })
      .filter((t) => t.purpose === "self_check");
    assert.equal(activeSelfChecks2.length, 1, "Same-PID self_check must deduplicate stale hop");
    assert.equal(activeSelfChecks2[0].selfCheckMeta?.attempt, 2);

    // Attempt exceeding maxAttempts must be refused gracefully
    const overLimit = handleTedcubMcpRequest(
      kernel,
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "tedcub_schedule",
          arguments: {
            action: "create",
            purpose: "self_check",
            title: "超限复查",
            prompt: "再查一次",
            delaySeconds: 60,
            pid: 424242,
            attempt: 5,
            maxAttempts: 4,
          },
        },
      },
      { defaultRoomId: room.id, defaultPersonaId: persona.id },
    );
    assert.equal((overLimit.body?.result as any)?.isError, true);

    // Trigger self_check immediately and verify wake-up message includes structured anchors & SSE payload
    let selfCheckTriggeredEv: { purpose?: string; pid?: number; attempt?: number } | null = null;
    const unsubSelfCheck = runner.subscribeTriggered((ev) => {
      if (ev.purpose === "self_check") {
        selfCheckTriggeredEv = {
          purpose: ev.purpose,
          pid: ev.selfCheckMeta?.pid,
          attempt: ev.selfCheckMeta?.attempt,
        };
      }
    });
    const dueSelfCheck = kernel.updateScheduledTask(activeSelfChecks2[0].id, {
      runAt: new Date(Date.now() - 1000).toISOString(),
    });
    await waitFor(() => {
      return kernel.getScheduledTask(dueSelfCheck.id) === null && selfCheckTriggeredEv !== null;
    }, 8000);
    unsubSelfCheck();
    assert.deepEqual(selfCheckTriggeredEv, {
      purpose: "self_check",
      pid: 424242,
      attempt: 2,
    });
    const msgsAfterSelfCheck = kernel.getRoomMessagesWindow(room.id, { limit: 50 }).messages;
    assert.ok(
      msgsAfterSelfCheck.some(
        (m) =>
          m.role === "user" &&
          m.content.includes("[后台任务自动复查 #2/4 · 渲染长视频复查]") &&
          m.content.includes("PID=424242") &&
          m.content.includes("/tmp/render-test.log"),
      ),
      "Self-check wake-up message must preserve PID, logPath, and attempt/maxAttempts anchors",
    );

    // 7. Orphaned agent/room deletion: must retain user tasks as error ("原代理或会话已删除") and never crash tick()
    const tempPersona = kernel.createPersona({
      name: "临时搭档",
      role: "测试",
      systemPrompt: "测试",
    });
    const tempRoom = kernel.createRoom({
      kind: "direct",
      name: "临时搭档",
      personas: [tempPersona],
    });
    const orphanNotify = kernel.createScheduledTask({
      title: "删除前预约通知",
      mode: "notify",
      roomId: tempRoom.id,
      personaId: tempPersona.id,
      prompt: "如果代理被删了应该提示未通知到",
      kind: "once",
      delaySeconds: 600,
      createdBy: "user",
    });
    kernel.deleteRoom(tempRoom.id);
    const afterRoomDelete = kernel.getScheduledTask(orphanNotify.id);
    assert.equal(afterRoomDelete, null, "Deleting a room must physically purge its scheduled tasks");

    // Also verify tick() handles a pre-due task whose room was soft-deleted directly without throwing
    const orphanByTick = kernel.createScheduledTask({
      title: "到期时会话已删",
      mode: "notify",
      roomId: room.id,
      personaId: persona.id,
      prompt: "检查 tick 容错",
      kind: "once",
      runAt: new Date(Date.now() - 1000).toISOString(),
      createdBy: "user",
    });
    // Zero-Zombie Gate 1: deleting a room physically purges its scheduled tasks (no lingering error zombie)
    kernel.deleteRoom(room.id);
    assert.equal(
      kernel.getScheduledTask(orphanByTick.id),
      null,
      "Deleting a room must physically purge its scheduled tasks",
    );

    // Zero-Zombie Gate 2: clearing/archiving a direct chat (WeChat Layer-1 cleanup) purges its tasks,
    // refuses creating new tasks on archived rooms, and never resurrects an archived room at tick time.
    const cleanupPersona = kernel.createPersona({
      name: "待清理搭档",
      role: "临时测试角色",
      avatar: "🧹",
    });
    const cleanupRoom = kernel.createRoom({
      kind: "direct",
      name: "待清理会话",
      personas: [cleanupPersona],
    });
    const cleanupTask = kernel.createScheduledTask({
      title: "清理前创建的正式定时",
      mode: "execute",
      roomId: cleanupRoom.id,
      personaId: cleanupPersona.id,
      prompt: "不应在清理后触发",
      kind: "once",
      delaySeconds: 6 * 3600,
      createdBy: "user",
    });
    kernel.clearRoomChat(cleanupRoom.id);
    assert.equal(
      kernel.getScheduledTask(cleanupTask.id),
      null,
      "clearRoomChat must physically purge scheduled tasks for that archived room",
    );
    assert.throws(
      () =>
        kernel.createScheduledTask({
          title: "归档房禁止建定时",
          mode: "notify",
          roomId: cleanupRoom.id,
          prompt: "应该报错",
          kind: "once",
          delaySeconds: 600,
          createdBy: "user",
        }),
      /清理归档|删除/,
    );

    // Zero-Zombie Gate 3: unfollowing a persona purges their tasks inside group chats too,
    // and cross-room creation binds target room's primary persona (never foreign personaId).
    const peerA = kernel.createPersona({ name: "搭档甲", role: "角色甲", avatar: "🅰️" });
    const peerB = kernel.createPersona({ name: "搭档乙", role: "角色乙", avatar: "🅱️" });
    const roomB = kernel.createRoom({ kind: "direct", name: "乙的单聊", personas: [peerB] });
    const crossTask = kernel.createScheduledTask({
      title: "跨房创建不串人测试",
      mode: "notify",
      roomId: roomB.id,
      personaId: peerA.id, // foreign personaId must be normalized to roomB's own primaryPersonaId
      prompt: "测试绑定归属",
      kind: "once",
      delaySeconds: 6 * 3600,
      createdBy: "ai",
    });
    assert.equal(
      crossTask.personaId,
      peerB.id,
      "Direct room schedule must never bind a foreign personaId",
    );
    const groupRoom = kernel.createRoom({
      kind: "group",
      name: "协作群测试",
      personas: [peerA, peerB],
    });
    const groupTaskForA = kernel.createScheduledTask({
      title: "群内搭档甲专属定时",
      mode: "notify",
      roomId: groupRoom.id,
      personaId: peerA.id,
      prompt: "搭档甲删后应同步消失",
      kind: "once",
      delaySeconds: 6 * 3600,
      createdBy: "user",
    });
    kernel.unfollowPersona(peerA.id);
    assert.equal(
      kernel.getScheduledTask(groupTaskForA.id),
      null,
      "Unfollowing a persona must purge their scheduled tasks even inside live group chats",
    );
    kernel.deleteScheduledTask(crossTask.id);
    kernel.deleteRoom(roomB.id);
    kernel.deleteRoom(groupRoom.id);

    // Clear completed user tasks explicitly works
    assert.equal(kernel.clearCompletedScheduledTasks("notify"), 0);
    assert.equal(kernel.getScheduledTask(notifyTask.id), null);
    assert.equal(kernel.clearCompletedScheduledTasks("execute"), 0);
    assert.equal(kernel.getScheduledTask(longExecTask.id), null);

    runner.stop();

    // 6. Traffic-Light waitForResource instant FIFO wakeup + 0-Token rollover when still busy
    const resGate = new ResourceTrafficLightGate({
      jobsFilePath: path.join(tmpDir, "runtime-jobs.json"),
      probeHost: () => ({
        platform: "darwin",
        arch: "arm64",
        cpuCores: 8,
        totalMemGB: 16,
        freeMemGB: 6,
        load1m: 1.0,
        heavySlots: 1,
        scanSlots: 1,
      }),
    });
    const resPersona = kernel.createPersona({
      name: "排队渲染测试搭档",
      role: "渲染测试",
      avatar: "🎬",
    });
    const resRoom = kernel.createRoom({
      kind: "direct",
      name: "排队渲染测试房",
      personas: [resPersona],
    });
    const resRunner = new SchedulerRunner({
      kernel,
      engine,
      activeTurnHub,
      resourceGate: resGate,
    });
    resRunner.start();

    const heavyLease = await resGate.acquire({
      kind: "heavy",
      roomId: "room_holder_x",
      ownerName: "前序渲染",
      label: "assemble_master.py",
    });
    assert.equal(heavyLease.granted, true);

    // 6a. Fallback timer while slot is STILL occupied does 0-Token rollover (no execute wake)
    const dueBusyWait = kernel.createScheduledTask({
      title: "排队等待算力槽位",
      mode: "execute",
      purpose: "self_check",
      selfCheckMeta: {
        attempt: 1,
        maxAttempts: 10,
        waitForResource: "heavy",
      },
      roomId: resRoom.id,
      personaId: resPersona.id,
      prompt: "算力空闲后继续启动视频渲染",
      kind: "once",
      runAt: new Date(Date.now() - 500).toISOString(),
      createdBy: "ai",
    });
    await waitFor(() => {
      const t = kernel.getScheduledTask(dueBusyWait.id);
      return Boolean(t && t.status === "active" && (t.selfCheckMeta?.attempt ?? 1) === 2);
    }, 5000);
    const rolled = kernel.getScheduledTask(dueBusyWait.id)!;
    assert.equal(rolled.runCount, 0, "Still-busy fallback must rollover with 0 LLM tokens");
    assert.ok(Date.parse(rolled.nextRunAt!) > Date.now() + 30_000);

    // 6b. Releasing the heavy slot immediately wakes the queued task (without waiting 90s)
    const wokeEarlyPromise = new Promise<boolean>((resolve) => {
      const unsub = resRunner.subscribeTriggered((ev) => {
        if (ev.taskId === dueBusyWait.id) {
          unsub();
          resolve(true);
        }
      });
    });
    heavyLease.release();
    const wokeEarly = await Promise.race([
      wokeEarlyPromise,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
    ]);
    assert.equal(wokeEarly, true, "Releasing heavy slot must wake queued task immediately");

    // 7. Auto-recovery trigger prompts (intermediate hop 1/3 vs final wrap-up hop 3/3)
    const midRecoveryTask = kernel.createScheduledTask({
      title: "中途断尾复查续跑 (1/3)",
      mode: "execute",
      purpose: "self_check",
      selfCheckMeta: {
        attempt: 1,
        maxAttempts: 3,
        recoveryKind: "mid_task_drop",
        originObjective: "编译真机包并无线安装",
        lastFailureReason: "工具报错后回合意外中断",
      },
      roomId: resRoom.id,
      personaId: resPersona.id,
      prompt: "恢复并完成此前中断的任务",
      kind: "once",
      delaySeconds: 60,
      createdBy: "ai",
    });
    const midPrompt = buildScheduledExecuteTriggerText(midRecoveryTask);
    assert.ok(midPrompt.includes("异常自动复查接力 #1/3"), "Mid recovery hop must show 1/3 header");
    assert.ok(midPrompt.includes("编译真机包并无线安装"), "Mid recovery hop must preserve origin objective");
    assert.ok(midPrompt.includes("系统仍保留后续自动复查机会"), "Mid recovery hop must include normal guidance");

    const finalRecoveryTask = kernel.createScheduledTask({
      title: "网络波动重连续跑 (3/3)",
      mode: "execute",
      purpose: "self_check",
      selfCheckMeta: {
        attempt: 3,
        maxAttempts: 3,
        recoveryKind: "transient_network",
        originObjective: "编译真机包并无线安装",
        lastFailureReason: "HTTP 503",
      },
      roomId: resRoom.id,
      personaId: resPersona.id,
      prompt: "最后一次尝试恢复",
      kind: "once",
      delaySeconds: 120,
      createdBy: "ai",
    });
    const finalPrompt = buildScheduledExecuteTriggerText(finalRecoveryTask);
    assert.ok(finalPrompt.includes("最终收尾要求 · 第 3/3 次"), "Final hop must enforce wrap-up mandate");
    assert.ok(finalPrompt.includes("停止继续重试"), "Final hop must forbid creating further retry loops");
    assert.equal(kernel.getScheduledTask(midRecoveryTask.id), null, "Final recovery hop must supersede hop 1");

    resRunner.stop();
    kernel.dispose();
    console.log("PASS: Scheduler math, SQLite persistence, profile gating, MCP parity, auth, self_check handoff, waitForResource instant wakeup, and live SchedulerRunner verified!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
