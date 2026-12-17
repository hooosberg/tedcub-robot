// In-turn watermark gate (BUG-20261212-15): the between-turn segmenter cannot see inside one long
// agentic turn. Verifies the shared gauge, the model-API actuator (fold stale tool outputs) and the
// external-agent actuator (fresh session + baton) end-to-end through ChatSopEngine.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { ChatSopEngine } from "./engine.js";
import {
  buildDeterministicFailureProgressReport,
  evictStaleImageFrames,
  foldStaleToolResults,
  IMAGE_EVICT_MARK,
  InTurnWatermark,
  patchCumulativeToolCountInError,
} from "./turn-watermark.js";

async function main(): Promise<void> {
  // W1: gauge fires exactly once, only at a tool boundary and after the minimum tool count
  {
    const wm = new InTurnWatermark(1_000, "hi", 3);
    wm.add(10_000);
    assert.equal(wm.shouldRotate(0, 2), false, "must not rotate before min completed tools");
    assert.equal(wm.shouldRotate(1, 5), false, "must not rotate while a tool is in flight");
    assert.equal(wm.shouldRotate(0, 5), true);
    assert.equal(wm.shouldRotate(0, 6), false, "fires only once");
    assert.equal(new InTurnWatermark(0, "x").shouldRotate(0, 99), false, "limit 0 disables");
    console.log("PASS W1: gauge fires once at a safe tool boundary");
  }

  // W2: model-API actuator folds oldest tool outputs, keeps recent ones, never mutates the transcript
  {
    const big = "x".repeat(7_000);
    const msgs = [
      { role: "user", content: [{ type: "text", text: "do it" }] },
      ...Array.from({ length: 10 }, (_, i) => ({
        role: "toolResult",
        toolName: `t${i}`,
        content: [{ type: "text", text: big }],
      })),
    ];
    const snapshot = JSON.stringify(msgs);
    assert.equal(foldStaleToolResults(msgs, 1_000_000), msgs, "under limit → same reference");
    const folded = foldStaleToolResults(msgs, 12_000, 6);
    assert.equal(JSON.stringify(msgs), snapshot, "original transcript must stay untouched");
    const isFolded = (m: { content?: unknown }) => JSON.stringify(m.content).includes("回合内水位折叠");
    assert.ok(isFolded(folded[1]), "oldest tool output folded");
    for (let i = folded.length - 6; i < folded.length; i++) {
      assert.ok(!isFolded(folded[i]), "most recent 6 tool outputs kept verbatim");
    }
    const again = foldStaleToolResults(folded, 12_000, 6);
    assert.equal(JSON.stringify(again), JSON.stringify(folded), "folding is monotonic/idempotent");
    console.log("PASS W2: model-API actuator folds stale tool outputs losslessly");
  }

  // W3: external-agent actuator — engine rotates to a FRESH session with a baton and finishes
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-watermark-"));
    const stub = path.join(tmp, "fake-acp-watermark.mjs");
    fs.writeFileSync(
      stub,
      `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let n = 0; let pending = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  else if (msg.method === "session/new") { n += 1; send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "wm_sess_" + n } }); }
  else if (msg.method === "session/resume") send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params?.sessionId } });
  else if (msg.method === "session/set_model" || msg.method === "session/set_config_option") send({ jsonrpc: "2.0", id: msg.id, result: {} });
  else if (msg.method === "session/cancel") { if (pending !== null) { send({ jsonrpc: "2.0", id: pending, result: { stopReason: "cancelled" } }); pending = null; } }
  else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    const text = (msg.params?.prompt || []).map((p) => p.text || "").join("\\n");
    if (text.includes("回合内换段接力") || text.includes("In-Turn Rollover Baton")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "换段后已在 " + sid + " 完成剩余工作。" } } } });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    pending = msg.id;
    for (let i = 1; i <= 10; i++) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc_" + i, status: "in_progress", _meta: { toolName: "edit_file" }, rawInput: { Path: "/tmp/wm-demo-" + i + ".ts" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc_" + i, status: "completed", _meta: { toolName: "edit_file" }, rawOutput: { text: "y".repeat(3000) } } } });
    }
  }
});
`,
      { mode: 0o755 },
    );
    const kernel = new SopKernel({ dataDir: path.join(tmp, "data"), rolloverSoftTokenLimit: 60000, rolloverWindowTurns: 6 });
    const engine = new ChatSopEngine(kernel, { mode: "gemini-cli", model: "gemini-4-hydrogen-high" });
    const room = kernel.createRoom({ kind: "direct", name: "回合内水位验证" });
    const prev = {
      bin: process.env.AGY_CLI_BIN,
      transport: process.env.CHAT_SOP_AGY_TRANSPORT,
      limit: process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS,
    };
    process.env.AGY_CLI_BIN = stub;
    process.env.CHAT_SOP_AGY_TRANSPORT = "acp";
    process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS = "6000";
    try {
      const res = await engine.sendMessage(room.id, "Refactor the demo files");
      const ids = res.steps.map((s) => s.id);
      assert.ok(ids.some((id) => id.startsWith("context_rollover_")), `runner gate step missing: ${ids.join(",")}`);
      assert.ok(ids.includes("mid_turn_rollover_1"), `engine rollover step missing: ${ids.join(",")}`);
      assert.match(res.assistantMessage.content, /换段后已在 wm_sess_2 完成剩余工作/, `reply: ${res.assistantMessage.content}`);
      console.log("PASS W3: external agent rotated to a fresh session with a baton and finished the turn");
    } finally {
      process.env.AGY_CLI_BIN = prev.bin;
      process.env.CHAT_SOP_AGY_TRANSPORT = prev.transport;
      if (prev.limit === undefined) delete process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS;
      else process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS = prev.limit;
      kernel.dispose();
    }
  }

  // W4: amnesia-proof baton carries prior thinking findings + rollover cap triggers clean wrap-up (no ⚠️ crash)
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-watermark-cap-"));
    const stub = path.join(tmp, "fake-acp-watermark-cap.mjs");
    fs.writeFileSync(
      stub,
      `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let n = 0; let pending = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  else if (msg.method === "session/new") { n += 1; send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cap_sess_" + n } }); }
  else if (msg.method === "session/resume") send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params?.sessionId } });
  else if (msg.method === "session/set_model" || msg.method === "session/set_config_option") send({ jsonrpc: "2.0", id: msg.id, result: {} });
  else if (msg.method === "session/cancel") { if (pending !== null) { send({ jsonrpc: "2.0", id: pending, result: { stopReason: "cancelled" } }); pending = null; } }
  else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    const text = (msg.params?.prompt || []).map((p) => p.text || "").join("\\n");
    if (text.includes("强制收尾模式") || text.includes("Forced Wrap-Up Mode")) {
      const hasFinding = text.includes("ROOT_CAUSE_ALPHA: Sidebar.tsx:412");
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "WRAPUP_OK:" + (hasFinding ? "FINDING_KEPT" : "FINDING_LOST") + ":" + sid } } } });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    pending = msg.id;
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Diagnosed ROOT_CAUSE_ALPHA: Sidebar.tsx:412 pinned filter issue." } } } });
    for (let i = 1; i <= 10; i++) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: sid + "_tc_" + i, status: "in_progress", _meta: { toolName: "read_file" }, rawInput: { Path: "/tmp/Sidebar.tsx" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: sid + "_tc_" + i, status: "completed", _meta: { toolName: "read_file" }, rawOutput: { text: "z".repeat(3000) } } } });
    }
  }
});
`,
      { mode: 0o755 },
    );
    const kernel = new SopKernel({ dataDir: path.join(tmp, "data"), rolloverSoftTokenLimit: 60000, rolloverWindowTurns: 6 });
    const engine = new ChatSopEngine(kernel, { mode: "gemini-cli", model: "gemini-4-hydrogen-high" });
    const room = kernel.createRoom({ kind: "direct", name: "触顶收尾验证" });
    const prev = {
      bin: process.env.AGY_CLI_BIN,
      transport: process.env.CHAT_SOP_AGY_TRANSPORT,
      limit: process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS,
    };
    process.env.AGY_CLI_BIN = stub;
    process.env.CHAT_SOP_AGY_TRANSPORT = "acp";
    process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS = "6000";
    try {
      const res = await engine.sendMessage(room.id, "Investigate Sidebar bug");
      const ids = res.steps.map((s) => s.id);
      assert.ok(ids.includes("mid_turn_rollover_1"), `missing rollover 1: ${ids.join(",")}`);
      assert.ok(ids.includes("mid_turn_rollover_2"), `missing rollover 2: ${ids.join(",")}`);
      assert.ok(ids.includes("mid_turn_rollover_wrapup"), `missing forced wrap-up step: ${ids.join(",")}`);
      assert.match(res.assistantMessage.content, /WRAPUP_OK:FINDING_KEPT:cap_sess_4/, `reply: ${res.assistantMessage.content}`);
      assert.ok(!res.assistantMessage.content.includes("⚠️"), "must never dump raw ⚠️ watermark error");
      console.log("PASS W4: baton preserves thinking findings and rollover cap wraps up cleanly without ⚠️ crash");
    } finally {
      process.env.AGY_CLI_BIN = prev.bin;
      process.env.CHAT_SOP_AGY_TRANSPORT = prev.transport;
      if (prev.limit === undefined) delete process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS;
      else process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS = prev.limit;
      kernel.dispose();
    }
  }

  // W5: terminal idle timeout after multi-subturn work triggers 0-tool failure wrap-up + patches cumulative tool count
  {
    assert.equal(
      patchCumulativeToolCountInError("执行无响应超时 (连续 300s 无进展)，已自动中止（已完成 1 次工具操作）", 351),
      "执行无响应超时 (连续 300s 无进展)，已自动中止（累计已完成 351 次工具操作）",
    );
    const localFallback = buildDeterministicFailureProgressReport({
      steps: [
        { kind: "tool", title: "读取文件", detail: "src/app.ts", state: "done" },
        { kind: "tool", title: "执行脚本", detail: "upload.mjs", state: "error", outputPreview: "TypeError: undefined splice" },
      ],
      rawToolCalls: [{ toolName: "edit_file", paths: ["/tmp/demo.ts"] }],
      isZh: true,
    });
    assert.ok(localFallback.includes("累计已完成 **1** 次工具操作"), `fallback: ${localFallback}`);
    assert.ok(localFallback.includes("TypeError: undefined splice"), `fallback missing error: ${localFallback}`);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-terminal-wrapup-"));
    const stub = path.join(tmp, "fake-acp-idle-wrapup.mjs");
    fs.writeFileSync(
      stub,
      `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let n = 0; let promptCount = 0; let pending = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  else if (msg.method === "session/new") { n += 1; send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "idle_sess_" + n } }); }
  else if (msg.method === "session/resume") send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params?.sessionId } });
  else if (msg.method === "session/set_model" || msg.method === "session/set_config_option") send({ jsonrpc: "2.0", id: msg.id, result: {} });
  else if (msg.method === "session/cancel") { if (pending !== null) { send({ jsonrpc: "2.0", id: pending, result: { stopReason: "cancelled" } }); pending = null; } }
  else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    const text = (msg.params?.prompt || []).map((p) => p.text || "").join("\\n");
    if (text.includes("异常中止汇报") || text.includes("Interrupted Task Report")) {
      const hasCum = text.includes("累计已完成 4 步") || text.includes("累计已完成 4 次工具操作");
      const hasErr = text.includes("TypeError: splice_failed");
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "FAIL_WRAPUP_OK:" + (hasCum ? "CUM4" : "BAD_CUM") + ":" + (hasErr ? "ERR_KEPT" : "ERR_LOST") } } } });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    promptCount += 1;
    pending = msg.id;
    const count = promptCount === 1 ? 3 : 1;
    for (let i = 1; i <= count; i++) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: sid + "_p" + promptCount + "_" + i, status: "in_progress", _meta: { toolName: "read_file" }, rawInput: { Path: "/tmp/file_" + i + ".ts" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: sid + "_p" + promptCount + "_" + i, status: "completed", _meta: { toolName: "read_file" }, rawOutput: { text: "ok" } } } });
    }
    if (promptCount === 2) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: sid + "_err_1", status: "in_progress", _meta: { toolName: "run_command" }, rawInput: { CommandLine: "node upload.mjs" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: sid + "_err_1", status: "failed", _meta: { toolName: "run_command" }, rawOutput: { text: "TypeError: splice_failed" } } } });
    }
    // Intentionally stall to trigger idle timeout
  }
});
`,
      { mode: 0o755 },
    );
    const kernel = new SopKernel({ dataDir: path.join(tmp, "data"), rolloverSoftTokenLimit: 60000, rolloverWindowTurns: 6 });
    const engine = new ChatSopEngine(kernel, { mode: "gemini-cli", model: "gemini-4-hydrogen-high" });
    const room = kernel.createRoom({ kind: "direct", name: "超时收尾验证" });
    const prev = {
      bin: process.env.AGY_CLI_BIN,
      transport: process.env.CHAT_SOP_AGY_TRANSPORT,
      idleMs: process.env.AGY_IDLE_TIMEOUT_MS,
    };
    process.env.AGY_CLI_BIN = stub;
    process.env.CHAT_SOP_AGY_TRANSPORT = "acp";
    process.env.AGY_IDLE_TIMEOUT_MS = "350";
    try {
      const res = await engine.sendMessage(room.id, "请帮我批量处理 4 个任务");
      const ids = res.steps.map((s) => s.id);
      assert.ok(ids.includes("idle_timeout_recover_1"), `missing idle recovery step: ${ids.join(",")}`);
      assert.ok(ids.includes("terminal_failure_wrapup"), `missing terminal failure wrap-up step: ${ids.join(",")}`);
      assert.match(res.assistantMessage.content, /FAIL_WRAPUP_OK:CUM4:ERR_KEPT/, `reply: ${res.assistantMessage.content}`);
      assert.ok(res.assistantMessage.content.includes("⚠️"), "must still preserve ⚠️ warning footer for Andon/diagnostics");
      assert.ok(
        res.assistantMessage.content.includes("累计已完成 4 次工具操作"),
        `must patch cumulative tool count (4, not 1): ${res.assistantMessage.content}`,
      );
      console.log("PASS W5: terminal idle timeout delivers 0-tool wrap-up report with cumulative tool count (4) & error context");
    } finally {
      process.env.AGY_CLI_BIN = prev.bin;
      process.env.CHAT_SOP_AGY_TRANSPORT = prev.transport;
      if (prev.idleMs === undefined) delete process.env.AGY_IDLE_TIMEOUT_MS;
      else process.env.AGY_IDLE_TIMEOUT_MS = prev.idleMs;
      kernel.dispose();
    }
  }

  // W6: Image Frame Eviction ("用完即瘦身") keeps only the latest 2 visual frames verbatim
  // and collapses older image blocks & verbose robot_observe JSON payloads into MembraneFilter capsules.
  {
    const fakePngB64 = "A".repeat(16_000);
    const makeObsJson = (rev: number) =>
      JSON.stringify({
        observation: {
          ok: true,
          observation_id: `sess:${rev}`,
          capsule: `obs=sess:${rev} | robot=scout_lift_arm(skid_4w_lift) | EE=(+0.12,+0.05,+0.55)m | lidar(F=0.72m)`,
          visual_anchors: [{ anchor_id: "obj_1", label: "red_cup", est_depth_m: 0.65, norm_uv: [0.5, 0.5] }],
          padding: "x".repeat(600),
        },
        cameras: {
          robot: { ok: true, camera: "robot", observation_id: `sess:${rev}`, image_bytes: 28_672, anchor_count: 1 },
        },
      });
    const msgs = [
      { role: "user", content: [{ type: "text", text: "抓红杯放到书桌" }] },
      {
        role: "toolResult",
        toolName: "tedcub_robot_observe",
        content: [
          { type: "text", text: makeObsJson(1) },
          { type: "image", mimeType: "image/png", data: fakePngB64 },
        ],
      },
      {
        role: "toolResult",
        toolName: "tedcub_robot_observe",
        content: [{ type: "text", text: makeObsJson(2) }],
      },
      {
        role: "toolResult",
        toolName: "tedcub_robot_observe",
        content: [
          { type: "text", text: makeObsJson(3) },
          { type: "image", mimeType: "image/png", data: fakePngB64 },
        ],
      },
      {
        role: "toolResult",
        toolName: "tedcub_robot_observe",
        content: [
          { type: "text", text: makeObsJson(4) },
          { type: "image", mimeType: "image/png", data: fakePngB64 },
        ],
      },
    ];
    const snapshot = JSON.stringify(msgs);
    const { messages: slim, stats } = evictStaleImageFrames(msgs, { keepRecentFrames: 2 });
    assert.equal(JSON.stringify(msgs), snapshot, "original transcript must never be mutated");
    assert.equal(stats.keptFrames, 2);
    assert.equal(stats.evictedImages, 1, "oldest image block must be evicted");
    assert.equal(stats.evictedObservePayloads, 1, "older text-only robot_observe JSON must be folded");
    assert.ok(stats.savedChars > 15_000, `expected >15k chars saved, got ${stats.savedChars}`);
    const m1 = JSON.stringify(slim[1].content);
    const m2 = JSON.stringify(slim[2].content);
    const m3 = JSON.stringify(slim[3].content);
    const m4 = JSON.stringify(slim[4].content);
    assert.ok(m1.includes(IMAGE_EVICT_MARK) && m1.includes("obs=sess:1") && !m1.includes(fakePngB64));
    assert.ok(m2.includes(IMAGE_EVICT_MARK) && m2.includes("obs=sess:2") && !m2.includes("xxxxxx"));
    assert.ok(!m3.includes(IMAGE_EVICT_MARK) && m3.includes(fakePngB64), "recent frame #3 must stay intact");
    assert.ok(!m4.includes(IMAGE_EVICT_MARK) && m4.includes(fakePngB64), "recent frame #4 must stay intact");
    const second = evictStaleImageFrames(slim, { keepRecentFrames: 2 });
    assert.equal(JSON.stringify(second.messages), JSON.stringify(slim), "eviction must be idempotent");
    console.log("PASS W6: image frame eviction keeps latest 2 frames verbatim and folds older frames into Membrane capsules");
  }

  console.log("PASS: in-turn watermark, image eviction & terminal wrap-up gate (6/6)");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
