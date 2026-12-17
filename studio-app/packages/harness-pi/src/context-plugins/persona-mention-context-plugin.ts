import {
  inferProjectRoot,
  isPlaceholderHotDecision,
  isPrimaryVisibleRoom,
  type Persona,
  type VirtualRoom,
} from "@chat-sop/sop-kernel";
import type { TurnContextContribution, TurnContextPlugin, TurnContextPluginInput } from "./types.js";

const RESERVED_MENTIONS = new Set(["所有人", "全体", "all"]);
const MAX_MENTIONED_PERSONAS = 5;

export function extractPersonaShortName(fullName: string): string {
  const cleaned = fullName.trim();
  const parts = cleaned.split(/\s*[·•・|\-—/]\s*/);
  const head = (parts[0] || cleaned).trim();
  return head || cleaned;
}

interface IndexedMentionSource {
  kind: "direct" | "group";
  persona?: Persona;
  room: VirtualRoom;
  fullName: string;
  shortName: string;
  matchTokens: string[];
}

function findMentionedSources(
  userText: string,
  sources: IndexedMentionSource[],
  excludeRoomId: string,
  excludePersonaId: string,
): IndexedMentionSource[] {
  if (!userText.includes("@")) return [];

  // Build candidate token lookup sorted longest-first so full names match before prefixes
  const tokenPairs: Array<{ token: string; tokenLower: string; source: IndexedMentionSource }> = [];
  for (const src of sources) {
    if (src.room.id === excludeRoomId) continue;
    if (src.kind === "direct" && src.persona?.id === excludePersonaId) continue;
    for (const tok of src.matchTokens) {
      if (!tok || RESERVED_MENTIONS.has(tok.toLowerCase())) continue;
      tokenPairs.push({ token: tok, tokenLower: tok.toLowerCase(), source: src });
    }
  }
  tokenPairs.sort((a, b) => b.token.length - a.token.length);

  const matched: IndexedMentionSource[] = [];
  const seenRoomIds = new Set<string>();

  // Find every `@` boundary (start of text or preceded by whitespace / CJK punctuation)
  const atRegex = /(?:^|(?<=[\s，。！？,.;:：()（）【】\[\]「」]))@([^\n@]{1,40})/g;
  let m: RegExpExecArray | null;
  while ((m = atRegex.exec(userText)) !== null) {
    const afterAt = (m[1] || "").trim();
    if (!afterAt) continue;
    const afterLower = afterAt.toLowerCase();

    // Skip reserved broadcast mentions
    const firstWord = afterLower.split(/[\s，。！？,.;:：]/)[0] || "";
    if (RESERVED_MENTIONS.has(firstWord)) continue;

    for (const pair of tokenPairs) {
      if (afterLower.startsWith(pair.tokenLower)) {
        // For ASCII tokens, ensure word boundary so `@al` doesn't falsely match `@alice`
        const isAsciiToken = /^[a-z0-9._-]+$/i.test(pair.token);
        const nextChar = afterAt.slice(pair.token.length, pair.token.length + 1);
        if (isAsciiToken && nextChar && /[a-z0-9_]/i.test(nextChar)) {
          continue;
        }
        if (!seenRoomIds.has(pair.source.room.id)) {
          seenRoomIds.add(pair.source.room.id);
          matched.push(pair.source);
        }
        break;
      }
    }
    if (matched.length >= MAX_MENTIONED_PERSONAS) break;
  }

  return matched;
}

/**
 * Lightweight `@搭档` Cross-Session Summary Context Plugin.
 *
 * Aligns with Tedcub's zero-compression SOP architecture:
 * When the user mentions an existing persona via `@名字` (in a new chat, direct chat, or group),
 * this plugin looks up that persona's direct room and injects a compact, lossless summary
 * (reusing ConversationSummaryService cache / instant local baton) into the turn context.
 */
export const personaMentionContextPlugin: TurnContextPlugin = {
  id: "persona-mention-summary",
  name: "搭档 @ 轻量化摘要接入插件",

  collect(input: TurnContextPluginInput): TurnContextContribution | null {
    const { kernel, summaryService, roomId, activePersona, userText } = input;
    if (!userText.includes("@")) return null;

    const allRooms = kernel
      .listRooms()
      .filter((r) => !r.deletedAt && !r.archived && (r.pinned || isPrimaryVisibleRoom(r)));
    const sources: IndexedMentionSource[] = [];

    for (const r of allRooms) {
      if (r.kind === "group") {
        const groupName = (r.name || "").trim();
        const groupShort = extractPersonaShortName(groupName);
        const tokens = Array.from(new Set([groupName, groupShort].filter((t) => t.length >= 1)));
        if (tokens.length === 0) continue;
        sources.push({
          kind: "group",
          room: r,
          fullName: groupName,
          shortName: groupShort,
          matchTokens: tokens,
        });
        continue;
      }

      if (r.kind !== "direct") continue;
      const primary =
        r.personas.find((p) => p.id === r.primaryPersonaId) || r.personas[0];
      if (!primary) continue;
      if (primary.profileInitialized === false || primary.name === "新搭档" || primary.name === "New Partner") continue;

      const fullName = primary.name.trim();
      const shortName = extractPersonaShortName(fullName);
      const roomName = r.name.trim();
      const roomShort = extractPersonaShortName(roomName);
      const tokens = Array.from(
        new Set([fullName, shortName, roomName, roomShort].filter((t) => t.length >= 1)),
      );
      if (tokens.length === 0) continue;

      sources.push({
        kind: "direct",
        persona: primary,
        room: r,
        fullName,
        shortName,
        matchTokens: tokens,
      });
    }

    if (sources.length === 0) return null;

    const mentioned = findMentionedSources(userText, sources, roomId, activePersona.id);
    if (mentioned.length === 0) return null;

    const blocks: string[] = [];
    const labels: string[] = [];
    let totalMsgs = 0;

    for (const target of mentioned) {
      const lite = summaryService.getLightweightRoomSummary(kernel, target.room.id, 950);
      if (!lite) continue;
      totalMsgs += lite.messageCount;
      labels.push(`@${target.shortName}`);

      const targetAssets = (target.room.assets || [])
        .filter((a) => a.location && a.location.trim().length > 0)
        .slice(-8)
        .reverse();
      const mountAbs =
        typeof kernel.getHubSnapshot === "function"
          ? kernel.getHubSnapshot().mounts.map((m) => m.absPath)
          : [];
      let activeProjectRoot: string | undefined;
      for (const a of targetAssets) {
        if ((a.kind === "file" || a.kind === "folder") && a.location.startsWith("/")) {
          const inferred = inferProjectRoot(a.location, mountAbs);
          if (inferred) {
            activeProjectRoot = inferred;
            break;
          }
        }
      }
      const realDecision =
        target.room.runState.lastDecision &&
        !isPlaceholderHotDecision(target.room.runState.lastDecision)
          ? target.room.runState.lastDecision.trim()
          : "";

      const squadNodes = target.kind === "group" ? target.room.squadState?.nodes || [] : [];
      const squadLines: string[] = [];
      if (squadNodes.length > 0) {
        const doneCount = squadNodes.filter((n) => n.status === "done").length;
        squadLines.push(`- 协作群任务进度：${doneCount}/${squadNodes.length} 已完成（阶段：${target.room.squadState?.phase || "idle"}）`);
        for (const n of squadNodes.slice(0, 6)) {
          squadLines.push(`  - [${n.status}] ${n.name}：${n.task}`);
        }
      }

      const lines: string[] = [
        target.kind === "group"
          ? `### 被提及协作群：${target.fullName}`
          : `### 被提及搭档：${target.persona?.name || target.fullName}`,
        target.kind === "direct" && target.persona?.role ? `- 角色定位：${target.persona.role}` : "",
        target.kind === "direct" && target.persona?.bio ? `- 搭档简介：${target.persona.bio}` : "",
        target.kind === "group" && target.room.personas.length > 0
          ? `- 群成员：${target.room.personas.map((p) => p.name).join("、")}`
          : "",
        target.room.latestTopicSummary
          ? `- 最近主题：${target.room.latestTopicSummary}`
          : "",
        activeProjectRoot ? `- 活跃项目根目录：${activeProjectRoot}` : "",
        realDecision ? `- 已确认决策：${realDecision}` : "",
        ...squadLines,
        ...(targetAssets.length > 0
          ? [
              `- 已定位文件/目录路径：`,
              ...targetAssets.map((a) => `  - ${a.label} (${a.kind}): ${a.location}`),
            ]
          : []),
        `- 摘要来源：${lite.source === "cached_llm" ? "已沉淀精炼摘要" : "即时无损本地摘要"}（共 ${lite.messageCount} 条记录）`,
        "",
        lite.summaryText,
      ].filter(Boolean);

      blocks.push(lines.join("\n"));
    }

    if (blocks.length === 0) return null;

    const promptBlock = [
      "=== 轻量化跨会话搭档/群聊摘要接入（由 @ 触发 · 无需压缩上下文） ===",
      "用户在当前消息中通过 @ 引入了以下已有搭档或协作群的基本信息与近期摘要。",
      "老板这次 @ 即授权本房按需查看以上对象的原始聊天（可用 tedcub_query_chat_dataset / tedcub_search_chat_history 带 roomId 翻原话，授权可在聊天详情里撤销）。请直接基于这些一手摘要内容承接回答或协作（不要说“看不到该搭档动态”或“会话隔离”）；摘要不够细时再去翻原话。",
      "",
      ...blocks.map((b) => `${b}\n`),
      "=== 轻量化搭档/群聊摘要结束 ===",
    ].join("\n");

    const title = `接入并授权查看 ${labels.join("、")}`;
    const detail = `已接入 ${blocks.length} 个对象（覆盖 ${totalMsgs} 条历史记录 · 无损直连）`;

    return {
      pluginId: this.id,
      promptBlock,
      step: {
        id: "ctx_persona_mention",
        title,
        detail,
        outputPreview: blocks.join("\n---\n").slice(0, 600),
      },
      meta: {
        mentionedPersonas: mentioned.map((m) => ({
          personaId: m.persona?.id || m.room.id,
          name: m.fullName,
          shortName: m.shortName,
          roomId: m.room.id,
          kind: m.kind,
        })),
      },
    };
  },
};
