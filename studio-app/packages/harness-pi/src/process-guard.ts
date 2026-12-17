import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Returns true when a command/binary on Windows is a `.cmd`/`.bat` batch shim
 * (which Node.js 20.12+/22+/24+ refuses to `spawn`/`execFile` directly with `EINVAL`).
 */
export function needsWindowsShell(binPath: string): boolean {
  if (process.platform !== "win32") return false;
  return /\.(?:cmd|bat)$/i.test(binPath.trim());
}

export interface ResolvedPlatformSpawn {
  command: string;
  args: string[];
  shell: boolean;
  windowsVerbatimArguments?: boolean;
}

/**
 * Extracts the target JS entrypoint from a standard npm-generated `.cmd` shim
 * (e.g. `"%dp0%\node_modules\...\cli.js"`) so Node can execute it directly
 * without `cmd.exe` argument splitting, newline truncation, or metacharacter injection.
 */
export function resolveNpmCmdShimScript(binPath: string): string | null {
  try {
    const stat = fs.statSync(binPath);
    if (!stat.isFile() || stat.size > 16_384) return null;
    const raw = fs.readFileSync(binPath, "utf8");
    const shimDir = path.dirname(binPath);
    const re = /"%(?:~dp0|dp0%)[\\/]([^"\r\n]+?\.(?:mjs|cjs|js))"/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(raw)) !== null) {
      const rel = match[1].replace(/\\/g, path.sep);
      const candidate = path.resolve(shimDir, rel);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
  } catch {
    // Fall through to cmd.exe quoting fallback
  }
  return null;
}

function escapeWindowsCmdArg(arg: string): string {
  const singleLine = arg.replace(/\r?\n+/g, " ");
  let quoted = singleLine;
  if (singleLine === "" || /[\s"]/.test(singleLine)) {
    quoted = `"${singleLine.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
  }
  return quoted.replace(/([()!^"<>&|%])/g, "^$1");
}

/**
 * Resolves a cross-platform command + args for `spawn`/`execFile`:
 * - POSIX & Windows `.exe`/`.com`: executes directly (`shell: false`).
 * - Windows npm `.cmd` shim: bypasses `cmd.exe` by invoking `process.execPath` on the underlying `.js`/`.mjs`/`.cjs` script.
 * - Windows custom `.cmd`/`.bat`: wraps via `cmd.exe /d /s /c` with `windowsVerbatimArguments: true` and strict metacharacter escaping.
 */
export function resolvePlatformSpawn(
  binPath: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): ResolvedPlatformSpawn {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(binPath.trim())) {
    return { command: binPath, args, shell: false };
  }

  const shimScript = resolveNpmCmdShimScript(binPath);
  if (shimScript) {
    return {
      command: process.execPath,
      args: [shimScript, ...args],
      shell: false,
    };
  }

  const safeBin = `"${binPath.replace(/"/g, "")}"`;
  const cmdLine = [safeBin, ...args.map(escapeWindowsCmdArg)].join(" ");
  return {
    command: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${cmdLine}"`],
    shell: false,
    windowsVerbatimArguments: true,
  };
}

export type TrackedExecutionKind = "acp-daemon" | "acp-turn" | "cli-child" | "pi-turn";

export interface TrackedExecutionInput {
  roomId: string;
  kind: TrackedExecutionKind;
  pid?: number;
  pgid?: number;
  sessionId?: string;
  startedAt?: number;
  detail?: string;
  /**
   * Callback invoked when the room is deleted/cleared/hidden or reaped by the whitelist guard.
   * Must be idempotent and never throw.
   */
  terminate: (reason: string, force?: boolean) => void;
}

export interface TrackedExecutionRecord {
  id: string;
  roomId: string;
  kind: TrackedExecutionKind;
  pid?: number;
  pgid?: number;
  sessionId?: string;
  startedAt: number;
  detail?: string;
}

export interface WhitelistRoomEntry {
  clearedTs?: number;
}

export interface ProcessReaperEvent {
  timestamp: string;
  reason: string;
  roomId: string;
  executionId: string;
  kind: TrackedExecutionKind;
  pid?: number;
  force: boolean;
}

export interface TerminateRoomResult {
  roomId: string;
  reason: string;
  terminatedCount: number;
  killedPids: number[];
}

export interface ReconcileWhitelistResult {
  reason: string;
  checkedCount: number;
  reapedCount: number;
  reapedRoomIds: string[];
  reapedExecutionIds: string[];
  killedPids: number[];
}

export interface ProcessGuardSnapshot {
  activeCount: number;
  activeExecutions: TrackedExecutionRecord[];
  activePids: number[];
  totalReapedCount: number;
  recentReaperEvents: ProcessReaperEvent[];
}

interface InternalTrackedExecution extends TrackedExecutionRecord {
  terminate: (reason: string, force?: boolean) => void;
  terminated: boolean;
}

/**
 * Checks whether an OS PID (or negative PGID on POSIX) still exists.
 */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means process exists but owned by another user; ESRCH means gone.
    return code === "EPERM";
  }
}

/**
 * Safely sends a signal to a Tedcub-owned child process group (on POSIX when spawned
 * with `detached: true`) with fallback to the single PID.
 * NEVER scans or signals unrelated host processes.
 */
function signalProcessTree(pid: number, signal: NodeJS.Signals, useProcessGroup: boolean): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform === "win32") {
    const force = signal === "SIGKILL";
    try {
      const args = force ? ["/PID", String(pid), "/T", "/F"] : ["/PID", String(pid), "/T"];
      execFile("taskkill", args, { windowsHide: true, timeout: 5_000 }, () => {});
      return true;
    } catch {
      try {
        process.kill(pid, signal);
        return true;
      } catch {
        return false;
      }
    }
  }
  let sent = false;
  if (useProcessGroup) {
    try {
      process.kill(-pid, signal);
      sent = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ESRCH") {
        // Fallback to direct PID below
      }
    }
  }
  try {
    process.kill(pid, signal);
    sent = true;
  } catch {
    // Already exited or killed via group
  }
  return sent;
}

/**
 * Terminates a Tedcub-owned child process and its entire POSIX process group with
 * `SIGTERM` followed by guaranteed `SIGKILL` escalation if it does not exit within `graceMs`.
 */
export function killProcessTree(
  pid: number | undefined,
  options?: { graceMs?: number; detached?: boolean },
): { signaled: boolean; cancelEscalation: () => void } {
  if (!pid || !Number.isInteger(pid) || pid <= 0) {
    return { signaled: false, cancelEscalation: () => {} };
  }
  const useProcessGroup = options?.detached !== false && process.platform !== "win32";
  const graceMs = Math.max(0, options?.graceMs ?? 1_500);

  if (graceMs === 0) {
    const signaled = signalProcessTree(pid, "SIGKILL", useProcessGroup);
    return { signaled, cancelEscalation: () => {} };
  }

  const signaled = signalProcessTree(pid, "SIGTERM", useProcessGroup);
  const timer = setTimeout(() => {
    signalProcessTree(pid, "SIGKILL", useProcessGroup);
  }, graceMs);
  timer.unref();

  return {
    signaled,
    cancelEscalation: () => {
      clearTimeout(timer);
    },
  };
}

/**
 * Best-effort synchronous process-group termination for `process.on("exit")` hooks.
 */
export function killProcessTreeSync(pid: number | undefined, detached = true): void {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 3_000,
        stdio: "ignore",
      });
      return;
    } catch {
      // Fallback below
    }
  }
  const useProcessGroup = detached && process.platform !== "win32";
  signalProcessTree(pid, "SIGTERM", useProcessGroup);
  signalProcessTree(pid, "SIGKILL", useProcessGroup);
}

export interface RunawaySearchProcessInfo {
  pid: number;
  comm: string;
  cpuPercent: number;
  cpuSeconds: number;
}

export interface ProcessTreeActivity {
  rootAlive: boolean;
  descendantCount: number;
  descendantNames: string[];
  totalCpuPercent: number;
  totalCpuSeconds: number;
  runawaySearchProcesses: RunawaySearchProcessInfo[];
}

export interface ProbeProcessTreeOptions {
  /** Threshold of accumulated CPU seconds before a descendant `grep`/`find` is flagged as runaway. Default 75s. */
  runawaySearchCpuSeconds?: number;
}

function parsePsCpuTimeSeconds(raw: string): number {
  const s = raw.trim();
  if (!s) return 0;
  let days = 0;
  let rest = s;
  const dashIdx = s.indexOf("-");
  if (dashIdx > 0) {
    days = Number(s.slice(0, dashIdx)) || 0;
    rest = s.slice(dashIdx + 1);
  }
  const parts = rest.split(":");
  if (parts.length === 2) {
    const mins = Number(parts[0]) || 0;
    const secs = Number(parts[1]) || 0;
    return days * 86400 + mins * 60 + secs;
  }
  if (parts.length === 3) {
    const hrs = Number(parts[0]) || 0;
    const mins = Number(parts[1]) || 0;
    const secs = Number(parts[2]) || 0;
    return days * 86400 + hrs * 3600 + mins * 60 + secs;
  }
  return Number(rest) || 0;
}

const WRAPPER_SHELL_NAMES = new Set(["sh", "zsh", "bash", "dash", "fish", "env", "timeout"]);
const RUNAWAY_SEARCH_NAMES = new Set(["grep", "egrep", "fgrep", "find"]);

/**
 * Lightweight, non-blocking OS process-tree activity probe for a Tedcub-owned daemon PID.
 * Used by the long-running tool watchdog to verify whether local commands (e.g. video renders,
 * builds, ffmpeg, Playwright/Chrome) are actively working under `rootPid` instead of falsely
 * aborting them as an idle LLM stall, and to catch orphaned CPU-burning `grep`/`find` sweeps.
 */
export async function probeProcessTreeActivity(
  rootPid: number | undefined | null,
  options?: ProbeProcessTreeOptions,
): Promise<ProcessTreeActivity> {
  const runawayCpuThreshold = Math.max(0, options?.runawaySearchCpuSeconds ?? 75);
  if (!rootPid || !Number.isInteger(rootPid) || rootPid <= 0) {
    return {
      rootAlive: false,
      descendantCount: 0,
      descendantNames: [],
      totalCpuPercent: 0,
      totalCpuSeconds: 0,
      runawaySearchProcesses: [],
    };
  }
  const rootAlive = isPidAlive(rootPid);
  if (!rootAlive || process.platform === "win32") {
    return {
      rootAlive,
      descendantCount: 0,
      descendantNames: [],
      totalCpuPercent: 0,
      totalCpuSeconds: 0,
      runawaySearchProcesses: [],
    };
  }

  return await new Promise<ProcessTreeActivity>((resolve) => {
    execFile(
      "ps",
      ["-eo", "pid=,ppid=,pgid=,pcpu=,time=,comm="],
      { timeout: 2_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve({
            rootAlive,
            descendantCount: 0,
            descendantNames: [],
            totalCpuPercent: 0,
            totalCpuSeconds: 0,
            runawaySearchProcesses: [],
          });
          return;
        }
        type Row = {
          pid: number;
          ppid: number;
          pgid: number;
          pcpu: number;
          cpuSec: number;
          comm: string;
        };
        const rows: Row[] = [];
        const byPpid = new Map<number, Row[]>();
        let rootRow: Row | null = null;
        for (const rawLine of stdout.split("\n")) {
          const line = rawLine.trim();
          if (!line) continue;
          const match = /^(\d+)\s+(\d+)\s+(\d+)\s+([0-9.]+)\s+([0-9:.-]+)\s+(.+)$/.exec(line);
          if (!match) continue;
          const row: Row = {
            pid: Number(match[1]),
            ppid: Number(match[2]),
            pgid: Number(match[3]),
            pcpu: Number(match[4]) || 0,
            cpuSec: parsePsCpuTimeSeconds(match[5]),
            comm: path.basename(match[6].trim()),
          };
          rows.push(row);
          if (row.pid === rootPid) rootRow = row;
          const children = byPpid.get(row.ppid);
          if (children) children.push(row);
          else byPpid.set(row.ppid, [row]);
        }

        const matchedPids = new Set<number>([rootPid]);
        const queue: number[] = [rootPid];
        while (queue.length > 0) {
          const cur = queue.shift()!;
          const kids = byPpid.get(cur);
          if (!kids) continue;
          for (const kid of kids) {
            if (!matchedPids.has(kid.pid)) {
              matchedPids.add(kid.pid);
              queue.push(kid.pid);
            }
          }
        }

        // Also include any process sharing the detached daemon's process group (PGID === rootPid)
        for (const r of rows) {
          if (r.pgid === rootPid && !matchedPids.has(r.pid)) {
            matchedPids.add(r.pid);
          }
        }

        let descendantCount = 0;
        let totalCpuPercent = rootRow ? rootRow.pcpu : 0;
        let totalCpuSeconds = rootRow ? rootRow.cpuSec : 0;
        const primaryNames: string[] = [];
        const fallbackNames: string[] = [];
        const runawaySearchProcesses: RunawaySearchProcessInfo[] = [];

        for (const r of rows) {
          if (r.pid === rootPid || !matchedPids.has(r.pid)) continue;
          const cleanName = r.comm.replace(/^-/, "").trim();
          const lowerName = cleanName.toLowerCase();
          if (RUNAWAY_SEARCH_NAMES.has(lowerName) && r.cpuSec >= runawayCpuThreshold) {
            runawaySearchProcesses.push({
              pid: r.pid,
              comm: cleanName,
              cpuPercent: r.pcpu,
              cpuSeconds: r.cpuSec,
            });
            // Do NOT count a runaway recursive grep/find toward healthy forward work
            continue;
          }
          descendantCount += 1;
          totalCpuPercent += r.pcpu;
          totalCpuSeconds += r.cpuSec;
          if (!cleanName) continue;
          if (WRAPPER_SHELL_NAMES.has(lowerName)) {
            if (!fallbackNames.includes(cleanName)) fallbackNames.push(cleanName);
          } else if (!primaryNames.includes(cleanName)) {
            primaryNames.push(cleanName);
          }
        }

        const descendantNames = (primaryNames.length > 0 ? primaryNames : fallbackNames).slice(0, 3);
        resolve({
          rootAlive: true,
          descendantCount,
          descendantNames,
          totalCpuPercent: Math.round(totalCpuPercent * 10) / 10,
          totalCpuSeconds: Math.round(totalCpuSeconds * 100) / 100,
          runawaySearchProcesses,
        });
      },
    );
  });
}

/**
 * Finds and terminates runaway or orphaned `grep`/`find` child processes clinging to a Tedcub
 * daemon PID without killing the parent daemon or any detached (`detach.mjs`) background jobs.
 */
export async function reapRunawaySearchDescendants(
  rootPid: number | undefined | null,
  options?: { minCpuSeconds?: number; killAllSearch?: boolean },
): Promise<RunawaySearchProcessInfo[]> {
  const minCpuSeconds = options?.killAllSearch ? 0 : Math.max(0, options?.minCpuSeconds ?? 75);
  const act = await probeProcessTreeActivity(rootPid, {
    runawaySearchCpuSeconds: minCpuSeconds,
  });
  for (const proc of act.runawaySearchProcesses) {
    killProcessTree(proc.pid, { graceMs: 200, detached: false });
  }
  return act.runawaySearchProcesses;
}

/**
 * Central whitelist-driven execution & subprocess guardian for Tedcub.
 *
 * Security & Reliability Model:
 * 1. Every Tedcub-owned active turn, ACP daemon, and CLI subprocess registers here with its `roomId`.
 * 2. Visible, non-deleted, non-archived rooms form the authoritative WHITELIST.
 * 3. Whenever a room is deleted, cleared, hidden, dissolved, or unfollowed — OR during periodic
 *    safeguard sweeps — any registered execution whose `roomId` is outside the whitelist (or
 *    started prior to `room.clearedTs`) is immediately signaled and force-killed.
 * 4. Strictly scoped to Tedcub-registered executions and their own process groups; never touches
 *    unrelated host processes.
 */
export class RoomExecutionGuard {
  private readonly executions = new Map<string, InternalTrackedExecution>();
  private readonly reaperEvents: ProcessReaperEvent[] = [];
  private readonly presenceListeners = new Set<(activeCount: number) => void>();
  private totalReapedCount = 0;
  private exitHookRegistered = false;

  onActiveCountChange(listener: (activeCount: number) => void): () => void {
    this.presenceListeners.add(listener);
    return () => {
      this.presenceListeners.delete(listener);
    };
  }

  getActiveCount(): number {
    return this.executions.size;
  }

  private notifyActiveCountChange(): void {
    const count = this.executions.size;
    for (const listener of Array.from(this.presenceListeners)) {
      try {
        listener(count);
      } catch {
        this.presenceListeners.delete(listener);
      }
    }
  }

  private ensureExitHook(): void {
    if (this.exitHookRegistered) return;
    this.exitHookRegistered = true;
    process.once("exit", () => {
      for (const entry of Array.from(this.executions.values())) {
        if (entry.pid) {
          killProcessTreeSync(entry.pid, Boolean(entry.pgid));
        }
      }
    });
  }

  private recordReaperEvent(
    entry: InternalTrackedExecution,
    reason: string,
    force: boolean,
  ): void {
    this.totalReapedCount += 1;
    this.reaperEvents.push({
      timestamp: new Date().toISOString(),
      reason,
      roomId: entry.roomId,
      executionId: entry.id,
      kind: entry.kind,
      pid: entry.pid,
      force,
    });
    if (this.reaperEvents.length > 100) {
      this.reaperEvents.splice(0, this.reaperEvents.length - 100);
    }
  }

  register(input: TrackedExecutionInput): {
    id: string;
    update: (patch: Partial<Pick<TrackedExecutionRecord, "pid" | "pgid" | "sessionId" | "detail">>) => void;
    unregister: () => void;
  } {
    this.ensureExitHook();
    const id = `exec_${crypto.randomBytes(4).toString("hex")}`;
    const entry: InternalTrackedExecution = {
      id,
      roomId: input.roomId,
      kind: input.kind,
      pid: input.pid,
      pgid: input.pgid,
      sessionId: input.sessionId,
      startedAt: input.startedAt ?? Date.now(),
      detail: input.detail,
      terminate: input.terminate,
      terminated: false,
    };
    this.executions.set(id, entry);
    this.notifyActiveCountChange();

    return {
      id,
      update: (patch) => {
        const current = this.executions.get(id);
        if (!current) return;
        if (patch.pid !== undefined) current.pid = patch.pid;
        if (patch.pgid !== undefined) current.pgid = patch.pgid;
        if (patch.sessionId !== undefined) current.sessionId = patch.sessionId;
        if (patch.detail !== undefined) current.detail = patch.detail;
      },
      unregister: () => {
        if (this.executions.delete(id)) {
          this.notifyActiveCountChange();
        }
      },
    };
  }

  private terminateEntry(entry: InternalTrackedExecution, reason: string, force: boolean): boolean {
    if (entry.terminated) return false;
    entry.terminated = true;
    this.executions.delete(entry.id);
    this.notifyActiveCountChange();
    this.recordReaperEvent(entry, reason, force);
    try {
      entry.terminate(reason, force);
    } catch {
      // Never allow a single cleanup hook to break termination of other resources
    }
    if (force && entry.pid) {
      killProcessTree(entry.pid, { graceMs: 250, detached: Boolean(entry.pgid) });
    }
    return true;
  }

  terminateRoom(
    roomId: string,
    reason = "room_terminated",
    options?: { force?: boolean; startedBeforeTs?: number },
  ): TerminateRoomResult {
    const force = Boolean(options?.force);
    const startedBeforeTs = options?.startedBeforeTs;
    let terminatedCount = 0;
    const killedPids: number[] = [];

    for (const entry of Array.from(this.executions.values())) {
      if (entry.roomId !== roomId) continue;
      if (typeof startedBeforeTs === "number" && entry.startedAt >= startedBeforeTs) {
        continue;
      }
      const pid = entry.pid;
      if (this.terminateEntry(entry, reason, force)) {
        terminatedCount += 1;
        if (pid) killedPids.push(pid);
      }
    }

    return { roomId, reason, terminatedCount, killedPids };
  }

  reconcileWhitelist(
    whitelist: Map<string, WhitelistRoomEntry>,
    reason = "whitelist_reconcile",
  ): ReconcileWhitelistResult {
    const snapshot = Array.from(this.executions.values());
    const reapedRoomSet = new Set<string>();
    const reapedExecutionIds: string[] = [];
    const killedPids: number[] = [];

    for (const entry of snapshot) {
      const allowed = whitelist.get(entry.roomId);
      let killReason: string | null = null;
      if (!allowed) {
        killReason = `${reason}:room_not_in_whitelist`;
      } else if (
        typeof allowed.clearedTs === "number" &&
        Number.isFinite(allowed.clearedTs) &&
        entry.startedAt < allowed.clearedTs
      ) {
        killReason = `${reason}:room_cleared_before_execution`;
      }

      if (!killReason) continue;
      const pid = entry.pid;
      if (this.terminateEntry(entry, killReason, true)) {
        reapedRoomSet.add(entry.roomId);
        reapedExecutionIds.push(entry.id);
        if (pid) killedPids.push(pid);
      }
    }

    return {
      reason,
      checkedCount: snapshot.length,
      reapedCount: reapedExecutionIds.length,
      reapedRoomIds: Array.from(reapedRoomSet),
      reapedExecutionIds,
      killedPids,
    };
  }

  terminateAll(reason = "server_shutdown", force = true): {
    terminatedCount: number;
    killedPids: number[];
  } {
    let terminatedCount = 0;
    const killedPids: number[] = [];
    for (const entry of Array.from(this.executions.values())) {
      const pid = entry.pid;
      if (this.terminateEntry(entry, reason, force)) {
        terminatedCount += 1;
        if (pid) killedPids.push(pid);
      }
    }
    return { terminatedCount, killedPids };
  }

  startPeriodicReconciler(
    getWhitelist: () => Map<string, WhitelistRoomEntry>,
    intervalMs = 5_000,
    onReaped?: (res: ReconcileWhitelistResult) => void,
  ): () => void {
    const safeInterval = Math.max(250, intervalMs);
    const timer = setInterval(() => {
      try {
        const res = this.reconcileWhitelist(getWhitelist(), "periodic_whitelist_reaper");
        if (res.reapedCount > 0) {
          onReaped?.(res);
        }
      } catch {
        // Reconciler must never crash the host process
      }
    }, safeInterval);
    timer.unref();
    return () => {
      clearInterval(timer);
    };
  }

  listRoomExecutions(roomId: string): TrackedExecutionRecord[] {
    const out: TrackedExecutionRecord[] = [];
    for (const entry of this.executions.values()) {
      if (entry.roomId !== roomId) continue;
      out.push({
        id: entry.id,
        roomId: entry.roomId,
        kind: entry.kind,
        pid: entry.pid,
        pgid: entry.pgid,
        sessionId: entry.sessionId,
        startedAt: entry.startedAt,
        detail: entry.detail,
      });
    }
    return out;
  }

  getSnapshot(): ProcessGuardSnapshot {
    const activeExecutions: TrackedExecutionRecord[] = [];
    const pidSet = new Set<number>();
    for (const entry of this.executions.values()) {
      activeExecutions.push({
        id: entry.id,
        roomId: entry.roomId,
        kind: entry.kind,
        pid: entry.pid,
        pgid: entry.pgid,
        sessionId: entry.sessionId,
        startedAt: entry.startedAt,
        detail: entry.detail,
      });
      if (entry.pid) pidSet.add(entry.pid);
    }
    return {
      activeCount: activeExecutions.length,
      activeExecutions,
      activePids: Array.from(pidSet),
      totalReapedCount: this.totalReapedCount,
      recentReaperEvents: this.reaperEvents.slice(-30).reverse(),
    };
  }
}

export const processGuard = new RoomExecutionGuard();
