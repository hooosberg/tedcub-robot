import path from "node:path";
import {
  computeHotContextDigest,
  computeHotScore,
  estimateTokens,
  isPrimaryVisibleRoom,
  type VirtualRoom,
} from "@chat-sop/sop-kernel";
import type {
  TurnContextContribution,
  TurnContextPlugin,
  TurnContextPluginInput,
} from "./types.js";

const STOP_WORDS = new Set([
  "我们", "你们", "他们", "这个", "那个", "这些", "那些", "什么", "怎么", "为什么",
  "一下", "帮我", "请问", "可以", "能否", "看看", "查一下", "找一下", "告诉",
  "情况", "问题", "是不是", "有没有", "还有", "哪些", "之前", "现在", "最近", "今天",
  "昨天", "一个", "一些", "关于", "对于", "以及", "或者", "但是", "因为",
  "所以", "如果", "需要", "已经", "正在", "继续", "直接", "出来", "里面", "那里",
  "私聊", "群聊", "记录", "私聊记录", "对话", "消息", "会话",
  "the", "and", "for", "with", "that", "this", "from", "have", "what", "about",
  "recent", "please", "help", "check", "show", "find", "list", "our", "your",
]);

const PLACEHOLDER_DECISION_RE = /^初始化协作群，采用 SOP 外置状态/;

const OVERVIEW_QUERY_RE =
  /(?:最近|近期|这段时间|目前).{0,8}(?:进度|工作|忙|聊|做|项目|动态|情况|汇总|总览)|(?:工作进度|项目进度|recent\s+(?:work|progress|projects|activity))/i;

// Pure universal bilingual domain synonyms (ZERO hardcoded personal project names)
const DOMAIN_SYNONYMS: Array<[RegExp, string[]]> = [
  [/取名|起名|命名|名称|名字|商标|naming|brand\s*name/i, ["命名", "取名", "商标", "名称", "name", "naming", "brand"]],
  [/聊天软件|聊天工具|客户端|对话应用|chat/i, ["chat", "聊天", "对话", "client", "prototype"]],
  [/短片|视频|宣传片|剪辑|口播|台词|分镜|voiceover|storyboard|promo\s*video/i, ["video", "promo", "短片", "视频", "口播", "台词", "分镜", "剪辑"]],
  [/收入|营收|变现|财务|收款|账单|订阅|赚钱|revenue|billing|mrr|finance/i, ["收入", "营收", "财务", "账单", "订阅", "revenue", "billing", "income", "运营", "ops"]],
  [/架构|分层|模块|插件|单向依赖|architecture|six-layer|modular/i, ["架构", "分层", "模块", "插件", "architecture", "modular"]],
  [/推广|发布|发帖|渠道|巡检|开源|launch|promo|channel/i, ["推广", "巡检", "渠道", "launch", "promo", "audit", "seeding"]],
  [/上架|提审|苹果|app\s*store|ios/i, ["上架", "apple", "asc", "ios", "compliance"]],
];

function extractHighSignalTerms(query: string): {
  strongTerms: string[];
  domainTerms: string[];
} {
  const cleaned = (query || "").trim().toLowerCase();
  if (!cleaned) return { strongTerms: [], domainTerms: [] };

  const strongTerms = new Set<string>();
  const domainTerms = new Set<string>();

  // 1. High-signal ASCII identifiers / product names / file names (length >= 3)
  const asciiMatches = cleaned.match(/[a-z0-9][a-z0-9._-]{2,32}/g) || [];
  for (const w of asciiMatches) {
    if (!STOP_WORDS.has(w)) strongTerms.add(w);
  }

  // 2. Explicit domain synonyms (only when user explicitly mentions a domain keyword)
  for (const [re, extras] of DOMAIN_SYNONYMS) {
    if (re.test(cleaned)) {
      for (const ex of extras) domainTerms.add(ex.toLowerCase());
    }
  }

  // 3. Compact CJK phrases (2-4 chars ONLY, NO blind sliding 2-gram/3-gram explosion)
  const rawCjkRuns = cleaned.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const r of rawCjkRuns) {
    const parts = r
      .split(/[的了着过呢吗吧啊哦嘛在把被给向往从到里和与跟及]/)
      .filter((p) => p.length >= 2 && p.length <= 4 && !STOP_WORDS.has(p));
    for (const part of parts) {
      domainTerms.add(part);
    }
  }

  return {
    strongTerms: Array.from(strongTerms).slice(0, 12),
    domainTerms: Array.from(domainTerms).slice(0, 16),
  };
}

interface ScoredRoomRecall {
  room: VirtualRoom;
  partnerName: string;
  score: number;
  matchedAssets: Array<{ label: string; location: string }>;
  matchedSnippet?: string;
}

function scoreRoomForQuery(
  room: VirtualRoom,
  strongTerms: string[],
  domainTerms: string[],
): ScoredRoomRecall | null {
  if (strongTerms.length === 0 && domainTerms.length === 0) return null;
  const partnerName =
    room.personas.find((p) => p.id === room.primaryPersonaId)?.name ||
    room.personas[0]?.name ||
    room.name;

  const rawDecision = (room.runState?.lastDecision || "").trim();
  const realDecision = PLACEHOLDER_DECISION_RE.test(rawDecision) ? "" : rawDecision;

  const metaHaystack = [
    room.name,
    partnerName,
    room.latestTopicSummary || "",
    realDecision,
    room.sharedBrief || "",
  ]
    .join(" ")
    .toLowerCase();

  let score = 0;
  let hasStrongHit = false;
  const matchedAssets: Array<{ label: string; location: string }> = [];

  for (const asset of room.assets || []) {
    const assetText = `${asset.label} ${asset.location}`.toLowerCase();
    let assetScore = 0;
    for (const t of strongTerms) {
      if (assetText.includes(t)) {
        assetScore += 5;
        hasStrongHit = true;
      }
    }
    for (const t of domainTerms) {
      if (assetText.includes(t)) {
        assetScore += t.length >= 3 ? 3 : 2;
      }
    }
    if (assetScore > 0) {
      score += assetScore;
      matchedAssets.push({ label: asset.label, location: asset.location });
    }
  }

  for (const t of strongTerms) {
    if (metaHaystack.includes(t)) {
      score += 4.5;
      hasStrongHit = true;
    }
  }
  for (const t of domainTerms) {
    if (metaHaystack.includes(t)) {
      score += t.length >= 3 ? 2 : 1;
    }
  }

  const hasAnchorValue =
    matchedAssets.length > 0 ||
    (room.assets && room.assets.length > 0) ||
    Boolean(realDecision);
  // High-confidence gate: prevent noisy cross-room dumps on everyday chat turns
  const minRequiredScore = hasStrongHit && hasAnchorValue ? 5.0 : 8.5;
  if (score < minRequiredScore) return null;

  // If the room itself matched via topic/decision/name, carry its top 3 assets as path anchors
  if (matchedAssets.length === 0 && room.assets && room.assets.length > 0) {
    for (const a of room.assets.slice(-3).reverse()) {
      matchedAssets.push({ label: a.label, location: a.location });
    }
  }

  const snippetParts = [
    room.latestTopicSummary ? `主题：${room.latestTopicSummary}` : "",
    realDecision ? `拍板：${realDecision}` : "",
  ].filter(Boolean);

  return {
    room,
    partnerName,
    score,
    matchedAssets: matchedAssets.slice(0, 3),
    matchedSnippet: snippetParts.join(" | ") || undefined,
  };
}

/**
 * Pluggable Hot Workspace & Cross-Room Fuzzy Path Recall Plugin (Layer 2C).
 *
 * Keeps Prefix KV Cache warm by letting segment-start systemPrompt hold the static
 * hot-context snapshot, while this plugin injects ONLY:
 * 1) Fuzzy cross-room asset/topic/decision hits matching the current turn's query;
 * 2) Overview radar on "recent work / progress" queries;
 * 3) Lightweight delta pointer if `hot-context.yaml` mutated since segment start.
 */
export const hotWorkspaceContextPlugin: TurnContextPlugin = {
  id: "hot-workspace-radar",
  name: "SOP 热点目录与跨聊模糊召回插件",

  collect(input: TurnContextPluginInput): TurnContextContribution | null {
    const { kernel, roomId, room, userText, locale } = input;
    if (!kernel || typeof kernel.getHotContext !== "function") return null;
    const isZh = (locale || "zh-CN") === "zh-CN";
    const trimmed = (userText || "").trim();
    if (!trimmed || trimmed.length < 2) return null;

    const hotData = kernel.getHotContext();
    const currentDigest = computeHotContextDigest(hotData);
    const activeSeg = (room?.segments || []).find((s) => s.segmentId === room.activeSegmentId);
    const hasDelta = Boolean(
      activeSeg?.hotContextDigest && activeSeg.hotContextDigest !== currentDigest,
    );

    const isOverview = OVERVIEW_QUERY_RE.test(trimmed);
    const { strongTerms, domainTerms } = extractHighSignalTerms(trimmed);

    const sections: string[] = [];
    const hitLabels: string[] = [];

    // 1. High-confidence cross-room recall (primary visible rooms only; everyday chat stays silent = 0 tokens)
    const allRooms = kernel.listRooms().filter((r) => isPrimaryVisibleRoom(r));
    const roomRecalls: ScoredRoomRecall[] = [];
    if (strongTerms.length > 0 || domainTerms.length > 0) {
      for (const r of allRooms) {
        if (r.id === roomId) continue;
        const scored = scoreRoomForQuery(r, strongTerms, domainTerms);
        if (scored) roomRecalls.push(scored);
      }
      roomRecalls.sort((a, b) => b.score - a.score);
    }

    // 2. Match hot-context projects & scripts only on high-confidence hits
    const matchedHotProjects = hotData.projects
      .map((p) => {
        const hay = `${p.label} ${p.root} ${p.topic || ""} ${p.keyFiles.join(" ")} ${p.partners.join(" ")}`.toLowerCase();
        let sc = 0;
        for (const t of strongTerms) {
          if (hay.includes(t)) sc += 5;
        }
        for (const t of domainTerms) {
          if (hay.includes(t)) sc += t.length >= 3 ? 2.5 : 1.5;
        }
        return { project: p, score: sc };
      })
      .filter((x) => x.score >= 5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);

    const matchedScripts = hotData.scripts
      .map((s) => {
        const hay = `${s.label} ${s.path} ${s.purpose || ""}`.toLowerCase();
        let sc = 0;
        for (const t of strongTerms) {
          if (hay.includes(t)) sc += 5;
        }
        for (const t of domainTerms) {
          if (hay.includes(t)) sc += t.length >= 3 ? 2.5 : 1.5;
        }
        return { script: s, score: sc };
      })
      .filter((x) => x.score >= 5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);

    // 2b. Match declared SOP hub @mounts only on explicit strong/mount name hit
    const hubMounts = typeof kernel.getHubSnapshot === "function" ? kernel.getHubSnapshot().mounts : [];
    const matchedMounts = hubMounts
      .map((m) => {
        const hay = `${m.name} ${m.relPath} ${m.absPath}`.toLowerCase();
        let sc = 0;
        for (const t of strongTerms) {
          if (hay.includes(t)) sc += 4;
        }
        for (const t of domainTerms) {
          if (hay.includes(t)) sc += t.length >= 3 ? 2 : 1;
        }
        return { mount: m, score: sc };
      })
      .filter((x) => x.score >= 4)
      .sort((a, b) => b.score - a.score)
      .slice(0, 1);

    if (
      matchedHotProjects.length > 0 ||
      matchedScripts.length > 0 ||
      matchedMounts.length > 0 ||
      roomRecalls.length > 0
    ) {
      const lines: string[] = [
        isZh
          ? "=== 跨会话路径与焦点精准召回（已定位物理路径，直接读取无需全盘 find） ==="
          : "=== Cross-Session Path & Focus Recall (Resolved Absolute Paths — Access Directly) ===",
      ];

      for (const { project } of matchedHotProjects) {
        hitLabels.push(project.label);
        const files = project.keyFiles.slice(0, 3).join(" ; ");
        lines.push(
          `  - [热项目] ${project.label} -> ${project.root}${project.topic ? `（${project.topic}）` : ""}${files ? `\n    关键文件：${files}` : ""}`,
        );
      }

      for (const { mount } of matchedMounts) {
        if (!matchedHotProjects.some((p) => p.project.root === mount.absPath)) {
          hitLabels.push(`@${mount.name}`);
          lines.push(`  - [挂载域 @${mount.name}] -> ${mount.absPath}`);
        }
      }

      for (const { script } of matchedScripts) {
        hitLabels.push(script.label);
        lines.push(
          `  - [可复用脚本] ${script.label} -> ${script.path}${script.purpose ? `（${script.purpose}）` : ""}`,
        );
      }

      for (const hit of roomRecalls.slice(0, 3)) {
        hitLabels.push(hit.partnerName);
        const assetLines = hit.matchedAssets
          .map((a) => `${a.label}: ${a.location}`)
          .join(" ; ");
        lines.push(
          `  - [关联会话 · ${hit.partnerName}] ${hit.matchedSnippet || hit.room.name}${assetLines ? `\n    已定位路径：${assetLines}` : ""}`,
        );
      }

      sections.push(lines.join("\n"));
    }

    // 3. Overview radar for "recent work / progress" queries
    if (isOverview) {
      const nowMs = Date.now();
      const topProjects = [...hotData.projects]
        .sort(
          (a, b) =>
            computeHotScore(b.hits, b.lastActive, b.pinned, nowMs) -
            computeHotScore(a.hits, a.lastActive, a.pinned, nowMs),
        )
        .slice(0, 6);
      const recentRooms = [...allRooms]
        .filter((r) => r.id !== roomId && (r.latestTopicSummary || r.assets.length > 0))
        .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))
        .slice(0, 6);

      if (topProjects.length > 0 || recentRooms.length > 0) {
        const lines: string[] = [
          isZh
            ? "=== 全局近期活跃雷达（自动聚合 hot-context 与活跃会话） ==="
            : "=== Global Recent Activity Radar (hot-context + Active Rooms) ===",
        ];
        for (const p of topProjects) {
          lines.push(
            `  - [项目] ${p.label} -> ${p.root}${p.topic ? ` · ${p.topic}` : ""}`,
          );
        }
        for (const r of recentRooms) {
          const pName =
            r.personas.find((p) => p.id === r.primaryPersonaId)?.name ||
            r.personas[0]?.name ||
            r.name;
          const topAsset = r.assets[r.assets.length - 1];
          lines.push(
            `  - [会话 · ${pName}] ${r.latestTopicSummary || r.runState.goal}${topAsset ? ` | 路径: ${path.dirname(topAsset.location)}` : ""}`,
          );
        }
        if (hotData.decisions.length > 0) {
          lines.push(isZh ? "近期拍板：" : "Recent decisions:");
          for (const d of hotData.decisions.slice(0, 4)) {
            lines.push(`  - [${d.partner || d.room}] ${d.decision}`);
          }
        }
        sections.push(lines.join("\n"));
        hitLabels.push(isZh ? "全局活跃雷达" : "Activity Radar");
      }
    }

    // 4. Lightweight delta pointer for resumed segments whose hot-context updated mid-segment
    if (hasDelta && !isOverview) {
      const latestProj = hotData.projects[0];
      const latestScript = hotData.scripts[0];
      const latestDec = hotData.decisions[0];
      const deltaLines: string[] = [
        isZh
          ? "[热点增量指针 · 跨房最新动态 (<150 tokens)]"
          : "[Hot-Context Delta · Latest Cross-Room Update (<150 tokens)]",
      ];
      if (latestDec) {
        deltaLines.push(
          `  - 最新拍板：[${(latestDec.partner || latestDec.room).slice(0, 16)}] ${latestDec.decision.slice(0, 88)}`,
        );
      }
      if (latestProj) {
        deltaLines.push(
          `  - 最新活跃项目：${latestProj.label.slice(0, 28)} -> ${latestProj.root}`,
        );
      }
      if (latestScript) {
        deltaLines.push(`  - 最新脚本：${latestScript.label.slice(0, 28)} -> ${latestScript.path}`);
      }
      if (deltaLines.length > 1) {
        let deltaText = deltaLines.join("\n");
        while (deltaText.length > 80 && estimateTokens(deltaText) >= 140) {
          deltaText = `${deltaText.slice(0, Math.max(80, deltaText.length - 32)).trimEnd()}…`;
        }
        sections.push(deltaText);
      }
    }

    if (sections.length === 0) return null;

    const promptBlock = sections.join("\n\n");
    const uniqueLabels = Array.from(new Set(hitLabels)).slice(0, 3);

    return {
      pluginId: this.id,
      promptBlock,
      step: {
        id: "ctx_hot_workspace",
        title: isZh
          ? `热点路径召回${uniqueLabels.length > 0 ? ` · ${uniqueLabels.join(" / ")}` : ""}`
          : `Hot Path Recall${uniqueLabels.length > 0 ? ` · ${uniqueLabels.join(" / ")}` : ""}`,
        detail: isZh
          ? `命中 ${matchedHotProjects.length} 热项目 · ${roomRecalls.slice(0, 3).length} 关联会话 · 0 盲搜`
          : `${matchedHotProjects.length} hot projects · ${roomRecalls.slice(0, 3).length} linked rooms`,
        outputPreview: promptBlock.slice(0, 500),
      },
      meta: {
        matchedProjects: matchedHotProjects.map((x) => x.project.root),
        matchedRooms: roomRecalls.slice(0, 3).map((x) => x.room.id),
        isOverview,
        hasDelta,
      },
    };
  },
};
