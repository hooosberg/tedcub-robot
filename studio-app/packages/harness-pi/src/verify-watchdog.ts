import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HarnessAuthManager } from "@chat-sop/harness-auth";
import { disposeAgyAcpDaemons, runAgyAcpTurn } from "./agy-acp-client.js";

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-watchdog-"));
  const mockBin = path.join(tmpDir, "mock-agy-watchdog.mjs");

  fs.writeFileSync(
    mockBin,
    `#!/usr/bin/env node
import { spawn } from "node:child_process";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
let seq = 0;
const sessions = new Map();

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    const sid = "sess_wd_" + (++seq);
    sessions.set(sid, { cancelled: false });
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: sid } });
  } else if (msg.method === "session/set_model") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/cancel") {
    const st = sessions.get(msg.params?.sessionId);
    if (st) {
      st.cancelled = true;
      if (st.promptId) {
        send({ jsonrpc: "2.0", id: st.promptId, result: { stopReason: "cancelled" } });
        st.promptId = null;
      }
    }
  } else if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    const text = msg.params.prompt?.[0]?.text || "";
    const st = sessions.get(sid) || { cancelled: false };
    st.promptId = msg.id;
    sessions.set(sid, st);

    if (text.includes("MODE:ACTIVE_LONG")) {
      // Emit 6 active tool steps spaced 65ms apart (~390ms total > 150ms idleTimeout)
      let i = 0;
      const tick = () => {
        if (st.cancelled) return;
        i += 1;
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc_" + i,
              name: "call_mcp_tool",
              status: "completed",
              rawInput: { ServerName: "agentlimb", ToolName: "tab_new" },
            },
          },
        });
        if (i < 6) {
          setTimeout(tick, 65);
        } else {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "活跃长任务顺利完成！" },
              },
            },
          });
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }
      };
      setTimeout(tick, 50);
    } else if (text.includes("MODE:TRUE_STALL")) {
      // Go completely silent to trigger idle watchdog
    } else if (text.includes("MODE:ACTIVE_SUBPROCESS")) {
      // Emit tool_call in_progress and run a genuine child process silently for 420ms (> 150ms idleTimeout)
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_render_1",
            name: "run_command",
            status: "in_progress",
            rawInput: { CommandLine: "node render_part.mjs --part part1" },
          },
        },
      });
      const worker = spawn(process.execPath, ["-e", "setTimeout(() => {}, 420)"], {
        stdio: "ignore",
      });
      worker.on("exit", () => {
        if (st.cancelled) return;
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tc_render_1",
              name: "run_command",
              status: "completed",
            },
          },
        });
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "长渲染子进程圆满完成！" },
            },
          },
        });
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      });
    } else if (text.includes("MODE:SILENT_DEAD_TOOL")) {
      // Emit tool_call in_progress with NO child process and hang forever -> must hit tool_idle
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_dead_1",
            name: "call_mcp_tool",
            status: "in_progress",
            rawInput: { ServerName: "mock", ToolName: "hung_rpc" },
          },
        },
      });
    } else if (text.includes("MODE:AUTO_ALLOW_DEDUP")) {
      // Request permission twice under full-auto policy, then emit 1 tool_call + reply
      st.permStage = 1;
      send({
        jsonrpc: "2.0",
        id: 9001,
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { kind: "execute", title: "agentlimb:tabs_context" },
          options: [{ optionId: "allow_once", kind: "allow_once" }, { optionId: "reject_once", kind: "reject_once" }],
        },
      });
    } else if (text.includes("MODE:APPROVAL_PAUSE")) {
      st.approvalPause = true;
      send({
        jsonrpc: "2.0",
        id: 9002,
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { _meta: { toolName: "run_command" }, rawInput: { CommandLine: "echo ok" } },
          options: [{ optionId: "allow_once", kind: "allow_once" }, { optionId: "reject_once", kind: "reject_once" }],
        },
      });
    }
  } else if (msg.id === 9001 && msg.result) {
    const sid = [...sessions.keys()].pop();
    const st = sessions.get(sid);
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_auto_1",
          name: "call_mcp_tool",
          status: "completed",
          rawInput: { ServerName: "agentlimb", ToolName: "tabs_context" },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "无冗余步骤完成" } },
      },
    });
    send({ jsonrpc: "2.0", id: st.promptId, result: { stopReason: "end_turn" } });
  } else if (msg.id === 9002 && msg.result) {
    const sid = [...sessions.keys()].pop();
    const st = sessions.get(sid);
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "审批暂停后顺利完成" } },
      },
    });
    send({ jsonrpc: "2.0", id: st.promptId, result: { stopReason: "end_turn" } });
  }
});
`,
    { mode: 0o755 },
  );

  try {
    // 1. Active long multi-step turn exceeds idleTimeoutMs (150ms) by 2.5x -> MUST succeed!
    const activeRes = await runAgyAcpTurn(mockBin, {
      model: "gemini-4-hydrogen-high",
      prompt: "MODE:ACTIVE_LONG",
      idleTimeoutMs: 150,
      maxTimeoutMs: 2_000,
    });
    assert.equal(activeRes.result.ok, true, "Active long turn must reset idle watchdog and succeed");
    assert.equal(activeRes.result.text, "活跃长任务顺利完成！");

    // 2. Truly stalled turn -> MUST abort cleanly with timeoutReason='idle'
    const stallRes = await runAgyAcpTurn(mockBin, {
      model: "gemini-4-hydrogen-high",
      prompt: "MODE:TRUE_STALL",
      idleTimeoutMs: 160,
      maxTimeoutMs: 2_000,
    });
    assert.equal(stallRes.result.ok, false);
    assert.equal(stallRes.result.timedOut, true);
    assert.equal(stallRes.result.timeoutReason, "idle");
    assert.match(stallRes.result.error || "", /无响应超时/);

    // 3. Policy auto-allow produces ZERO duplicate agy_perm_* steps
    const fullAutoAuth = new HarnessAuthManager({ dataDir: path.join(tmpDir, "auto") });
    fullAutoAuth.applyPreset("full-auto");
    const dedupRes = await runAgyAcpTurn(mockBin, {
      model: "gemini-4-hydrogen-high",
      prompt: "MODE:AUTO_ALLOW_DEDUP",
      onPermissionRequest: async (req) =>
        await fullAutoAuth.authorize(
          {
            roomId: "r_auto",
            source: "agy-acp",
            toolName: req.toolName,
            title: req.title,
            detail: req.detail,
          },
          { onPending: () => req.onPending?.() },
        ),
    });
    assert.equal(dedupRes.result.ok, true);
    const permSteps = dedupRes.result.steps.filter((s) => s.id.startsWith("agy_perm_"));
    const toolSteps = dedupRes.result.steps.filter((s) => s.kind === "tool");
    assert.equal(permSteps.length, 0, "Policy auto-allow must not emit duplicate permission steps");
    assert.equal(toolSteps.length, 1, "Only the real tool step should appear in steps");

    // 4. Waiting for user approval (> idleTimeoutMs) MUST pause idle watchdog and succeed
    const askAuth = new HarnessAuthManager({ dataDir: path.join(tmpDir, "ask") });
    askAuth.applyPreset("workspace");
    const pauseRes = await runAgyAcpTurn(mockBin, {
      model: "gemini-4-hydrogen-high",
      prompt: "MODE:APPROVAL_PAUSE",
      idleTimeoutMs: 140,
      maxTimeoutMs: 2_000,
      onPermissionRequest: async (req) =>
        await askAuth.authorize(
          {
            roomId: "r_ask",
            source: "agy-acp",
            toolName: req.toolName,
            title: req.title,
            detail: req.detail,
            command: req.command,
          },
          {
            onPending: (pending) => {
              req.onPending?.();
              // Resolve after 260ms (> 140ms idleTimeoutMs)
              setTimeout(() => askAuth.resolveRequest(pending.requestId, "allow_once"), 260);
            },
          },
        ),
    });
    assert.equal(pauseRes.result.ok, true, "Idle watchdog must pause during interactive approval");
    assert.equal(pauseRes.result.text, "审批暂停后顺利完成");
    const interactivePermSteps = pauseRes.result.steps.filter((s) => s.id.startsWith("agy_perm_"));
    assert.equal(interactivePermSteps.length, 1, "Interactive approval must still record its step");

    // 5. Active silent local subprocess (> 2.5x idleTimeoutMs) MUST stay alive via OS process-tree heartbeat!
    const liveStatuses: string[] = [];
    const subprocRes = await runAgyAcpTurn(mockBin, {
      model: "gemini-4-hydrogen-high",
      prompt: "MODE:ACTIVE_SUBPROCESS",
      idleTimeoutMs: 150,
      toolIdleTimeoutMs: 260,
      maxTimeoutMs: 3_000,
      onStatus: (s) => liveStatuses.push(s),
    });
    assert.equal(
      subprocRes.result.ok,
      true,
      `Active local subprocess must survive past idleTimeoutMs & toolIdleTimeoutMs, got error=${subprocRes.result.error}`,
    );
    assert.equal(subprocRes.result.text, "长渲染子进程圆满完成！");
    assert.ok(
      liveStatuses.some((s) => s.includes("后台执行中")),
      `Expected live subprocess heartbeat status, got: ${JSON.stringify(liveStatuses)}`,
    );

    // 6. Truly dead tool with zero subprocesses & zero updates MUST abort with timeoutReason='tool_idle'
    const deadToolRes = await runAgyAcpTurn(mockBin, {
      model: "gemini-4-hydrogen-high",
      prompt: "MODE:SILENT_DEAD_TOOL",
      idleTimeoutMs: 120,
      toolIdleTimeoutMs: 220,
      maxTimeoutMs: 3_000,
    });
    assert.equal(deadToolRes.result.ok, false);
    assert.equal(deadToolRes.result.timedOut, true);
    assert.equal(deadToolRes.result.timeoutReason, "tool_idle");
    assert.match(deadToolRes.result.error || "", /工具执行长时间无响应/);

    console.log(
      "PASS: Tri-state watchdog (active keepalive + true-stall abort + subprocess heartbeat + dead-tool timeout + approval pause + zero auto-allow step duplication) verified!",
    );
  } finally {
    disposeAgyAcpDaemons();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
