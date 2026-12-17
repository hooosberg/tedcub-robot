import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel, type RoomSquadState } from "@chat-sop/sop-kernel";
import { ChatSopEngine, SQUAD_DELEGATE_MARKER } from "./index.js";
import { ActiveTurnHub } from "../../server/src/active-turns.js";
import { extractSquadPlanFromMessage } from "../../web-chat/src/plugins/squad-board/parser.js";
import {
  isShortExecuteConfirmation,
  resolveGroupLeadPersonaClient,
} from "../../web-chat/src/plugins/squad-board/types.js";

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-steer-verify-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 18000,
      rolloverWindowTurns: 8,
    });
    const engine = new ChatSopEngine(kernel, { mode: "demo" });

    // ==================== 1. Squad Lead Routing (Zero Phantom "群主持人") ====================
    const lead = kernel.createPersona({
      name: "唐简白 · 在制节目协作者",
      avatar: "🧭",
      role: "在制节目协作者",
      bio: "统筹宣传片制作与分工",
      systemPrompt: "你是唐简白，负责统筹推进。",
    });
    const leadDirect = kernel.ensureDirectRoomForPersona(lead.id);
    kernel.updateRoom(leadDirect.id, {
      authState: {
        preset: "workspace",
        capabilities: { orchestrate: "allow" },
        autoBindFocusDir: true,
        updatedAt: new Date().toISOString(),
      },
    });
    const voice = kernel.createPersona({
      name: "温宁 · 声音配音",
      avatar: "🎧",
      role: "BGM与TTS配音",
      bio: "负责配音与音效",
      systemPrompt: `你是温宁，负责配音。\n${SQUAD_DELEGATE_MARKER}`,
    });
    const art = kernel.createPersona({
      name: "季明轩 · 美术分镜",
      avatar: "🎨",
      role: "视觉美术与分镜",
      bio: "负责分镜脚本与UI资产",
      systemPrompt: `你是季明轩，负责分镜。\n${SQUAD_DELEGATE_MARKER}`,
    });
    const editor = kernel.createPersona({
      name: "韩子昂 · 剪辑引擎",
      avatar: "🎬",
      role: "HyperFrames编排",
      bio: "负责工程搭建与渲染",
      systemPrompt: `你是韩子昂，负责剪辑。\n${SQUAD_DELEGATE_MARKER}`,
    });

    // 1a. Fresh squad group created with explicit leadPersonaId
    const squadGroup = kernel.createGroupFromPersonas({
      name: "Tedcub 产品宣传片落地制作",
      goal: "先跑通 part1-part5 主干线，再做 part6 彩蛋",
      leadPersonaId: lead.id,
      personaIds: [lead.id, voice.id, art.id, editor.id],
    });
    assert.equal(squadGroup.primaryPersonaId, lead.id, "Squad group must persist leadPersonaId");
    assert.equal(squadGroup.activePersonaId, lead.id);

    const turnNoMention = await engine.sendMessage(
      squadGroup.id,
      "我们片子里一定要把这个任务脑图加上",
      undefined,
      { autoHostIfUnspecified: true },
    );
    assert.equal(
      turnNoMention.assistantMessage.personaId,
      lead.id,
      "Unspecified message in squad group must route to existing Lead, NOT conjure 群主持人",
    );
    const refreshedSquad = kernel.getRoom(squadGroup.id)!;
    assert.equal(refreshedSquad.personas.length, 4, "No phantom 群主持人 should be added");
    assert.ok(
      !refreshedSquad.personas.some((p) => p.id.startsWith("persona_host_")),
      "Group must contain zero persona_host_* entries",
    );

    // 1b. Legacy polluted squad group (primaryPersonaId missing + legacy 群主持人 already at index 0)
    const legacyGroup = kernel.createGroupFromPersonas({
      name: "遗留测试群",
      personaIds: [lead.id, voice.id, art.id],
    });
    assert.equal(legacyGroup.primaryPersonaId, undefined);
    // Simulate historical pollution: manually insert a phantom host at index 0
    const phantomHost = kernel.createPersona({
      name: "群主持人",
      avatar: "🎙️",
      role: "群聊主持与统筹",
      systemPrompt: "你是本群的默认主持人。",
    });
    const pollutedRoom = kernel.getRoom(legacyGroup.id)!;
    pollutedRoom.personas.unshift({ ...phantomHost, id: "persona_host_legacy01" });
    pollutedRoom.activePersonaId = "persona_host_legacy01";
    const resolvedLegacyLead = kernel.resolveGroupLeadPersona(pollutedRoom);
    assert.equal(
      resolvedLegacyLead?.id,
      lead.id,
      "Legacy polluted squad group must still resolve real Lead over phantom persona_host_*",
    );
    const clientResolvedLead = resolveGroupLeadPersonaClient(pollutedRoom);
    assert.equal(
      clientResolvedLead?.id,
      lead.id,
      "Client Lead resolver must match backend and pick real Lead over phantom host",
    );

    // 1c. Leaderless ad-hoc peer group STILL auto-conjures 群主持人 (backward compatibility)
    const peerA = kernel.createPersona({ name: "产品小周", avatar: "🎨", role: "产品设计" });
    const peerB = kernel.createPersona({ name: "测试老李", avatar: "🧪", role: "质量把关" });
    const peerGroup = kernel.createGroupFromPersonas({
      name: "普通闲聊群",
      personaIds: [peerA.id, peerB.id],
    });
    const peerTurn = await engine.sendMessage(peerGroup.id, "我们先对一下下周计划", undefined, {
      autoHostIfUnspecified: true,
    });
    assert.equal(
      peerTurn.assistantMessage.personaName,
      "群主持人",
      "Leaderless ad-hoc peer group should still conjure 群主持人",
    );

    // ==================== 2. Persisted squadState + Merge Replanning Context Plugin ====================
    const pausedSquadState: RoomSquadState = {
      leadPersonaId: lead.id,
      projectTitle: "Tedcub 产品宣传片落地制作",
      mainBrief: "先跑通 part1-part5 主干线，再做 part6 彩蛋",
      phase: "paused",
      pausedAtIndex: 1,
      pausedMemberName: voice.name,
      pendingFollowUps: ["我们片子里一定要把这个任务脑图加上"],
      nodes: [
        {
          personaId: art.id,
          name: art.name,
          role: art.role,
          task: "输出逐镜分镜表与 UI 卡片",
          status: "done",
          replySummary: "已完成 02_分镜与视觉方案.md",
        },
        {
          personaId: voice.id,
          name: voice.name,
          role: voice.role,
          task: "完成 part1-part5 配音与字幕",
          status: "paused",
        },
        {
          personaId: editor.id,
          name: editor.name,
          role: editor.role,
          task: "搭建 HyperFrames v2 渲染工程",
          status: "pending",
        },
      ],
      updatedAt: new Date().toISOString(),
    };
    const updatedWithState = kernel.updateRoom(squadGroup.id, { squadState: pausedSquadState });
    assert.equal(updatedWithState.squadState?.phase, "paused");
    assert.equal(updatedWithState.squadState?.nodes.length, 3);

    // Verify plugin now activates on ordinary requirement follow-ups AND "开始" in active squad groups!
    for (const msg of ["我们片子里一定要把这个任务脑图加上", "开始"]) {
      const collected = engine.contextPlugins.collect({
        kernel,
        summaryService: (engine as any).summaryService,
        roomId: squadGroup.id,
        room: updatedWithState,
        activePersona: lead,
        userText: msg,
        locale: "zh-CN",
      });
      const squadContrib = collected.contributions.find((c) => c.pluginId === "squad-dispatch");
      assert.ok(squadContrib, `Expected squad-dispatch plugin to activate for "${msg}" in squad group`);
      assert.match(squadContrib.promptBlock, /当前群任务脑图状态/);
      assert.match(squadContrib.promptBlock, /\[已完成\] 季明轩 · 美术分镜/);
      assert.match(squadContrib.promptBlock, /\[已暂停\] 温宁 · 声音配音/);
      assert.match(squadContrib.promptBlock, /"mode": "merge"/);
      assert.match(squadContrib.promptBlock, /"keepCompleted"/);
      assert.match(squadContrib.promptBlock, /严禁只在纯文字里空喊/);
    }

    // Depth-1 lock: delegate persona in the SAME squad group still gets ZERO squad-dispatch injection!
    const delegateCollect = engine.contextPlugins.collect({
      kernel,
      summaryService: (engine as any).summaryService,
      roomId: squadGroup.id,
      room: updatedWithState,
      activePersona: voice,
      userText: "开始",
      locale: "zh-CN",
    });
    assert.equal(
      delegateCollect.contributions.some((c) => c.pluginId === "squad-dispatch"),
      false,
      "Squad delegate must remain locked at depth=1",
    );

    // ==================== 3. Mid-Flight Append Steering (keepUserMessage vs normal Stop) ====================
    const soloRoom = kernel.ensureDirectRoomForPersona(lead.id);
    const msgsBeforeSteer = kernel.getSegmentMessages(soloRoom.id).messages.length;

    // 3a. Simulate pre-token abort with `user_append_steer` + `keepUserMessage: true`
    const steerAbortCtrl = new AbortController();
    engine.abortRoomTurn(soloRoom.id, "user_append_steer", { keepUserMessage: true });
    steerAbortCtrl.abort(new Error("user_append_steer"));
    const turn1SteerAborted = await engine.sendMessage(
      soloRoom.id,
      "先把宣传片前5分钟的口播文案润色一下",
      undefined,
      { signal: steerAbortCtrl.signal },
    );
    // Note: if aborted BEFORE preTurn runs, test the real mid-turn abort inside LLM stream too!
    assert.equal(turn1SteerAborted.aborted, true);

    // 3b. Real mid-stream abort right after `speaker_resolved` (preTurn already persisted userMessage1!)
    const midTurnCtrl = new AbortController();
    const events1: any[] = [];
    const turn1RealAbort = await engine.sendMessage(
      soloRoom.id,
      "先把宣传片前5分钟的口播文案润色一下",
      (ev) => {
        events1.push(ev);
        if (ev.type === "speaker_resolved") {
          engine.abortRoomTurn(soloRoom.id, "user_append_steer", { keepUserMessage: true });
          midTurnCtrl.abort(new Error("user_append_steer"));
        }
      },
      { signal: midTurnCtrl.signal },
    );
    assert.equal(turn1RealAbort.aborted, true);
    const afterSteerAbortMsgs = kernel.getSegmentMessages(soloRoom.id).messages;
    assert.ok(
      afterSteerAbortMsgs.some(
        (m) => m.role === "user" && m.content.includes("先把宣传片前5分钟的口播文案润色一下"),
      ),
      "Mid-flight steer abort MUST preserve userMessage1 instead of rolling it back",
    );
    const abortEv1 = events1.find((e) => e.type === "aborted");
    assert.ok(abortEv1 && !abortEv1.restoredUserText, "Steer abort must not overwrite composer draft");

    // 3c. Now send Turn 2 with `steerContinuation: true` -> merges Turn 1 + Turn 2 seamlessly!
    const events2: any[] = [];
    const turn2Merged = await engine.sendMessage(
      soloRoom.id,
      "对了，片尾再加一个任务脑图和剧组谢幕彩蛋",
      (ev) => events2.push(ev),
      { steerContinuation: true },
    );
    assert.ok(!turn2Merged.aborted);
    assert.ok(
      events2.some((e) => e.type === "step_upsert" && e.step?.id === "steer_checkpoint_merge"),
      "Turn 2 must emit checkpoint merge step",
    );
    const afterMergedMsgs = kernel.getSegmentMessages(soloRoom.id).messages;
    assert.ok(
      afterMergedMsgs.length >= msgsBeforeSteer + 3,
      "Both Turn 1 user message, Turn 2 user message, and merged assistant reply must exist",
    );

    // 3d. Contrast: normal manual Stop (no keepUserMessage) STILL rolls back pre-token user message
    const manualStopCtrl = new AbortController();
    const manualEvents: any[] = [];
    const manualAborted = await engine.sendMessage(
      soloRoom.id,
      "这条手动停止消息应该退回输入框",
      (ev) => {
        manualEvents.push(ev);
        if (ev.type === "speaker_resolved") {
          engine.abortRoomTurn(soloRoom.id, "user_aborted");
          manualStopCtrl.abort(new Error("user_aborted"));
        }
      },
      { signal: manualStopCtrl.signal },
    );
    assert.equal(manualAborted.aborted, true);
    const manualAbortEv = manualEvents.find((e) => e.type === "aborted");
    assert.equal(
      manualAbortEv?.restoredUserText,
      "这条手动停止消息应该退回输入框",
      "Manual Stop must still restore pre-token text to composer",
    );
    assert.ok(
      !kernel
        .getSegmentMessages(soloRoom.id)
        .messages.some((m) => m.content === "这条手动停止消息应该退回输入框"),
      "Manual Stop must still rollback pre-token user message",
    );

    // ==================== 4. ActiveTurnHub.waitForRoomSettlement Race Guard ====================
    const hub = new ActiveTurnHub();
    const activeRun = hub.createRun("room_race_test", "turn 1");
    let settledFlag = false;
    setTimeout(() => {
      settledFlag = true;
      hub.pushEvent(activeRun, {
        type: "aborted",
        roomId: "room_race_test",
        partialSaved: false,
      });
    }, 60);
    const waitedOk = await hub.waitForRoomSettlement("room_race_test", 2000);
    assert.equal(waitedOk, true, "waitForRoomSettlement must resolve true once aborted run settles");
    assert.equal(settledFlag, true, "waitForRoomSettlement must wait until terminal settlement");

    // ==================== 5. Parser Merge Spec & Confirmation Shortcut ====================
    const sampleMergeReply = [
      "收到，我已把任务脑图需求合并进主目标，保留季明轩已完成的分镜，让温宁和韩子昂按新版推进。",
      "```tedcub-squad",
      JSON.stringify(
        {
          mode: "merge",
          autoExecute: true,
          projectTitle: "Tedcub 产品宣传片落地制作",
          mainBrief: "两阶段制作 + 主干 S08 与彩蛋 S17 融入任务脑图",
          keepCompleted: ["季明轩 · 美术分镜"],
          delegates: [
            {
              name: "温宁 · 声音配音",
              role: "配音与音效",
              task: "按新版含任务脑图口播完成 part1-part5 配音与翻绿音效",
            },
            {
              name: "韩子昂 · 剪辑引擎",
              role: "剪辑引擎",
              task: "搭建含任务脑图双卡的 part1-part2 场景",
            },
          ],
        },
        null,
        2,
      ),
      "```",
    ].join("\n");
    const parsedMerge = extractSquadPlanFromMessage(sampleMergeReply, "zh-CN");
    assert.ok(parsedMerge.plan, "Expected valid parsed merge plan");
    assert.equal(parsedMerge.plan.mode, "merge");
    assert.equal(parsedMerge.plan.autoExecute, true);
    assert.deepEqual(parsedMerge.plan.keepCompleted, ["季明轩 · 美术分镜"]);
    assert.equal(parsedMerge.plan.delegates.length, 2);
    assert.ok(!parsedMerge.displayMarkdown.includes("tedcub-squad"));

    assert.equal(isShortExecuteConfirmation("开始"), true);
    assert.equal(isShortExecuteConfirmation("继续推进！"), true);
    assert.equal(isShortExecuteConfirmation("go"), true);
    assert.equal(isShortExecuteConfirmation("我们片子里一定要把这个任务脑图加上"), false);
    assert.equal(isShortExecuteConfirmation("开始之前先把配色调亮一点"), false);

    kernel.dispose();
    console.log(
      "PASS: Mid-flight steering, Lead routing (zero phantom host), Squad merge replanning & settlement race guard verified!",
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
