import type {
  ComposerPluginContext,
  ComposerSuggestion,
  ComposerTriggerMatch,
  ComposerTriggerPlugin,
} from "./types";
import { personaMentionPlugin } from "./plugins/persona-mention-plugin";

export interface ActiveTriggerResolution {
  plugin: ComposerTriggerPlugin;
  match: ComposerTriggerMatch;
  suggestions: ComposerSuggestion[];
}

export class ComposerPluginRegistry {
  private readonly plugins = new Map<string, ComposerTriggerPlugin>();

  constructor(initial: ComposerTriggerPlugin[] = []) {
    for (const plugin of initial) {
      this.register(plugin);
    }
  }

  register(plugin: ComposerTriggerPlugin): void {
    this.plugins.set(plugin.id, plugin);
  }

  unregister(pluginId: string): boolean {
    return this.plugins.delete(pluginId);
  }

  list(): ComposerTriggerPlugin[] {
    return Array.from(this.plugins.values());
  }

  resolveAtCaret(
    text: string,
    caretIndex: number,
    ctx: ComposerPluginContext,
  ): ActiveTriggerResolution | null {
    const beforeCaret = text.slice(0, caretIndex);
    for (const plugin of this.plugins.values()) {
      const match = plugin.match(beforeCaret, caretIndex);
      if (match) {
        return {
          plugin,
          match,
          suggestions: plugin.getSuggestions(match.query, ctx),
        };
      }
    }
    return null;
  }
}

export const defaultComposerPluginRegistry = new ComposerPluginRegistry([
  personaMentionPlugin,
]);
