import { hotWorkspaceContextPlugin } from "./hot-workspace-context-plugin.js";
import type { TurnContextPlugin } from "./types.js";

/**
 * Dual-track Prefix KV Cache safe Hot-Context plugin (`hot-context-plugin.ts`).
 * Re-exports the pluggable hot workspace & cross-room delta context plugin under
 * both `hotContextPlugin` and `hotWorkspaceContextPlugin` aliases.
 */
export const hotContextPlugin: TurnContextPlugin = hotWorkspaceContextPlugin;
export { hotWorkspaceContextPlugin };
