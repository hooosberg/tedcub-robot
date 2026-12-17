import { api } from "../api";
import { shellBridge } from "../shell-bridge";

export interface DevReloadResult {
  ok: boolean;
  restarted?: boolean;
  busy?: boolean;
  error?: string;
}

/**
 * Reloads the app cleanly in dev mode:
 * - On an updated native shell (`TedcubNativeShell.reloadApp`), delegates to the shell's
 *   stale-core check + idle restart + cache-bypassing reload.
 * - Otherwise checks `/api/health` for `backendStale`; if stale and idle, asks the supervised
 *   core to prebuild and exit 75 so the host respawns it, waits for health, then reloads.
 */
export async function triggerDevReload(): Promise<DevReloadResult> {
  if (typeof window !== "undefined" && window.TedcubNativeShell?.reloadApp) {
    const ok = await shellBridge.reloadApp?.();
    return { ok: Boolean(ok) };
  }
  try {
    const health = await api.health();
    if (health.runtime?.isDevMode && health.runtime?.backendStale) {
      const res = await api.devReloadCore();
      if (!res.ok) {
        return { ok: false, busy: res.busy, error: res.error };
      }
      if (res.restarting) {
        const deadline = Date.now() + 14_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 400));
          try {
            const next = await api.health();
            if (next.ok) {
              window.location.reload();
              return { ok: true, restarted: true };
            }
          } catch {
            // Core is still restarting
          }
        }
      }
    }
  } catch {
    // Fall through to standard page reload
  }
  window.location.reload();
  return { ok: true };
}
