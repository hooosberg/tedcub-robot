import { buildPersonaInitInstruction } from "./persona-init.js";
import type {
  AppLocale,
  ChatMessage,
  KernelConfig,
  Persona,
  SegmentMeta,
  SopActivationSummary,
  TrailEntry,
  UsageSemantics,
  VirtualRoom,
  WorkingContext,
} from "./types.js";
import type { SopHubSnapshot } from "./hub.js";

/**
 * Rough token estimator for mixed CJK + Latin text.
 * CJK characters ~1.3 chars/token; ASCII words/chars ~4 chars/token.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch)) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.max(1, Math.ceil(cjk * 0.85 + other / 3.8));
}

/**
 * Universal black-box context window watermark estimator.
 *
 * External CLIs (`agy`, `claude`, `codex`, `opencode`) report cumulative token traffic summed
 * across all tool-call rounds inside a turn (`usageSemantics = "turn-cumulative"`), whereas direct
 * Model APIs report per-step live window tokens (`usageSemantics = "per-step"`).
 * Normalizing cumulative traffic by `(toolCount + 1)` prevents mistaking multi-step traffic for
 * instantaneous context window fill while preserving emergency overflow detection.
 */
export function computeEffectiveWindowWatermark(params: {
  inputTokens?: number;
  cacheReadTokens?: number;
  outputTokens?: number;
  toolCount?: number;
  usageSemantics?: UsageSemantics;
}): number {
  const inTok =
    typeof params.inputTokens === "number" && Number.isFinite(params.inputTokens) && params.inputTokens > 0
      ? params.inputTokens
      : 0;
  const cacheTok =
    typeof params.cacheReadTokens === "number" &&
    Number.isFinite(params.cacheReadTokens) &&
    params.cacheReadTokens > 0
      ? params.cacheReadTokens
      : 0;
  const outTok =
    typeof params.outputTokens === "number" && Number.isFinite(params.outputTokens) && params.outputTokens > 0
      ? params.outputTokens
      : 0;
  const tools =
    typeof params.toolCount === "number" && Number.isFinite(params.toolCount) && params.toolCount > 0
      ? Math.floor(params.toolCount)
      : 0;

  if (inTok === 0 && cacheTok === 0) return 0;

  if (params.usageSemantics === "turn-cumulative") {
    if (cacheTok > 0) {
      const steps = Math.max(1, tools + 1);
      const avgAllSteps = Math.round((inTok + cacheTok) / steps);
      const avgCachedSteps = tools > 0 ? Math.round(cacheTok / tools) : 0;
      return Math.max(avgAllSteps, avgCachedSteps);
    }
    if (tools > 1) {
      return Math.round(inTok / (tools + 1));
    }
    return Math.round(inTok + Math.min(outTok, 8_000));
  }

  // Direct Model API ("per-step") or legacy callers: instantaneous window = input + cacheRead (+ output delta)
  return Math.round(inTok + cacheTok + outTok);
}

/**
 * Single-source emergency watermark shared by the between-turn segmenter (`shouldTriggerRollover`)
 * and the in-turn watermark gate in Harness runtimes. Between-turn rollover cannot see inside one
 * long agentic turn (e.g. 85+ tool calls inflating a black-box CLI session to 250k), so runtimes
 * enforce this same line mid-turn: external agents rotate to a fresh session with a baton; model
 * APIs fold stale tool outputs. Env `TEDCUB_MIDTURN_ROLLOVER_TOKENS` overrides.
 */
export function computeEmergencyWatermark(softLimit: number): number {
  const envRaw = Number(process.env.TEDCUB_MIDTURN_ROLLOVER_TOKENS || 0);
  if (Number.isFinite(envRaw) && envRaw > 0) return Math.floor(envRaw);
  const hardLimit = Math.ceil(softLimit * 1.5);
  return softLimit >= 10_000 ? Math.max(Math.ceil(hardLimit * 1.35), 120_000) : hardLimit;
}

export function shouldTriggerRollover(
  segment: SegmentMeta,
  config: KernelConfig,
  isTaskBoundary: boolean,
  options?: { toolCount?: number },
): { trigger: boolean; reason?: string } {
  const softLimit = config.rolloverSoftTokenLimit;
  const hardLimit = Math.ceil(softLimit * 1.5);
  const isRealScale = softLimit >= 10_000;
  const emergencyLimit = isRealScale ? Math.max(Math.ceil(hardLimit * 1.35), 120_000) : hardLimit;
  const turnToolCount =
    typeof options?.toolCount === "number" && Number.isFinite(options.toolCount) && options.toolCount > 0
      ? Math.floor(options.toolCount)
      : 0;

  // Turn-1 anti-thrash guard (for real-scale thresholds >= 10k):
  // Never discard a brand-new session after just 1 normal exchange unless the estimated
  // single-step window truly hits the emergency overflow ceiling (>= 120k), OR the turn executed
  // an extreme multi-tool burst (>= 60 tools) that already crossed hardLimit (keeps warm browser CLI sessions alive).
  if (isRealScale && segment.messageCount <= 2 && segment.estimatedTokens < emergencyLimit) {
    if (isTaskBoundary && turnToolCount >= 60 && segment.estimatedTokens >= hardLimit) {
      return {
        trigger: true,
        reason: `单轮重工具爆发 (${turnToolCount} 次调用，窗口 ${segment.estimatedTokens}/${hardLimit} tokens)，静默切段隔离会话`,
      };
    }
    return { trigger: false };
  }

  if (segment.estimatedTokens >= hardLimit) {
    return {
      trigger: true,
      reason: `达到硬阈值 (${segment.estimatedTokens}/${hardLimit} tokens)，强制静默切段`,
    };
  }
  if (isTaskBoundary && segment.estimatedTokens >= softLimit) {
    return {
      trigger: true,
      reason: `达到软阈值 (${segment.estimatedTokens}/${softLimit} tokens) 且处于任务间隙，静默切段`,
    };
  }
  return { trigger: false };
}

const EXPLICIT_SINGLE_FILE_PATH_RE =
  /(?:~\/|\/|\.\/|\.\.\/)[^\s"'`<>|）)】》,;，；]+?\.(?:ts|tsx|js|jsx|mjs|cjs|py|md|json|ya?ml|txt|sh|zsh|bash|swift|css|scss|html|htm|toml|ini|cfg|rb|go|rs|java|kt|c|cc|cpp|h|hpp|sql|csv|log|xml|svg|env)\b/gi;

const SOP_SYSTEM_FILE_RE =
  /(?:\.sop\.md|\/SOP\.md|^SOP\.md|sop-workspace\.ya?ml|trails\.log|run\.ya?ml|hot-context\.ya?ml)$/i;

const FAST_PATH_EXCLUSION_RE =
  /(?:\bsop\b|流程|规范|发版|发布|上架|提审|推广|宣传|渠道|平台|避坑|冷却|抑制|封号|记忆|历史|之前|上次|最近|进度|汇报|对比|架构|重构|迁移|同步|全盘|扫描|搜索所有|其他文件|顺便|workflow|release|publish|deploy|audit|channel|trail|history|previous|recent|progress|compare|refactor|migrate|all\s+files|scan\s+workspace)/i;

const GENERIC_SOP_NAME_RE =
  /^(?:通用对话|通用协作|日常协作|general|default|freeform|tedcub)/i;

export interface SingleFileFastPathResult {
  hit: boolean;
  targetPath?: string;
  reason?: string;
}

/**
 * Conservative detector for explicit single-file micro-Q&A turns.
 * Only activates when the user explicitly provides 1–2 concrete non-SOP file paths in a short
 * direct-chat prompt with zero workflow/memory/cross-project/channel intent.
 */
export function detectSingleFileFastPath(
  userText: string,
  options?: {
    room?: VirtualRoom | null;
    hasAttachments?: boolean;
    groupContextId?: string;
  },
): SingleFileFastPathResult {
  const trimmed = (userText || "").trim();
  if (!trimmed || trimmed.length > 280) return { hit: false };
  if (options?.hasAttachments || options?.groupContextId) return { hit: false };

  const room = options?.room;
  if (room) {
    if (room.kind === "group" || room.parentGroupId) return { hit: false };
    const activeSop = (room.runState?.activeSopName || "").trim();
    if (activeSop && !GENERIC_SOP_NAME_RE.test(activeSop)) return { hit: false };
  }

  // Never bypass structured choice confirmations or @persona mentions
  if (/^(?:已确认以下选择|Confirmed my choices)/i.test(trimmed)) return { hit: false };
  if (/(?:^|\s)@[\u4e00-\u9fffA-Za-z_]/.test(trimmed)) return { hit: false };
  if (FAST_PATH_EXCLUSION_RE.test(trimmed)) return { hit: false };

  const matches = trimmed.match(EXPLICIT_SINGLE_FILE_PATH_RE);
  if (!matches || matches.length === 0 || matches.length > 2) return { hit: false };
  if (matches.some((m) => SOP_SYSTEM_FILE_RE.test(m))) return { hit: false };

  return {
    hit: true,
    targetPath: matches[0],
    reason: "explicit-single-file",
  };
}

export function buildWorkingContext(params: {
  room: VirtualRoom;
  persona: Persona;
  activeSegment?: SegmentMeta;
  activeSegmentMessages: ChatMessage[];
  previousSegmentTail: ChatMessage[];
  trails: TrailEntry[];
  windowTurns: number;
  carryoverTurns?: number;
  /** Optional cap for one-off lightweight contexts (e.g. parallel group review). Omit for normal chat to keep append-only KV cache! */
  maxActiveMessages?: number;
  hubSnapshot?: SopHubSnapshot;
  sopActivation?: SopActivationSummary;
  sopPromptBlock?: string;
  /** Pinned hot-context working focus snapshot for this segment (Prefix KV Cache safe). */
  hotContextPrompt?: string;
  personaNeedsInit?: boolean;
  existingPersonaNames?: string[];
  parentGroup?: VirtualRoom | null;
  locale?: AppLocale;
  /** Skip heavy hub/hot-context/multi-step boilerplate for explicit single-file micro-Q&A. */
  fastPath?: boolean;
  fastPathTarget?: string;
  /** Platform-native fallback workspace root when no SOP hub or workspaceRootDir is configured. */
  fallbackWorkDir?: string;
}): WorkingContext {
  const {
    room,
    persona,
    activeSegment,
    activeSegmentMessages,
    previousSegmentTail,
    trails,
    windowTurns,
    carryoverTurns = 2,
    maxActiveMessages,
    hubSnapshot,
    sopActivation,
    sopPromptBlock,
    hotContextPrompt,
    personaNeedsInit,
    existingPersonaNames,
    parentGroup,
    locale = "en",
    fastPath = false,
    fastPathTarget,
    fallbackWorkDir,
  } = params;
  const isZh = locale === "zh-CN";

  const resolvedSegment =
    activeSegment || room.segments.find((s) => s.segmentId === room.activeSegmentId);

  const nonSystemActive = activeSegmentMessages.filter((m) => m.role !== "system");

  // Append-only in-segment history: NEVER slide/trim the front of an active segment per turn,
  // so LLM Prefix KV Cache stays hot until true segment rollover.
  // Only one-off lightweight contexts (e.g. parallel group review) pass `maxActiveMessages`.
  let windowMessages =
    typeof maxActiveMessages === "number" && maxActiveMessages > 0
      ? nonSystemActive.slice(-maxActiveMessages)
      : [...nonSystemActive];

  // Across a rollover boundary, prepend a CONSTANT fixed slice of tail messages from the
  // previous segment (pinned at rollover time so the prefix NEVER shifts turn-to-turn).
  if (previousSegmentTail.length > 0 && typeof maxActiveMessages !== "number") {
    const prevNonSystem = previousSegmentTail.filter((m) => m.role !== "system");
    const fixedTailCount =
      typeof resolvedSegment?.carryoverTailCount === "number"
        ? resolvedSegment.carryoverTailCount
        : Math.min(prevNonSystem.length, Math.max(0, carryoverTurns) * 2);
    if (fixedTailCount > 0) {
      const tail = prevNonSystem.slice(-fixedTailCount);
      windowMessages = [...tail, ...windowMessages];
    }
  }
  void windowTurns;

  const todayIso = new Date().toISOString().slice(0, 10);
  const isExpiredCooldown = (t: TrailEntry): boolean => {
    if (t.bucket === "faded") return true;
    if (t.bucket === "cooling" || t.bucket === "check_req") return false;
    if (t.sign !== "~") return false;
    if (t.bucket === "active") return true;
    if (t.until && /^\d{4}-\d{2}-\d{2}$/.test(t.until) && t.until < todayIso) {
      return !(t.req && t.req.length > 0);
    }
    return false;
  };

  const hardInhibited = trails
    .filter((t) => t.sign === "x" && t.bucket !== "faded")
    .map((t) => t.target);

  const stepsSummary =
    room.runState.steps.length > 0
      ? room.runState.steps.map((s) => `  - [${s.status}] ${s.title}`).join("\n")
      : isZh
        ? "  - (按自然对话推进)"
        : "  - (Proceed naturally via conversation)";

  const recentAssets = (room.assets || []).slice(-12);
  const assetsSummary =
    recentAssets.length > 0
      ? recentAssets.map((a) => `  - ${a.label} (${a.kind}): ${a.location}`).join("\n")
      : isZh
        ? "  - (无物理文件夹绑定，按需登记逻辑资产)"
        : "  - (No physical folder bound; register logical assets on demand)";

  const hardInhibitEntries = trails.filter((t) => t.sign === "x" && t.bucket !== "faded");
  const coolingEntries = trails.filter(
    (t) =>
      t.bucket === "cooling" ||
      t.bucket === "check_req" ||
      (!t.bucket && t.sign === "~" && !isExpiredCooldown(t)),
  );
  const coolingTargetSet = new Set(coolingEntries.map((t) => t.target.toLowerCase()));
  const hardInhibitTargetSet = new Set(hardInhibitEntries.map((t) => t.target.toLowerCase()));
  const otherRecentEntries = trails
    .filter(
      (t) =>
        t.bucket !== "faded" &&
        !isExpiredCooldown(t) &&
        !hardInhibitTargetSet.has(t.target.toLowerCase()) &&
        !coolingTargetSet.has(t.target.toLowerCase()) &&
        t.sign !== "x" &&
        t.sign !== "~",
    )
    .slice(0, 12);
  const prioritizedTrails = [...hardInhibitEntries, ...coolingEntries.slice(0, 8), ...otherRecentEntries];

  const trailsSummary =
    prioritizedTrails.length > 0
      ? prioritizedTrails
          .map(
            (t) =>
              `  - [${t.sign}] ${t.target}${t.status ? ` (${t.status})` : ""}: ${t.note} (${t.timestamp})`,
          )
          .join("\n")
      : isZh
        ? "  - (暂无痕量记录)"
        : "  - (No trails recorded yet)";

  const isGroup = (room.kind || (room.personas.length > 1 ? "group" : "direct")) === "group";
  const isUnknownPersona = persona.profileInitialized === false;
  const identityHeader = isZh
    ? isGroup
      ? [
          `你现在在群聊「${room.name}」中发言，你的身份是：${persona.name}（${persona.role}）。`,
          persona.bio ? `角色备注：${persona.bio}` : "",
          `本群成员：${room.personas.map((p) => `${p.name}（${p.role}）`).join("、")}`,
          persona.systemPrompt,
        ]
          .filter(Boolean)
          .join("\n")
      : isUnknownPersona
        ? [
            "你是一位刚刚与用户建立连接的专属协作搭档，身份尚未最终定型。",
            persona.systemPrompt,
          ]
            .filter(Boolean)
            .join("\n")
        : [
            `你是用户的专属协作搭档：${persona.name}（${persona.role}）。`,
            persona.bio ? `备注定位：${persona.bio}` : "",
            persona.systemPrompt,
          ]
            .filter(Boolean)
            .join("\n")
    : isGroup
      ? [
          `You are speaking in the group chat "${room.name}" as ${persona.name} (${persona.role}).`,
          persona.bio ? `Profile note: ${persona.bio}` : "",
          `Group members: ${room.personas.map((p) => `${p.name} (${p.role})`).join(", ")}`,
          persona.systemPrompt,
        ]
          .filter(Boolean)
          .join("\n")
      : isUnknownPersona
        ? [
            "You are a newly connected dedicated collaborator for the user. Your identity has not been finalized yet.",
            persona.systemPrompt,
          ]
            .filter(Boolean)
            .join("\n")
        : [
            `You are the user's dedicated collaborator: ${persona.name} (${persona.role}).`,
            persona.bio ? `Profile note: ${persona.bio}` : "",
            persona.systemPrompt,
          ]
            .filter(Boolean)
            .join("\n");

  const parentAssetsLines =
    parentGroup && parentGroup.assets && parentGroup.assets.length > 0
      ? parentGroup.assets
          .slice(0, 8)
          .map((a) => `  - ${a.label} (${a.kind}): ${a.location}`)
      : [];

  const sharedGroupSection =
    !isGroup && parentGroup
      ? isZh
        ? [
            "",
            `=== 所属协作群共享 SOP 锚点（极简同步，非对话全文转发） ===`,
            `所属群聊：「${parentGroup.name}」| 同群搭档：${parentGroup.personas.map((p) => p.name).join("、")}`,
            `群共享目标：${parentGroup.runState.goal || "共同推进群目标"}`,
            parentGroup.runState.lastDecision
              ? `群关键决策：${parentGroup.runState.lastDecision}`
              : "",
            parentGroup.sharedBrief ? `群共享摘要：${parentGroup.sharedBrief}` : "",
            ...(parentAssetsLines.length > 0
              ? ["群关联文件/目录绝对路径（可直接访问，无需全盘 find）：", ...parentAssetsLines]
              : []),
          ].filter(Boolean)
        : [
            "",
            `=== Shared Group SOP Anchor (Lightweight Sync, Not Full Log Broadcast) ===`,
            `Group: "${parentGroup.name}" | Members: ${parentGroup.personas.map((p) => p.name).join(", ")}`,
            `Shared goal: ${parentGroup.runState.goal || "Advance group objective together"}`,
            parentGroup.runState.lastDecision
              ? `Latest group decision: ${parentGroup.runState.lastDecision}`
              : "",
            parentGroup.sharedBrief ? `Shared brief: ${parentGroup.sharedBrief}` : "",
            ...(parentAssetsLines.length > 0
              ? ["Group linked file/folder absolute paths (access directly without scanning disk):", ...parentAssetsLines]
              : []),
          ].filter(Boolean)
      : [];

  const personaInitSection = personaNeedsInit
    ? ["", ...buildPersonaInitInstruction(existingPersonaNames, locale)]
    : [];

  const hubSection =
    hubSnapshot && hubSnapshot.connected
      ? isZh
        ? [
            "",
            `=== 已接入个人 SOP 中枢（${hubSnapshot.hubName} v${hubSnapshot.workspaceVersion}） ===`,
            ...(hubSnapshot.hubDir ? [`中枢根目录：${hubSnapshot.hubDir}`] : []),
            hubSnapshot.mounts.length > 0
              ? "挂载域（mounts，已展开绝对路径，可直接定位无需重读 sop-workspace.yaml）："
              : "挂载域（mounts）：无",
            ...hubSnapshot.mounts.map((m) => `  - ${m.name} -> ${m.absPath}`),
            `已注册 SOP 节点（共 ${hubSnapshot.nodes.length} 个，可按需读取）：`,
            ...hubSnapshot.nodes
              .slice(0, 18)
              .map((n) => `  - ${n.id}${n.title ? `（${n.title}）` : ""} -> ${n.relPath}`),
          ]
        : [
            "",
            `=== Connected Personal SOP Hub (${hubSnapshot.hubName} v${hubSnapshot.workspaceVersion}) ===`,
            ...(hubSnapshot.hubDir ? [`Hub root: ${hubSnapshot.hubDir}`] : []),
            hubSnapshot.mounts.length > 0
              ? "Mounts (resolved absolute paths — jump directly without re-reading sop-workspace.yaml):"
              : "Mounts: none",
            ...hubSnapshot.mounts.map((m) => `  - ${m.name} -> ${m.absPath}`),
            `Registered SOP nodes (${hubSnapshot.nodes.length} total, read on demand):`,
            ...hubSnapshot.nodes
              .slice(0, 18)
              .map((n) => `  - ${n.id}${n.title ? ` (${n.title})` : ""} -> ${n.relPath}`),
          ]
      : [];

  const hotContextSection = hotContextPrompt?.trim() ? ["", hotContextPrompt.trim()] : [];
  const activationSection = sopPromptBlock ? ["", sopPromptBlock] : [];

  const carryoverBatonSection = resolvedSegment?.carryoverBaton?.trim()
    ? [
        "",
        isZh
          ? "=== 上一段切段接力摘要 (Baton · 固定前缀) ==="
          : "=== Previous Segment Handoff Baton (Fixed Prefix) ===",
        resolvedSegment.carryoverBaton.trim(),
      ]
    : [];

  // Static Prefix (byte-frozen within an active segment; ordered strictly static -> segment-level -> per-turn
  // so cross-segment reusable blocks stay at the very front to maximize Prefix KV Cache reuse across ALL providers).
  const systemPrompt = fastPath
    ? (isZh
        ? [
            identityHeader,
            "",
            "=== 单文件微问答快车道（轻量模式） ===",
            ...(fastPathTarget ? [`目标文件：${fastPathTarget}（直接读取/处理该文件并简洁作答，无需全盘扫描或调用多余工具）`] : []),
            ...(hardInhibited.length > 0
              ? [`硬抑制目标 [x]（严禁自动触碰）：${Array.from(new Set(hardInhibited)).join("、")}`]
              : []),
            "沟通原则：直接、准确、简洁作答（默认使用与用户一致的简体中文）。",
            ...carryoverBatonSection,
          ]
        : [
            identityHeader,
            "",
            "=== Single-File Fast-Path (Lightweight Mode) ===",
            ...(fastPathTarget
              ? [`Target file: ${fastPathTarget} (read/inspect directly and answer concisely without workspace-wide scans or extra tools)`]
              : []),
            ...(hardInhibited.length > 0
              ? [`Hard-inhibited [x] targets (NEVER touch automatically): ${Array.from(new Set(hardInhibited)).join(", ")}`]
              : []),
            "Communication rule: Answer directly, accurately, and concisely in English.",
            ...carryoverBatonSection,
          ]
      ).join("\n")
    : (
    isZh
      ? [
          identityHeader,
          ...sharedGroupSection,
          "",
          "=== Tedcub 原生运行时骨架（跨段静态前缀 · 保护 KV Cache） ===",
          `对话形态：${isGroup ? `多角色群聊「${room.name}」` : `1 对 1 专属对话「${persona.name}」`}（不绑定物理文件夹${fallbackWorkDir ? `；未指定路径时的保底总目录：${fallbackWorkDir}` : ""}）`,
          ...hubSection,
          "",
          "沟通原则：像靠谱搭档一样直接、自然、简洁回复（默认使用与用户一致的语言，当前为简体中文）；如果本轮动态状态或 SOP 内核已激活匹配节点或 Field Notes，务必严格遵循其中的红线与实盘经验；如需翻查更早历史原话，可调用 tedcub_search_chat_history。",
          ...(fallbackWorkDir
            ? [
                "文件收纳原则（弱引导）：仅当本会话未关联项目且用户未指定目录时，下载、生成或整理的可见文件默认收敛至保底总目录（可按会话主题或用途建一层简洁子目录并调用 register_asset 登记，避免散落桌面、下载根或 /tmp）；若用户已指定路径或项目目录，一律顺从用户。",
              ]
            : []),
          "复杂任务效率原则：执行多渠道核查或浏览器/跨目录任务时，先读项目台账/run.yaml 或复用现成脚本摸清全貌；浏览器操作尽量把连续读写合并为单次 javascript_eval 或 browser_batch 并复用已确认的 Profile/Tab ID，避免碎片化探测与冗余开场白；拿到充分一手事实后及时收敛并给出结构化简报。",
          "步骤进度条规则：仅当本轮任务包含 ≥ 3 个清晰步骤（如多文件改动、复杂调研、流程编排或编写验证代码）时，在开工时调用 update_plan（或内置 update_steps）列出 3–8 个简短步骤并把当前步标为 in_progress，每完成一步实时更新一次状态，全部完成后将所有步骤标为 done 再作答；普通闲聊或 1–2 步简单问答禁止调用。",
          "交互确认规则：当任务存在关键分叉需要用户从 2–4 个方案中选择、需要「是/否」执行前确认、或在计划阶段需要分步收集多个确认项时，优先调用 ask_question / ask_user_question 结构化提问（前端会自动承载选项、自定义填写与多步确认），不要把多步问卷只写成纯文本；日常闲聊无需调用。",
          "上下文接力纪律：后端已全权托管上下文边界与无损接力，严禁在回复末尾附加任何关于上下文长度、token 占比、压缩上下文、清理历史或重开新会话的提示或免责声明。",
          "",
          "=== 当前段冻结锚点（段内不可变 · 切段更新） ===",
          `当前活跃段：${room.activeSegmentId}（历史完整无损保留，可用 tedcub_search_chat_history 跨段翻查）`,
          ...hotContextSection,
          ...carryoverBatonSection,
        ]
      : [
          identityHeader,
          ...sharedGroupSection,
          "",
          "=== Tedcub Native Runtime Skeleton (Cross-Segment Static Prefix · KV Cache Safe) ===",
          `Mode: ${isGroup ? `Group chat "${room.name}"` : `1-on-1 direct chat "${persona.name}"`} (not bound to a physical folder${fallbackWorkDir ? `; default convergence folder when no path is specified: ${fallbackWorkDir}` : ""})`,
          ...hubSection,
          "",
          "Communication rule: Reply directly, naturally, and concisely in English (always match the user's language — even if reference SOP files or notes are written in Chinese, translate/synthesize your answer into English unless the user explicitly writes in Chinese). Strictly follow any activated SOP rules or Field Notes in the dynamic turn state. Use tedcub_search_chat_history if you need earlier verbatim history.",
          ...(fallbackWorkDir
            ? [
                "File convergence rule (weak guidance): Only when this chat has no linked project and the user specifies no path, keep downloaded/generated files under the default convergence folder (you may create one clean topic/purpose subfolder and record it via register_asset — never scatter files across home root, Desktop, or /tmp); always follow explicit user paths when provided.",
              ]
            : []),
          "Complex task discipline: For multi-channel audits or browser/cross-directory tasks, check existing run.yaml ledgers or local scripts first; batch sequential browser reads/actions into a single javascript_eval or browser_batch call and reuse confirmed browser profile/tab IDs without redundant probing or filler. Converge and deliver a structured briefing once sufficient first-hand evidence is collected.",
          "Task plan rule: Only when a task involves >= 3 distinct steps (multi-file edits, complex research, multi-stage workflows, or verification code), call update_plan (or update_steps) at the start with 3-8 concise steps, update progress as each completes, and mark all done before replying. Do NOT call it for casual chat or simple 1-2 step answers.",
          "Interactive confirmation rule: When a task has key design forks (2-4 options), requires a Yes/No confirmation before execution, or needs multi-step plan clarifications, prefer calling ask_question / ask_user_question so the UI renders an interactive choice/custom/multi-step drawer instead of plain-text lists; skip for casual chat.",
          "Context continuity rule: Context boundaries are handled transparently by the backend; NEVER append reminders or disclaimers advising the user to compress context, clear history, or start a fresh session.",
          "",
          "=== Active Segment Frozen Anchor (Immutable In-Segment · Updated On Rollover) ===",
          `Active segment: ${room.activeSegmentId} (full history preserved losslessly, searchable via tedcub_search_chat_history)`,
          ...hotContextSection,
          ...carryoverBatonSection,
        ]
  ).join("\n");

  const dynamicTurnContext = fastPath
    ? personaInitSection.join("\n").trim()
    : (
        isZh
          ? [
              "=== 本轮动态运行时状态（尾部追加，不破坏段前缀缓存） ===",
              `当前目标：${room.runState.goal}`,
              `当前节点：${room.runState.currentStep} | 最近决策：${room.runState.lastDecision || "暂无"}`,
              "步骤进度：",
              stepsSummary,
              "",
              `核心关联资产（最近 ${recentAssets.length} 条）：`,
              assetsSummary,
              "",
              "全局避坑痕量（trails.log，严禁自动触碰 [x] 硬抑制目标，尊重 [~] 冷却与 req 门控）：",
              trailsSummary,
              ...activationSection,
              ...personaInitSection,
            ]
          : [
              "=== Per-Turn Dynamic Runtime State (Tail-Appended · Prefix Cache Safe) ===",
              `Current goal: ${room.runState.goal}`,
              `Current step: ${room.runState.currentStep} | Latest decision: ${room.runState.lastDecision || "None"}`,
              "Step progress:",
              stepsSummary,
              "",
              `Core linked assets (latest ${recentAssets.length}):`,
              assetsSummary,
              "",
              "Global trails (trails.log — NEVER touch [x] hard-inhibited targets automatically; respect [~] cooldowns and req gates):",
              trailsSummary,
              ...activationSection,
              ...personaInitSection,
            ]
      ).join("\n");

  return {
    room,
    persona,
    segmentId: room.activeSegmentId,
    systemPrompt,
    dynamicTurnContext: dynamicTurnContext || undefined,
    windowMessages,
    matchedTrails: trails,
    hardInhibitedTargets: Array.from(new Set(hardInhibited)),
    sopActivation,
    sopPromptBlock,
    personaNeedsInit: Boolean(personaNeedsInit),
    parentGroup: parentGroup ?? null,
    locale,
    fastPath: Boolean(fastPath),
  };
}
