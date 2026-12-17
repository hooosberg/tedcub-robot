#!/usr/bin/env node
/**
 * End-to-end verification test for scripts/studio_supervisor.mjs:
 *  1) Boots isolated mock sim + mock node on ephemeral test ports
 *  2) Verifies single-instance lock rejects duplicate supervisor launch cleanly
 *  3) Verifies Bearer auth on control API (401 unauthenticated, 200 authenticated)
 *  4) Verifies hot-restart of sim leaves node PID untouched
 *  5) Verifies exit-75 self-restart respawns node cleanly with new PID
 *  6) Verifies auto-rollback fuse restores .last_good when a newly written server bundle crashes on boot
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SUPERVISOR_SCRIPT = path.join(__dirname, "studio_supervisor.mjs");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "robocub-sup-test-"));
const mockSimPath = path.join(tmpDir, "mock_sim.mjs");
const mockNodePath = path.join(tmpDir, "mock_node.mjs");
const mockLastGoodPath = `${mockNodePath}.last_good`;

const APP_PORT = 18790;
const SUP_PORT = 18791;
const SIM_PORT = 18792;
const TOKEN = "test-supervisor-token-robocub";

const GOOD_SIM_CODE = `
import http from "node:http";
const port = Number(process.env.MOCK_SIM_PORT || ${SIM_PORT});
const srv = http.createServer((req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, pid: process.pid, kind: "mock-sim" }));
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(port, "127.0.0.1");
process.on("SIGTERM", () => { srv.close(() => process.exit(0)); });
`;

const GOOD_NODE_CODE = `
import http from "node:http";
const port = Number(process.env.PORT || ${APP_PORT});
const startedAtMs = Date.now();
const srv = http.createServer((req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      ok: true,
      pid: process.pid,
      startedAtMs,
      supervised: process.env.TEDCUB_SHELL_SUPERVISED === "1",
      version: "good-v1",
    }));
    return;
  }
  if (req.url === "/trigger-exit-75") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    setTimeout(() => process.exit(75), 50);
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(port, "127.0.0.1");
process.on("SIGTERM", () => { srv.close(() => process.exit(0)); });
`;

const BROKEN_NODE_CODE = `
console.error("Simulated broken build crash!");
process.exit(1);
`;

fs.writeFileSync(mockSimPath, GOOD_SIM_CODE, "utf8");
fs.writeFileSync(mockNodePath, GOOD_NODE_CODE, "utf8");

const baseEnv = {
  ...process.env,
  EMBODIED_RUNS_DIR: tmpDir,
  EMBODIED_DATA_DIR: path.join(tmpDir, "data"),
  EMBODIED_APP_PORT: String(APP_PORT),
  EMBODIED_SUPERVISOR_PORT: String(SUP_PORT),
  EMBODIED_SIM_PORT: String(SIM_PORT),
  EMBODIED_SUPERVISOR_TOKEN: TOKEN,
  EMBODIED_NODE_ENTRY: mockNodePath,
  EMBODIED_NODE_LAST_GOOD: mockLastGoodPath,
  EMBODIED_SIM_PYTHON: process.execPath,
  EMBODIED_SIM_ARGS_JSON: JSON.stringify([mockSimPath]),
  EMBODIED_HEALTH_TIMEOUT_MS: "5000",
  MOCK_SIM_PORT: String(SIM_PORT),
};

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function waitFor(fn, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw lastErr || new Error("waitFor timed out");
}

const sup = spawn(process.execPath, [SUPERVISOR_SCRIPT], {
  env: baseEnv,
  stdio: ["ignore", "pipe", "pipe"],
});

try {
  // 1. Wait for supervisor + both mock services healthy
  const supHealth1 = await waitFor(async () => {
    const { status, json } = await fetchJson(`http://127.0.0.1:${SUP_PORT}/health`);
    return status === 200 && json.sim?.status === "running" && json.node?.status === "running" ? json : null;
  });
  const nodeHealth1 = (await fetchJson(`http://127.0.0.1:${APP_PORT}/api/health`)).json;
  assert.equal(nodeHealth1.supervised, true, "Supervisor must inject TEDCUB_SHELL_SUPERVISED=1");
  assert.ok(fs.existsSync(mockLastGoodPath), "Supervisor must snapshot .last_good after healthy boot");

  const simPid1 = supHealth1.sim.pid;
  const nodePid1 = supHealth1.node.pid;

  // 2. Single-instance lock: second supervisor exits 0 immediately
  const dupExit = await new Promise((resolve) => {
    const dup = spawn(process.execPath, [SUPERVISOR_SCRIPT], { env: baseEnv, stdio: "ignore" });
    dup.once("exit", (code) => resolve(code));
  });
  assert.equal(dupExit, 0, "Duplicate supervisor must exit cleanly when lock is active");

  // 3. Unauthorized control call rejected
  const unauth = await fetchJson(`http://127.0.0.1:${SUP_PORT}/restart`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target: "sim" }),
  });
  assert.equal(unauth.status, 401, "Control API must reject missing Bearer token");

  // 4. Hot-restart sim without interrupting node
  const simRestart = await fetchJson(`http://127.0.0.1:${SUP_PORT}/restart`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ target: "sim", reason: "test_sim_hot_restart" }),
  });
  assert.equal(simRestart.status, 200);
  assert.equal(simRestart.json.ok, true);
  assert.notEqual(simRestart.json.sim.pid, simPid1, "Sim PID must change after restart");
  const nodeHealthAfterSim = (await fetchJson(`http://127.0.0.1:${APP_PORT}/api/health`)).json;
  assert.equal(nodeHealthAfterSim.pid, nodePid1, "Node PID must stay untouched when only sim restarts");

  // 5. Exit-75 self-restart respawns node cleanly
  await fetchJson(`http://127.0.0.1:${APP_PORT}/trigger-exit-75`);
  const nodeHealth2 = await waitFor(async () => {
    const { status, json } = await fetchJson(`http://127.0.0.1:${APP_PORT}/api/health`);
    return status === 200 && json.pid !== nodePid1 ? json : null;
  });
  assert.notEqual(nodeHealth2.pid, nodePid1, "Node must respawn with new PID after exit 75");

  // 6. Auto-rollback fuse: overwrite node bundle with broken script, trigger exit 75, verify auto-rollback
  fs.writeFileSync(mockNodePath, BROKEN_NODE_CODE, "utf8");
  await fetchJson(`http://127.0.0.1:${APP_PORT}/trigger-exit-75`);

  const supAfterRollback = await waitFor(async () => {
    const { status, json } = await fetchJson(`http://127.0.0.1:${SUP_PORT}/health`);
    return status === 200 && json.node?.status === "running" && json.node?.lastRollback ? json : null;
  }, 10000);
  const nodeHealth3 = (await fetchJson(`http://127.0.0.1:${APP_PORT}/api/health`)).json;
  assert.equal(nodeHealth3.version, "good-v1", "Auto-rollback must restore known-good bundle");
  assert.ok(supAfterRollback.node.lastRollback.restoredHash, "Supervisor status must record rollback details");

  // 7. Clean shutdown via control API
  const stopRes = await fetchJson(`http://127.0.0.1:${SUP_PORT}/shutdown`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(stopRes.status, 200);
  await new Promise((resolve) => sup.once("exit", resolve));

  console.log("PASS: RoboCub dual-engine supervisor (singleton lock, Bearer auth, sim hot-restart, exit-75 respawn, auto-rollback fuse, clean shutdown) verified!");
} finally {
  if (!sup.killed) {
    try {
      sup.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
