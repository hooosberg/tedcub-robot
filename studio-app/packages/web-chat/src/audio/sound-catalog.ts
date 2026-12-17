export type NotificationSoundId =
  | "muyu"
  | "qing"
  | "lingdang"
  | "nao"
  | "nianzhu"
  | "crystal_chime"
  | "soft_resolve";

export type SoundSlotId = "chatDone" | "scheduleTrigger";

export interface SoundItemDescriptor {
  id: NotificationSoundId;
  category: "meditation" | "minimal";
  labelZh: string;
  labelEn: string;
  subtitleZh: string;
  subtitleEn: string;
  durationLabel: string;
  audioUrl: string;
  iconUrl?: string;
  fallbackGlyph: "sparkles" | "check-circle" | "beads";
}

export interface SoundPreferences {
  enabled: boolean;
  volume: number; // 0.0 .. 1.0
  chatDoneEnabled: boolean;
  chatDoneSound: NotificationSoundId;
  scheduleTriggerEnabled: boolean;
  scheduleTriggerSound: NotificationSoundId;
}

export const DEFAULT_SOUND_PREFERENCES: SoundPreferences = {
  enabled: true,
  volume: 0.72,
  chatDoneEnabled: true,
  chatDoneSound: "muyu",
  scheduleTriggerEnabled: true,
  scheduleTriggerSound: "lingdang",
};

export const BUILTIN_NOTIFICATION_SOUNDS: SoundItemDescriptor[] = [
  {
    id: "muyu",
    category: "meditation",
    labelZh: "木鱼",
    labelEn: "Wooden Fish",
    subtitleZh: "清脆温润 · 禅意轻叩",
    subtitleEn: "Crisp warm wooden tap",
    durationLabel: "1.1s",
    audioUrl: "/sounds/muyu.mp3",
    iconUrl: "/sounds/icons/muyu.webp",
    fallbackGlyph: "sparkles",
  },
  {
    id: "qing",
    category: "meditation",
    labelZh: "青磬",
    labelEn: "Singing Bowl",
    subtitleZh: "空灵余韵 · 颂钵轻鸣",
    subtitleEn: "Resonant singing bowl chime",
    durationLabel: "2.8s",
    audioUrl: "/sounds/qing.mp3",
    iconUrl: "/sounds/icons/qing.webp",
    fallbackGlyph: "sparkles",
  },
  {
    id: "lingdang",
    category: "meditation",
    labelZh: "古铃",
    labelEn: "Temple Bell",
    subtitleZh: "双声清振 · 准点唤醒",
    subtitleEn: "Double handbell alert",
    durationLabel: "1.8s",
    audioUrl: "/sounds/lingdang.mp3",
    iconUrl: "/sounds/icons/lingdang.webp",
    fallbackGlyph: "sparkles",
  },
  {
    id: "nao",
    category: "meditation",
    labelZh: "铙钹",
    labelEn: "Tingsha Cymbals",
    subtitleZh: "清亮泛音 · 定神提振",
    subtitleEn: "Bright Tingsha harmonic",
    durationLabel: "2.5s",
    audioUrl: "/sounds/nao.mp3",
    iconUrl: "/sounds/icons/nao.webp",
    fallbackGlyph: "sparkles",
  },
  {
    id: "nianzhu",
    category: "meditation",
    labelZh: "念珠轻拨",
    labelEn: "Mala Beads",
    subtitleZh: "柔和木珠触感",
    subtitleEn: "Subtle wooden bead click",
    durationLabel: "0.7s",
    audioUrl: "/sounds/nianzhu.mp3",
    fallbackGlyph: "beads",
  },
  {
    id: "crystal_chime",
    category: "minimal",
    labelZh: "流光晶音",
    labelEn: "Crystal Chime",
    subtitleZh: "现代极简 · 透明泛音",
    subtitleEn: "Minimalist glass chime",
    durationLabel: "0.7s",
    audioUrl: "/sounds/crystal_chime.mp3",
    fallbackGlyph: "sparkles",
  },
  {
    id: "soft_resolve",
    category: "minimal",
    labelZh: "柔和落定",
    labelEn: "Soft Resolve",
    subtitleZh: "干净收束 · 轻提示音",
    subtitleEn: "Clean soft completion tone",
    durationLabel: "1.0s",
    audioUrl: "/sounds/soft_resolve.mp3",
    fallbackGlyph: "check-circle",
  },
];

const SOUND_ID_SET = new Set<string>(BUILTIN_NOTIFICATION_SOUNDS.map((s) => s.id));

export function isNotificationSoundId(value: unknown): value is NotificationSoundId {
  return typeof value === "string" && SOUND_ID_SET.has(value);
}

export function getNotificationSound(id: NotificationSoundId): SoundItemDescriptor {
  return (
    BUILTIN_NOTIFICATION_SOUNDS.find((s) => s.id === id) ||
    BUILTIN_NOTIFICATION_SOUNDS[0]
  );
}

export function normalizeSoundPreferences(
  raw?: Partial<SoundPreferences> | null,
): SoundPreferences {
  const volumeRaw =
    typeof raw?.volume === "number" && Number.isFinite(raw.volume)
      ? raw.volume
      : DEFAULT_SOUND_PREFERENCES.volume;
  return {
    enabled:
      typeof raw?.enabled === "boolean"
        ? raw.enabled
        : DEFAULT_SOUND_PREFERENCES.enabled,
    volume: Math.min(1, Math.max(0, Math.round(volumeRaw * 100) / 100)),
    chatDoneEnabled:
      typeof raw?.chatDoneEnabled === "boolean"
        ? raw.chatDoneEnabled
        : DEFAULT_SOUND_PREFERENCES.chatDoneEnabled,
    chatDoneSound: isNotificationSoundId(raw?.chatDoneSound)
      ? raw.chatDoneSound
      : DEFAULT_SOUND_PREFERENCES.chatDoneSound,
    scheduleTriggerEnabled:
      typeof raw?.scheduleTriggerEnabled === "boolean"
        ? raw.scheduleTriggerEnabled
        : DEFAULT_SOUND_PREFERENCES.scheduleTriggerEnabled,
    scheduleTriggerSound: isNotificationSoundId(raw?.scheduleTriggerSound)
      ? raw.scheduleTriggerSound
      : DEFAULT_SOUND_PREFERENCES.scheduleTriggerSound,
  };
}
