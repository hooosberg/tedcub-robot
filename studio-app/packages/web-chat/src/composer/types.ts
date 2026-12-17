import type { Persona, VirtualRoom } from "../api";

export interface ComposerPluginContext {
  isGroup: boolean;
  currentRoomId?: string;
  groupMembers: Persona[];
  rooms: VirtualRoom[];
  runningRoomIds?: string[];
}

export interface ComposerTriggerMatch {
  pluginId: string;
  trigger: string;
  startIndex: number;
  query: string;
}

export interface ComposerSuggestion {
  id: string;
  label: string;
  insertText: string;
  sublabel: string;
  avatar: string;
  badge?: string;
  pinned?: boolean;
  /** Optional extra keywords used when filtering by `@query` (e.g. role, bio, full name). */
  searchText?: string;
  /** When true, clicking this item immediately inserts & closes instead of toggling multi-select (e.g. `@所有人`). */
  disableMultiSelect?: boolean;
}

/**
 * Modular Context Editor Trigger Plugin (Layer 1 · Composer).
 * Each trigger (`@`, future `/`, `#`, etc.) lives in its own isolated plugin file.
 * Removing a plugin from the registry cleanly removes the feature without touching ChatComposer trunk.
 */
export interface ComposerTriggerPlugin {
  readonly id: string;
  readonly trigger: string;
  readonly headerText: string;
  readonly headerTextEn?: string;
  readonly multiSelect?: boolean;
  readonly emptyText: (query: string) => string;
  match(beforeCaret: string, caretIndex: number): ComposerTriggerMatch | null;
  getSuggestions(query: string, ctx: ComposerPluginContext): ComposerSuggestion[];
}
