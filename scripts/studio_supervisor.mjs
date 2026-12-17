#!/usr/bin/env node
/**
 * RoboCub (EmbodiedLimb Studio) Dual-Engine Process Supervisor
 *
 * Supervises both isolated engines under a single-instance parent:
 *   1. MuJoCo Python physics simulation server (default port 8792)
 *   2. RoboCub Node core server (default port 8790) with explicit TEDCUB_SHELL_SUPERVISED=1
 *
 * Key guarantees:
 *   - Single-instance lock (runs/supervisor.lock) — eliminates EADDRINUSE on repeated launches
 *   - Clean exit-75 self-restart respawn (<1s) for both Node core and Python sim
 *   - Crash backoff + circuit breaker
 *   - Known-good bundle snapshot + automatic rollback fuse if a newly built server.mjs fails startup health
 *   - Loopback-only authenticated control API (default port 8791) for in-app/AI-triggered restarts
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(process.env.EMBODIED_REPO_ROOT || path.join(__dirname, ".."));
const STUDIO_ROOT = path.join(REPO_ROOT, "studio-app");
const RUNS_DIR = path.resolve(process.env.EMBODIED_RUNS_DIR || path.join(REPO_ROOT, "runs"));

const APP_PORT = Number.parseInt(process.env.EMBODIED_APP_PORT || "8790", 10) || 8790;
const SUPERVISOR_PORT = Number.parseInt(process.env.EMBODIED_SUPERVISOR_PORT || "8791", 10) || 8791;
const SIM_PORT = Number.parseInt(process.env.EMBODIED_SIM_PORT || "8792", 10) || 8792;

const DATA_DIR = path.resolve(process.env.EMBODIED_DATA_DIR || path.join(RUNS_DIR, "tedcub-data"));
const SOP_DIR = path.resolve(process.env.EMBODIED_SOP_DIR || path.join(REPO_ROOT, "sop"));

const LOCK_FILE = path.resolve(process.env.EMBODIED_SUPERVISOR_LOCK_FILE || path.join(RUNS_DIR, "supervisor.lock"));
const STATE_FILE = path.resolve(process.env.EMBODIED_SUPERVISOR_STATE_FILE || path.join(RUNS_DIR, "supervisor.json"));
const SIM_LOG_FILE = path.resolve(process.env.EMBODIED_SIM_LOG || path.join(RUNS_DIR, "sim.log"));
const APP_LOG_FILE = path.resolve(process.env.EMBODIED_APP_LOG || path.join(RUNS_DIR, "app.log"));
const SUPERVISOR_LOG_FILE = path.resolve(process.env.EMBODIED_SUPERVISOR_LOG || path.join(RUNS_DIR, "supervisor.log"));

const NODE_ENTRY = path.resolve(
  process.env.EMBODIED_NODE_ENTRY || path.join(STUDIO_ROOT, "packages", "server", "dist", "server.mjs"),
);
const NODE_LAST_GOOD = path.resolve(
  process.env.EMBODIED_NODE_LAST_GOOD || `${NODE_ENTRY}.last_good`,
);
const SIM_PYTHON = process.env.EMBODIED_SIM_PYTHON || path.join(REPO_ROOT, ".venv", "bin", "python");
const SIM_ARGS = process.env.EMBODIED_SIM_ARGS_JSON
  ? JSON.parse(process.env.EMBODIED_SIM_ARGS_JSON)
  : ["-m", "embodied_studio", "serve", "--port", String(SIM_PORT)];

const HEALTH_TIMEOUT_MS = Number.parseInt(process.env.EMBODIED_HEALTH_TIMEOUT_MS || "15000", 10) || 15000;
const RESTART_EXIT_CODE = 75;
const SUPERVISOR_TOKEN = process.env.EMBODIED_SUPERVISOR_TOKEN || crypto.randomBytes(24).toString("hex");
const SUPERVISOR_URL = `http://127.0.0.1:${SUPERVISOR_PORT}`;
const SIM_URL = `http://127.0.0.1:${SIM_PORT}`;
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const STARTED_AT_MS = Date.now();

fs.mkdirSync(RUNS_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

function ts() {
  return new Date().toISOString();
}

function appendLog(filePath, line) {
  try {
    fs.appendFileSync(filePath, `[${ts()}] ${line}\n`, "utf8");
  } catch {
    // ignore log write failures
  }
}

function logSup(msg) {
  appendLog(SUPERVISOR_LOG_FILE, msg);
  try {
    process.stdout.write(`[Tedcub-Robot-Supervisor] ${msg}\n`);
  } catch {
    // ignore broken pipe
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function fileSha256(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash("sha256").update(buf).digest("hex");
  } catch {
    return null;
  }
}

async function probeHttpOk(url, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!res.ok) return { ok: false, status: res.status };
    const json = await res.json().catch(() => null);
    return { ok: Boolean(json?.ok ?? true), status: res.status, json };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHealth(url, timeoutMs, shouldAbort) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shouldAbort && shouldAbort()) return { ok: false, aborted: true };
    const probe = await probeHttpOk(url, 1200);
    if (probe.ok) return probe;
    await new Promise((r) => setTimeout(r, 300));
  }
  return { ok: false, timeout: true };
}

async function checkExistingSupervisor() {
  if (!fs.existsSync(LOCK_FILE)) return false;
  try {
    const lock = JSON.parse(fs.readFileSync(LOCK_FILE, "utf8"));
    if (lock?.pid && lock.pid !== process.pid && isPidAlive(lock.pid)) {
      const port = Number(lock.supervisorPort) || SUPERVISOR_PORT;
      const health = await probeHttpOk(`http://127.0.0.1:${port}/health`, 1200);
      if (health.ok) {
        return true;
      }
    }
  } catch {
    // stale lock
  }
  return false;
}

function writeLock() {
  fs.writeFileSync(
    LOCK_FILE,
    JSON.stringify(
      {
        pid: process.pid,
        startedAt: new Date(STARTED_AT_MS).toISOString(),
        supervisorPort: SUPERVISOR_PORT,
        appPort: APP_PORT,
        simPort: SIM_PORT,
      },
      null,
      2,
    ),
    "utf8",
  );
}

function removeLockIfOwned() {
  try {
    if (!fs.existsSync(LOCK_FILE)) return;
    const lock = JSON.parse(fs.readFileSync(LOCK_FILE, "utf8"));
    if (lock?.pid === process.pid) {
      fs.unlinkSync(LOCK_FILE);
    }
  } catch {
    // ignore
  }
}

function makeCleanChildEnv(extra) {
  const env = { ...process.env };
  // Never leak host Tedcub supervision flags or unrelated ports into RoboCub children.
  delete env.TEDCUB_SHELL_SUPERVISED;
  delete env.TEDCUB_DETACH_SCRIPT;
  delete env.TEDCUB_RUNTIME_JOBS_FILE;
  delete env.TEDCUB_ROOM_ID;
  delete env.TEDCUB_PERSONA_ID;
  return { ...env, ...extra };
}

let shuttingDown = false;

class ManagedService {
  constructor(opts) {
    this.name = opts.name;
    this.logFile = opts.logFile;
    this.healthUrl = opts.healthUrl;
    this.spawnFactory = opts.spawnFactory;
    this.enableRollback = Boolean(opts.enableRollback);

    this.child = null;
    this.pid = null;
    this.status = "stopped"; // stopped | starting | running | restarting | crashed | circuit_open
    this.restarts = 0;
    this.lastExitCode = null;
    this.lastSignal = null;
    this.lastStartedAt = null;
    this.lastHealthyAt = null;
    this.lastRollback = null;
    this.crashTimestamps = [];
    this.restartTimer = null;
    this.intentionalRestart = false;
    this.rollbackAttemptedForBoot = false;
    this.bootGeneration = 0;
    this.healthWaiters = [];
  }

  snapshot() {
    return {
      name: this.name,
      pid: this.pid,
      status: this.status,
      restarts: this.restarts,
      lastExitCode: this.lastExitCode,
      lastSignal: this.lastSignal,
      lastStartedAt: this.lastStartedAt,
      lastHealthyAt: this.lastHealthyAt,
      lastRollback: this.lastRollback,
    };
  }

  _notifyHealthWaiters(result) {
    const waiters = this.healthWaiters.splice(0, this.healthWaiters.length);
    for (const resolve of waiters) resolve(result);
  }

  _tryRollback(reason) {
    if (!this.enableRollback) return false;
    if (this.rollbackAttemptedForBoot) return false;
    if (!fs.existsSync(NODE_LAST_GOOD)) return false;

    const currentHash = fileSha256(NODE_ENTRY);
    const goodHash = fileSha256(NODE_LAST_GOOD);
    if (!goodHash || currentHash === goodHash) return false;

    try {
      const brokenCopy = `${NODE_ENTRY}.broken`;
      if (fs.existsSync(NODE_ENTRY)) {
        fs.copyFileSync(NODE_ENTRY, brokenCopy);
      }
      fs.copyFileSync(NODE_LAST_GOOD, NODE_ENTRY);
      this.rollbackAttemptedForBoot = true;
      this.lastRollback = {
        at: ts(),
        reason,
        failedHash: currentHash ? currentHash.slice(0, 12) : null,
        restoredHash: goodHash.slice(0, 12),
      };
      const msg = `[Supervisor][ROLLBACK] Restored ${path.basename(NODE_ENTRY)} from known-good snapshot (${this.lastRollback.restoredHash}) because: ${reason}`;
      appendLog(this.logFile, msg);
      logSup(msg);
      persistState();
      return true;
    } catch (err) {
      logSup(`[ROLLBACK ERROR] ${err?.message || err}`);
      return false;
    }
  }

  _snapshotKnownGood() {
    if (!this.enableRollback) return;
    try {
      if (!fs.existsSync(NODE_ENTRY)) return;
      const curHash = fileSha256(NODE_ENTRY);
      const goodHash = fileSha256(NODE_LAST_GOOD);
      if (curHash && curHash !== goodHash) {
        fs.copyFileSync(NODE_ENTRY, NODE_LAST_GOOD);
        logSup(`Updated known-good server snapshot (${curHash.slice(0, 12)})`);
      }
    } catch (err) {
      logSup(`Failed to snapshot known-good bundle: ${err?.message || err}`);
    }
  }

  start(reason = "boot") {
    if (shuttingDown) return;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child && this.pid && isPidAlive(this.pid)) {
      return;
    }

    this.bootGeneration += 1;
    const gen = this.bootGeneration;
    this.status = "starting";
    this.lastStartedAt = ts();
    this.intentionalRestart = false;

    const logFd = fs.openSync(this.logFile, "a");
    appendLog(this.logFile, `[Supervisor] Starting ${this.name} (gen=${gen}, reason=${reason})`);

    const { command, args, cwd, env } = this.spawnFactory();
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", logFd, logFd],
    });
    fs.closeSync(logFd);

    this.child = child;
    this.pid = child.pid ?? null;
    logSup(`Spawned ${this.name} pid=${this.pid} (gen=${gen}, reason=${reason})`);
    persistState();

    // Startup health probe + auto-rollback fuse
    void this._monitorStartupHealth(gen, child);

    child.on("exit", (code, signal) => {
      const exitedPid = child.pid;
      if (this.child === child) {
        this.child = null;
        this.pid = null;
      }
      this.lastExitCode = code;
      this.lastSignal = signal;
      appendLog(this.logFile, `[Supervisor] ${this.name} pid=${exitedPid} exited code=${code} signal=${signal}`);
      logSup(`${this.name} pid=${exitedPid} exited code=${code} signal=${signal}`);

      if (shuttingDown) {
        this.status = "stopped";
        this._notifyHealthWaiters({ ok: false, reason: "shutting_down" });
        persistState();
        return;
      }

      const wasStarting = this.status === "starting";
      const isSelfRestart = code === RESTART_EXIT_CODE || this.intentionalRestart;

      // If a brand-new build crashed during startup before passing /api/health, trip rollback fuse!
      if (wasStarting && !isSelfRestart && this._tryRollback(`crashed_on_startup(code=${code},signal=${signal})`)) {
        this.restarts += 1;
        this.status = "restarting";
        persistState();
        this.restartTimer = setTimeout(() => this.start("rollback_recovery"), 350);
        return;
      }

      if (isSelfRestart) {
        this.restarts += 1;
        this.rollbackAttemptedForBoot = false;
        this.status = "restarting";
        persistState();
        this.restartTimer = setTimeout(() => this.start(code === RESTART_EXIT_CODE ? "self_restart_75" : "manual_restart"), 300);
        return;
      }

      // Unexpected crash: backoff + circuit breaker
      const now = Date.now();
      this.crashTimestamps = this.crashTimestamps.filter((t) => now - t < 60_000);
      this.crashTimestamps.push(now);

      if (this.crashTimestamps.length > 6) {
        this.status = "circuit_open";
        logSup(`[CIRCUIT OPEN] ${this.name} crashed ${this.crashTimestamps.length} times in 60s; pausing auto-restart.`);
        this._notifyHealthWaiters({ ok: false, reason: "circuit_open" });
        persistState();
        return;
      }

      const backoffMs = Math.min(5000, 1000 * Math.pow(1.8, this.crashTimestamps.length - 1));
      this.restarts += 1;
      this.status = "crashed";
      persistState();
      logSup(`Scheduling crash recovery for ${this.name} in ${Math.round(backoffMs)}ms`);
      this.restartTimer = setTimeout(() => this.start("crash_recovery"), backoffMs);
    });
  }

  async _monitorStartupHealth(gen, child) {
    const res = await waitForHealth(
      this.healthUrl,
      HEALTH_TIMEOUT_MS,
      () => shuttingDown || this.bootGeneration !== gen || this.child !== child,
    );
    if (shuttingDown || this.bootGeneration !== gen || this.child !== child) {
      return;
    }
    if (res.ok) {
      this.status = "running";
      this.lastHealthyAt = ts();
      this.rollbackAttemptedForBoot = false;
      this._snapshotKnownGood();
      logSup(`${this.name} pid=${this.pid} passed healthcheck (${this.healthUrl})`);
      persistState();
      this._notifyHealthWaiters({ ok: true, pid: this.pid, health: res.json });
      return;
    }

    // Timed out waiting for startup healthcheck
    logSup(`${this.name} pid=${this.pid} failed startup healthcheck within ${HEALTH_TIMEOUT_MS}ms`);
    if (this._tryRollback(`healthcheck_timeout(${HEALTH_TIMEOUT_MS}ms)`)) {
      this.intentionalRestart = true;
      await this._terminateChild(child);
      return;
    }
    this._notifyHealthWaiters({ ok: false, reason: "healthcheck_timeout" });
  }

  async _terminateChild(child) {
    if (!child || !child.pid || !isPidAlive(child.pid)) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
        return;
      }
      setTimeout(() => {
        if (!done && child.pid && isPidAlive(child.pid)) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
        setTimeout(finish, 300);
      }, 4500);
    });
  }

  async restart(reason = "api_restart", waitHealthy = true) {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.crashTimestamps = [];
    this.rollbackAttemptedForBoot = false;

    const healthPromise = waitHealthy
      ? new Promise((resolve) => this.healthWaiters.push(resolve))
      : Promise.resolve({ ok: true, queued: true });

    if (this.child && this.pid && isPidAlive(this.pid)) {
      this.intentionalRestart = true;
      this.status = "restarting";
      persistState();
      await this._terminateChild(this.child);
    } else {
      this.start(reason);
    }

    return healthPromise;
  }

  async stop() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child) {
      await this._terminateChild(this.child);
    }
    this.status = "stopped";
    persistState();
  }
}

const simService = new ManagedService({
  name: "sim",
  logFile: SIM_LOG_FILE,
  healthUrl: `${SIM_URL}/api/health`,
  enableRollback: false,
  spawnFactory: () => ({
    command: SIM_PYTHON,
    args: SIM_ARGS,
    cwd: REPO_ROOT,
    env: makeCleanChildEnv({
      PYTHONUNBUFFERED: "1",
      EMBODIED_REPO_ROOT: REPO_ROOT,
    }),
  }),
});

const nodeService = new ManagedService({
  name: "node",
  logFile: APP_LOG_FILE,
  healthUrl: `${APP_URL}/api/health`,
  enableRollback: true,
  spawnFactory: () => ({
    command: process.execPath,
    args: [NODE_ENTRY],
    cwd: STUDIO_ROOT,
    env: makeCleanChildEnv({
      PORT: String(APP_PORT),
      TEDCUB_DATA_DIR: DATA_DIR,
      SOP_HUB_DIR: SOP_DIR,
      EMBODIED_REPO_ROOT: REPO_ROOT,
      EMBODIED_SIM_URL: SIM_URL,
      EMBODIED_STUDIO_MODE: "1",
      TEDCUB_SHELL_SUPERVISED: "1",
      EMBODIED_SUPERVISOR_URL: SUPERVISOR_URL,
      EMBODIED_SUPERVISOR_TOKEN: SUPERVISOR_TOKEN,
    }),
  }),
});

function getStatusSnapshot() {
  return {
    ok: true,
    brand: "Tedcub Robot",
    supervisorPid: process.pid,
    startedAtMs: STARTED_AT_MS,
    uptimeMs: Date.now() - STARTED_AT_MS,
    ports: {
      app: APP_PORT,
      supervisor: SUPERVISOR_PORT,
      sim: SIM_PORT,
    },
    sim: simService.snapshot(),
    node: nodeService.snapshot(),
  };
}

function persistState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(getStatusSnapshot(), null, 2), "utf8");
  } catch {
    // ignore
  }
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function createControlServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", SUPERVISOR_URL);
    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, getStatusSnapshot());
    }

    const auth = req.headers.authorization || "";
    if (auth !== `Bearer ${SUPERVISOR_TOKEN}`) {
      return sendJson(res, 401, { ok: false, error: "Unauthorized supervisor control request" });
    }

    if (req.method === "POST" && url.pathname === "/restart") {
      const body = await readJsonBody(req);
      const target = String(body.target || "sim");
      const reason = String(body.reason || "api_restart");
      const waitHealthy = body.waitHealthy !== false;

      if (target === "sim") {
        logSup(`Control API requested sim restart (reason=${reason})`);
        const simRes = await simService.restart(reason, waitHealthy);
        return sendJson(res, simRes.ok ? 200 : 500, {
          ok: Boolean(simRes.ok),
          target: "sim",
          sim: simService.snapshot(),
          result: simRes,
        });
      }

      if (target === "node") {
        logSup(`Control API requested node restart (reason=${reason})`);
        // Reply first if caller might be the Node server itself, then restart shortly after
        if (!waitHealthy) {
          sendJson(res, 200, { ok: true, target: "node", restarting: true });
          setTimeout(() => void nodeService.restart(reason, true), 150);
          return;
        }
        const nodeRes = await nodeService.restart(reason, true);
        return sendJson(res, nodeRes.ok ? 200 : 500, {
          ok: Boolean(nodeRes.ok),
          target: "node",
          node: nodeService.snapshot(),
          result: nodeRes,
        });
      }

      if (target === "all") {
        logSup(`Control API requested full dual-engine restart (reason=${reason})`);
        const simRes = await simService.restart(reason, true);
        if (!waitHealthy) {
          sendJson(res, 200, { ok: Boolean(simRes.ok), target: "all", sim: simService.snapshot(), restartingNode: true });
          setTimeout(() => void nodeService.restart(reason, true), 150);
          return;
        }
        const nodeRes = await nodeService.restart(reason, true);
        return sendJson(res, simRes.ok && nodeRes.ok ? 200 : 500, {
          ok: Boolean(simRes.ok && nodeRes.ok),
          target: "all",
          sim: simService.snapshot(),
          node: nodeService.snapshot(),
        });
      }

      return sendJson(res, 400, { ok: false, error: `Unknown target: ${target}` });
    }

    if (req.method === "POST" && url.pathname === "/shutdown") {
      sendJson(res, 200, { ok: true, shuttingDown: true });
      setTimeout(() => void shutdown("api_shutdown"), 80);
      return;
    }

    return sendJson(res, 404, { ok: false, error: "Not found" });
  });
}

let controlServer = null;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logSup(`Shutting down Tedcub Robot supervisor (${signal})...`);
  try {
    await Promise.all([nodeService.stop(), simService.stop()]);
  } finally {
    if (controlServer) {
      await new Promise((r) => controlServer.close(() => r()));
    }
    removeLockIfOwned();
    persistState();
    logSup("Supervisor stopped cleanly.");
    process.exit(0);
  }
}

async function main() {
  if (await checkExistingSupervisor()) {
    console.log(`[Tedcub-Robot-Supervisor] Already running on ${SUPERVISOR_URL} (app=${APP_URL}, sim=${SIM_URL}).`);
    process.exit(0);
  }

  writeLock();
  controlServer = createControlServer();
  await new Promise((resolve, reject) => {
    controlServer.once("error", reject);
    controlServer.listen(SUPERVISOR_PORT, "127.0.0.1", () => resolve());
  });
  logSup(`Control server listening at ${SUPERVISOR_URL} (app=${APP_PORT}, sim=${SIM_PORT})`);

  // Boot simulation engine first, then RoboCub Node core
  simService.start("initial_boot");
  await waitForHealth(`${SIM_URL}/api/health`, Math.min(HEALTH_TIMEOUT_MS, 10_000), () => shuttingDown);
  nodeService.start("initial_boot");

  persistState();

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  logSup(`Fatal error: ${err?.stack || err}`);
  removeLockIfOwned();
  process.exit(1);
});
