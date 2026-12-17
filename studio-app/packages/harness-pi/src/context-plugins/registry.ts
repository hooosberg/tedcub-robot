import type {
  TurnContextContribution,
  TurnContextPlugin,
  TurnContextPluginInput,
} from "./types.js";
import { personaMentionContextPlugin } from "./persona-mention-context-plugin.js";
import { squadDispatchContextPlugin } from "./squad-dispatch-context-plugin.js";
import { hotWorkspaceContextPlugin } from "./hot-workspace-context-plugin.js";
import { builtinSkillsContextPlugin } from "./builtin-skills-context-plugin.js";
import { resourceTrafficLightContextPlugin } from "./resource-traffic-light-plugin.js";
import { supervisorHandoffContextPlugin } from "./supervisor-handoff-plugin.js";

export interface CollectedTurnContext {
  contributions: TurnContextContribution[];
  combinedPromptBlock: string;
}

export class TurnContextPluginRegistry {
  private readonly plugins = new Map<string, TurnContextPlugin>();

  constructor(initial: TurnContextPlugin[] = []) {
    for (const plugin of initial) {
      this.register(plugin);
    }
  }

  register(plugin: TurnContextPlugin): void {
    this.plugins.set(plugin.id, plugin);
  }

  unregister(pluginId: string): boolean {
    return this.plugins.delete(pluginId);
  }

  list(): TurnContextPlugin[] {
    return Array.from(this.plugins.values());
  }

  collect(input: TurnContextPluginInput): CollectedTurnContext {
    const disabledSet = new Set(input.disabledPluginIds || []);
    const contributions: TurnContextContribution[] = [];
    for (const plugin of this.plugins.values()) {
      if (disabledSet.has(plugin.id)) continue;
      try {
        const res = plugin.collect(input);
        if (res && res.promptBlock.trim()) {
          contributions.push(res);
        }
      } catch {
        // Isolate plugin failure so trunk conversation never crashes
      }
    }
    const combinedPromptBlock = contributions
      .map((c) => c.promptBlock.trim())
      .filter(Boolean)
      .join("\n\n");
    return { contributions, combinedPromptBlock };
  }
}

export function createDefaultTurnContextRegistry(): TurnContextPluginRegistry {
  return new TurnContextPluginRegistry([
    personaMentionContextPlugin,
    squadDispatchContextPlugin,
    hotWorkspaceContextPlugin,
    builtinSkillsContextPlugin,
    resourceTrafficLightContextPlugin,
    supervisorHandoffContextPlugin,
  ]);
}
