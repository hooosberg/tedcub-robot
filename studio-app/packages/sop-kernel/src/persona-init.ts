import {
  buildPixelAvatarUri,
  createRandomPixelAvatar,
  isPixelAvatar,
  isValidPersonaAvatar,
  normalizePixelBg,
  parsePixelAvatar,
  type PixelAvatarTraits,
} from "./avatars.js";
import type { AppLocale, ChatMessage, VirtualRoom } from "./types.js";

export interface PersonaInitPayload {
  name: string;
  role: string;
  bio: string;
  avatar: string;
  systemPrompt?: string;
}

export function normalizeAppLocale(raw?: unknown): AppLocale | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "en" || v.startsWith("en-")) return "en";
  if (v === "zh" || v === "zh-cn" || v === "zh-hans" || v.startsWith("zh-")) return "zh-CN";
  return undefined;
}

/**
 * Resolves the effective turn locale (English-first core + Chinese localization):
 * - Clearly Chinese user text (>= 2 Han characters) -> "zh-CN"
 * - Clearly English/Latin user text (>= 4 Latin letters, no Han) -> "en"
 * - Ambiguous/neutral text (numbers, filenames, attachments) -> uiLocale (defaults to "en")
 */
export function resolveTurnLocale(userText: string, uiLocale?: AppLocale): AppLocale {
  const cleaned = (userText || "").trim();
  const cjkCount = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinCount = (cleaned.match(/[A-Za-z]/g) || []).length;
  if (cjkCount >= 2) return "zh-CN";
  if (cjkCount === 0 && latinCount >= 4) return "en";
  return uiLocale ?? "en";
}

const EN_FIRST_NAMES = [
  "Maya", "Owen", "Claire", "Liam", "Nora", "Ethan", "Chloe", "Lucas",
  "Hannah", "Julian", "Elena", "Caleb", "Mila", "Nathan", "Iris", "Leo",
  "Tessa", "Sam", "Audrey", "Miles", "Ruby", "Cole", "Stella", "Theo",
  "Grace", "Max", "Naomi", "Evan", "Lydia", "Gavin",
];

const EN_LAST_NAMES = [
  "Brooks", "Bennett", "Hayes", "Ward", "Grant", "Reed", "Cole", "Ross",
  "Rivera", "Park", "Foster", "Carter", "Hayes", "Morgan", "Lane", "Price",
  "Ellis", "Blake", "Shaw", "Turner", "Vance", "Wells", "Quinn", "Stone",
  "Clark", "Hart", "Kerr", "Sloan", "Frost", "Cross",
];

const SURNAMES = [
  "林", "陈", "沈", "周", "许", "陆", "苏", "顾", "江", "唐",
  "宋", "梁", "程", "谢", "韩", "冯", "秦", "叶", "何", "严",
  "方", "温", "白", "黎", "魏", "季", "孟", "姜", "宁", "陶",
  "杜", "贺", "穆", "景", "乔", "傅", "尹", "纪", "柯", "裴",
];

const GIVEN_NAMES = [
  "砚", "知微", "牧野", "昭宁", "景行", "清和", "明远", "书瑶", "时安", "闻舟",
  "嘉木", "亦辰", "疏影", "予安", "致远", "星遥", "若水", "怀瑾", "望舒", "修远",
  "思齐", "青禾", "南枝", "映雪", "柏舟", "砚秋", "语桐", "云深", "简白", "景明",
  "知许", "承宇", "令仪", "疏桐", "长风", "知夏", "晏清", "初晴", "慕白", "知行",
  "时微", "予怀", "清晏", "安然", "嘉树", "云起", "墨言", "知白", "朗月", "青川",
  "明轩", "如琢", "沐阳", "听澜", "星河", "知遥", "温言", "书白", "安澜", "清叙",
];

const GENERIC_NON_HUMAN_RE =
  /(?:经理|总监|助理|顾问|专家|搭档|专员|工程师|架构师|参谋|舵手|主理人|助手|管家|老师|大师|达人|小明|老王|老陈|张三|李四|\b(?:Assistant|Helper|Partner|Advisor|Strategist|Engineer|Architect|Manager|Director|Specialist|AI|Bot|Agent|John Doe|Jane Doe)\b)/i;

/**
 * Extracts the human name prefix before ` · ` (if formatted as `Name · Role`).
 */
export function extractPersonNamePart(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/\s*[·•｜|—–-]\s*/).map((s) => s.trim()).filter(Boolean);
  return parts[0] || trimmed;
}

/**
 * Generates a realistic human name matching the target locale while avoiding duplicates.
 */
export function generateUniqueHumanName(
  existingNames: string[] = [],
  locale: AppLocale = "en",
): string {
  const taken = new Set(
    existingNames
      .flatMap((n) => [n.trim().toLowerCase(), extractPersonNamePart(n).toLowerCase()])
      .filter(Boolean),
  );

  if (locale === "en") {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const f = EN_FIRST_NAMES[Math.floor(Math.random() * EN_FIRST_NAMES.length)];
      const l = EN_LAST_NAMES[Math.floor(Math.random() * EN_LAST_NAMES.length)];
      const candidate = `${f} ${l}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    const f = EN_FIRST_NAMES[Math.floor(Math.random() * EN_FIRST_NAMES.length)];
    const l = EN_LAST_NAMES[Math.floor(Math.random() * EN_LAST_NAMES.length)];
    return `${f} ${l}`;
  }

  for (let attempt = 0; attempt < 80; attempt += 1) {
    const s = SURNAMES[Math.floor(Math.random() * SURNAMES.length)];
    const g = GIVEN_NAMES[Math.floor(Math.random() * GIVEN_NAMES.length)];
    const candidate = `${s}${g}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }

  // Extremely unlikely exhaustion fallback
  const s = SURNAMES[Math.floor(Math.random() * SURNAMES.length)];
  const g1 = GIVEN_NAMES[Math.floor(Math.random() * GIVEN_NAMES.length)][0];
  const g2 = GIVEN_NAMES[Math.floor(Math.random() * GIVEN_NAMES.length)][0];
  return `${s}${g1}${g2}`;
}

export function formatPersonaDisplayName(
  personName: string,
  roleTitle: string,
  locale: AppLocale = "en",
): string {
  const p = personName.trim();
  const r = roleTitle.trim();
  const maxLen = locale === "en" ? 38 : 26;
  if (p && r && p.toLowerCase() !== r.toLowerCase()) {
    return `${p} · ${r}`.slice(0, maxLen);
  }
  return (p || r || (locale === "en" ? "New Partner" : "新搭档")).slice(0, maxLen);
}

/**
 * Builds the shared `<persona_init>` prompt instruction without hardcoding fixed job titles.
 * Canonical English base when `locale === "en"`, localized Simplified Chinese when `locale === "zh-CN"`.
 */
export function buildPersonaInitInstruction(
  existingNames: string[] = [],
  locale: AppLocale = "en",
): string[] {
  const usedHumanNames = Array.from(
    new Set(
      existingNames
        .map((n) => extractPersonNamePart(n))
        .filter((n) => n.length >= 2 && n.length <= 24 && !GENERIC_NON_HUMAN_RE.test(n)),
    ),
  ).slice(0, 24);

  if (locale === "zh-CN") {
    const avoidLine =
      usedHumanNames.length > 0
        ? `已存在的人名（本次严禁重名或雷同）：${usedHumanNames.join("、")}`
        : "每次生成的中文人名应自然真实、彼此不同（禁止使用小明、张三、老王、老陈等套路名）。";

    return [
      "=== 首次实质话题身份涌现指令（仅本轮生效，系统自动解析并隐藏） ===",
      "正常、自然、简洁地回复用户后，在回复正文最末尾另起一行附加一个隐藏 JSON 标签（正文中绝不要提及该标签）：",
      '<persona_init>{"personName":"2-3字像真人的自然中文姓名","role":"2-8字紧扣本次具体业务任务的自由角色或岗位头衔","bio":"12-34字紧扣本对话已明确目标的一句话简介","avatarStyle":{"hair":"short|long|any","glasses":false,"hat":false,"mood":"happy|calm","bg":"sky|indigo|violet|rose|peach|amber|emerald|teal|cyan|slate"}}</persona_init>',
      "命名铁律：",
      "1. 软件不预设任何固定岗位——若本次对话有明确的产品/项目实体（如 Nova、Tedcub 等），`role` 优先采用「产品名 + 2-3字职能」（如 Nova 宣发、Tedcub 迭代开发）；若无明确产品实体，则聚焦本次核心职能，绝不强行编造产品名。",
      `2. ${avoidLine}`,
      "3. `bio` 应直截了当概括本次对话的目标与 ta 将协助推进的具体事项。",
      "4. `avatarStyle` 用于本地参数化生成 8-bit 像素小人头像，请结合你塑造的这位人物气质自由搭配。",
    ];
  }

  const avoidLine =
    usedHumanNames.length > 0
      ? `Already used names (DO NOT reuse or closely mimic): ${usedHumanNames.join(", ")}`
      : "Choose a natural, realistic English first + last name (avoid clichés like John Doe, Jane Doe, or generic AI/Bot labels).";

  return [
    "=== First Substantive Topic Identity Emergence (This Turn Only, Auto-Parsed & Hidden) ===",
    "Reply naturally and concisely to the user first. On a new line at the very end of your response, append a hidden JSON tag (NEVER mention this tag in your visible reply):",
    '<persona_init>{"personName":"Realistic English First Last name","role":"2-4 word specific role title tailored to this exact task","bio":"One concise English sentence describing the goal and how this collaborator helps","avatarStyle":{"hair":"short|long|any","glasses":false,"hat":false,"mood":"happy|calm","bg":"sky|indigo|violet|rose|peach|amber|emerald|teal|cyan|slate"}}</persona_init>',
    "Naming rules:",
    "1. Do NOT use generic boilerplate titles — if a concrete product/project is mentioned (e.g. Nova, Tedcub), prefer `<Product> <2-word function>` (e.g., Nova Launch, Tedcub UI Dev); otherwise focus strictly on the core function without inventing a project name.",
    `2. ${avoidLine}`,
    "3. Write `personName`, `role`, and `bio` strictly in English.",
    "4. `avatarStyle` parametrically generates an 8-bit pixel avatar matching this collaborator's vibe.",
  ];
}

const GREETING_ONLY_RE =
  /^(?:你好|您好|嗨|哈喽|哈啰|在吗|在不在|有人吗|早上好|上午好|下午好|晚上好|早安|晚安|hi|hello|hey|yo|ping|test|测试|喂|嗯|哦|哈哈|hello there|hi there)(?:[呀啊呢哦哈嘛啦吧]+)?[!！?？。.,，~\s]*$/i;

const LEADING_GREETING_RE =
  /^(?:你好|您好|嗨|哈喽|哈啰|在吗|在不在|有人吗|早上好|上午好|下午好|晚上好|早安|晚安|hello there|hi there|hi|hello|hey|yo|喂)(?:[呀啊呢哦哈嘛啦吧]+)?[,，!！?？。.~\s]+/i;

/**
 * Determines whether a user message carries a substantive topic worthy of
 * initializing an unknown persona's permanent identity (avoiding premature
 * naming on greetings like "你好" / "在吗" / "在吗？你好" / "hi").
 */
export function isSubstantiveTopic(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  if (GREETING_ONLY_RE.test(cleaned)) return false;

  // Iteratively strip leading greeting clauses (e.g. "你好呀，在吗？帮我看看架构" or "在吗？你好")
  let remainder = cleaned;
  for (let i = 0; i < 4; i += 1) {
    const next = remainder.replace(LEADING_GREETING_RE, "").trim();
    if (next === remainder) break;
    remainder = next;
    if (!remainder || GREETING_ONLY_RE.test(remainder)) return false;
  }

  if (!remainder) return false;
  if (GREETING_ONLY_RE.test(remainder)) return false;

  // Strip punctuation/whitespace to measure actual content length
  const core = remainder.replace(/[\s\p{P}\p{S}]+/gu, "");
  return core.length >= 4;
}

/**
 * Extracts a crisp, natural 1-line topic summary for sidebar subtitles & segment bookmarks.
 */
export function buildTopicSummary(text: string, maxLen = 28): string {
  const cleaned = text
    .replace(/<persona_init>[\s\S]*?<\/persona_init>/gi, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[@#*_`>~[\]()]/g, " ")
    .replace(
      /^(?:你好|您好|嗨|请问|帮我|请帮我|麻烦|我想|我们|一起|聊聊|看看|讨论一下)[,，：:\s]*/i,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "";
  // Prefer the first clause if it's naturally delimited and sufficiently descriptive
  const firstClause = cleaned.split(/[。！？!?\n]/)[0]?.trim() || cleaned;
  const target = firstClause.length >= 4 ? firstClause : cleaned;
  if (target.length <= maxLen) return target;
  return `${target.slice(0, maxLen - 1).trim()}…`;
}

/**
 * Summarizes a closed (or active) segment into a concise bookmark title + preview snippet.
 */
export function summarizeSegmentTopic(
  messages: ChatMessage[],
  room?: Pick<VirtualRoom, "name" | "runState">,
): { topicSummary: string; previewText?: string } {
  const userMsgs = messages.filter(
    (m) => m.role === "user" && m.content.trim().length > 0,
  );
  const substantiveUsers = userMsgs.filter((m) => isSubstantiveTopic(m.content));
  const primaryList = substantiveUsers.length > 0 ? substantiveUsers : userMsgs;

  // Check if any user message explicitly stated a decision
  const decisionMsg = [...primaryList]
    .reverse()
    .find((m) => /(?:决定|记住|约定|评审|方案)[：:]/.test(m.content));

  const firstTopicMsg = primaryList[0];
  const lastTopicMsg = primaryList[primaryList.length - 1];

  // Check if an assistant message matched a named Master SOP
  const sopMatchMsg = messages.find(
    (m) => m.role === "assistant" && m.meta?.sopActivation?.matchedMasterTitle,
  );

  let topicSummary = "";
  if (firstTopicMsg) {
    topicSummary = buildTopicSummary(firstTopicMsg.content, 26);
  }
  if (!topicSummary && decisionMsg) {
    topicSummary = buildTopicSummary(decisionMsg.content, 26);
  }
  if (!topicSummary && sopMatchMsg?.meta?.sopActivation?.matchedMasterTitle) {
    topicSummary = buildTopicSummary(
      sopMatchMsg.meta.sopActivation.matchedMasterTitle,
      26,
    );
  }
  if (!topicSummary && room?.runState.goal) {
    topicSummary = buildTopicSummary(room.runState.goal, 26);
  }
  if (!topicSummary) {
    topicSummary = messages.length === 0 ? "空白分段" : "常规对话分段";
  }

  const previewSource = lastTopicMsg?.content || firstTopicMsg?.content || "";
  const previewText = previewSource
    ? buildTopicSummary(previewSource, 48)
    : undefined;

  return { topicSummary, previewText };
}

function extractAvatarTraits(raw: unknown): Partial<Omit<PixelAvatarTraits, "seed">> {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<Omit<PixelAvatarTraits, "seed">> = {};
  if (obj.hair === "short" || obj.hair === "long" || obj.hair === "any") {
    out.hair = obj.hair;
  }
  if (typeof obj.glasses === "boolean") out.glasses = obj.glasses;
  if (typeof obj.hat === "boolean") out.hat = obj.hat;
  if (typeof obj.beard === "boolean") out.beard = obj.beard;
  if (obj.mood === "happy" || obj.mood === "calm") out.mood = obj.mood;
  const bgSource =
    typeof obj.bg === "string"
      ? obj.bg
      : typeof obj.palette === "string"
        ? obj.palette
        : undefined;
  const bg = normalizePixelBg(bgSource);
  if (bg) out.bg = bg;
  return out;
}

/**
 * Minimal zero-preset fallback when a substantive topic triggers persona emergence
 * and the model did not emit a valid `<persona_init>` block (e.g. Demo mode or strict models).
 * Deliberately contains ZERO hardcoded job-title tables.
 */
export function inferSubstantivePersonaMeta(
  userText: string,
  _sequenceNumber: number,
  existingNames: string[] = [],
  locale?: AppLocale,
): PersonaInitPayload {
  const effectiveLocale = locale ?? resolveTurnLocale(userText);
  const personName = generateUniqueHumanName(existingNames, effectiveLocale);
  const topic = buildTopicSummary(userText, effectiveLocale === "en" ? 36 : 24);

  if (effectiveLocale === "en") {
    const words = topic
      .replace(/^(?:please|help me|can you|let's|draft|create|write|build|check|review|plan)\s+/i, "")
      .replace(/[^A-Za-z0-9\s-]/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !/^(?:the|for|and|with|this|that|about|into|from)$/i.test(w))
      .slice(0, 2);
    const titleWords = words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
    const role = titleWords.length > 0 ? `${titleWords.join(" ")} Partner` : "Project Partner";
    const name = formatPersonaDisplayName(personName, role, "en");
    const bio = topic
      ? `Collaborates directly on "${topic}" — clarifying goals, shaping plans, and shipping results.`
      : "Collaborates directly on your current task with clarity and momentum.";
    const avatar = createRandomPixelAvatar(personName);
    const systemPrompt = `You are ${name}. ${bio} Communicate directly, naturally, pragmatically, and concisely in English.`;
    return { name, role, bio, avatar, systemPrompt };
  }

  const cleanTopic = topic
    .replace(/^(?:重构|梳理|整理|优化|检查|设计|规划|研究|聊聊|分析)(?:一下|下)?\s*/i, "")
    .replace(/[，。！？、：:；;“”"'《》【】（）()]+/g, " ")
    .trim();
  const chineseHead = cleanTopic.replace(/[A-Za-z0-9\s_-]+/g, "").slice(0, 4);
  const role = chineseHead.length >= 2 ? `${chineseHead}协作者` : "专项协作者";
  const name = formatPersonaDisplayName(personName, role, "zh-CN");
  const bio = topic
    ? `围绕「${topic}」协助梳理目标、推演方案并持续落地`
    : "围绕当前对话目标与你直接高效协作推进";
  const avatar = createRandomPixelAvatar(personName);
  const systemPrompt = `你是「${name}」。${bio}。沟通直接、自然、务实、简洁。`;

  return {
    name,
    role,
    bio,
    avatar,
    systemPrompt,
  };
}

/**
 * Parses `<persona_init>{...}</persona_init>` JSON emitted by the model.
 * Normalizes into `Name · Role` display format and a unique parametric pixel avatar URI.
 */
export function parsePersonaInitPayload(
  rawJson: string,
  fallbackText: string,
  sequenceNumber: number,
  existingNames: string[] = [],
  locale?: AppLocale,
): PersonaInitPayload | null {
  const effectiveLocale = locale ?? resolveTurnLocale(fallbackText);
  const trimmed = rawJson.trim();
  if (!trimmed) return null;
  try {
    // Allow minor markdown codefence wrapping inside tag just in case
    const unfenced = trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    const parsed = JSON.parse(unfenced) as Record<string, unknown>;
    const fallback = inferSubstantivePersonaMeta(
      fallbackText,
      sequenceNumber,
      existingNames,
      effectiveLocale,
    );

    const takenHumans = new Set(
      existingNames
        .flatMap((n) => [n.trim().toLowerCase(), extractPersonNamePart(n).toLowerCase()])
        .filter(Boolean),
    );

    const rawPersonName =
      typeof parsed.personName === "string" ? parsed.personName.trim().slice(0, 24) : "";
    const rawName = typeof parsed.name === "string" ? parsed.name.trim().slice(0, 38) : "";
    const rawRole = typeof parsed.role === "string" ? parsed.role.trim().slice(0, 26) : "";

    if (!rawPersonName && !rawName && !rawRole) return null;

    let personName = rawPersonName;
    let role = rawRole;

    if (!personName && rawName) {
      const split = rawName
        .split(/\s*[·•｜|—–-]\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (split.length >= 2) {
        personName = split[0];
        if (!role) role = split.slice(1).join(" · ").slice(0, 26);
      } else if (!GENERIC_NON_HUMAN_RE.test(rawName) && rawName.length <= (effectiveLocale === "en" ? 20 : 4)) {
        personName = rawName;
      } else {
        // Model emitted only a job title into `name`; keep it as role and pair with a fresh human name
        if (!role) role = rawName.slice(0, 26);
      }
    }

    if (
      !personName ||
      takenHumans.has(personName.toLowerCase()) ||
      GENERIC_NON_HUMAN_RE.test(personName)
    ) {
      personName = generateUniqueHumanName(existingNames, effectiveLocale);
    }

    if (!role) {
      role = fallback.role;
    }

    const name = formatPersonaDisplayName(personName, role, effectiveLocale);

    const bio =
      typeof parsed.bio === "string" && parsed.bio.trim()
        ? parsed.bio.trim().slice(0, 120)
        : fallback.bio;

    const rawAvatar = typeof parsed.avatar === "string" ? parsed.avatar.trim() : "";
    const styleTraits = extractAvatarTraits(parsed.avatarStyle);
    let avatar: string;
    if (isPixelAvatar(rawAvatar)) {
      const parsedTraits = parsePixelAvatar(rawAvatar);
      avatar = parsedTraits
        ? buildPixelAvatarUri({ ...parsedTraits, ...styleTraits })
        : createRandomPixelAvatar(personName, styleTraits);
    } else {
      // Always mint a unique parametric pixel avatar for newly emerged personas
      avatar = createRandomPixelAvatar(personName, styleTraits);
    }
    if (!isValidPersonaAvatar(avatar)) {
      avatar = fallback.avatar;
    }

    const systemPrompt =
      typeof parsed.systemPrompt === "string" && parsed.systemPrompt.trim()
        ? parsed.systemPrompt.trim().slice(0, 300)
        : effectiveLocale === "en"
          ? `You are ${name}. ${bio} Communicate directly, naturally, pragmatically, and concisely in English.`
          : `你是「${name}」。${bio}。沟通直接、自然、务实、简洁。`;

    return { name, role, bio, avatar, systemPrompt };
  } catch {
    return null;
  }
}

const OPEN_TAG = "<persona_init>";
const CLOSE_TAG = "</persona_init>";

/**
 * Real-time streaming filter that strips `<persona_init>...</persona_init>` tags
 * across arbitrary chunk boundaries so raw hidden metadata never flashes in the UI.
 */
export class PersonaInitStreamFilter {
  private pending = "";
  private insideTag = false;
  private tagContent = "";
  private extractedRaw: string | null = null;

  push(chunk: string): string {
    if (!chunk) return "";
    let emit = "";
    let cursor = chunk;

    while (cursor.length > 0) {
      if (!this.insideTag) {
        this.pending += cursor;
        cursor = "";

        const openIdx = this.pending.toLowerCase().indexOf(OPEN_TAG);
        if (openIdx >= 0) {
          emit += this.pending.slice(0, openIdx);
          const afterOpen = this.pending.slice(openIdx + OPEN_TAG.length);
          this.pending = "";
          this.insideTag = true;
          this.tagContent = "";
          cursor = afterOpen;
          continue;
        }

        // Check if tail of pending could be a partial prefix of `<persona_init>` (case-insensitive)
        const holdLen = this.findPartialOpenPrefixLen(this.pending);
        if (holdLen > 0) {
          emit += this.pending.slice(0, this.pending.length - holdLen);
          this.pending = this.pending.slice(this.pending.length - holdLen);
        } else {
          emit += this.pending;
          this.pending = "";
        }
      } else {
        this.tagContent += cursor;
        cursor = "";

        const closeIdx = this.tagContent.toLowerCase().indexOf(CLOSE_TAG);
        if (closeIdx >= 0) {
          this.extractedRaw = this.tagContent.slice(0, closeIdx).trim();
          const afterClose = this.tagContent.slice(closeIdx + CLOSE_TAG.length);
          this.insideTag = false;
          this.tagContent = "";
          cursor = afterClose;
        }
      }
    }

    return emit;
  }

  flush(): { remainingText: string; extractedRaw: string | null } {
    let remainingText = "";
    if (!this.insideTag && this.pending) {
      remainingText = this.pending;
      this.pending = "";
    } else if (this.insideTag) {
      // Unclosed tag at end of stream: try rescuing JSON if complete, never leak tag to user
      const maybeJson = this.tagContent.trim();
      if (maybeJson.startsWith("{") && maybeJson.endsWith("}")) {
        this.extractedRaw = maybeJson;
      }
      this.tagContent = "";
      this.insideTag = false;
    }
    return { remainingText, extractedRaw: this.extractedRaw };
  }

  private findPartialOpenPrefixLen(text: string): number {
    const lower = text.toLowerCase();
    const maxCheck = Math.min(lower.length, OPEN_TAG.length - 1);
    for (let len = maxCheck; len >= 1; len -= 1) {
      if (OPEN_TAG.startsWith(lower.slice(lower.length - len))) {
        return len;
      }
    }
    return 0;
  }
}

/**
 * Strips any `<persona_init>...</persona_init>` (including unclosed trailing blocks)
 * from a complete assistant reply and returns both clean text and extracted raw JSON.
 */
export function extractAndStripPersonaInit(fullText: string): {
  cleanText: string;
  extractedRaw: string | null;
} {
  let extractedRaw: string | null = null;
  let cleanText = fullText.replace(
    /<persona_init>([\s\S]*?)<\/persona_init>/gi,
    (_match, inner: string) => {
      if (!extractedRaw && inner?.trim()) {
        extractedRaw = inner.trim();
      }
      return "";
    },
  );
  // Also strip any unclosed trailing `<persona_init>...`
  const unclosedIdx = cleanText.search(/<persona_init>/i);
  if (unclosedIdx >= 0) {
    const tail = cleanText.slice(unclosedIdx + OPEN_TAG.length).trim();
    if (!extractedRaw && tail.startsWith("{")) {
      const endBrace = tail.lastIndexOf("}");
      if (endBrace > 0) extractedRaw = tail.slice(0, endBrace + 1);
    }
    cleanText = cleanText.slice(0, unclosedIdx);
  }
  return {
    cleanText: cleanText.trimEnd(),
    extractedRaw,
  };
}
