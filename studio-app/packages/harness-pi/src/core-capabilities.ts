import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AcpMcpServerConfig } from "./gemini-cli.js";
import type { McpToolDefinition } from "./mcp-bridge.js";

export type CoreCapabilityId = "desktop-control" | "browser-control";

export interface CoreCapabilityPersistedConfig {
  desktopControlEnabled: boolean;
  browserControlEnabled: boolean;
  updatedAt: string;
}

export interface DesktopControlStatus {
  id: "desktop-control";
  enabled: boolean;
  bundled: boolean;
  externalConfigured: boolean;
  owner: "tedcub" | "external" | "none";
  binaryPath: string | null;
  version: string | null;
  platformSupported: boolean;
  ready: boolean;
  reason?: string;
}

export interface BrowserControlStatus {
  id: "browser-control";
  enabled: boolean;
  bundled: boolean;
  externalConfigured: boolean;
  owner: "tedcub" | "external" | "none";
  hostScriptPath: string | null;
  extensionSourceDir: string | null;
  extensionDir: string;
  extensionReady: boolean;
  version: string | null;
  connected: boolean;
  bridgeRunning?: boolean;
  liveConnected?: boolean;
  pairedClients: number;
  ready: boolean;
  reason?: string;
  extensionReloadNeeded?: boolean;
  extensionAutoSyncedFrom?: string | null;
}

export interface AutoSyncExtensionResult {
  synced: boolean;
  previousVersion: string | null;
  version: string | null;
  extensionDir: string;
}

export interface CoreCapabilitiesStatusSnapshot {
  checkedAt: string;
  desktop: DesktopControlStatus;
  browser: BrowserControlStatus;
}

export interface PrepareExtensionResult {
  ok: boolean;
  extensionDir: string;
  version: string | null;
  synced: boolean;
  message: string;
}

export const CORE_CAPABILITY_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "tedcub_browser_control",
    description:
      "Built-in Tedcub Chrome browser automation bridge (AgentLimb). Pass tool=\"list_tools\" to see available tools, or call a specific AgentLimb tool (e.g. tabs_context, navigate, read_page, computer, form_input, browser_batch, javascript_eval, ping) with args.",
    inputSchema: {
      type: "object",
      properties: {
        tool: {
          type: "string",
          description: "AgentLimb tool name (e.g. tabs_context, read_page, navigate, computer, ping) or \"list_tools\"",
        },
        args: {
          type: "object",
          description: "JSON arguments forwarded to the AgentLimb tool",
        },
      },
      required: ["tool"],
    },
  },
  {
    name: "tedcub_desktop_control",
    description:
      "Built-in Tedcub native desktop GUI automation driver (cua-driver). Pass tool=\"list_tools\" to see available tools, or call a specific cua-driver tool (e.g. list_windows, get_window_state, click, type_text, press_key, scroll, check_permissions) with args.",
    inputSchema: {
      type: "object",
      properties: {
        tool: {
          type: "string",
          description: "cua-driver tool name (e.g. list_windows, get_window_state, click, check_permissions) or \"list_tools\"",
        },
        args: {
          type: "object",
          description: "JSON arguments forwarded to cua-driver",
        },
      },
      required: ["tool"],
    },
  },
];

function resolvePrototypeVendorDir(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const envVendor = process.env.TEDCUB_VENDOR_DIR?.trim();
  const candidates = [
    envVendor || "",
    path.resolve(here, "../../../vendor"),
    path.resolve(here, "../../../../vendor"),
    path.resolve(process.cwd(), "vendor"),
    path.resolve(process.cwd(), "prototype", "vendor"),
  ].filter(Boolean);
  return Array.from(new Set(candidates));
}

export function getUserExtensionStableDir(homeDir = os.homedir()): string {
  if (process.platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "Tedcub", "extensions", "agentlimb-chrome");
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(homeDir, "AppData", "Roaming");
    return path.join(appData, "Tedcub", "extensions", "agentlimb-chrome");
  }
  return path.join(homeDir, ".local", "share", "tedcub", "extensions", "agentlimb-chrome");
}

function compareSemver(a: string | null | undefined, b: string | null | undefined): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const pa = a.replace(/^v/i, "").split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function readJsonSafe(filePath: string): Record<string, any> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return raw && typeof raw === "object" ? (raw as Record<string, any>) : null;
  } catch {
    return null;
  }
}

export function detectExternalMcpConfigured(serverName: string, homeDir = os.homedir()): boolean {
  const target = serverName.toLowerCase();
  const configPaths = [
    path.join(homeDir, ".gemini", "config", "mcp_config.json"),
    path.join(homeDir, ".claude.json"),
    path.join(homeDir, ".claude", "settings.json"),
    path.join(homeDir, ".pi", "agent", "mcp.json"),
    path.join(homeDir, ".pi", "agent", "settings.json"),
  ];
  for (const cfgPath of configPaths) {
    const raw = readJsonSafe(cfgPath);
    if (!raw) continue;
    const servers = (raw.mcpServers || raw.servers || {}) as Record<string, any>;
    if (!servers || typeof servers !== "object") continue;
    for (const [name, entry] of Object.entries(servers)) {
      if (name.toLowerCase() === target && entry && typeof entry === "object" && !entry.disabled) {
        return true;
      }
    }
  }
  return false;
}

const AGENTLIMB_BRIDGE_PORTS = [
  8765, 8766, 8767, 8768, 8769, 8770, 8771, 8772,
  8773, 8774, 8775, 8776, 8777, 8778, 8779, 8780,
];

interface AgentLimbBridgeHealth {
  port: number;
  authorized: boolean;
  browsers: number;
  paired: boolean;
  stage: string;
}

function probeAgentLimbHealthPort(port: number, timeoutMs = 280): Promise<AgentLimbBridgeHealth | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val: AgentLimbBridgeHealth | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const req = http.get(
      {
        host: "127.0.0.1",
        port,
        path: "/health",
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          done(null);
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
          if (body.length > 16_384) {
            res.destroy();
            done(null);
          }
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body) as Record<string, any>;
            if (parsed && parsed.service === "agentlimb-bridge") {
              done({
                port,
                authorized: parsed.authorized === true || parsed.activeBrowser === true,
                browsers: Number(parsed.browsers || 0),
                paired: parsed.paired === true,
                stage: String(parsed.stage || ""),
              });
              return;
            }
          } catch {
            // ignore non-agentlimb server
          }
          done(null);
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      done(null);
    });
    req.on("error", () => done(null));
  });
}

async function probeAgentLimbLiveBridge(ports = AGENTLIMB_BRIDGE_PORTS): Promise<{
  bridgeRunning: boolean;
  liveConnected: boolean;
  liveBrowsers: number;
}> {
  const results = await Promise.all(ports.map((p) => probeAgentLimbHealthPort(p)));
  let bridgeRunning = false;
  let liveConnected = false;
  let liveBrowsers = 0;
  for (const hit of results) {
    if (!hit) continue;
    bridgeRunning = true;
    liveBrowsers += hit.browsers;
    if (hit.authorized || hit.browsers > 0) {
      liveConnected = true;
    }
  }
  return { bridgeRunning, liveConnected, liveBrowsers };
}

function copyDirRecursive(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === ".DS_Store") continue;
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (ent.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

interface PendingRpc {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class StdioMcpProxyClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private initialized = false;
  private nextId = 1;
  private buffer = "";
  private pending = new Map<number, PendingRpc>();
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly name: string,
    private readonly command: string,
    private readonly args: string[],
    private readonly env?: Record<string, string>,
  ) {}

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.dispose();
    }, 10 * 60_000);
    this.idleTimer.unref?.();
  }

  private ensureStarted(): void {
    if (this.child && !this.child.killed) {
      this.resetIdleTimer();
      return;
    }
    this.initialized = false;
    this.buffer = "";
    const proc = spawn(this.command, this.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...(this.env || {}) },
    });
    this.child = proc;
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as { id?: number; result?: any; error?: { message?: string } };
          if (typeof msg.id === "number" && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) {
              p.reject(new Error(msg.error.message || `${this.name} RPC error`));
            } else {
              p.resolve(msg.result);
            }
          }
        } catch {
          // ignore non-JSON diagnostic lines
        }
      }
    });
    proc.on("exit", () => {
      this.child = null;
      this.initialized = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`${this.name} MCP process exited unexpectedly`));
      }
      this.pending.clear();
    });
    this.resetIdleTimer();
  }

  private sendRpc(method: string, params: Record<string, unknown>, timeoutMs = 45_000): Promise<any> {
    this.ensureStarted();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.name} MCP call "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child!.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.sendRpc(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "Tedcub", version: "0.0.1" },
      },
      15_000,
    );
    try {
      this.child?.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
    } catch {
      // ignore
    }
    this.initialized = true;
  }

  async listTools(): Promise<Array<{ name: string; description?: string }>> {
    await this.ensureInitialized();
    const res = await this.sendRpc("tools/list", {}, 15_000);
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
    await this.ensureInitialized();
    const res = await this.sendRpc("tools/call", { name, arguments: args }, 60_000);
    const content = Array.isArray(res?.content) ? res.content : [];
    const text = content
      .map((item: any) => {
        if (typeof item?.text === "string") return item.text;
        if (item?.type === "image") return `[image:${item.mimeType || "image/png"}]`;
        return "";
      })
      .filter(Boolean)
      .join("\n");
    return {
      ok: res?.isError !== true,
      text: text || (res?.isError ? `${this.name}:${name} failed` : "OK"),
    };
  }

  dispose(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.child && !this.child.killed) {
      try {
        this.child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    this.child = null;
    this.initialized = false;
  }
}

export class CoreCapabilitiesManager {
  private readonly configPath: string;
  private readonly homeDir: string;
  private config: CoreCapabilityPersistedConfig;
  private browserClient: StdioMcpProxyClient | null = null;
  private desktopClient: StdioMcpProxyClient | null = null;
  private extensionAutoSyncedFrom: string | null = null;

  constructor(opts: { dataDir: string; homeDir?: string }) {
    this.homeDir = opts.homeDir || os.homedir();
    this.configPath = path.join(opts.dataDir, "core-capabilities.json");
    this.config = this.loadConfig();
  }

  private loadConfig(): CoreCapabilityPersistedConfig {
    const raw = readJsonSafe(this.configPath);
    if (raw) {
      return {
        desktopControlEnabled: raw.desktopControlEnabled !== false,
        browserControlEnabled: raw.browserControlEnabled !== false,
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      };
    }
    return {
      desktopControlEnabled: true,
      browserControlEnabled: true,
      updatedAt: new Date().toISOString(),
    };
  }

  private saveConfig(): void {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2) + "\n", "utf8");
    } catch {
      // ignore write failure
    }
  }

  isDesktopEnabled(): boolean {
    return this.config.desktopControlEnabled;
  }

  isBrowserEnabled(): boolean {
    return this.config.browserControlEnabled;
  }

  setEnabled(id: CoreCapabilityId, enabled: boolean): CoreCapabilityPersistedConfig {
    if (id === "desktop-control") {
      this.config.desktopControlEnabled = enabled;
      if (!enabled) {
        this.desktopClient?.dispose();
        this.desktopClient = null;
      }
    } else if (id === "browser-control") {
      this.config.browserControlEnabled = enabled;
      if (!enabled) {
        this.browserClient?.dispose();
        this.browserClient = null;
      }
    }
    this.config.updatedAt = new Date().toISOString();
    this.saveConfig();
    return { ...this.config };
  }

  resolveBundledAgentLimb(): {
    hostScriptPath: string | null;
    extensionSourceDir: string | null;
    version: string | null;
    bundled: boolean;
  } {
    for (const vendorRoot of resolvePrototypeVendorDir()) {
      const dir = path.join(vendorRoot, "agentlimb");
      const hostScript = path.join(dir, "host", "mcp-server.mjs");
      if (fs.existsSync(hostScript)) {
        const extDir = path.join(dir, "extension");
        const manifest = readJsonSafe(path.join(dir, "tedcub-vendor-manifest.json"));
        const pkg = readJsonSafe(path.join(dir, "package.json"));
        return {
          hostScriptPath: hostScript,
          extensionSourceDir: fs.existsSync(path.join(extDir, "manifest.json")) ? extDir : null,
          version: String(manifest?.version || pkg?.version || "").trim() || null,
          bundled: true,
        };
      }
    }
    return { hostScriptPath: null, extensionSourceDir: null, version: null, bundled: false };
  }

  resolveBundledCuaDriver(): {
    binaryPath: string | null;
    version: string | null;
    bundled: boolean;
  } {
    const exe = process.platform === "win32" ? "cua-driver.exe" : "cua-driver";
    for (const vendorRoot of resolvePrototypeVendorDir()) {
      const dir = path.join(vendorRoot, "cua-driver");
      const bin = path.join(dir, exe);
      if (fs.existsSync(bin)) {
        const manifest = readJsonSafe(path.join(dir, "tedcub-vendor-manifest.json"));
        return {
          binaryPath: bin,
          version: manifest?.version && manifest.version !== "unknown" ? String(manifest.version) : null,
          bundled: true,
        };
      }
    }
    // Fallback: detect system-installed cua-driver
    const fallbackCandidates =
      process.platform === "darwin"
        ? [
            "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
            path.join(this.homeDir, ".local", "bin", "cua-driver"),
            "/usr/local/bin/cua-driver",
            "/opt/homebrew/bin/cua-driver",
          ]
        : process.platform === "win32"
          ? [path.join(this.homeDir, ".local", "bin", exe)]
          : [path.join(this.homeDir, ".local", "bin", exe), "/usr/local/bin/cua-driver"];
    for (const bin of fallbackCandidates) {
      if (fs.existsSync(bin)) {
        return { binaryPath: bin, version: null, bundled: false };
      }
    }
    return { binaryPath: null, version: null, bundled: false };
  }

  prepareAgentLimbExtension(): PrepareExtensionResult {
    const resolved = this.resolveBundledAgentLimb();
    const targetDir = getUserExtensionStableDir(this.homeDir);

    if (!resolved.extensionSourceDir) {
      const alreadyExists = fs.existsSync(path.join(targetDir, "manifest.json"));
      if (alreadyExists) {
        const extManifest = readJsonSafe(path.join(targetDir, "manifest.json"));
        return {
          ok: true,
          extensionDir: targetDir,
          version: extManifest?.version ? String(extManifest.version) : null,
          synced: false,
          message: "已定位现有 Chrome 扩展目录",
        };
      }
      return {
        ok: false,
        extensionDir: targetDir,
        version: null,
        synced: false,
        message: "当前构建未包含内置 AgentLimb 扩展资产，请先运行 sync-core-capabilities.mjs。",
      };
    }

    const srcManifest = readJsonSafe(path.join(resolved.extensionSourceDir, "manifest.json"));
    const dstManifest = readJsonSafe(path.join(targetDir, "manifest.json"));
    const srcVer = srcManifest?.version ? String(srcManifest.version) : resolved.version;
    const dstVer = dstManifest?.version ? String(dstManifest.version) : null;

    if (!dstManifest || (srcVer && dstVer !== srcVer)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      copyDirRecursive(resolved.extensionSourceDir, targetDir);
      return {
        ok: true,
        extensionDir: targetDir,
        version: srcVer,
        synced: true,
        message: `已同步 Chrome 扩展 v${srcVer || "latest"} 到固定目录`,
      };
    }

    return {
      ok: true,
      extensionDir: targetDir,
      version: dstVer,
      synced: false,
      message: `Chrome 扩展 v${dstVer || "latest"} 已在固定目录就绪`,
    };
  }

  /**
   * Startup auto-sync for unpacked/local AgentLimb Chrome extension installs:
   * Only runs when the user already has a local extension copy in the stable folder
   * (Chrome Web Store users are untouched) and the bundled vendor extension is newer.
   */
  syncInstalledAgentLimbExtensionIfOutdated(): AutoSyncExtensionResult {
    const targetDir = getUserExtensionStableDir(this.homeDir);
    const dstManifest = readJsonSafe(path.join(targetDir, "manifest.json"));
    if (!dstManifest) {
      return {
        synced: false,
        previousVersion: null,
        version: null,
        extensionDir: targetDir,
      };
    }

    const dstVer = dstManifest.version ? String(dstManifest.version) : null;
    const resolved = this.resolveBundledAgentLimb();
    if (!resolved.extensionSourceDir) {
      return {
        synced: false,
        previousVersion: dstVer,
        version: dstVer,
        extensionDir: targetDir,
      };
    }

    const srcManifest = readJsonSafe(path.join(resolved.extensionSourceDir, "manifest.json"));
    const srcVer = srcManifest?.version ? String(srcManifest.version) : resolved.version;
    if (!srcVer || (dstVer && compareSemver(srcVer, dstVer) <= 0)) {
      return {
        synced: false,
        previousVersion: dstVer,
        version: dstVer,
        extensionDir: targetDir,
      };
    }

    fs.rmSync(targetDir, { recursive: true, force: true });
    copyDirRecursive(resolved.extensionSourceDir, targetDir);
    this.extensionAutoSyncedFrom = dstVer;
    return {
      synced: true,
      previousVersion: dstVer,
      version: srcVer,
      extensionDir: targetDir,
    };
  }

  private countAgentLimbPairedClients(): number {
    const agentLimbDir = path.join(this.homeDir, ".agentlimb");
    const pairedIds = new Set<string>();
    const revokedIds = new Set<string>();

    // 1. Primary paired registry written by AgentLimb bridge: ~/.agentlimb/paired-clients.json
    //    Shape: { [clientId]: { id, name, kind, pairedAt } }
    const pairedFile = readJsonSafe(path.join(agentLimbDir, "paired-clients.json"));
    if (pairedFile) {
      if (Array.isArray(pairedFile)) {
        for (const item of pairedFile) {
          if (item && typeof item === "object" && typeof item.id === "string" && item.id) {
            pairedIds.add(item.id);
          }
        }
      } else {
        for (const [key, entry] of Object.entries(pairedFile)) {
          if (entry && typeof entry === "object" && (entry as any).revoked === true) {
            revokedIds.add(String((entry as any).id || key));
            continue;
          }
          if (entry && typeof entry === "object") {
            pairedIds.add(String((entry as any).id || key));
          }
        }
      }
    }

    // 2. Per-client trust files written by AgentLimb bridge: ~/.agentlimb/trust-<sha256>.json
    //    Shape: { id, name, kind, pairedAt, revoked?: boolean }
    try {
      if (fs.existsSync(agentLimbDir)) {
        for (const name of fs.readdirSync(agentLimbDir)) {
          if (!name.startsWith("trust-") || !name.endsWith(".json")) continue;
          const trust = readJsonSafe(path.join(agentLimbDir, name));
          if (!trust || typeof trust.id !== "string" || !trust.id) continue;
          if (trust.revoked === true) {
            revokedIds.add(trust.id);
          } else {
            pairedIds.add(trust.id);
          }
        }
      }
    } catch {
      // ignore directory read error
    }

    for (const id of revokedIds) {
      pairedIds.delete(id);
    }
    return pairedIds.size;
  }

  async getStatus(probe = false, probePorts?: number[]): Promise<CoreCapabilitiesStatusSnapshot> {
    const extDesktop = detectExternalMcpConfigured("cua-driver", this.homeDir);
    const extBrowser = detectExternalMcpConfigured("agentlimb", this.homeDir);
    const cua = this.resolveBundledCuaDriver();
    const limb = this.resolveBundledAgentLimb();

    const extensionDir = getUserExtensionStableDir(this.homeDir);
    const extensionReady = fs.existsSync(path.join(extensionDir, "manifest.json")) || Boolean(limb.extensionSourceDir);

    let liveConnected = false;
    let bridgeRunning = false;
    if (probe && this.config.browserControlEnabled) {
      const live = await probeAgentLimbLiveBridge(probePorts);
      bridgeRunning = live.bridgeRunning;
      liveConnected = live.liveConnected;
    }
    const pairedClients = this.countAgentLimbPairedClients();
    // When a live bridge is actively listening during probe and reports 0 connected/authorized browsers,
    // do not let stale paired-clients.json mask a removed/disabled browser extension.
    const browserConnected =
      this.config.browserControlEnabled &&
      (liveConnected || ((!probe || !bridgeRunning) && pairedClients > 0));

    const desktopOwner: DesktopControlStatus["owner"] = extDesktop
      ? "external"
      : cua.binaryPath
        ? "tedcub"
        : "none";
    const browserOwner: BrowserControlStatus["owner"] = extBrowser
      ? "external"
      : limb.hostScriptPath
        ? "tedcub"
        : "none";

    return {
      checkedAt: new Date().toISOString(),
      desktop: {
        id: "desktop-control",
        enabled: this.config.desktopControlEnabled,
        bundled: cua.bundled,
        externalConfigured: extDesktop,
        owner: desktopOwner,
        binaryPath: cua.binaryPath,
        version: cua.version,
        platformSupported: process.platform === "darwin" || process.platform === "win32" || process.platform === "linux",
        ready: this.config.desktopControlEnabled && desktopOwner !== "none",
        reason:
          desktopOwner === "none"
            ? "未检测到内置或本机 cua-driver 驱动"
            : undefined,
      },
      browser: {
        id: "browser-control",
        enabled: this.config.browserControlEnabled,
        bundled: limb.bundled,
        externalConfigured: extBrowser,
        owner: browserOwner,
        hostScriptPath: limb.hostScriptPath,
        extensionSourceDir: limb.extensionSourceDir,
        extensionDir,
        extensionReady,
        version: limb.version,
        connected: browserConnected,
        bridgeRunning,
        liveConnected,
        pairedClients,
        ready: this.config.browserControlEnabled && browserOwner !== "none",
        reason:
          browserOwner === "none"
            ? "未检测到内置或本机 AgentLimb 桥接服务"
            : undefined,
        extensionReloadNeeded: Boolean(this.extensionAutoSyncedFrom),
        extensionAutoSyncedFrom: this.extensionAutoSyncedFrom,
      },
    };
  }

  /**
   * Detect-First, Single-Owner ACP MCP injection:
   * Only injects built-in stdio MCP servers when enabled AND NOT already configured in external CLI configs.
   */
  getAcpMcpServers(): AcpMcpServerConfig[] {
    const servers: AcpMcpServerConfig[] = [];

    if (this.config.browserControlEnabled && !detectExternalMcpConfigured("agentlimb", this.homeDir)) {
      const limb = this.resolveBundledAgentLimb();
      if (limb.hostScriptPath) {
        servers.push({
          type: "stdio",
          name: "agentlimb",
          command: process.execPath,
          args: [limb.hostScriptPath],
          env: [
            { name: "AGENTLIMB_CLIENT_NAME", value: "Tedcub" },
            { name: "AGENTLIMB_CLIENT_KIND", value: "tedcub" },
          ],
        });
      }
    }

    if (this.config.desktopControlEnabled && !detectExternalMcpConfigured("cua-driver", this.homeDir)) {
      const cua = this.resolveBundledCuaDriver();
      if (cua.binaryPath) {
        const args =
          process.platform === "darwin"
            ? ["mcp", "--direct", "--embedded", "--host-bundle-id", "com.hooosberg.tedcub"]
            : ["mcp"];
        servers.push({
          type: "stdio",
          name: "cua-driver",
          command: cua.binaryPath,
          args,
        });
      }
    }

    return servers;
  }

  async callBrowserTool(tool: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string }> {
    if (!this.config.browserControlEnabled) {
      return {
        ok: false,
        text: "Chrome 浏览器控制当前已关闭，请先在「设置 → 能力与扩展」中开启。",
      };
    }
    const limb = this.resolveBundledAgentLimb();
    if (!limb.hostScriptPath) {
      return {
        ok: false,
        text: "当前环境未找到内置 AgentLimb Host（请先同步内置扩展资产）。",
      };
    }
    if (!this.browserClient) {
      this.browserClient = new StdioMcpProxyClient(
        "agentlimb",
        process.execPath,
        [limb.hostScriptPath],
        { AGENTLIMB_CLIENT_NAME: "Tedcub", AGENTLIMB_CLIENT_KIND: "tedcub" },
      );
    }
    try {
      if (!tool || tool === "list_tools") {
        const tools = await this.browserClient.listTools();
        return {
          ok: true,
          text: JSON.stringify(
            tools.map((t) => ({ name: t.name, description: (t.description || "").slice(0, 120) })),
            null,
            2,
          ),
        };
      }
      return await this.browserClient.callTool(tool, args);
    } catch (err) {
      return { ok: false, text: `AgentLimb 调用失败: ${(err as Error).message}` };
    }
  }

  async callDesktopTool(tool: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string }> {
    if (!this.config.desktopControlEnabled) {
      return {
        ok: false,
        text: "电脑桌面控制当前已关闭，请先在「设置 → 能力与扩展」中开启。",
      };
    }
    const cua = this.resolveBundledCuaDriver();
    if (!cua.binaryPath) {
      return {
        ok: false,
        text: "当前环境未找到内置 cua-driver 驱动（请先同步内置驱动资产）。",
      };
    }
    if (!this.desktopClient) {
      const cliArgs =
        process.platform === "darwin"
          ? ["mcp", "--direct", "--embedded", "--host-bundle-id", "com.hooosberg.tedcub"]
          : ["mcp"];
      this.desktopClient = new StdioMcpProxyClient("cua-driver", cua.binaryPath, cliArgs);
    }
    try {
      if (!tool || tool === "list_tools") {
        const tools = await this.desktopClient.listTools();
        return {
          ok: true,
          text: JSON.stringify(
            tools.map((t) => ({ name: t.name, description: (t.description || "").slice(0, 120) })),
            null,
            2,
          ),
        };
      }
      return await this.desktopClient.callTool(tool, args);
    } catch (err) {
      return { ok: false, text: `cua-driver 调用失败: ${(err as Error).message}` };
    }
  }

  dispose(): void {
    this.browserClient?.dispose();
    this.desktopClient?.dispose();
    this.browserClient = null;
    this.desktopClient = null;
  }
}
