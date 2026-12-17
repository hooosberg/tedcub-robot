import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildWorkingContext,
  shouldTriggerRollover,
  SopKernel,
  type KernelConfig,
} from "@chat-sop/sop-kernel";
import {
  ConversationSummaryService,
  stripContextCompactDisclaimers,
} from "@chat-sop/harness-pi";
import { ActiveTurnHub } from "./active-turns.js";
import {
  createInflightTurnHooks,
  reconcileInterruptedTurns,
} from "./inflight-recovery.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function main() {
  const dataDir = makeTempDir("tedcub-resilience-");
  const config: KernelConfig = {
    dataDir,
    rolloverSoftTokenLimit: 60_000,
    rolloverWindowTurns: 6,
  };

  // 1. In-flight 1v1 crash & restart reconciliation
  const kernel1 = new SopKernel(config);
  const partner = kernel1.createPersona({
    name: "林致远",
    role: "测试搭档",
    bio: "测试重启恢复",
    avatar: "pixel:lin",
    systemPrompt: "测试用搭档",
  });
  const subPartner = kernel1.createPersona({
    name: "子成员",
    role: "临时子角色",
    bio: "群成员子房",
    avatar: "pixel:sub",
    systemPrompt: "<!-- tedcub:squad-delegate --> 测试用子角色",
  });
  const room = kernel1.openDirectChatForPersona(partner.id).room;
  const roomPreText = kernel1.createRoom({ name: "纯步骤中断房", icon: "🧪" });
  const groupRoom = kernel1.createRoom({
    name: "协作群",
    icon: "👥",
    kind: "group",
    personas: [partner, subPartner],
  });
  const squadSubRoom = kernel1.openDirectChatForPersona(subPartner.id, {
    observeOnly: true,
    groupRoomId: groupRoom.id,
  }).room;
  assert.equal(squadSubRoom.parentGroupId, groupRoom.id);

  const hub = new ActiveTurnHub(createInflightTurnHooks(kernel1));

  // Case A: Mid-stream text + steps + plan -> server killed before done
  kernel1.preTurn(room.id, "帮我把整个项目做一次完整巡检并输出报告");
  const runA = hub.createRun(room.id, "帮我把整个项目做一次完整巡检并输出报告", undefined, "test-model");
  hub.pushEvent(runA, { type: "speaker_resolved", persona: partner, room });
  hub.pushEvent(runA, {
    type: "step_upsert",
    step: { id: "s1", kind: "tool", title: "读取配置", state: "done", durationMs: 25 },
  });
  hub.pushEvent(runA, {
    type: "step_upsert",
    step: { id: "s2", kind: "thinking", title: "分析模块依赖", state: "active" },
  });
  hub.pushEvent(runA, {
    type: "plan_update",
    steps: [
      { id: "p1", title: "检查配置", status: "done" },
      { id: "p2", title: "生成报告", status: "in_progress" },
    ],
  });
  const longPartial = "已完成前半段配置巡检，核心模块均正常。".repeat(25);
  hub.pushEvent(runA, { type: "delta", text: longPartial });

  // Case B: Pre-text step-only interruption
  kernel1.preTurn(roomPreText.id, "Check all endpoints before shipping");
  const runB = hub.createRun(roomPreText.id, "Check all endpoints before shipping", undefined, "test-model");
  hub.pushEvent(runB, {
    type: "step_upsert",
    step: { id: "s_b1", kind: "sop", title: "SOP check", state: "done", durationMs: 5 },
  });
  hub.pushEvent(runB, {
    type: "step_upsert",
    step: { id: "s_b2", kind: "tool", title: "Run probe", state: "active" },
  });

  // Case C: Squad sub-room should NOT be tracked into inflight_turns
  const runC = hub.createRun(squadSubRoom.id, "Squad sub-task", undefined, "test-model");
  hub.pushEvent(runC, { type: "delta", text: "Sub-room delta ".repeat(40) });

  const inflightBeforeRestart = kernel1.listInflightTurns();
  assert.equal(inflightBeforeRestart.length, 2, "Only the 2 non-squad rooms should be tracked in inflight_turns");
  assert.ok(
    inflightBeforeRestart.some((r) => r.roomId === room.id && r.partialText.includes("已完成前半段")),
    "Mid-stream partial text must be checkpointed in SQLite",
  );

  // Simulate process restart with a fresh SopKernel on the same SQLite database
  const kernel2 = new SopKernel(config);
  const recoveredCount = reconcileInterruptedTurns(kernel2);
  assert.equal(recoveredCount, 2, "Boot reconciliation must recover both interrupted rooms");
  assert.equal(kernel2.listInflightTurns().length, 0, "inflight_turns must be cleared after reconciliation");

  const msgsA = kernel2.getRoomMessagesWindow(room.id, { limit: 10 }).messages;
  const lastA = msgsA[msgsA.length - 1];
  assert.equal(lastA?.role, "assistant");
  assert.equal(lastA?.meta?.aborted, true);
  assert.ok(lastA?.content.includes("已完成前半段配置巡检"), "Partial output must survive restart");
  assert.equal(
    lastA?.meta?.interactivePrompt?.id,
    `inflight_resume:${runA.runId}`,
    "Interrupted turn must attach native InteractivePromptTray resume card",
  );
  assert.equal(lastA?.meta?.steps?.every((s) => s.state !== "active"), true, "No ghost active step after restart");

  const msgsB = kernel2.getRoomMessagesWindow(roomPreText.id, { limit: 10 }).messages;
  const lastB = msgsB[msgsB.length - 1];
  assert.equal(lastB?.role, "assistant");
  assert.equal(lastB?.meta?.interactivePrompt?.id, `inflight_resume:${runB.runId}`);
  assert.ok(lastB?.content.includes("1 step(s) completed"), "Pre-text English turn should summarize completed steps");

  // Case D: Normal completion cleans up inflight_turns cleanly
  const roomDone = kernel2.createRoom({ name: "正常结束房", icon: "✅" });
  const hub2 = new ActiveTurnHub(createInflightTurnHooks(kernel2));
  const runDone = hub2.createRun(roomDone.id, "你好", undefined, "test-model");
  assert.equal(kernel2.listInflightTurns().length, 1);
  hub2.pushEvent(runDone, { type: "error", message: "synthetic finish" });
  assert.equal(kernel2.listInflightTurns().length, 0, "Terminal event must delete inflight_turns row");

  // Case E: Mid-turn pinning of an uninitialized draft room must not be reverted by stale speaker_resolved / done frames
  const { room: draftRoom, persona: draftPersona } = kernel2.createDirectRoomFromPrompt(
    "帮我分析这个前端性能问题",
    "zh-CN",
  );
  const runDraft = hub2.createRun(null, "帮我分析这个前端性能问题", undefined, "test-model");
  const seenStatusPins: Array<boolean | undefined> = [];
  const unsubGlobal = hub2.subscribeGlobalStatus((statusEv) => {
    if (statusEv.roomId === draftRoom.id && statusEv.room) {
      seenStatusPins.push(statusEv.room.pinned);
    }
  });
  hub2.pushEvent(runDraft, { type: "room_created", room: draftRoom });
  await new Promise((r) => setTimeout(r, 5));
  const pinnedDraftRoom = kernel2.updateRoom(draftRoom.id, { pinned: true });
  hub2.syncRoom(pinnedDraftRoom);
  let emittedSpeakerPin: boolean | undefined;
  const unsubRun = hub2.subscribe(runDraft, (ev) => {
    if (ev.type === "speaker_resolved") {
      emittedSpeakerPin = ev.room.pinned;
    }
  });
  // Stale pre-pin room snapshot emitted later must be suppressed by ActiveTurnHub
  hub2.pushEvent(runDraft, { type: "speaker_resolved", persona: draftPersona, room: draftRoom });
  assert.equal(emittedSpeakerPin, true, "ActiveTurnHub must keep newer synced pinned=true over stale speaker_resolved room");
  hub2.pushEvent(runDraft, {
    type: "permission_request",
    request: {
      requestId: "req_pin_test",
      source: "harness-pi",
      toolName: "run_command",
      capability: "bash",
      title: "check",
      reason: "test",
      createdAt: new Date().toISOString(),
    },
  });
  assert.equal(seenStatusPins[seenStatusPins.length - 1], true, "turn_status waiting_approval must carry synced pinned=true");
  unsubRun();
  unsubGlobal();
  hub2.pushEvent(runDraft, { type: "error", message: "cleanup draft run" });

  // 2. Zero `/compact` pink-elephant trigger in system prompt + surgical trailing disclaimer filter
  const wcZh = buildWorkingContext({
    room,
    persona: partner,
    activeSegmentMessages: [],
    previousSegmentTail: [],
    trails: [],
    windowTurns: 6,
    locale: "zh-CN",
  });
  const wcEn = buildWorkingContext({
    room,
    persona: partner,
    activeSegmentMessages: [],
    previousSegmentTail: [],
    trails: [],
    windowTurns: 6,
    locale: "en",
  });
  assert.equal(wcZh.systemPrompt.includes("/compact"), false, "zh-CN systemPrompt must not mention /compact");
  assert.equal(wcEn.systemPrompt.includes("/compact"), false, "en systemPrompt must not mention /compact");

  const noisyReply = [
    "已帮你完成全部修改与验证。",
    "",
    "---",
    "💡 提示：当前对话上下文较长，建议你执行 `/compact` 压缩上下文或新开一个会话以释放 token。",
  ].join("\n");
  assert.equal(
    stripContextCompactDisclaimers(noisyReply),
    "已帮你完成全部修改与验证。",
    "Trailing /compact disclaimer and separator must be stripped",
  );

  const legitimateTechReply =
    "在 Codex CLI 中 `/compact` 用于压缩上下文。\n\n具体修改已完成。";
  assert.equal(
    stripContextCompactDisclaimers(legitimateTechReply),
    legitimateTechReply,
    "Mid-message technical explanation of /compact must NOT be altered",
  );

  // 3. Turn-1 warm browser session protection + browser anchor baton extraction
  const browserTurn1 = shouldTriggerRollover(
    { segmentId: "seg_001", index: 1, messageCount: 2, estimatedTokens: 78_000, startedAt: "" },
    config,
    true,
    { toolCount: 42 },
  );
  assert.equal(
    browserTurn1.trigger,
    false,
    "42-tool browser Turn 1 at 78k must keep warm CLI session instead of premature rollover",
  );

  const extremeBurstTurn1 = shouldTriggerRollover(
    { segmentId: "seg_001", index: 1, messageCount: 2, estimatedTokens: 96_000, startedAt: "" },
    config,
    true,
    { toolCount: 65 },
  );
  assert.equal(extremeBurstTurn1.trigger, true, "Extreme 65-tool 96k Turn 1 should isolate cleanly");

  const browserRoom = kernel2.createRoom({ name: "浏览器锚点房", icon: "🌐" });
  kernel2.preTurn(browserRoom.id, "帮我登录后台检查数据");
  kernel2.postTurn(
    browserRoom.id,
    "已在 browser=work-chrome 中打开 https://studio.example.com/analytics 并核验数据。",
    {
      isTaskBoundary: true,
      toolCalls: [
        {
          name: "agentlimb:tabs_context",
          status: "allowed",
          summary: "browser=work-chrome active tab https://studio.example.com/analytics",
        },
        {
          name: "agentlimb:navigate",
          status: "allowed",
          summary: "url=https://studio.example.com/reports",
        },
      ],
    },
  );
  const summarySvc = new ConversationSummaryService();
  const baton = summarySvc.buildStructuredRolloverBaton(kernel2, browserRoom.id, "seg_001") || "";
  assert.ok(baton.includes("profile=work-chrome"), `Baton should preserve browser profile anchor: ${baton}`);
  assert.ok(
    baton.includes("https://studio.example.com/analytics") &&
      baton.includes("https://studio.example.com/reports"),
    `Baton should preserve browser URLs: ${baton}`,
  );

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

async function runLiveServerSubprocessCheck(prototypeRoot: string): Promise<void> {
  const serverBundle = path.join(prototypeRoot, "packages/server/dist/server.mjs");
  if (!fs.existsSync(serverBundle)) {
    throw new Error(`Missing compiled server bundle at ${serverBundle}`);
  }
  const liveDataDir = makeTempDir("tedcub-live-e2e-");
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let child: ChildProcess | null = null;

  try {
    // Seed a temp dataDir with a simulated unclosed 1v1 inflight turn before server boot
    const seedKernel = new SopKernel({
      dataDir: liveDataDir,
      rolloverSoftTokenLimit: 60_000,
      rolloverWindowTurns: 6,
    });
    const seedPersona = seedKernel.createPersona({
      name: "实盘测试搭档",
      role: "全栈验收",
      bio: "live e2e",
      avatar: "pixel:live",
      systemPrompt: "测试用搭档",
    });
    const seedRoom = seedKernel.openDirectChatForPersona(seedPersona.id).room;
    seedKernel.preTurn(seedRoom.id, "请继续执行全栈巡检");
    seedKernel.upsertInflightTurn({
      roomId: seedRoom.id,
      runId: "run_live_crash_1",
      segmentId: seedRoom.activeSegmentId,
      userText: "请继续执行全栈巡检",
      partialText: "已完成第一步静态检查，正准备第二步验证。",
      steps: [
        { id: "st_1", kind: "tool", title: "静态检查", state: "done", durationMs: 12 },
        { id: "st_2", kind: "thinking", title: "生成第二步计划", state: "active" },
      ],
      status: "running",
      startedAt: Date.now() - 3000,
      updatedAt: Date.now() - 1000,
    });

    fs.writeFileSync(
      path.join(liveDataDir, "tedcub-llm-config.json"),
      JSON.stringify({ mode: "demo", model: "demo", modules: {} }),
      "utf8",
    );

    child = spawn(process.execPath, [serverBundle], {
      cwd: prototypeRoot,
      env: {
        ...process.env,
        PORT: String(port),
        TEDCUB_HOST: "127.0.0.1",
        TEDCUB_DATA_DIR: liveDataDir,
        LLM_MODE: "demo",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    await waitForHealth(baseUrl, 12_000);

    // 1) Built web-chat HTML must serve cleanly
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200, "Built web-chat index.html must return 200");
    const html = await htmlRes.text();
    assert.ok(html.includes("<div id=\"root\""), "index.html must mount React root");

    // 2) Boot reconciliation must have already healed the unclosed inflight turn over HTTP
    const msgRes = await fetch(`${baseUrl}/api/rooms/${seedRoom.id}/messages`);
    assert.equal(msgRes.status, 200);
    const msgBody = (await msgRes.json()) as {
      messages: Array<{
        role: string;
        content: string;
        meta?: { aborted?: boolean; interactivePrompt?: { id?: string } };
      }>;
    };
    const recoveredMsg = msgBody.messages[msgBody.messages.length - 1];
    assert.equal(recoveredMsg?.role, "assistant");
    assert.equal(recoveredMsg?.meta?.aborted, true);
    assert.equal(recoveredMsg?.meta?.interactivePrompt?.id, "inflight_resume:run_live_crash_1");
    assert.ok(recoveredMsg?.content.includes("已完成第一步静态检查"));

    // 3) Live SSE turn round-trip over real HTTP endpoint
    const sseRes = await fetch(`${baseUrl}/api/rooms/${seedRoom.id}/messages/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "请从上面的中断断点继续完成剩余部分，无需重复已完成的内容。",
        locale: "zh-CN",
      }),
    });
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.ok(sseText.includes("event: run_started"), "SSE stream must emit run_started");
    assert.ok(sseText.includes("event: done"), "SSE stream must complete with event: done");
    assert.equal(sseText.includes("/compact"), false, "Demo live reply must not mention /compact");
  } finally {
    if (child && !child.killed) {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
    }
    fs.rmSync(liveDataDir, { recursive: true, force: true });
  }
}

  const prototypeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  await runLiveServerSubprocessCheck(prototypeRoot);

  console.log("PASS: verify-resilience-and-switch (inflight_turns crash recovery, anti-/compact filter, warm Turn-1 guard, browser anchor baton, live server.mjs HTTP+SSE E2E)");
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
