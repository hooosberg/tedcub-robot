import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createAdaptorServer } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { SopKernel } from "@chat-sop/sop-kernel";
import { SleepGuard, type GlobalSleepGuardMode, type SleepGuardProcessHandle } from "./sleep-guard.js";
import {
  extractClientKeyForRateLimit,
  isAllowedLocalOrLanOrigin,
  isDirectLoopbackRequest,
  isLoopbackRemoteAddress,
  isReachableLanInterfaceEntry,
  LAN_SESSION_COOKIE_NAME,
  LanAccessManager,
  LanListenerManager,
  LanLoginRateLimiter,
  normalizeCustomRemoteUrl,
} from "./lan-access.js";
import { selectStaticEncoding, StaticCompressionCache } from "./static-compression.js";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(fn: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for condition");
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-sleep-guard-"));
  try {
    // 1. Kernel default & persistence
    let kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 60000,
      rolloverWindowTurns: 6,
    });
    const pA = kernel.createPersona({
      name: "搭档甲",
      role: "协作助手",
      systemPrompt: "简洁协作。",
    });
    const pB = kernel.createPersona({
      name: "搭档乙",
      role: "协作助手",
      systemPrompt: "简洁协作。",
    });
    const roomA = kernel.createRoom({ kind: "direct", name: "搭档甲", personas: [pA] });
    const roomB = kernel.createRoom({ kind: "direct", name: "搭档乙", personas: [pB] });
    const groupRoom = kernel.createRoom({
      kind: "group",
      name: "项目协作群",
      personas: [pA, pB],
    });
    const subRoom = kernel.ensureDirectRoomForPersona(pA.id, groupRoom.id);

    assert.equal(roomA.preventSleep, false, "Room A must default preventSleep to false");
    assert.equal(roomB.preventSleep, false, "Room B must default preventSleep to false");
    assert.equal(groupRoom.preventSleep, false, "Group room must default preventSleep to false");

    // Persist preventSleep = true on Room A across kernel reload
    kernel.updateRoom(roomA.id, { preventSleep: true });
    kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 60000,
      rolloverWindowTurns: 6,
    });
    assert.equal(kernel.getRoom(roomA.id)?.preventSleep, true, "preventSleep should persist across restart");
    assert.equal(kernel.getRoom(roomB.id)?.preventSleep, false, "Room B must stay false independently");

    // 2. Mocked SleepGuard lifecycle verification (works identically on any OS)
    let runningTurns: string[] = [];
    let runningGroups = new Set<string>();
    let spawnedArgs: string[][] = [];
    let killedCount = 0;
    let fakePid = 91000;

    let autoResetLog: string[][] = [];

    const guard = new SleepGuard({
      listRooms: () => kernel.listRooms(),
      listRunningTurnRoomIds: () => runningTurns,
      isSquadGroupRunning: (id) => runningGroups.has(id),
      onAutoResetRooms: (roomIds) => {
        autoResetLog.push([...roomIds]);
        for (const id of roomIds) {
          kernel.updateRoom(id, { preventSleep: false });
        }
      },
      platform: "darwin",
      parentPid: 12345,
      spawnCaffeinate: (args) => {
        spawnedArgs.push(args);
        const listeners: Record<string, Array<(...a: unknown[]) => void>> = {
          exit: [],
          error: [],
        };
        const handle: SleepGuardProcessHandle = {
          pid: ++fakePid,
          kill: () => {
            killedCount += 1;
            for (const fn of listeners.exit) fn(0, "SIGTERM");
            return true;
          },
          on: (event, cb) => {
            listeners[event].push(cb);
            return handle;
          },
        };
        return handle;
      },
    });

    // 2a. Room A armed while idle -> NO caffeinate spawned, and stays armed (true)
    let snap = guard.sync();
    assert.equal(snap.active, false);
    assert.deepEqual(snap.activeRoomIds, []);
    assert.equal(spawnedArgs.length, 0);
    assert.equal(kernel.getRoom(roomA.id)?.preventSleep, true);
    assert.equal(autoResetLog.length, 0);

    // 2b. Room B running (preventSleep=false) -> NO caffeinate spawned
    runningTurns = [roomB.id];
    snap = guard.sync();
    assert.equal(snap.active, false);
    assert.equal(spawnedArgs.length, 0);
    assert.equal(kernel.getRoom(roomA.id)?.preventSleep, true);

    // 2c. Room A starts running -> caffeinate spawned with -i -w 12345
    runningTurns = [roomA.id, roomB.id];
    snap = guard.sync();
    assert.equal(snap.active, true);
    assert.deepEqual(snap.activeRoomIds, [roomA.id]);
    assert.equal(spawnedArgs.length, 1);
    assert.deepEqual(spawnedArgs[0], ["-i", "-w", "12345"]);

    // 2d. User flips Room A switch OFF mid-run -> immediately releases caffeinate while B still runs
    kernel.updateRoom(roomA.id, { preventSleep: false });
    snap = guard.sync({ cancelPendingResetRoomIds: [roomA.id] });
    assert.equal(snap.active, false);
    assert.equal(killedCount, 1);
    assert.equal(autoResetLog.length, 0);

    // 2e. User flips Room A ON mid-run, then A finishes -> releases caffeinate AND auto-resets switch OFF
    kernel.updateRoom(roomA.id, { preventSleep: true });
    snap = guard.sync({ cancelPendingResetRoomIds: [roomA.id] });
    assert.equal(snap.active, true);
    assert.equal(spawnedArgs.length, 2);
    runningTurns = [];
    snap = guard.sync();
    assert.equal(snap.active, false);
    assert.equal(killedCount, 2);
    assert.deepEqual(autoResetLog, [[roomA.id]]);
    assert.equal(kernel.getRoom(roomA.id)?.preventSleep, false);

    // 2f. Group room preventSleep=true stays guarded while squad runs or delegated sub-room runs,
    // and auto-resets OFF only once both finish
    kernel.updateRoom(groupRoom.id, { preventSleep: true });
    runningGroups.add(groupRoom.id);
    snap = guard.sync();
    assert.equal(snap.active, true);
    assert.deepEqual(snap.activeRoomIds, [groupRoom.id]);

    // Squad controller transitions while delegated sub-room still has an active turn
    runningGroups.clear();
    runningTurns = [subRoom.id];
    snap = guard.sync();
    assert.equal(snap.active, true);
    assert.deepEqual(snap.activeRoomIds, [groupRoom.id]);
    assert.equal(kernel.getRoom(groupRoom.id)?.preventSleep, true);

    // Sub-room finishes -> releases lock AND auto-resets groupRoom.preventSleep to false
    runningTurns = [];
    snap = guard.sync();
    assert.equal(snap.active, false);
    assert.equal(killedCount, 3);
    assert.equal(kernel.getRoom(groupRoom.id)?.preventSleep, false);

    // 2g. Archived room never holds sleep guard
    kernel.updateRoom(groupRoom.id, { archived: true, preventSleep: true });
    runningGroups.add(groupRoom.id);
    snap = guard.sync();
    assert.equal(snap.active, false);
    runningGroups.clear();
    kernel.updateRoom(groupRoom.id, { archived: false, preventSleep: false });

    // 2h. Delayed grace window: steer/supersede preserves switch; idle completion resets after grace
    let delayedResets: string[] = [];
    let delayedRunning: string[] = [roomA.id];
    kernel.updateRoom(roomA.id, { preventSleep: true });
    const delayedGuard = new SleepGuard({
      listRooms: () => kernel.listRooms(),
      listRunningTurnRoomIds: () => delayedRunning,
      isSquadGroupRunning: () => false,
      autoResetDelayMs: 60,
      onAutoResetRooms: (roomIds) => {
        for (const id of roomIds) {
          delayedResets.push(id);
          kernel.updateRoom(id, { preventSleep: false });
        }
      },
      platform: "darwin",
      parentPid: 12345,
      spawnCaffeinate: () => ({
        pid: ++fakePid,
        kill: () => true,
        on: () => ({}) as SleepGuardProcessHandle,
      }),
    });
    assert.equal(delayedGuard.sync().active, true);
    // Simulate superseded steer abort -> stays true immediately and across new turn start
    delayedRunning = [];
    assert.equal(delayedGuard.sync({ suppressAutoResetRoomIds: [roomA.id] }).active, false);
    delayedRunning = [roomA.id];
    assert.equal(delayedGuard.sync().active, true);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(kernel.getRoom(roomA.id)?.preventSleep, true);
    assert.deepEqual(delayedResets, []);

    // Normal completion -> caffeinate released immediately, switch resets after 60ms grace
    delayedRunning = [];
    assert.equal(delayedGuard.sync().active, false);
    assert.equal(kernel.getRoom(roomA.id)?.preventSleep, true);
    await waitFor(() => kernel.getRoom(roomA.id)?.preventSleep === false, 1000);
    assert.deepEqual(delayedResets, [roomA.id]);
    delayedGuard.dispose();

    // 3. Real macOS caffeinate smoke test (darwin only)
    if (process.platform === "darwin") {
      kernel.updateRoom(groupRoom.id, { preventSleep: false });
      kernel.updateRoom(roomA.id, { preventSleep: true });
      let realRunning = [roomA.id];
      const realGuard = new SleepGuard({
        listRooms: () => kernel.listRooms(),
        listRunningTurnRoomIds: () => realRunning,
        isSquadGroupRunning: () => false,
      });
      const realSnap = realGuard.sync();
      assert.equal(realSnap.supported, true);
      assert.equal(realSnap.active, true);
      assert.ok(realSnap.pid && realSnap.pid > 0, "Real caffeinate pid should exist");
      assert.equal(isPidAlive(realSnap.pid), true, "Real caffeinate process should be alive");

      realRunning = [];
      const releasedSnap = realGuard.sync();
      assert.equal(releasedSnap.active, false);
      await waitFor(() => !isPidAlive(realSnap.pid!), 2000);
      realGuard.dispose();
    }

    // 4. Global LAN sleep guard mode (ac-only -s vs always -i vs per-room override)
    let globalMode: GlobalSleepGuardMode = "ac-only";
    let globalRunning: string[] = [];
    const globalArgs: string[][] = [];
    let globalKills = 0;
    let globalPid = 92000;
    kernel.updateRoom(roomA.id, { preventSleep: false });
    const globalGuard = new SleepGuard({
      listRooms: () => kernel.listRooms(),
      listRunningTurnRoomIds: () => globalRunning,
      isSquadGroupRunning: () => false,
      getGlobalMode: () => globalMode,
      platform: "darwin",
      parentPid: 23456,
      spawnCaffeinate: (args) => {
        globalArgs.push(args);
        const handle: SleepGuardProcessHandle = {
          pid: ++globalPid,
          kill: () => {
            globalKills += 1;
            return true;
          },
          on: () => handle,
        };
        return handle;
      },
    });
    let gSnap = globalGuard.sync();
    assert.equal(gSnap.active, true);
    assert.equal(gSnap.assertionFlag, "-s");
    assert.deepEqual(globalArgs[0], ["-s", "-w", "23456"]);

    // Room with preventSleep=true starts running -> upgrades -s to -i
    kernel.updateRoom(roomA.id, { preventSleep: true });
    globalRunning = [roomA.id];
    gSnap = globalGuard.sync();
    assert.equal(gSnap.assertionFlag, "-i");
    assert.equal(globalKills, 1);
    assert.deepEqual(globalArgs[1], ["-i", "-w", "23456"]);

    // Room finishes -> downgrades back to -s for LAN ac-only
    globalRunning = [];
    kernel.updateRoom(roomA.id, { preventSleep: false });
    gSnap = globalGuard.sync();
    assert.equal(gSnap.assertionFlag, "-s");
    assert.equal(globalKills, 2);

    // Switch global mode to always -> -i, then off -> stopped
    globalMode = "always";
    gSnap = globalGuard.sync();
    assert.equal(gSnap.assertionFlag, "-i");
    globalMode = "off";
    gSnap = globalGuard.sync();
    assert.equal(gSnap.active, false);
    assert.equal(gSnap.assertionFlag, null);
    globalGuard.dispose();

    // 4b. Global idle auto-sleep timeout, activity reset, running-work pause, and per-room override
    let fakeNowMs = 1_000_000;
    let idleMode: GlobalSleepGuardMode = "ac-only";
    let idleTimeoutMs = 1000;
    let idleRunning: string[] = [];
    const idleSpawned: string[][] = [];
    let idleKills = 0;
    let idleFakePid = 93000;
    kernel.updateRoom(roomA.id, { preventSleep: false });
    kernel.updateRoom(roomB.id, { preventSleep: false });
    const idleGuard = new SleepGuard({
      listRooms: () => kernel.listRooms(),
      listRunningTurnRoomIds: () => idleRunning,
      isSquadGroupRunning: () => false,
      getGlobalMode: () => idleMode,
      getGlobalIdleTimeoutMs: () => idleTimeoutMs,
      now: () => fakeNowMs,
      platform: "darwin",
      parentPid: 34567,
      spawnCaffeinate: (args) => {
        idleSpawned.push(args);
        const handle: SleepGuardProcessHandle = {
          pid: ++idleFakePid,
          kill: () => {
            idleKills += 1;
            return true;
          },
          on: () => handle,
        };
        return handle;
      },
    });
    let iSnap = idleGuard.sync();
    assert.equal(iSnap.active, true);
    assert.equal(iSnap.assertionFlag, "-s");
    assert.equal(iSnap.idleTimedOut, false);
    assert.equal(iSnap.idleRemainingMs, 1000);

    // Advance 600ms -> still active, 400ms remaining
    fakeNowMs += 600;
    iSnap = idleGuard.sync();
    assert.equal(iSnap.active, true);
    assert.equal(iSnap.idleTimedOut, false);
    assert.equal(iSnap.idleRemainingMs, 400);

    // Running turn (even without room.preventSleep) pauses/resets countdown
    idleRunning = [roomB.id];
    fakeNowMs += 2000;
    iSnap = idleGuard.sync();
    assert.equal(iSnap.active, true);
    assert.equal(iSnap.idleTimedOut, false);
    assert.equal(iSnap.idleRemainingMs, 1000);

    // Turn finishes -> countdown starts fresh from fakeNowMs
    idleRunning = [];
    iSnap = idleGuard.sync();
    assert.equal(iSnap.active, true);
    assert.equal(iSnap.idleTimedOut, false);

    // Advance 1000ms with no work & no user activity -> releases caffeinate so Mac can sleep
    fakeNowMs += 1000;
    iSnap = idleGuard.sync();
    assert.equal(iSnap.active, false);
    assert.equal(iSnap.assertionFlag, null);
    assert.equal(iSnap.idleTimedOut, true);
    assert.equal(iSnap.idleRemainingMs, 0);
    assert.equal(idleKills, 1);

    // Per-room preventSleep=true still overrides even while global idleTimedOut is true
    kernel.updateRoom(roomA.id, { preventSleep: true });
    idleRunning = [roomA.id];
    iSnap = idleGuard.sync();
    assert.equal(iSnap.active, true);
    assert.equal(iSnap.assertionFlag, "-i");

    // Room A finishes -> resets lastActivityAt and drops back to -s
    idleRunning = [];
    kernel.updateRoom(roomA.id, { preventSleep: false });
    iSnap = idleGuard.sync();
    assert.equal(iSnap.active, true);
    assert.equal(iSnap.assertionFlag, "-s");
    assert.equal(iSnap.idleTimedOut, false);

    // Let it time out again, then verify recordActivity() immediately re-arms -s
    fakeNowMs += 1200;
    iSnap = idleGuard.sync();
    assert.equal(iSnap.active, false);
    assert.equal(iSnap.idleTimedOut, true);
    iSnap = idleGuard.recordActivity();
    assert.equal(iSnap.active, true);
    assert.equal(iSnap.assertionFlag, "-s");
    assert.equal(iSnap.idleTimedOut, false);
    assert.equal(iSnap.idleRemainingMs, 1000);

    // Setting idleTimeoutMs = 0 disables timeout even after huge idle duration
    idleTimeoutMs = 0;
    fakeNowMs += 999_999;
    iSnap = idleGuard.sync();
    assert.equal(iSnap.active, true);
    assert.equal(iSnap.idleTimedOut, false);
    assert.equal(iSnap.idleRemainingMs, null);
    idleGuard.dispose();

    // 4c. DarkWake regression & unattended scheduled task sleep lifecycle
    {
      let dwNowMs = 5_000_000;
      let dwInteractive: string[] = [];
      let dwAllRunning: string[] = [];
      let dwScheduledRunning = false;
      let dwSpawns: string[][] = [];
      let dwKills = 0;
      let dwPid = 94000;
      const dwGuard = new SleepGuard({
        listRooms: () => kernel.listRooms(),
        listRunningTurnRoomIds: () => dwAllRunning,
        listRunningInteractiveTurnRoomIds: () => dwInteractive,
        hasRunningScheduledWork: () => dwScheduledRunning,
        isSquadGroupRunning: () => false,
        getGlobalMode: () => "ac-only",
        getGlobalIdleTimeoutMs: () => 1_000,
        now: () => dwNowMs,
        platform: "darwin",
        parentPid: 45678,
        spawnCaffeinate: (args) => {
          dwSpawns.push(args);
          const handle: SleepGuardProcessHandle = {
            pid: ++dwPid,
            kill: () => {
              dwKills += 1;
              return true;
            },
            on: () => handle,
          };
          return handle;
        },
      });

      assert.equal(dwGuard.sync().assertionFlag, "-s");
      dwNowMs += 1_000;
      let dwSnap = dwGuard.sync();
      assert.equal(dwSnap.active, false);
      assert.equal(dwSnap.idleTimedOut, true);
      assert.equal(dwKills, 1);

      // Simulate macOS DarkWake 15 minutes later with zero user input -> MUST stay timed out & NOT re-arm!
      dwNowMs += 15 * 60_000;
      dwSnap = dwGuard.sync();
      assert.equal(dwSnap.active, false, "DarkWake clock jump must NOT re-arm caffeinate");
      assert.equal(dwSnap.idleTimedOut, true);
      assert.equal(dwSpawns.length, 1);

      // Unattended scheduled task wakes up while idleTimedOut=true -> holds -i during task,
      // then IMMEDIATELY drops caffeinate when finished without extending idle window!
      dwAllRunning = [roomB.id];
      dwScheduledRunning = true;
      dwSnap = dwGuard.sync();
      assert.equal(dwSnap.active, true);
      assert.equal(dwSnap.assertionFlag, "-i");
      assert.equal(dwSnap.idleTimedOut, true);

      dwNowMs += 120_000;
      dwAllRunning = [];
      dwScheduledRunning = false;
      dwSnap = dwGuard.sync();
      assert.equal(dwSnap.active, false, "Unattended schedule finish must let Mac return to sleep immediately");
      assert.equal(dwSnap.assertionFlag, null);
      assert.equal(dwSnap.idleTimedOut, true);

      // Genuine user wake / interaction immediately re-arms global -s
      dwSnap = dwGuard.recordActivity();
      assert.equal(dwSnap.active, true);
      assert.equal(dwSnap.assertionFlag, "-s");
      assert.equal(dwSnap.idleTimedOut, false);
      dwGuard.dispose();
    }

    // 5. LanAccessManager persistence, pairing, cookie auth & rotation
    let lanMgr = new LanAccessManager(tmpDir);
    assert.equal(lanMgr.getConfig().enabled, false);
    assert.equal(lanMgr.getConfig().sleepGuardMode, "ac-only");
    assert.equal(lanMgr.getConfig().sleepGuardIdleMinutes, 120);
    assert.equal(lanMgr.getEffectiveSleepGuardMode(), "off");
    assert.equal(lanMgr.getEffectiveSleepGuardIdleMs(), 0);
    assert.match(lanMgr.getConfig().passcode, /^\d{6}$/);

    const oldPasscode = lanMgr.getConfig().passcode;
    const oldPairToken = lanMgr.getPairingToken();
    lanMgr.updateConfig({
      enabled: true,
      sleepGuardMode: "always",
      sleepGuardIdleMinutes: 60,
    });
    lanMgr = new LanAccessManager(tmpDir);
    assert.equal(lanMgr.getConfig().enabled, true);
    assert.equal(lanMgr.getConfig().sleepGuardMode, "always");
    assert.equal(lanMgr.getConfig().sleepGuardIdleMinutes, 60);
    assert.equal(lanMgr.getEffectiveSleepGuardMode(), "always");
    assert.equal(lanMgr.getEffectiveSleepGuardIdleMs(), 60 * 60_000);
    lanMgr.updateConfig({ sleepGuardIdleMinutes: 0 });
    assert.equal(lanMgr.getEffectiveSleepGuardIdleMs(), 0);
    lanMgr.updateConfig({ sleepGuardMode: "off", sleepGuardIdleMinutes: 120 });
    assert.equal(lanMgr.getEffectiveSleepGuardIdleMs(), 0);
    lanMgr.updateConfig({ sleepGuardMode: "always", sleepGuardIdleMinutes: 120 });
    assert.equal(lanMgr.verifyPasscode(oldPasscode), true);
    assert.equal(lanMgr.verifyPasscode("000000" === oldPasscode ? "111111" : "000000"), false);
    assert.equal(lanMgr.verifyPairingToken(oldPairToken), true);

    const cookieVal = lanMgr.issueSessionCookieValue();
    assert.equal(
      lanMgr.isRequestAuthenticated({ cookieHeader: `tedcub_lan_session=${encodeURIComponent(cookieVal)}` }),
      true,
    );
    lanMgr.rotatePasscode();
    assert.equal(lanMgr.verifyPairingToken(oldPairToken), false, "Rotating must invalidate old pair token");
    assert.equal(
      lanMgr.isRequestAuthenticated({ cookieHeader: `tedcub_lan_session=${encodeURIComponent(cookieVal)}` }),
      false,
      "Rotating must invalidate old session cookies",
    );
    assert.equal(isLoopbackRemoteAddress("127.0.0.1"), true);
    assert.equal(isLoopbackRemoteAddress("::1"), true);
    assert.equal(isLoopbackRemoteAddress("::ffff:127.0.0.1"), true);
    assert.equal(isLoopbackRemoteAddress("192.168.50.12"), false);
    assert.equal(isLoopbackRemoteAddress(""), false, "Empty address must fail closed");
    assert.equal(isLoopbackRemoteAddress(null), false, "Null address must fail closed");

    assert.equal(isAllowedLocalOrLanOrigin("http://127.0.0.1:3789", false), true);
    assert.equal(isAllowedLocalOrLanOrigin("http://localhost:5173", false), true);
    assert.equal(isAllowedLocalOrLanOrigin("http://192.168.1.25:3789", false), false);
    assert.equal(isAllowedLocalOrLanOrigin("http://192.168.1.25:3789", true), true);
    assert.equal(isAllowedLocalOrLanOrigin("http://100.64.10.2:3789", true), true);
    assert.equal(isAllowedLocalOrLanOrigin("http://my-mac.local:3789", true), true);
    assert.equal(isAllowedLocalOrLanOrigin("https://evil.example.com", true), false);

    assert.equal(isReachableLanInterfaceEntry("en0", "192.168.50.48"), true);
    assert.equal(isReachableLanInterfaceEntry("utun3", "100.64.10.2"), true);
    assert.equal(isReachableLanInterfaceEntry("utun4", "198.18.0.1"), false, "Proxy Fake-IP TUN must be excluded");
    assert.equal(isReachableLanInterfaceEntry("utun4", "198.19.0.1"), false, "Proxy Fake-IP TUN 198.19/16 must be excluded");
    assert.equal(isReachableLanInterfaceEntry("en0", "169.254.1.2"), false, "Link-local IPv4 must be excluded");

    // 6. Real HTTP middleware, route order, cookie auth, and /api/mcp isolation test
    {
      const httpApp = new Hono();
      const mgr = new LanAccessManager(tmpDir);
      let simulatedRemote = "127.0.0.1";
      const getRemote = (c: Context): string => {
        const envObj = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
        const real = envObj?.incoming?.socket?.remoteAddress;
        return simulatedRemote || real || "";
      };

      httpApp.use("/api/*", async (c, next) => {
        if (isLoopbackRemoteAddress(getRemote(c))) return next();
        if (!mgr.getConfig().enabled) return c.json({ error: "LAN access is disabled" }, 403);
        const p = c.req.path;
        if (p === "/api/lan/status" || p === "/api/lan/login" || p === "/api/lan/logout") {
          return next();
        }
        if (p === "/api/mcp") return c.json({ error: "MCP endpoint is localhost-only" }, 403);
        const ok = mgr.isRequestAuthenticated({
          cookieHeader: c.req.header("cookie"),
          authorizationHeader: c.req.header("authorization"),
          passcodeHeader: c.req.header("x-tedcub-lan-code"),
        });
        if (!ok) return c.json({ error: "LAN authentication required", lanAuthRequired: true }, 401);
        return next();
      });

      httpApp.get("/api/rooms", (c) => c.json({ ok: true }));
      httpApp.post("/api/mcp", (c) => c.json({ ok: true }));
      httpApp.get("/api/lan/status", (c) => {
        const isLoop = isLoopbackRemoteAddress(getRemote(c));
        const authed =
          isLoop ||
          mgr.isRequestAuthenticated({
            cookieHeader: c.req.header("cookie"),
            authorizationHeader: c.req.header("authorization"),
            passcodeHeader: c.req.header("x-tedcub-lan-code"),
          });
        return c.json({ ok: true, enabled: mgr.getConfig().enabled, isLoopback: isLoop, authenticated: authed });
      });
      httpApp.post("/api/lan/config", async (c) => {
        if (!isLoopbackRemoteAddress(getRemote(c))) return c.json({ error: "Forbidden" }, 403);
        const body = (await c.req.json()) as { enabled?: boolean };
        mgr.updateConfig({ enabled: body.enabled });
        return c.json({ ok: true, enabled: mgr.getConfig().enabled });
      });
      httpApp.post("/api/lan/login", async (c) => {
        const body = (await c.req.json()) as { passcode?: string; pairToken?: string };
        const ok =
          (body.pairToken && mgr.verifyPairingToken(body.pairToken)) ||
          (body.passcode && mgr.verifyPasscode(body.passcode));
        if (!ok) return c.json({ ok: false }, 401);
        const val = encodeURIComponent(mgr.issueSessionCookieValue());
        c.header("Set-Cookie", `${LAN_SESSION_COOKIE_NAME}=${val}; Path=/; HttpOnly; SameSite=Lax`);
        return c.json({ ok: true, authenticated: true });
      });
      // Wildcard fallback registered AFTER /api/lan/* (must not shadow /api/lan/status)
      httpApp.get("*", (c) => {
        if (c.req.path.startsWith("/api/")) return c.json({ error: "Not Found" }, 404);
        return c.text("<html></html>");
      });

      const srv = createAdaptorServer({ fetch: httpApp.fetch, hostname: "127.0.0.1" }) as http.Server;
      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const addr = srv.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;

      try {
        // Loopback can read status and update config
        let r = await fetch(`${base}/api/lan/status`);
        assert.equal(r.status, 200);
        let body = (await r.json()) as { ok: boolean; isLoopback: boolean; authenticated: boolean };
        assert.equal(body.isLoopback, true);
        assert.equal(body.authenticated, true);

        // Disable LAN -> remote LAN client gets 403 on /api/rooms
        await fetch(`${base}/api/lan/config`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: false }),
        });
        simulatedRemote = "192.168.1.88";
        r = await fetch(`${base}/api/rooms`);
        assert.equal(r.status, 403);

        // Enable LAN from loopback
        simulatedRemote = "127.0.0.1";
        await fetch(`${base}/api/lan/config`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: true }),
        });

        // Remote unauthenticated client gets 401 on /api/rooms, 200 unauthed on /api/lan/status
        simulatedRemote = "192.168.1.88";
        r = await fetch(`${base}/api/rooms`);
        assert.equal(r.status, 401);
        r = await fetch(`${base}/api/lan/status`);
        assert.equal(r.status, 200);
        body = (await r.json()) as { ok: boolean; isLoopback: boolean; authenticated: boolean };
        assert.equal(body.isLoopback, false);
        assert.equal(body.authenticated, false);

        // Remote cannot call /api/lan/config
        r = await fetch(`${base}/api/lan/config`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(r.status, 401);

        // Remote logs in with pairToken -> gets HttpOnly session cookie
        r = await fetch(`${base}/api/lan/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pairToken: mgr.getPairingToken() }),
        });
        assert.equal(r.status, 200);
        const setCookie = r.headers.get("set-cookie") || "";
        const cookiePair = setCookie.split(";")[0];
        assert.ok(cookiePair.startsWith(`${LAN_SESSION_COOKIE_NAME}=`));

        // Authenticated remote can access /api/rooms, CANNOT modify /api/lan/config, CANNOT hit /api/mcp
        r = await fetch(`${base}/api/rooms`, { headers: { Cookie: cookiePair } });
        assert.equal(r.status, 200);
        r = await fetch(`${base}/api/lan/config`, {
          method: "POST",
          headers: { Cookie: cookiePair, "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(r.status, 403);
        r = await fetch(`${base}/api/mcp`, {
          method: "POST",
          headers: { Cookie: cookiePair, "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(r.status, 403);

        // LanListenerManager disabled/enabled/disposed lifecycle smoke
        const listenerMgr = new LanListenerManager({
          fetch: httpApp.fetch,
          port: 0,
          mainBindHost: "127.0.0.1",
        });
        assert.deepEqual(listenerMgr.sync(false).boundIps, []);
        listenerMgr.dispose();
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    }

    // 7. Custom Remote URL validation, CORS origin allowlist, persistence & QR endpoint
    {
      assert.deepEqual(normalizeCustomRemoteUrl(""), { value: "" });
      assert.deepEqual(normalizeCustomRemoteUrl("   "), { value: "" });
      assert.deepEqual(normalizeCustomRemoteUrl("https://tedcub.example.com/"), {
        value: "https://tedcub.example.com",
      });
      assert.deepEqual(normalizeCustomRemoteUrl("http://frp.example.com:23456"), {
        value: "http://frp.example.com:23456",
      });
      assert.ok(normalizeCustomRemoteUrl("ftp://tedcub.example.com").error);
      assert.ok(normalizeCustomRemoteUrl("https://user:pass@tedcub.example.com").error);
      assert.ok(normalizeCustomRemoteUrl("https://tedcub.example.com/subpath").error);
      assert.ok(normalizeCustomRemoteUrl("https://tedcub.example.com/?pair=123").error);
      assert.ok(normalizeCustomRemoteUrl("http://127.0.0.1:3789").error);
      assert.ok(normalizeCustomRemoteUrl("http://localhost:3789").error);

      assert.equal(
        isAllowedLocalOrLanOrigin("https://tedcub.example.com:8443", true, "https://tedcub.example.com:8443"),
        true,
      );
      assert.equal(
        isAllowedLocalOrLanOrigin("https://tedcub.example.com:8443", false, "https://tedcub.example.com:8443"),
        false,
      );
      assert.equal(
        isAllowedLocalOrLanOrigin("https://other.example.com:8443", true, "https://tedcub.example.com:8443"),
        false,
      );
      assert.equal(
        isAllowedLocalOrLanOrigin("http://tedcub.example.com:8443", true, "https://tedcub.example.com:8443"),
        false,
      );

      const mgrCustom = new LanAccessManager(tmpDir);
      mgrCustom.updateConfig({ enabled: true, customRemoteUrl: "https://tedcub.example.com:8443/" });
      const reloaded = new LanAccessManager(tmpDir);
      assert.equal(reloaded.getConfig().customRemoteUrl, "https://tedcub.example.com:8443");
      const customEp = reloaded.buildEndpoints(3789).find((ep) => ep.kind === "custom");
      assert.ok(customEp, "Custom remote endpoint must appear in buildEndpoints()");
      assert.equal(customEp.url, "https://tedcub.example.com:8443");
      assert.ok(customEp.pairUrl.startsWith("https://tedcub.example.com:8443/?pair="));

      reloaded.updateConfig({ customRemoteUrl: "" });
      assert.equal(reloaded.getConfig().customRemoteUrl, "");
      assert.equal(
        reloaded.buildEndpoints(3789).some((ep) => ep.kind === "custom"),
        false,
      );
    }

    // 8. Reverse-proxy loopback auth bypass protection
    {
      const mkHeaders = (rec: Record<string, string>) => (name: string) => rec[name.toLowerCase()];
      // Genuine desktop / Vite dev loopback
      assert.equal(
        isDirectLoopbackRequest({
          remoteAddress: "127.0.0.1",
          hostHeader: "127.0.0.1:3789",
          originHeader: "http://127.0.0.1:3789",
          getHeader: mkHeaders({}),
        }),
        true,
      );
      assert.equal(
        isDirectLoopbackRequest({
          remoteAddress: "::ffff:127.0.0.1",
          hostHeader: "localhost:3789",
          originHeader: "http://localhost:5178",
          getHeader: mkHeaders({}),
        }),
        true,
      );
      // Local cloudflared / nginx / tailscale funnel forwarding to 127.0.0.1 MUST NOT bypass auth
      assert.equal(
        isDirectLoopbackRequest({
          remoteAddress: "127.0.0.1",
          hostHeader: "127.0.0.1:3789",
          getHeader: mkHeaders({ "cf-connecting-ip": "203.0.113.5" }),
        }),
        false,
      );
      assert.equal(
        isDirectLoopbackRequest({
          remoteAddress: "127.0.0.1",
          hostHeader: "127.0.0.1:3789",
          getHeader: mkHeaders({ "x-forwarded-for": "203.0.113.5" }),
        }),
        false,
      );
      assert.equal(
        isDirectLoopbackRequest({
          remoteAddress: "127.0.0.1",
          hostHeader: "127.0.0.1:3789",
          getHeader: mkHeaders({ "tailscale-user-login": "alice@example.com" }),
        }),
        false,
      );
      // Local raw TCP FRP forwarding to 127.0.0.1 sends non-loopback Host
      assert.equal(
        isDirectLoopbackRequest({
          remoteAddress: "127.0.0.1",
          hostHeader: "cn-node.example.com:23456",
          getHeader: mkHeaders({}),
        }),
        false,
      );
      // Non-loopback Origin header on loopback socket must also require remote auth
      assert.equal(
        isDirectLoopbackRequest({
          remoteAddress: "127.0.0.1",
          hostHeader: "127.0.0.1:3789",
          originHeader: "https://tedcub.example.com",
          getHeader: mkHeaders({}),
        }),
        false,
      );
      // Remote NAS reverse proxy socket
      assert.equal(
        isDirectLoopbackRequest({
          remoteAddress: "192.168.50.10",
          hostHeader: "127.0.0.1:3789",
          getHeader: mkHeaders({}),
        }),
        false,
      );
    }

    // 9. Login brute-force rate limiter (per-client backoff + global anti-XFF-spoofing bucket)
    {
      const limiter = new LanLoginRateLimiter({
        maxFailuresBeforeLock: 3,
        baseLockMs: 10_000,
        maxLockMs: 60_000,
        globalMaxFailures: 6,
        globalBaseLockMs: 15_000,
      });
      let now = 1_000_000;
      const keyA = extractClientKeyForRateLimit({
        remoteAddress: "127.0.0.1",
        getHeader: (h) => (h === "x-forwarded-for" ? "198.51.100.10, 10.0.0.1" : undefined),
      });
      assert.equal(keyA, "127.0.0.1|198.51.100.10");

      assert.equal(limiter.check(keyA, now).allowed, true);
      assert.equal(limiter.recordFailure(keyA, now).locked, false);
      assert.equal(limiter.recordFailure(keyA, now).locked, false);
      const third = limiter.recordFailure(keyA, now);
      assert.equal(third.locked, true);
      assert.equal(third.retryAfterSec, 10);
      assert.equal(limiter.check(keyA, now + 5_000).allowed, false);
      assert.equal(limiter.check(keyA, now + 10_001).allowed, true);

      // Exponential backoff on 4th failure -> 20s
      const fourth = limiter.recordFailure(keyA, now + 10_001);
      assert.equal(fourth.locked, true);
      assert.equal(fourth.retryAfterSec, 20);

      // Different spoofed XFF keys hitting global ceiling -> locks brand-new client too
      limiter.recordFailure("127.0.0.1|198.51.100.11", now + 10_002);
      const sixthGlobal = limiter.recordFailure("127.0.0.1|198.51.100.12", now + 10_003);
      assert.equal(sixthGlobal.locked, true);
      assert.equal(limiter.check("127.0.0.1|198.51.100.99", now + 10_004).allowed, false);

      // Valid login clears lock immediately
      limiter.recordSuccess("127.0.0.1|198.51.100.99");
      assert.equal(limiter.check("127.0.0.1|198.51.100.99", now + 10_005).allowed, true);
      limiter.resetAll();
      assert.equal(limiter.check(keyA, now + 10_005).allowed, true);
    }

    // 10. Static asset compression (Brotli & Gzip selection, ratio, round-trip & cache)
    {
      assert.equal(selectStaticEncoding("gzip, deflate, br"), "br");
      assert.equal(selectStaticEncoding("br;q=0, gzip;q=1"), "gzip");
      assert.equal(selectStaticEncoding("identity"), null);
      assert.equal(selectStaticEncoding(undefined), null);

      const cache = new StaticCompressionCache();
      const sampleJs = Buffer.from(
        `export function tedcubBundle(){return ${JSON.stringify("hello-tedcub-remote-access-".repeat(800))};}`,
        "utf8",
      );

      const brRes = cache.compress({
        cacheKey: "bundle.js:1:1",
        ext: ".js",
        content: sampleJs,
        acceptEncoding: "gzip, deflate, br",
      });
      assert.equal(brRes.compressible, true);
      assert.equal(brRes.encoding, "br");
      assert.ok(brRes.body.byteLength < sampleJs.byteLength * 0.2, "Brotli must shrink JS bundle sharply");
      assert.deepEqual(zlib.brotliDecompressSync(brRes.body), sampleJs);
      // Cache hit returns exact same Buffer instance
      const brHit = cache.compress({
        cacheKey: "bundle.js:1:1",
        ext: ".js",
        content: sampleJs,
        acceptEncoding: "br",
      });
      assert.equal(brHit.body, brRes.body);

      const gzRes = cache.compress({
        cacheKey: "bundle.js:1:1",
        ext: ".js",
        content: sampleJs,
        acceptEncoding: "gzip",
      });
      assert.equal(gzRes.encoding, "gzip");
      assert.deepEqual(zlib.gunzipSync(gzRes.body), sampleJs);

      // Non-compressible binary & tiny payload must pass through untouched
      const pngRes = cache.compress({
        cacheKey: "icon.png:1:1",
        ext: ".png",
        content: sampleJs,
        acceptEncoding: "br, gzip",
      });
      assert.equal(pngRes.compressible, false);
      assert.equal(pngRes.encoding, null);
      assert.equal(pngRes.body, sampleJs);

      const tinyRes = cache.compress({
        cacheKey: "tiny.js:1:1",
        ext: ".js",
        content: Buffer.from("console.log(1);"),
        acceptEncoding: "br, gzip",
      });
      assert.equal(tinyRes.encoding, null);
    }

    console.log("PASS verify-sleep-guard");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
