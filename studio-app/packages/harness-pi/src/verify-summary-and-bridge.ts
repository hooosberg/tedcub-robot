import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { ChatSopEngine } from "./engine.js";
import { disposeAgyAcpDaemons, runAgyCliTurn } from "./gemini-cli.js";

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-verify-summary-"));
  const kernel = new SopKernel({
    dataDir: tmpDir,
    rolloverSoftTokenLimit: 12000,
    rolloverWindowTurns: 6,
  });
  const engine = new ChatSopEngine(kernel, { mode: "demo" });

  try {
    // 1. Direct chat empty-room edge case
    const emptyPersona = kernel.createPersona({
      name: "沈知微 · 产品顾问",
      role: "产品顾问",
      bio: "负责产品定位",
    });
    const emptyDirect = kernel.openDirectChatForPersona(emptyPersona.id).room;
    const emptySummary = await engine.generateSummaryBaton(emptyDirect.id);
    assert.equal(emptySummary.isGroup, false);
    assert.equal(emptySummary.messageCount, 0);
    assert.equal(emptySummary.scope, "room_only");
    assert.equal(emptySummary.generatedBy, "local");
    assert.ok(emptySummary.summaryMarkdown.includes("暂无有效对话记录"));
    assert.ok(emptySummary.handoffText.includes("工作交接接力棒"));
    assert.equal(emptySummary.plainText, emptySummary.handoffText);

    // 2. Direct chat multi-turn + cache hit + forceRefresh + auto-invalidation on new message
    await engine.sendMessage(emptyDirect.id, "第一轮：我们准备做一款极简对话式 SOP 客户端，代号 Tedboo");
    const s1 = await engine.generateSummaryBaton(emptyDirect.id);
    assert.equal(s1.cached, false);
    assert.equal(s1.messageCount, 2);
    assert.ok(s1.summaryMarkdown.includes("Tedboo"));
    assert.ok(s1.handoffText.includes("Tedboo"));

    const s1Cached = await engine.generateSummaryBaton(emptyDirect.id);
    assert.equal(s1Cached.cached, true);
    assert.equal(s1Cached.generatedAt, s1.generatedAt);

    const s1Forced = await engine.generateSummaryBaton(emptyDirect.id, { forceRefresh: true });
    assert.equal(s1Forced.cached, false);

    // New message should automatically bust cache without forceRefresh
    await engine.sendMessage(emptyDirect.id, "第二轮：决定采用像素头像并把摘要入口放到顶部右侧设置中");
    const s2 = await engine.generateSummaryBaton(emptyDirect.id);
    assert.equal(s2.cached, false);
    assert.equal(s2.messageCount, 4);
    assert.ok(s2.summaryMarkdown.includes("像素头像"));

    // 3. Five-member group scenario (user chats with 5 people individually, then creates a group)
    const memberNames = [
      "林知夏 · 品牌命名",
      "周衡 · 架构师",
      "陆沉 · 合规审核",
      "许明 · 增长运营",
      "苏砚 · 交互设计",
    ];
    const members = memberNames.map((n, idx) =>
      kernel.createPersona({
        name: n,
        role: n.split(" · ")[1],
        bio: `负责第 ${idx + 1} 条业务线`,
      }),
    );

    const memberTopics = [
      "品牌主推候选 Tedboo 和 Roloom",
      "底层坚持微内核不侵入，外壳与中间层解耦",
      "苹果上架前需要排查 2026 Age Rating 与元数据字符",
      "海外渠道优先 DEV.to 和 Product Hunt，跳过 Reddit",
      "思考链改成 4 到 5 行无框渐隐瀑布流小窗",
    ];

    for (let i = 0; i < members.length; i += 1) {
      const directRoom = kernel.openDirectChatForPersona(members[i].id).room;
      await engine.sendMessage(directRoom.id, `私聊记录 #${i + 1}：${memberTopics[i]}`);
    }

    const groupRoom = kernel.createGroupFromPersonas({
      name: "五人核心项目组",
      personaIds: members.map((m) => m.id),
      goal: "推进产品命名、架构、合规、增长与交互落地",
    });

    // 3a. Group main screen has 0 messages yet, room_only should report 0 while exposing 5 availableMembers with counts
    const gEmptyMain = await engine.generateSummaryBaton(groupRoom.id, { scope: "room_only" });
    assert.equal(gEmptyMain.isGroup, true);
    assert.equal(gEmptyMain.scope, "room_only");
    assert.equal(gEmptyMain.messageCount, 0);
    assert.equal(gEmptyMain.availableMembers?.length, 5);
    assert.ok(gEmptyMain.availableMembers!.every((m) => m.directMessageCount === 2));

    // 3b. Group + all 5 members direct chats rollup (5 files combined!)
    const gAllMembers = await engine.generateSummaryBaton(groupRoom.id, {
      scope: "group_with_members",
    });
    assert.equal(gAllMembers.scope, "group_with_members");
    assert.equal(gAllMembers.sources.length, 6); // 1 group main + 5 direct rooms
    assert.equal(gAllMembers.messageCount, 10); // 5 * 2 turns
    for (const topic of memberTopics) {
      assert.ok(
        gAllMembers.summaryMarkdown.includes(topic.slice(0, 12)),
        `Expected combined summary to include "${topic.slice(0, 12)}"`,
      );
    }

    // 3c. Subset selection (only members[0] and members[4])
    const gSubset = await engine.generateSummaryBaton(groupRoom.id, {
      scope: "group_with_members",
      memberPersonaIds: [members[0].id, members[4].id],
    });
    assert.equal(gSubset.sources.length, 3); // main + 2 selected
    assert.equal(gSubset.messageCount, 4);
    assert.ok(gSubset.summaryMarkdown.includes("Tedboo"));
    assert.ok(gSubset.summaryMarkdown.includes("瀑布流小窗"));
    assert.ok(!gSubset.summaryMarkdown.includes("DEV.to"));

    // 3d. Empty memberPersonaIds falls back cleanly to room_only
    const gEmptySelection = await engine.generateSummaryBaton(groupRoom.id, {
      scope: "group_with_members",
      memberPersonaIds: [],
    });
    assert.equal(gEmptySelection.scope, "room_only");
    assert.equal(gEmptySelection.sources.length, 1);

    // 3e. Chat inside the main group screen too, then verify room_only vs group_with_members (N+1)
    await engine.sendMessage(groupRoom.id, "主群敲定：本周五前锁定最终品牌名与前端交互稿", undefined, {
      autoHostIfUnspecified: true,
    });
    const gMainOnly = await engine.generateSummaryBaton(groupRoom.id, { scope: "room_only" });
    assert.equal(gMainOnly.messageCount, 2);
    assert.ok(gMainOnly.summaryMarkdown.includes("本周五前锁定"));
    assert.ok(!gMainOnly.summaryMarkdown.includes("DEV.to"));

    const gFullRollup = await engine.generateSummaryBaton(groupRoom.id, {
      scope: "group_with_members",
    });
    assert.equal(gFullRollup.messageCount, 12); // 2 main + 10 direct
    assert.ok(gFullRollup.summaryMarkdown.includes("本周五前锁定"));
    assert.ok(gFullRollup.summaryMarkdown.includes("DEV.to"));
    assert.ok(gFullRollup.handoffText.includes("工作交接接力棒"));

    // 3g. Read-only guarantee: summarizing a group containing an auto-conjured group host
    // (added during `autoHostIfUnspecified: true` without a direct room) MUST NOT mutate SQLite
    // by creating a ghost direct room for that host.
    const updatedGroup = kernel.getRoom(groupRoom.id)!;
    const originalMemberIds = new Set(members.map((m) => m.id));
    const autoHostPersona = updatedGroup.personas.find((p) => !originalMemberIds.has(p.id));
    assert.ok(autoHostPersona, "Expected auto-conjured group host persona in groupRoom");
    const roomCountBefore = kernel.listRooms().length;
    const readOnlyGroupSummary = await engine.generateSummaryBaton(groupRoom.id, {
      scope: "group_with_members",
      memberPersonaIds: [autoHostPersona.id],
    });
    assert.equal(
      kernel.listRooms().length,
      roomCountBefore,
      "Group summary must be strictly read-only and never create ghost direct rooms",
    );
    assert.equal(readOnlyGroupSummary.scope, "group_with_members");
    const hostOpt = readOnlyGroupSummary.availableMembers!.find(
      (m) => m.personaId === autoHostPersona.id,
    );
    assert.ok(hostOpt && hostOpt.directMessageCount === 0 && hostOpt.directRoomId === "");

    // 3f. Missing room throws clean error
    await assert.rejects(
      () => engine.generateSummaryBaton("room_nonexistent_xyz"),
      /Room not found/,
    );

    // 4. Bridge tests using lightweight mock `agy` CLI script
    const mockBinPath = path.join(tmpDir, "mock-agy.mjs");
    fs.writeFileSync(
      mockBinPath,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
const mode = process.env.MOCK_AGY_MODE || "thinking";

if (mode === "timeout") {
  console.log(JSON.stringify({ event: "init", conversation_id: "conv_slow" }));
  setTimeout(() => {}, 10000);
} else if (mode === "thinking") {
  console.log(JSON.stringify({ event: "init", conversation_id: "conv_think_1" }));
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 1, step_type: "thinking", state: "ACTIVE", text_delta: "第一行思考：定位目录\\n" }
  }));
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 1, step_type: "thinking", state: "ACTIVE", text_delta: "第二行思考：汇总五份文档" }
  }));
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 1, step_type: "thinking", state: "DONE", duration_seconds: 1.2 }
  }));
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 2, step_type: "agent_response", state: "ACTIVE", text_delta: "最终回复完成" }
  }));
  console.log(JSON.stringify({
    event: "result",
    result: { conversation_id: "conv_think_1", status: "SUCCESS", response: "最终回复完成" }
  }));
} else if (mode === "summary_check") {
  const pIdx = args.indexOf("-p");
  const promptArg = pIdx >= 0 ? args[pIdx + 1] || "" : "";
  const mIdx = args.indexOf("--model");
  const modelArg = mIdx >= 0 ? args[mIdx + 1] || "" : "";
  const eIdx = args.indexOf("--effort");
  const effortArg = eIdx >= 0 ? args[eIdx + 1] || "" : "";
  const hasTailMarker = promptArg.includes("TAIL_MARKER_1400_VERIFIED");
  console.log(JSON.stringify({ event: "init", conversation_id: "conv_sum_1" }));
  const payload = [
    "<<<SUMMARY>>>",
    "摘要验证 model=" + modelArg + " effort=" + effortArg + " hasTail=" + String(hasTailMarker),
    "<<<HANDOFF>>>",
    "接力验证 hasTail=" + String(hasTailMarker),
  ].join("\\n");
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 1, step_type: "agent_response", state: "ACTIVE", text_delta: payload }
  }));
  console.log(JSON.stringify({
    event: "result",
    result: { conversation_id: "conv_sum_1", status: "SUCCESS", response: payload }
  }));
} else if (mode === "summary_fail_once") {
  console.error("transient upstream failure");
  process.exit(1);
} else if (mode === "tool_gap") {
  console.log(JSON.stringify({ event: "init", conversation_id: "conv_tool_gap" }));
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 2, step_type: "tool", state: "ACTIVE", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "ls -la" } } }
  }));
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 2, step_type: "tool", state: "DONE", tool_name: "run_command", duration_seconds: 0.4, tool_info: { name: "run_command", parameters: { CommandLine: "ls -la" }, output: "README.md" } }
  }));
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 3, step_type: "agent_response", state: "ACTIVE", text_delta: "工具分析完毕" }
  }));
  console.log(JSON.stringify({
    event: "result",
    result: { conversation_id: "conv_tool_gap", status: "SUCCESS", response: "工具分析完毕" }
  }));
} else if (mode === "resume_fallback") {
  if (args.includes("--resume")) {
    console.error("stale session id not found");
    process.exit(1);
  }
  console.log(JSON.stringify({ event: "init", conversation_id: "conv_fresh_after_fallback" }));
  console.log(JSON.stringify({
    event: "step_update",
    step_update: { step_index: 1, step_type: "agent_response", state: "ACTIVE", text_delta: "自动降级新会话回复成功" }
  }));
  console.log(JSON.stringify({
    event: "result",
    result: { conversation_id: "conv_fresh_after_fallback", status: "SUCCESS", response: "自动降级新会话回复成功" }
  }));
}
`,
      { mode: 0o755 },
    );

    const prevBin = process.env.AGY_CLI_BIN;
    const prevMockMode = process.env.MOCK_AGY_MODE;
    try {
      process.env.AGY_CLI_BIN = mockBinPath;

      // 4a. Thinking stream accumulation (must NOT overwrite previous deltas, must preserve on DONE)
      process.env.MOCK_AGY_MODE = "thinking";
      const thinkRes = await runAgyCliTurn({
        model: "gemini-4-hydrogen-high",
        prompt: "hello",
      });
      assert.equal(thinkRes.ok, true);
      assert.equal(thinkRes.text, "最终回复完成");
      const thinkStep = thinkRes.steps.find((s) => s.id === "agy_think_1");
      assert.ok(thinkStep, "Expected thinking step");
      assert.equal(thinkStep.state, "done");
      assert.ok(
        thinkStep.outputPreview?.includes("第一行思考") &&
          thinkStep.outputPreview?.includes("第二行思考"),
        `Expected accumulated thinking preview, got: ${thinkStep.outputPreview}`,
      );
      assert.ok(thinkStep.detail?.includes("第二行思考"));

      // 4b. Timeout cleanly kills process and flags timedOut=true
      process.env.MOCK_AGY_MODE = "timeout";
      const timeoutRes = await runAgyCliTurn({
        model: "gemini-4-hydrogen-high",
        prompt: "slow",
        timeoutMs: 250,
      });
      assert.equal(timeoutRes.ok, false);
      assert.equal(timeoutRes.timedOut, true);
      assert.ok(timeoutRes.error?.includes("执行超时"));

      // 4c. Stale `--resume` auto-fallback inside ChatSopEngine
      process.env.MOCK_AGY_MODE = "resume_fallback";
      const cliEngine = new ChatSopEngine(kernel, {
        mode: "gemini-cli",
        model: "gemini-4-hydrogen-high",
      });
      const fbPersona = kernel.createPersona({ name: "测试员 · 恢复校验", role: "测试" });
      const fbRoom = kernel.openDirectChatForPersona(fbPersona.id).room;
      // Inject a fake stale CLI session id into the active segment
      kernel.setSegmentCliSessionId(fbRoom.id, fbRoom.activeSegmentId, "stale_dead_session_999");

      const fbRes = await cliEngine.sendMessage(fbRoom.id, "验证失效续接自动降级重试");
      assert.equal(fbRes.assistantMessage.content, "自动降级新会话回复成功");
      assert.ok(fbRes.steps.some((s) => s.id === "agy_resume_fallback"));
      const activeMeta = kernel.getActiveSegmentMeta(fbRoom.id);
      assert.equal(activeMeta.cliSessionId, "conv_fresh_after_fallback");

      // 4d. Summary prompt adaptive budget (must NOT truncate 1,400+ char message at 480 chars!),
      // fast `-low` + `--effort low` downshift, abort non-poisoning, and transient-failure non-poisoning.
      const longPersona = kernel.createPersona({ name: "长文核验 · 顾问", role: "顾问" });
      const longRoom = kernel.openDirectChatForPersona(longPersona.id).room;
      const longUserText = `${"这是一段很长的讨论背景与品牌候选清单，包含域名、商标与排雷记录。".repeat(38)} TAIL_MARKER_1400_VERIFIED`;
      assert.ok(longUserText.length > 1200);
      await engine.sendMessage(longRoom.id, longUserText);

      // 4d-1: Aborted LLM summary must reject with AbortError and NOT poison cache
      process.env.MOCK_AGY_MODE = "timeout";
      const abortCtrl = new AbortController();
      setTimeout(() => abortCtrl.abort(), 80);
      await assert.rejects(
        () => cliEngine.generateSummaryBaton(longRoom.id, { signal: abortCtrl.signal }),
        (err: any) => err?.name === "AbortError",
      );

      // 4d-2: Transient LLM failure falls back locally WITHOUT poisoning auto cache
      process.env.MOCK_AGY_MODE = "summary_fail_once";
      const degraded = await cliEngine.generateSummaryBaton(longRoom.id);
      assert.equal(degraded.generatedBy, "local");
      assert.equal(degraded.cached, false);

      // 4d-3: Next auto call retries LLM (proving cache wasn't poisoned), downshifts to `-low` + `--effort low`,
      // and preserves full text past 1,200 chars (`TAIL_MARKER_1400_VERIFIED`).
      process.env.MOCK_AGY_MODE = "summary_check";
      const llmSummary = await cliEngine.generateSummaryBaton(longRoom.id);
      assert.equal(llmSummary.generatedBy, "llm");
      assert.equal(llmSummary.cached, false);
      assert.equal(llmSummary.modelUsed, "gemini-4-hydrogen-low");
      assert.ok(
        llmSummary.summaryMarkdown.includes("model=gemini-4-hydrogen-low") &&
          llmSummary.summaryMarkdown.includes("effort=low") &&
          llmSummary.summaryMarkdown.includes("hasTail=true"),
        `Unexpected LLM summary check output: ${llmSummary.summaryMarkdown}`,
      );
      assert.ok(llmSummary.handoffText.includes("hasTail=true"));

      // Subsequent auto call hits valid LLM cache
      const llmCached = await cliEngine.generateSummaryBaton(longRoom.id);
      assert.equal(llmCached.cached, true);
      assert.equal(llmCached.generatedBy, "llm");

      // 4e. Tool-done transitional planning step (`agy_next_plan`) fires active and closes cleanly
      process.env.MOCK_AGY_MODE = "tool_gap";
      const seenNextPlanStates: string[] = [];
      const toolGapRes = await runAgyCliTurn({
        model: "gemini-4-hydrogen-low",
        prompt: "ls",
        onStep: (s) => {
          if (s.id === "agy_next_plan") seenNextPlanStates.push(s.state);
        },
      });
      assert.equal(toolGapRes.ok, true);
      assert.ok(
        seenNextPlanStates.includes("active") && seenNextPlanStates[seenNextPlanStates.length - 1] === "done",
        `Expected agy_next_plan active->done lifecycle, got: ${JSON.stringify(seenNextPlanStates)}`,
      );

      // 4f. Warm ACP transport (`agy acp`): live agent_thought_chunk streaming, permission soft-deny,
      // tool call transitions, usage extraction, and clean session/cancel abort.
      const mockAcpPath = path.join(tmpDir, "mock-agy-acp.mjs");
      fs.writeFileSync(
        mockAcpPath,
        `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
let permResolved = false;
let pendingPrompt = null;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp_sess_1" } });
  } else if (msg.method === "session/set_model" || msg.method === "session/set_config_option") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/cancel") {
    if (pendingPrompt) {
      const p = pendingPrompt;
      pendingPrompt = null;
      send({ jsonrpc: "2.0", id: p.id, result: { stopReason: "cancelled" } });
    }
  } else if (msg.id === 999 && msg.result) {
    permResolved = true;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp_sess_1",
        update: { sessionUpdate: "tool_call_update", toolCallId: "tc_1", name: "run_command", status: "failed" },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp_sess_1",
        update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "权限被拒，直接根据已有信息作答。\\n" } },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp_sess_1",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ACP 实时思考流验证成功" } },
      },
    });
    if (pendingPrompt) {
      const p = pendingPrompt;
      pendingPrompt = null;
      send({
        jsonrpc: "2.0",
        id: p.id,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 1200, outputTokens: 80, cachedReadTokens: 900, thoughtTokens: 320 },
        },
      });
    }
  } else if (msg.method === "session/prompt") {
    const promptText = msg.params?.prompt?.[0]?.text || "";
    pendingPrompt = { id: msg.id };
    if (promptText.includes("ABORT_ME")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "acp_sess_1",
          update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "正在长考准备被中止…\\n" } },
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp_sess_1",
        update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "第一段实时思考：分析问题背景。\\n" } },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp_sess_1",
        update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "第二段实时思考：对比三个备选方案。\\n" } },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp_sess_1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_1",
          name: "run_command",
          args: { CommandLine: "ls -la" },
          status: "in_progress",
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id: 999,
      method: "session/request_permission",
      params: {
        sessionId: "acp_sess_1",
        options: [
          { optionId: "allow_once", kind: "allow_once" },
          { optionId: "reject_once", kind: "reject_once" },
        ],
      },
    });
  }
});
`,
        { mode: 0o755 },
      );

      process.env.AGY_CLI_BIN = mockAcpPath;
      const liveThinkSnapshots: string[] = [];
      const acpRes = await runAgyCliTurn({
        model: "gemini-4-hydrogen-high",
        prompt: "测试 ACP 实时思考流",
        transport: "acp",
        onStep: (s) => {
          if (s.kind === "thinking" && s.outputPreview) {
            liveThinkSnapshots.push(s.outputPreview);
          }
        },
      });
      assert.equal(acpRes.ok, true, `Expected ACP turn ok, got: ${acpRes.error}`);
      assert.equal(acpRes.text, "ACP 实时思考流验证成功");
      assert.equal(acpRes.sessionId, "acp_sess_1");
      assert.equal(acpRes.cacheReadTokens, 900);
      assert.ok(
        liveThinkSnapshots.some(
          (snap) => snap.includes("第一段实时思考") && snap.includes("第二段实时思考"),
        ),
        `Expected live accumulated thought chunks, got: ${JSON.stringify(liveThinkSnapshots)}`,
      );
      assert.ok(
        acpRes.steps.some((s) => s.id === "agy_think_2" && s.outputPreview?.includes("权限被拒")),
        "Expected second thinking segment after tool permission soft-deny",
      );

      // Verify clean ACP session/cancel abort
      const acpAbortCtrl = new AbortController();
      setTimeout(() => acpAbortCtrl.abort(), 80);
      const acpAbortRes = await runAgyCliTurn({
        model: "gemini-4-hydrogen-high",
        prompt: "ABORT_ME",
        transport: "acp",
        signal: acpAbortCtrl.signal,
      });
      assert.equal(acpAbortRes.ok, false);
      assert.equal(acpAbortRes.aborted, true);
    } finally {
      disposeAgyAcpDaemons();
      if (prevBin === undefined) delete process.env.AGY_CLI_BIN;
      else process.env.AGY_CLI_BIN = prevBin;
      if (prevMockMode === undefined) delete process.env.MOCK_AGY_MODE;
      else process.env.MOCK_AGY_MODE = prevMockMode;
    }

    console.log("PASS: Summary/Handoff (Direct + 5-Member Group Rollup + Cache/Refresh) & Bridge (ACP Live Thinking + Stream-JSON + Timeout + Resume Fallback) verified!");
  } finally {
    kernel.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
