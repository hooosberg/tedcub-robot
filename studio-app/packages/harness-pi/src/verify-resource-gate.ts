import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SopKernel } from "@chat-sop/sop-kernel";
import { createResourceTrafficLightContextPlugin } from "./context-plugins/resource-traffic-light-plugin.js";
import { ChatSopEngine } from "./engine.js";
import {
  isPidAlive,
  killProcessTree,
  probeProcessTreeActivity,
  reapRunawaySearchDescendants,
} from "./process-guard.js";
import {
  classifyResourceIntent,
  computeRecommendedSlots,
  ResourceTrafficLightGate,
} from "./resource-gate.js";
import { ConversationSummaryService } from "./summary.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const prototypeDir = path.resolve(__dirname, "../../..");

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-resource-gate-"));
  const jobsFile = path.join(tmpDir, "runtime-jobs.json");
  const prevJobsEnv = process.env.TEDCUB_RUNTIME_JOBS_FILE;
  process.env.TEDCUB_RUNTIME_JOBS_FILE = jobsFile;

  try {
    // =========================================================================
    // 1. Hardware-adaptive slot calculation across machine tiers
    // =========================================================================
    assert.deepEqual(computeRecommendedSlots(4, 8), { heavySlots: 1, scanSlots: 1 });
    assert.deepEqual(computeRecommendedSlots(8, 16), { heavySlots: 1, scanSlots: 1 });
    assert.deepEqual(computeRecommendedSlots(16, 32), { heavySlots: 2, scanSlots: 1 });
    assert.deepEqual(computeRecommendedSlots(32, 64), { heavySlots: 4, scanSlots: 1 });
    assert.deepEqual(computeRecommendedSlots(64, 128), { heavySlots: 4, scanSlots: 1 });
    console.log("PASS 1: Host hardware auto-scaling calculates accurate heavy/scan slots");

    // =========================================================================
    // 2. Intent classification accuracy (zero false positives on light cmds)
    // =========================================================================
    assert.equal(classifyResourceIntent("run_command", "ffmpeg -i in.mp4 out.mp4").kind, "heavy");
    assert.equal(classifyResourceIntent("run_command", "xcodebuild -scheme App build").kind, "heavy");
    assert.equal(classifyResourceIntent("run_command", "bash shells/macos/build-dmg.sh").kind, "heavy");
    assert.equal(
      classifyResourceIntent("run_command", "python3.14 scripts/build_s01.py").kind,
      "heavy",
    );
    assert.equal(
      classifyResourceIntent("run_command", "python3 assemble_master.py --lang zh").kind,
      "heavy",
    );
    assert.equal(
      classifyResourceIntent("run_command", "python3 prepare_segmented_audio.py").kind,
      "heavy",
    );
    assert.equal(
      classifyResourceIntent("run_command", 'node "scripts/detach.mjs" --log a.log -- ffmpeg -i a.mp4 b.mp4').kind,
      "heavy",
    );
    assert.equal(classifyResourceIntent("run_command", 'grep -rnE "foo|bar" /workspace').kind, "scan");
    assert.equal(classifyResourceIntent("run_command", 'find /workspace -name "*.ts"').kind, "scan");

    assert.equal(classifyResourceIntent("run_command", "git status").kind, "light");
    assert.equal(classifyResourceIntent("run_command", "xcodebuild -project App.xcodeproj -list").kind, "light");
    assert.equal(classifyResourceIntent("run_command", "xcodebuild -version").kind, "light");
    assert.equal(classifyResourceIntent("run_command", "xcodebuild -scheme App -showBuildSettings").kind, "light");
    assert.equal(classifyResourceIntent("run_command", "ffprobe -v error -show_format demo.mp4").kind, "light");
    assert.equal(classifyResourceIntent("run_command", 'grep "ffmpeg" app.ts').kind, "light");
    assert.equal(classifyResourceIntent("run_command", "rg foo packages/server").kind, "light");
    assert.equal(classifyResourceIntent("run_command", 'find /workspace -maxdepth 2 -name "*.ts"').kind, "light");
    assert.equal(classifyResourceIntent("read_file", undefined, { path: "/tmp/a.ts" }).kind, "light");
    console.log("PASS 2: Resource intent classifier isolates heavy/scan vs light with 0 false positives");

    // =========================================================================
    // 3. Green-light 0-token plugin vs Yellow/Red tail alert injection
    // =========================================================================
    let simLoad = 1.2;
    const gate = new ResourceTrafficLightGate({
      jobsFilePath: jobsFile,
      defaultWaitTimeoutMs: 5_000,
      defaultPollIntervalMs: 60,
      probeHost: () => ({
        platform: "darwin",
        arch: "arm64",
        cpuCores: 8,
        totalMemGB: 16,
        freeMemGB: 1.0,
        load1m: simLoad,
        heavySlots: 1,
        scanSlots: 1,
      }),
    });
    const kernel = new SopKernel({
      dataDir: path.join(tmpDir, "data"),
      sopHubDir: null,
      rolloverSoftTokenLimit: 12_000,
      rolloverWindowTurns: 6,
    });
    const summaryService = new ConversationSummaryService();
    const { room, persona } = kernel.createDirectRoomFromPrompt("Traffic Light Test");
    const plugin = createResourceTrafficLightContextPlugin(gate);

    const greenContrib = plugin.collect({
      kernel,
      summaryService,
      roomId: room.id,
      room,
      activePersona: persona,
      userText: "render video",
      locale: "zh-CN",
    });
    assert.equal(greenContrib, null, "Green light must inject 0 bytes / 0 tokens");

    const holdA = await gate.acquire({
      kind: "heavy",
      roomId: "room_a",
      ownerName: "Director",
      label: "ffmpeg",
    });
    assert.equal(holdA.granted, true);
    const yellowContrib = plugin.collect({
      kernel,
      summaryService,
      roomId: room.id,
      room,
      activePersona: persona,
      userText: "render video",
      locale: "zh-CN",
    });
    assert.ok(yellowContrib, "Yellow light must emit tail alert");
    assert.ok(yellowContrib.promptBlock.includes("🟡 黄灯"));
    assert.ok(yellowContrib.promptBlock.includes("8核/16GB"));
    assert.ok(yellowContrib.promptBlock.includes("[Director] ffmpeg"));

    simLoad = 38.0; // >= 8 * 4.5 = 36 on macOS Darwin -> Red light
    const redContrib = plugin.collect({
      kernel,
      summaryService,
      roomId: room.id,
      room,
      activePersona: persona,
      userText: "render video",
      locale: "en",
    });
    assert.ok(redContrib && redContrib.promptBlock.includes("🔴 RED"));
    holdA.release();
    simLoad = 1.2;
    assert.equal(gate.getSnapshot().light, "green");
    console.log("PASS 3: Context plugin emits 0 tokens on green light and concise tail alerts on yellow/red");

    // =========================================================================
    // 4. Cross-room & same-room soft queuing (strict 1-at-a-time on heavySlots=1)
    // =========================================================================
    let activeHeavyCount = 0;
    let maxHeavyConcurrent = 0;
    let queuedNotifications = 0;

    const runHeavyTask = async (roomId: string, label: string, workMs: number) => {
      const acq = await gate.acquire({
        kind: "heavy",
        roomId,
        label,
        waitTimeoutMs: 4_000,
        onQueued: () => {
          queuedNotifications += 1;
        },
      });
      assert.equal(acq.granted, true, `${label} should acquire after waiting`);
      try {
        activeHeavyCount += 1;
        maxHeavyConcurrent = Math.max(maxHeavyConcurrent, activeHeavyCount);
        await sleep(workMs);
      } finally {
        activeHeavyCount -= 1;
        acq.release();
      }
    };

    const lightStart = Date.now();
    const lightTask = gate.acquire({ kind: "light", roomId: "room_light", label: "git status" });
    const p1 = runHeavyTask("room_1", "render-1", 120);
    const p2 = runHeavyTask("room_1", "render-2", 120);
    const p3 = runHeavyTask("room_2", "render-3", 120);
    const lightRes = await lightTask;
    assert.equal(lightRes.granted, true);
    assert.ok(Date.now() - lightStart < 60, "Light command must never block behind heavy queue");
    lightRes.release();

    await Promise.all([p1, p2, p3]);
    assert.equal(maxHeavyConcurrent, 1, "Heavy slot must serialize 3 concurrent renders to 1 at a time");
    assert.ok(queuedNotifications >= 2, `Expected >=2 queued notifications, got ${queuedNotifications}`);
    console.log("PASS 4: Concurrent heavy renders serialize cleanly while light commands run at 0ms delay");

    // =========================================================================
    // 5. Detached long-running job ledger (`detach.mjs` -> `runtime-jobs.json`)
    // =========================================================================
    const detachScript = path.join(prototypeDir, "scripts", "detach.mjs");
    const detachLog = path.join(tmpDir, "detach-render.log");
    const detachOut = execFileSync(
      process.execPath,
      [
        detachScript,
        "--log",
        detachLog,
        "--room",
        "room_video",
        "--label",
        "render_part.mjs",
        "--category",
        "heavy",
        "--",
        process.execPath,
        "-e",
        "setTimeout(() => {}, 10000)",
      ],
      { encoding: "utf8" },
    );
    const detachedInfo = JSON.parse(detachOut.trim()) as {
      pid: number;
      logPath: string;
      category: string;
    };
    assert.equal(detachedInfo.category, "heavy");
    assert.ok(isPidAlive(detachedInfo.pid), "Detached child must be alive");

    const snapDuringDetach = gate.getSnapshot();
    assert.equal(snapDuringDetach.light, "yellow");
    assert.equal(snapDuringDetach.heavyUsed, 1);
    assert.ok(
      snapDuringDetach.holders.some((h) => h.source === "detached" && h.pid === detachedInfo.pid),
      "Detached job must be visible in cross-room traffic-light holders",
    );

    const deniedOnBusy = await gate.acquire({
      kind: "heavy",
      roomId: "room_other",
      label: "xcodebuild",
      waitTimeoutMs: 220,
    });
    assert.equal(deniedOnBusy.granted, false, "Timeout while detached heavy job runs must defer cleanly");
    assert.ok(deniedOnBusy.reason?.includes("tedcub_schedule"), "Deferral must guide AI to tedcub_schedule");

    // Kill detached child and confirm automatic ledger pruning restores green light
    killProcessTree(detachedInfo.pid, { graceMs: 0, detached: true });
    for (let i = 0; i < 20 && isPidAlive(detachedInfo.pid); i += 1) {
      await sleep(50);
    }
    const snapAfterKill = gate.getSnapshot();
    assert.equal(snapAfterKill.light, "green", "Dead detached PID must auto-prune back to green light");
    assert.equal(snapAfterKill.heavyUsed, 0);
    console.log("PASS 5: detach.mjs registers live heavy jobs, defers competing rooms, and auto-prunes on exit");

    // =========================================================================
    // 6. Runaway `grep` descendant watchdog & orphan search reaper (POSIX)
    // =========================================================================
    if (process.platform !== "win32") {
      // Spawn a harmless node parent that forks a blocked `grep` reading stdin pipe (0% CPU, stays alive)
      const parentPidFile = path.join(tmpDir, "grep-tree.json");
      spawn(
        process.execPath,
        [
          "-e",
          `const { spawn } = require("child_process"); const fs = require("fs");
           const g = spawn("grep", ["never_match_xyz"], { stdio: ["pipe", "ignore", "ignore"] });
           fs.writeFileSync(${JSON.stringify(parentPidFile)}, JSON.stringify({ parentPid: process.pid, grepPid: g.pid }));
           setInterval(() => {}, 1000);`,
        ],
        { detached: true, stdio: "ignore" },
      ).unref();
      let pids: { parentPid: number; grepPid: number } | null = null;
      for (let i = 0; i < 30; i += 1) {
        if (fs.existsSync(parentPidFile)) {
          pids = JSON.parse(fs.readFileSync(parentPidFile, "utf8"));
          break;
        }
        await sleep(50);
      }
      assert.ok(pids && isPidAlive(pids.parentPid) && isPidAlive(pids.grepPid));

      try {
        const probe = await probeProcessTreeActivity(pids.parentPid, { runawaySearchCpuSeconds: 0 });
        assert.ok(
          probe.runawaySearchProcesses.some((p) => p.pid === pids!.grepPid && p.comm === "grep"),
          "probeProcessTreeActivity must flag matched search descendant when threshold reached",
        );
        assert.equal(probe.descendantCount, 0, "Runaway grep must NOT be counted as healthy active work");

        const reaped = await reapRunawaySearchDescendants(pids.parentPid, { killAllSearch: true });
        assert.equal(reaped.length, 1);
        for (let i = 0; i < 20 && isPidAlive(pids.grepPid); i += 1) {
          await sleep(50);
        }
        assert.equal(isPidAlive(pids.grepPid), false, "Runaway grep child must be terminated");
        assert.equal(isPidAlive(pids.parentPid), true, "Parent daemon must stay alive intact");
      } finally {
        killProcessTree(pids.parentPid, { graceMs: 0, detached: true });
      }
      console.log("PASS 6: Runaway grep descendant isolated & reaped without harming parent daemon");
    }

    // =========================================================================
    // 7. ChatSopEngine integration (tail plugin + pi resourceGate wiring)
    // =========================================================================
    const engineGate = new ResourceTrafficLightGate({
      jobsFilePath: jobsFile,
      defaultWaitTimeoutMs: 200,
      defaultPollIntervalMs: 50,
      probeHost: () => ({
        platform: "darwin",
        arch: "arm64",
        cpuCores: 8,
        totalMemGB: 16,
        freeMemGB: 1.0,
        load1m: 1.0,
        heavySlots: 1,
        scanSlots: 1,
      }),
    });
    const engine = new ChatSopEngine(kernel, { mode: "demo" }, { resourceGate: engineGate });
    const busyRoom = kernel.createRoom({ name: "Engine Resource Test" });
    const blocker = await engineGate.acquire({
      kind: "heavy",
      roomId: "room_busy",
      ownerName: "Editor",
      label: "hyperframes",
    });
    const collected = engine.contextPlugins.collect({
      kernel,
      summaryService,
      roomId: busyRoom.id,
      room: busyRoom,
      activePersona: busyRoom.personas[0],
      userText: "hello",
      locale: "zh-CN",
    });
    assert.ok(
      collected.contributions.some((c) => c.pluginId === "resource-traffic-light"),
      "ChatSopEngine with custom resourceGate must propagate busy alert through contextPlugins",
    );
    blocker.release();
    const collectedIdle = engine.contextPlugins.collect({
      kernel,
      summaryService,
      roomId: busyRoom.id,
      room: busyRoom,
      activePersona: busyRoom.personas[0],
      userText: "hello",
      locale: "zh-CN",
    });
    assert.equal(
      collectedIdle.contributions.some((c) => c.pluginId === "resource-traffic-light"),
      false,
      "ChatSopEngine must inject 0 traffic-light bytes once slot is free",
    );
    console.log("PASS 7: ChatSopEngine integrates resourceGate and traffic-light context plugin cleanly");

    // =========================================================================
    // 8. End-to-end ACP permission handshake queuing & clean lease release
    // =========================================================================
    const fakeAgyPath = path.join(tmpDir, "fake-agy-resource.mjs");
    fs.writeFileSync(
      fakeAgyPath,
      `#!/usr/bin/env node
import readline from "node:readline";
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
  } else if (msg.method === "session/new" || msg.method === "session/resume") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params?.sessionId || ("sess_res_" + (seq++)) } });
  } else if (msg.method === "session/set_model") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    const sessionId = msg.params?.sessionId;
    const callId = "call_ffmpeg_1";
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: callId,
          name: "run_command",
          status: "in_progress",
          rawInput: { command: "ffmpeg -version" },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id: 9001,
      method: "session/request_permission",
      params: {
        sessionId,
        options: [
          { optionId: "allow_once", kind: "allow_once" },
          { optionId: "reject_once", kind: "reject_once" },
        ],
        toolCall: {
          toolCallId: callId,
          toolName: "run_command",
          rawInput: { command: "ffmpeg -version" },
        },
      },
    });
    // Re-entrant tool_call_update(in_progress) while request_permission is waiting in queue
    // MUST NOT re-acquire an observational lease for the same callId (self-lock race guard).
    const reentrantTimer = setTimeout(() => {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: callId,
            name: "run_command",
            status: "in_progress",
            rawInput: { command: "ffmpeg -version" },
          },
        },
      });
    }, 35);
    // Wait for permission response id 9001
    rl.once("line", (respLine) => {
      clearTimeout(reentrantTimer);
      const resp = JSON.parse(respLine);
      const optId = resp?.result?.outcome?.optionId || "reject_once";
      const ok = optId.includes("allow");
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: callId,
            status: ok ? "completed" : "failed",
            rawOutput: { content: [{ type: "text", text: ok ? "ffmpeg ok" : "rejected" }] },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { text: ok ? "Render queued & done" : "Deferred" } },
        },
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    });
  }
});
`,
      { mode: 0o755 },
    );

    const prevAgyBin = process.env.AGY_CLI_BIN;
    const prevTransport = process.env.CHAT_SOP_AGY_TRANSPORT;
    process.env.AGY_CLI_BIN = fakeAgyPath;
    process.env.CHAT_SOP_AGY_TRANSPORT = "acp";
    try {
      const acpGate = new ResourceTrafficLightGate({
        jobsFilePath: jobsFile,
        defaultWaitTimeoutMs: 4_000,
        defaultPollIntervalMs: 40,
        probeHost: () => ({
          platform: "darwin",
          arch: "arm64",
          cpuCores: 8,
          totalMemGB: 16,
          freeMemGB: 1.0,
          load1m: 1.0,
          heavySlots: 1,
          scanSlots: 1,
        }),
      });
      const acpEngine = new ChatSopEngine(
        kernel,
        { mode: "gemini-cli", model: "gemini-4-hydrogen-high" },
        { resourceGate: acpGate },
      );
      acpEngine.authManager.applyPreset("full-auto");
      const acpRoom = kernel.createRoom({ name: "ACP Queue Room" });

      const blocker2 = await acpGate.acquire({
        kind: "heavy",
        roomId: "room_other_render",
        ownerName: "VideoWorker",
        label: "render_part.mjs",
      });
      const fallbackReleaseTimer = setTimeout(() => blocker2.release(), 2_500);

      const seenSteps: string[] = [];
      let sawQueuedStatus = false;
      const acpRes = await acpEngine.sendMessage(
        acpRoom.id,
        "run ffmpeg version",
        (ev) => {
          if (ev.type === "step_upsert") seenSteps.push(ev.step.title);
          if (
            ev.type === "status" &&
            (ev.text.includes("算力排队中") || ev.text.includes("Host compute queued"))
          ) {
            sawQueuedStatus = true;
            setTimeout(() => blocker2.release(), 80);
          }
        },
      );
      clearTimeout(fallbackReleaseTimer);
      blocker2.release();
      assert.equal(acpRes.assistantMessage.content.includes("Render queued & done"), true);
      assert.equal(sawQueuedStatus, true, "Expected live queued status event");
      assert.ok(
        seenSteps.some((t) => t.includes("算力红绿灯 · 自动排队") || t.includes("Traffic Light · Queued")),
        `Expected queue step, got: ${seenSteps.join(", ")}`,
      );
      assert.equal(acpGate.getSnapshot().heavyUsed, 0, "ACP resource lease must release cleanly after turn");
      acpEngine.terminateAllExecutions("test_cleanup", true);
    } finally {
      if (prevAgyBin === undefined) delete process.env.AGY_CLI_BIN;
      else process.env.AGY_CLI_BIN = prevAgyBin;
      if (prevTransport === undefined) delete process.env.CHAT_SOP_AGY_TRANSPORT;
      else process.env.CHAT_SOP_AGY_TRANSPORT = prevTransport;
    }
    console.log("PASS 8: End-to-end ACP permission handshake queues on busy slot and releases cleanly");

    // =========================================================================
    // 9. TrafficLightGate subscribe & live waiter metadata
    // =========================================================================
    let notifiedSnapshots = 0;
    const unsubGate = gate.subscribe(() => {
      notifiedSnapshots += 1;
    });
    const subHoldA = await gate.acquire({
      kind: "heavy",
      roomId: "room_hold_a",
      ownerName: "DirectorA",
      label: "assemble_master.py",
    });
    assert.equal(subHoldA.granted, true);
    let sawWaiterSnapshot = false;
    const waitPromise = gate.acquire({
      kind: "heavy",
      roomId: "room_wait_b",
      ownerName: "DirectorB",
      label: "build_s01.py",
      waitTimeoutMs: 2_000,
      onQueued: (snap) => {
        if (snap.holders.some((h) => h.roomId === "room_hold_a")) {
          sawWaiterSnapshot = true;
        }
      },
    });
    await sleep(90);
    const midSnap = gate.getSnapshot();
    assert.equal(midSnap.queueLength, 1);
    assert.equal(midSnap.waiters?.[0]?.roomId, "room_wait_b");
    assert.equal(midSnap.waiters?.[0]?.kind, "heavy");
    subHoldA.release();
    const waitRes = await waitPromise;
    assert.equal(waitRes.granted, true);
    assert.equal(sawWaiterSnapshot, true);
    waitRes.release();
    unsubGate();
    assert.ok(notifiedSnapshots >= 3, "subscribe must fire on lease grant/queue/release");
    console.log("PASS 9: ResourceTrafficLightGate subscribe & waiter metadata verified");

    // =========================================================================
    // 10. macOS Darwin load1m calibration & single-worker guaranteed admission
    // =========================================================================
    simLoad = 12.5; // 1.56x cores: routine macOS + CoreSimulator baseline -> stays GREEN
    assert.equal(
      gate.getSnapshot().light,
      "green",
      "macOS load1m=12.5 on 8 cores must remain green (avoid Mach/I/O thread false positives)",
    );

    simLoad = 22.0; // 2.75x cores -> YELLOW on macOS
    assert.equal(gate.getSnapshot().light, "yellow", "macOS load1m=22 on 8 cores should be yellow");

    simLoad = 42.0; // 5.25x cores -> RED on macOS, but heavyUsed=0 MUST admit lone worker!
    assert.equal(gate.getSnapshot().light, "red", "macOS load1m=42 on 8 cores should be red");
    const loneWorker = await gate.acquire({
      kind: "heavy",
      roomId: "room_lone",
      ownerName: "iOS Builder",
      label: "xcodebuild",
      waitTimeoutMs: 300,
    });
    assert.equal(
      loneWorker.granted,
      true,
      "Lone heavy worker must NEVER be starved by high load1m alone when heavyUsed=0",
    );
    const secondWorker = await gate.acquire({
      kind: "heavy",
      roomId: "room_second",
      ownerName: "Competing Room",
      label: "ffmpeg",
      waitTimeoutMs: 200,
    });
    assert.equal(
      secondWorker.granted,
      false,
      "Second concurrent heavy worker must still be blocked while lone worker occupies slot",
    );
    loneWorker.release();
    simLoad = 1.2;

    // Non-Darwin critical memory exhaustion must still block even when heavyUsed=0
    const linuxOomGate = new ResourceTrafficLightGate({
      jobsFilePath: jobsFile,
      defaultWaitTimeoutMs: 200,
      defaultPollIntervalMs: 50,
      probeHost: () => ({
        platform: "linux",
        arch: "x64",
        cpuCores: 8,
        totalMemGB: 16,
        freeMemGB: 0.5, // 3.1% < 8% -> memCritical
        load1m: 1.0,
        heavySlots: 1,
        scanSlots: 1,
      }),
    });
    const oomRes = await linuxOomGate.acquire({
      kind: "heavy",
      roomId: "room_oom",
      label: "ffmpeg",
      waitTimeoutMs: 180,
    });
    assert.equal(oomRes.granted, false, "Critical non-Darwin memory exhaustion must still deny heavy slot");
    console.log("PASS 10: macOS load1m calibration & single-worker guaranteed admission verified");

    // =========================================================================
    // 11. Same-room serialization grace vs cross-room fast deferral
    // =========================================================================
    const sameRoomGate = new ResourceTrafficLightGate({
      jobsFilePath: jobsFile,
      defaultWaitTimeoutMs: 220,
      sameRoomWaitTimeoutMs: 700,
      defaultPollIntervalMs: 40,
      probeHost: () => ({
        platform: "darwin",
        arch: "arm64",
        cpuCores: 8,
        totalMemGB: 16,
        freeMemGB: 4,
        load1m: 2.0,
        heavySlots: 1,
        scanSlots: 1,
      }),
    });
    const firstBuild = await sameRoomGate.acquire({
      kind: "heavy",
      roomId: "room_ios",
      ownerName: "Builder",
      label: "xcodebuild",
    });
    assert.equal(firstBuild.granted, true);
    // Release firstBuild after 360ms (> cross-room 220ms, < same-room 700ms)
    setTimeout(() => firstBuild.release(), 360);
    const [crossRoomRes, sameRoomRes] = await Promise.all([
      sameRoomGate.acquire({
        kind: "heavy",
        roomId: "room_other",
        ownerName: "Other Room",
        label: "ffmpeg",
      }),
      sameRoomGate.acquire({
        kind: "heavy",
        roomId: "room_ios",
        ownerName: "Builder",
        label: "xcodebuild",
      }),
    ]);
    assert.equal(crossRoomRes.granted, false, "Cross-room caller must defer at defaultWaitTimeoutMs");
    assert.equal(crossRoomRes.deferredByResource, true);
    assert.equal(crossRoomRes.resourceKind, "heavy");
    assert.equal(sameRoomRes.granted, true, "Same-room parallel build must smoothly wait past cross-room timeout");
    sameRoomRes.release();
    console.log("PASS 11: Same-room serialization grace & cross-room deferredByResource verified");

    console.log("\nALL 11 RESOURCE-GATE & RUNAWAY-SEARCH TESTS PASSED!");
  } finally {
    if (prevJobsEnv === undefined) delete process.env.TEDCUB_RUNTIME_JOBS_FILE;
    else process.env.TEDCUB_RUNTIME_JOBS_FILE = prevJobsEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
