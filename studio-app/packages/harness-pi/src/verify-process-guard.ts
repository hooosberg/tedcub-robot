import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { runAgyAcpTurn } from "./agy-acp-client.js";
import { ChatSopEngine } from "./engine.js";
import { runAgyCliTurn } from "./gemini-cli.js";
import { isPidAlive, needsWindowsShell, processGuard, resolvePlatformSpawn } from "./process-guard.js";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForPidDead(pid: number, timeoutMs = 2500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await sleep(50);
  }
  return !isPidAlive(pid);
}

async function waitForFileContent(filePath: string, timeoutMs = 3000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf8").trim();
      if (content) return content;
    }
    await sleep(30);
  }
  throw new Error(`Timed out waiting for file: ${filePath}`);
}

/**
 * Creates a fake `agy` binary supporting BOTH `acp` (JSON-RPC) and `stream-json` modes:
 * - Can spawn a real grandchild `sleep 120` process and write `parentPid:grandchildPid` to a file
 * - Can ignore `SIGTERM` and `session/cancel` to simulate stubborn zombie MCP/browser child trees
 */
function createStubbornFakeAgyBin(dir: string): string {
  const binPath = path.join(dir, "fake-agy-guard.mjs");
  const script = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
const isAcp = args[0] === "acp";

function spawnGrandchild(pidFile) {
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], {
    stdio: "ignore",
  });
  if (pidFile) {
    fs.writeFileSync(pidFile, JSON.stringify({ parentPid: process.pid, childPid: child.pid }), "utf8");
  }
  return child;
}

if (!isAcp) {
  const promptIdx = args.indexOf("-p");
  const prompt = promptIdx >= 0 ? args[promptIdx + 1] || "" : "";
  const pidFileMatch = prompt.match(/PIDFILE=([^\\s]+)/);
  if (prompt.includes("MODE=STREAM_HANG")) {
    // stream-json stubborn mode: ignore SIGTERM to prove SIGKILL escalation + process-group kill works
    process.on("SIGTERM", () => {});
    spawnGrandchild(pidFileMatch ? pidFileMatch[1] : null);
    process.stdout.write(JSON.stringify({ event: "init", conversation_id: "conv_stream_guard" }) + "\\n");
    setInterval(() => {
      process.stdout.write(JSON.stringify({ event: "step_update", step_update: { step_id: "t1", status: "in_progress" } }) + "\\n");
    }, 200);
  } else if (prompt.includes("MODE=SLOW_REPLY")) {
    process.stdout.write(JSON.stringify({ event: "init", conversation_id: "conv_slow_guard" }) + "\\n");
    process.stdout.write(JSON.stringify({ event: "step_update", step_update: { step_id: "t1", status: "in_progress", text_delta: "stale-partial-text" } }) + "\\n");
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ event: "result", result: { response: "stale-partial-text" } }) + "\\n");
      process.exit(0);
    }, 900);
  } else {
    process.stdout.write(JSON.stringify({ event: "init", conversation_id: "conv_clean_guard" }) + "\\n");
    process.stdout.write(JSON.stringify({ event: "result", result: { response: "Clean Reply OK" } }) + "\\n");
    process.exit(0);
  }
} else {
  // ACP JSON-RPC mode
  let stubbornMode = false;
  process.on("SIGTERM", () => {
    if (!stubbornMode) process.exit(0);
    // In stubborn mode, deliberately ignore SIGTERM to verify SIGKILL escalation on process group!
  });
  const rl = readline.createInterface({ input: process.stdin });
  let seq = 1;
  const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

  rl.on("line", (line) => {
    const t = line.trim();
    if (!t) return;
    let msg;
    try { msg = JSON.parse(t); } catch { return; }

    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
      return;
    }
    if (msg.method === "session/new" || msg.method === "session/load") {
      const sessionId = msg.params?.sessionId || ("sess_guard_" + (seq++));
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
      return;
    }
    if (msg.method === "session/set_model") {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    }
    if (msg.method === "session/cancel") {
      // Deliberately ignore session/cancel in stubborn mode!
      return;
    }
    if (msg.method === "session/prompt") {
      const sessionId = msg.params?.sessionId;
      const text = msg.params?.prompt?.[0]?.text || "";
      const pidFileMatch = text.match(/PIDFILE=([^\\s]+)/);

      if (text.includes("MODE=STUBBORN_HANG")) {
        stubbornMode = true;
        spawnGrandchild(pidFileMatch ? pidFileMatch[1] : null);
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { text: "partial-before-kill " } } },
        });
        // Never resolves prompt!
        return;
      }

      if (text.includes("MODE=HEALTHY_STREAM")) {
        if (pidFileMatch) {
          fs.writeFileSync(pidFileMatch[1], JSON.stringify({ parentPid: process.pid }), "utf8");
        }
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { text: "Healthy " } } },
        });
        setTimeout(() => {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { text: "Room B OK" } } },
          });
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }, 700);
        return;
      }

      if (text.includes("MODE=SLOW_REPLY")) {
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { text: "stale-partial-text" } } },
        });
        setTimeout(() => {
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }, 900);
        return;
      }

      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { text: "Clean Reply OK" } } },
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
  });
}
`;
  fs.writeFileSync(binPath, script, { mode: 0o755 });
  return binPath;
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-process-guard-"));
  const prevAgyBin = process.env.AGY_CLI_BIN;
  const fakeBin = createStubbornFakeAgyBin(tmpDir);
  process.env.AGY_CLI_BIN = fakeBin;

  const kernel = new SopKernel({
    dataDir: path.join(tmpDir, "data"),
    sopHubDir: null,
    rolloverSoftTokenLimit: 12_000,
    rolloverWindowTurns: 6,
  });
  const engine = new ChatSopEngine(kernel, { mode: "gemini-cli", model: "gemini-4-hydrogen-high" });

  try {
    // =========================================================================
    // Scenario 1: stream-json stubborn parent + grandchild killed via -pgid SIGKILL
    // =========================================================================
    const room1 = kernel.createRoom({ name: "Room 1 Stream" });
    const pidFile1 = path.join(tmpDir, "pids1.json");
    const ctrl1 = new AbortController();
    const streamPromise = runAgyCliTurn({
      model: "gemini-4-hydrogen-high",
      prompt: `MODE=STREAM_HANG PIDFILE=${pidFile1}`,
      roomId: room1.id,
      transport: "stream-json",
      signal: ctrl1.signal,
      idleTimeoutMs: 30_000,
      maxTimeoutMs: 60_000,
    });

    const pids1 = JSON.parse(await waitForFileContent(pidFile1)) as {
      parentPid: number;
      childPid: number;
    };
    assert.equal(isPidAlive(pids1.parentPid), true, "Scenario 1: parent must be alive before delete");
    assert.equal(isPidAlive(pids1.childPid), true, "Scenario 1: grandchild must be alive before delete");

    kernel.deleteRoom(room1.id);
    const term1 = engine.terminateRoomExecution(room1.id, "room_deleted", { force: true });
    assert.ok(term1.terminatedExecutions >= 1, "Scenario 1: processGuard must terminate stream-json child");

    const streamRes = await streamPromise;
    assert.equal(streamRes.aborted, true, "Scenario 1: stream-json turn must settle as aborted");
    assert.equal(await waitForPidDead(pids1.parentPid), true, "Scenario 1: stubborn parent PID must be dead");
    assert.equal(await waitForPidDead(pids1.childPid), true, "Scenario 1: grandchild PID must be dead");
    console.log("PASS 1: stream-json stubborn parent + grandchild killed cleanly via process group");

    // =========================================================================
    // Scenario 2: Zombie ACP (ignores session/cancel + SIGTERM) killed on Room A
    //             while concurrent Room B completes 100% intact
    // =========================================================================
    const roomA = kernel.createRoom({ name: "Room A Zombie ACP" });
    const roomB = kernel.createRoom({ name: "Room B Healthy ACP" });
    const pidFileA = path.join(tmpDir, "pidsA.json");
    const pidFileB = path.join(tmpDir, "pidsB.json");
    const ctrlA = new AbortController();
    const ctrlB = new AbortController();

    const turnAPromise = runAgyAcpTurn(fakeBin, {
      model: "gemini-4-hydrogen-high",
      prompt: `MODE=STUBBORN_HANG PIDFILE=${pidFileA}`,
      roomId: roomA.id,
      signal: ctrlA.signal,
      idleTimeoutMs: 30_000,
      maxTimeoutMs: 60_000,
    });
    const turnBPromise = runAgyAcpTurn(fakeBin, {
      model: "gemini-4-hydrogen-high",
      prompt: `MODE=HEALTHY_STREAM PIDFILE=${pidFileB}`,
      roomId: roomB.id,
      signal: ctrlB.signal,
      idleTimeoutMs: 30_000,
      maxTimeoutMs: 60_000,
    });

    const pidsA = JSON.parse(await waitForFileContent(pidFileA)) as {
      parentPid: number;
      childPid: number;
    };
    const pidsB = JSON.parse(await waitForFileContent(pidFileB)) as { parentPid: number };
    assert.notEqual(pidsA.parentPid, pidsB.parentPid, "Scenario 2: Room A and Room B must have isolated ACP daemons");

    // Delete Room A mid-flight while Room B is streaming!
    kernel.deleteRoom(roomA.id);
    ctrlA.abort(new Error("room_deleted"));
    engine.terminateRoomExecution(roomA.id, "room_deleted", { force: true });

    const [resA, resB] = await Promise.all([turnAPromise, turnBPromise]);
    assert.equal(resA.result.aborted, true, "Scenario 2: Room A must abort cleanly");
    assert.equal(resB.result.ok, true, "Scenario 2: Room B must succeed unaffected");
    assert.equal(resB.result.text, "Healthy Room B OK", "Scenario 2: Room B output must be 100% intact");
    assert.equal(await waitForPidDead(pidsA.parentPid), true, "Scenario 2: Room A stubborn ACP daemon must be dead");
    assert.equal(await waitForPidDead(pidsA.childPid), true, "Scenario 2: Room A grandchild must be dead");
    assert.equal(isPidAlive(pidsB.parentPid), true, "Scenario 2: Room B warm daemon should remain alive while visible");
    console.log("PASS 2: Zombie ACP Room A hard-killed with zero blast radius to concurrent Room B");

    // =========================================================================
    // Scenario 3: Hiding/Archiving Room B reaps its warm idle ACP daemon
    // =========================================================================
    kernel.updateRoom(roomB.id, { archived: true });
    const rec3 = engine.reconcileActiveRoomsWithWhitelist("room_archived");
    assert.ok(rec3.reapedCount >= 1, "Scenario 3: whitelist reconciler must reap archived room idle daemon");
    assert.equal(await waitForPidDead(pidsB.parentPid), true, "Scenario 3: Room B idle ACP daemon must be dead after hide");
    assert.equal(processGuard.getSnapshot().activeCount, 0, "Scenario 3: 0 active tracked executions remaining");
    console.log("PASS 3: Archiving/hiding room immediately reaps its warm idle ACP daemon");

    // =========================================================================
    // Scenario 4: Periodic Whitelist Safeguard Reaper catches orphaned room
    //             deleted directly in DB without explicit abort call
    // =========================================================================
    const roomC = kernel.createRoom({ name: "Room C Orphan" });
    const pidFileC = path.join(tmpDir, "pidsC.json");
    const turnCPromise = runAgyAcpTurn(fakeBin, {
      model: "gemini-4-hydrogen-high",
      prompt: `MODE=STUBBORN_HANG PIDFILE=${pidFileC}`,
      roomId: roomC.id,
      idleTimeoutMs: 30_000,
      maxTimeoutMs: 60_000,
    });
    const pidsC = JSON.parse(await waitForFileContent(pidFileC)) as {
      parentPid: number;
      childPid: number;
    };

    let reaperCaught = false;
    const stopReaper = processGuard.startPeriodicReconciler(
      () => engine.getVisibleRoomWhitelist(),
      250,
      (res) => {
        if (res.reapedRoomIds.includes(roomC.id)) reaperCaught = true;
      },
    );

    // Delete roomC directly in kernel WITHOUT calling terminateRoomExecution!
    kernel.deleteRoom(roomC.id);

    assert.equal(await waitForPidDead(pidsC.parentPid, 3000), true, "Scenario 4: reaper must kill orphan ACP daemon");
    assert.equal(await waitForPidDead(pidsC.childPid, 3000), true, "Scenario 4: reaper must kill orphan grandchild");
    stopReaper();
    await turnCPromise;
    assert.equal(reaperCaught, true, "Scenario 4: periodic whitelist reaper callback must fire for roomC");
    console.log("PASS 4: Periodic whitelist safeguard reaper automatically hunted & killed orphaned background room");

    // =========================================================================
    // Scenario 5: Direct-chat Clear Chat mid-turn + Immediate Reopen -> 0 ghost messages
    // =========================================================================
    const { room: roomD } = kernel.createDirectRoomFromPrompt("Room D Clear Mid-Turn");
    const turnDPromise = engine.sendMessage(roomD.id, "MODE=SLOW_REPLY old message before clear");
    await sleep(180);

    const clearRes = kernel.clearRoomChat(roomD.id);
    assert.equal(clearRes.cleared, true);
    engine.terminateRoomExecution(roomD.id, "room_cleared", { force: true, clearSessionGrants: true });
    // Immediately reopen the direct room from Contacts
    kernel.updateRoom(roomD.id, { archived: false });

    const oldResultD = await turnDPromise;
    assert.equal(oldResultD.aborted, true, "Scenario 5: pre-clear turn must settle as aborted");
    const segAfterClear = kernel.getSegmentMessages(roomD.id);
    assert.equal(
      segAfterClear.messages.length,
      0,
      `Scenario 5: cleared+reopened room must have 0 ghost messages, got ${segAfterClear.messages.length}`,
    );

    // Send a fresh post-clear message -> must succeed cleanly!
    const freshResultD = await engine.sendMessage(roomD.id, "hello fresh post-clear");
    assert.equal(freshResultD.aborted, undefined, "Scenario 5: fresh post-clear turn must not be aborted");
    assert.equal(freshResultD.assistantMessage.content, "Clean Reply OK");
    assert.equal(kernel.getSegmentMessages(roomD.id).messages.length, 2, "Scenario 5: fresh room should have user + assistant");
    console.log("PASS 5: Clear Chat mid-turn leaves 0 ghost messages and fresh post-clear turn works cleanly");

    // =========================================================================
    // Scenario 6: Pending interactive approval auto-cancelled on room delete
    // =========================================================================
    const roomE = kernel.createRoom({ name: "Room E Approval" });
    engine.authManager.applyPreset("workspace");
    const approvalPromise = engine.authManager.authorize({
      roomId: roomE.id,
      source: "agy-acp",
      toolName: "run_command",
      capability: "bash",
      title: "Run shell",
      command: "echo hi",
    });
    await sleep(50);
    assert.equal(engine.authManager.listPending(roomE.id).length, 1, "Scenario 6: approval should be pending");
    kernel.deleteRoom(roomE.id);
    const rec6 = engine.reconcileActiveRoomsWithWhitelist("room_deleted");
    assert.equal(rec6.cancelledApprovals, 1, "Scenario 6: whitelist reconcile must cancel pending approval");
    const approvalOutcome = await approvalPromise;
    assert.equal(approvalOutcome.allowed, false);
    assert.equal(approvalOutcome.decision, "deny_aborted");
    assert.equal(engine.authManager.listPending(roomE.id).length, 0);
    console.log("PASS 6: Pending interactive approval for deleted room auto-rejected & cleared");

    // =========================================================================
    // Scenario 7: Delete room mid-turn ghost-message firewall (no crash / no resurrection)
    // =========================================================================
    const roomF = kernel.createRoom({ name: "Room F Delete Mid-Turn" });
    const turnFPromise = engine.sendMessage(roomF.id, "MODE=SLOW_REPLY delete me now");
    await sleep(180);
    kernel.deleteRoom(roomF.id);
    engine.terminateRoomExecution(roomF.id, "room_deleted", { force: true });
    const resF = await turnFPromise;
    assert.equal(resF.aborted, true, "Scenario 7: deleted-room turn must settle cleanly as aborted");
    assert.equal(kernel.getRoom(roomF.id), null, "Scenario 7: deleted room must remain deleted (no resurrection)");
    console.log("PASS 7: Delete room mid-turn settles cleanly without error or ghost resurrection");

    // =========================================================================
    // Scenario 8: Server shutdown `terminateAllExecutions` kills all active trees
    // =========================================================================
    const roomG = kernel.createRoom({ name: "Room G Shutdown" });
    const pidFileG = path.join(tmpDir, "pidsG.json");
    const turnGPromise = runAgyAcpTurn(fakeBin, {
      model: "gemini-4-hydrogen-high",
      prompt: `MODE=STUBBORN_HANG PIDFILE=${pidFileG}`,
      roomId: roomG.id,
      idleTimeoutMs: 30_000,
      maxTimeoutMs: 60_000,
    });
    const pidsG = JSON.parse(await waitForFileContent(pidFileG)) as {
      parentPid: number;
      childPid: number;
    };
    engine.terminateAllExecutions("server_shutdown:SIGTERM", true);
    await turnGPromise;
    assert.equal(await waitForPidDead(pidsG.parentPid), true, "Scenario 8: shutdown must kill active ACP daemon");
    assert.equal(await waitForPidDead(pidsG.childPid), true, "Scenario 8: shutdown must kill active grandchild");
    assert.equal(processGuard.getSnapshot().activeCount, 0, "Scenario 8: 0 active executions after shutdown");
    console.log("PASS 8: Graceful shutdown cleans up 100% of tracked daemons and grandchildren");

    // =========================================================================
    // Scenario 9: Warm ACP daemon stays registered across consecutive turns,
    //             reuses the same PID, and is killed by room-scoped disposal
    // =========================================================================
    const roomH = kernel.createRoom({ name: "Room H Warm Reuse" });
    const pidFileH1 = path.join(tmpDir, "pidsH1.json");
    const pidFileH2 = path.join(tmpDir, "pidsH2.json");
    const h1 = await runAgyAcpTurn(fakeBin, {
      model: "gemini-4-hydrogen-high",
      prompt: `MODE=HEALTHY_STREAM PIDFILE=${pidFileH1}`,
      roomId: roomH.id,
      idleTimeoutMs: 30_000,
      maxTimeoutMs: 60_000,
    });
    assert.equal(h1.result.ok, true);
    const h2 = await runAgyAcpTurn(fakeBin, {
      model: "gemini-4-hydrogen-high",
      prompt: `MODE=HEALTHY_STREAM PIDFILE=${pidFileH2}`,
      roomId: roomH.id,
      idleTimeoutMs: 30_000,
      maxTimeoutMs: 60_000,
    });
    assert.equal(h2.result.ok, true);
    const pidH1 = (JSON.parse(fs.readFileSync(pidFileH1, "utf8")) as { parentPid: number }).parentPid;
    const pidH2 = (JSON.parse(fs.readFileSync(pidFileH2, "utf8")) as { parentPid: number }).parentPid;
    assert.equal(pidH1, pidH2, "Scenario 9: consecutive turns in same room must reuse warm ACP daemon PID");
    kernel.deleteRoom(roomH.id);
    const termH = engine.terminateRoomExecution(roomH.id, "room_deleted", { force: true });
    assert.ok(termH.terminatedExecutions >= 1 || termH.disposedDaemons >= 1, "Scenario 9: room delete must dispose warm daemon");
    assert.equal(await waitForPidDead(pidH1), true, "Scenario 9: reused warm ACP daemon PID must be dead after delete");
    assert.equal(processGuard.getSnapshot().activeCount, 0, "Scenario 9: 0 active executions remaining");
    console.log("PASS 9: Warm ACP daemon reuses PID within room and is cleanly killed on room delete");

    // Scenario 10: Windows .cmd/.bat spawn hardening (npm JS shim unwrap + cmd.exe escaping)
    assert.equal(needsWindowsShell("/usr/local/bin/agy"), false);
    const posixPassthrough = resolvePlatformSpawn("/usr/local/bin/agy", ["-p", "a & b\nc"], "darwin");
    assert.equal(posixPassthrough.command, "/usr/local/bin/agy");
    assert.equal(posixPassthrough.shell, false);
    assert.deepEqual(posixPassthrough.args, ["-p", "a & b\nc"]);

    const winExePassthrough = resolvePlatformSpawn("C:\\Program Files\\Ollama\\ollama.exe", ["serve"], "win32");
    assert.equal(winExePassthrough.command, "C:\\Program Files\\Ollama\\ollama.exe");
    assert.equal(winExePassthrough.shell, false);

    const shimDir = path.join(tmpDir, "win-shim");
    const targetJs = path.join(shimDir, "node_modules", "demo-cli", "bin", "cli.mjs");
    fs.mkdirSync(path.dirname(targetJs), { recursive: true });
    fs.writeFileSync(targetJs, "console.log('ok');\n", "utf8");
    const npmCmdPath = path.join(shimDir, "demo.cmd");
    fs.writeFileSync(
      npmCmdPath,
      '@ECHO off\r\n"%dp0%\\node_modules\\demo-cli\\bin\\cli.mjs" %*\r\n',
      "utf8",
    );
    const unwrapped = resolvePlatformSpawn(npmCmdPath, ["-p", "line1\nline2 & calc.exe"], "win32");
    assert.equal(unwrapped.command, process.execPath, "Scenario 10: npm .cmd shim must unwrap to Node binary");
    assert.equal(unwrapped.shell, false, "Scenario 10: unwrapped npm shim must bypass cmd.exe shell");
    assert.equal(path.resolve(unwrapped.args[0]), path.resolve(targetJs));
    assert.equal(unwrapped.args[2], "line1\nline2 & calc.exe");

    const customCmdPath = path.join(shimDir, "custom.cmd");
    fs.writeFileSync(customCmdPath, '@ECHO off\r\necho %*\r\n', "utf8");
    const fallbackWin = resolvePlatformSpawn(customCmdPath, ["-p", "hello & calc\nnext"], "win32");
    assert.equal(fallbackWin.shell, false);
    assert.equal(fallbackWin.windowsVerbatimArguments, true);
    assert.equal(fallbackWin.args[0], "/d");
    assert.equal(fallbackWin.args[2], "/c");
    assert.ok(!fallbackWin.args[3].includes("\n"), "Scenario 10: cmd.exe fallback must strip raw newlines");
    assert.ok(fallbackWin.args[3].includes("^&"), "Scenario 10: cmd.exe fallback must escape metacharacters");
    console.log("PASS 10: Windows .cmd/.bat spawn resolver unwraps npm JS shims & escapes fallback args");

    console.log("\nALL 10 PROCESS-GUARD & WHITELIST TESTS PASSED!");
  } finally {
    engine.terminateAllExecutions("test_cleanup", true);
    if (prevAgyBin === undefined) delete process.env.AGY_CLI_BIN;
    else process.env.AGY_CLI_BIN = prevAgyBin;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
