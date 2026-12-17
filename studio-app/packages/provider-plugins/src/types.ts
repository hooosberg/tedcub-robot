export type ExternalCliPluginId =
  | "gemini-cli"
  | "claude-cli"
  | "codex-cli"
  | "opencode-cli";

export type ProviderPluginId =
  | ExternalCliPluginId
  | "gemini-robotics"
  | "ninerouter"
  | "zengate"
  | "ollama"
  | "openai-compatible"
  | "demo";

export function isExternalCliMode(mode: string | undefined | null): mode is ExternalCliPluginId {
  return (
    mode === "gemini-cli" ||
    mode === "claude-cli" ||
    mode === "codex-cli" ||
    mode === "opencode-cli"
  );
}

/**
 * Architectural boundary between two fundamentally different provider classes:
 * - "model-api": Pure LLM API feeding Tedcub's own Pi-derived Harness (tools/MCP/Skills owned 100% by Tedcub).
 * - "external-agent": External CLI/IDE agent runtime (Antigravity `agy` ACP, Claude Code `claude`,
 *   OpenAI `codex`, OpenCode `opencode`) bridged into Tedcub's segmented memory and authorization layer.
 */
export type ProviderPluginKind = "model-api" | "external-agent";

export type ProviderUsageSemantics = "per-step" | "turn-cumulative";

export interface ProviderPluginCapabilities {
  streamingThought: boolean;
  permissionBridge: boolean;
  ownsHarnessTools: boolean;
  supportsCustomBaseUrl: boolean;
  supportsApiKey: boolean;
  /**
   * Declares whether the provider's reported usage tokens represent a single LLM step's live
   * context window ("per-step", e.g. direct Model APIs) or a cumulative multi-tool sum across
   * an entire agent turn ("turn-cumulative", e.g. external black-box CLIs).
   */
  usageSemantics: ProviderUsageSemantics;
}

export interface ProviderPluginDescriptor {
  id: ProviderPluginId;
  name: string;
  nameZh?: string;
  shortName: string;
  shortNameZh?: string;
  kind: ProviderPluginKind;
  description: string;
  descriptionZh?: string;
  defaultModel: string;
  presetModels?: string[];
  capabilities: ProviderPluginCapabilities;
  requiresBinary?: string;
  installCommand?: string;
  loginCommand?: string;
  setupHint?: string;
  setupHintZh?: string;
}

/**
 * Persisted configuration slot for one independently toggleable provider module.
 * Kept minimal so Tedcub stays a thin dispatcher without building a heavy multi-account gateway.
 */
export interface ProviderModuleConfig {
  enabled: boolean;
  defaultModel?: string;
  baseUrl?: string;
  apiKey?: string;
  /** Optional custom model IDs (e.g. for openai-compatible endpoints). */
  models?: string[];
}

export type ProviderLifecycleKind = "resident-service" | "on-demand-cli" | "remote-api";

/**
 * Read-only runtime projection exposed to the UI and API clients for each provider module.
 */
export interface ProviderModulePublicState {
  id: ProviderPluginId;
  enabled: boolean;
  available: boolean;
  running?: boolean;
  isFallback?: boolean;
  /** Background process behavior of this module. */
  lifecycle?: ProviderLifecycleKind;
  /** True when this resident service process was spawned & managed by Tedcub. */
  managedByTedcub?: boolean;
  /** True when disabling this module is rigidly prevented to guarantee >=1 usable AI in Tedcub. */
  lockedAsLastActive?: boolean;
  defaultModel: string;
  baseUrl?: string;
  hasApiKey?: boolean;
  models: string[];
  statusHint?: string;
  statusHintZh?: string;
  installCommand?: string;
  loginCommand?: string;
  setupHint?: string;
  setupHintZh?: string;
}
