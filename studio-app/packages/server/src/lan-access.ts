import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import type { GlobalSleepGuardMode } from "./sleep-guard.js";

export interface LanAccessConfig {
  enabled: boolean;
  passcode: string;
  sessionSecret: string;
  sleepGuardMode: GlobalSleepGuardMode;
  sleepGuardIdleMinutes: number;
  customRemoteUrl: string;
  updatedAt: string;
}

export interface LanInterfaceEndpoint {
  interfaceName: string;
  ip: string;
  kind: "lan" | "tailscale" | "custom" | "other";
  url: string;
  pairUrl: string;
}

export interface LanListenerStatus {
  boundIps: string[];
  errors: Record<string, string>;
}

export const LAN_SESSION_COOKIE_NAME = "tedcub_lan_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function generateSixDigitPasscode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

function generateSecret(): string {
  return crypto.randomBytes(32).toString("hex");
}

export const DEFAULT_SLEEP_GUARD_IDLE_MINUTES = 120;

const REVERSE_PROXY_HEADER_NAMES = [
  "x-forwarded-for",
  "forwarded",
  "cf-connecting-ip",
  "true-client-ip",
  "x-real-ip",
  "x-forwarded-host",
  "x-forwarded-proto",
  "tailscale-user-login",
] as const;

export function normalizeCustomRemoteUrl(raw: unknown): { value: string; error?: string } {
  if (raw === undefined || raw === null) return { value: "" };
  if (typeof raw !== "string") {
    return { value: "", error: "自定义远程地址必须是有效 URL 字符串" };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { value: "" };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      value: "",
      error: "地址格式无效，请输入完整 http:// 或 https:// 地址（如 https://tedcub.example.com）",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { value: "", error: "仅支持 http:// 或 https:// 协议" };
  }
  if (parsed.username || parsed.password) {
    return { value: "", error: "远程地址不能包含内嵌账号密码" };
  }
  if (parsed.pathname && parsed.pathname !== "/") {
    return {
      value: "",
      error: "请只填写协议 + 域名/IP（可选端口），不要包含子路径（Tedcub 需挂载在站点根路径）",
    };
  }
  if (parsed.search || parsed.hash) {
    return { value: "", error: "远程地址不要包含查询参数或锚点" };
  }
  const hostLower = parsed.hostname.toLowerCase();
  if (
    hostLower === "localhost" ||
    hostLower === "127.0.0.1" ||
    hostLower === "::1" ||
    hostLower === "[::1]" ||
    hostLower === "0.0.0.0" ||
    hostLower.startsWith("127.")
  ) {
    return {
      value: "",
      error: "自定义远程地址不能填本机回环地址（127.0.0.1 / localhost），请填写手机实际访问的域名或公网/穿透地址",
    };
  }
  return { value: parsed.origin };
}

function normalizeSleepGuardMode(raw: unknown): GlobalSleepGuardMode {
  if (raw === "off" || raw === "ac-only" || raw === "always") {
    return raw;
  }
  return "ac-only";
}

function normalizeSleepGuardIdleMinutes(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw <= 0) return 0;
    return Math.min(1440, Math.round(raw));
  }
  return DEFAULT_SLEEP_GUARD_IDLE_MINUTES;
}

function timingSafeEqualText(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function classifyIpv4Kind(ip: string): "lan" | "tailscale" | "other" {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return "other";
  const [a, b] = parts;
  if (a === 192 && b === 168) return "lan";
  if (a === 10) return "lan";
  if (a === 172 && b >= 16 && b <= 31) return "lan";
  // Tailscale / CGNAT 100.64.0.0/10
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  return "other";
}

function isProxyTunnelFakeIp(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return false;
  const [a, b] = parts;
  // RFC 2544 benchmarking / proxy TUN fake-IP range (Clash, Mihomo, Surge, Sing-box)
  return a === 198 && (b === 18 || b === 19);
}

export function isReachableLanInterfaceEntry(interfaceName: string, ip: string): boolean {
  if (!ip || ip.startsWith("169.254.") || isProxyTunnelFakeIp(ip)) return false;
  const kind = classifyIpv4Kind(ip);
  // Skip non-LAN, non-Tailscale utun virtual interfaces (e.g. local proxy TUN adapters)
  if (/^utun\d*$/i.test(interfaceName) && kind === "other") return false;
  return true;
}

export function listNonLoopbackIpv4Interfaces(): Array<{
  interfaceName: string;
  ip: string;
  kind: "lan" | "tailscale" | "other";
}> {
  const ifaces = os.networkInterfaces();
  const out: Array<{
    interfaceName: string;
    ip: string;
    kind: "lan" | "tailscale" | "other";
  }> = [];
  const seen = new Set<string>();
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const item of entries) {
      if (item.family !== "IPv4" || item.internal) continue;
      if (!isReachableLanInterfaceEntry(name, item.address)) continue;
      if (seen.has(item.address)) continue;
      seen.add(item.address);
      out.push({
        interfaceName: name,
        ip: item.address,
        kind: classifyIpv4Kind(item.address),
      });
    }
  }
  const rank = (entry: { interfaceName: string; kind: "lan" | "tailscale" | "other" }): number => {
    if (entry.kind === "lan") {
      if (entry.interfaceName === "en0") return 0;
      if (/^(en|wlan|eth|Wi-Fi)/i.test(entry.interfaceName)) return 1;
      return 2;
    }
    if (entry.kind === "tailscale") return 3;
    return 4;
  };
  out.sort((a, b) => rank(a) - rank(b) || a.interfaceName.localeCompare(b.interfaceName));
  return out;
}

export function isLoopbackRemoteAddress(remoteAddress: string | undefined | null): boolean {
  const raw = (remoteAddress ?? "").trim();
  // Fail closed when remoteAddress is missing on a live socket.
  if (!raw) return false;
  return (
    raw === "127.0.0.1" ||
    raw === "::1" ||
    raw === "::ffff:127.0.0.1" ||
    raw.startsWith("127.")
  );
}

export function isLoopbackHostHeader(hostHeader: string | undefined | null): boolean {
  const raw = (hostHeader ?? "").trim().toLowerCase();
  if (!raw) return true;
  if (raw === "[::1]" || raw.startsWith("[::1]:")) return true;
  const colonIdx = raw.lastIndexOf(":");
  const hostname = colonIdx > 0 && !raw.includes("]") ? raw.slice(0, colonIdx) : raw;
  return hostname === "127.0.0.1" || hostname === "localhost";
}

export function isLoopbackOriginHeader(originHeader: string | undefined | null): boolean {
  const raw = (originHeader ?? "").trim();
  if (!raw || raw === "null") return true;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(raw);
}

/**
 * Distinguishes genuine local desktop requests from traffic forwarded through a local
 * reverse proxy / tunnel (cloudflared, frpc, tailscale funnel, nginx, caddy) bound to 127.0.0.1.
 * Any forwarding header or non-loopback Host/Origin forces remote authentication.
 */
export function isDirectLoopbackRequest(params: {
  remoteAddress: string | undefined | null;
  hostHeader?: string | null;
  originHeader?: string | null;
  getHeader?: (name: string) => string | undefined | null;
}): boolean {
  if (!isLoopbackRemoteAddress(params.remoteAddress)) return false;
  if (params.getHeader) {
    for (const name of REVERSE_PROXY_HEADER_NAMES) {
      const val = params.getHeader(name);
      if (typeof val === "string" && val.trim().length > 0) {
        return false;
      }
    }
  }
  if (!isLoopbackHostHeader(params.hostHeader)) return false;
  if (!isLoopbackOriginHeader(params.originHeader)) return false;
  return true;
}

export function extractClientKeyForRateLimit(params: {
  remoteAddress: string | undefined | null;
  getHeader?: (name: string) => string | undefined | null;
}): string {
  const remote = (params.remoteAddress ?? "").trim() || "unknown";
  const forwarded =
    params.getHeader?.("cf-connecting-ip")?.trim() ||
    params.getHeader?.("true-client-ip")?.trim() ||
    params.getHeader?.("x-real-ip")?.trim() ||
    params.getHeader?.("x-forwarded-for")?.split(",")[0]?.trim() ||
    "";
  if (forwarded && forwarded !== remote) {
    return `${remote}|${forwarded}`;
  }
  return remote;
}

export class LanLoginRateLimiter {
  private readonly perClient = new Map<
    string,
    { failures: number; windowStartMs: number; lockedUntilMs: number }
  >();
  private globalFailures = 0;
  private globalWindowStartMs = 0;
  private globalLockedUntilMs = 0;

  private readonly windowMs: number;
  private readonly maxFailuresBeforeLock: number;
  private readonly baseLockMs: number;
  private readonly maxLockMs: number;
  private readonly globalWindowMs: number;
  private readonly globalMaxFailures: number;
  private readonly globalBaseLockMs: number;
  private readonly globalMaxLockMs: number;

  constructor(opts?: {
    windowMs?: number;
    maxFailuresBeforeLock?: number;
    baseLockMs?: number;
    maxLockMs?: number;
    globalWindowMs?: number;
    globalMaxFailures?: number;
    globalBaseLockMs?: number;
    globalMaxLockMs?: number;
  }) {
    this.windowMs = opts?.windowMs ?? 15 * 60_000;
    this.maxFailuresBeforeLock = opts?.maxFailuresBeforeLock ?? 5;
    this.baseLockMs = opts?.baseLockMs ?? 30_000;
    this.maxLockMs = opts?.maxLockMs ?? 15 * 60_000;
    this.globalWindowMs = opts?.globalWindowMs ?? 10 * 60_000;
    this.globalMaxFailures = opts?.globalMaxFailures ?? 20;
    this.globalBaseLockMs = opts?.globalBaseLockMs ?? 60_000;
    this.globalMaxLockMs = opts?.globalMaxLockMs ?? 5 * 60_000;
  }

  check(clientKey: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
    let waitMs = 0;
    if (this.globalLockedUntilMs > nowMs) {
      waitMs = Math.max(waitMs, this.globalLockedUntilMs - nowMs);
    }
    const entry = this.perClient.get(clientKey);
    if (entry && entry.lockedUntilMs > nowMs) {
      waitMs = Math.max(waitMs, entry.lockedUntilMs - nowMs);
    }
    if (waitMs > 0) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(clientKey: string, nowMs = Date.now()): { locked: boolean; retryAfterSec: number } {
    this.prune(nowMs);

    // Per-client failure window & exponential backoff
    let entry = this.perClient.get(clientKey);
    if (!entry || nowMs - entry.windowStartMs > this.windowMs) {
      entry = { failures: 0, windowStartMs: nowMs, lockedUntilMs: 0 };
    }
    entry.failures += 1;
    let waitMs = 0;
    if (entry.failures >= this.maxFailuresBeforeLock) {
      const over = entry.failures - this.maxFailuresBeforeLock;
      const lockMs = Math.min(this.maxLockMs, this.baseLockMs * 2 ** Math.min(over, 6));
      entry.lockedUntilMs = Math.max(entry.lockedUntilMs, nowMs + lockMs);
      waitMs = Math.max(waitMs, entry.lockedUntilMs - nowMs);
    }
    this.perClient.set(clientKey, entry);

    // Global anti-XFF-spoofing failure bucket
    if (nowMs - this.globalWindowStartMs > this.globalWindowMs) {
      this.globalFailures = 0;
      this.globalWindowStartMs = nowMs;
    }
    this.globalFailures += 1;
    if (this.globalFailures >= this.globalMaxFailures) {
      const globalOver = Math.floor((this.globalFailures - this.globalMaxFailures) / 5);
      const gLockMs = Math.min(this.globalMaxLockMs, this.globalBaseLockMs * 2 ** Math.min(globalOver, 4));
      this.globalLockedUntilMs = Math.max(this.globalLockedUntilMs, nowMs + gLockMs);
      waitMs = Math.max(waitMs, this.globalLockedUntilMs - nowMs);
    }

    if (waitMs > 0) {
      return { locked: true, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
    }
    return { locked: false, retryAfterSec: 0 };
  }

  recordSuccess(clientKey: string): void {
    this.perClient.delete(clientKey);
    this.globalFailures = 0;
    this.globalLockedUntilMs = 0;
  }

  resetAll(): void {
    this.perClient.clear();
    this.globalFailures = 0;
    this.globalWindowStartMs = 0;
    this.globalLockedUntilMs = 0;
  }

  private prune(nowMs: number): void {
    if (this.perClient.size < 256) return;
    for (const [key, entry] of this.perClient.entries()) {
      if (nowMs - entry.windowStartMs > this.windowMs && entry.lockedUntilMs <= nowMs) {
        this.perClient.delete(key);
      }
    }
    // Hard safety cap against unbounded memory growth
    while (this.perClient.size >= 512) {
      const oldestKey = this.perClient.keys().next().value;
      if (oldestKey === undefined) break;
      this.perClient.delete(oldestKey);
    }
  }
}

export function isAllowedLocalOrLanOrigin(
  origin: string,
  lanEnabled: boolean,
  customRemoteUrl?: string | null,
): boolean {
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin)) {
    return true;
  }
  if (!lanEnabled) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (customRemoteUrl) {
      try {
        const customParsed = new URL(customRemoteUrl);
        if (parsed.origin === customParsed.origin) {
          return true;
        }
      } catch {
        // ignore invalid stored custom URL
      }
    }
    const host = parsed.hostname;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const kind = classifyIpv4Kind(host);
      return kind === "lan" || kind === "tailscale";
    }
    if (host.endsWith(".local") || host.endsWith(".ts.net")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function parseCookieHeader(cookieHeader: string | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export class LanAccessManager {
  private readonly filePath: string;
  private config: LanAccessConfig;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "lan-access.json");
    this.config = this.loadOrInit();
  }

  private loadOrInit(): LanAccessConfig {
    const fallback: LanAccessConfig = {
      enabled: false,
      passcode: generateSixDigitPasscode(),
      sessionSecret: generateSecret(),
      sleepGuardMode: "ac-only",
      sleepGuardIdleMinutes: DEFAULT_SLEEP_GUARD_IDLE_MINUTES,
      customRemoteUrl: "",
      updatedAt: new Date().toISOString(),
    };
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<LanAccessConfig>;
        const passcode =
          typeof parsed.passcode === "string" && /^\d{4,12}$/.test(parsed.passcode.trim())
            ? parsed.passcode.trim()
            : fallback.passcode;
        const sessionSecret =
          typeof parsed.sessionSecret === "string" && parsed.sessionSecret.trim().length >= 32
            ? parsed.sessionSecret.trim()
            : fallback.sessionSecret;
        const customUrlNorm = normalizeCustomRemoteUrl(parsed.customRemoteUrl);
        const customRemoteUrl = customUrlNorm.error ? "" : customUrlNorm.value;
        const loaded: LanAccessConfig = {
          enabled: Boolean(parsed.enabled),
          passcode,
          sessionSecret,
          sleepGuardMode: normalizeSleepGuardMode(parsed.sleepGuardMode),
          sleepGuardIdleMinutes: normalizeSleepGuardIdleMinutes(parsed.sleepGuardIdleMinutes),
          customRemoteUrl,
          updatedAt:
            typeof parsed.updatedAt === "string" && parsed.updatedAt.trim()
              ? parsed.updatedAt
              : fallback.updatedAt,
        };
        if (
          passcode !== parsed.passcode ||
          sessionSecret !== parsed.sessionSecret ||
          loaded.sleepGuardMode !== parsed.sleepGuardMode ||
          loaded.sleepGuardIdleMinutes !== parsed.sleepGuardIdleMinutes ||
          loaded.customRemoteUrl !== parsed.customRemoteUrl
        ) {
          this.persist(loaded);
        }
        return loaded;
      }
    } catch {
      // fall back to fresh defaults
    }
    this.persist(fallback);
    return fallback;
  }

  private persist(next: LanAccessConfig): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(next, null, 2), { mode: 0o600 });
    } catch {
      // non-fatal if directory is temporarily read-only
    }
  }

  getConfig(): LanAccessConfig {
    return { ...this.config };
  }

  getEffectiveSleepGuardMode(): GlobalSleepGuardMode {
    return this.config.enabled ? this.config.sleepGuardMode : "off";
  }

  getEffectiveSleepGuardIdleMs(): number {
    if (!this.config.enabled || this.config.sleepGuardMode === "off") return 0;
    return this.config.sleepGuardIdleMinutes * 60_000;
  }

  updateConfig(patch: {
    enabled?: boolean;
    sleepGuardMode?: GlobalSleepGuardMode;
    sleepGuardIdleMinutes?: number;
    customRemoteUrl?: string;
  }): LanAccessConfig {
    let nextCustomRemoteUrl = this.config.customRemoteUrl;
    if (patch.customRemoteUrl !== undefined) {
      const normalized = normalizeCustomRemoteUrl(patch.customRemoteUrl);
      if (normalized.error) {
        throw new Error(normalized.error);
      }
      nextCustomRemoteUrl = normalized.value;
    }
    const next: LanAccessConfig = {
      ...this.config,
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      ...(patch.sleepGuardMode !== undefined
        ? { sleepGuardMode: normalizeSleepGuardMode(patch.sleepGuardMode) }
        : {}),
      ...(patch.sleepGuardIdleMinutes !== undefined
        ? { sleepGuardIdleMinutes: normalizeSleepGuardIdleMinutes(patch.sleepGuardIdleMinutes) }
        : {}),
      customRemoteUrl: nextCustomRemoteUrl,
      updatedAt: new Date().toISOString(),
    };
    this.config = next;
    this.persist(next);
    return { ...next };
  }

  rotatePasscode(): LanAccessConfig {
    const next: LanAccessConfig = {
      ...this.config,
      passcode: generateSixDigitPasscode(),
      sessionSecret: generateSecret(),
      updatedAt: new Date().toISOString(),
    };
    this.config = next;
    this.persist(next);
    return { ...next };
  }

  getPairingToken(): string {
    return crypto
      .createHmac("sha256", this.config.sessionSecret)
      .update(`pair:${this.config.passcode}`)
      .digest("hex")
      .slice(0, 24);
  }

  verifyPasscode(input: string): boolean {
    const trimmed = input.trim();
    if (!trimmed) return false;
    return timingSafeEqualText(trimmed, this.config.passcode);
  }

  verifyPairingToken(input: string): boolean {
    const trimmed = input.trim();
    if (!trimmed) return false;
    return timingSafeEqualText(trimmed, this.getPairingToken());
  }

  issueSessionCookieValue(nowMs = Date.now()): string {
    const expMs = nowMs + SESSION_TTL_MS;
    const sig = crypto
      .createHmac("sha256", this.config.sessionSecret)
      .update(`session:${expMs}`)
      .digest("hex");
    return `${expMs}.${sig}`;
  }

  verifySessionCookieValue(raw: string | undefined | null, nowMs = Date.now()): boolean {
    if (!raw) return false;
    const dot = raw.indexOf(".");
    if (dot <= 0) return false;
    const expStr = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    const expMs = Number.parseInt(expStr, 10);
    if (!Number.isFinite(expMs) || expMs <= nowMs) return false;
    const expected = crypto
      .createHmac("sha256", this.config.sessionSecret)
      .update(`session:${expMs}`)
      .digest("hex");
    return timingSafeEqualText(sig, expected);
  }

  isRequestAuthenticated(params: {
    cookieHeader?: string | null;
    authorizationHeader?: string | null;
    passcodeHeader?: string | null;
  }): boolean {
    const cookies = parseCookieHeader(params.cookieHeader);
    if (this.verifySessionCookieValue(cookies[LAN_SESSION_COOKIE_NAME])) {
      return true;
    }
    if (params.passcodeHeader && this.verifyPasscode(params.passcodeHeader)) {
      return true;
    }
    const auth = (params.authorizationHeader ?? "").trim();
    if (/^Bearer\s+/i.test(auth)) {
      const token = auth.replace(/^Bearer\s+/i, "").trim();
      if (this.verifyPasscode(token) || this.verifyPairingToken(token)) {
        return true;
      }
    }
    return false;
  }

  buildEndpoints(port: number): LanInterfaceEndpoint[] {
    const pairToken = this.getPairingToken();
    const endpoints: LanInterfaceEndpoint[] = listNonLoopbackIpv4Interfaces().map((iface) => {
      const url = `http://${iface.ip}:${port}`;
      return {
        interfaceName: iface.interfaceName,
        ip: iface.ip,
        kind: iface.kind,
        url,
        pairUrl: `${url}/?pair=${encodeURIComponent(pairToken)}`,
      };
    });
    if (this.config.customRemoteUrl) {
      const customUrl = this.config.customRemoteUrl;
      endpoints.push({
        interfaceName: "custom",
        ip: "custom",
        kind: "custom",
        url: customUrl,
        pairUrl: `${customUrl}/?pair=${encodeURIComponent(pairToken)}`,
      });
    }
    return endpoints;
  }
}

export class LanListenerManager {
  private readonly servers = new Map<string, http.Server>();
  private readonly errors = new Map<string, string>();
  private refreshTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    private readonly opts: {
      fetch: (req: Request, env?: unknown) => Response | Promise<Response>;
      port: number;
      mainBindHost: string;
      logger?: Pick<Console, "log" | "warn">;
    },
  ) {}

  private isMainWildcard(): boolean {
    const h = this.opts.mainBindHost.trim();
    return h === "0.0.0.0" || h === "::";
  }

  sync(enabled: boolean): LanListenerStatus {
    if (this.disposed) {
      return { boundIps: [], errors: {} };
    }
    if (!enabled) {
      this.stopRefreshTimer();
      this.closeAll();
      return { boundIps: [], errors: {} };
    }
    if (this.isMainWildcard()) {
      this.stopRefreshTimer();
      return {
        boundIps: listNonLoopbackIpv4Interfaces().map((i) => i.ip),
        errors: {},
      };
    }

    this.ensureRefreshTimer();
    const desiredIps = new Set(listNonLoopbackIpv4Interfaces().map((i) => i.ip));

    for (const [ip, srv] of this.servers.entries()) {
      if (!desiredIps.has(ip)) {
        this.closeServer(ip, srv);
      }
    }
    for (const ip of Array.from(this.errors.keys())) {
      if (!desiredIps.has(ip)) {
        this.errors.delete(ip);
      }
    }

    for (const ip of desiredIps) {
      if (this.servers.has(ip)) continue;
      try {
        const srv = createAdaptorServer({
          fetch: this.opts.fetch,
          hostname: ip,
        }) as http.Server;
        if ("requestTimeout" in srv) {
          (srv as { requestTimeout: number }).requestTimeout = 0;
        }
        if ("timeout" in srv) {
          (srv as { timeout: number }).timeout = 0;
        }
        srv.on("error", (err: NodeJS.ErrnoException) => {
          const msg = err?.message || String(err);
          this.errors.set(ip, msg);
          this.opts.logger?.warn?.(`[LanAccess] Failed to bind ${ip}:${this.opts.port}: ${msg}`);
          if (this.servers.get(ip) === srv) {
            this.servers.delete(ip);
          }
        });
        srv.listen(this.opts.port, ip, () => {
          this.errors.delete(ip);
          this.opts.logger?.log?.(`[LanAccess] Listening on http://${ip}:${this.opts.port}`);
        });
        this.servers.set(ip, srv);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.errors.set(ip, msg);
      }
    }

    return this.getStatus();
  }

  getStatus(): LanListenerStatus {
    return {
      boundIps: Array.from(this.servers.keys()),
      errors: Object.fromEntries(this.errors.entries()),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.stopRefreshTimer();
    this.closeAll();
  }

  private ensureRefreshTimer(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setInterval(() => {
      if (!this.disposed) {
        this.sync(true);
      }
    }, 15_000);
    this.refreshTimer.unref?.();
  }

  private stopRefreshTimer(): void {
    if (!this.refreshTimer) return;
    clearInterval(this.refreshTimer);
    this.refreshTimer = null;
  }

  private closeServer(ip: string, srv: http.Server): void {
    this.servers.delete(ip);
    try {
      (srv as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      srv.close();
    } catch {
      // ignore
    }
  }

  private closeAll(): void {
    for (const [ip, srv] of this.servers.entries()) {
      this.closeServer(ip, srv);
    }
    this.errors.clear();
  }
}
