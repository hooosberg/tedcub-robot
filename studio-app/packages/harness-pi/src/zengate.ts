import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZENGATE_FREE_MODELS_INTEL_ORDER } from "@chat-sop/provider-plugins";
import { findExecutableInPath } from "./external-cli.js";
import { resolvePlatformSpawn } from "./process-guard.js";
import {
  isManagedServiceRunning,
  recordManagedServicePid,
  stopManagedService,
  type ManagedServiceStopResult,
} from "./service-lifecycle.js";

const ZENGATE_EXCLUDED_MODELS = new Set([
  "liquid/lfm-3-1.7b:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "recursive/flint-v1.1:free",
]);

export interface ZenGateModelInfo {
  id: string;
  contextWindow: number;
  state: string;
}

export interface ZenGateRuntimeInfo {
  detected: boolean;
  running: boolean;
  managedByTedcub: boolean;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  models: ZenGateModelInfo[];
}

function getZenHome(): string {
  if (process.env.ZEN_GATE_HOME) return process.env.ZEN_GATE_HOME;
  if (process.platform === "win32") {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
      "zen-gate",
    );
  }
  return path.join(os.homedir(), "Library", "Application Support", "zen-gate");
}

function readZenConfig(): { port: number; mainKey: string; exists: boolean } {
  const cfgPath = path.join(getZenHome(), "config.json");
  if (!fs.existsSync(cfgPath)) {
    return { port: 8787, mainKey: "", exists: false };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
      port?: number | string;
      mainKey?: string;
    };
    const port = Number(raw.port) || 8787;
    return { port, mainKey: String(raw.mainKey || ""), exists: true };
  } catch {
    return { port: 8787, mainKey: "", exists: false };
  }
}

function findZenBinary(): string | null {
  if (process.env.ZEN_GATE_BIN && fs.existsSync(process.env.ZEN_GATE_BIN)) {
    return process.env.ZEN_GATE_BIN;
  }
  const found = findExecutableInPath("zen-gate") || findExecutableInPath("zengate");
  if (found) return found;
  const homeBin = path.join(
    os.homedir(),
    "bin",
    process.platform === "win32" ? "zen-gate.exe" : "zen-gate",
  );
  if (fs.existsSync(homeBin)) return homeBin;
  return null;
}

async function isHealthOk(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function ensureZenGateRunning(options?: {
  autoStart?: boolean;
}): Promise<ZenGateRuntimeInfo> {
  const cfg = readZenConfig();
  const baseUrl = `http://127.0.0.1:${cfg.port}`;
  let running = await isHealthOk(baseUrl);

  if (!running && options?.autoStart !== false) {
    const bin = findZenBinary();
    if (bin) {
      const zenHome = getZenHome();
      fs.mkdirSync(zenHome, { recursive: true });
      const logFd = fs.openSync(path.join(zenHome, "headless.out.log"), "a");
      const launch = resolvePlatformSpawn(bin, ["-no-tray"]);
      const child = spawn(launch.command, launch.args, {
        detached: true,
        shell: launch.shell,
        windowsVerbatimArguments: launch.windowsVerbatimArguments,
        windowsHide: true,
        stdio: ["ignore", logFd, logFd],
      });
      if (child.pid) {
        recordManagedServicePid("zengate", child.pid, cfg.port);
      }
      child.unref();
      fs.closeSync(logFd);

      for (let i = 0; i < 16; i += 1) {
        await new Promise((r) => setTimeout(r, 400));
        if (await isHealthOk(baseUrl)) {
          running = true;
          break;
        }
      }
    }
  }

  let models: ZenGateModelInfo[] = [];
  let defaultModel = ZENGATE_FREE_MODELS_INTEL_ORDER[0];

  if (running && cfg.mainKey) {
    try {
      const headers = { Authorization: `Bearer ${cfg.mainKey}` };
      const [modelsRes, stateRes] = await Promise.all([
        fetch(`${baseUrl}/v1/models`, { headers, signal: AbortSignal.timeout(4000) }),
        fetch(`${baseUrl}/admin/api/state`, { headers, signal: AbortSignal.timeout(4000) }).catch(
          () => null,
        ),
      ]);

      const stateMap = new Map<string, string>();
      if (stateRes && stateRes.ok) {
        const stateJson = (await stateRes.json()) as {
          models?: Array<{ id: string; state?: string }>;
          settings?: { defaultModel?: string };
        };
        if (stateJson.settings?.defaultModel) {
          defaultModel = stateJson.settings.defaultModel;
        }
        for (const m of stateJson.models || []) {
          stateMap.set(m.id, m.state || "unknown");
        }
      }

      if (modelsRes.ok) {
        const json = (await modelsRes.json()) as {
          data?: Array<{ id: string; context_window?: number }>;
        };
        const rawList = (json.data || []).filter(
          (m) =>
            !m.id.endsWith(" (light)") &&
            !m.id.endsWith(" (deep)") &&
            !ZENGATE_EXCLUDED_MODELS.has(m.id),
        );
        const intelRank = new Map(
          ZENGATE_FREE_MODELS_INTEL_ORDER.map((id, idx) => [id, idx] as const),
        );
        models = rawList
          .map((m) => ({
            id: m.id,
            contextWindow: m.context_window || 200000,
            state: stateMap.get(m.id) || "ready",
          }))
          .filter((m) => !["unavailable", "throttled", "region-blocked"].includes(m.state))
          .sort((a, b) => {
            const ra = intelRank.get(a.id) ?? 999;
            const rb = intelRank.get(b.id) ?? 999;
            if (ra !== rb) return ra - rb;
            return a.id.localeCompare(b.id);
          });

        const topHit = ZENGATE_FREE_MODELS_INTEL_ORDER.find((id) =>
          models.some((m) => m.id === id),
        );
        if (topHit) {
          defaultModel = topHit;
        } else if (models.length > 0 && !models.some((m) => m.id === defaultModel)) {
          defaultModel = models[0].id;
        }
      }
    } catch {
      // keep fallback list
    }
  }

  return {
    detected: cfg.exists || running,
    running,
    managedByTedcub: running && isManagedServiceRunning("zengate"),
    baseUrl,
    apiKey: cfg.mainKey,
    defaultModel,
    models,
  };
}

export async function stopZenGateService(): Promise<ManagedServiceStopResult> {
  const cfg = readZenConfig();
  const baseUrl = `http://127.0.0.1:${cfg.port}`;
  return stopManagedService("zengate", () => isHealthOk(baseUrl));
}
