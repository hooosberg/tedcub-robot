import { spawn, type ChildProcess } from "node:child_process";
import type { VirtualRoom } from "@chat-sop/sop-kernel";

export interface SleepGuardProcessHandle {
  pid?: number;
  kill: (signal?: NodeJS.Signals | number) => boolean;
  on: (event: "exit" | "error", listener: (...args: unknown[]) => void) => unknown;
}

export type GlobalSleepGuardMode = "off" | "ac-only" | "always";

export interface SleepGuardDeps {
  listRooms: () => VirtualRoom[];
  listRunningTurnRoomIds: () => string[];
  listRunningInteractiveTurnRoomIds?: () => string[];
  isSquadGroupRunning: (groupRoomId: string) => boolean;
  hasAnyRunningWork?: () => boolean;
  hasRunningScheduledWork?: () => boolean;
  getGlobalMode?: () => GlobalSleepGuardMode;
  getGlobalIdleTimeoutMs?: () => number;
  now?: () => number;
  wakeCheckIntervalMs?: number;
  autoResetDelayMs?: number;
  onAutoResetRooms?: (roomIds: string[]) => void;
  platform?: NodeJS.Platform;
  parentPid?: number;
  spawnCaffeinate?: (args: string[]) => SleepGuardProcessHandle;
  logger?: Pick<Console, "log" | "warn">;
}

export interface SleepGuardSyncOptions {
  suppressAutoResetRoomIds?: Iterable<string>;
  cancelPendingResetRoomIds?: Iterable<string>;
}

export interface SleepGuardSnapshot {
  supported: boolean;
  active: boolean;
  activeRoomIds: string[];
  globalMode: GlobalSleepGuardMode;
  assertionFlag: "-i" | "-s" | null;
  pid: number | null;
  idleTimeoutMs: number;
  idleTimedOut: boolean;
  idleRemainingMs: number | null;
  lastActivityAt: number;
}

/**
 * Per-room macOS idle-sleep prevention manager (`caffeinate -i -w <pid>`).
 *
 * Design invariants:
 * - Only keeps Mac awake while at least one room with `preventSleep === true`
 *   has an active (unfinished) turn or squad pipeline run.
 * - Releases the assertion immediately when all qualifying rooms finish, are
 *   archived/deleted, or have their toggle switched off.
 * - Single-task auto-reset: once a guarded room finishes its active run (and is
 *   not immediately superseded or handed off), resets `preventSleep` back to
 *   `false` via `onAutoResetRooms` so the UI switch returns to OFF.
 * - Passes `-w <serverPid>` so macOS automatically cleans up `caffeinate` even
 *   on unexpected server termination (never strands the host Mac awake).
 */
export class SleepGuard {
  private readonly deps: SleepGuardDeps;
  private readonly platform: NodeJS.Platform;
  private readonly parentPid: number;
  private readonly autoResetDelayMs: number;
  private readonly now: () => number;
  private readonly pendingResetTimers = new Map<string, NodeJS.Timeout>();
  private idleExpirationTimer: NodeJS.Timeout | null = null;
  private child: SleepGuardProcessHandle | null = null;
  private currentFlag: "-i" | "-s" | null = null;
  private activeRoomIds: string[] = [];
  private lastActivityAt: number;
  private prevGlobalMode: GlobalSleepGuardMode = "off";
  private disposed = false;

  constructor(deps: SleepGuardDeps) {
    this.deps = deps;
    this.platform = deps.platform ?? process.platform;
    this.parentPid = deps.parentPid ?? process.pid;
    this.autoResetDelayMs = Math.max(0, deps.autoResetDelayMs ?? 0);
    this.now = deps.now ?? (() => Date.now());
    this.lastActivityAt = this.now();
  }

  get isSupported(): boolean {
    return this.platform === "darwin" || this.platform === "win32";
  }

  /**
   * Marks user/phone interaction so the global idle sleep countdown resets.
   * Safe to call on hot request paths; only spawns/stops `caffeinate` when state changes.
   */
  recordActivity(): SleepGuardSnapshot {
    if (!this.disposed) {
      this.lastActivityAt = this.now();
    }
    return this.sync();
  }

  private hasInteractiveWork(activeRoomIds: string[]): boolean {
    if (activeRoomIds.length > 0) return true;
    const interactiveTurns = this.deps.listRunningInteractiveTurnRoomIds
      ? this.deps.listRunningInteractiveTurnRoomIds()
      : this.deps.listRunningTurnRoomIds();
    if (interactiveTurns.length > 0) return true;
    if (this.deps.hasAnyRunningWork?.()) return true;
    return this.deps
      .listRooms()
      .some((r) => r.kind === "group" && !r.archived && this.deps.isSquadGroupRunning(r.id));
  }

  private hasScheduledWork(): boolean {
    return Boolean(this.deps.hasRunningScheduledWork?.());
  }

  private computeIdleState(anyWorkRunning: boolean): {
    globalMode: GlobalSleepGuardMode;
    idleTimeoutMs: number;
    idleTimedOut: boolean;
    idleRemainingMs: number | null;
  } {
    const globalMode: GlobalSleepGuardMode = this.disposed
      ? "off"
      : (this.deps.getGlobalMode?.() ?? "off");
    const idleTimeoutMs = Math.max(0, this.deps.getGlobalIdleTimeoutMs?.() ?? 0);
    if (globalMode === "off" || idleTimeoutMs <= 0) {
      return {
        globalMode,
        idleTimeoutMs,
        idleTimedOut: false,
        idleRemainingMs: null,
      };
    }
    if (anyWorkRunning) {
      return {
        globalMode,
        idleTimeoutMs,
        idleTimedOut: false,
        idleRemainingMs: idleTimeoutMs,
      };
    }
    const elapsed = Math.max(0, this.now() - this.lastActivityAt);
    const idleTimedOut = elapsed >= idleTimeoutMs;
    return {
      globalMode,
      idleTimeoutMs,
      idleTimedOut,
      idleRemainingMs: idleTimedOut ? 0 : Math.max(0, idleTimeoutMs - elapsed),
    };
  }

  computeActiveRoomIds(): string[] {
    if (this.disposed) return [];
    const rooms = this.deps.listRooms();
    const runningTurns = new Set(this.deps.listRunningTurnRoomIds());

    // Map any running sub-room back to its parent group room so a group with
    // `preventSleep: true` stays guarded while its delegated sub-rooms execute.
    const runningParentGroupIds = new Set<string>();
    for (const room of rooms) {
      if (room.parentGroupId && runningTurns.has(room.id)) {
        runningParentGroupIds.add(room.parentGroupId);
      }
    }

    const activeIds: string[] = [];
    for (const room of rooms) {
      if (!room.preventSleep || room.archived) continue;
      const hasRunningTurn = runningTurns.has(room.id);
      const hasRunningSquad =
        room.kind === "group" &&
        (this.deps.isSquadGroupRunning(room.id) || runningParentGroupIds.has(room.id));
      if (hasRunningTurn || hasRunningSquad) {
        activeIds.push(room.id);
      }
    }
    return activeIds;
  }

  sync(options?: SleepGuardSyncOptions): SleepGuardSnapshot {
    const prevActiveIds = this.activeRoomIds;
    const nextIds = this.computeActiveRoomIds();
    const nextSet = new Set(nextIds);
    this.activeRoomIds = nextIds;

    // Cancel pending auto-reset timers for rooms that are active again or explicitly touched.
    for (const activeId of nextIds) {
      this.cancelPendingReset(activeId);
    }
    if (options?.cancelPendingResetRoomIds) {
      for (const roomId of options.cancelPendingResetRoomIds) {
        this.cancelPendingReset(roomId);
      }
    }

    const nowMs = this.now();
    const currentGlobalMode: GlobalSleepGuardMode = this.disposed
      ? "off"
      : (this.deps.getGlobalMode?.() ?? "off");
    if (this.prevGlobalMode === "off" && currentGlobalMode !== "off") {
      this.lastActivityAt = nowMs;
    }
    this.prevGlobalMode = currentGlobalMode;

    const interactiveWorkRunning = !this.disposed && this.hasInteractiveWork(nextIds);
    const scheduledWorkRunning = !this.disposed && this.hasScheduledWork();
    const idleBeforeRefresh = this.computeIdleState(false);
    // Active user/chat work always refreshes the idle window.
    // An unattended scheduled task wakes the Mac only for the task duration if already timed out.
    if (interactiveWorkRunning || (scheduledWorkRunning && !idleBeforeRefresh.idleTimedOut)) {
      this.lastActivityAt = nowMs;
    }

    const idle = this.computeIdleState(interactiveWorkRunning);

    const desiredFlag: "-i" | "-s" | null = (() => {
      if (!this.isSupported || this.disposed) return null;
      if (nextIds.length > 0 || scheduledWorkRunning) return "-i";
      if (idle.idleTimedOut) return null;
      if (idle.globalMode === "always") return "-i";
      if (idle.globalMode === "ac-only") return "-s";
      return null;
    })();

    if (!desiredFlag) {
      if (this.child) {
        this.stopChild();
      }
    } else if (!this.child || this.currentFlag !== desiredFlag) {
      if (this.child) {
        this.stopChild();
      }
      this.startChild(desiredFlag);
    }

    this.syncIdleTimers(idle, interactiveWorkRunning);

    if (!this.disposed && this.deps.onAutoResetRooms) {
      const suppressSet = new Set(options?.suppressAutoResetRoomIds ?? []);
      const roomsById = new Map(this.deps.listRooms().map((r) => [r.id, r]));
      const endedToReset: string[] = [];
      for (const prevId of prevActiveIds) {
        if (nextSet.has(prevId) || suppressSet.has(prevId)) continue;
        const room = roomsById.get(prevId);
        if (!room || !room.preventSleep || room.archived) continue;
        endedToReset.push(prevId);
      }
      if (endedToReset.length > 0) {
        this.scheduleAutoReset(endedToReset);
      }
    }

    return this.buildSnapshot(idle);
  }

  getSnapshot(): SleepGuardSnapshot {
    const interactiveWorkRunning = !this.disposed && this.hasInteractiveWork(this.activeRoomIds);
    const idle = this.computeIdleState(interactiveWorkRunning);
    return this.buildSnapshot(idle);
  }

  private buildSnapshot(idle: {
    globalMode: GlobalSleepGuardMode;
    idleTimeoutMs: number;
    idleTimedOut: boolean;
    idleRemainingMs: number | null;
  }): SleepGuardSnapshot {
    return {
      supported: this.isSupported,
      active: Boolean(this.child && (this.activeRoomIds.length > 0 || this.currentFlag !== null)),
      activeRoomIds: [...this.activeRoomIds],
      globalMode: idle.globalMode,
      assertionFlag: this.child ? this.currentFlag : null,
      pid: typeof this.child?.pid === "number" ? this.child.pid : null,
      idleTimeoutMs: idle.idleTimeoutMs,
      idleTimedOut: idle.idleTimedOut,
      idleRemainingMs: idle.idleRemainingMs,
      lastActivityAt: this.lastActivityAt,
    };
  }

  private syncIdleTimers(
    idle: {
      globalMode: GlobalSleepGuardMode;
      idleTimeoutMs: number;
      idleTimedOut: boolean;
      idleRemainingMs: number | null;
    },
    anyWorkRunning: boolean,
  ): void {
    if (this.idleExpirationTimer) {
      clearTimeout(this.idleExpirationTimer);
      this.idleExpirationTimer = null;
    }

    const idleFeatureActive =
      this.isSupported && !this.disposed && idle.globalMode !== "off" && idle.idleTimeoutMs > 0;

    if (!idleFeatureActive) {
      return;
    }

    if (!anyWorkRunning && !idle.idleTimedOut && idle.idleRemainingMs !== null) {
      const waitMs = Math.min(2_147_483_647, Math.max(10, idle.idleRemainingMs + 25));
      this.idleExpirationTimer = setTimeout(() => {
        this.idleExpirationTimer = null;
        if (!this.disposed) {
          this.sync();
        }
      }, waitMs);
      this.idleExpirationTimer.unref?.();
    }
  }

  dispose(): void {
    const pendingIds = Array.from(this.pendingResetTimers.keys());
    for (const timer of this.pendingResetTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingResetTimers.clear();
    if (this.idleExpirationTimer) {
      clearTimeout(this.idleExpirationTimer);
      this.idleExpirationTimer = null;
    }
    if (pendingIds.length > 0 && this.deps.onAutoResetRooms) {
      const roomsById = new Map(this.deps.listRooms().map((r) => [r.id, r]));
      const toFlush = pendingIds.filter((id) => {
        const room = roomsById.get(id);
        return Boolean(room && room.preventSleep && !room.archived);
      });
      if (toFlush.length > 0) {
        this.deps.onAutoResetRooms(toFlush);
      }
    }
    this.disposed = true;
    this.activeRoomIds = [];
    this.stopChild();
  }

  private cancelPendingReset(roomId: string): void {
    const timer = this.pendingResetTimers.get(roomId);
    if (!timer) return;
    clearTimeout(timer);
    this.pendingResetTimers.delete(roomId);
  }

  private scheduleAutoReset(roomIds: string[]): void {
    if (this.autoResetDelayMs <= 0) {
      this.deps.onAutoResetRooms?.(roomIds);
      return;
    }
    for (const roomId of roomIds) {
      this.cancelPendingReset(roomId);
      const timer = setTimeout(() => {
        this.pendingResetTimers.delete(roomId);
        if (this.disposed) return;
        if (this.computeActiveRoomIds().includes(roomId)) return;
        const room = this.deps.listRooms().find((r) => r.id === roomId);
        if (!room || !room.preventSleep || room.archived) return;
        this.deps.onAutoResetRooms?.([roomId]);
      }, this.autoResetDelayMs);
      timer.unref?.();
      this.pendingResetTimers.set(roomId, timer);
    }
  }

  private startChild(flag: "-i" | "-s"): void {
    const args = [flag, "-w", String(this.parentPid)];
    try {
      let handle: SleepGuardProcessHandle;
      if (this.deps.spawnCaffeinate) {
        handle = this.deps.spawnCaffeinate(args);
      } else if (this.platform === "win32") {
        // Lightweight hidden PowerShell helper calling Win32 SetThreadExecutionState
        // (ES_CONTINUOUS | ES_SYSTEM_REQUIRED) while parentPid remains alive.
        const psScript = [
          "$sig='[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);';",
          "$t=Add-Type -MemberDefinition $sig -Name 'WinSleepGuard' -Namespace 'Tedcub' -PassThru;",
          "$t::SetThreadExecutionState(0x80000001) | Out-Null;",
          `while ($true) { try { Get-Process -Id ${this.parentPid} -ErrorAction Stop | Out-Null } catch { break }; Start-Sleep -Seconds 2 }`,
        ].join(" ");
        handle = spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript],
          {
            stdio: "ignore",
            detached: false,
            windowsHide: true,
          },
        ) as ChildProcess;
      } else {
        handle = spawn("caffeinate", args, {
          stdio: "ignore",
          detached: false,
        }) as ChildProcess;
      }

      this.child = handle;
      this.currentFlag = flag;
      handle.on("exit", () => {
        if (this.child === handle) {
          this.child = null;
          this.currentFlag = null;
        }
      });
      handle.on("error", (err) => {
        if (this.child === handle) {
          this.child = null;
          this.currentFlag = null;
        }
        this.deps.logger?.warn?.(
          `[SleepGuard] sleep-guard helper error: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    } catch (err) {
      this.child = null;
      this.currentFlag = null;
      this.deps.logger?.warn?.(
        `[SleepGuard] failed to spawn sleep-guard helper: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private stopChild(): void {
    const current = this.child;
    this.child = null;
    this.currentFlag = null;
    if (!current) return;
    try {
      current.kill("SIGTERM");
    } catch {
      // ignore already-exited child
    }
  }
}
