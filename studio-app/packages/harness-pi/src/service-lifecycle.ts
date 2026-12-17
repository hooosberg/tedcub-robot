import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ManagedServiceId = "ninerouter" | "zengate" | "ollama";

export interface ManagedServiceStopResult {
  stopped: boolean;
  action: "stopped_managed" | "already_stopped" | "external_kept";
  pid?: number;
}

interface PersistedPidRecord {
  pid: number;
  port?: number;
  startedAt: string;
}

const memoryPids = new Map<ManagedServiceId, number>();

function getManagedPidDir(): string {
  const base = process.env.TEDCUB_DATA_DIR?.trim()
    ? path.resolve(process.env.TEDCUB_DATA_DIR.trim())
    : path.join(os.homedir(), ".tedcub");
  return path.join(base, "managed-services");
}

function getPidFilePath(service: ManagedServiceId): string {
  return path.join(getManagedPidDir(), `${service}.pid.json`);
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means the process exists even though we don't own it
    return code === "EPERM";
  }
}

export function recordManagedServicePid(
  service: ManagedServiceId,
  pid: number | undefined,
  port?: number,
): void {
  if (!pid || !Number.isInteger(pid) || pid <= 1) return;
  memoryPids.set(service, pid);
  try {
    const dir = getManagedPidDir();
    fs.mkdirSync(dir, { recursive: true });
    const record: PersistedPidRecord = {
      pid,
      ...(port ? { port } : {}),
      startedAt: new Date().toISOString(),
    };
    fs.writeFileSync(getPidFilePath(service), JSON.stringify(record, null, 2), "utf8");
  } catch {
    // non-fatal
  }
}

export function clearManagedServicePid(service: ManagedServiceId): void {
  memoryPids.delete(service);
  try {
    const fp = getPidFilePath(service);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch {
    // ignore
  }
}

export function getManagedServicePid(service: ManagedServiceId): number | null {
  const mem = memoryPids.get(service);
  if (mem && isProcessAlive(mem)) {
    return mem;
  }
  if (mem) {
    memoryPids.delete(service);
  }

  try {
    const fp = getPidFilePath(service);
    if (!fs.existsSync(fp)) return null;
    const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as Partial<PersistedPidRecord>;
    const pid = Number(raw.pid);
    if (Number.isInteger(pid) && pid > 1 && isProcessAlive(pid)) {
      memoryPids.set(service, pid);
      return pid;
    }
    fs.unlinkSync(fp);
  } catch {
    // ignore corrupt/stale pid file
  }
  return null;
}

export function isManagedServiceRunning(service: ManagedServiceId): boolean {
  return getManagedServicePid(service) !== null;
}

function sendSignalToManagedProcess(pid: number, signal: NodeJS.Signals, sync = false): void {
  if (process.platform === "win32") {
    const args = signal === "SIGKILL" || sync ? ["/PID", String(pid), "/T", "/F"] : ["/PID", String(pid), "/T"];
    try {
      if (sync) {
        execFileSync("taskkill", args, { windowsHide: true, timeout: 3_000, stdio: "ignore" });
      } else {
        execFile("taskkill", args, { windowsHide: true, timeout: 5_000 }, () => {});
      }
      return;
    } catch {
      // Fall through to direct kill
    }
  }
  if (process.platform !== "win32") {
    try {
      // Child was spawned with `detached: true`, so `-pid` cleanly stops the whole process group
      process.kill(-pid, signal);
      return;
    } catch {
      // Fallback to direct PID if PGID is no longer leader
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Process may already have exited
  }
}

/**
 * Safely stops a resident background service if (and only if) it was spawned and managed by Tedcub.
 * External user-started daemons (e.g. Ollama.app started before Tedcub) are never forcefully killed.
 */
export async function stopManagedService(
  service: ManagedServiceId,
  isAliveFn: () => Promise<boolean>,
): Promise<ManagedServiceStopResult> {
  const aliveBefore = await isAliveFn().catch(() => false);
  if (!aliveBefore) {
    clearManagedServicePid(service);
    return { stopped: true, action: "already_stopped" };
  }

  const pid = getManagedServicePid(service);
  if (!pid) {
    return { stopped: false, action: "external_kept" };
  }

  sendSignalToManagedProcess(pid, "SIGTERM");
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    const stillAlive = await isAliveFn().catch(() => false);
    if (!stillAlive && !isProcessAlive(pid)) {
      clearManagedServicePid(service);
      return { stopped: true, action: "stopped_managed", pid };
    }
  }

  // Escalate to SIGKILL if graceful shutdown timed out
  sendSignalToManagedProcess(pid, "SIGKILL");
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 150));
    const stillAlive = await isAliveFn().catch(() => false);
    if (!stillAlive) {
      clearManagedServicePid(service);
      return { stopped: true, action: "stopped_managed", pid };
    }
  }

  clearManagedServicePid(service);
  const stillAlive = await isAliveFn().catch(() => false);
  if (!stillAlive) {
    return { stopped: true, action: "stopped_managed", pid };
  }
  return { stopped: false, action: "external_kept", pid };
}

/**
 * Synchronously sends SIGTERM to all Tedcub-managed resident services on server shutdown
 * so lazy-started daemons (like `ollama serve`) never remain orphaned burning power.
 */
export function stopAllManagedServicesSync(
  services: ManagedServiceId[] = ["ollama", "ninerouter", "zengate"],
): ManagedServiceId[] {
  const stoppedIds: ManagedServiceId[] = [];
  for (const service of services) {
    const pid = getManagedServicePid(service);
    if (!pid) continue;
    sendSignalToManagedProcess(pid, "SIGTERM", true);
    clearManagedServicePid(service);
    stoppedIds.push(service);
  }
  return stoppedIds;
}
