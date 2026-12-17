import type { AppLocale } from "@chat-sop/sop-kernel";
import { listBuiltinSkills } from "../capabilities.js";
import type { TurnContextContribution, TurnContextPlugin } from "./types.js";

export const BUILTIN_SKILLS_PLUGIN_ID = "builtin-skills-catalog";

/**
 * Builds a compact, Prefix-KV-Cache-safe static catalog of Tedcub's bundled
 * built-in skills (`prototype/skills/*`). Unplugging this plugin returns `""`.
 */
export function buildBuiltinSkillsCatalogPrompt(
  locale: AppLocale = "zh-CN",
  disabledPluginIds?: string[],
): string {
  if (disabledPluginIds?.includes(BUILTIN_SKILLS_PLUGIN_ID)) {
    return "";
  }
  const skills = listBuiltinSkills();
  if (skills.length === 0) return "";

  const isZh = locale === "zh-CN";
  const header = isZh
    ? "【Tedcub 内置独家技能索引】仅当任务确实需要对应能力时，再用 `read_file` 按需读取对应 `SKILL.md`："
    : "[Tedcub Built-in Skills] Read the corresponding `SKILL.md` with `read_file` only when a task actually needs it:";

  const lines = skills.map((sk) => {
    const brief = sk.description.replace(/\s+/g, " ").trim().slice(0, 96);
    return `- ${sk.name}: ${brief} -> ${sk.path}`;
  });

  return [header, ...lines].join("\n");
}

/**
 * Pluggable Built-in Skills Catalog Plugin (Layer 2C).
 * Static catalog lives in the turn-invariant system prompt prefix (`buildBuiltinSkillsCatalogPrompt`)
 * so `collect()` adds 0 per-turn dynamic overhead on everyday chat.
 */
export const builtinSkillsContextPlugin: TurnContextPlugin = {
  id: BUILTIN_SKILLS_PLUGIN_ID,
  name: "内置独家技能索引插件",
  collect(): TurnContextContribution | null {
    return null;
  },
};
