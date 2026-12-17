import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import {
  ChatSopEngine,
  detectInstalledExternalClis,
  runExternalCliTurn,
} from "./index.js";

function writeMockScript(dir: string, filename: string, body: string): string {
  const full = path.join(dir, filename);
  fs.writeFileSync(full, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return full;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-ext-cli-"));

  // 1. Mock Claude Code CLI (`claude -p --output-format stream-json --verbose [--resume sid]`)
  const mockClaude = writeMockScript(
    tmpDir,
    "mock-claude.mjs",
    `
const args = process.argv.slice(2);
const resumeIdx = args.indexOf("--resume");
const sid = resumeIdx >= 0 ? args[resumeIdx + 1] : "claude_sess_001";
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  out({ type: "system", subtype: "init", session_id: sid });
  out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file: "README.md" } }] } });
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: false }] } });
  const reply = resumeIdx >= 0 ? "Claude resumed ok: " + stdin.trim().slice(-24) : "Claude hello: " + stdin.trim().slice(-24);
  out({ type: "stream_event", event: { delta: { type: "text_delta", text: reply } } });
  out({ type: "result", session_id: sid, result: reply, usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 80 } });
});
`,
  );

  // 2. Mock Codex CLI (`codex exec --json` / `codex exec resume <sid> --json`)
  const mockCodex = writeMockScript(
    tmpDir,
    "mock-codex.mjs",
    `
const args = process.argv.slice(2);
const isResume = args[0] === "exec" && args[1] === "resume";
const sid = isResume ? args[2] : "codex_thread_002";
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  out({ type: "thread.started", thread_id: sid });
  out({ type: "item.started", item: { id: "cmd_1", type: "command_execution", command: "ls -la" } });
  out({ type: "item.completed", item: { id: "cmd_1", type: "command_execution", command: "ls -la", status: "completed", exit_code: 0 } });
  const reply = isResume ? "Codex resumed ok" : "Codex fresh ok";
  out({ type: "item.completed", item: { id: "msg_1", type: "agent_message", text: reply } });
  out({ type: "turn.completed", usage: { input_tokens: 210, output_tokens: 60, cached_input_tokens: 100 } });
});
`,
  );

  // 3. Mock OpenCode CLI (`opencode run --format json [--session <sid>] <prompt>`)
  const mockOpenCode = writeMockScript(
    tmpDir,
    "mock-opencode.mjs",
    `
const args = process.argv.slice(2);
const sessIdx = args.indexOf("--session");
const sid = sessIdx >= 0 ? args[sessIdx + 1] : "oc_sess_003";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "tool_use", sessionID: sid, part: { type: "tool", callID: "oc_1", tool: "grep", state: { status: "completed" } } });
out({ type: "text", sessionID: sid, part: { type: "text", text: sessIdx >= 0 ? "OpenCode resumed ok" : "OpenCode fresh ok" } });
out({ type: "step_finish", sessionID: sid, part: { tokens: { input: 95, output: 30, cache: { read: 40 } } } });
`,
  );

  const prevEnv = {
    CLAUDE_CLI_BIN: process.env.CLAUDE_CLI_BIN,
    CODEX_CLI_BIN: process.env.CODEX_CLI_BIN,
    OPENCODE_CLI_BIN: process.env.OPENCODE_CLI_BIN,
  };

  try {
    process.env.CLAUDE_CLI_BIN = mockClaude;
    process.env.CODEX_CLI_BIN = mockCodex;
    process.env.OPENCODE_CLI_BIN = mockOpenCode;

    // A. Direct runner tests (Turn 1 fresh + Turn 2 resume + cross-CLI session isolation)
    const c1 = await runExternalCliTurn("claude-cli", { model: "claude-sonnet-4-5", prompt: "ping claude" });
    assert.equal(c1.ok, true, `claude fresh failed: ${c1.error}`);
    assert.equal(c1.sessionId, "claude:claude_sess_001");
    assert.equal(c1.steps.length, 1);
    assert.equal(c1.steps[0].state, "done");
    assert.equal(c1.inputTokens, 120);

    const c2 = await runExternalCliTurn("claude-cli", {
      model: "claude-sonnet-4-5",
      prompt: "second turn",
      existingSessionId: c1.sessionId,
    });
    assert.equal(c2.ok, true);
    assert.equal(c2.resumed, true);
    assert.ok(c2.text.includes("Claude resumed ok"));

    const x1 = await runExternalCliTurn("codex-cli", {
      model: "gpt-5.3-codex",
      prompt: "ping codex",
      // Passing a claude session id must be ignored cleanly (no cross-CLI session collision)
      existingSessionId: c1.sessionId,
    });
    assert.equal(x1.ok, true, `codex fresh failed: ${x1.error}`);
    assert.equal(x1.resumed, false);
    assert.equal(x1.sessionId, "codex:codex_thread_002");
    assert.equal(x1.steps.length, 1);

    const x2 = await runExternalCliTurn("codex-cli", {
      model: "gpt-5.3-codex",
      prompt: "resume codex",
      existingSessionId: x1.sessionId,
    });
    assert.equal(x2.ok, true);
    assert.equal(x2.resumed, true);
    assert.equal(x2.text, "Codex resumed ok");

    const o1 = await runExternalCliTurn("opencode-cli", { model: "default", prompt: "ping opencode" });
    assert.equal(o1.ok, true, `opencode fresh failed: ${o1.error}`);
    assert.equal(o1.sessionId, "opencode:oc_sess_003");
    assert.equal(o1.text, "OpenCode fresh ok");

    const o2 = await runExternalCliTurn("opencode-cli", {
      model: "default",
      prompt: "resume opencode",
      existingSessionId: o1.sessionId,
    });
    assert.equal(o2.ok, true);
    assert.equal(o2.resumed, true);
    assert.equal(o2.text, "OpenCode resumed ok");

    // B. End-to-end ChatSopEngine integration with segment session persistence
    const dataDir = path.join(tmpDir, "data");
    const kernel = new SopKernel({
      dataDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
    });
    const engine = new ChatSopEngine(kernel, { mode: "claude-cli", model: "claude-sonnet-4-5" });
    const room = kernel.createRoom({ kind: "direct", name: "CLI Test Partner" });
    const t1 = await engine.sendMessage(room.id, "hello from Tedcub");
    assert.ok(t1.assistantMessage.content.includes("Claude hello"));
    const seg = kernel.getActiveSegmentMeta(room.id);
    assert.equal(seg.cliSessionId, "claude:claude_sess_001");

    // Switch provider mid-segment to codex-cli -> must seamlessly start fresh codex thread without crash
    await engine.updateLlmConfig({ mode: "codex-cli", model: "gpt-5.3-codex" });
    const t2 = await engine.sendMessage(room.id, "now codex takes over");
    assert.equal(t2.assistantMessage.content, "Codex fresh ok");
    assert.equal(kernel.getActiveSegmentMeta(room.id).cliSessionId, "codex:codex_thread_002");

    // C. Live CLI detector check
    const detected = detectInstalledExternalClis();
    assert.equal(detected.length, 7);
    assert.ok(detected.every((d) => typeof d.installed === "boolean"));

    console.log(
      "PASS: External CLI suite (claude-cli + codex-cli + opencode-cli streaming, tool steps, resume, cross-CLI isolation & engine E2E)",
    );
  } finally {
    if (prevEnv.CLAUDE_CLI_BIN === undefined) delete process.env.CLAUDE_CLI_BIN;
    else process.env.CLAUDE_CLI_BIN = prevEnv.CLAUDE_CLI_BIN;
    if (prevEnv.CODEX_CLI_BIN === undefined) delete process.env.CODEX_CLI_BIN;
    else process.env.CODEX_CLI_BIN = prevEnv.CODEX_CLI_BIN;
    if (prevEnv.OPENCODE_CLI_BIN === undefined) delete process.env.OPENCODE_CLI_BIN;
    else process.env.OPENCODE_CLI_BIN = prevEnv.OPENCODE_CLI_BIN;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
