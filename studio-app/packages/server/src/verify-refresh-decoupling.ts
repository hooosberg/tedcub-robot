import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel, type SquadDispatchRunRecord } from "@chat-sop/sop-kernel";
import { ChatSopEngine, type StreamTurnEvent } from "@chat-sop/harness-pi";
import { ActiveTurnHub } from "./active-turns.js";
import { SquadPipelineRunner, type SquadStreamEvent } from "./squad-runner.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function createMockEngine(
  kernel: SopKernel,
  delayPerChunkMs = 60,
  failOnceRooms?: Set<string>,
) {
  const abortedRooms = new Set<string>();
  const mock = {
    getActiveModelInfo: () => ({ mode: "mock", model: "mock-refresh-test" }),
    abortRoomTurn: (roomId: string) => {
      abortedRooms.add(roomId);
      return true;
    },
    sendMessage: async (
      roomId: string,
      text: string,
      onEvent: (ev: StreamTurnEvent) => void,
      options?: { personaId?: string; signal?: AbortSignal; skipPersistUserMessage?: boolean },
    ) => {
      abortedRooms.delete(roomId);
      if (failOnceRooms?.has(roomId)) {
        failOnceRooms.delete(roomId);
        await sleep(delayPerChunkMs);
        throw new Error("Mock upstream provider timeout (504)");
      }
      const room = kernel.getRoom(roomId);
      const persona =
        (options?.personaId && room?.personas.find((p) => p.id === options.personaId)) ||
        room?.personas[0];
      onEvent({
        type: "step_upsert",
        step: {
          id: `step_${roomId}_${Date.now()}`,
          kind: "thinking",
          title: `${persona?.name || "Agent"} 正在处理任务`,
          state: "active",
        },
      });
      const chunks = [
        `${persona?.name || "Agent"} 已完成：`,
        text.includes("刚才群成员") ? "全员成果已汇总收尾，交付清单已就绪。" : "核心产出已落盘并验收通过。",
      ];
      let full = "";
      for (const ch of chunks) {
        await sleep(delayPerChunkMs);
        if (options?.signal?.aborted || abortedRooms.has(roomId)) {
          onEvent({ type: "aborted", roomId, partialSaved: false });
          return;
        }
        full += ch;
        onEvent({ type: "delta", text: ch });
      }
      const saved = kernel.recordRoomMessage(roomId, {
        role: "assistant",
        personaId: persona?.id,
        content: full,
      });
      onEvent({
        type: "done",
        result: {
          room: saved.room,
          userMessage: saved.message,
          assistantMessage: saved.message,
          activeSegmentId: saved.room.activeSegmentId,
          rolloverTriggered: false,
          steps: [],
          durationMs: delayPerChunkMs * chunks.length,
        },
      } as unknown as StreamTurnEvent);
    },
  };
  return mock as unknown as ChatSopEngine;
}

async function waitUntil(pred: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-refresh-decouple-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
      sopHubDir: null,
    });
    const hub = new ActiveTurnHub();
    const engine = createMockEngine(kernel, 55);
    const runner = new SquadPipelineRunner({ kernel, engine, activeTurnHub: hub });

    // ==================== 1. Full 3-Member Backend Pipeline Survives Client Disconnect & Reload ====================
    const { room: srcDirect } = kernel.createDirectRoomFromPrompt("制作产品宣传片", "zh-CN");
    kernel.updateRoom(srcDirect.id, {
      authState: {
        preset: "workspace",
        capabilities: { orchestrate: "allow" },
        autoBindFocusDir: true,
        updatedAt: new Date().toISOString(),
      },
    });
    const observedEvents: SquadStreamEvent[] = [];
    let unsub = runner.subscribe((ev) => observedEvents.push(ev));

    const execRes = await runner.executeDispatch({
      recordKey: "sq_test_reload_1",
      sourceRoomId: srcDirect.id,
      originalUserMessage: "开始制作产品宣传片",
      plan: {
        projectTitle: "宣传片零耦合回测群",
        mainBrief: "验证刷新页面后后端独立推进全部 3 位成员并完成收尾",
        delegates: [
          { name: "温宁 · 声音配音", role: "声音配音", task: "输出配音与字幕" },
          { name: "季明轩 · 美术分镜", role: "美术分镜", task: "输出关键视觉卡片" },
          { name: "韩子昂 · 剪辑引擎", role: "剪辑引擎", task: "完成视频合成渲染" },
        ],
      },
      selectedDelegates: [
        { name: "温宁 · 声音配音", role: "声音配音", task: "输出配音与字幕" },
        { name: "季明轩 · 美术分镜", role: "美术分镜", task: "输出关键视觉卡片" },
        { name: "韩子昂 · 剪辑引擎", role: "剪辑引擎", task: "完成视频合成渲染" },
      ],
      locale: "zh-CN",
    });

    const groupId = execRes.groupRoom.id;
    assert.equal(execRes.groupRoom.kind, "group", "Should create group room immediately");

    // Simulate page refresh right in the middle of Member #1 (disconnect subscriber completely!)
    await sleep(40);
    unsub();

    // Simulate reloaded browser reconnecting via GET /api/squads/state while Member #1 is running
    const midSnap = runner.getStateSnapshot();
    const liveFlow = midSnap.liveFlows[groupId];
    assert.ok(liveFlow, "Reloaded client MUST immediately see liveFlow snapshot for active group");
    assert.equal(liveFlow.phase, "dispatching", "Live flow phase should be dispatching");
    assert.ok(liveFlow.speaker?.name.includes("温宁"), "Live speaker should be 温宁 on reload");
    const midRec = midSnap.records.find((r) => r.key === "sq_test_reload_1");
    assert.equal(midRec?.members[0].status, "running", "Member #1 must be running in SQLite/RAM");

    // Now leave ZERO browser subscribers attached and wait for backend to finish ALL 3 members + Lead wrap-up!
    await waitUntil(() => {
      const snap = runner.getStateSnapshot();
      const rec = snap.records.find((r) => r.key === "sq_test_reload_1");
      return rec?.phase === "done";
    }, 8000);

    const finalRec = kernel.loadSquadRun("sq_test_reload_1");
    assert.equal(finalRec?.phase, "done", "Backend must complete pipeline with zero browser connected");
    assert.equal(
      finalRec?.members.every((m) => m.status === "done"),
      true,
      "All 3 members must reach done automatically",
    );
    const groupMsgs = kernel.getRoomMessagesWindow(groupId, { limit: 50 }).messages;
    assert.ok(
      groupMsgs.some((m) => m.content.includes("温宁") && m.content.includes("核心产出已落盘")),
      "Member #1 mirrored reply must exist in group",
    );
    assert.ok(
      groupMsgs.some((m) => m.content.includes("季明轩") && m.content.includes("核心产出已落盘")),
      "Member #2 mirrored reply must exist in group",
    );
    assert.ok(
      groupMsgs.some((m) => m.content.includes("韩子昂") && m.content.includes("核心产出已落盘")),
      "Member #3 mirrored reply must exist in group",
    );
    assert.ok(
      groupMsgs.some((m) => m.content.includes("全员成果已汇总收尾")),
      "Lead wrap-up must run automatically after all members finish",
    );
    const persistedGroup = kernel.getRoom(groupId);
    assert.equal(persistedGroup?.squadState?.phase, "done");
    assert.equal(persistedGroup?.squadState?.nodes.filter((n) => n.status === "done").length, 3);

    // ==================== 2. Pause -> Mid-Flight Steer -> Server Restart -> Resume (skip_current) ====================
    const slowEngine = createMockEngine(kernel, 140);
    const runner2 = new SquadPipelineRunner({ kernel, engine: slowEngine, activeTurnHub: hub });
    await runner2.executeDispatch({
      recordKey: "sq_test_pause_resume",
      sourceRoomId: groupId,
      plan: {
        mode: "create",
        projectTitle: "宣传片零耦合回测群",
        mainBrief: "验证暂停与重启后恢复续跑",
        delegates: [
          { name: "温宁 · 声音配音", role: "声音配音", task: "重跑音频" },
          { name: "季明轩 · 美术分镜", role: "美术分镜", task: "更新封面" },
        ],
      },
      selectedDelegates: [
        { name: "温宁 · 声音配音", role: "声音配音", task: "重跑音频" },
        { name: "季明轩 · 美术分镜", role: "美术分镜", task: "更新封面" },
      ],
      locale: "zh-CN",
    });

    await sleep(60);
    const stopRes = await runner2.stopFlowByRoom(groupId, "group", {
      reason: "user_append_steer",
      wait: true,
      followUpText: "追加片尾彩蛋字幕",
    });
    assert.equal(stopRes.stopped, true, "Stop should pause active backend pipeline");
    assert.equal(stopRes.record?.phase, "paused");
    const roomAfterSteer = kernel.getRoom(groupId);
    assert.ok(
      roomAfterSteer?.squadState?.pendingFollowUps?.includes("追加片尾彩蛋字幕"),
      "Mid-flight followUpText must persist in SQLite squadState",
    );

    // Simulate full backend process restart by instantiating a brand new SquadPipelineRunner
    const runnerAfterRestart = new SquadPipelineRunner({
      kernel,
      engine: createMockEngine(kernel, 40),
      activeTurnHub: new ActiveTurnHub(),
    });
    const resumed = await runnerAfterRestart.resumeFlow({
      recordKey: "sq_test_pause_resume",
      mode: "skip_current",
      locale: "zh-CN",
    });
    assert.ok(resumed, "Paused run must survive restart and resume cleanly");
    await waitUntil(() => {
      const rec = runnerAfterRestart.getStateSnapshot().records.find((r) => r.key === "sq_test_pause_resume");
      return rec?.phase === "done";
    }, 6000);
    const resumedFinal = kernel.loadSquadRun("sq_test_pause_resume");
    const byName = (sub: string) => resumedFinal?.members.find((m) => m.personaName.includes(sub));
    assert.equal(byName("韩子昂")?.status, "done", "Unaffected prior completed member must stay preserved done");
    assert.equal(byName("温宁")?.status, "skipped", "Paused member #1 must become skipped");
    assert.equal(byName("季明轩")?.status, "done", "Remaining member #2 must run to done after resume");

    // ==================== 3. Crash Boot Reconciliation (Ghost Running -> Safe Paused) ====================
    const crashedRec: SquadDispatchRunRecord = {
      key: "sq_test_crash_boot",
      sourceRoomId: groupId,
      groupRoomId: groupId,
      projectTitle: "崩溃恢复测试",
      mainBrief: "验证异常断电后不卡死在 running",
      phase: "dispatching",
      statusText: "处理中",
      members: [
        {
          specName: "温宁",
          personaName: "温宁",
          personaAvatar: "avatar:bot",
          role: "配音",
          task: "录音",
          status: "running",
        },
      ],
      updatedAt: Date.now(),
    };
    kernel.saveSquadRun(crashedRec);
    const rebootedRunner = new SquadPipelineRunner({
      kernel,
      engine: createMockEngine(kernel, 30),
      activeTurnHub: new ActiveTurnHub(),
    });
    const reconciled = rebootedRunner.getStateSnapshot().records.find((r) => r.key === "sq_test_crash_boot");
    assert.equal(reconciled?.phase, "paused", "Interrupted in-flight run must reconcile to paused on boot");
    assert.equal(reconciled?.members[0].status, "paused", "Ghost running member must become paused");

    // 5. Legacy / orphaned `room.squadState` with completed sub-room reply auto-reconciles idempotently
    const legacyLead = kernel.createPersona({
      name: "唐简白 · 统筹",
      role: "总控策划",
      systemPrompt: "你是统筹",
      avatar: "pixel:lead_legacy",
    });
    const legacyLeadRoom = kernel.ensureDirectRoomForPersona(legacyLead.id);
    kernel.updateRoom(legacyLeadRoom.id, {
      authState: {
        preset: "workspace",
        capabilities: { orchestrate: "allow" },
        autoBindFocusDir: true,
        updatedAt: new Date().toISOString(),
      },
    });
    const wenning = kernel.createPersona({
      name: "温宁 · 声音配音",
      role: "声音配音",
      systemPrompt: "你是声音配音",
      avatar: "pixel:wn",
    });
    const jmx = kernel.createPersona({
      name: "季明轩 · 美术分镜",
      role: "美术分镜",
      systemPrompt: "你是美术分镜",
      avatar: "pixel:jmx",
    });
    const hza = kernel.createPersona({
      name: "韩子昂 · 剪辑引擎",
      role: "剪辑引擎",
      systemPrompt: "你是剪辑引擎",
      avatar: "pixel:hza",
    });
    const legacyGroup = kernel.createRoom({
      name: "宣传片旧态自愈测试群",
      kind: "group",
      personas: [legacyLead, wenning, jmx, hza],
    });
    const wenningSub = kernel.ensureDirectRoomForPersona(wenning.id, legacyGroup.id);
    const jmxSub = kernel.ensureDirectRoomForPersona(jmx.id, legacyGroup.id);
    const hzaSub = kernel.ensureDirectRoomForPersona(hza.id, legacyGroup.id);
    kernel.recordRoomMessage(wenningSub.id, {
      role: "user",
      content: "[主线派单 · 宣传片旧态自愈测试群]\n分配给你的任务：完成 part1-part5 音频与字幕",
    });
    const wenningDoneText = "已完成 part1-part5 湖森堡第一人称口播音频、三层母带混音及 srt 字幕对齐。";
    kernel.recordRoomMessage(wenningSub.id, {
      role: "assistant",
      personaId: wenning.id,
      content: wenningDoneText,
    });
    // Freeze legacy `room.squadState` with ghost `running` and NO row in `squad_runs`!
    kernel.updateRoom(legacyGroup.id, {
      squadState: {
        leadPersonaId: legacyLead.id,
        projectTitle: "宣传片旧态自愈测试群",
        mainBrief: "两阶段生产测试",
        phase: "dispatching",
        nodes: [
          {
            personaId: wenning.id,
            name: wenning.name,
            role: wenning.role,
            task: "完成 part1-part5 音频与字幕",
            subRoomId: wenningSub.id,
            status: "running",
          },
          {
            personaId: jmx.id,
            name: jmx.name,
            role: jmx.role,
            task: "完成静态 UI 卡片与封面素材",
            subRoomId: jmxSub.id,
            status: "pending",
          },
          {
            personaId: hza.id,
            name: hza.name,
            role: hza.role,
            task: "搭建 part1-part2 场景并 QA",
            subRoomId: hzaSub.id,
            status: "pending",
          },
        ],
        updatedAt: new Date().toISOString(),
      },
    });

    const healingRunner1 = new SquadPipelineRunner({
      kernel,
      engine,
      activeTurnHub: new ActiveTurnHub(),
    });
    const healedRec = healingRunner1.findLatestRecordForRoom(legacyGroup.id);
    assert.ok(healedRec, "Orphaned room.squadState must synthesize a canonical squad_runs record");
    assert.equal(healedRec!.phase, "paused", "Healed pipeline should sit cleanly at paused breakpoint");
    assert.equal(healedRec!.members[0].status, "done", "Completed sub-room member must auto-promote to done");
    assert.equal(healedRec!.members[1].status, "pending", "Next member must remain pending");
    assert.equal(healedRec!.pausedAtIndex, 1, "Breakpoint must advance to index 1 (季明轩)");
    assert.equal(healedRec!.pausedMemberName, jmx.name);

    const groupMsgsAfterHeal1 = kernel.getRoomMessagesWindow(legacyGroup.id, { limit: 30 }).messages;
    const mirroredCount1 = groupMsgsAfterHeal1.filter(
      (m) => m.personaId === wenning.id && m.content.includes("part1-part5 湖森堡"),
    ).length;
    assert.equal(mirroredCount1, 1, "Completed reply must be mirrored into group chat exactly once");

    // Second reboot must be 100% idempotent (no duplicate mirror!)
    const healingRunner2 = new SquadPipelineRunner({
      kernel,
      engine,
      activeTurnHub: new ActiveTurnHub(),
    });
    const groupMsgsAfterHeal2 = kernel.getRoomMessagesWindow(legacyGroup.id, { limit: 30 }).messages;
    const mirroredCount2 = groupMsgsAfterHeal2.filter(
      (m) => m.personaId === wenning.id && m.content.includes("part1-part5 湖森堡"),
    ).length;
    assert.equal(mirroredCount2, 1, "Re-booting must NEVER duplicate mirrored group message");

    // Resuming from healed breakpoint must skip 温宁 and finish 季明轩 + 韩子昂 + Lead wrap-up
    const wenningMsgCountBeforeResume = kernel.getRoomMessagesWindow(wenningSub.id, { limit: 20 }).messages.length;
    const resumedHealed = await healingRunner2.resumeFlow({
      recordKey: healedRec!.key,
      mode: "with_latest",
      locale: "zh-CN",
    });
    assert.ok(resumedHealed, "Healed record must resume cleanly");
    await waitUntil(() => healingRunner2.findLatestRecordForRoom(legacyGroup.id)?.phase === "done");
    const wenningMsgCountAfterResume = kernel.getRoomMessagesWindow(wenningSub.id, { limit: 20 }).messages.length;
    assert.equal(
      wenningMsgCountAfterResume,
      wenningMsgCountBeforeResume,
      "Breakpoint resume must NOT re-run already-completed 温宁!",
    );
    const doneHealed = healingRunner2.findLatestRecordForRoom(legacyGroup.id)!;
    assert.ok(doneHealed.members.every((m) => m.status === "done"), "All 3 members must be done after resume");

    // 6. Mid-flight member error triggers Andon-cord halt (phase="error") & clean retry resume
    const failOnceSet = new Set<string>();
    const errHub = new ActiveTurnHub();
    const errEngine = createMockEngine(kernel, 40, failOnceSet);
    const errRunner = new SquadPipelineRunner({
      kernel,
      engine: errEngine,
      activeTurnHub: errHub,
    });
    // Pre-create member B direct room so we know its exact subRoomId to fail once
    const errExecRoom = kernel.createRoom({
      name: "安灯停线测试群",
      kind: "group",
      personas: [legacyLead, wenning, jmx, hza],
    });
    const errWenningSub = kernel.ensureDirectRoomForPersona(wenning.id, errExecRoom.id);
    const errJmxSub = kernel.ensureDirectRoomForPersona(jmx.id, errExecRoom.id);
    assert.ok(errWenningSub.id);
    failOnceSet.add(errJmxSub.id);

    const errStart = await errRunner.executeDispatch({
      sourceRoomId: errExecRoom.id,
      recordKey: "sq_test_andon_error",
      locale: "zh-CN",
      plan: {
        mode: "merge",
        projectTitle: "安灯停线测试",
        mainBrief: "验证异常停机与一键重试闭环",
        delegates: [
          { name: wenning.name, role: wenning.role, task: "配音步骤" },
          { name: jmx.name, role: jmx.role, task: "分镜步骤（模拟一次 504 异常）" },
          { name: hza.name, role: hza.role, task: "剪辑步骤" },
        ],
      },
      selectedDelegates: [
        { name: wenning.name, role: wenning.role, task: "配音步骤" },
        { name: jmx.name, role: jmx.role, task: "分镜步骤（模拟一次 504 异常）" },
        { name: hza.name, role: hza.role, task: "剪辑步骤" },
      ],
    });
    assert.ok(errStart.groupRoom.id);

    await waitUntil(
      () => errRunner.getStateSnapshot().records.find((r) => r.key === "sq_test_andon_error")?.phase === "error",
    );
    const haltedErrRec = errRunner.getStateSnapshot().records.find((r) => r.key === "sq_test_andon_error")!;
    assert.equal(haltedErrRec.members[0].status, "done", "Step 1 must be done before Step 2 error");
    assert.equal(haltedErrRec.members[1].status, "error", "Failed Step 2 must be closed in error state");
    assert.ok(haltedErrRec.members[1].statusReason?.includes("504"), "Error reason must be preserved");
    assert.equal(haltedErrRec.members[2].status, "pending", "Step 3 must stay pending after Andon halt");
    assert.equal(haltedErrRec.pausedAtIndex, 1, "Halt breakpoint must point to failed Step 2");

    // Retry from error halt -> must finish Step 2, Step 3, and Lead wrap-up cleanly!
    const retried = await errRunner.resumeFlow({
      recordKey: "sq_test_andon_error",
      mode: "with_latest",
      locale: "zh-CN",
    });
    assert.ok(retried, "Error-halted pipeline must be resumable/retryable");
    await waitUntil(
      () => errRunner.getStateSnapshot().records.find((r) => r.key === "sq_test_andon_error")?.phase === "done",
    );
    const finalErrRec = errRunner.getStateSnapshot().records.find((r) => r.key === "sq_test_andon_error")!;
    assert.ok(finalErrRec.members.every((m) => m.status === "done"), "Retry must drive all 3 steps to done");

    // 7. Soft-returned `timedOut: true` (like 180s watchdog) MUST NOT mark spoke `done` or invoke Lead wrap-up,
    //    AND spoke `plan_update` + `permission_request` MUST mirror 1:1 into SquadLiveFlowSnapshot!
    const liveMirrorGroup = kernel.createRoom({
      name: "全量镜像与超时拦截测试群",
      kind: "group",
      personas: [legacyLead, wenning, hza],
    });
    const observedPlans: number[] = [];
    const observedApprovals: number[] = [];
    let leadWrapCalledAfterTimeout = false;
    const mirrorEngine = {
      getActiveModelInfo: () => ({ provider: "demo", model: "mock-mirror-model" }),
      sendMessage: async (roomId: string, prompt: string, onEvent?: (ev: any) => void) => {
        if (roomId === liveMirrorGroup.id) {
          leadWrapCalledAfterTimeout = true;
        }
        onEvent?.({
          type: "plan_update",
          steps: [
            { title: "搭建 part3-part5 场景", status: "done" },
            { title: "渲染主干成片", status: "in_progress" },
          ],
        });
        onEvent?.({
          type: "permission_request",
          request: {
            requestId: "req_test_1",
            roomId,
            source: "agy-acp",
            toolName: "run_command",
            capability: "bash",
            title: "执行终端命令",
            detail: "node render_part.mjs",
            reason: "测试工具审批镜像",
            createdAt: new Date().toISOString(),
          },
        });
        await new Promise((r) => setTimeout(r, 25));
        onEvent?.({
          type: "permission_resolved",
          requestId: "req_test_1",
          roomId,
          allowed: true,
          decision: "allow_once",
          reason: "approved",
        });
        const partial = "已完成 part1-part3 渲染，正在渲染 part4。\n\n---\n⚠️ 执行无响应超时 (连续 180s 无进展)，已自动中止（已完成 33 次工具操作）";
        const post = kernel.postTurn(roomId, partial, {
          persona: hza,
          timedOut: true,
          error: "执行无响应超时 (连续 180s 无进展)，已自动中止（已完成 33 次工具操作）",
        });
        onEvent?.({
          type: "done",
          result: {
            userMessage: {
              id: "u_timeout",
              segmentId: "seg_001",
              role: "user",
              content: prompt,
              createdAt: new Date().toISOString(),
              estimatedTokens: 10,
            },
            assistantMessage: post.assistantMessage,
            rollover: { triggered: false },
            room: post.room,
            toolAudit: [],
            steps: [],
            engineMode: "demo",
            timedOut: true,
            timeoutReason: "idle",
            error: "执行无响应超时 (连续 180s 无进展)，已自动中止（已完成 33 次工具操作）",
            trace: { error: "执行无响应超时 (连续 180s 无进展)，已自动中止（已完成 33 次工具操作）" },
          },
        });
        return {};
      },
    } as unknown as ChatSopEngine;

    const mirrorRunner = new SquadPipelineRunner({
      kernel,
      engine: mirrorEngine,
      activeTurnHub: new ActiveTurnHub(),
    });
    const unsubMirror = mirrorRunner.subscribe((ev) => {
      if (ev.type === "squad_live_flow" && ev.groupRoomId === liveMirrorGroup.id && ev.snapshot) {
        if (ev.snapshot.plan) observedPlans.push(ev.snapshot.plan.length);
        if (ev.snapshot.pendingApprovals) {
          observedApprovals.push(ev.snapshot.pendingApprovals.length);
        }
      }
    });
    await mirrorRunner.executeDispatch({
      sourceRoomId: liveMirrorGroup.id,
      recordKey: "sq_test_timeout_mirror",
      locale: "zh-CN",
      plan: {
        mode: "merge",
        projectTitle: "超时门控与镜像测试",
        mainBrief: "验证子角色超时停机与任务步骤/审批镜像",
        delegates: [{ name: hza.name, role: hza.role, task: "渲染全片" }],
      },
      selectedDelegates: [{ name: hza.name, role: hza.role, task: "渲染全片" }],
    });
    await waitUntil(
      () =>
        mirrorRunner.getStateSnapshot().records.find((r) => r.key === "sq_test_timeout_mirror")
          ?.phase === "error",
    );
    unsubMirror();
    const timeoutRec = mirrorRunner
      .getStateSnapshot()
      .records.find((r) => r.key === "sq_test_timeout_mirror")!;
    assert.equal(timeoutRec.phase, "error", "Timed-out spoke MUST halt pipeline in phase='error'");
    assert.equal(timeoutRec.members[0].status, "error", "Timed-out spoke MUST be marked status='error', NEVER 'done'");
    assert.equal(
      leadWrapCalledAfterTimeout,
      false,
      "Lead wrap-up MUST NEVER fire after a spoke times out!",
    );
    assert.ok(
      observedPlans.includes(2),
      `Spoke TaskPlanTray steps must mirror into group SquadLiveFlowSnapshot, observed=${JSON.stringify(observedPlans)}`,
    );
    assert.ok(
      observedApprovals.includes(1),
      `Spoke pending tool approvals must mirror into group SquadLiveFlowSnapshot, observed=${JSON.stringify(observedApprovals)}`,
    );

    // 8. Archived member sub-room handoff ("接棒") must auto-reactivate under the active group
    //    instead of hitting isRoomStillEligibleForTurn() === false and looping back to paused!
    const archivedSubGroup = kernel.createRoom({
      name: "归档成员接棒防卡死测试群",
      kind: "group",
      personas: [legacyLead, wenning, hza],
    });
    const archivedWenningSub = kernel.ensureDirectRoomForPersona(wenning.id, archivedSubGroup.id);
    kernel.updateRoom(archivedWenningSub.id, { archived: true });
    assert.equal(
      kernel.getRoom(archivedWenningSub.id)?.archived,
      true,
      "Precondition: member sub-room starts archived (e.g. user hid direct chat from sidebar)",
    );

    const eligibilityEnforcingEngine = {
      getActiveModelInfo: () => ({ provider: "mock", model: "mock-model" }),
      abortRoomTurn: () => true,
      sendMessage: async (
        roomId: string,
        _userText: string,
        onEvent?: (ev: StreamTurnEvent) => void,
      ) => {
        const snap = kernel.getRoom(roomId);
        if (!snap || snap.archived) {
          // Simulates real engine.isRoomStillEligibleForTurn() rejecting archived rooms
          onEvent?.({ type: "aborted", roomId, partialSaved: false });
          return { aborted: true };
        }
        const replyText = `已完成接棒：${snap.name}`;
        onEvent?.({ type: "delta", text: replyText });
        onEvent?.({
          type: "done",
          result: {
            assistantMessage: {
              id: `msg_${Date.now()}`,
              segmentId: snap.activeSegmentId,
              role: "assistant",
              content: replyText,
              createdAt: new Date().toISOString(),
              estimatedTokens: 12,
              meta: { kind: "normal" },
            },
          } as unknown as import("@chat-sop/harness-pi").SendMessageResult,
        });
        return {};
      },
    } as unknown as ChatSopEngine;

    const archivedRunner = new SquadPipelineRunner({
      kernel,
      engine: eligibilityEnforcingEngine,
      activeTurnHub: new ActiveTurnHub(),
    });
    await archivedRunner.executeDispatch({
      sourceRoomId: archivedSubGroup.id,
      recordKey: "sq_test_archived_handoff",
      locale: "zh-CN",
      plan: {
        mode: "merge",
        projectTitle: "归档成员接棒测试",
        mainBrief: "验证隐藏/归档的子会话在群接棒时自动激活不卡死",
        delegates: [
          { name: wenning.name, role: wenning.role, task: "补跑音频校准" },
          { name: hza.name, role: hza.role, task: "合成最终成片" },
        ],
      },
      selectedDelegates: [
        { name: wenning.name, role: wenning.role, task: "补跑音频校准" },
        { name: hza.name, role: hza.role, task: "合成最终成片" },
      ],
    });
    await waitUntil(
      () =>
        archivedRunner.getStateSnapshot().records.find((r) => r.key === "sq_test_archived_handoff")
          ?.phase === "done",
    );
    const archivedDoneRec = archivedRunner
      .getStateSnapshot()
      .records.find((r) => r.key === "sq_test_archived_handoff")!;
    assert.equal(archivedDoneRec.phase, "done", "Pipeline must complete cleanly instead of looping on archived sub-room");
    assert.ok(
      archivedDoneRec.members.every((m) => m.status === "done"),
      "Both archived-member and next member must complete handoff",
    );
    const reactivatedSub = kernel.getRoom(archivedWenningSub.id)!;
    assert.equal(reactivatedSub.archived, false, "Archived sub-room must be reactivated");
    assert.equal(
      reactivatedSub.parentGroupId,
      archivedSubGroup.id,
      "Reactivated sub-room must remain bound to parentGroupId so outer sidebar stays clean",
    );

    // 9. Focused Group Review + Main-Line Lead Wrap-Up + Existing Member Reuse (no Lead clone / 1-char reuse)
    {
      const demoEngine = new ChatSopEngine(kernel, {
        mode: "demo",
        apiProtocol: "openai-completions",
        baseUrl: "",
        apiKey: "",
        model: "demo",
      });
      const revHub = new ActiveTurnHub();
      const lead = kernel.createPersona({ name: "许清晏 · 主线架构", role: "主控", bio: "统筹全局" });
      const leadDirectRoom = kernel.ensureDirectRoomForPersona(lead.id);
      kernel.updateRoom(leadDirectRoom.id, {
        authState: {
          preset: "workspace",
          capabilities: { orchestrate: "allow" },
          autoBindFocusDir: true,
          updatedAt: new Date().toISOString(),
        },
      });
      const uiRev = kernel.createPersona({ name: "林书瑶 · UI审核", role: "UI规范", bio: "界面与截图" });
      const shortRev = kernel.createPersona({ name: "Q · 苹果合规", role: "合规", bio: "App Store 审核" });
      const manualGroup = kernel.createGroupFromPersonas({
        name: "苹果上架审核组",
        personaIds: [lead.id, uiRev.id, shortRev.id],
      });
      kernel.updateRoom(manualGroup.id, { activePersonaId: lead.id });

      const uiCtx = kernel.buildMemberReviewContext(manualGroup.id, uiRev.id, {
        locale: "zh-CN",
        focus: "只检查 iOS 界面截图和深色模式",
        participatingNames: [uiRev.name, shortRev.name],
      });
      assert.match(uiCtx.systemPrompt, /只检查 iOS 界面截图和深色模式/);
      assert.match(uiCtx.systemPrompt, /避免重复其他成员（Q · 苹果合规）/);

      const revRun = revHub.createRun(manualGroup.id, "苹果上架审阅", undefined, "demo", {
        kind: "group_review",
        runId: "run_focused_rev_1",
      });
      revRun.room = manualGroup;
      const evTypes: string[] = [];
      const revRes = await demoEngine.runGroupReview(
        manualGroup.id,
        "苹果上架审阅",
        (ev) => {
          evTypes.push(ev.type);
          revHub.pushEvent(revRun, ev);
        },
        {
          memberPersonaIds: [uiRev.id, shortRev.id],
          memberFocusById: {
            [uiRev.id]: "只看 UI 与截图",
            [shortRev.id]: "只看 2.x/5.x 合规条款",
          },
          leadPersonaId: lead.id,
          skipTopicMessage: true,
          locale: "zh-CN",
          signal: revRun.abortController.signal,
        },
      );

      assert.equal(revRes.opinions.length, 2, "Only the 2 targeted reviewers should post opinions");
      assert.ok(evTypes.includes("review_lead_start"), "Must emit review_lead_start");
      assert.ok(evTypes.includes("review_lead_done"), "Must emit review_lead_done");
      assert.ok(revRes.leadSummaryMessage, "Main-line Lead must deliver final wrap-up report");
      assert.equal(revRes.leadSummaryMessage?.personaId, lead.id);

      const groupMsgs = kernel.getRoomMessagesWindow(manualGroup.id).messages;
      assert.equal(
        groupMsgs.some((m) => m.meta?.kind === "group_review_topic"),
        false,
        "skipTopicMessage=true must not insert duplicate group_review_topic bubble",
      );
      assert.equal(
        kernel.getRoom(manualGroup.id)?.activePersonaId,
        lead.id,
        "Sticky activePersonaId must remain on Main-Line Lead after review wrap-up",
      );

      const personasBefore = kernel.listPersonas().length;
      const reuseRunner = new SquadPipelineRunner({ kernel, engine: demoEngine, activeTurnHub: revHub });
      const execOut = await reuseRunner.executeDispatch({
        recordKey: `${manualGroup.id}:reuse_test`,
        sourceRoomId: manualGroup.id,
        plan: {
          mode: "create",
          autoExecute: true,
          projectTitle: "苹果上架整改",
          mainBrief: "分头落实整改项",
          delegates: [
            { name: "许清晏", role: "主控", task: "不该克隆主控" },
            { name: "Q", role: "合规", task: "核对隐私清单" },
            { name: "林书瑶", role: "UI", task: "导出 6.7 寸截图" },
          ],
        },
        selectedDelegates: [
          { name: "许清晏", role: "主控", task: "不该克隆主控" },
          { name: "Q", role: "合规", task: "核对隐私清单" },
          { name: "林书瑶", role: "UI", task: "导出 6.7 寸截图" },
        ],
        locale: "zh-CN",
      });
      assert.equal(
        kernel.listPersonas().length,
        personasBefore,
        "Must reuse existing members including 1-char 'Q' and NEVER clone Lead or invent duplicates",
      );
      assert.equal(
        execOut.record.members.length,
        2,
        "Self-lead entry must be skipped when non-lead teammates exist",
      );
      await waitUntil(
        () => reuseRunner.getStateSnapshot().records.find((r) => r.key === execOut.record.key)?.phase === "done",
      );
    }

    kernel.dispose();
    console.log(
      JSON.stringify({
        ok: true,
        verified: [
          "backend_3_member_pipeline_completes_with_zero_browser",
          "mid_flight_reload_hydrates_live_speaker_and_running_status",
          "pause_steer_persists_followup_and_resumes_after_server_restart",
          "crash_boot_reconciles_ghost_running_to_safe_paused",
          "orphaned_room_squadstate_reconciles_completed_subroom_idempotently",
          "mid_flight_member_error_halts_pipeline_andon_cord_and_retries_cleanly",
          "soft_timeout_halts_pipeline_without_lead_wrapup_and_mirrors_plan_approvals",
          "archived_member_subroom_auto_reactivates_on_handoff_without_pause_loop",
        ],
      }),
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void main();
