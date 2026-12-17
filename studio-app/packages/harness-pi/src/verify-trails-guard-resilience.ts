import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import {
  DEFAULT_TURN_IDLE_TIMEOUT_MS,
  DEFAULT_TURN_MAX_TIMEOUT_MS,
  isBenignToolProbeMiss,
} from "./gemini-cli.js";
import { disposeAgyAcpDaemons, runAgyAcpTurn } from "./agy-acp-client.js";
import { ChatSopEngine } from "./engine.js";
import { extractArtifactsFromMessage } from "../../web-chat/src/plugins/artifact-extractor.js";

async function main() {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-trails-resilience-"));
  const dataDir = path.join(tmpBase, "data");
  const hubDir = path.join(tmpBase, "hub");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(hubDir, { recursive: true });

  fs.writeFileSync(
    path.join(hubDir, "sop-workspace.yaml"),
    [
      'workspace_version: "0.3"',
      'name: "resilience-test-hub"',
      'trails_file: "trails.log"',
      "registry: {}",
      "masters: []",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(hubDir, "trails.log"),
    [
      "2026-12-11 | x | linkedin | 放弃注册真 LinkedIn，求职表单用 GitHub 主页顶替",
      "2026-12-11 | x | reddit | Account locked to read-only",
      "2026-12-11 | x | legacy-spam-gateway | Hard-inhibited legacy channel",
      "2026-12-11 | x | /private/forbidden-vault | Hard-inhibited local vault",
      "",
    ].join("\n"),
    "utf8",
  );

  const kernel = new SopKernel({
    dataDir,
    sopHubDir: hubDir,
    rolloverSoftTokenLimit: 60000,
    rolloverWindowTurns: 6,
  });
  const room = kernel.listRooms()[0] || kernel.createRoom({ kind: "direct", name: "测试搭档" });

  try {
    // 1. False-positive immunity tests (MUST BE ALLOWED)
    assert.equal(
      kernel.guardToolCall(room.id, "call_mcp_tool", {
        ServerName: "tedcub-memory",
        ToolName: "tedcub_search_chat_history",
        Arguments: { query: "命中 trails 硬抑制红线 [x] linkedin" },
      }).allowed,
      true,
      "tedcub-memory MCP search mentioning linkedin MUST NOT be blocked",
    );

    assert.equal(
      kernel.guardToolCall(room.id, "call_mcp_tool", {
        server_name: "sop-md",
        tool_name: "sop_smell",
        arguments: { query: "linkedin reddit" },
      }).allowed,
      true,
      "sop-md MCP tools mentioning linkedin/reddit MUST NOT be blocked",
    );

    assert.equal(
      kernel.guardToolCall(room.id, "call_mcp_tool", {
        raw: "partial frame containing linkedin before ToolName arrives",
      }).allowed,
      true,
      "Unresolved streaming call_mcp_tool frame MUST NOT false-block on platform slug",
    );

    assert.equal(
      kernel.guardToolCall(room.id, "call_mcp_tool", {
        ServerName: "agentlimb",
        ToolName: "javascript_eval",
        Arguments: {
          code: 'document.querySelector("input[name=linkedin]").value = "https://github.com/hooosberg";',
        },
      }).allowed,
      true,
      "Filling a linkedin form field on a legitimate job site with GitHub URL MUST NOT be blocked",
    );

    assert.equal(
      kernel.guardToolCall(room.id, "run_command", {
        CommandLine:
          'cd /tmp/repo && npx tsx -e \'console.log("testing reddit and linkedin guard logic")\'',
      }).allowed,
      true,
      "Local test/script run_command mentioning reddit/linkedin MUST NOT be blocked",
    );

    assert.equal(
      kernel.guardToolCall(room.id, "run_command", {
        CommandLine: 'rg -n "linkedin|reddit" packages/sop-kernel/src/kernel.ts',
      }).allowed,
      true,
      "Local rg/grep inspecting code for linkedin/reddit MUST NOT be blocked",
    );

    // Exact regression from Lin Zhiyuan's self-verification command containing test fixture URLs inside node -e
    assert.equal(
      kernel.guardToolCall(room.id, "run_command", {
        CommandLine: `sop-md --workspace /tmp/hub validate-graph && node --import tsx -e '
import { SopKernel } from "./kernel.ts";
const cases = [
  ["navigate", { url: "https://www.reddit.com/r/LocalLLaMA" }],
  ["run_command", { CommandLine: "curl -s https://www.reddit.com/api/submit" }],
];
console.log(cases.length);
'`,
      }).allowed,
      true,
      "Local inline node -e unit-test snippet with quoted fixture URLs MUST NOT false-block",
    );

    assert.equal(
      kernel.guardToolCall(room.id, "other", {
        command: 'rg -n "https://www.reddit.com" docs/',
      }).allowed,
      true,
      "Generic ACP permission kind ('other') carrying local rg command MUST classify as shell and allow",
    );

    // 2. True-positive enforcement tests (MUST BE BLOCKED with skip-not-abort hint)
    const navLinkedin = kernel.guardToolCall(room.id, "call_mcp_tool", {
      ServerName: "agentlimb",
      ToolName: "navigate",
      Arguments: { url: "https://www.linkedin.com/signup" },
    });
    assert.equal(navLinkedin.allowed, false, "Navigating directly to linkedin.com MUST be blocked");
    assert.ok(navLinkedin.reason?.includes("跳过"), "Block reason must instruct skipping rather than aborting");

    const jsNavReddit = kernel.guardToolCall(room.id, "call_mcp_tool", {
      ServerName: "agentlimb",
      ToolName: "javascript_eval",
      Arguments: { code: 'window.location.href = "https://old.reddit.com/r/macapps/submit";' },
    });
    assert.equal(jsNavReddit.allowed, false, "JS script redirecting to reddit.com MUST be blocked");

    const curlReddit = kernel.guardToolCall(room.id, "run_command", {
      CommandLine: "curl -X POST https://www.reddit.com/api/submit",
    });
    assert.equal(curlReddit.allowed, false, "curl to reddit.com MUST be blocked");

    const inlineFetchReddit = kernel.guardToolCall(room.id, "run_command", {
      CommandLine: `node -e "fetch('https://www.reddit.com/api/submit')"`,
    });
    assert.equal(inlineFetchReddit.allowed, false, "Inline node -e invoking fetch() to reddit.com MUST be blocked");

    const genericCurlReddit = kernel.guardToolCall(room.id, "other", {
      command: "curl -s https://www.reddit.com/r/macapps",
    });
    assert.equal(genericCurlReddit.allowed, false, "Generic ACP kind carrying curl to reddit.com MUST still be blocked");

    const flagBlocked = kernel.guardToolCall(room.id, "run_command", {
      CommandLine: "python3 post.py --endpoint=legacy-spam-gateway",
    });
    assert.equal(flagBlocked.allowed, false, "CLI --endpoint=legacy-spam-gateway MUST be blocked");

    const channelBlocked = kernel.guardToolCall(room.id, "run_channel_action", {
      target: "reddit",
      action: "post",
    });
    assert.equal(channelBlocked.allowed, false, "Explicit external channel tool targeting reddit MUST be blocked");

    const pathBlocked = kernel.guardToolCall(room.id, "read_file", {
      Path: "/private/forbidden-vault/secrets.json",
    });
    assert.equal(pathBlocked.allowed, false, "Path-like [x] target MUST still block read_file");

    // 3. Observational raw tool_call [x] hit MUST NOT kill the entire ACP turn via session/cancel!
    const stubPath = path.join(tmpBase, "fake-acp-nonfatal.mjs");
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
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "nonfatal_sess_1" } });
  } else if (msg.method === "session/cancel") {
    cancelled = true;
  } else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_hit",
          status: "in_progress",
          _meta: { toolName: "run_command" },
          rawInput: { CommandLine: "curl https://www.reddit.com/r/macapps" }
        }
      }
    });
    setTimeout(() => {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "已跳过红线项并完成其余全部任务。" }
          }
        }
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: cancelled ? "cancelled" : "end_turn" } });
    }, 80);
  }
});
`,
      { mode: 0o755 },
    );

    const acpRes = await runAgyAcpTurn(stubPath, {
      model: "stub",
      prompt: "Run multi-step task with one forbidden item",
      roomId: room.id,
      cwd: tmpBase,
      onRawToolCall: (ev) => {
        const dec = kernel.guardToolCall(room.id, ev.toolName, {
          ...ev.rawInput,
          command: ev.command,
          paths: ev.paths,
        });
        return { blocked: !dec.allowed, reason: dec.reason };
      },
    });
    assert.equal(acpRes.result.ok, true, "Non-fatal raw [x] guard hit MUST allow remaining turn work to complete");
    assert.ok(acpRes.result.text.includes("完成其余全部任务"), "Final assistant summary must survive");
    assert.ok(acpRes.result.steps.some((s) => s.state === "blocked"), "Blocked warning step must still be audited");

    // 3b. ACP permission reject_once -> cancelled sub-turn MUST expose sopGuardBlocked=true + preserved sessionId
    //     so TedcubEngine seamlessly resumes the SAME session to skip the single restricted item and finish remaining tasks!
    const permStubPath = path.join(tmpBase, "fake-acp-perm-sop-skip.mjs");
    fs.writeFileSync(
      permStubPath,
      `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingPromptId = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "perm_skip_sess_1" } });
  } else if (msg.method === "session/resume") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params?.sessionId || "perm_skip_sess_1" } });
  } else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    const text = (msg.params?.prompt || []).map((p) => p.text || "").join("\\n");
    if (text.includes("系统护栏自动续跑")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "已收到护栏提示，已跳过 Reddit 单项并圆满完成其余任务。" }
          }
        }
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    pendingPromptId = msg.id;
    // Simulate agy sending generic kind="other" on request_permission
    send({
      jsonrpc: "2.0",
      id: 901,
      method: "session/request_permission",
      params: {
        sessionId: sid,
        toolCall: {
          toolCallId: "tc_perm_1",
          kind: "other",
          rawInput: { CommandLine: "curl -s https://www.reddit.com/r/macapps" }
        },
        options: [
          { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
          { optionId: "reject_once", kind: "reject_once", name: "Reject" }
        ]
      }
    });
  } else if (msg.id === 901 && pendingPromptId !== null) {
    // Real agy behavior: receiving reject_once immediately cancels the current prompt turn with empty text!
    const pid = pendingPromptId;
    pendingPromptId = null;
    send({ jsonrpc: "2.0", id: pid, result: { stopReason: "cancelled" } });
  }
});
`,
      { mode: 0o755 },
    );

    let seenResolvedToolName = "";
    const firstTurn = await runAgyAcpTurn(permStubPath, {
      model: "stub",
      prompt: "Check reddit and finish local audit",
      roomId: room.id,
      cwd: tmpBase,
      onPermissionRequest: async (req) => {
        seenResolvedToolName = req.toolName;
        const sopDecision = kernel.guardToolCall(room.id, req.toolName, {
          ...(req.rawInput || {}),
          target: req.command || req.targetPaths?.[0] || req.detail || req.title,
          command: req.command,
          path: req.targetPaths?.[0],
        });
        if (!sopDecision.allowed) {
          return {
            allowed: false,
            decision: "deny_policy",
            reason: sopDecision.reason || "命中 SOP [x]",
            capability: "read",
            sopGuardBlocked: true,
          };
        }
        return { allowed: true, decision: "allow_policy", reason: "ok", capability: "read" };
      },
    });
    assert.equal(seenResolvedToolName, "run_command", "Generic kind='other' with command MUST resolve to run_command");
    assert.equal(firstTurn.result.ok, false);
    assert.equal(firstTurn.result.sopGuardBlocked, true, "ACP cancel from SOP [x] guard MUST set sopGuardBlocked=true");
    assert.ok(firstTurn.result.sopGuardReason?.includes("reddit"), "sopGuardReason must preserve exact trail target");
    assert.equal(firstTurn.result.sessionId, "perm_skip_sess_1");

    const resumedTurn = await runAgyAcpTurn(permStubPath, {
      model: "stub",
      prompt: `[系统护栏自动续跑] 原因：${firstTurn.result.sopGuardReason}`,
      roomId: room.id,
      existingSessionId: firstTurn.result.sessionId,
      cwd: tmpBase,
    });
    assert.equal(resumedTurn.result.ok, true, "Auto-continued turn on same session MUST succeed");
    assert.ok(resumedTurn.result.text.includes("跳过 Reddit 单项"), "Auto-continued turn must complete remaining tasks");

    // 4. Benign recoverable tool retry classification
    assert.equal(
      isBenignToolProbeMiss(
        "edit_file",
        "target content not found in the file; the Target must exactly match",
      ),
      true,
    );
    assert.equal(
      isBenignToolProbeMiss(
        "read_file",
        "declaring permissions: failed to parse path: prototype/src/a.ts must be an absolute path",
      ),
      true,
    );
    assert.equal(
      isBenignToolProbeMiss(
        "read_file",
        "invalid line range: StartLine 350 is greater than EndLine 120",
      ),
      true,
    );
    assert.equal(
      isBenignToolProbeMiss(
        "call_mcp_tool",
        'agentlimb:tabs_context — Target browser "old" not found. Connected authorized browsers: "Main" (id: Profile-1).',
      ),
      true,
    );
    assert.equal(
      isBenignToolProbeMiss("call_mcp_tool", "agentlimb:javascript_eval — tool timed out after 65000ms"),
      false,
      "Real MCP timeouts must remain real errors",
    );

    // 5. Internal noisy artifact filtering (no `output.txt` chips under bubbles)
    const extracted = extractArtifactsFromMessage({
      id: "m1",
      segmentId: "seg1",
      role: "assistant",
      estimatedTokens: 32,
      content: "报告已生成：`/Users/demo/project/report.md`，中间日志在 `/Users/demo/.gemini/antigravity/brain/abc/.system_generated/steps/99/output.txt`",
      createdAt: new Date().toISOString(),
      meta: {
        steps: [
          {
            id: "s1",
            kind: "tool",
            title: "执行终端命令",
            detail: "ls",
            outputPreview: "saved to /Users/demo/.gemini/antigravity/brain/abc/.system_generated/steps/100/output.txt",
            state: "done",
          },
        ],
      },
    });
    assert.deepEqual(
      extracted.map((a) => a.label),
      ["report.md"],
      "Internal .gemini/brain/.system_generated/output.txt MUST be filtered out while keeping real artifacts",
    );

    // 6. Timeout defaults sanity
    assert.equal(DEFAULT_TURN_IDLE_TIMEOUT_MS, 300_000);
    assert.equal(DEFAULT_TURN_MAX_TIMEOUT_MS, 2_700_000);

    // 7. End-to-end Engine resilience for BOTH real-world self-iteration interruptions:
    //    7a) Single `**/.env` policy firewall hit (`deny_policy` -> ACP reject_once -> cancelled)
    //        MUST auto-continue on the same session and complete remaining work instead of aborting!
    //    7b) Upstream `idle` timeout after completed tools MUST record non-zero fallback tokens
    //        AND auto-recover once (`idle_timeout_recover_1`) to deliver final response!
    {
      const e2eStubPath = path.join(tmpBase, "fake-acp-e2e-resilience.mjs");
      fs.writeFileSync(
        e2eStubPath,
        `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingPromptId = null;
let lastPromptKind = "";
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "e2e_resil_sess_1" } });
  } else if (msg.method === "session/resume") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params?.sessionId || "e2e_resil_sess_1" } });
  } else if (msg.method === "session/set_model" || msg.method === "session/set_config_option") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/cancel") {
    if (pendingPromptId !== null) {
      const pid = pendingPromptId;
      pendingPromptId = null;
      send({ jsonrpc: "2.0", id: pid, result: { stopReason: "cancelled" } });
    }
  } else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    const text = (msg.params?.prompt || []).map((p) => p.text || "").join("\\n");
    if (text.includes("系统安全策略跳过续跑") || text.includes("System Policy Auto-Continue")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "已避开 .env 敏感路径并圆满完成其余排查任务。" }
          }
        }
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text.includes("系统断流自动续接") || text.includes("System Auto-Resume After Idle Stall")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "断流后已无缝续接并汇总全部改动。" }
          }
        }
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text.includes("TRIGGER_IDLE_AFTER_TOOL")) {
      lastPromptKind = "idle";
      pendingPromptId = msg.id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_done_1",
            status: "in_progress",
            _meta: { toolName: "edit_file" },
            rawInput: { Path: "/tmp/demo-edit.ts" }
          }
        }
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_done_1",
            status: "completed",
            _meta: { toolName: "edit_file" },
            rawOutput: { text: "edited ok" }
          }
        }
      });
      // Intentionally stay silent to trigger idleTimeoutMs!
      return;
    }
    // Default: simulate completing 1 tool, then requesting permission on **/.env
    lastPromptKind = "env";
    pendingPromptId = msg.id;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc_pre_1",
          status: "completed",
          _meta: { toolName: "read_file" },
          rawInput: { Path: "/tmp/demo-safe.ts" },
          rawOutput: { text: "ok" }
        }
      }
    });
    send({
      jsonrpc: "2.0",
      id: 955,
      method: "session/request_permission",
      params: {
        sessionId: sid,
        toolCall: {
          toolCallId: "tc_env_1",
          kind: "other",
          rawInput: { CommandLine: "grep -E PORT /tmp/demo-data/.env" }
        },
        options: [
          { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
          { optionId: "reject_once", kind: "reject_once", name: "Reject" }
        ]
      }
    });
  } else if (msg.id === 955 && pendingPromptId !== null) {
    const pid = pendingPromptId;
    pendingPromptId = null;
    send({ jsonrpc: "2.0", id: pid, result: { stopReason: "cancelled" } });
  }
});
`,
        { mode: 0o755 },
      );

      // 7a-unit: runAgyAcpTurn exposes policyGuardBlocked=true on **/.env deny_policy
      const engineForTest = new ChatSopEngine(kernel, {
        mode: "gemini-cli",
        model: "gemini-4-hydrogen-high",
      });
      const envRoom = kernel.createRoom({ kind: "direct", name: "策略拦截续跑验证" });
      const prevAgyBin = process.env.AGY_CLI_BIN;
      const prevTransport = process.env.CHAT_SOP_AGY_TRANSPORT;
      const prevIdleEnv = process.env.AGY_IDLE_TIMEOUT_MS;
      process.env.AGY_CLI_BIN = e2eStubPath;
      process.env.CHAT_SOP_AGY_TRANSPORT = "acp";
      try {
        const policyTurn = await engineForTest.sendMessage(envRoom.id, "Check safe file and inspect config");
        assert.ok(
          policyTurn.assistantMessage.content.includes("圆满完成其余排查任务"),
          `Expected auto-continued policy reply, got: ${policyTurn.assistantMessage.content} | steps=${policyTurn.steps.map((s) => `${s.id}:${s.state}`).join(",")}`,
        );
        assert.ok(
          policyTurn.steps.some((s) => s.id === "policy_guard_continue_1"),
          "Expected policy_guard_continue_1 timeline step",
        );

        // 7b: runAgyAcpTurn timeout fallback tokens + ChatSopEngine idle recovery
        const directTimeout = await runAgyAcpTurn(e2eStubPath, {
          model: "stub",
          prompt: "TRIGGER_IDLE_AFTER_TOOL",
          roomId: envRoom.id,
          cwd: tmpBase,
          idleTimeoutMs: 120,
          maxTimeoutMs: 2_000,
        });
        assert.equal(directTimeout.result.timedOut, true);
        assert.equal(directTimeout.result.timeoutReason, "idle");
        assert.ok(
          directTimeout.result.inputTokens > 0,
          `Timeout turn MUST record non-zero fallback inputTokens, got ${directTimeout.result.inputTokens}`,
        );

        // Engine-level idle auto-recovery with short idle timeout
        const idleRoom = kernel.createRoom({ kind: "direct", name: "超时续接验证" });
        process.env.AGY_IDLE_TIMEOUT_MS = "180";
        const engineRecoveryRes = await engineForTest.sendMessage(
          idleRoom.id,
          "TRIGGER_IDLE_AFTER_TOOL",
        );
        assert.ok(
          engineRecoveryRes.assistantMessage.content.includes("无缝续接并汇总全部改动"),
          `Expected idle auto-recovery reply, got: ${engineRecoveryRes.assistantMessage.content}`,
        );
        assert.ok(
          engineRecoveryRes.steps.some((s) => s.id === "idle_timeout_recover_1"),
          "Expected idle_timeout_recover_1 timeline step",
        );
      } finally {
        if (prevAgyBin === undefined) delete process.env.AGY_CLI_BIN;
        else process.env.AGY_CLI_BIN = prevAgyBin;
        if (prevTransport === undefined) delete process.env.CHAT_SOP_AGY_TRANSPORT;
        else process.env.CHAT_SOP_AGY_TRANSPORT = prevTransport;
        if (prevIdleEnv === undefined) delete process.env.AGY_IDLE_TIMEOUT_MS;
        else process.env.AGY_IDLE_TIMEOUT_MS = prevIdleEnv;
      }
    }

    console.log("PASS: All 7 trails-guard resilience, policy/idle auto-recovery & artifact-hygiene checks passed!");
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
