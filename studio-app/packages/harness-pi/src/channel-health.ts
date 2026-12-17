import type { ProviderPluginId } from "@chat-sop/provider-plugins";
import { isExternalCliMode } from "@chat-sop/provider-plugins";
import { probeExternalCliHealth } from "./external-cli.js";

export type ChannelCircuitState = "healthy" | "flaky" | "cooling" | "unavailable";

export type TurnFailureKind =
  | "policy_denied"
  | "user_abort"
  | "turn_timeout"
  | "hard_unavailable"
  | "transient_blip";

export type ChannelProbeStage =
  | "local"
  | "binary"
  | "dns_tcp_tls"
  | "http_status"
  | "auth"
  | "protocol";

export interface ChannelTurnSample {
  ok: boolean;
  latencyMs: number;
  ttftMs: number | null;
  kind?: TurnFailureKind;
  errorSnippet?: string;
  timestamp: number;
}

export interface ChannelProbeResult {
  ok: boolean;
  latencyMs: number;
  detail?: string;
  error?: string;
  probedAt: string;
  stage?: ChannelProbeStage;
  httpStatus?: number;
  reachable?: boolean;
  retryable?: boolean;
  standby?: boolean;
  localOffline?: boolean;
  targetUrl?: string;
}

export interface ChannelHealthStatus {
  mode: ProviderPluginId;
  circuitState: ChannelCircuitState;
  fluencyScore: number;
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  successRate: number | null;
  avgTtftMs: number | null;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  cooldownUntil: string | null;
  cooldownRemainingSec: number;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastErrorKind: TurnFailureKind | null;
  lastErrorMessage: string | null;
  lastProbe: ChannelProbeResult | null;
  statusLabelZh: string;
  statusLabelEn: string;
}

export interface ChannelProbeTarget {
  mode: ProviderPluginId;
  enabled: boolean;
  available: boolean;
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** True when an on-demand local service (e.g. Ollama) is intentionally asleep with models ready. */
  dormantStandby?: boolean;
  /** True when an on-demand local service is installed/idle but has no models pulled yet. */
  dormantNoModels?: boolean;
}

export interface ChannelFailureClassificationInput {
  error?: string;
  aborted?: boolean;
  timedOut?: boolean;
  permissionDenied?: boolean;
}

export interface AutoFallbackDecision {
  kind: TurnFailureKind;
  /** Whether to run active connectivity probes + retry on the SAME channel before falling back. */
  retrySameChannelFirst: boolean;
  allowFallback: boolean;
  temporaryOnly: boolean;
  reason: string;
}

export interface ConnectivityVerificationAttempt {
  attempt: number;
  maxAttempts: number;
  waitBeforeMs: number;
  result: ChannelProbeResult;
}

export interface ConnectivityVerificationResult {
  recovered: boolean;
  hardFailure: boolean;
  aborted: boolean;
  attempts: number;
  maxAttempts: number;
  totalDurationMs: number;
  lastProbe: ChannelProbeResult | null;
  history: ConnectivityVerificationAttempt[];
}

interface InternalChannelRecord {
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  cooldownStrikes: number;
  cooldownUntilMs: number;
  lastOkAtMs: number;
  lastErrorAtMs: number;
  lastProbeAtMs: number;
  lastErrorKind: TurnFailureKind | null;
  lastErrorMessage: string | null;
  lastProbe: ChannelProbeResult | null;
  samples: ChannelTurnSample[];
}

export interface ChannelHealthMonitorOptions {
  /** Consecutive turn failures before tripping circuit breaker (default: 6). */
  failureThreshold?: number;
  /** Base protective cooldown cap when confirmed unreachable (default: 120s). */
  baseCooldownMs?: number;
  /** Maximum protective cooldown cap (default: 300s). */
  maxCooldownMs?: number;
  /** Minimum interval before a cooling channel runs an active half-open probe (default: 15s). */
  halfOpenProbeIntervalMs?: number;
  /** Number of active connectivity probe attempts before confirming outage (default: 6). */
  probeMaxAttempts?: number;
  /** Progressive intervals (ms) before each active probe attempt. */
  probeIntervalsMs?: number[];
  /** Timeout per single lightweight connectivity probe (default: 2500ms). */
  probeTimeoutMs?: number;
  /** Max same-channel recovery retries per turn after probe confirms reachable (default: 2). */
  maxSameChannelRetries?: number;
  maxSamples?: number;
  now?: () => number;
  /** Optional probe override for deterministic tests or custom network environments. */
  customProbe?: (target: ChannelProbeTarget) => Promise<ChannelProbeResult | null>;
}

export const DEFAULT_CONNECTIVITY_PROBE_ATTEMPTS = 6;
export const DEFAULT_CONNECTIVITY_PROBE_INTERVALS_MS = [800, 1500, 2500, 4000, 6000, 8000];
export const DEFAULT_HALF_OPEN_PROBE_INTERVAL_MS = 15_000;
export const DEFAULT_MAX_SAME_CHANNEL_RETRIES = 2;

const POLICY_DENIED_RE =
  /命中\s*(?:trails|SOP)[^\n]*(?:红线|拦截|门禁)|安全策略直接拦截|未获授权|deny_policy|permissionDenied|\[x\]\s*[a-z0-9_-]+/i;

const HARD_UNAVAILABLE_RE =
  /\b401\b|\b403\b|\b410\b|unauthorized|forbidden|invalid.{0,12}api.?key|authentication|was retired|not installed|未安装|未检测到|not running|未运行|ENOENT|EACCES|EPERM|no chat models pulled|缺少.{0,6}api.?key/i;

const RETRYABLE_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

/**
 * Classifies a turn failure so SOP/permission blocks, user aborts, active-tool timeouts,
 * hard outages, and transient upstream blips are handled accurately instead of blindly
 * treating every error as a dead provider.
 */
export function classifyTurnFailure(
  input: ChannelFailureClassificationInput,
): TurnFailureKind {
  if (input.aborted) return "user_abort";
  const err = String(input.error || "").trim();
  if (input.permissionDenied || (err && POLICY_DENIED_RE.test(err))) {
    return "policy_denied";
  }
  if (err && HARD_UNAVAILABLE_RE.test(err)) {
    return "hard_unavailable";
  }
  if (input.timedOut) {
    return "turn_timeout";
  }
  return "transient_blip";
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function resolveExternalCliUpstreamUrl(mode: ProviderPluginId, customBaseUrl?: string): string | null {
  const explicit = (customBaseUrl || "").trim();
  if (explicit && /^https?:\/\//i.test(explicit)) return explicit;

  if (mode === "gemini-cli") {
    const envUrl =
      process.env.GOOGLE_GEMINI_BASE_URL ||
      process.env.GEMINI_API_BASE_URL ||
      process.env.GOOGLE_API_BASE_URL;
    return (envUrl && /^https?:\/\//i.test(envUrl.trim()) ? envUrl.trim() : null) ||
      "https://generativelanguage.googleapis.com";
  }
  if (mode === "claude-cli") {
    const envUrl = process.env.ANTHROPIC_BASE_URL;
    return (envUrl && /^https?:\/\//i.test(envUrl.trim()) ? envUrl.trim() : null) ||
      "https://api.anthropic.com";
  }
  if (mode === "codex-cli") {
    const envUrl = process.env.OPENAI_BASE_URL || process.env.OPENAI_API_BASE;
    return (envUrl && /^https?:\/\//i.test(envUrl.trim()) ? envUrl.trim() : null) ||
      "https://api.openai.com";
  }
  if (mode === "opencode-cli") {
    const envUrl =
      process.env.OPENCODE_BASE_URL ||
      process.env.OPENAI_BASE_URL ||
      process.env.ANTHROPIC_BASE_URL;
    return (envUrl && /^https?:\/\//i.test(envUrl.trim()) ? envUrl.trim() : null) ||
      "https://api.openai.com";
  }
  return null;
}

function shouldSkipExternalCliUpstreamProbe(mode: ProviderPluginId): boolean {
  if (process.env.TEDCUB_SKIP_UPSTREAM_NET_PROBE === "1") return true;
  // In deterministic local tests where AGY_CLI_BIN is overridden to a mock script,
  // avoid hitting real external internet endpoints unless explicitly requested.
  if (mode === "gemini-cli" && process.env.AGY_CLI_BIN && process.env.TEDCUB_FORCE_UPSTREAM_NET_PROBE !== "1") {
    const bin = process.env.AGY_CLI_BIN.toLowerCase();
    if (bin.includes("mock") || bin.includes("/tmp/") || bin.includes("/var/folders/")) {
      return true;
    }
  }
  return false;
}

function createLinkedAbortController(timeoutMs: number, parentSignal?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

function formatProbeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err || "network error");
  if (err.name === "AbortError") return "连接探测超时";
  const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
  if (cause?.code) return `${cause.code}: ${cause.message || err.message}`;
  return err.message || "network error";
}

export class ChannelHealthMonitor {
  private readonly records = new Map<ProviderPluginId, InternalChannelRecord>();
  private readonly failureThreshold: number;
  private readonly baseCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly halfOpenProbeIntervalMs: number;
  private readonly probeMaxAttempts: number;
  private readonly probeIntervalsMs: number[];
  private readonly probeTimeoutMs: number;
  private readonly maxSameChannelRetries: number;
  private readonly maxSamples: number;
  private readonly now: () => number;
  private readonly customProbe?: (target: ChannelProbeTarget) => Promise<ChannelProbeResult | null>;

  constructor(options: ChannelHealthMonitorOptions = {}) {
    this.failureThreshold = Math.max(2, options.failureThreshold ?? 6);
    this.baseCooldownMs = Math.max(1_000, options.baseCooldownMs ?? 120_000);
    this.maxCooldownMs = Math.max(this.baseCooldownMs, options.maxCooldownMs ?? 300_000);
    this.halfOpenProbeIntervalMs = Math.max(
      100,
      options.halfOpenProbeIntervalMs ?? DEFAULT_HALF_OPEN_PROBE_INTERVAL_MS,
    );
    this.probeMaxAttempts = Math.max(
      1,
      Math.min(10, options.probeMaxAttempts ?? DEFAULT_CONNECTIVITY_PROBE_ATTEMPTS),
    );
    this.probeIntervalsMs =
      options.probeIntervalsMs && options.probeIntervalsMs.length > 0
        ? options.probeIntervalsMs.map((ms) => Math.max(0, ms))
        : [...DEFAULT_CONNECTIVITY_PROBE_INTERVALS_MS];
    this.probeTimeoutMs = Math.max(500, Math.min(8_000, options.probeTimeoutMs ?? 2_500));
    this.maxSameChannelRetries = Math.max(
      1,
      Math.min(5, options.maxSameChannelRetries ?? DEFAULT_MAX_SAME_CHANNEL_RETRIES),
    );
    this.maxSamples = Math.max(6, options.maxSamples ?? 16);
    this.now = options.now ?? (() => Date.now());
    this.customProbe = options.customProbe;
  }

  getProbePolicy(): {
    failureThreshold: number;
    probeMaxAttempts: number;
    probeIntervalsMs: number[];
    probeTimeoutMs: number;
    halfOpenProbeIntervalMs: number;
    maxSameChannelRetries: number;
  } {
    return {
      failureThreshold: this.failureThreshold,
      probeMaxAttempts: this.probeMaxAttempts,
      probeIntervalsMs: [...this.probeIntervalsMs],
      probeTimeoutMs: this.probeTimeoutMs,
      halfOpenProbeIntervalMs: this.halfOpenProbeIntervalMs,
      maxSameChannelRetries: this.maxSameChannelRetries,
    };
  }

  private getOrCreate(mode: ProviderPluginId): InternalChannelRecord {
    let rec = this.records.get(mode);
    if (!rec) {
      rec = {
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        cooldownStrikes: 0,
        cooldownUntilMs: 0,
        lastOkAtMs: 0,
        lastErrorAtMs: 0,
        lastProbeAtMs: 0,
        lastErrorKind: null,
        lastErrorMessage: null,
        lastProbe: null,
        samples: [],
      };
      this.records.set(mode, rec);
    }
    return rec;
  }

  private pushSample(rec: InternalChannelRecord, sample: ChannelTurnSample): void {
    rec.samples.push(sample);
    if (rec.samples.length > this.maxSamples) {
      rec.samples.splice(0, rec.samples.length - this.maxSamples);
    }
  }

  recordSuccess(
    mode: ProviderPluginId,
    metrics: { latencyMs?: number; ttftMs?: number | null } = {},
  ): void {
    if (!mode || mode === "demo") return;
    const rec = this.getOrCreate(mode);
    const ts = this.now();
    const latencyMs = Math.max(0, Math.round(metrics.latencyMs ?? 0));
    const ttftMs =
      typeof metrics.ttftMs === "number" && Number.isFinite(metrics.ttftMs)
        ? Math.max(0, Math.round(metrics.ttftMs))
        : null;

    rec.successCount += 1;
    rec.consecutiveFailures = 0;
    rec.cooldownStrikes = 0;
    rec.cooldownUntilMs = 0;
    rec.lastOkAtMs = ts;
    this.pushSample(rec, {
      ok: true,
      latencyMs,
      ttftMs,
      timestamp: ts,
    });
  }

  recordFailure(
    mode: ProviderPluginId,
    kind: TurnFailureKind,
    errorMessage?: string,
    latencyMs = 0,
    options?: { confirmedOutage?: boolean },
  ): void {
    if (!mode || mode === "demo") return;
    if (kind === "policy_denied" || kind === "user_abort") {
      return;
    }
    const rec = this.getOrCreate(mode);
    const ts = this.now();
    const cleanErr = String(errorMessage || "").replace(/\s+/g, " ").trim().slice(0, 200);

    rec.failureCount += 1;
    rec.consecutiveFailures += 1;
    rec.lastErrorAtMs = ts;
    rec.lastErrorKind = kind;
    rec.lastErrorMessage = cleanErr || kind;

    // Trip into protective cooling ONLY on hard outage, confirmed multi-probe outage,
    // or after reaching the full consecutive failure threshold (default: 6).
    if (
      kind === "hard_unavailable" ||
      options?.confirmedOutage ||
      rec.consecutiveFailures >= this.failureThreshold
    ) {
      rec.cooldownStrikes += 1;
      const multiplier = Math.pow(2, Math.max(0, rec.cooldownStrikes - 1));
      const duration = Math.min(this.maxCooldownMs, this.baseCooldownMs * multiplier);
      rec.cooldownUntilMs = ts + duration;
      if (options?.confirmedOutage) {
        rec.lastProbeAtMs = ts;
      }
    }

    this.pushSample(rec, {
      ok: false,
      latencyMs: Math.max(0, Math.round(latencyMs)),
      ttftMs: null,
      kind,
      errorSnippet: cleanErr || undefined,
      timestamp: ts,
    });
  }

  resetCooldown(mode: ProviderPluginId): void {
    const rec = this.records.get(mode);
    if (!rec) return;
    rec.consecutiveFailures = 0;
    rec.cooldownStrikes = 0;
    rec.cooldownUntilMs = 0;
  }

  /**
   * Called when an active connectivity probe confirms a previously cooling channel
   * is reachable again (Probe-Driven Half-Open -> Closed transition).
   */
  markProbeRecovered(mode: ProviderPluginId): void {
    const rec = this.records.get(mode);
    if (!rec) return;
    rec.cooldownUntilMs = 0;
    rec.cooldownStrikes = 0;
    rec.consecutiveFailures = 0;
  }

  isCooling(mode: ProviderPluginId): boolean {
    const rec = this.records.get(mode);
    if (!rec || rec.cooldownUntilMs <= 0) return false;
    const ts = this.now();
    if (ts >= rec.cooldownUntilMs) {
      // Protective window expired: allow next turn to probe/try primary again
      rec.cooldownUntilMs = 0;
      rec.consecutiveFailures = Math.max(0, this.failureThreshold - 1);
      return false;
    }
    return true;
  }

  /**
   * Industry-standard probe-driven half-open check:
   * Instead of blindly waiting out the full cooldown clock, once `halfOpenProbeIntervalMs`
   * has elapsed since the last connectivity check, allow a single lightweight probe to
   * test whether the channel has recovered early.
   */
  shouldProbeCoolingRecovery(mode: ProviderPluginId): boolean {
    if (!this.isCooling(mode)) return false;
    const rec = this.records.get(mode);
    if (!rec) return false;
    const ts = this.now();
    return ts - rec.lastProbeAtMs >= this.halfOpenProbeIntervalMs;
  }

  getCooldownRemainingSec(mode: ProviderPluginId): number {
    if (!this.isCooling(mode)) return 0;
    const rec = this.records.get(mode);
    if (!rec) return 0;
    return Math.max(1, Math.ceil((rec.cooldownUntilMs - this.now()) / 1000));
  }

  /**
   * Evaluates how a failed turn should behave:
   * - SOP/permission denials and user aborts NEVER trigger fallback.
   * - Timeouts after partial tools/output stay on the chosen channel so tools aren't lost.
   * - Hard outages (401/403/410/uninstalled) fail fast to fallback without wasting 6 probes.
   * - Transient blips & 0-tool timeouts run multi-round active connectivity verification
   *   and retry on the SAME channel first; fallback is only used when active probes confirm
   *   the channel is genuinely unreachable or same-channel retries are exhausted.
   */
  decideFallbackAction(input: {
    mode: ProviderPluginId;
    error?: string;
    aborted?: boolean;
    timedOut?: boolean;
    permissionDenied?: boolean;
    streamedChars: number;
    executedToolsCount: number;
    sameChannelRetried: boolean;
    sameChannelRetryCount?: number;
  }): AutoFallbackDecision {
    const kind = classifyTurnFailure({
      error: input.error,
      aborted: input.aborted,
      timedOut: input.timedOut,
      permissionDenied: input.permissionDenied,
    });

    if (kind === "user_abort") {
      return {
        kind,
        retrySameChannelFirst: false,
        allowFallback: false,
        temporaryOnly: false,
        reason: "user_abort",
      };
    }

    if (kind === "policy_denied") {
      return {
        kind,
        retrySameChannelFirst: false,
        allowFallback: false,
        temporaryOnly: false,
        reason: "policy_denied",
      };
    }

    if (input.mode === "demo" || !input.error) {
      return {
        kind,
        retrySameChannelFirst: false,
        allowFallback: false,
        temporaryOnly: false,
        reason: "no_error",
      };
    }

    if (input.streamedChars > 0) {
      return {
        kind,
        retrySameChannelFirst: false,
        allowFallback: false,
        temporaryOnly: false,
        reason: "already_streamed",
      };
    }

    if (kind === "turn_timeout" && input.executedToolsCount > 0) {
      return {
        kind,
        retrySameChannelFirst: false,
        allowFallback: false,
        temporaryOnly: false,
        reason: "timeout_after_tools",
      };
    }

    if (kind === "hard_unavailable") {
      return {
        kind,
        retrySameChannelFirst: false,
        allowFallback: true,
        temporaryOnly: false,
        reason: "hard_unavailable",
      };
    }

    const retriesUsed =
      typeof input.sameChannelRetryCount === "number"
        ? input.sameChannelRetryCount
        : input.sameChannelRetried
          ? this.maxSameChannelRetries
          : 0;

    // Transient blip or 0-tool timeout: actively probe connectivity (up to 6-7 attempts)
    // and retry on the SAME user-selected channel first before ever falling back.
    if (
      retriesUsed < this.maxSameChannelRetries &&
      input.executedToolsCount === 0 &&
      (kind === "transient_blip" || kind === "turn_timeout")
    ) {
      return {
        kind,
        retrySameChannelFirst: true,
        allowFallback: false,
        temporaryOnly: true,
        reason: "probe_and_retry_same_channel",
      };
    }

    // Fallback for THIS turn only — preserve user's selected primary model!
    return {
      kind,
      retrySameChannelFirst: false,
      allowFallback: true,
      temporaryOnly: true,
      reason: kind === "turn_timeout" ? "temporary_timeout_fallback" : "temporary_blip_fallback",
    };
  }

  /**
   * Standard zero-token connectivity probe (like website uptime / Envoy active health check):
   * - External CLIs: 2-stage check -> local binary executability + lightweight HTTPS reachability
   *   (DNS + TCP + TLS + HTTP RTT to upstream endpoint, respecting custom BASE_URL env vars).
   * - HTTP API / local gateways: authenticated GET to `/models` or `/api/tags`, with fallback
   *   `HEAD` on root for compatible proxies that don't expose `/models`, separating auth hard-fails
   *   (401/403/410) from retryable transient blips (429/5xx/network timeout).
   */
  async probeChannel(target: ChannelProbeTarget): Promise<ChannelProbeResult> {
    const start = this.now();
    const probedAt = new Date(start).toISOString();
    const rec = this.getOrCreate(target.mode);
    const timeoutMs = Math.max(500, Math.min(8_000, target.timeoutMs ?? this.probeTimeoutMs));

    const finish = (res: ChannelProbeResult): ChannelProbeResult => {
      rec.lastProbe = res;
      rec.lastProbeAtMs = this.now();
      if (res.ok && this.isCooling(target.mode)) {
        // Active probe confirmed channel is reachable again: close circuit early!
        this.markProbeRecovered(target.mode);
      }
      return res;
    };

    if (this.customProbe) {
      const injected = await this.customProbe(target);
      if (injected) {
        return finish({
          ...injected,
          probedAt: injected.probedAt || probedAt,
        });
      }
    }

    if (target.mode === "demo") {
      return finish({
        ok: true,
        reachable: true,
        retryable: false,
        stage: "local",
        latencyMs: 1,
        detail: "Local demo mode",
        probedAt,
      });
    }

    if (isExternalCliMode(target.mode)) {
      const cliProbe = await probeExternalCliHealth(target.mode);
      const binLatencyMs = Math.max(1, this.now() - start);
      if (!cliProbe.ok) {
        return finish({
          ok: false,
          reachable: false,
          retryable: false,
          stage: "binary",
          latencyMs: binLatencyMs,
          error: cliProbe.warningZh || cliProbe.warningEn || `${target.mode} unavailable`,
          probedAt,
        });
      }

      const upstreamUrl = resolveExternalCliUpstreamUrl(target.mode, target.baseUrl);
      if (!upstreamUrl || shouldSkipExternalCliUpstreamProbe(target.mode)) {
        return finish({
          ok: true,
          reachable: true,
          retryable: false,
          stage: "binary",
          latencyMs: binLatencyMs,
          detail: cliProbe.version ? `CLI ${cliProbe.version}` : `${cliProbe.binary} ready`,
          probedAt,
        });
      }

      const netStart = this.now();
      const { controller, cleanup } = createLinkedAbortController(timeoutMs, target.signal);
      try {
        const resp = await fetch(upstreamUrl, {
          method: "HEAD",
          redirect: "manual",
          signal: controller.signal,
        });
        const netLatencyMs = Math.max(1, this.now() - netStart);
        // Any non-5xx & non-429 HTTP response (200/301/302/400/401/403/404/405) proves
        // DNS + TCP + TLS + upstream HTTP stack are alive and reachable without burning tokens.
        if (RETRYABLE_HTTP_STATUS.has(resp.status) || resp.status >= 500) {
          return finish({
            ok: false,
            reachable: false,
            retryable: true,
            stage: "http_status",
            httpStatus: resp.status,
            targetUrl: upstreamUrl,
            latencyMs: netLatencyMs,
            error: `上游服务波动 HTTP ${resp.status}`,
            probedAt,
          });
        }
        return finish({
          ok: true,
          reachable: true,
          retryable: false,
          stage: "http_status",
          httpStatus: resp.status,
          targetUrl: upstreamUrl,
          latencyMs: netLatencyMs,
          detail: `CLI 就绪 · 上游可达 HTTP ${resp.status} (${netLatencyMs}ms)`,
          probedAt,
        });
      } catch (err) {
        return finish({
          ok: false,
          reachable: false,
          retryable: true,
          stage: "dns_tcp_tls",
          targetUrl: upstreamUrl,
          latencyMs: Math.max(1, this.now() - netStart),
          error: `上游网络不可达: ${formatProbeError(err)}`,
          probedAt,
        });
      } finally {
        cleanup();
      }
    }

    const baseUrl = (target.baseUrl || "").trim().replace(/\/+$/, "");
    if (!baseUrl) {
      return finish({
        ok: false,
        reachable: false,
        retryable: false,
        stage: "protocol",
        latencyMs: Math.max(1, this.now() - start),
        error: "未配置接口地址",
        probedAt,
      });
    }

    const probeUrl =
      target.mode === "ollama"
        ? baseUrl.replace(/\/v1$/i, "") + "/api/tags"
        : `${baseUrl}/models`;
    const headers: Record<string, string> = {};
    if (target.apiKey && target.apiKey !== "local-no-key") {
      if (target.mode === "zengate") {
        headers["x-api-key"] = target.apiKey;
      } else {
        headers["authorization"] = `Bearer ${target.apiKey}`;
      }
    }

    const { controller, cleanup } = createLinkedAbortController(timeoutMs, target.signal);
    try {
      const resp = await fetch(probeUrl, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      const latencyMs = Math.max(1, this.now() - start);
      if (resp.ok) {
        return finish({
          ok: true,
          reachable: true,
          retryable: false,
          stage: "http_status",
          httpStatus: resp.status,
          targetUrl: probeUrl,
          latencyMs,
          detail: `HTTP ${resp.status} · ${latencyMs}ms`,
          probedAt,
        });
      }
      if (resp.status === 401 || resp.status === 403 || resp.status === 410) {
        return finish({
          ok: false,
          reachable: true,
          retryable: false,
          stage: "auth",
          httpStatus: resp.status,
          targetUrl: probeUrl,
          latencyMs,
          error: `HTTP ${resp.status} (鉴权或端点失效)`,
          probedAt,
        });
      }
      if (resp.status === 404 || resp.status === 405) {
        // Some OpenAI-compatible relays do not expose GET /models; treat 404/405 from a live HTTP server as reachable
        return finish({
          ok: true,
          reachable: true,
          retryable: false,
          stage: "http_status",
          httpStatus: resp.status,
          targetUrl: probeUrl,
          latencyMs,
          detail: `端点可达 HTTP ${resp.status} · ${latencyMs}ms`,
          probedAt,
        });
      }
      return finish({
        ok: false,
        reachable: false,
        retryable: RETRYABLE_HTTP_STATUS.has(resp.status) || resp.status >= 500,
        stage: "http_status",
        httpStatus: resp.status,
        targetUrl: probeUrl,
        latencyMs,
        error: `HTTP ${resp.status}`,
        probedAt,
      });
    } catch (err) {
      const formattedErr = formatProbeError(err);
      const isConnRefused = /ECONNREFUSED/i.test(formattedErr);
      if (target.mode === "ollama" && isConnRefused && target.dormantStandby) {
        return finish({
          ok: true,
          reachable: true,
          retryable: false,
          standby: true,
          stage: "local",
          targetUrl: probeUrl,
          latencyMs: 1,
          detail: "按需休眠待命 · 0功耗（发消息自动拉起）",
          probedAt,
        });
      }
      if (target.mode === "ollama" && isConnRefused && target.dormantNoModels) {
        return finish({
          ok: false,
          reachable: false,
          retryable: false,
          stage: "local",
          targetUrl: probeUrl,
          latencyMs: 1,
          error: "本地尚无已拉取模型，请先展开拉取模型",
          probedAt,
        });
      }
      const isLocalLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(
        probeUrl,
      );
      if (isConnRefused && isLocalLoopback) {
        return finish({
          ok: false,
          reachable: false,
          retryable: true,
          localOffline: true,
          stage: "local",
          targetUrl: probeUrl,
          latencyMs: Math.max(1, this.now() - start),
          error: "本地服务未启动（连接被拒绝）",
          probedAt,
        });
      }
      return finish({
        ok: false,
        reachable: false,
        retryable: true,
        stage: "dns_tcp_tls",
        targetUrl: probeUrl,
        latencyMs: Math.max(1, this.now() - start),
        error: formattedErr,
        probedAt,
      });
    } finally {
      cleanup();
    }
  }

  /**
   * Industry-standard multi-attempt active connectivity verifier (default: 6 spaced probes).
   * Gives transient provider/network blips real opportunities to recover with progressive intervals
   * instead of blindly switching models on the first error or waiting passively on a static clock.
   */
  async verifyReachabilityWithRetries(
    target: ChannelProbeTarget,
    options?: {
      maxAttempts?: number;
      intervalsMs?: number[];
      timeoutMs?: number;
      signal?: AbortSignal;
      onProbeStart?: (info: { attempt: number; maxAttempts: number; waitBeforeMs: number }) => void;
      onProbeResult?: (info: ConnectivityVerificationAttempt) => void;
    },
  ): Promise<ConnectivityVerificationResult> {
    const startedAt = this.now();
    const maxAttempts = Math.max(1, Math.min(10, options?.maxAttempts ?? this.probeMaxAttempts));
    const intervals =
      options?.intervalsMs && options.intervalsMs.length > 0
        ? options.intervalsMs
        : this.probeIntervalsMs;
    const signal = options?.signal ?? target.signal;
    const history: ConnectivityVerificationAttempt[] = [];
    let lastProbe: ChannelProbeResult | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (signal?.aborted) {
        return {
          recovered: false,
          hardFailure: false,
          aborted: true,
          attempts: history.length,
          maxAttempts,
          totalDurationMs: Math.max(0, this.now() - startedAt),
          lastProbe,
          history,
        };
      }

      const waitBeforeMs = intervals[Math.min(attempt - 1, intervals.length - 1)] ?? 0;
      options?.onProbeStart?.({ attempt, maxAttempts, waitBeforeMs });

      if (waitBeforeMs > 0) {
        const stillAlive = await sleepAbortable(waitBeforeMs, signal);
        if (!stillAlive) {
          return {
            recovered: false,
            hardFailure: false,
            aborted: true,
            attempts: history.length,
            maxAttempts,
            totalDurationMs: Math.max(0, this.now() - startedAt),
            lastProbe,
            history,
          };
        }
      }

      const result = await this.probeChannel({
        ...target,
        timeoutMs: options?.timeoutMs ?? target.timeoutMs ?? this.probeTimeoutMs,
        signal,
      });
      lastProbe = result;
      const entry: ConnectivityVerificationAttempt = {
        attempt,
        maxAttempts,
        waitBeforeMs,
        result,
      };
      history.push(entry);
      options?.onProbeResult?.(entry);

      if (result.ok) {
        return {
          recovered: true,
          hardFailure: false,
          aborted: false,
          attempts: attempt,
          maxAttempts,
          totalDurationMs: Math.max(0, this.now() - startedAt),
          lastProbe,
          history,
        };
      }

      // Deterministic hard failure (e.g. 401/403 auth expired, CLI binary missing):
      // fail fast instead of burning all remaining probe attempts.
      if (result.retryable === false) {
        return {
          recovered: false,
          hardFailure: true,
          aborted: false,
          attempts: attempt,
          maxAttempts,
          totalDurationMs: Math.max(0, this.now() - startedAt),
          lastProbe,
          history,
        };
      }
    }

    return {
      recovered: false,
      hardFailure: false,
      aborted: false,
      attempts: history.length,
      maxAttempts,
      totalDurationMs: Math.max(0, this.now() - startedAt),
      lastProbe,
      history,
    };
  }

  getStatus(mode: ProviderPluginId, available: boolean): ChannelHealthStatus {
    const rec = this.records.get(mode);
    const cooling = this.isCooling(mode);
    const cooldownRemainingSec = cooling ? this.getCooldownRemainingSec(mode) : 0;

    if (!rec) {
      return {
        mode,
        circuitState: available ? "healthy" : "unavailable",
        fluencyScore: available ? 100 : 0,
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        successRate: null,
        avgTtftMs: null,
        avgLatencyMs: null,
        lastLatencyMs: null,
        cooldownUntil: null,
        cooldownRemainingSec: 0,
        lastOkAt: null,
        lastErrorAt: null,
        lastErrorKind: null,
        lastErrorMessage: null,
        lastProbe: null,
        statusLabelZh: available ? "通畅 · 待命" : "不可用",
        statusLabelEn: available ? "Healthy · Ready" : "Unavailable",
      };
    }

    const sampleCount = rec.samples.length;
    const sampleOkCount = rec.samples.filter((s) => s.ok).length;
    const successRate = sampleCount > 0 ? Math.round((sampleOkCount / sampleCount) * 100) : null;

    const ttftSamples = rec.samples
      .map((s) => s.ttftMs)
      .filter((v): v is number => typeof v === "number" && v > 0);
    const avgTtftMs =
      ttftSamples.length > 0
        ? Math.round(ttftSamples.reduce((sum, v) => sum + v, 0) / ttftSamples.length)
        : null;

    const latSamples = rec.samples
      .filter((s) => s.ok && s.latencyMs > 0)
      .map((s) => s.latencyMs);
    const avgLatencyMs =
      latSamples.length > 0
        ? Math.round(latSamples.reduce((sum, v) => sum + v, 0) / latSamples.length)
        : rec.lastProbe?.ok
          ? rec.lastProbe.latencyMs
          : null;
    const lastLatencyMs =
      latSamples.length > 0
        ? latSamples[latSamples.length - 1]
        : rec.lastProbe?.ok
          ? rec.lastProbe.latencyMs
          : null;

    const isLocalOffline = Boolean(
      rec.lastProbe && !rec.lastProbe.ok && rec.lastProbe.localOffline && rec.consecutiveFailures === 0,
    );

    let circuitState: ChannelCircuitState = "healthy";
    if (
      !available ||
      isLocalOffline ||
      (rec.lastProbe && !rec.lastProbe.ok && rec.lastProbe.retryable === false)
    ) {
      circuitState = "unavailable";
    } else if (cooling) {
      circuitState = "cooling";
    } else if (rec.consecutiveFailures > 0 || (rec.lastProbe && !rec.lastProbe.ok)) {
      circuitState = "flaky";
    }

    let score = 100;
    if (circuitState === "unavailable") {
      score = 0;
    } else {
      if (successRate !== null) {
        score -= (100 - successRate) * 0.45;
      }
      score -= Math.min(48, rec.consecutiveFailures * 8);
      if (avgTtftMs !== null && avgTtftMs > 12_000) {
        score -= Math.min(18, Math.round((avgTtftMs - 12_000) / 4_000) * 3);
      }
      if (rec.lastProbe && !rec.lastProbe.ok) {
        score -= 25;
      } else if (rec.lastProbe && rec.lastProbe.latencyMs > 1_500) {
        score -= Math.min(12, Math.round((rec.lastProbe.latencyMs - 1_500) / 500) * 3);
      }
      if (circuitState === "cooling") {
        score = Math.min(score, 35);
      }
    }
    const fluencyScore = clampScore(score);

    const statusLabelZh =
      isLocalOffline
        ? "未启动 · 本地离线"
        : circuitState === "unavailable"
          ? "不可用"
          : circuitState === "cooling"
            ? `保护中 (${cooldownRemainingSec}s·自动探活)`
            : circuitState === "flaky"
              ? `偶发波动 · ${fluencyScore}分`
              : rec.lastProbe?.ok
                ? rec.lastProbe.standby
                  ? "休眠待命 · 0功耗"
                  : `通畅 · ${fluencyScore}分 (${rec.lastProbe.latencyMs}ms)`
                : sampleCount > 0
                  ? `通畅 · ${fluencyScore}分`
                  : "通畅 · 待命";

    const statusLabelEn =
      isLocalOffline
        ? "Not Running · Local Offline"
        : circuitState === "unavailable"
          ? "Unavailable"
          : circuitState === "cooling"
            ? `Protected (${cooldownRemainingSec}s·auto-probe)`
            : circuitState === "flaky"
              ? `Flaky · ${fluencyScore}`
              : rec.lastProbe?.ok
                ? rec.lastProbe.standby
                  ? "Standby · 0W"
                  : `Healthy · ${fluencyScore} (${rec.lastProbe.latencyMs}ms)`
                : sampleCount > 0
                  ? `Healthy · ${fluencyScore}`
                  : "Healthy · Ready";

    return {
      mode,
      circuitState,
      fluencyScore,
      successCount: rec.successCount,
      failureCount: rec.failureCount,
      consecutiveFailures: rec.consecutiveFailures,
      successRate,
      avgTtftMs,
      avgLatencyMs,
      lastLatencyMs,
      cooldownUntil: cooling ? new Date(rec.cooldownUntilMs).toISOString() : null,
      cooldownRemainingSec,
      lastOkAt: rec.lastOkAtMs > 0 ? new Date(rec.lastOkAtMs).toISOString() : null,
      lastErrorAt: rec.lastErrorAtMs > 0 ? new Date(rec.lastErrorAtMs).toISOString() : null,
      lastErrorKind: rec.lastErrorKind,
      lastErrorMessage: rec.lastErrorMessage,
      lastProbe: rec.lastProbe ? { ...rec.lastProbe } : null,
      statusLabelZh,
      statusLabelEn,
    };
  }
}
