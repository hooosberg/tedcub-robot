export interface EmojiCategory {
  id: string;
  label: string;
  emojis: string[];
}

export const UNKNOWN_PERSONA_AVATAR = "❔";
export const PIXEL_AVATAR_PREFIX = "pixel:";

export interface PixelAvatarTraits {
  seed: string;
  hair?: "short" | "long" | "any";
  glasses?: boolean;
  hat?: boolean;
  beard?: boolean;
  mood?: "happy" | "calm";
  /** 6-char hex without # (e.g. "dbeafe") */
  bg?: string;
}

export const PIXEL_BG_PALETTES: Array<{ id: string; label: string; hex: string }> = [
  { id: "sky", label: "晴空蓝", hex: "dbeafe" },
  { id: "indigo", label: "雾靛蓝", hex: "e0e7ff" },
  { id: "violet", label: "丁香紫", hex: "ede9fe" },
  { id: "rose", label: "樱花粉", hex: "fce7f3" },
  { id: "peach", label: "暖杏橙", hex: "ffedd5" },
  { id: "amber", label: "奶油黄", hex: "fef3c7" },
  { id: "emerald", label: "薄荷绿", hex: "dcfce7" },
  { id: "teal", label: "青瓷绿", hex: "ccfbf1" },
  { id: "cyan", label: "冰川青", hex: "cffafe" },
  { id: "slate", label: "复古灰", hex: "e2e8f0" },
];

const PALETTE_NAME_TO_HEX: Record<string, string> = Object.fromEntries(
  PIXEL_BG_PALETTES.map((p) => [p.id, p.hex]),
);

function hashString32(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function normalizePixelBg(input?: string): string | undefined {
  if (!input) return undefined;
  const cleaned = input.trim().toLowerCase().replace(/^#/, "");
  if (PALETTE_NAME_TO_HEX[cleaned]) return PALETTE_NAME_TO_HEX[cleaned];
  if (/^[0-9a-f]{6}$/.test(cleaned)) return cleaned;
  return undefined;
}

export function isPixelAvatar(input: string | undefined): boolean {
  if (!input) return false;
  return input.trim().startsWith(PIXEL_AVATAR_PREFIX) && input.trim().length > PIXEL_AVATAR_PREFIX.length;
}

export function buildPixelAvatarUri(traits: PixelAvatarTraits): string {
  const safeSeed = (traits.seed || "persona")
    .trim()
    .replace(/[?&#\s]+/g, "-")
    .slice(0, 64) || "persona";
  const params = new URLSearchParams();
  if (traits.hair === "short" || traits.hair === "long") {
    params.set("hair", traits.hair);
  }
  if (typeof traits.glasses === "boolean") {
    params.set("glasses", traits.glasses ? "1" : "0");
  }
  if (typeof traits.hat === "boolean") {
    params.set("hat", traits.hat ? "1" : "0");
  }
  if (typeof traits.beard === "boolean") {
    params.set("beard", traits.beard ? "1" : "0");
  }
  if (traits.mood === "happy" || traits.mood === "calm") {
    params.set("mood", traits.mood);
  }
  const hex = normalizePixelBg(traits.bg);
  if (hex) {
    params.set("bg", hex);
  }
  const qs = params.toString();
  return `${PIXEL_AVATAR_PREFIX}${safeSeed}${qs ? `?${qs}` : ""}`;
}

export function parsePixelAvatar(input: string | undefined): PixelAvatarTraits | null {
  if (!isPixelAvatar(input)) return null;
  const raw = input!.trim().slice(PIXEL_AVATAR_PREFIX.length);
  const qIdx = raw.indexOf("?");
  const seed = (qIdx >= 0 ? raw.slice(0, qIdx) : raw).trim();
  if (!seed) return null;
  const traits: PixelAvatarTraits = { seed };
  if (qIdx >= 0) {
    const params = new URLSearchParams(raw.slice(qIdx + 1));
    const hair = params.get("hair");
    if (hair === "short" || hair === "long" || hair === "any") traits.hair = hair;
    const glasses = params.get("glasses");
    if (glasses === "1" || glasses === "true") traits.glasses = true;
    else if (glasses === "0" || glasses === "false") traits.glasses = false;
    const hat = params.get("hat");
    if (hat === "1" || hat === "true") traits.hat = true;
    else if (hat === "0" || hat === "false") traits.hat = false;
    const beard = params.get("beard");
    if (beard === "1" || beard === "true") traits.beard = true;
    else if (beard === "0" || beard === "false") traits.beard = false;
    const mood = params.get("mood");
    if (mood === "happy" || mood === "calm") traits.mood = mood;
    const bg = normalizePixelBg(params.get("bg") || undefined);
    if (bg) traits.bg = bg;
  }
  if (!traits.bg) {
    const idx = hashString32(seed) % PIXEL_BG_PALETTES.length;
    traits.bg = PIXEL_BG_PALETTES[idx].hex;
  }
  return traits;
}

export function createRandomPixelAvatar(
  seedHint = "px",
  overrides?: Partial<Omit<PixelAvatarTraits, "seed">>,
): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const stamp = Date.now().toString(36).slice(-4);
  const cleanHint = seedHint
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "")
    .slice(0, 16);
  const seed = `${cleanHint || "px"}-${stamp}${rand}`;
  const bg =
    normalizePixelBg(overrides?.bg) ||
    PIXEL_BG_PALETTES[hashString32(seed) % PIXEL_BG_PALETTES.length].hex;
  return buildPixelAvatarUri({
    seed,
    hair: overrides?.hair,
    glasses: overrides?.glasses,
    hat: overrides?.hat,
    beard: overrides?.beard,
    mood: overrides?.mood,
    bg,
  });
}

export const EMOJI_AVATAR_CATEGORIES: EmojiCategory[] = [
  {
    id: "roles",
    label: "人物职业",
    emojis: [
      "🧑‍💻",
      "👩‍🔬",
      "🧑‍🎨",
      "🧑‍💼",
      "🕵️",
      "🧙",
      "🥷",
      "👨‍🏫",
      "👩‍⚖️",
      "🧑‍🚀",
      "👷",
      "🧑‍🍳",
      "🧑‍⚕️",
      "🧑‍🔧",
      "🦸",
      "🧝",
    ],
  },
  {
    id: "craft",
    label: "职能工具",
    emojis: [
      "🧭",
      "🏗️",
      "⚡",
      "🛠️",
      "🚀",
      "🎬",
      "📐",
      "📊",
      "🔬",
      "🛡️",
      "📝",
      "🎯",
      "⚙️",
      "💡",
      "📡",
      "⚖️",
    ],
  },
  {
    id: "animals",
    label: "动物灵物",
    emojis: [
      "🦉",
      "🦊",
      "🐺",
      "🦁",
      "🐙",
      "🐬",
      "🦅",
      "🐝",
      "🐢",
      "🐱",
      "🐶",
      "🐼",
      "🦄",
      "🐉",
      "🦋",
      "🦖",
    ],
  },
  {
    id: "symbols",
    label: "风格符号",
    emojis: [
      "✨",
      "🧠",
      "🔥",
      "💎",
      "🌶️",
      "🧩",
      "🪐",
      "🌊",
      "🌿",
      "🎭",
      "🤖",
      "👾",
    ],
  },
];

export const ALL_PERSONA_AVATARS: string[] = EMOJI_AVATAR_CATEGORIES.flatMap(
  (c) => c.emojis,
);

export const GROUP_ICON_PRESETS: string[] = [
  "👥",
  "🏛️",
  "🚀",
  "🚢",
  "🎪",
  "🌐",
  "🗂️",
  "📦",
  "🛰️",
  "🤝",
  "📢",
  "🧩",
  "🎯",
  "⚡",
  "🔥",
  "✨",
];

export function isValidAvatarEmoji(input: string | undefined): boolean {
  if (!input) return false;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 12) return false;
  if (trimmed === UNKNOWN_PERSONA_AVATAR) return false;
  // Accept anything in our library or any non-ASCII emoji grapheme
  if (ALL_PERSONA_AVATARS.includes(trimmed) || GROUP_ICON_PRESETS.includes(trimmed)) {
    return true;
  }
  return /\p{Extended_Pictographic}/u.test(trimmed);
}

export function isValidPersonaAvatar(input: string | undefined): boolean {
  if (!input) return false;
  const trimmed = input.trim();
  if (!trimmed || trimmed === UNKNOWN_PERSONA_AVATAR) return false;
  if (isPixelAvatar(trimmed)) {
    return parsePixelAvatar(trimmed) !== null;
  }
  return isValidAvatarEmoji(trimmed);
}
