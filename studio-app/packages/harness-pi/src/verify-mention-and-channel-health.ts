import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { SopKernel, type Persona, type VirtualRoom } from "@chat-sop/sop-kernel";
import {
  ChannelHealthMonitor,
  classifyTurnFailure,
  type ChannelProbeResult,
} from "./channel-health.js";
import { disposeAgyAcpDaemons } from "./agy-acp-client.js";
import { ChatSopEngine, type StreamTurnEvent } from "./engine.js";
import { personaMentionContextPlugin } from "./context-plugins/persona-mention-context-plugin.js";
import { ConversationSummaryService } from "./summary.js";
import { personaMentionPlugin } from "../../web-chat/src/composer/plugins/persona-mention-plugin.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRoomAndPersona(opts: {
  id: string;
  name: string;
  role?: string;
  bio?: string;
  pinned?: boolean;
  pinnedAt?: string;
  updatedAt: string;
  sopStatus?: "idle" | "running" | "done";
  kind?: "direct" | "group";
  parentGroupId?: string;
  userInitiatedDirect?: boolean;
  latestTopicSummary?: string;
}): VirtualRoom {
  const now = opts.updatedAt;
  const persona: Persona = {
    id: `persona_${opts.id}`,
    name: opts.name,
    avatar: "🤖",
    accentColor: "sky",
    role: opts.role || "协作者",
    bio: opts.bio || "",
    systemPrompt: "协作者",
    profileInitialized: true,
    createdAt: now,
    updatedAt: now,
  };
  return {
    id: `room_${opts.id}`,
    name: opts.name,
    kind: opts.kind || "direct",
    icon: opts.kind === "group" ? "👥" : "💬",
    description: "",
    personas: [persona],
    activePersonaId: persona.id,
    primaryPersonaId: persona.id,
    activeSegmentId: "seg_001",
    segments: [],
    runState: {
      activeSopName: "",
      goal: "",
      status: opts.sopStatus || "idle",
      currentStep: "Ready",
      steps: [],
      lastDecision: "",
      updatedAt: now,
    },
    assets: [],
    pinned: opts.pinned,
    pinnedAt: opts.pinnedAt,
    parentGroupId: opts.parentGroupId,
    userInitiatedDirect: opts.userInitiatedDirect,
    latestTopicSummary: opts.latestTopicSummary,
    createdAt: now,
    updatedAt: now,
  };
}

function testPersonaMentionIncludesPinnedAndAllVisible() {
  console.log("\n=== [Test 1] @ Mention List Always Includes Pinned & Full Scrollable Roster ===");
  const rooms: VirtualRoom[] = [];
  for (let i = 1; i <= 14; i += 1) {
    rooms.push(
      makeRoomAndPersona({
        id: `recent_${i}`,
        name: `近期搭档${i}`,
        updatedAt: new Date(Date.UTC(2026, 11, 11, 18, 60 - i)).toISOString(),
        sopStatus: i <= 6 ? "running" : "idle",
      }),
    );
  }
  rooms.push(
    makeRoomAndPersona({
      id: "pinned_hunter",
      name: "段斯年 · ai工作猎头",
      role: "海外求职与简历策略",
      bio: "专注海外 AI 岗投递与简历打磨",
      latestTopicSummary: "E2B 投递进度确认",
      pinned: true,
      pinnedAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-09T08:00:00.000Z",
    }),
  );
  rooms.push(
    makeRoomAndPersona({
      id: "pinned_ops",
      name: "周牧野 · 全渠道宣发",
      pinned: true,
      pinnedAt: "2026-12-11T09:00:00.000Z",
      updatedAt: "2026-12-08T08:00:00.000Z",
    }),
  );
  rooms.push(
    makeRoomAndPersona({
      id: "pinned_group",
      name: "Tedcub 宣发战队",
      kind: "group",
      pinned: true,
      pinnedAt: "2026-12-11T07:00:00.000Z",
      updatedAt: "2026-12-07T08:00:00.000Z",
    }),
  );
  rooms.push(
    makeRoomAndPersona({
      id: "ephemeral_sub",
      name: "临时子角色",
      parentGroupId: "room_pinned_group",
      userInitiatedDirect: false,
      updatedAt: "2026-12-11T19:00:00.000Z",
    }),
  );

  const allSuggestions = personaMentionPlugin.getSuggestions("", {
    isGroup: false,
    groupMembers: [],
    rooms,
    runningRoomIds: ["room_recent_3"],
  });

  assert.equal(
    allSuggestions.length,
    17,
    `Expected all 17 visible partners/groups without 12-item cap, got ${allSuggestions.length}`,
  );
  assert.ok(allSuggestions[0].pinned, "Top item must be pinned");
  assert.ok(allSuggestions[1].pinned, "Second item must be pinned");
  assert.ok(allSuggestions[2].pinned, "Third item must be pinned");
  assert.ok(
    allSuggestions.slice(0, 3).some((s) => s.label.includes("段斯年")),
    "Pinned 段斯年 must appear in top pinned group",
  );
  assert.ok(
    allSuggestions.slice(0, 3).some((s) => s.label.includes("Tedcub 宣发战队")),
    "Pinned group must appear in top pinned group",
  );
  assert.equal(allSuggestions[3].label, "近期搭档3");
  assert.equal(allSuggestions[3].badge, "运行中");
  assert.notEqual(allSuggestions[4].badge, "运行中");

  const roleSearch = personaMentionPlugin.getSuggestions("猎头", {
    isGroup: false,
    groupMembers: [],
    rooms,
  });
  assert.equal(roleSearch.length, 1);
  assert.equal(roleSearch[0].label, "段斯年 · ai工作猎头");

  console.log("  PASS: Pinned partners & groups anchored at top, 17/17 visible (no 12-item truncation), live-running accurate.");
}

async function testActiveConnectivityProbingAndFailover() {
  console.log("\n=== [Test 2] 6-Attempt Spaced Connectivity Probing, Fast-Fail Auth, Half-Open Auto-Recovery & Anti-Hijack ===");
  const tmpDir = makeTempDir("tedcub-channel-health-");
  const mockStateFile = path.join(tmpDir, "agy-mode.json");
  const mockAgyBin = path.join(tmpDir, "mock-agy.mjs");

  fs.writeFileSync(
    mockAgyBin,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("mock-agy 1.0.0");
  process.exit(0);
}
if (args[0] === "models") {
  console.log("gemini-4-hydrogen-high");
  process.exit(0);
}
const state = JSON.parse(fs.readFileSync(${JSON.stringify(mockStateFile)}, "utf8"));
const step = state.sequence.shift() || "ok";
fs.writeFileSync(${JSON.stringify(mockStateFile)}, JSON.stringify(state));

if (step === "policy_block") {
  console.log(JSON.stringify({ event: "init", conversation_id: "conv_policy_1" }));
  console.log(JSON.stringify({ event: "error", message: "操作「调用 MCP 工具」未获授权（命中 trails 硬抑制红线 [x] linkedin）。该操作被安全策略直接拦截" }));
  process.exit(1);
}
if (step === "transient_fail") {
  console.log(JSON.stringify({ event: "init", conversation_id: "conv_blip_1" }));
  console.log(JSON.stringify({ event: "error", message: "503 upstream connect error or disconnect/reset before headers" }));
  process.exit(1);
}
console.log(JSON.stringify({ event: "init", conversation_id: "conv_ok_1" }));
console.log(
  JSON.stringify({
    event: "step_update",
    step_update: {
      step_index: 1,
      step_type: "agent_response",
      state: "DONE",
      text_delta: "Google 模型正常作答：" + step,
    },
  }),
);
console.log(
  JSON.stringify({
    event: "result",
    result: {
      conversation_id: "conv_ok_1",
      status: "SUCCESS",
      response: "Google 模型正常作答：" + step,
    },
  }),
);
`,
    { mode: 0o755 },
  );

  // Mock HTTP API server: supports simulating 200, 401, 404, 503 on /v1/models
  let fallbackHits = 0;
  let modelsStatus = 200;
  const server = http.createServer((req, res) => {
    if (req.url === "/v1/models" && req.method === "GET") {
      res.writeHead(modelsStatus, { "content-type": "application/json" });
      res.end(
        modelsStatus === 200
          ? JSON.stringify({ data: [{ id: "fallback-fast" }] })
          : JSON.stringify({ error: `HTTP ${modelsStatus}` }),
      );
      return;
    }
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      fallbackHits += 1;
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        const chunk = {
          id: "chatcmpl_mock",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "fallback-fast",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "保底模型临时接力回复成功" },
              finish_reason: null,
            },
          ],
        };
        const endChunk = {
          id: "chatcmpl_mock",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "fallback-fast",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.write(`data: ${JSON.stringify(endChunk)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

  const prevAgy = process.env.AGY_CLI_BIN;
  process.env.AGY_CLI_BIN = mockAgyBin;

  try {
    // 2.0 Direct HTTP probe status layering (200 ok, 401 hard auth fail, 404 reachable compat, 503 retryable)
    const directMonitor = new ChannelHealthMonitor({
      probeMaxAttempts: 6,
      probeIntervalsMs: [1, 1, 1, 1, 1, 1],
    });
    modelsStatus = 401;
    const p401 = await directMonitor.probeChannel({
      mode: "openai-compatible",
      enabled: true,
      available: true,
      baseUrl,
      apiKey: "bad-key",
    });
    assert.equal(p401.ok, false);
    assert.equal(p401.retryable, false, "401 must be non-retryable fast-fail");
    assert.equal(p401.stage, "auth");

    // Fast-fail verifyReachabilityWithRetries stops immediately at attempt 1 on 401
    const v401 = await directMonitor.verifyReachabilityWithRetries({
      mode: "openai-compatible",
      enabled: true,
      available: true,
      baseUrl,
      apiKey: "bad-key",
    });
    assert.equal(v401.hardFailure, true);
    assert.equal(v401.attempts, 1, "Auth 401 must fail fast at attempt 1 instead of burning 6 probes");

    modelsStatus = 503;
    const p503 = await directMonitor.probeChannel({
      mode: "openai-compatible",
      enabled: true,
      available: true,
      baseUrl,
      apiKey: "test-key",
    });
    assert.equal(p503.ok, false);
    assert.equal(p503.retryable, true, "503 must be retryable");

    modelsStatus = 404;
    const p404 = await directMonitor.probeChannel({
      mode: "openai-compatible",
      enabled: true,
      available: true,
      baseUrl,
      apiKey: "test-key",
    });
    assert.equal(p404.ok, true, "Live HTTP server returning 404 on /models stays reachable");
    modelsStatus = 200;

    // Classifier assertions
    assert.equal(
      classifyTurnFailure({ error: "命中 trails 硬抑制红线 [x] linkedin", permissionDenied: true }),
      "policy_denied",
    );
    assert.equal(classifyTurnFailure({ error: "503 upstream timeout" }), "transient_blip");
    assert.equal(classifyTurnFailure({ error: "401 Unauthorized invalid api key" }), "hard_unavailable");

    // Controllable clock + controllable probe sequence for `gemini-cli`
    let virtualNow = Date.now();
    const geminiProbeQueue: Array<Partial<ChannelProbeResult>> = [];
    let geminiProbeCalls = 0;

    const healthMonitor = new ChannelHealthMonitor({
      failureThreshold: 6,
      baseCooldownMs: 120_000,
      halfOpenProbeIntervalMs: 15_000,
      probeMaxAttempts: 6,
      probeIntervalsMs: [5, 5, 5, 5, 5, 5],
      now: () => virtualNow,
      customProbe: async (target) => {
        if (target.mode !== "gemini-cli") return null;
        geminiProbeCalls += 1;
        const next = geminiProbeQueue.shift();
        if (!next) {
          return {
            ok: true,
            reachable: true,
            retryable: false,
            stage: "http_status",
            httpStatus: 200,
            latencyMs: 42,
            detail: "CLI 就绪 · 上游可达 HTTP 200 (42ms)",
            probedAt: new Date(virtualNow).toISOString(),
          };
        }
        return {
          ok: Boolean(next.ok),
          reachable: next.reachable ?? Boolean(next.ok),
          retryable: next.retryable ?? !next.ok,
          stage: next.stage ?? (next.ok ? "http_status" : "dns_tcp_tls"),
          httpStatus: next.httpStatus,
          latencyMs: next.latencyMs ?? 35,
          detail: next.detail,
          error: next.error,
          probedAt: new Date(virtualNow).toISOString(),
        };
      },
    });

    const dataDir = path.join(tmpDir, "data");
    const kernel = new SopKernel({
      dataDir,
      rolloverSoftTokenLimit: 60_000,
      rolloverWindowTurns: 6,
    });
    const engine = new ChatSopEngine(
      kernel,
      { mode: "gemini-cli", model: "gemini-4-hydrogen-high" },
      { channelHealth: healthMonitor, retryBackoffMs: 5 },
    );
    await engine.updateProviderModule("openai-compatible", {
      enabled: true,
      baseUrl,
      apiKey: "test-key",
      defaultModel: "fallback-fast",
      models: ["fallback-fast"],
    });
    await engine.setFallbackModule("openai-compatible");

    const { room } = kernel.createDirectRoomFromPrompt("段斯年 · ai工作猎头", "zh-CN");
    kernel.updateRoom(room.id, {
      preferredLlm: { mode: "gemini-cli", model: "gemini-4-hydrogen-high" },
    });

    // A. Policy block ([x] linkedin) -> NEVER probes, NEVER switches, NEVER penalizes health
    fs.writeFileSync(mockStateFile, JSON.stringify({ sequence: ["policy_block"] }));
    const eventsA: StreamTurnEvent[] = [];
    const probesBeforeA = geminiProbeCalls;
    const resA = await engine.sendMessage(room.id, "帮我继续操作", (e) => eventsA.push(e));
    assert.equal(resA.engineMode, "gemini-cli");
    assert.equal(geminiProbeCalls, probesBeforeA, "Policy block must NEVER run probes");
    assert.equal(eventsA.some((e) => e.type === "llm_switched"), false);
    assert.equal(fallbackHits, 0);
    assert.equal(engine.getChannelHealthSnapshot()["gemini-cli"].consecutiveFailures, 0);

    // B. Short-term upstream jitter: 3 failed probes, 4th probe recovers -> stays on gemini-cli (0 fallback!)
    fs.writeFileSync(mockStateFile, JSON.stringify({ sequence: ["transient_fail", "recovered_on_4th_probe"] }));
    geminiProbeQueue.push(
      { ok: false, error: "503 upstream timeout", retryable: true },
      { ok: false, error: "503 upstream timeout", retryable: true },
      { ok: false, error: "502 bad gateway", retryable: true },
      { ok: true, httpStatus: 200, latencyMs: 68, detail: "CLI 就绪 · 上游可达 HTTP 200 (68ms)" },
    );
    const probesBeforeB = geminiProbeCalls;
    const eventsB: StreamTurnEvent[] = [];
    const resB = await engine.sendMessage(room.id, "你好", (e) => eventsB.push(e));
    assert.equal(resB.engineMode, "gemini-cli");
    assert.ok(resB.assistantMessage.content.includes("Google 模型正常作答：recovered_on_4th_probe"));
    assert.equal(geminiProbeCalls - probesBeforeB, 4, "Should take exactly 4 probes before recovering on same model");
    assert.equal(fallbackHits, 0, "Multi-probe self-recovery MUST NOT switch to fallback!");
    assert.equal(eventsB.some((e) => e.type === "llm_switched"), false);
    assert.equal(engine.getChannelHealthSnapshot()["gemini-cli"].circuitState, "healthy");

    // C. Real outage: ALL 6 spaced connectivity probes fail -> confirmed outage -> temporary fallback ONLY
    fs.writeFileSync(mockStateFile, JSON.stringify({ sequence: ["transient_fail", "should_not_run_during_cooling"] }));
    for (let i = 0; i < 6; i += 1) {
      geminiProbeQueue.push({ ok: false, error: `503 outage #${i + 1}`, retryable: true });
    }
    const probesBeforeC = geminiProbeCalls;
    const eventsC: StreamTurnEvent[] = [];
    const resC = await engine.sendMessage(room.id, "继续帮我查", (e) => eventsC.push(e));
    assert.equal(geminiProbeCalls - probesBeforeC, 6, "Must exhaust all 6 spaced probes before switching");
    assert.equal(fallbackHits, 1);
    assert.ok(resC.assistantMessage.content.includes("保底模型临时接力回复成功"));
    assert.ok(resC.assistantMessage.content.includes("连续 6 次间隔连通性探活均未通畅"));
    assert.ok(
      eventsC.some((e) => e.type === "llm_switched" && e.temporary === true),
      "Confirmed network outage failover must remain temporary=true",
    );
    assert.equal(
      kernel.getRoom(room.id)?.preferredLlm?.mode,
      "gemini-cli",
      "Room preferredLlm MUST stay on gemini-cli!",
    );
    assert.equal(engine.getChannelHealthSnapshot()["gemini-cli"].circuitState, "cooling");

    // D. Within halfOpenProbeIntervalMs (5s < 15s) -> routes directly to fallback without hammering dead upstream
    virtualNow += 5_000;
    const probesBeforeD = geminiProbeCalls;
    const resD = await engine.sendMessage(room.id, "5秒后再试");
    assert.equal(geminiProbeCalls, probesBeforeD, "Within 15s half-open guard, do not re-probe yet");
    assert.equal(fallbackHits, 2);
    assert.ok(resD.assistantMessage.content.includes("保护冷却中"));

    // E. Probe-Driven Half-Open: after 16s (still way inside 120s cooldown!), 1 probe runs:
    //    E1: probe still fails -> stays protected & routes to fallback without wasting user turn on dead CLI
    virtualNow += 16_000;
    geminiProbeQueue.push({ ok: false, error: "503 still down", retryable: true });
    const probesBeforeE1 = geminiProbeCalls;
    const resE1 = await engine.sendMessage(room.id, "21秒时探活仍失败");
    assert.equal(geminiProbeCalls - probesBeforeE1, 1, "Half-open should run exactly 1 lightweight probe");
    assert.equal(fallbackHits, 3);
    assert.equal(engine.getChannelHealthSnapshot()["gemini-cli"].circuitState, "cooling");
    assert.ok(resE1.assistantMessage.content.includes("保护冷却中"));
    // Confirm mock CLI was NOT consumed while still unreachable
    const seqAfterE1 = JSON.parse(fs.readFileSync(mockStateFile, "utf8")).sequence;
    assert.equal(seqAfterE1[0], "should_not_run_during_cooling");

    //    E2: another 16s later (total 37s << 120s cooldown!), upstream comes back -> 1 half-open probe succeeds
    //        -> IMMEDIATELY closes circuit early and answers on user's original gemini-cli!
    virtualNow += 16_000;
    fs.writeFileSync(mockStateFile, JSON.stringify({ sequence: ["early_half_open_recovery"] }));
    geminiProbeQueue.push({ ok: true, httpStatus: 200, latencyMs: 55, detail: "CLI 就绪 · 上游可达 HTTP 200 (55ms)" });
    const probesBeforeE2 = geminiProbeCalls;
    const resE2 = await engine.sendMessage(room.id, "37秒时探活恢复");
    assert.equal(geminiProbeCalls - probesBeforeE2, 1, "Half-open recovery should run 1 probe");
    assert.equal(resE2.engineMode, "gemini-cli", "Healthy half-open probe must immediately restore primary model!");
    assert.ok(resE2.assistantMessage.content.includes("Google 模型正常作答：early_half_open_recovery"));
    assert.equal(fallbackHits, 3, "Recovered primary must not hit fallback");
    assert.equal(engine.getChannelHealthSnapshot()["gemini-cli"].circuitState, "healthy");

    // F. Full channel evaluation returns real probe telemetry
    const evalRes = await engine.evaluateAllChannels({ timeoutMs: 2_000 });
    const agyHealth = evalRes.channels.find((c) => c.mode === "gemini-cli");
    const apiHealth = evalRes.channels.find((c) => c.mode === "openai-compatible");
    assert.ok(agyHealth?.lastProbe?.ok);
    assert.ok(apiHealth?.lastProbe?.ok);
    assert.ok((apiHealth?.fluencyScore ?? 0) >= 90);

    // G. Dormant standby Ollama on an unused localhost port reports standby healthy instead of flaky 75分
    const standbyMonitor = new ChannelHealthMonitor({ probeTimeoutMs: 1_000 });
    const standbyProbe = await standbyMonitor.probeChannel({
      mode: "ollama",
      enabled: false,
      available: true,
      baseUrl: "http://127.0.0.1:65432/v1",
      dormantStandby: true,
    });
    assert.equal(standbyProbe.ok, true, "Dormant Ollama ECONNREFUSED with models ready must resolve as standby ok");
    assert.equal(standbyProbe.standby, true);
    const standbyStatus = standbyMonitor.getStatus("ollama", true);
    assert.equal(standbyStatus.circuitState, "healthy");
    assert.equal(standbyStatus.fluencyScore, 100);
    assert.equal(standbyStatus.statusLabelZh, "休眠待命 · 0功耗");

    // H. Pinned ephemeral squad sub-room parity between frontend @ list and backend personaMentionContextPlugin
    const summarySvc = new ConversationSummaryService();
    const subPersona = kernel.createPersona({
      name: "置顶临时子角色",
      avatar: "🤖",
      role: "测试子角色",
      bio: "",
      systemPrompt: "测试子角色",
      profileInitialized: true,
    });
    const grp = kernel.createRoom({ name: "临时测试战队", kind: "group", personas: [subPersona] });
    const pinnedSub = kernel.ensureDirectRoomForPersona(subPersona.id, grp.id);
    assert.equal(pinnedSub.parentGroupId, grp.id);
    assert.ok(!pinnedSub.userInitiatedDirect);
    kernel.updateRoom(pinnedSub.id, {
      pinned: true,
      latestTopicSummary: "子房间实盘结论",
    });
    const callerRoom = kernel.getRoom(room.id)!;
    const pinnedSubHit = personaMentionContextPlugin.collect({
      kernel,
      summaryService: summarySvc,
      roomId: room.id,
      room: callerRoom,
      activePersona: callerRoom.personas[0],
      userText: "@置顶临时子角色 汇报下",
      locale: "zh-CN",
    });
    assert.ok(pinnedSubHit, "Pinned ephemeral sub-room must also resolve in backend @ mention context plugin");
    assert.ok(pinnedSubHit.promptBlock.includes("子房间实盘结论"));

    console.log(
      `  PASS: 6-attempt spaced probing (4th-probe self-heal, 6/6 outage confirm), 401 fast-fail, probe-driven half-open early recovery (37s << 120s), dormant Ollama standby (0功耗), pinned sub-room parity, and 0-token fluency eval (${apiHealth?.fluencyScore}分) all verified!`,
    );
  } finally {
    disposeAgyAcpDaemons();
    server.close();
    if (prevAgy === undefined) delete process.env.AGY_CLI_BIN;
    else process.env.AGY_CLI_BIN = prevAgy;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  testPersonaMentionIncludesPinnedAndAllVisible();
  await testActiveConnectivityProbingAndFailover();
  console.log("\nALL MENTION + ACTIVE CONNECTIVITY PROBE TESTS PASSED!");
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
