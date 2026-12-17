import type { AppLocale, Persona, SopKernel, VirtualRoom } from "@chat-sop/sop-kernel";
import type { ConversationSummaryService } from "../summary.js";

export interface TurnContextPluginInput {
  kernel: SopKernel;
  summaryService: ConversationSummaryService;
  roomId: string;
  room: VirtualRoom;
  /** When executing a group member turn via their canonical direct room, carries the parent group context */
  parentGroup?: VirtualRoom | null;
  activePersona: Persona;
  userText: string;
  locale?: AppLocale;
  /** Optional list of context plugin IDs disabled dynamically by UI plugin switches */
  disabledPluginIds?: string[];
}

export interface TurnContextStepMeta {
  id: string;
  title: string;
  detail: string;
  outputPreview?: string;
}

export interface TurnContextContribution {
  pluginId: string;
  promptBlock: string;
  step?: TurnContextStepMeta;
  meta?: Record<string, unknown>;
}

/**
 * Pluggable turn-level context enhancer (Layer 2C).
 * Adding or removing a plugin never mutates ChatSopEngine core flow.
 */
export interface TurnContextPlugin {
  readonly id: string;
  readonly name: string;
  collect(input: TurnContextPluginInput): TurnContextContribution | null;
}
