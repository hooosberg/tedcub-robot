import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NINEROUTER_FREE_MODELS_INTEL_ORDER } from "@chat-sop/provider-plugins";
import { findExecutableInPath } from "./external-cli.js";
import { resolvePlatformSpawn } from "./process-guard.js";
import {
  isManagedServiceRunning,
  recordManagedServicePid,
  stopManagedService,
  type ManagedServiceStopResult,
} from "./service-lifecycle.js";
import type { ZenGateModelInfo } from "./zengate.js";

export type NineRouterModelInfo = ZenGateModelInfo;

export interface NineRouterRuntimeInfo {
  detected: boolean;
  running: boolean;
  managedByTedcub: boolean;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  models: NineRouterModelInfo[];
}

const CLI_TOKEN_SALT = "9r-cli-auth";
const OPENCODE_MODELS_URL = "https://opencode.ai/zen/v1/models";

// Models verified unusable or poor reasoning on OpenCode Free (avoid cluttering free list)
const EXCLUDED_OPENCODE_FREE_IDS = new Set([
  "jev-1.13-free",
  "flint-v1.1-free",
  "mimo-v2.6-flash-free",
  "muse-spark-1.2-contributor-free",
  "muse-spark-1.3-contributor-free",
  "union-alpha",
]);

function getNineRouterDataDir(): string {
  if (process.env.NINEROUTER_DATA_DIR?.trim()) return process.env.NINEROUTER_DATA_DIR.trim();
  if (process.env.DATA_DIR?.trim()) return process.env.DATA_DIR.trim();
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "9router");
  }
  return path.join(os.homedir(), ".9router");
}

function getNineRouterPort(): number {
  const port = Number(process.env.NINEROUTER_PORT);
  return Number.isFinite(port) && port > 0 ? port : 20128;
}

function findNineRouterBinary(): string | null {
  if (process.env.NINEROUTER_BIN?.trim()) {
    return findExecutableInPath(process.env.NINEROUTER_BIN.trim()) || process.env.NINEROUTER_BIN.trim();
  }
  return findExecutableInPath("9router");
}

async function isNineRouterAlive(origin: string): Promise<boolean> {
  try {
    const res = await fetch(`${origin}/v1/models`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

function computeNineRouterCliToken(dataDir: string): string {
  const machineIdFile = path.join(dataDir, "machine-id");
  const authDir = path.join(dataDir, "auth");
  const cliSecretFile = path.join(authDir, "cli-secret");

  if (!fs.existsSync(machineIdFile)) return "";
  let rawMachineId = "";
  try {
    rawMachineId = fs.readFileSync(machineIdFile, "utf8").trim();
  } catch {
    return "";
  }
  if (!rawMachineId) return "";

  let cliSecret = "";
  try {
    if (fs.existsSync(cliSecretFile)) {
      cliSecret = fs.readFileSync(cliSecretFile, "utf8").trim();
    }
  } catch {
    // ignore
  }
  if (!cliSecret) {
    cliSecret = crypto.randomBytes(32).toString("hex");
    try {
      fs.mkdirSync(authDir, { recursive: true });
      fs.writeFileSync(cliSecretFile, cliSecret, { encoding: "utf8", mode: 0o600 });
    } catch {
      return "";
    }
  }

  return crypto
    .createHash("sha256")
    .update(rawMachineId + CLI_TOKEN_SALT + cliSecret)
    .digest("hex")
    .slice(0, 16);
}

async function ensureNineRouterApiKey(origin: string, dataDir: string): Promise<string> {
  if (process.env.NINEROUTER_API_KEY?.trim()) {
    return process.env.NINEROUTER_API_KEY.trim();
  }

  const keyFile = path.join(dataDir, "tedcub-api-key");
  let cliToken = computeNineRouterCliToken(dataDir);
  if (!cliToken) {
    // Trigger 9Router middleware once so the server lazily writes machine-id & auth/cli-secret
    try {
      await fetch(`${origin}/api/settings`, {
        headers: { "x-9r-cli-token": "probe" },
        signal: AbortSignal.timeout(2000),
      });
      cliToken = computeNineRouterCliToken(dataDir);
    } catch {
      // ignore
    }
  }
  const cliHeaders: Record<string, string> = cliToken ? { "x-9r-cli-token": cliToken } : {};

  // Check if 9router disabled API key enforcement
  if (cliToken) {
    try {
      const settingsRes = await fetch(`${origin}/api/settings`, {
        headers: cliHeaders,
        signal: AbortSignal.timeout(2500),
      });
      if (settingsRes.ok) {
        const settings = (await settingsRes.json()) as { requireApiKey?: boolean };
        if (settings.requireApiKey === false) {
          return "local-9router";
        }
      }
    } catch {
      // continue to key lookup/creation
    }
  }

  // Reuse cached Tedcub key if present
  try {
    if (fs.existsSync(keyFile)) {
      const cached = fs.readFileSync(keyFile, "utf8").trim();
      if (cached) return cached;
    }
  } catch {
    // ignore
  }

  // Provision a dedicated API key via 9router's local CLI token
  if (cliToken) {
    try {
      const createRes = await fetch(`${origin}/api/keys`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...cliHeaders,
        },
        body: JSON.stringify({ name: "tedcub-local" }),
        signal: AbortSignal.timeout(3000),
      });
      if (createRes.ok) {
        const created = (await createRes.json()) as { key?: string };
        if (created.key?.trim()) {
          try {
            fs.mkdirSync(dataDir, { recursive: true });
            fs.writeFileSync(keyFile, `${created.key.trim()}\n`, {
              encoding: "utf8",
              mode: 0o600,
            });
          } catch {
            // non-fatal
          }
          return created.key.trim();
        }
      }
    } catch {
      // ignore
    }
  }

  return "";
}

async function fetchFreeModelsCatalog(
  origin: string,
  dataDir: string,
): Promise<NineRouterModelInfo[]> {
  const intelRank = new Map(
    NINEROUTER_FREE_MODELS_INTEL_ORDER.map((id, idx) => [id, idx] as const),
  );
  const byId = new Map<string, NineRouterModelInfo>();

  // Seed with verified intelligence-ordered OpenCode Free baseline so the list is never empty
  for (const id of NINEROUTER_FREE_MODELS_INTEL_ORDER) {
    byId.set(id, { id, contextWindow: 200000, state: "ready" });
  }

  // Enrich / filter with live OpenCode Free model list when reachable
  try {
    const res = await fetch(OPENCODE_MODELS_URL, { signal: AbortSignal.timeout(2500) });
    if (res.ok) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: string;
          limit?: { context?: number };
          cost?: { text?: { input?: { price?: number }; output?: { price?: number } } };
          capabilities?: { tools?: { supported?: boolean } };
        }>;
      };
      const liveIds = new Set<string>();
      for (const m of json.data || []) {
        const rawId = m.id?.trim();
        if (!rawId || EXCLUDED_OPENCODE_FREE_IDS.has(rawId)) continue;
        const isFree =
          (m.cost?.text?.input?.price === 0 && m.cost?.text?.output?.price === 0) ||
          rawId.endsWith("-free");
        const toolsOk = m.capabilities?.tools?.supported !== false;
        if (!isFree || !toolsOk) continue;
        const fullId = `oc/${rawId}`;
        liveIds.add(fullId);
        byId.set(fullId, {
          id: fullId,
          contextWindow: m.limit?.context || 200000,
          state: "ready",
        });
      }
      // Remove baseline entries only if live fetch returned a valid non-empty free catalog and dropped them
      if (liveIds.size >= 3) {
        for (const id of Array.from(byId.keys())) {
          if (id.startsWith("oc/") && !liveIds.has(id)) {
            byId.delete(id);
          }
        }
      }
    }
  } catch {
    // keep verified baseline list offline/behind proxy timeout
  }

  // Include any user-created combos inside 9router (e.g. fallback chains)
  const cliToken = computeNineRouterCliToken(dataDir);
  if (cliToken) {
    try {
      const combosRes = await fetch(`${origin}/api/combos`, {
        headers: { "x-9r-cli-token": cliToken },
        signal: AbortSignal.timeout(2000),
      });
      if (combosRes.ok) {
        const combosJson = (await combosRes.json()) as {
          combos?: Array<{ name?: string }>;
        };
        for (const combo of combosJson.combos || []) {
          const name = combo.name?.trim();
          if (name && !byId.has(name)) {
            byId.set(name, { id: name, contextWindow: 200000, state: "ready" });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const ra = intelRank.get(a.id) ?? 999;
    const rb = intelRank.get(b.id) ?? 999;
    if (ra !== rb) return ra - rb;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Ensures local 9Router gateway is running (spawning headless if installed) and returns
 * a zero-cost, intelligence-ranked free model list ready for Tedcub's Pi Harness.
 */
export async function ensureNineRouterRunning(options?: {
  autoStart?: boolean;
}): Promise<NineRouterRuntimeInfo> {
  const port = getNineRouterPort();
  const origin = `http://127.0.0.1:${port}`;
  const baseUrl = `${origin}/v1`;
  const dataDir = getNineRouterDataDir();
  const bin = findNineRouterBinary();
  let running = await isNineRouterAlive(origin);

  if (!running && options?.autoStart !== false && bin) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const logFd = fs.openSync(path.join(dataDir, "tedcub-headless.log"), "a");
      const launch = resolvePlatformSpawn(bin, [
        "--no-browser",
        "--skip-update",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ]);
      const child = spawn(
        launch.command,
        launch.args,
        {
          detached: true,
          shell: launch.shell,
          windowsVerbatimArguments: launch.windowsVerbatimArguments,
          windowsHide: true,
          stdio: ["ignore", logFd, logFd],
        },
      );
      if (child.pid) {
        recordManagedServicePid("ninerouter", child.pid, port);
      }
      child.unref();
      fs.closeSync(logFd);

      for (let i = 0; i < 24; i += 1) {
        await new Promise((r) => setTimeout(r, 400));
        if (await isNineRouterAlive(origin)) {
          running = true;
          break;
        }
      }
    } catch {
      // ignore spawn error
    }
  }

  let apiKey = "";
  let models: NineRouterModelInfo[] = [];
  let defaultModel = NINEROUTER_FREE_MODELS_INTEL_ORDER[0];

  if (running) {
    apiKey = await ensureNineRouterApiKey(origin, dataDir);
    models = await fetchFreeModelsCatalog(origin, dataDir);
    if (models.length > 0) {
      defaultModel = models[0].id;
    }
  }

  return {
    detected: Boolean(bin) || fs.existsSync(dataDir) || running,
    running,
    managedByTedcub: running && isManagedServiceRunning("ninerouter"),
    baseUrl,
    apiKey,
    defaultModel,
    models,
  };
}

export async function stopNineRouterService(): Promise<ManagedServiceStopResult> {
  const port = getNineRouterPort();
  const origin = `http://127.0.0.1:${port}`;
  return stopManagedService("ninerouter", () => isNineRouterAlive(origin));
}
