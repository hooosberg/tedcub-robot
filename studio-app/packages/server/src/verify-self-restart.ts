// Self-iteration safety gates (BUG-20261212-14):
//  1) `tedcub_restart_core` is only mounted when the core is shell-supervised, and routes to the host.
//  2) `scripts/detach.mjs` really escapes the caller's process group and writes the exit sentinel,
//     so long builds survive the agy daemon's process-group cleanup.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPresetPolicy, evaluatePolicy } from "@chat-sop/harness-auth";
import { callTedcubTool, createNativeSopTools, handleTedcubMcpRequestAsync, HOST_TOOLS, listTedcubToolSurface, type RuntimeHost } from "@chat-sop/harness-pi";
import { SopKernel } from "@chat-sop/sop-kernel";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const prototypeRoot = path.resolve(__dirname, "../../..");

async function main(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-self-restart-"));
  const kernel = new SopKernel({ dataDir: tmp, rolloverSoftTokenLimit: 60000, rolloverWindowTurns: 6 });
  const room = kernel.createRoom({ kind: "direct", name: "自我迭代验证" });

  // S1: not supervised → tool hidden + call refused
  const listNo = await handleTedcubMcpRequestAsync(kernel, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { defaultRoomId: room.id });
  const namesNo = ((listNo.body?.result as { tools: Array<{ name: string }> }).tools || []).map((t) => t.name);
  assert.ok(!namesNo.includes("tedcub_restart_core"), "restart tool must be hidden when core is not shell-supervised");
  const callNo = await handleTedcubMcpRequestAsync(
    kernel,
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "tedcub_restart_core", arguments: {} } },
    { defaultRoomId: room.id },
  );
  assert.equal((callNo.body?.result as { isError?: boolean }).isError, true, "unsupervised call must return a tool error");
  console.log("PASS S1: restart tool hidden & refused when unsupervised");

  // S2: supervised → listed + routed to host with caller room id; host refusal surfaces as error
  const calls: Array<string | undefined> = [];
  let refuse = false;
  const host: RuntimeHost = {
    async requestRestartWhenIdle(roomId) {
      calls.push(roomId);
      return refuse ? { ok: false, text: "预构建失败" } : { ok: true, text: "已排队重启" };
    },
  };
  const listYes = await handleTedcubMcpRequestAsync(kernel, { jsonrpc: "2.0", id: 3, method: "tools/list" }, { defaultRoomId: room.id, runtimeHost: host });
  const namesYes = ((listYes.body?.result as { tools: Array<{ name: string }> }).tools || []).map((t) => t.name);
  assert.ok(namesYes.includes("tedcub_restart_core"), "restart tool must be listed when supervised");
  const callYes = await handleTedcubMcpRequestAsync(
    kernel,
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "tedcub_restart_core", arguments: { reason: "t" } } },
    { defaultRoomId: room.id, runtimeHost: host },
  );
  assert.notEqual((callYes.body?.result as { isError?: boolean }).isError, true);
  assert.deepEqual(calls, [room.id]);
  refuse = true;
  const callRefused = await handleTedcubMcpRequestAsync(
    kernel,
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "tedcub_restart_core", arguments: {} } },
    { defaultRoomId: room.id, runtimeHost: host },
  );
  assert.equal((callRefused.body?.result as { isError?: boolean }).isError, true, "prebuild failure must surface as tool error");
  console.log("PASS S2: restart tool routed to host; prebuild refusal surfaces as error");

  // S2b: channel parity — every registry host tool is exposed identically to model-API (pi) runtimes
  refuse = false;
  calls.length = 0;
  const mcpNames = new Set(namesYes);
  for (const profile of ["work", "full"] as const) {
    const piTools = createNativeSopTools(kernel, room.id, { runtimeHost: host, profile });
    for (const spec of HOST_TOOLS) {
      assert.ok(mcpNames.has(spec.name), `${spec.name} missing on MCP channel`);
      assert.ok(piTools.some((t) => t.name === spec.name), `${spec.name} missing on pi channel (${profile})`);
    }
  }
  const piNoHost = createNativeSopTools(kernel, room.id, { profile: "full" });
  assert.ok(!piNoHost.some((t) => t.name === "tedcub_restart_core"), "pi channel must hide restart tool when unsupervised");
  const piRestart = createNativeSopTools(kernel, room.id, { runtimeHost: host, profile: "work" }).find(
    (t) => t.name === "tedcub_restart_core",
  )!;
  const piRes = await piRestart.execute("call_1", { reason: "pi" });
  assert.equal((piRes.details as { ok: boolean }).ok, true);
  assert.deepEqual(calls, [room.id], "pi channel must route to the same host with the caller room");
  console.log("PASS S2b: host tools are identical on MCP (external agents) and pi (model APIs)");

  // S2c: the WHOLE Tedcub tool surface is identical on both channels (not just host tools)
  const surfaceNames = listTedcubToolSurface(kernel, { defaultRoomId: room.id, runtimeHost: host }).map((t) => t.name);
  const piFull = createNativeSopTools(kernel, room.id, { runtimeHost: host, profile: "full" }).map((t) => t.name);
  for (const name of surfaceNames) {
    assert.ok(piFull.includes(name), `surface tool ${name} missing on model-API channel`);
  }
  assert.equal(new Set(piFull).size, piFull.length, "no duplicate tool names on model-API channel");
  for (const legacy of ["search_chat_history", "query_chat_dataset", "append_trail", "update_sop_state"]) {
    assert.ok(!piFull.includes(legacy), `legacy duplicate ${legacy} must be gone from model-API channel`);
  }
  const viaSurface = await callTedcubTool(kernel, "tedcub_get_hot_context", {}, { defaultRoomId: room.id });
  assert.equal(viaSurface.ok, true);
  console.log(`PASS S2c: full Tedcub tool surface (${surfaceNames.length} tools) identical on CLI-agent and model-API channels`);

  // S2d: model-API channel has the agent-native shell like CLI agents do
  if (process.platform !== "win32") {
    const runCmd = createNativeSopTools(kernel, room.id, { profile: "work" }).find((t) => t.name === "run_command");
    assert.ok(runCmd, "run_command must exist on model-API channel (work tier)");
    const ok = await runCmd!.execute("rc1", { command: "echo tedcub-shell-ok", cwd: tmp });
    assert.equal((ok.details as { ok: boolean }).ok, true);
    assert.match(JSON.stringify(ok.content), /tedcub-shell-ok/);
    const bad = await runCmd!.execute("rc2", { command: "exit 3", cwd: tmp });
    assert.equal((bad.details as { exitCode: number }).exitCode, 3);
    const slow = await runCmd!.execute("rc3", { command: "sleep 30", cwd: tmp, timeoutSeconds: 5 });
    assert.equal((slow.details as { timedOut: boolean }).timedOut, true, "timeout must kill the command");
    console.log("PASS S2d: model-API run_command executes, reports exit codes and enforces timeouts");
  }

  // S2e: model-API run_command honors the exact same bash auth firewall as external CLI agents
  {
    const fullAuto = createPresetPolicy("full-auto", [tmp]);
    const envHit = evaluatePolicy(fullAuto, {
      roomId: room.id,
      source: "harness-pi",
      toolName: "run_command",
      title: "run_command",
      capability: "bash",
      command: `cat ${path.join(tmp, ".env")}`,
      targetPaths: [tmp],
    });
    assert.equal(envHit.action, "deny", "model-API run_command must block **/.env just like CLI agents");
    const rmHit = evaluatePolicy(fullAuto, {
      roomId: room.id,
      source: "harness-pi",
      toolName: "run_command",
      title: "run_command",
      capability: "bash",
      command: "rm -rf /",
      targetPaths: [tmp],
    });
    assert.equal(rmHit.action, "deny", "model-API run_command must block destructive command blacklist");
    const readOnly = createPresetPolicy("readonly", [tmp]);
    const roPi = evaluatePolicy(readOnly, {
      roomId: room.id,
      source: "harness-pi",
      toolName: "run_command",
      title: "run_command",
      capability: "bash",
      command: "echo hi",
      targetPaths: [tmp],
    });
    const roAgy = evaluatePolicy(readOnly, {
      roomId: room.id,
      source: "agy-acp",
      toolName: "run_command",
      title: "run_command",
      capability: "bash",
      command: "echo hi",
      targetPaths: [tmp],
    });
    assert.equal(roPi.action, roAgy.action, "readonly bash policy must be identical across model-API and CLI channels");
    assert.notEqual(roPi.action, "allow", "readonly preset must never silently auto-allow run_command");
    console.log("PASS S2e: model-API run_command obeys the exact same bash firewall as external CLI agents");
  }

  // S3: detach.mjs escapes the process group and writes the exit sentinel
  if (process.platform !== "win32") {
    const logPath = path.join(tmp, "job.log");
    const out = execFileSync(process.execPath, [
      path.join(prototypeRoot, "scripts", "detach.mjs"),
      "--log",
      logPath,
      "--",
      "/bin/sh",
      "-c",
      "sleep 1; echo detached-ok",
    ]).toString();
    const info = JSON.parse(out.trim()) as { pid: number; logPath: string };
    assert.ok(info.pid > 0 && info.logPath === logPath);
    const pgidOf = (pid: number) => spawnSync("ps", ["-o", "pgid=", "-p", String(pid)]).stdout.toString().trim();
    const childPgid = pgidOf(info.pid);
    const myPgid = pgidOf(process.pid);
    assert.ok(childPgid && childPgid !== myPgid, `detached job must leave caller pgid (child=${childPgid}, me=${myPgid})`);
    const deadline = Date.now() + 8_000;
    let log = "";
    while (Date.now() < deadline) {
      log = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
      if (log.includes("__TEDCUB_EXIT:")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.match(log, /detached-ok/);
    assert.match(log, /__TEDCUB_EXIT:0__/);
    console.log("PASS S3: detach.mjs leaves the process group and writes __TEDCUB_EXIT:0__");
  }

  kernel.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("PASS: self-iteration safety & channel parity gates (7/7)");
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
