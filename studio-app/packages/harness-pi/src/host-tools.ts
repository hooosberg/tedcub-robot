import type { SopKernel } from "@chat-sop/sop-kernel";

/**
 * Tedcub Host Tool Registry — single source of truth for tools whose capability lives in the
 * Tedcub HOST (server/runtime), not in any particular model.
 *
 * Why: Tedcub is a black box that can drive any brain (external agents like agy/claude/codex via
 * the local MCP bridge, or model APIs via the in-process pi runtime). Host capabilities used to be
 * hand-written twice (mcp-bridge.ts + tools.ts) and new ones silently landed on only one channel
 * (e.g. `tedcub_restart_core` existed for agy but not for direct model APIs). Every host tool is now
 * declared ONCE here; both adapters enumerate this list automatically.
 *
 * Contract: a spec only describes + executes. Channel adapters own transport (JSON-RPC vs AgentTool).
 */

export type CoreRestartTarget = "auto" | "node" | "sim" | "web" | "all";

export interface CoreRestartRequestOptions {
  target?: CoreRestartTarget;
  reason?: string;
}

export interface RuntimeHost {
  /** Pre-build changed bundles / run sim pytest gate (refuse on errors) and safely restart under supervisor. */
  requestRestartWhenIdle(
    requestedByRoomId?: string,
    options?: CoreRestartRequestOptions,
  ): Promise<{ ok: boolean; text: string }>;
}

export interface HostToolContext {
  kernel: SopKernel;
  roomId?: string;
  personaId?: string;
  runtimeHost?: RuntimeHost | null;
}

export interface HostToolResult {
  ok: boolean;
  text: string;
}

export interface HostToolSpec {
  name: string;
  /** Short Chinese label for timelines / capability panels. */
  label: string;
  description: string;
  /** Plain JSON Schema (shared verbatim by MCP `inputSchema` and pi `Type.Unsafe`). */
  inputSchema: Record<string, unknown>;
  /** Lowest pi tool profile that should carry this tool ("chat" < "work" < "full"). */
  minProfile: "chat" | "work" | "full";
  /** Hidden (zero tokens) when false. */
  isAvailable(ctx: HostToolContext): boolean;
  /** Message returned when a caller invokes the tool while unavailable. */
  unavailableText: string;
  execute(ctx: HostToolContext, args: Record<string, unknown>): Promise<HostToolResult>;
}

const restartCoreTool: HostToolSpec = {
  name: "tedcub_restart_core",
  label: "安全升级重启（双引擎守护）",
  description:
    "Safely apply self-iteration edits to Tedcub Robot under the dual-engine supervisor. Supports target='auto' (default: detects changed web/node/Python sim files), 'sim' (runs pytest gate and hot-restarts MuJoCo 8792 without dropping chat), 'web' (rebuilds web-chat), 'node' (pre-builds server.mjs with rollback backup and exits 75 once idle), or 'all'. Refuses on build/test errors so the studio can never be bricked. Never kill or relaunch Tedcub Robot yourself.",
  inputSchema: {
    type: "object",
    properties: {
      target: {
        type: "string",
        enum: ["auto", "node", "sim", "web", "all"],
        description:
          "Which component(s) to verify, build, and restart. Defaults to 'auto' (auto-detects changed web/node/sim sources).",
      },
      reason: { type: "string", description: "One-line reason, e.g. which fix or version needs to go live" },
    },
  },
  minProfile: "work",
  isAvailable: (ctx) => Boolean(ctx.runtimeHost),
  unavailableText:
    "当前核心未由 Tedcub Robot 守护器托管启动，无法自动重启；请通过「launch_workbench.command」以守护模式启动。",
  execute: async (ctx, args) => {
    const rawTarget = typeof args?.target === "string" ? args.target.trim().toLowerCase() : "";
    const target = (["auto", "node", "sim", "web", "all"].includes(rawTarget)
      ? rawTarget
      : undefined) as CoreRestartTarget | undefined;
    const reason = typeof args?.reason === "string" && args.reason.trim() ? args.reason.trim() : undefined;
    return ctx.runtimeHost!.requestRestartWhenIdle(
      ctx.roomId,
      target || reason ? { target, reason } : undefined,
    );
  },
};

export const HOST_TOOLS: readonly HostToolSpec[] = [restartCoreTool];

const PROFILE_RANK = { chat: 0, work: 1, full: 2 } as const;

export function listHostTools(ctx: HostToolContext, profile: "chat" | "work" | "full" = "full"): HostToolSpec[] {
  return HOST_TOOLS.filter(
    (t) => PROFILE_RANK[t.minProfile] <= PROFILE_RANK[profile] && t.isAvailable(ctx),
  );
}

/** Returns null when `name` is not a host tool (caller falls through to its own tools). */
export async function executeHostTool(
  name: string,
  ctx: HostToolContext,
  args: Record<string, unknown>,
): Promise<HostToolResult | null> {
  const spec = HOST_TOOLS.find((t) => t.name === name);
  if (!spec) return null;
  if (!spec.isAvailable(ctx)) return { ok: false, text: spec.unavailableText };
  try {
    return await spec.execute(ctx, args);
  } catch (err) {
    return { ok: false, text: (err as Error).message || String(err) };
  }
}
