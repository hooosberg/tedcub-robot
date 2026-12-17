import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HarnessAuthManager } from "@chat-sop/harness-auth";
import { SopKernel } from "@chat-sop/sop-kernel";
import { createDefaultProviderRegistry } from "@chat-sop/provider-plugins";
import { disposeAgyAcpDaemons, runAgyAcpTurn } from "./agy-acp-client.js";
import { ChatSopEngine } from "./engine.js";
import { isBenignToolProbeMiss } from "./gemini-cli.js";
import {
  buildBuiltinSkillsCatalogPrompt,
  BUILTIN_SKILLS_PLUGIN_ID,
  createDefaultTurnContextRegistry,
  SQUAD_DELEGATE_MARKER,
} from "./context-plugins/index.js";
import {
  getPiCapabilitiesSnapshot,
  listBuiltinSkills,
  resolveBuiltinSkillsDir,
} from "./capabilities.js";
import { resolveToolProfile } from "./tools.js";

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-auth-test-"));
  const allowedDir = path.join(tmpDir, "allowed-workspace");
  const outsideDir = path.join(tmpDir, "outside-docs");
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  // 1. Verify ProviderPluginRegistry boundary (external-agent vs model-api)
  const registry = createDefaultProviderRegistry();
  const plugins = registry.list();
  assert.equal(plugins.length, 10, "Should register 10 built-in provider plugins");
  assert.equal(registry.get("gemini-cli")?.kind, "external-agent");
  assert.equal(registry.get("gemini-robotics")?.kind, "model-api");
  assert.equal(registry.get("openai-compatible")?.kind, "model-api");
  assert.equal(registry.get("ninerouter")?.kind, "model-api");
  assert.equal(registry.get("zengate")?.kind, "model-api");
  assert.equal(registry.get("ollama")?.kind, "model-api");
  const nrIdx = plugins.findIndex((p) => p.id === "ninerouter");
  const zgIdx = plugins.findIndex((p) => p.id === "zengate");
  assert.ok(nrIdx >= 0 && zgIdx > nrIdx, "9Router must be ordered ahead of ZenGate fallback");

  // 2. Verify HarnessAuthManager rules (Codex + OpenCode)
  const auth = new HarnessAuthManager({
    dataDir: tmpDir,
    defaultAllowedDirectories: [allowedDir],
  });

  // 2.0 Fresh install MUST default to conservative read-only (blocks file edits!)
  const initialPolicy = auth.getPolicy();
  assert.equal(initialPolicy.preset, "readonly", "Fresh install must default to readonly preset");
  assert.equal(
    initialPolicy.sandboxMode,
    "read-only",
    "Fresh install must default to read-only sandboxMode",
  );
  const freshEditRes = await auth.authorize({
    roomId: "room_1",
    source: "harness-pi",
    toolName: "write_file",
    title: "写入文件",
    targetPaths: [path.join(allowedDir, "demo.txt")],
  });
  assert.equal(freshEditRes.allowed, false, "Default readonly policy must deny file edits");
  assert.equal(freshEditRes.decision, "deny_policy", "Default readonly policy must hard-deny edits");

  // 2.0b Fine-grained capability overrides MUST actually take effect on both readonly and full-auto presets
  auth.updatePolicy({ capabilities: { ...auth.getPolicy().capabilities, edit: "allow" } });
  const overriddenEditRes = await auth.authorize({
    roomId: "room_1",
    source: "harness-pi",
    toolName: "write_file",
    title: "写入文件",
    targetPaths: [path.join(allowedDir, "demo.txt")],
  });
  assert.equal(
    overriddenEditRes.allowed,
    true,
    "Explicitly enabling edit under readonly preset must take effect",
  );
  auth.applyPreset("full-auto");
  auth.updatePolicy({ capabilities: { ...auth.getPolicy().capabilities, edit: "deny" } });
  const overriddenFullAutoEditRes = await auth.authorize({
    roomId: "room_1",
    source: "harness-pi",
    toolName: "write_file",
    title: "写入文件",
    targetPaths: [path.join(allowedDir, "demo.txt")],
  });
  assert.equal(
    overriddenFullAutoEditRes.allowed,
    false,
    "Explicitly denying edit under full-auto preset must take effect",
  );

  // 2a. Sensitive path always denied (even in full-auto!)
  auth.applyPreset("full-auto");
  const sshRes = await auth.authorize({
    roomId: "room_1",
    source: "agy-acp",
    toolName: "read_file",
    title: "读取文件",
    targetPaths: ["~/.ssh/id_rsa"],
  });
  assert.equal(sshRes.allowed, false, "Sensitive path ~/.ssh must ALWAYS be denied");

  const rmRes = await auth.authorize({
    roomId: "room_1",
    source: "agy-acp",
    toolName: "run_command",
    title: "执行终端命令",
    command: "rm -rf /tmp/everything && rm -rf /",
  });
  assert.equal(rmRes.allowed, false, "Destructive rm -rf / must ALWAYS be denied");

  const rmRootWildcardRes = await auth.authorize({
    roomId: "room_1",
    source: "agy-acp",
    toolName: "run_command",
    title: "执行终端命令",
    command: "rm -rf /*",
  });
  assert.equal(rmRootWildcardRes.allowed, false, "Destructive rm -rf /* must ALWAYS be denied");

  const rmHomeRes = await auth.authorize({
    roomId: "room_1",
    source: "agy-acp",
    toolName: "run_command",
    title: "执行终端命令",
    command: "rm -rf ~/*",
  });
  assert.equal(rmHomeRes.allowed, false, "Destructive rm -rf ~/* must ALWAYS be denied");

  const rmSafeTmpRes = await auth.authorize({
    roomId: "room_1",
    source: "agy-acp",
    toolName: "run_command",
    title: "执行终端命令",
    command: "rm -rf /tmp/tedcub_diff_check && node scripts/export-oss.mjs --target /tmp/tedcub_diff_check",
  });
  assert.equal(rmSafeTmpRes.allowed, true, "Scoped rm -rf /tmp/tedcub_diff_check in full-auto must NOT trigger root-delete false positive");

  const rmSafeHomeSubRes = await auth.authorize({
    roomId: "room_1",
    source: "agy-acp",
    toolName: "run_command",
    title: "执行终端命令",
    command: "rm -rf ~/Library/Caches/tedcub-test-tmp",
  });
  assert.equal(rmSafeHomeSubRes.allowed, true, "Scoped rm -rf ~/subdir in full-auto must NOT trigger home-delete false positive");

  // 2a-bis. Non-secret .env templates (.env.example/.env.sample/.env.template) must NOT be falsely blocked,
  // while actual secret files (.env / .env.local / .env.production) remain hard-denied!
  for (const tpl of [".env.example", ".env.sample", ".env.template", ".env.local.example"]) {
    const tplRes = await auth.authorize({
      roomId: "room_1",
      source: "agy-acp",
      toolName: "read_file",
      title: "读取模板文件",
      targetPaths: [path.join(allowedDir, tpl)],
    });
    assert.equal(tplRes.allowed, true, `Non-secret template ${tpl} should be allowed`);
  }
  for (const sec of [".env", ".env.local", ".env.production"]) {
    const secRes = await auth.authorize({
      roomId: "room_1",
      source: "agy-acp",
      toolName: "read_file",
      title: "读取密钥文件",
      targetPaths: [path.join(allowedDir, sec)],
    });
    assert.equal(secRes.allowed, false, `Sensitive ${sec} must ALWAYS be denied`);
  }

  assert.equal(
    isBenignToolProbeMiss("read_file", "file does not exist"),
    true,
    "Optional file probe miss should not scream error",
  );
  assert.equal(
    isBenignToolProbeMiss("run_command", "Command exited with code 1"),
    false,
    "Non-zero command failure must remain error",
  );

  // 2b. Switch back to recommended `workspace` preset
  auth.applyPreset("workspace");

  // Safe ls inside allowedDir -> auto-allowed
  const insideLs = await auth.authorize({
    roomId: "room_1",
    source: "agy-acp",
    toolName: "run_command",
    title: "执行终端命令",
    command: `ls -la "${allowedDir}"`,
  });
  assert.equal(insideLs.allowed, true, "Safe ls inside allowedDir should auto-allow");

  // 2c. Command outside allowedDir -> pauses, emits pending request, resumes on allow_session
  let capturedReqId = "";
  const outsidePromise = auth.authorize(
    {
      roomId: "room_1",
      source: "agy-acp",
      toolName: "run_command",
      title: "执行终端命令",
      command: `ls -la "${outsideDir}"`,
    },
    {
      onPending: (req) => {
        capturedReqId = req.requestId;
        assert.equal(auth.listPending("room_1").length, 1);
        setTimeout(() => {
          auth.resolveRequest(req.requestId, "allow_session");
        }, 15);
      },
    },
  );
  const outsideRes = await outsidePromise;
  assert.ok(capturedReqId, "Outside directory access must trigger interactive approval");
  assert.equal(outsideRes.allowed, true);
  assert.equal(outsideRes.decision, "allow_session");

  // Second call in same room -> auto-allowed via session grant without prompting
  let promptedAgain = false;
  const secondOutsideRes = await auth.authorize(
    {
      roomId: "room_1",
      source: "agy-acp",
      toolName: "run_command",
      title: "执行终端命令",
      command: `ls -la "${outsideDir}"`,
    },
    {
      onPending: () => {
        promptedAgain = true;
      },
    },
  );
  assert.equal(promptedAgain, false, "allow_session should avoid reprompting in same room");
  assert.equal(secondOutsideRes.allowed, true);

  // 3. End-to-end ACP mock daemon test reproducing "顾明远" permission flow (Approve vs Deny)
  const mockBin = path.join(tmpDir, "mock-agy-perm.mjs");
  fs.writeFileSync(
    mockBin,
    `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
let nextReqId = 900;
let pendingPromptId = null;
let pendingSessionId = "sess_perm_1";

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: pendingSessionId } }) + "\\n");
  } else if (msg.method === "session/set_model") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  } else if (msg.method === "session/prompt") {
    pendingPromptId = msg.id;
    const permId = nextReqId++;
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: permId,
      method: "session/request_permission",
      params: {
        sessionId: pendingSessionId,
        toolCall: {
          toolCallId: "tc_1",
          kind: "execute",
          title: "Run ls",
          _meta: { toolName: "run_command" },
          rawInput: { CommandLine: 'ls -la "${outsideDir}"' }
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
          { optionId: "reject_once", name: "Reject", kind: "reject_once" }
        ]
      }
    }) + "\\n");
  } else if (msg.id && msg.result && msg.result.outcome) {
    const opt = msg.result.outcome.optionId;
    if (opt === "allow_once" || opt === "allow_always") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: pendingSessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "已通过授权并读取目录成功！" } }
        }
      }) + "\\n");
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } }) + "\\n");
    } else {
      // Simulate real agy behavior: returns empty turn on reject_once!
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } }) + "\\n");
    }
  }
});
`,
    { mode: 0o755 },
  );

  // 3a. User clicks "允许本次" -> ACP completes cleanly!
  const approveOutcome = await runAgyAcpTurn(mockBin, {
    model: "gemini-4-hydrogen-high",
    prompt: "查看收入文档",
    onPermissionRequest: async (req) =>
      await auth.authorize(
        {
          roomId: "room_approve",
          source: "agy-acp",
          toolName: req.toolName,
          title: req.title,
          detail: req.detail,
          command: req.command,
          targetPaths: req.targetPaths,
        },
        {
          onPending: (pending) => {
            setTimeout(() => auth.resolveRequest(pending.requestId, "allow_once"), 15);
          },
        },
      ),
  });
  assert.equal(approveOutcome.result.ok, true, "Approved ACP turn must succeed");
  assert.equal(approveOutcome.result.text, "已通过授权并读取目录成功！");

  // 3b. User clicks "拒绝" -> returns clear explanation (not "ACP 未返回文本内容")
  const denyOutcome = await runAgyAcpTurn(mockBin, {
    model: "gemini-4-hydrogen-high",
    prompt: "查看收入文档",
    onPermissionRequest: async (req) =>
      await auth.authorize(
        {
          roomId: "room_deny",
          source: "agy-acp",
          toolName: req.toolName,
          title: req.title,
          detail: req.detail,
          command: req.command,
          targetPaths: req.targetPaths,
        },
        {
          onPending: (pending) => {
            setTimeout(() => auth.resolveRequest(pending.requestId, "deny"), 15);
          },
        },
      ),
  });
  assert.equal(denyOutcome.result.ok, false);
  assert.equal(denyOutcome.result.permissionDenied, true);
  assert.match(denyOutcome.result.error || "", /未获授权/);

  // 4. Verify removable `squad-dispatch` context plugin (zero overhead, toggleable, depth=1 locked)
  const ctxReg = createDefaultTurnContextRegistry();
  const mockPersona: any = {
    id: "p_director",
    name: "周景行 · 导演",
    avatar: "🎬",
    role: "导演",
    systemPrompt: "你是导演",
    accentColor: "#111",
    profileInitialized: true,
  };
  const mockRoom: any = {
    id: "room_dir",
    kind: "direct",
    name: "周景行 · 导演",
    personas: [mockPersona],
    authState: {
      preset: "workspace",
      capabilities: { orchestrate: "allow" },
      autoBindFocusDir: true,
      updatedAt: new Date().toISOString(),
    },
  };
  const baseInput: any = {
    kernel: { listRooms: () => [] },
    summaryService: { getLightweightRoomSummary: () => null },
    roomId: "room_dir",
    room: mockRoom,
    activePersona: mockPersona,
    disabledPluginIds: ["resource-traffic-light"],
  };

  // 4a. Normal turn -> 0 tokens injected
  const normalCollect = ctxReg.collect({ ...baseInput, userText: "这部片子开场节奏怎么调？" });
  assert.equal(normalCollect.contributions.length, 0, "Normal turn must have zero squad overhead");

  // 4b. Explicit squad delegation intent -> injects `tedcub-squad` protocol block
  const squadCollect = ctxReg.collect({
    ...baseInput,
    userText: "帮我捏几个分角色（剪辑师、收音师、字幕）分派一下任务",
  });
  assert.equal(squadCollect.contributions.length, 1);
  assert.equal(squadCollect.contributions[0].pluginId, "squad-dispatch");
  assert.match(squadCollect.combinedPromptBlock, /tedcub-squad/);

  // 4c. UI plugin toggled OFF (`disabledPluginIds: ["squad-dispatch"]`) -> 100% bypassed
  const disabledCollect = ctxReg.collect({
    ...baseInput,
    userText: "帮我捏几个分角色分派任务",
    disabledPluginIds: ["squad-dispatch", "resource-traffic-light"],
  });
  assert.equal(disabledCollect.contributions.length, 0, "Disabled UI plugin must inject nothing");

  // 4d. Depth-1 hard lock: sub-delegate persona cannot recursively spawn another squad
  const subDelegateCollect = ctxReg.collect({
    ...baseInput,
    activePersona: {
      ...mockPersona,
      systemPrompt: `你是剪辑师\n${SQUAD_DELEGATE_MARKER}`,
    },
    userText: "帮我再捏几个子角色分派一下任务",
  });
  assert.equal(
    subDelegateCollect.contributions.length,
    0,
    "Delegated sub-persona must be locked at depth=1",
  );

  // 4d-2. Regular employee (non-manager) cannot initiate group creation / squad delegation
  const employeeRoom: any = {
    id: "room_emp",
    kind: "direct",
    name: "普通员工 · 剪辑",
    personas: [mockPersona],
    authState: {
      preset: "workspace",
      capabilities: { orchestrate: "deny" },
      autoBindFocusDir: true,
      updatedAt: new Date().toISOString(),
    },
  };
  const employeeSquadCollect = ctxReg.collect({
    ...baseInput,
    roomId: employeeRoom.id,
    room: employeeRoom,
    userText: "帮我拉个群分派一下任务",
  });
  assert.equal(
    employeeSquadCollect.contributions.length,
    0,
    "Regular employee must NOT receive squad/group-creation protocol",
  );

  // 4e. Manual group with `@所有人` seen through direct room `parentGroup` -> injects 3-way routing & separates Lead from teammates
  const teammateA: any = {
    id: "p_ui",
    name: "林书瑶 · UI审核",
    avatar: "🎨",
    role: "UI审核",
    bio: "界面规范与截图",
    systemPrompt: "你是UI审核",
    accentColor: "#222",
    profileInitialized: true,
  };
  const teammateB: any = {
    id: "p_asc",
    name: "陈墨 · 苹果合规",
    avatar: "🛡️",
    role: "合规",
    bio: "App Store 审核条款",
    systemPrompt: "你是苹果合规审核",
    accentColor: "#333",
    profileInitialized: true,
  };
  const manualGroupRoom: any = {
    id: "room_manual_grp",
    kind: "group",
    name: "苹果上架手拉群",
    personas: [mockPersona, teammateA, teammateB],
  };
  const groupBroadcastCollect = ctxReg.collect({
    ...baseInput,
    room: mockRoom,
    parentGroup: manualGroupRoom,
    userText: "@所有人 帮我审一下这个苹果上架版本，有没有什么坑？",
    locale: "zh-CN",
  });
  assert.equal(groupBroadcastCollect.contributions.length, 1);
  assert.match(groupBroadcastCollect.combinedPromptBlock, /当前主控（你自己）：周景行 · 导演/);
  assert.match(groupBroadcastCollect.combinedPromptBlock, /林书瑶 · UI审核/);
  assert.match(groupBroadcastCollect.combinedPromptBlock, /陈墨 · 苹果合规/);
  assert.match(groupBroadcastCollect.combinedPromptBlock, /tedcub-review/);
  assert.match(groupBroadcastCollect.combinedPromptBlock, /tedcub-squad/);

  // 4f. Multi-manager peer group: injects peer-manager guardrail & suppresses autoExecute
  const peerManagerRoom: any = {
    id: "room_peer_mgr_b",
    kind: "direct",
    primaryPersonaId: teammateA.id,
    personas: [teammateA],
    authState: {
      preset: "workspace",
      capabilities: { orchestrate: "allow" },
      autoBindFocusDir: true,
      updatedAt: new Date().toISOString(),
    },
  };
  const multiManagerGroup: any = {
    id: "room_multi_mgr_grp",
    kind: "group",
    name: "双主管平等会商群",
    personas: [mockPersona, teammateA],
  };
  const multiManagerCollect = ctxReg.collect({
    ...baseInput,
    kernel: { listRooms: () => [mockRoom, peerManagerRoom, multiManagerGroup] },
    room: mockRoom,
    parentGroup: multiManagerGroup,
    userText: "@所有人 帮我一起讨论下方案",
    locale: "zh-CN",
  });
  assert.equal(multiManagerCollect.contributions.length, 1);
  assert.match(multiManagerCollect.combinedPromptBlock, /平级主管协作红线/);
  assert.equal(
    multiManagerCollect.combinedPromptBlock.includes('"autoExecute": true'),
    false,
    "Multi-manager peer group must NOT default to autoExecute: true",
  );

  // 5. Verify built-in exclusive skills discovery, read-only auth whitelist & zero-overhead catalog plugin
  const builtinDir = resolveBuiltinSkillsDir();
  assert.ok(builtinDir, "Built-in skills directory must resolve");
  const builtinSkills = listBuiltinSkills();
  assert.ok(
    builtinSkills.some((s) => s.name === "app-screenshot-studio" && s.source === "builtin"),
    "Built-in app-screenshot-studio skill must be discovered",
  );
  const capSnap = getPiCapabilitiesSnapshot();
  assert.ok(
    capSnap.skills.some((s) => s.name === "app-screenshot-studio"),
    "getPiCapabilitiesSnapshot must include app-screenshot-studio",
  );

  const catalogPrompt = buildBuiltinSkillsCatalogPrompt("zh-CN");
  assert.match(catalogPrompt, /app-screenshot-studio/);
  assert.equal(
    buildBuiltinSkillsCatalogPrompt("zh-CN", [BUILTIN_SKILLS_PLUGIN_ID]),
    "",
    "Disabled builtin-skills-catalog plugin must return empty catalog",
  );
  assert.equal(
    resolveToolProfile("帮我给第三方软件做一个鼠标点哪点哪的截图教程", mockRoom),
    "work",
    "Screenshot/tutorial turn must upgrade tool profile to 'work' for read_file access",
  );

  const roAuth = new HarnessAuthManager({
    dataDir: path.join(tmpDir, "ro-auth"),
    defaultAllowedDirectories: [allowedDir],
    readOnlyAllowedDirectories: [builtinDir!],
  });
  const readSkillRes = await roAuth.authorize({
    roomId: "room_ro",
    source: "harness-pi",
    toolName: "read_file",
    capability: "read",
    title: "read_file",
    targetPaths: [path.join(builtinDir!, "app-screenshot-studio", "SKILL.md")],
  });
  assert.equal(readSkillRes.allowed, true, "Reading built-in skill must auto-allow");

  // Under fresh default readonly, editing built-in skill is immediately hard-denied
  const editSkillReadonlyRes = await roAuth.authorize({
    roomId: "room_ro",
    source: "harness-pi",
    toolName: "write_file",
    capability: "edit",
    title: "write_file",
    targetPaths: [path.join(builtinDir!, "app-screenshot-studio", "SKILL.md")],
  });
  assert.equal(editSkillReadonlyRes.allowed, false);
  assert.equal(editSkillReadonlyRes.decision, "deny_policy");

  // Even after upgrading to workspace mode, editing built-in skill must still require approval
  roAuth.applyPreset("workspace");
  let editSkillPrompted = false;
  const editSkillRes = await roAuth.authorize(
    {
      roomId: "room_ro",
      source: "harness-pi",
      toolName: "write_file",
      capability: "edit",
      title: "write_file",
      targetPaths: [path.join(builtinDir!, "app-screenshot-studio", "SKILL.md")],
    },
    {
      onPending: (req) => {
        editSkillPrompted = true;
        setTimeout(() => roAuth.resolveRequest(req.requestId, "deny"), 10);
      },
    },
  );
  assert.equal(editSkillPrompted, true, "Editing built-in skill must still require approval");
  assert.equal(editSkillRes.allowed, false);

  // 6. Verify Per-Room Authorization Isolation, Persistence, State-Linked Focus Dirs & Squad Inheritance
  const perRoomDataDir = path.join(tmpDir, "per-room-auth");
  const hubDirC = path.join(tmpDir, "hub-c");
  const projDirC = path.join(tmpDir, "proj-c-focused");
  fs.mkdirSync(hubDirC, { recursive: true });
  fs.mkdirSync(projDirC, { recursive: true });
  fs.writeFileSync(
    path.join(hubDirC, "sop-workspace.yaml"),
    `version: "0.3"\nmounts:\n  proj_c: "${projDirC}"\n`,
    "utf-8",
  );
  fs.writeFileSync(path.join(projDirC, "package.json"), "{}\n", "utf-8");
  const kernel1 = new SopKernel({
    dataDir: perRoomDataDir,
    sopHubDir: hubDirC,
    rolloverSoftTokenLimit: 12_000,
    rolloverWindowTurns: 6,
  });
  const engine1 = new ChatSopEngine(kernel1, { mode: "demo" });

  // Global default preset starts as readonly; Room A is set to full-auto, Room B to readonly
  const { room: roomA } = kernel1.createDirectRoomFromPrompt("Room A Auto", "zh-CN", {
    authState: { preset: "full-auto", autoBindFocusDir: true, updatedAt: new Date().toISOString() },
  });
  const { room: roomB } = kernel1.createDirectRoomFromPrompt("Room B Readonly", "zh-CN", {
    authState: { preset: "readonly", autoBindFocusDir: true, updatedAt: new Date().toISOString() },
  });

  // Changing global default template for new chats must NOT alter Room A or Room B
  engine1.authManager.applyPreset("workspace");
  assert.equal(engine1.getRoomAuthSnapshot(roomA.id)?.authState.preset, "full-auto");
  assert.equal(engine1.getRoomAuthSnapshot(roomB.id)?.authState.preset, "readonly");

  const editA = await engine1.authManager.authorize({
    roomId: roomA.id,
    source: "harness-pi",
    toolName: "write_file",
    title: "write_file",
    targetPaths: [path.join(allowedDir, "a.txt")],
  });
  assert.equal(editA.allowed, true, "Room A (full-auto) must allow edits independently");

  const editB = await engine1.authManager.authorize({
    roomId: roomB.id,
    source: "harness-pi",
    toolName: "write_file",
    title: "write_file",
    targetPaths: [path.join(allowedDir, "b.txt")],
  });
  assert.equal(editB.allowed, false, "Room B (readonly) must block edits even when global default is workspace");

  // Persisted allow_session in Room B must survive server/engine restart!
  engine1.updateRoomAuth(roomB.id, { preset: "workspace" });
  const bashBPromise = engine1.authManager.authorize(
    {
      roomId: roomB.id,
      source: "harness-pi",
      toolName: "run_command",
      capability: "bash",
      title: "run_command",
      command: "npm test",
    },
    {
      onPending: (req) => {
        setTimeout(() => engine1.authManager.resolveRequest(req.requestId, "allow_session"), 10);
      },
    },
  );
  const bashBRes = await bashBPromise;
  assert.equal(bashBRes.allowed, true);

  // State-linked focus dir: registering a file asset in Room C auto-binds projDirC for Room C only
  const { room: roomC } = kernel1.createDirectRoomFromPrompt("Room C Focused", "zh-CN", {
    authState: { preset: "workspace", autoBindFocusDir: true, updatedAt: new Date().toISOString() },
  });
  kernel1.registerAsset(roomC.id, {
    kind: "file",
    label: "package.json",
    location: path.join(projDirC, "package.json"),
  });
  const snapC = engine1.getRoomAuthSnapshot(roomC.id);
  assert.ok(
    snapC?.focusedDirs.some((d) => fs.realpathSync(d) === fs.realpathSync(projDirC)),
    "Room C live state must auto-bind focused project root",
  );
  const readC = await engine1.authManager.authorize({
    roomId: roomC.id,
    source: "harness-pi",
    toolName: "read_file",
    capability: "read",
    title: "read_file",
    targetPaths: [path.join(projDirC, "package.json")],
  });
  assert.equal(readC.allowed, true, "Read inside Room C's focused project dir must auto-allow");

  // Squad group inheritance: sub-room without custom authState inherits parent group's authState
  const leadPersona = kernel1.createPersona({
    name: "测试主控",
    role: "主控",
    systemPrompt: "主控",
  });
  const groupRoom = kernel1.createGroupFromPersonas({
    name: "测试协作群",
    personaIds: [leadPersona.id],
    authState: { preset: "full-auto", autoBindFocusDir: true, updatedAt: new Date().toISOString() },
  });
  const subDirect = kernel1.ensureDirectRoomForPersona(leadPersona.id, groupRoom.id);
  assert.equal(
    engine1.getRoomAuthSnapshot(subDirect.id)?.authState.preset,
    "full-auto",
    "Squad sub-room must inherit parent group's auth preset",
  );
  assert.equal(
    engine1.getRoomAuthSnapshot(subDirect.id)?.inheritedFromGroupId,
    groupRoom.id,
  );

  // Fresh engine instance (simulating restart) still remembers Room B's persisted session grant!
  const kernel2 = new SopKernel({
    dataDir: perRoomDataDir,
    sopHubDir: allowedDir,
    rolloverSoftTokenLimit: 12_000,
    rolloverWindowTurns: 6,
  });
  const engine2 = new ChatSopEngine(kernel2, { mode: "demo" });
  let repromptedAfterRestart = false;
  const bashB2 = await engine2.authManager.authorize(
    {
      roomId: roomB.id,
      source: "harness-pi",
      toolName: "run_command",
      capability: "bash",
      title: "run_command",
      command: "npm test",
    },
    {
      onPending: () => {
        repromptedAfterRestart = true;
      },
    },
  );
  assert.equal(repromptedAfterRestart, false, "Persisted room session grant must survive engine restart");
  assert.equal(bashB2.allowed, true);

  disposeAgyAcpDaemons();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(
    "PASS: Layer 2B HarnessAuthManager + Layer 3 ProviderPluginRegistry + ACP Interactive Permission Bridge verified!",
  );
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
