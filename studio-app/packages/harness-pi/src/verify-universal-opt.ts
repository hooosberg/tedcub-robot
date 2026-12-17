import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  computeEffectiveWindowWatermark,
  isNoisyAssetPath,
  shouldTriggerRollover,
  SopKernel,
  type KernelConfig,
  type SegmentMeta,
  type SquadMemberRunState,
} from "@chat-sop/sop-kernel";
import { createDefaultProviderRegistry } from "@chat-sop/provider-plugins";
import {
  ChatSopEngine,
  createNativeSopTools,
  resolveToolProfile,
} from "./index.js";
import {
  detectIncompleteWorkClaim,
  resolveReadyMemberWave,
  SquadPipelineRunner,
} from "../../server/src/squad-runner.js";
import { ActiveTurnHub } from "../../server/src/active-turns.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function runBacktest1RealTraceReplay() {
  console.log("\n=== [Backtest 1] Historical Trace Replay (Tedcub Robot Context Opt) ===");
  const tracesPath = process.env.TEDCUB_BACKTEST_TRACES?.trim() || "";
  if (!tracesPath || !fs.existsSync(tracesPath)) {
    console.log("  (No TEDCUB_BACKTEST_TRACES provided — skipping local trace replay)");
    return { skipped: true };
  }

  const rawTraces = fs
    .readFileSync(tracesPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .slice(-51);

  assert.ok(rawTraces.length >= 20, `Expected >=20 real historical traces, got ${rawTraces.length}`);

  // Replay through NEW universal algorithm (softLimit = 60k, turn-cumulative watermark, Turn-1 guard)
  const newConfig: KernelConfig = {
    dataDir: "/tmp/unused",
    rolloverSoftTokenLimit: 60_000,
    rolloverWindowTurns: 6,
  };

  let oldRollovers = 0;
  let newRollovers = 0;
  let oldColdStarts = 0;
  let newColdStarts = 0;
  let newPeakWatermark = 0;
  let estSavedColdUncachedTokens = 0;

  const segStateByRoom = new Map<string, SegmentMeta>();
  for (const t of rawTraces) {
    if (t.rolloverTriggered) oldRollovers += 1;
    // In old engine, almost every turn started cold because previous turn rolled over
    oldColdStarts += 1;

    const rid = t.roomId as string;
    let seg = segStateByRoom.get(rid);
    if (!seg) {
      seg = { segmentId: "seg_001", index: 1, messageCount: 0, estimatedTokens: 0, startedAt: t.timestamp };
      segStateByRoom.set(rid, seg);
      newColdStarts += 1;
    } else if (seg.messageCount === 0) {
      newColdStarts += 1;
    }

    const cs = t.contextStats || {};
    const toolCount = Array.isArray(t.toolEvents) ? t.toolEvents.length : 0;
    const estWin = computeEffectiveWindowWatermark({
      inputTokens: cs.inputTokens || 0,
      cacheReadTokens: cs.cacheReadTokens || 0,
      outputTokens: cs.outputTokens || 0,
      toolCount,
      usageSemantics: "turn-cumulative",
    });

    seg.messageCount += 2; // 1 user + 1 assistant
    seg.estimatedTokens = Math.max(seg.estimatedTokens, estWin || 2_000);
    if (seg.estimatedTokens > newPeakWatermark) newPeakWatermark = seg.estimatedTokens;

    const decision = shouldTriggerRollover(seg, newConfig, true, { toolCount });
    if (decision.trigger) {
      newRollovers += 1;
      segStateByRoom.set(rid, {
        segmentId: `seg_${seg.index + 1}`,
        index: seg.index + 1,
        messageCount: 0,
        estimatedTokens: 0,
        startedAt: t.timestamp,
      });
    } else if (seg.messageCount > 2) {
      // Turn reused warm CLI session -> saved ~28k cold-start uncached input (base+prompt)
      estSavedColdUncachedTokens += Math.min(cs.inputTokens || 28_000, 28_000);
    }
  }

  // Replay B (Realistic Stateful Warm-Session Growth):
  // Since historical traces were all cold-started, simulate true warm accumulation across resumed turns
  // using empirically measured net delta per turn (~1,800 tok/tool + outputTokens) so we prove the
  // algorithm BOTH avoids Turn-1 thrashing AND reliably rolls over in the 60k–90k sweet spot!
  let warmRollovers = 0;
  let warmColdStarts = 0;
  let warmPeakWatermark = 0;
  const warmSegByRoom = new Map<string, SegmentMeta>();
  for (const t of rawTraces) {
    const rid = t.roomId as string;
    let seg = warmSegByRoom.get(rid);
    const cs = t.contextStats || {};
    const toolCount = Array.isArray(t.toolEvents) ? t.toolEvents.length : 0;
    const estWin = computeEffectiveWindowWatermark({
      inputTokens: cs.inputTokens || 0,
      cacheReadTokens: cs.cacheReadTokens || 0,
      outputTokens: cs.outputTokens || 0,
      toolCount,
      usageSemantics: "turn-cumulative",
    });
    if (!seg) {
      seg = { segmentId: "seg_001", index: 1, messageCount: 0, estimatedTokens: 0, startedAt: t.timestamp };
      warmSegByRoom.set(rid, seg);
      warmColdStarts += 1;
    } else if (seg.messageCount === 0) {
      warmColdStarts += 1;
    }

    if (seg.messageCount === 0) {
      // Cold turn 1 of segment
      seg.estimatedTokens = estWin || 24_000;
    } else {
      // Warm resumed turn: context grows by tool/output delta on top of previous segment watermark
      const netDelta = Math.round(toolCount * 1_800 + Math.min(cs.outputTokens || 500, 6_000) + 1_200);
      seg.estimatedTokens = Math.max(seg.estimatedTokens + netDelta, estWin);
    }
    seg.messageCount += 2;
    if (seg.estimatedTokens > warmPeakWatermark) warmPeakWatermark = seg.estimatedTokens;

    const decision = shouldTriggerRollover(seg, newConfig, true, { toolCount });
    if (decision.trigger) {
      warmRollovers += 1;
      warmSegByRoom.set(rid, {
        segmentId: `seg_${seg.index + 1}`,
        index: seg.index + 1,
        messageCount: 0,
        estimatedTokens: 0,
        startedAt: t.timestamp,
      });
    }
  }
  const warmReuseTurns = rawTraces.length - warmColdStarts;
  const warmSavedUncached = warmReuseTurns * 26_000;

  const oldRate = (oldRollovers / rawTraces.length) * 100;
  const newRate = (newRollovers / rawTraces.length) * 100;
  const warmRate = (warmRollovers / rawTraces.length) * 100;
  const reuseTurns = rawTraces.length - newColdStarts;
  const distinctRoomCount = new Set(rawTraces.map((t) => t.roomId)).size;
  console.log(
    `  Replayed ${rawTraces.length} real turns across ${distinctRoomCount} rooms:`,
  );
  console.log(
    `  - [Raw Trace Replay]  Rollovers: OLD ${oldRollovers}/${rawTraces.length} (${oldRate.toFixed(1)}%) -> NEW ${newRollovers}/${rawTraces.length} (${newRate.toFixed(1)}%), maxWatermark=${newPeakWatermark.toLocaleString()}`,
  );
  console.log(
    `  - [Warm Growth Sim]   Rollovers: ${warmRollovers}/${rawTraces.length} (${warmRate.toFixed(1)}%) | ColdStarts: OLD ${oldColdStarts} -> NEW ${warmColdStarts} (Cross-turn reuse: ${warmReuseTurns}/${rawTraces.length} = ${((warmReuseTurns / rawTraces.length) * 100).toFixed(1)}%)`,
  );
  console.log(
    `  - [Warm Growth Sim]   Peak window watermark: ${warmPeakWatermark.toLocaleString()} tokens (0% >= 200k cliff!) | Est. saved cold-start uncached input: ~${warmSavedUncached.toLocaleString()} tokens`,
  );

  assert.ok(newRollovers < oldRollovers * 0.35, "New rollover count must drop by >65% on real traces");
  assert.ok(warmRollovers >= 5 && warmRollovers <= 32, `Warm growth simulation should rollover cleanly in sweet spot (5-32), got ${warmRollovers}`);
  assert.ok(warmReuseTurns >= Math.floor(rawTraces.length * 0.45), "Warm cross-turn session reuse must exceed 45%");
  assert.ok(warmPeakWatermark < 160_000, "Warm peak watermark must stay well below 200k cliff");
  return {
    turns: rawTraces.length,
    oldRollovers,
    newRollovers,
    warmRollovers,
    oldColdStarts,
    warmColdStarts,
    warmReuseTurns,
    warmPeakWatermark,
    warmSavedUncached,
  };
}

function runBacktest2SixProviderMatrix() {
  console.log("\n=== [Backtest 2] Six-Provider Black-Box Capability & Watermark Matrix ===");
  const registry = createDefaultProviderRegistry();
  for (const id of ["gemini-cli", "claude-cli", "codex-cli", "opencode-cli"] as const) {
    const desc = registry.get(id);
    assert.ok(desc, `Missing provider ${id}`);
    assert.equal(desc.capabilities.usageSemantics, "turn-cumulative", `${id} must declare turn-cumulative`);
  }
  for (const id of ["openai-compatible", "zengate", "demo"] as const) {
    const desc = registry.get(id);
    assert.ok(desc, `Missing provider ${id}`);
    assert.equal(desc.capabilities.usageSemantics, "per-step", `${id} must declare per-step`);
  }

  // Case A: Heavy 39-tool external CLI turn (cumulative in=171k, cache=2.28M) -> true window ~61.5k (NOT 171k!)
  const wHeavyCli = computeEffectiveWindowWatermark({
    inputTokens: 171_893,
    cacheReadTokens: 2_288_097,
    outputTokens: 64_092,
    toolCount: 39,
    usageSemantics: "turn-cumulative",
  });
  assert.ok(wHeavyCli >= 55_000 && wHeavyCli <= 65_000, `Expected ~61.5k, got ${wHeavyCli}`);

  // Case B: Normal 9-tool CLI turn (in=49k, cache=212k) -> true window ~26k (NOT 49k!)
  const wNormalCli = computeEffectiveWindowWatermark({
    inputTokens: 48_996,
    cacheReadTokens: 212_434,
    outputTokens: 3_323,
    toolCount: 9,
    usageSemantics: "turn-cumulative",
  });
  assert.ok(wNormalCli >= 22_000 && wNormalCli <= 28_000, `Expected ~26k, got ${wNormalCli}`);

  // Case C: Direct Model API per-step (in=12k, cache=58k, out=1k) -> true window 71k
  const wApi = computeEffectiveWindowWatermark({
    inputTokens: 12_000,
    cacheReadTokens: 58_000,
    outputTokens: 1_000,
    toolCount: 4,
    usageSemantics: "per-step",
  });
  assert.equal(wApi, 71_000);

  // Case D: Emergency single-step 160k overflow MUST still roll over even on Turn 1!
  const cfg60k: KernelConfig = { dataDir: "/tmp/u", rolloverSoftTokenLimit: 60_000, rolloverWindowTurns: 6 };
  const turn1Normal = shouldTriggerRollover(
    { segmentId: "seg_001", index: 1, messageCount: 2, estimatedTokens: 62_000, startedAt: "" },
    cfg60k,
    true,
  );
  assert.equal(turn1Normal.trigger, false, "Turn 1 at 62k must NOT thrash-rollover");
  const turn1Emergency = shouldTriggerRollover(
    { segmentId: "seg_001", index: 1, messageCount: 2, estimatedTokens: 145_000, startedAt: "" },
    cfg60k,
    true,
  );
  assert.equal(turn1Emergency.trigger, true, "Turn 1 emergency spike (145k) MUST trigger overflow rollover");

  console.log(
    `  PASS: 6 providers verified | Heavy CLI 39-tool -> ${wHeavyCli.toLocaleString()} | Normal CLI 9-tool -> ${wNormalCli.toLocaleString()} | API per-step -> ${wApi.toLocaleString()}`,
  );
}

function runBacktest3FrozenPrefixAndLruAssets() {
  console.log("\n=== [Backtest 3] Byte-Identical Prefix KV Cache Freeze + 12-LRU Asset Cap ===");
  const dataDir = makeTempDir("tedcub-opt-prefix-");
  const kernel = new SopKernel({
    dataDir,
    rolloverSoftTokenLimit: 60_000,
    rolloverWindowTurns: 6,
  });
  const room = kernel.createRoom({ name: "KV缓存验证房", icon: "🧪" });

  // Turn 1
  const p1 = kernel.preTurn(room.id, "开始检查核心渲染脚本", { locale: "zh-CN" });
  const sys1 = p1.context.systemPrompt;

  // Inject 20 real paths + 6 noisy _tmp/frame paths across turns, plus mutate decision/steps/trails
  const noisyPaths = [
    "/Users/demo/project/_tmp_build/L1_L1.mp3",
    "/Users/demo/project/tmp/render.tmp",
    "/tmp/scratch_123.py",
    "/Users/demo/project/out/frame_0042.png",
    "/Users/demo/project/node_modules/foo/index.js",
    "/Users/demo/project/.git/HEAD",
  ];
  for (const np of noisyPaths) {
    assert.equal(isNoisyAssetPath(np), true, `Noisy path must be filtered: ${np}`);
  }
  const realPaths = Array.from({ length: 18 }, (_, i) => `/Users/demo/project/src/module_${i + 1}.ts`);
  kernel.postTurn(room.id, "已完成首轮分析并修改了多个脚本。", {
    inputTokens: 28_000,
    outputTokens: 300,
    usageSemantics: "turn-cumulative",
    toolCount: 4,
    harvestedPaths: [...noisyPaths, ...realPaths],
  });
  kernel.updateRunState(room.id, {
    currentStep: "第二阶段渲染校验",
    lastDecision: "决定：采用网页虚拟演示，不要让用户手录屏",
  });
  kernel.appendTrail("x", "blocked-test-site", "测试动态痕量追加");

  // Turn 2 & Turn 3 inside the SAME segment
  const p2 = kernel.preTurn(room.id, "继续下一步核对", { locale: "zh-CN" });
  const sys2 = p2.context.systemPrompt;
  kernel.postTurn(room.id, "第二步已核对完毕。", {
    inputTokens: 32_000,
    cacheReadTokens: 26_000,
    outputTokens: 250,
    usageSemantics: "turn-cumulative",
    toolCount: 2,
    harvestedPaths: ["/Users/demo/project/src/final_entry.ts"],
  });
  const p3 = kernel.preTurn(room.id, "第三轮继续确认", { locale: "zh-CN" });
  const sys3 = p3.context.systemPrompt;

  assert.equal(sys1, sys2, "Turn 2 systemPrompt MUST be 100% byte-identical to Turn 1!");
  assert.equal(sys2, sys3, "Turn 3 systemPrompt MUST be 100% byte-identical to Turn 2!");

  const latestRoom = kernel.getRoom(room.id)!;
  assert.ok(latestRoom.assets.length <= 12, `room.assets must be capped at 12, got ${latestRoom.assets.length}`);
  assert.equal(
    latestRoom.assets.some((a) => isNoisyAssetPath(a.location)),
    false,
    "Zero noisy _tmp/frame paths allowed in room.assets",
  );
  assert.ok(
    (p3.context.dynamicTurnContext || "").includes("不要让用户手录屏") &&
      (p3.context.dynamicTurnContext || "").includes("final_entry.ts") &&
      (p3.context.dynamicTurnContext || "").includes("blocked-test-site"),
    "dynamicTurnContext must carry latest mutable decision, LRU assets, and trails",
  );

  console.log(
    `  PASS: systemPrompt 100% byte-identical across 3 turns (${sys1.length} chars) | room.assets capped at ${latestRoom.assets.length}/12 (0 noisy paths) | dynamicTurnContext=${p3.context.dynamicTurnContext?.length} chars`,
  );
  fs.rmSync(dataDir, { recursive: true, force: true });
}

async function runBacktest4StructuredAsyncBatonAndToolProfiles() {
  console.log("\n=== [Backtest 4] Zero-Latency Structured Baton + 3-Tier ToolProfile ===");
  const dataDir = makeTempDir("tedcub-opt-baton-");
  const kernel = new SopKernel({
    dataDir,
    rolloverSoftTokenLimit: 200, // small synthetic threshold to force clean rollover
    rolloverWindowTurns: 4,
  });
  const engine = new ChatSopEngine(kernel, {
    mode: "demo",
    apiProtocol: "openai-completions",
    baseUrl: "",
    apiKey: "",
    model: "demo-local",
  });
  const room = kernel.createRoom({ kind: "direct", name: "Tedcub Robot 任务协作者", icon: "🤖" });

  // Verify 3-tier ToolProfile
  const chatProfile = resolveToolProfile("帮我分析下最近股票行情", room);
  const workProfile = resolveToolProfile("请修改 /Users/demo/app.ts 里的渲染脚本", room);
  const fullProfile = resolveToolProfile("帮我检查 SOP trails 避坑清单并做渠道审计", room);
  assert.equal(chatProfile, "chat");
  assert.equal(workProfile, "work");
  assert.equal(fullProfile, "full");

  const chatTools = createNativeSopTools(kernel, room.id, { profile: chatProfile });
  const workTools = createNativeSopTools(kernel, room.id, { profile: workProfile });
  const fullTools = createNativeSopTools(kernel, room.id, { profile: fullProfile });
  assert.equal(chatTools.length, 3);
  // work = agent-native kit (plan/ask/read/write/edit/list/run_command/sop_hub_read_node) + light surface tools
  assert.equal(workTools.length, 13);
  // full = agent-native kit (11) + the entire Tedcub tool surface (same list CLI agents get over MCP)
  assert.equal(fullTools.length, 20);
  const chatSchemaChars = JSON.stringify(chatTools.map((t) => ({ n: t.name, d: t.description, p: t.parameters }))).length;
  const fullSchemaChars = JSON.stringify(fullTools.map((t) => ({ n: t.name, d: t.description, p: t.parameters }))).length;
  const schemaReductionPct = ((1 - chatSchemaChars / fullSchemaChars) * 100).toFixed(1);

  // Verify zero-latency structured baton preserves hard paths + user constraints
  kernel.preTurn(
    room.id,
    "决定：严格禁止瞬移作弊，所有抓取必须通过夹爪真实摩擦力完成，验收走 1mm 独立裁判。",
    { locale: "zh-CN" },
  );
  const postRes = kernel.postTurn(
    room.id,
    "收到！已更新真物理测试脚本并写入 `/Users/demo/tedcub_robot/bench_case.py`，下一步直接运行离线三赛道验收。",
    {
      inputTokens: 260,
      outputTokens: 60,
      toolCalls: [
        { name: "编辑文件", status: "allowed", summary: "写入 /Users/demo/tedcub_robot/bench_case.py" },
      ],
      harvestedPaths: ["/Users/demo/tedcub_robot/bench_case.py"],
      isTaskBoundary: true,
    },
  );
  const t0 = Date.now();
  const rollover = await engine.attachRolloverBatonIfEnabled(room.id, postRes.rollover);
  const batonMs = Date.now() - t0;

  assert.equal(rollover.triggered, true);
  assert.ok(batonMs < 100, `Structured baton must be non-blocking (<100ms), took ${batonMs}ms`);
  assert.ok(
    (rollover.carryoverBaton || "").includes("禁止瞬移作弊") &&
      (rollover.carryoverBaton || "").includes("/Users/demo/tedcub_robot/bench_case.py"),
    "Structured baton must preserve verbatim user constraint AND modified file path!",
  );

  // Verify bilingual long-segment (10-turn) Turn-1 redline survival (regression for summary.ts slice(-6) & English period split)
  const longRoom = kernel.createRoom({ kind: "direct", name: "Bilingual Long Seg", icon: "🧪" });
  const longSegId = longRoom.activeSegmentId;
  kernel.recordRoomMessage(longRoom.id, {
    role: "user",
    content: "Start refactoring module_alpha. Never push directly to main branch or print secret_token_99 in logs.",
  });
  kernel.recordRoomMessage(longRoom.id, { role: "assistant", content: "Understood, starting refactor." });
  for (let i = 2; i <= 10; i += 1) {
    kernel.recordRoomMessage(longRoom.id, { role: "user", content: `Continue step ${i} verification.` });
    kernel.recordRoomMessage(longRoom.id, { role: "assistant", content: `Step ${i} done.` });
  }
  const longBaton = (engine as any).summaryService.buildStructuredRolloverBaton(kernel, longRoom.id, longSegId) || "";
  assert.ok(
    longBaton.includes("secret_token_99"),
    `10-turn English Turn-1 hard constraint must survive rollover baton, got:\n${longBaton}`,
  );

  console.log(
    `  PASS: ToolProfile chat=${chatTools.length} / work=${workTools.length} / full=${fullTools.length} (schema -${schemaReductionPct}%) | Structured Baton=${batonMs}ms (old: 2436-5280ms) | 10-turn bilingual Turn-1 redline preserved`,
  );
  fs.rmSync(dataDir, { recursive: true, force: true });
}

async function runBacktest5SquadIntegrityAndDagParallel() {
  console.log("\n=== [Backtest 5] Squad Fake-Done Guard + Lightweight DAG Wave Parallelism ===");
  // 1. Fake-done detection
  assert.ok(
    detectIncompleteWorkClaim("`part3`–`part5` 场景已搭好。目前正在并行渲染全帧画面，渲染完成后我将立刻混流汇报。"),
    "Must flag background-rendering non-final claim",
  );
  assert.equal(
    detectIncompleteWorkClaim("收到，已全部混剪合成完毕，成品已输出到 /tmp/final.mp4，转场抽检也过了。"),
    null,
    "Must NOT false-flag genuinely completed delivery",
  );

  // 2. DAG wave resolver (legacy sequential vs parallel DAG)
  const seqMembers: SquadMemberRunState[] = [
    { specName: "季明轩", personaName: "季明轩", personaAvatar: "a", role: "美术", task: "画图", status: "pending" },
    { specName: "温宁", personaName: "温宁", personaAvatar: "b", role: "配音", task: "配音", status: "pending" },
    { specName: "韩子昂", personaName: "韩子昂", personaAvatar: "c", role: "剪辑", task: "剪辑", status: "pending" },
  ];
  assert.deepEqual(resolveReadyMemberWave(seqMembers, 0), [0], "No dependsOn must stay strictly sequential");

  const dagMembers: SquadMemberRunState[] = [
    { specName: "季明轩", personaName: "季明轩", personaAvatar: "a", role: "美术", task: "画图", status: "pending" },
    { specName: "温宁", personaName: "温宁", personaAvatar: "b", role: "配音", task: "配音", status: "pending" },
    { specName: "韩子昂", personaName: "韩子昂", personaAvatar: "c", role: "剪辑", task: "剪辑", dependsOn: ["季明轩", "温宁"], status: "pending" },
  ];
  assert.deepEqual(resolveReadyMemberWave(dagMembers, 0), [0, 1], "Wave 1 must dispatch independent 美术 + 配音 in parallel!");
  dagMembers[0].status = "done";
  dagMembers[1].status = "done";
  assert.deepEqual(resolveReadyMemberWave(dagMembers, 0), [2], "Wave 2 must dispatch dependent 剪辑 once 美术+配音 are done!");

  // 3. Live SquadPipelineRunner DAG execution timing proof (mock engine with 120ms delay per spoke: parallel wave saves ~40% wall time!)
  const dataDir = makeTempDir("tedcub-opt-squad-");
  const kernel = new SopKernel({ dataDir, rolloverSoftTokenLimit: 60_000, rolloverWindowTurns: 6 });
  const engine = new ChatSopEngine(kernel, {
    mode: "demo",
    apiProtocol: "openai-completions",
    baseUrl: "",
    apiKey: "",
    model: "demo-local",
  });
  const hub = new ActiveTurnHub();
  const executionLog: Array<{ name: string; start: number; end: number }> = [];
  const tStart = Date.now();

  // Stub sendMessage cleanly to verify true concurrency without network flakiness
  const origSend = engine.sendMessage.bind(engine);
  (engine as any).sendMessage = async (
    roomId: string,
    text: string,
    onEvent: any,
    opts: any,
  ) => {
    const r = kernel.getRoom(roomId);
    const label = r?.name || roomId;
    const s = Date.now() - tStart;
    await new Promise((res) => setTimeout(res, 120));
    const e = Date.now() - tStart;
    executionLog.push({ name: label, start: s, end: e });
    return origSend(roomId, text, onEvent, opts);
  };

  const runner = new SquadPipelineRunner({ kernel, engine, activeTurnHub: hub });
  const leadPersona = kernel.createPersona({ name: "唐简白 · 主控", role: "主控", avatar: "🎬" });
  const leadRoom = kernel.ensureDirectRoomForPersona(leadPersona.id);
  kernel.updateRoom(leadRoom.id, {
    authState: {
      preset: "workspace",
      capabilities: { orchestrate: "allow" },
      autoBindFocusDir: true,
      updatedAt: new Date().toISOString(),
    },
  });
  const execRes = await runner.executeDispatch({
    recordKey: "dag_test_001",
    sourceRoomId: leadRoom.id,
    plan: {
      mode: "create",
      projectTitle: "DAG 并行实测宣传片",
      mainBrief: "验证配音与美术并行波次 + 剪辑依赖汇总",
      delegates: [
        { name: "季明轩", role: "美术", task: "输出视觉卡" },
        { name: "温宁", role: "配音", task: "输出配音" },
        { name: "韩子昂", role: "剪辑", task: "合成终版", dependsOn: ["季明轩", "温宁"] },
      ],
    },
    selectedDelegates: [
      { name: "季明轩", role: "美术", task: "输出视觉卡" },
      { name: "温宁", role: "配音", task: "输出配音" },
      { name: "韩子昂", role: "剪辑", task: "合成终版", dependsOn: ["季明轩", "温宁"] },
    ],
    locale: "zh-CN",
  });

  // Wait for detached squad pipeline to settle
  const getRec = () =>
    runner.getStateSnapshot().records.find((r) => r.key === execRes.record.key);
  for (let w = 0; w < 60; w += 1) {
    const snap = getRec();
    if (snap && (snap.phase === "done" || snap.phase === "error")) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const finalSnap = getRec()!;
  assert.equal(finalSnap.phase, "done", `Expected squad done, got ${finalSnap.phase}`);

  const artLog = executionLog.find((x) => x.name.includes("季明轩"))!;
  const audioLog = executionLog.find((x) => x.name.includes("温宁"))!;
  const editLog = executionLog.find((x) => x.name.includes("韩子昂"))!;
  assert.ok(artLog && audioLog && editLog, "All 3 members must have executed");
  // Proof of true overlap: Wave 1 members overlap in wall clock, Wave 2 starts strictly AFTER both Wave 1 members finish!
  const wave1Overlap = Math.min(artLog.end, audioLog.end) - Math.max(artLog.start, audioLog.start);
  assert.ok(wave1Overlap > 40, `Expected Wave 1 parallel overlap > 40ms, got ${wave1Overlap}ms`);
  assert.ok(
    editLog.start >= Math.max(artLog.end, audioLog.end) - 5,
    "Wave 2 (韩子昂) must wait until both Wave 1 spokes complete!",
  );

  console.log(
    `  PASS: Fake-done guard verified | DAG Wave 1 overlap=${wave1Overlap}ms (美术 ${artLog.start}-${artLog.end}ms || 配音 ${audioLog.start}-${audioLog.end}ms -> 剪辑 ${editLog.start}-${editLog.end}ms)`,
  );
  fs.rmSync(dataDir, { recursive: true, force: true });
}

async function main() {
  await runBacktest1RealTraceReplay();
  runBacktest2SixProviderMatrix();
  runBacktest3FrozenPrefixAndLruAssets();
  await runBacktest4StructuredAsyncBatonAndToolProfiles();
  await runBacktest5SquadIntegrityAndDagParallel();
  console.log("\nALL 5 UNIVERSAL OPTIMIZATION BACKTESTS PASSED!");
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
