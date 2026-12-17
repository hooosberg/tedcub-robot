import React, { useId, useMemo } from "react";
import { createAvatar } from "@dicebear/core";
import * as pixelArt from "@dicebear/pixel-art";
import { Shuffle } from "lucide-react";
import { MANAGER_RING_COLOR, useIsManagerName } from "../utils/manager-registry";
import {
  buildPixelAvatarUri,
  createRandomPixelAvatar,
  isPixelAvatar,
  parsePixelAvatar,
  PIXEL_BG_PALETTES,
  UNKNOWN_PERSONA_AVATAR,
  type Persona,
  type PixelAvatarTraits,
} from "../api";

const SHORT_HAIR_VARIANTS = Array.from(
  { length: 24 },
  (_, i) => `short${String(i + 1).padStart(2, "0")}`,
) as NonNullable<pixelArt.Options["hair"]>;

const LONG_HAIR_VARIANTS = Array.from(
  { length: 21 },
  (_, i) => `long${String(i + 1).padStart(2, "0")}`,
) as NonNullable<pixelArt.Options["hair"]>;

const HAPPY_MOUTHS = Array.from(
  { length: 13 },
  (_, i) => `happy${String(i + 1).padStart(2, "0")}`,
) as NonNullable<pixelArt.Options["mouth"]>;

const CALM_MOUTHS = [
  "happy01",
  "happy02",
  "happy04",
  "happy06",
  "sad01",
  "sad02",
  "sad04",
] as NonNullable<pixelArt.Options["mouth"]>;

const svgCache = new Map<string, string>();
const innerSvgCache = new Map<string, string>();
const MAX_CACHE = 600;

function setBoundedCache(cache: Map<string, string>, key: string, value: string): void {
  if (cache.size >= MAX_CACHE) {
    const firstKey = cache.keys().next().value;
    if (firstKey) cache.delete(firstKey);
  }
  cache.set(key, value);
}

function buildPixelAvatarOptions(
  traits: PixelAvatarTraits,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    seed: traits.seed,
    backgroundColor: traits.bg ? [traits.bg] : ["dbeafe"],
    clip: false,
    accessoriesProbability: 18,
    glassesProbability:
      traits.glasses === true ? 100 : traits.glasses === false ? 0 : 28,
    hatProbability: traits.hat === true ? 100 : traits.hat === false ? 0 : 18,
    beardProbability: traits.beard === true ? 100 : traits.beard === false ? 0 : 12,
    ...extra,
  };

  if (traits.hair === "short") {
    options.hair = SHORT_HAIR_VARIANTS;
  } else if (traits.hair === "long") {
    options.hair = LONG_HAIR_VARIANTS;
  }

  if (traits.mood === "happy") {
    options.mouth = HAPPY_MOUTHS;
  } else if (traits.mood === "calm") {
    options.mouth = CALM_MOUTHS;
  }

  return options;
}

export function renderPixelAvatarDataUri(avatarUri: string): string | null {
  const traits = parsePixelAvatar(avatarUri);
  if (!traits) return null;

  const cacheKey = avatarUri.trim();
  const cached = svgCache.get(cacheKey);
  if (cached) return cached;

  const dataUri = createAvatar(pixelArt, buildPixelAvatarOptions(traits, { size: 64 })).toDataUri();
  setBoundedCache(svgCache, cacheKey, dataUri);
  return dataUri;
}

/**
 * Renders pure inner SVG shapes (`<rect>` / `<path>` / optional `<mask>`) for inline `<svg>`.
 * Inline SVG avoids WKWebView's `SVGImage` (`<img src="data:image/svg+xml">`) buffer eviction
 * that leaves idle sidebar avatar boxes blank after occlusion/pane hiding.
 */
export function renderPixelAvatarInnerSvg(avatarUri: string): string | null {
  const traits = parsePixelAvatar(avatarUri);
  if (!traits) return null;

  const cacheKey = avatarUri.trim();
  const cached = innerSvgCache.get(cacheKey);
  if (cached) return cached;

  const rawSvg = createAvatar(pixelArt, buildPixelAvatarOptions(traits)).toString();
  const inner = rawSvg
    .replace(/<metadata[\s\S]*?<\/metadata>/g, "")
    .replace(/^<svg[^>]*>/i, "")
    .replace(/<\/svg>\s*$/i, "")
    .trim();
  if (!inner) return null;

  setBoundedCache(innerSvgCache, cacheKey, inner);
  return inner;
}

function scopeSvgIds(innerSvg: string, scopeId: string): string {
  if (!innerSvg.includes('id="')) return innerSvg;
  return innerSvg
    .replace(/\bid="([^"]+)"/g, `id="${scopeId}-$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${scopeId}-$1)`);
}

/** Crisp 8-bit mystery question-mark pixel avatar for uninitialized draft personas. */
function MysteryPixelSvg({ className = "h-full w-full" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      className={className}
      aria-label="待定身份"
    >
      <rect width="16" height="16" fill="#eef2f6" />
      <rect x="5" y="3" width="6" height="1" fill="#64748b" />
      <rect x="4" y="4" width="2" height="2" fill="#64748b" />
      <rect x="10" y="4" width="2" height="3" fill="#64748b" />
      <rect x="8" y="7" width="3" height="1" fill="#64748b" />
      <rect x="7" y="8" width="2" height="2" fill="#64748b" />
      <rect x="7" y="12" width="2" height="2" fill="#64748b" />
    </svg>
  );
}

export function PersonaAvatar({
  avatar,
  name,
  unknown = false,
  className = "h-9 w-9 rounded-xl",
  emojiClassName = "text-lg",
  hideManagerRing = false,
}: {
  avatar?: string;
  name?: string;
  unknown?: boolean;
  className?: string;
  emojiClassName?: string;
  /** Tiny mosaic tiles (group grid) skip the red 主管 ring. */
  hideManagerRing?: boolean;
}) {
  const rawUid = useId();
  const idScope = useMemo(() => `px-${rawUid.replace(/[^a-zA-Z0-9_-]/g, "")}`, [rawUid]);
  const isManager = useIsManagerName(hideManagerRing ? undefined : name);
  // 主管 = red ring (inline box-shadow wins over any caller-supplied ring-* utility, drawn outside overflow-hidden).
  const managerStyle = isManager ? { boxShadow: `0 0 0 2px ${MANAGER_RING_COLOR}` } : undefined;
  const isMystery = unknown || !avatar || avatar.trim() === UNKNOWN_PERSONA_AVATAR;
  const pixelInnerSvg = useMemo(() => {
    if (isMystery || !avatar || !isPixelAvatar(avatar)) return null;
    const raw = renderPixelAvatarInnerSvg(avatar);
    return raw ? scopeSvgIds(raw, idScope) : null;
  }, [avatar, idScope, isMystery]);

  if (isMystery) {
    return (
      <div
        title={isManager ? "主管" : undefined}
        style={managerStyle}
        className={`relative flex shrink-0 items-center justify-center overflow-hidden bg-slate-100 ring-1 ring-slate-200/70 ${className}`}
      >
        <MysteryPixelSvg />
      </div>
    );
  }

  if (pixelInnerSvg) {
    return (
      <div
        title={isManager ? "主管" : undefined}
        style={managerStyle}
        className={`relative flex shrink-0 items-center justify-center overflow-hidden bg-slate-100 ring-1 ring-slate-200/70 ${className}`}
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          shapeRendering="crispEdges"
          className="h-full w-full select-none"
          role="img"
          aria-label={name || "像素头像"}
          dangerouslySetInnerHTML={{ __html: pixelInnerSvg }}
        />
      </div>
    );
  }

  // Backward compatibility for legacy Emoji avatars & group icons
  return (
    <div
      title={isManager ? "主管" : undefined}
      style={managerStyle}
      className={`relative flex shrink-0 items-center justify-center overflow-hidden bg-slate-100 ring-1 ring-slate-200/70 ${className}`}
    >
      <span className={`leading-none select-none ${emojiClassName}`}>{avatar}</span>
    </div>
  );
}

/** 2×2 WeChat-style group avatar grid supporting mixed pixel avatars & legacy emojis. */
export function GroupAvatarGrid({
  personas,
  fallbackIcon = "👥",
  className = "h-9 w-9 rounded-xl",
}: {
  personas: Persona[];
  fallbackIcon?: string;
  className?: string;
}) {
  const members = personas.slice(0, 4);
  if (members.length === 0) {
    return (
      <PersonaAvatar avatar={fallbackIcon} className={className} emojiClassName="text-lg" />
    );
  }
  return (
    <div
      className={`relative grid shrink-0 grid-cols-2 grid-rows-2 gap-[1.5px] overflow-hidden bg-slate-200/80 p-[1.5px] ring-1 ring-slate-200/80 ${className}`}
    >
      {members.map((p) => (
        <PersonaAvatar
          key={p.id}
          avatar={p.avatar}
          name={p.name}
          unknown={p.profileInitialized === false}
          className="h-full w-full rounded-[3px] ring-0"
          emojiClassName="text-[10px]"
          hideManagerRing
        />
      ))}
    </div>
  );
}

/**
 * Interactive CryptoPunks-style pixel avatar generator & trait tweaker
 * for PersonaProfileModal and ChatSettingsDialog.
 */
export function PixelAvatarEditor({
  value,
  seedHint,
  onChange,
}: {
  value: string;
  seedHint?: string;
  onChange: (nextUri: string) => void;
}) {
  const traits: PixelAvatarTraits = useMemo(() => {
    const parsed = parsePixelAvatar(value);
    if (parsed) return parsed;
    return parsePixelAvatar(createRandomPixelAvatar(seedHint || "px"))!;
  }, [value, seedHint]);

  const updateTraits = (patch: Partial<PixelAvatarTraits>) => {
    const next: PixelAvatarTraits = {
      ...traits,
      ...patch,
    };
    onChange(buildPixelAvatarUri(next));
  };

  const handleReroll = () => {
    onChange(
      createRandomPixelAvatar(seedHint || "px", {
        hair: traits.hair,
        glasses: traits.glasses,
        hat: traits.hat,
        mood: traits.mood,
      }),
    );
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/80 p-3">
      <div className="flex items-center gap-3">
        <PersonaAvatar
          avatar={isPixelAvatar(value) ? value : buildPixelAvatarUri(traits)}
          className="h-14 w-14 rounded-xl shadow-xs"
          emojiClassName="text-2xl"
        />
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium text-slate-700">参数化像素形象</div>
          <div className="mt-0.5 text-[11px] text-slate-400">
            本地 8-bit 离线生成，可一键换脸或微调特征
          </div>
          <button
            type="button"
            onClick={handleReroll}
            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 shadow-2xs transition hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700"
          >
            <Shuffle className="h-3 w-3" />
            随机换一张脸
          </button>
        </div>
      </div>

      {/* Hair + Accessories toggles */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            { id: "any", label: "发型随机" },
            { id: "short", label: "短发" },
            { id: "long", label: "长发" },
          ] as const
        ).map((item) => {
          const active = (traits.hair || "any") === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => updateTraits({ hair: item.id === "any" ? undefined : item.id })}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                active
                  ? "bg-slate-900 text-white"
                  : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
              }`}
            >
              {item.label}
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => updateTraits({ glasses: traits.glasses ? false : true })}
          className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
            traits.glasses
              ? "bg-blue-600 text-white"
              : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
          }`}
        >
          👓 眼镜
        </button>

        <button
          type="button"
          onClick={() => updateTraits({ hat: traits.hat ? false : true })}
          className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
            traits.hat
              ? "bg-blue-600 text-white"
              : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100"
          }`}
        >
          🧢 帽子
        </button>
      </div>

      {/* Background palette */}
      <div className="flex items-center gap-1.5">
        <span className="text-[10.5px] text-slate-400">底色</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {PIXEL_BG_PALETTES.map((p) => {
            const active = traits.bg === p.hex;
            return (
              <button
                key={p.id}
                type="button"
                title={p.label}
                onClick={() => updateTraits({ bg: p.hex })}
                className={`h-5 w-5 rounded-md transition ${
                  active ? "scale-110 ring-2 ring-slate-900 ring-offset-1" : "ring-1 ring-slate-300/80 hover:scale-105"
                }`}
                style={{ backgroundColor: `#${p.hex}` }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
