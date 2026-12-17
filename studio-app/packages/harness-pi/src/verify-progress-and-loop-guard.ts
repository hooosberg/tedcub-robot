import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { TurnProgressMonitor } from "./turn-progress-monitor.js";
import { disposeAgyAcpDaemons, runAgyAcpTurn } from "./agy-acp-client.js";
import { executeTedcubScheduleTool } from "./schedule-tool.js";
import {
  buildScheduledExecuteTriggerText,
  probeSelfCheckTarget,
} from "../../server/src/scheduler-runner.js";

async function main() {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-progress-loop-"));
  const dataDir = path.join(tmpBase, "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const kernel = new SopKernel({
    dataDir,
    rolloverSoftTokenLimit: 60000,
    rolloverWindowTurns: 6,
  });
  const room = kernel.listRooms()[0] || kernel.createRoom({ kind: "direct", name: "长任务自检搭档" });

  try {
    // 1. Repeated-error loop breaker (e.g., agentlimb:click Unknown tool OR bad browser name 5x in a row)
    {
      const mon = new TurnProgressMonitor({ maxConsecutiveSameError: 5 });
      let tripped = null;
      for (let i = 1; i <= 5; i++) {
        tripped = mon.recordToolResult({
          toolName: "call_mcp_tool",
          detail: "agentlimb:click",
          outputPreview: 'calling "tools/call": Unknown tool: click',
          isError: true,
          rawError: true,
        });
        if (i < 5) assert.equal(tripped, null, `Attempt ${i} should not trip yet`);
      }
      assert.ok(tripped, "5th consecutive identical tool error MUST trip repeated_error_loop");
      assert.equal(tripped!.kind, "repeated_error_loop");
      assert.ok(tripped!.reason.includes("agentlimb:click"));
    }

    // 2. Repeated benign-downgraded error still trips loop breaker if agent spins forever (e.g. 5x bad browser name)
    {
      const mon = new TurnProgressMonitor({ maxConsecutiveSameError: 5 });
      let tripped = null;
      for (let i = 1; i <= 5; i++) {
        tripped = mon.recordToolResult({
          toolName: "call_mcp_tool",
          detail: "agentlimb:tabs_context",
          outputPreview:
            'Target browser "hoosber" not found. Connected authorized browsers: "Main" (id: Profile-1).',
          isError: false, // downgraded for UI noise reduction
          rawError: true, // raw failure still tracked by loop breaker!
        });
      }
      assert.ok(tripped, "5x repeated raw error MUST still trip loop breaker even when UI noise is softened");
      assert.equal(tripped!.kind, "repeated_error_loop");
    }

    // 3. No-progress polling spin loop (javascript_eval <-> wait 18x with zero writes/advances)
    {
      const mon = new TurnProgressMonitor({ pollingSpinWindow: 18 });
      let tripped = null;
      for (let i = 0; i < 18; i++) {
        const sub = i % 2 === 0 ? "agentlimb:javascript_eval" : "agentlimb:wait";
        tripped = mon.recordToolResult({
          toolName: "call_mcp_tool",
          detail: sub,
          outputPreview: "still loading...",
          isError: false,
        });
      }
      assert.ok(tripped, "18x pure javascript_eval/wait spin MUST trip polling_spin_loop");
      assert.equal(tripped!.kind, "polling_spin_loop");
      assert.ok(tripped!.reason.includes("self_check"), "Spin breaker must recommend self_check handoff");
    }

    // 3b. Active multi-tab browser automation via javascript_eval + read_file MUST NOT false-trip
    {
      const mon = new TurnProgressMonitor({ pollingSpinWindow: 18 });
      const outputs = [
        '{"btns":["作品发布","评论管理","发送"]}',
        '{"hasWujie":true,"inputs":[{"cls":"create-input"}]}',
        '{"dialogs":[{"text":"需要绑定手机号"}]}',
        '{"clicked":true,"comments":["作者置顶"]}',
        '{"toast":["回复成功"]}',
      ];
      for (let i = 0; i < 24; i++) {
        const res = mon.recordToolResult({
          toolName: i % 9 === 0 ? "read_file" : "call_mcp_tool",
          detail: i % 9 === 0 ? "…/agentlimb/form_input.json" : `agentlimb:javascript_eval (tab ${1859285100 + (i % 4)})`,
          outputPreview: i % 9 === 0 ? '{"name":"form_input"}' : `${outputs[i % outputs.length]} #${i}`,
          isError: false,
        });
        assert.equal(res, null, `Multi-tab javascript_eval step ${i} with fresh outputs must NOT trip polling_spin_loop`);
      }
    }

    // 3c. Stuck javascript_eval returning identical stagnant output 18x MUST still trip polling_spin_loop
    {
      const mon = new TurnProgressMonitor({ pollingSpinWindow: 18 });
      let tripped = null;
      for (let i = 0; i < 18; i++) {
        tripped = mon.recordToolResult({
          toolName: "call_mcp_tool",
          detail: "agentlimb:javascript_eval (tab 1859285167)",
          outputPreview: '{"status":"pending"}',
          isError: false,
        });
      }
      assert.ok(tripped, "18x stagnant javascript_eval returning identical output MUST trip polling_spin_loop");
      assert.equal(tripped!.kind, "polling_spin_loop");
    }

    // 3d. Cross-tab read_page sweep failing on 5 distinct tabs stays alive; 5x on SAME tab trips
    {
      const monDiff = new TurnProgressMonitor({ maxConsecutiveSameError: 5 });
      for (let i = 1; i <= 5; i++) {
        const res = monDiff.recordToolResult({
          toolName: "call_mcp_tool",
          detail: `agentlimb:read_page (tab ${100 + i})`,
          outputPreview: "Could not establish connection. Receiving end does not exist.",
          isError: true,
          rawError: true,
        });
        assert.equal(res, null, `Cross-tab read_page miss on tab ${100 + i} must not trip at 5`);
      }

      const monSame = new TurnProgressMonitor({ maxConsecutiveSameError: 5 });
      let trippedSame = null;
      for (let i = 1; i <= 5; i++) {
        trippedSame = monSame.recordToolResult({
          toolName: "call_mcp_tool",
          detail: "agentlimb:read_page (tab 101)",
          outputPreview: "Could not establish connection. Receiving end does not exist.",
          isError: true,
          rawError: true,
        });
      }
      assert.ok(trippedSame && trippedSame.kind === "repeated_error_loop", "5x failure on SAME tab MUST trip");
    }

    // 4. Healthy long multi-step turn MUST NOT false-trip AND MUST receive bounded grace extensions
    {
      const t0 = 1_700_000_000_000;
      const mon = new TurnProgressMonitor(
        { maxConsecutiveSameError: 5, pollingSpinWindow: 18, maxGraceExtensions: 2, recentProgressWindowMs: 60_000 },
        t0,
      );
      for (let i = 0; i < 30; i++) {
        const res = mon.recordToolResult(
          {
            toolName: i % 3 === 0 ? "read_file" : i % 3 === 1 ? "edit_file" : "run_command",
            detail: `step_${i}`,
            outputPreview: "ok",
            isError: false,
          },
          t0 + i * 10_000,
        );
        assert.equal(res, null, `Healthy step ${i} must never trip loop breaker`);
      }
      const g1 = mon.tryGrantGraceExtension(t0 + 295_000); // 5s after last progress
      assert.equal(g1.granted, true, "First grace extension must be granted while genuinely progressing");
      const g2 = mon.tryGrantGraceExtension(t0 + 300_000);
      assert.equal(g2.granted, true, "Second grace extension must be granted while genuinely progressing");
      const g3 = mon.tryGrantGraceExtension(t0 + 305_000);
      assert.equal(g3.granted, false, "Bounded max grace extensions (2) must be enforced");

      // Stale progress (>60s ago) must NOT grant grace extension
      const staleMon = new TurnProgressMonitor({ maxGraceExtensions: 2, recentProgressWindowMs: 60_000 }, t0);
      const staleGrace = staleMon.tryGrantGraceExtension(t0 + 120_000);
      assert.equal(staleGrace.granted, false, "Stale turn with no recent progress must NOT get grace extension");
    }

    // 5. Real ACP integration: fake ACP stub trapped in 5x Unknown tool: click MUST auto-break with timeoutReason="loop_detected"
    {
      const stubPath = path.join(tmpBase, "fake-acp-loop.mjs");
      fs.writeFileSync(
        stubPath,
        `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let cancelled = false;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "loop_sess_1" } });
  } else if (msg.method === "session/cancel") {
    cancelled = true;
  } else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    let i = 0;
    const timer = setInterval(() => {
      if (cancelled || i >= 8) {
        clearInterval(timer);
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: cancelled ? "cancelled" : "end_turn" } });
        return;
      }
      i += 1;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_loop_" + i,
            status: "failed",
            _meta: { toolName: "call_mcp_tool" },
            rawInput: { ServerName: "agentlimb", ToolName: "click", Arguments: {} },
            rawOutput: { error: 'calling "tools/call": Unknown tool: click' }
          }
        }
      });
    }, 25);
  }
});
`,
        { mode: 0o755 },
      );

      const res = await runAgyAcpTurn(stubPath, {
        model: "stub",
        prompt: "Click the submit button",
        roomId: room.id,
        cwd: tmpBase,
        idleTimeoutMs: 10_000,
        maxTimeoutMs: 15_000,
      });
      assert.equal(res.result.ok, false);
      assert.equal(res.result.timedOut, true);
      assert.equal(res.result.timeoutReason, "loop_detected", "ACP stub loop must trip timeoutReason='loop_detected'");
      assert.ok(res.result.error?.includes("死循环"), `Expected loop breaker message, got: ${res.result.error}`);
    }

    // 6. 3-hour+ background self_check continuity + 0-Token OS probe (active / finished / stalled)
    {
      const logActive = path.join(tmpBase, "render_active.log");
      fs.writeFileSync(logActive, "frame 120/3600 rendered\n", "utf8");

      const sched15 = executeTedcubScheduleTool(kernel, room.id, {
        action: "create",
        purpose: "self_check",
        title: "3小时视频渲染监控",
        prompt: "检查渲染进度并继续接力",
        pid: process.pid,
        logPath: logActive,
        attempt: 15, // Previously failed at >8; now easily covers 3-4h (default maxAttempts=24)!
        delaySeconds: 600,
      });
      assert.equal(sched15.ok, true, "attempt=15/24 self_check MUST succeed for 3-hour long jobs");

      // Probe A: Alive + freshly written log -> actively progressing
      const pActive = probeSelfCheckTarget({ pid: process.pid, logPath: logActive, attempt: 15, maxAttempts: 24 });
      assert.ok(pActive && pActive.pidAlive === true && pActive.exitCode === null);
      assert.ok(pActive!.summaryLine.includes("仍在推进中"), `Unexpected active probe: ${pActive!.summaryLine}`);

      // Probe B: Alive + log silent for 20 minutes -> stalled warning!
      const pStalled = probeSelfCheckTarget(
        { pid: process.pid, logPath: logActive, attempt: 16, maxAttempts: 24 },
        Date.now() + 20 * 60 * 1000,
      );
      assert.ok(pStalled && pStalled.summaryLine.includes("疑似卡死"), `Expected stall warning, got: ${pStalled?.summaryLine}`);

      // Probe C: Finished with exit sentinel -> report immediately, stop rescheduling
      const logDone = path.join(tmpBase, "render_done.log");
      fs.writeFileSync(logDone, "frame 3600/3600 done\n__TEDCUB_EXIT:0__\n", "utf8");
      const pDone = probeSelfCheckTarget({ pid: 9999999, logPath: logDone, attempt: 18, maxAttempts: 24 });
      assert.ok(pDone && pDone.exitCode === 0);
      assert.ok(pDone!.summaryLine.includes("已结束"), `Expected finished verdict, got: ${pDone!.summaryLine}`);

      const triggerPrompt = buildScheduledExecuteTriggerText({
        id: "t1",
        roomId: room.id,
        roomName: room.name,
        title: "3小时视频渲染监控",
        mode: "execute",
        purpose: "self_check",
        selfCheckMeta: { pid: 9999999, logPath: logDone, attempt: 18, maxAttempts: 24 },
        prompt: "检查渲染进度",
        kind: "once",
        status: "active",
        runCount: 0,
        nextRunAt: null,
        lastRunAt: null,
        createdBy: "ai",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      assert.ok(triggerPrompt.includes("#18/24") && triggerPrompt.includes("__TEDCUB_EXIT:0__"));
    }

    console.log("PASS: All 6 progress-monitor, loop-breaker, ACP integration & 3h self_check continuity tests passed!");
  } finally {
    disposeAgyAcpDaemons();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
