import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { disposeAgyAcpDaemons, runAgyAcpTurn } from "./agy-acp-client.js";
import { ChatSopEngine } from "./engine.js";
import {
  buildAutoRecoveryScheduledNotice,
  buildAutoRecoveryTaskPayload,
  buildFinalRecoveryExhaustedWrapUp,
  classifyAutoRecoveryDecision,
  extractOriginObjective,
} from "./turn-recovery.js";

async function run() {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-turn-recovery-"));
  try {
    // =========================================================================
    // 1. Reproduce exact Mood Button ACP blind spot:
    //    earlier progress text + tail resourceDeferred denial + stopReason="end_turn"
    //    (0 closing chars after denial) MUST return ok=false & resourceDeferred=true!
    // =========================================================================
    const tailDeferStub = path.join(tmpBase, "fake-acp-tail-defer.mjs");
    fs.writeFileSync(
      tailDeferStub,
      `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingPromptId = null;
let mode = "tail_defer";
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_recovery_1" } });
  } else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    const text = (msg.params?.prompt || []).map((p) => p.text || "").join("\\n");
    mode = text.includes("WITH_CLOSING_TEXT")
      ? "with_closing"
      : text.includes("TOOL_ERR_DROP")
        ? "tool_err_drop"
        : "tail_defer";

    // Stream mid-turn progress text first (just like real long turns!)
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "模拟器包已编译成功，正在截取实机画面进行视觉自查。" },
        },
      },
    });

    if (mode === "tool_err_drop") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_err_1",
            kind: "execute",
            status: "in_progress",
            rawInput: { CommandLine: "xcodebuild test" },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_err_1",
            status: "failed",
            rawOutput: { isError: true, text: "xcodebuild exited with code 65" },
          },
        },
      });
      // Silent drop: end_turn with 0 closing chars after tool failure!
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }

    pendingPromptId = msg.id;
    send({
      jsonrpc: "2.0",
      id: 951,
      method: "session/request_permission",
      params: {
        sessionId: sid,
        toolCall: {
          toolCallId: "tc_xcode_2",
          kind: "execute",
          rawInput: { CommandLine: "xcodebuild -scheme Demo build" },
        },
        options: [
          { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
          { optionId: "reject_once", kind: "reject_once", name: "Reject" },
        ],
      },
    });
  } else if (msg.id === 951 && pendingPromptId !== null) {
    const pid = pendingPromptId;
    pendingPromptId = null;
    if (mode === "with_closing") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "sess_recovery_1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "\\n已收到算力排队提示，已挂起定时器等待空闲后继续。" },
          },
        },
      });
    }
    // Note: returns stopReason="end_turn" (NOT "cancelled") to match real agy behavior!
    send({ jsonrpc: "2.0", id: pid, result: { stopReason: "end_turn" } });
  }
});
`,
      { mode: 0o755 },
    );

    const tailDeferRes = await runAgyAcpTurn(tailDeferStub, {
      model: "stub",
      prompt: "Build release and simulator",
      roomId: "room_test_recovery",
      cwd: tmpBase,
      onPermissionRequest: async () => ({
        allowed: false,
        decision: "deny_policy",
        reason: "🚦 宿主机算力红绿灯暂忙，已延后",
        capability: "bash",
        resourceDeferred: true,
        resourceKind: "heavy",
      }),
    });
    assert.equal(
      tailDeferRes.result.ok,
      false,
      "Earlier progress text MUST NOT mask a tail resourceDeferred denial with 0 closing text",
    );
    assert.equal(tailDeferRes.result.resourceDeferred, true);
    assert.equal(tailDeferRes.result.resourceDeferredKind, "heavy");
    assert.equal(tailDeferRes.result.abortedMidTask, true);
    assert.equal(
      tailDeferRes.result.permissionDenied,
      undefined,
      "Resource deferral must NOT be misclassified as permanent permissionDenied",
    );
    assert.ok(
      tailDeferRes.result.steps.some((s) => s.title.includes("算力排队延后")),
      "Step title should clearly show 算力排队延后",
    );
    console.log("PASS 1: ACP tail resourceDeferred denial with prior progress text caught cleanly");

    // 2. Positive control: if model emits closing text AFTER denial, turn succeeds normally
    const closingRes = await runAgyAcpTurn(tailDeferStub, {
      model: "stub",
      prompt: "WITH_CLOSING_TEXT",
      roomId: "room_test_recovery",
      cwd: tmpBase,
      onPermissionRequest: async () => ({
        allowed: false,
        decision: "deny_policy",
        reason: "🚦 宿主机算力红绿灯暂忙",
        capability: "bash",
        resourceDeferred: true,
        resourceKind: "heavy",
      }),
    });
    assert.equal(closingRes.result.ok, true, "Explicit closing text after denial must remain ok=true");
    assert.equal(closingRes.result.abortedMidTask, undefined);
    console.log("PASS 2: Post-denial closing reply remains ok=true (zero false positives)");

    // 3. Silent drop after terminal tool error with prior progress text
    const toolErrDropRes = await runAgyAcpTurn(tailDeferStub, {
      model: "stub",
      prompt: "TOOL_ERR_DROP",
      roomId: "room_test_recovery",
      cwd: tmpBase,
    });
    assert.equal(toolErrDropRes.result.ok, false, "Silent drop after tool error must mark ok=false");
    assert.equal(toolErrDropRes.result.abortedMidTask, true);
    assert.ok(toolErrDropRes.result.error?.includes("工具执行出错后回合意外中断"));
    console.log("PASS 3: Silent drop after tool error caught with abortedMidTask=true");

    // =========================================================================
    // 4. Pure policy matrix for classifyAutoRecoveryDecision (3-hop bounded)
    // =========================================================================
    const baseInput = {
      wasAborted: false,
      signalAborted: false,
      hasInteractivePrompt: false,
      isDemoMode: false,
      permissionDenied: false,
      resourceDeferred: false,
      timedOut: false,
      abortedMidTask: false,
      executedToolsCount: 3,
      alreadyHasActiveSelfCheck: false,
    };

    // 4a. Resource deferral -> hop 1/3 with waitForResource
    const d1 = classifyAutoRecoveryDecision({
      ...baseInput,
      error: "🚦 宿主机算力红绿灯暂忙",
      resourceDeferred: true,
      resourceDeferredKind: "heavy",
    });
    assert.equal(d1.action, "schedule_retry");
    if (d1.action === "schedule_retry") {
      assert.equal(d1.recoveryKind, "resource_defer");
      assert.equal(d1.nextAttempt, 1);
      assert.equal(d1.maxAttempts, 3);
      assert.equal(d1.waitForResource, "heavy");
      assert.equal(d1.delaySeconds, 60);
    }

    // 4b. Transient network error on hop 1 -> schedules hop 2/3 (90s)
    const d2 = classifyAutoRecoveryDecision({
      ...baseInput,
      error: "HTTP 503 upstream connect error",
      incomingRecoveryMeta: { recoveryKind: "transient_network", attempt: 1, maxAttempts: 3 },
    });
    assert.equal(d2.action, "schedule_retry");
    if (d2.action === "schedule_retry") {
      assert.equal(d2.recoveryKind, "transient_network");
      assert.equal(d2.nextAttempt, 2);
      assert.equal(d2.delaySeconds, 90);
    }

    // 4c. Timeout stall on hop 2 -> schedules final hop 3/3 (120s)
    const d3 = classifyAutoRecoveryDecision({
      ...baseInput,
      error: "执行无响应超时 (连续 300s 无进展)",
      timedOut: true,
      timeoutReason: "idle",
      incomingRecoveryMeta: { recoveryKind: "timeout_stall", attempt: 2, maxAttempts: 3 },
    });
    assert.equal(d3.action, "schedule_retry");
    if (d3.action === "schedule_retry") {
      assert.equal(d3.recoveryKind, "timeout_stall");
      assert.equal(d3.nextAttempt, 3);
      assert.equal(d3.delaySeconds, 120);
    }

    // 4d. Budget exhausted on hop 3/3 -> MUST return final_wrapup (never schedule hop 4!)
    const dFinal = classifyAutoRecoveryDecision({
      ...baseInput,
      error: "HTTP 503 upstream connect error",
      incomingRecoveryMeta: { recoveryKind: "transient_network", attempt: 3, maxAttempts: 3 },
    });
    assert.equal(dFinal.action, "final_wrapup");
    if (dFinal.action === "final_wrapup") {
      assert.equal(dFinal.attempt, 3);
      assert.equal(dFinal.maxAttempts, 3);
    }

    // 4e. Exclusion guards (never auto-retry user stop / choice / permanent auth / policy deny / loop breaker / existing self_check)
    assert.equal(classifyAutoRecoveryDecision({ ...baseInput, error: "aborted", wasAborted: true }).action, "skip");
    assert.equal(
      classifyAutoRecoveryDecision({ ...baseInput, error: "err", hasInteractivePrompt: true }).action,
      "skip",
    );
    assert.equal(
      classifyAutoRecoveryDecision({ ...baseInput, error: "err", alreadyHasActiveSelfCheck: true }).action,
      "skip",
    );
    assert.equal(
      classifyAutoRecoveryDecision({
        ...baseInput,
        error: "检测到死循环",
        timedOut: true,
        timeoutReason: "loop_detected",
      }).action,
      "skip",
    );
    assert.equal(
      classifyAutoRecoveryDecision({
        ...baseInput,
        error: "命中 SOP [x] 硬抑制红线",
        permissionDenied: true,
      }).action,
      "skip",
    );
    assert.equal(
      classifyAutoRecoveryDecision({
        ...baseInput,
        error: "401 Unauthorized: invalid_api_key",
      }).action,
      "skip",
    );
    assert.equal(
      classifyAutoRecoveryDecision({
        ...baseInput,
        error: "spawn agy ENOENT: command not found",
      }).action,
      "skip",
    );
    console.log("PASS 4: Bounded 3-hop auto-recovery decision policy & exclusion guards verified");

    // =========================================================================
    // 5. Payload formatting, anti-nesting objective, and deterministic final wrap-up
    // =========================================================================
    assert.equal(
      extractOriginObjective("[异常自动复查接力 #2/3 · 算力排队续跑] 继续编译", {
        recoveryKind: "resource_defer",
        originObjective: "修复小黄鸭并发布真机包",
      }),
      "修复小黄鸭并发布真机包",
    );
    if (d1.action === "schedule_retry") {
      const payload = buildAutoRecoveryTaskPayload({
        decision: d1,
        userText: "修复小黄鸭并发布真机包",
        failureReason: "算力槽忙",
        completedToolsCount: 12,
        locale: "zh-CN",
      });
      assert.equal(payload.selfCheckMeta.recoveryKind, "resource_defer");
      assert.equal(payload.selfCheckMeta.waitForResource, "heavy");
      assert.equal(payload.selfCheckMeta.attempt, 1);
      assert.equal(payload.selfCheckMeta.maxAttempts, 3);
      assert.equal(payload.selfCheckMeta.originObjective, "修复小黄鸭并发布真机包");
      const notice = buildAutoRecoveryScheduledNotice({ decision: d1, locale: "zh-CN" });
      assert.ok(notice.includes("1/3") && notice.includes("60"));
    }
    if (dFinal.action === "final_wrapup") {
      const wrap = buildFinalRecoveryExhaustedWrapUp({
        decision: dFinal,
        userText: "发布真机包",
        failureReason: "HTTP 503",
        steps: [
          { id: "t1", kind: "tool", title: "修改文件", detail: "App.swift", state: "done" },
        ],
        incomingRecoveryMeta: {
          recoveryKind: "transient_network",
          attempt: 3,
          maxAttempts: 3,
          originObjective: "发布真机包",
        },
        locale: "zh-CN",
      });
      assert.ok(wrap.includes("3/3") && wrap.includes("发布真机包") && wrap.includes("HTTP 503"));
    }
    console.log("PASS 5: Recovery task payload, anti-nesting objective, and final wrap-up verified");

    // =========================================================================
    // 6. Kernel deduplication + human takeover cancels stale recovery timer ONLY
    // =========================================================================
    const dataDir = path.join(tmpBase, "data");
    const kernel = new SopKernel({
      dataDir,
      rolloverSoftTokenLimit: 40_000,
      rolloverWindowTurns: 6,
    });
    const persona = kernel.createPersona({
      name: "iOS 搭档",
      role: "开发者",
      bio: "负责真机编译",
      systemPrompt: "你是测试搭档",
    });
    const room = kernel.createRoom({
      kind: "direct",
      name: "iOS 搭档",
      personas: [persona],
    });

    // Recovery hop 1 -> hop 2 must deduplicate cleanly
    const r1 = kernel.createScheduledTask({
      roomId: room.id,
      personaId: persona.id,
      purpose: "self_check",
      mode: "execute",
      kind: "once",
      delaySeconds: 60,
      title: "中途断尾复查续跑 (1/3)",
      prompt: "继续收尾",
      selfCheckMeta: { recoveryKind: "mid_task_drop", attempt: 1, maxAttempts: 3 },
      createdBy: "ai",
    });
    const r2 = kernel.createScheduledTask({
      roomId: room.id,
      personaId: persona.id,
      purpose: "self_check",
      mode: "execute",
      kind: "once",
      delaySeconds: 90,
      title: "中途断尾复查续跑 (2/3)",
      prompt: "继续收尾",
      selfCheckMeta: { recoveryKind: "mid_task_drop", attempt: 2, maxAttempts: 3 },
      createdBy: "ai",
    });
    assert.equal(kernel.getScheduledTask(r1.id), null, "Hop 2 must deduplicate hop 1");
    assert.ok(kernel.getScheduledTask(r2.id), "Hop 2 must remain active");

    // Also add a normal user reminder + a detached-PID self_check to ensure human takeover preserves them
    const userReminder = kernel.createScheduledTask({
      roomId: room.id,
      personaId: persona.id,
      purpose: "user_task",
      mode: "notify",
      kind: "once",
      delaySeconds: 600,
      title: "明天开会提醒",
      prompt: "记得开会",
      createdBy: "user",
    });
    const pidMonitor = kernel.createScheduledTask({
      roomId: room.id,
      personaId: persona.id,
      purpose: "self_check",
      mode: "execute",
      kind: "once",
      delaySeconds: 300,
      title: "盯盘后台编译",
      prompt: "检查日志",
      selfCheckMeta: { pid: process.pid, logPath: "/tmp/demo.log", attempt: 1, maxAttempts: 12 },
      createdBy: "ai",
    });

    // Human sends a fresh message -> stale recovery timer r2 MUST be cancelled, while userReminder & pidMonitor survive!
    const engine = new ChatSopEngine(kernel, { mode: "demo" });
    await engine.sendMessage(room.id, "好的，改成先看日志", undefined, { origin: "user" });
    assert.equal(
      kernel.getScheduledTask(r2.id),
      null,
      "Manual user takeover MUST cancel stale auto-recovery timer",
    );
    assert.ok(
      kernel.getScheduledTask(userReminder.id),
      "Manual user takeover must NOT cancel user reminders",
    );
    assert.ok(
      kernel.getScheduledTask(pidMonitor.id),
      "Manual user takeover must NOT cancel detached-PID self_check monitors",
    );

    kernel.dispose();
    console.log("PASS 6: Kernel recovery deduplication & human-takeover stale-timer cancellation verified");
    console.log("\nALL 6 TURN AUTO-RECOVERY & RESILIENCE TESTS PASSED!");
  } finally {
    disposeAgyAcpDaemons();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
