import type { TurnTrace } from "./diagnostics.js";
import type { ModelTokenOverride } from "./types.js";

/**
 * Standard soft-rollover token presets exposed in the Token Optimization UI.
 * Hard limit = 1.5x softLimit; Emergency in-turn watermark = max(1.35x hardLimit, 120K).
 */
export const TOKEN_LIMIT_PRESETS = [16000, 32000, 60000, 90000, 120000] as const;
export type TokenLimitPreset = (typeof TOKEN_LIMIT_PRESETS)[number];

export type RolloverSoftTokenMode = "auto" | "manual";

export interface ModelTokenProfile {
  /** Whether the provider/model matched a known family in our sweet-spot table. */
  matched: boolean;
  /** Matched model family display label (e.g. "Gemini", "Claude", "OpenAI GPT / Codex", "DeepSeek", "Ollama Local"). */
  familyLabel: string;
  /** Recommended soft segment rollover limit (null when unknown -> never force-override). */
  recommendedSoftTokenLimit: TokenLimitPreset | null;
  /** Derived hard rollover limit (1.5x soft) when matched. */
  recommendedHardTokenLimit: number | null;
  /** Reference context window tier for concise UI explanation. */
  contextTier: "large-200k+" | "mid-64k-128k" | "local-compact" | "unknown";
  /** Reference public API input price ($ per 1M input tokens) for conservative cost estimation. */
  referenceInputUsdPer1M: number;
  /** Reference public API output price ($ per 1M output tokens) for raw API-value estimation. */
  referenceOutputUsdPer1M: number;
  /** Provider-specific prompt cache read multiplier (e.g. 0.05 = 95% off, 0.10 = 90% off, 0.25 = 75% off). */
  referenceCacheReadMultiplier: number;
  /** Concise reason in Chinese & English for UI display. */
  reasonZh: string;
  reasonEn: string;
}

interface ModelProfileRule {
  id: string;
  familyLabel: string;
  providerMatch?: RegExp;
  modelMatch?: RegExp;
  recommendedSoftTokenLimit: TokenLimitPreset;
  contextTier: ModelTokenProfile["contextTier"];
  referenceInputUsdPer1M: number;
  referenceOutputUsdPer1M: number;
  referenceCacheReadMultiplier: number;
  reasonZh: string;
  reasonEn: string;
}

interface ModelPricingOverride {
  match: RegExp;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  cacheReadMultiplier: number;
}

/**
 * Strip free/promo suffixes (e.g. `:free`, `-free`, `/free`) before pricing lookup
 * so free-tier and local models are still valued at their cloud API market-equivalent rates.
 */
function normalizeModelForPricing(model: string): string {
  return model.replace(/(?:[:/\-_])free\b/gi, "").trim();
}

function isFreeSuffixModel(model: string): boolean {
  return /(?:^|[:/\-_])free\b/i.test(model);
}

/**
 * Fine-grained public API reference pricing table (zero network dependency, declarative, capability-tier rates).
 * All figures are conservative Reference Market-Value Estimates for optional cost-savings display.
 * Free-tier and local/open-weight models are intentionally mapped to their cloud API market-equivalent
 * rates so users can see the true market value of every token consumed.
 */
const FINE_GRAINED_PRICING: ModelPricingOverride[] = [
  // Google Gemini families & capability tiers
  { match: /\bgemini-robotics-er\b/i, inputUsdPer1M: 0.3, outputUsdPer1M: 2.5, cacheReadMultiplier: 0.1 },
  { match: /\bgemini-.*flash\b/i, inputUsdPer1M: 0.3, outputUsdPer1M: 2.5, cacheReadMultiplier: 0.1 },
  { match: /\bgemini-.*pro\b/i, inputUsdPer1M: 1.25, outputUsdPer1M: 10.0, cacheReadMultiplier: 0.1 },
  { match: /\bgemini\b/i, inputUsdPer1M: 1.5, outputUsdPer1M: 10.0, cacheReadMultiplier: 0.1 },
  // Anthropic Claude families (Opus / Sonnet / Haiku)
  { match: /\bclaude-.*opus\b/i, inputUsdPer1M: 5.0, outputUsdPer1M: 25.0, cacheReadMultiplier: 0.1 },
  { match: /\bclaude-.*sonnet\b/i, inputUsdPer1M: 3.0, outputUsdPer1M: 15.0, cacheReadMultiplier: 0.1 },
  { match: /\bclaude-.*haiku\b/i, inputUsdPer1M: 0.8, outputUsdPer1M: 4.0, cacheReadMultiplier: 0.1 },
  // OpenAI GPT / Codex families
  { match: /\b(?:gpt-5|codex)\b/i, inputUsdPer1M: 2.0, outputUsdPer1M: 10.0, cacheReadMultiplier: 0.1 },
  { match: /\bgpt-4(?:o)?\b/i, inputUsdPer1M: 2.5, outputUsdPer1M: 10.0, cacheReadMultiplier: 0.25 },
  // Generic frontier / flagship tier fallback
  { match: /\b(?:frontier|flagship)\b/i, inputUsdPer1M: 4.0, outputUsdPer1M: 20.0, cacheReadMultiplier: 0.05 },
  // DeepSeek official API baseline
  { match: /\bdeepseek\b/i, inputUsdPer1M: 0.28, outputUsdPer1M: 0.42, cacheReadMultiplier: 0.1 },
  // Ultra-scale open-weight models (405B / 550B / 671B / Ultra hosted API market rate)
  { match: /\b(?:ultra|405b|550b|671b)\b/i, inputUsdPer1M: 1.0, outputUsdPer1M: 3.0, cacheReadMultiplier: 0.1 },
  // Compact / Flash / Lightning / Mini / Nano / Lite market tier
  { match: /\b(?:flash|lightning|mini|nano|lite)\b/i, inputUsdPer1M: 0.3, outputUsdPer1M: 1.5, cacheReadMultiplier: 0.1 },
  // Small open-weight / local-class models (Gemma / Phi / 3B–14B hosted API market rate)
  { match: /\b(?:gemma|functiongemma|phi|3b|4b|7b|8b|9b|12b|14b)\b/i, inputUsdPer1M: 0.2, outputUsdPer1M: 0.6, cacheReadMultiplier: 0.1 },
  // Mid/Large open-weight & CN flagship models (Qwen / GLM / Kimi / Llama / Mistral / Nemotron / MiMo)
  { match: /\b(?:qwen|glm-?[45]|kimi|moonshot|minimax|doubao|hunyuan|llama|mistral|mixtral|nemotron|mimo|muse|32b|70b|72b|120b)\b/i, inputUsdPer1M: 0.5, outputUsdPer1M: 1.5, cacheReadMultiplier: 0.1 },
];

/**
 * Declarative known-model sweet-spot table (Layer 2A).
 *
 * Design principles:
 * - Only match well-understood mainstream model families & local compact runtimes.
 * - Unknown / custom models return `matched: false` so Tedcub never guesses or overrides user config.
 * - All reference prices are conservative public API input baselines solely for optional savings estimation.
 */
const MODEL_PROFILE_RULES: ModelProfileRule[] = [
  // 1. Local Ollama runtime (typically 8k-32k effective context on consumer hardware)
  {
    id: "ollama-local",
    familyLabel: "Ollama Local",
    providerMatch: /^ollama$/i,
    recommendedSoftTokenLimit: 16000,
    contextTier: "local-compact",
    referenceInputUsdPer1M: 0.2,
    referenceOutputUsdPer1M: 0.6,
    referenceCacheReadMultiplier: 0.1,
    reasonZh: "本地部署窗口偏紧凑，16K 软切 / 24K 硬切可保持流畅不卡顿",
    reasonEn: "Compact local context window; 16K soft / 24K hard keeps inference fast",
  },
  // 2. Anthropic Claude (200k standard / 1M long-context 2x cliff)
  {
    id: "claude",
    familyLabel: "Claude",
    providerMatch: /^claude-cli$/i,
    modelMatch: /\bclaude\b/i,
    recommendedSoftTokenLimit: 60000,
    contextTier: "large-200k+",
    referenceInputUsdPer1M: 3.0,
    referenceOutputUsdPer1M: 15.0,
    referenceCacheReadMultiplier: 0.1,
    reasonZh: "200K 级长上下文存在高价悬崖，60K 软切 / 90K 硬切命中 U 型甜点区",
    reasonEn: "60K soft / 90K hard stays in the U-curve sweet spot well below the 200K pricing cliff",
  },
  // 2.5. Google Gemini Robotics-ER native direct API (131k window, Flash-class pricing)
  {
    id: "gemini-robotics",
    familyLabel: "Gemini Robotics-ER",
    providerMatch: /^gemini-robotics$/i,
    modelMatch: /\bgemini-robotics-er\b/i,
    recommendedSoftTokenLimit: 60000,
    contextTier: "mid-64k-128k",
    referenceInputUsdPer1M: 0.3,
    referenceOutputUsdPer1M: 2.5,
    referenceCacheReadMultiplier: 0.1,
    reasonZh: "Gemini Robotics-ER 原生直连具身模型（131K 窗口），60K 软切配合历史帧瘦身与前缀缓存最优",
    reasonEn: "Gemini Robotics-ER native embodied API (131K window); 60K soft limit maximizes prefix cache hits",
  },
  // 3. Google Gemini (200k-1M window with >200k 2x pricing cliff)
  {
    id: "gemini",
    familyLabel: "Gemini",
    providerMatch: /^gemini-cli$/i,
    modelMatch: /\bgemini\b/i,
    recommendedSoftTokenLimit: 60000,
    contextTier: "large-200k+",
    referenceInputUsdPer1M: 2.0,
    referenceOutputUsdPer1M: 12.0,
    referenceCacheReadMultiplier: 0.1,
    reasonZh: "避开 200K 长上下文 2× 计费悬崖，60K 软切 / 90K 硬切兼顾缓存命中与速度",
    reasonEn: "Avoids the >200K 2x pricing cliff while maximizing cross-turn KV cache reuse",
  },
  // 4. OpenAI GPT / Codex / o-series
  {
    id: "openai-gpt",
    familyLabel: "OpenAI GPT / Codex",
    providerMatch: /^codex-cli$/i,
    modelMatch: /\b(?:gpt-[45](?:o)?|codex|o1|o3|o4)\b/i,
    recommendedSoftTokenLimit: 60000,
    contextTier: "large-200k+",
    referenceInputUsdPer1M: 2.0,
    referenceOutputUsdPer1M: 10.0,
    referenceCacheReadMultiplier: 0.1,
    reasonZh: "128K–400K 主流大模型，60K 软切 / 90K 硬切平衡缓存复用与注意力精度",
    reasonEn: "60K soft / 90K hard balances KV cache reuse with high reasoning accuracy",
  },
  // 5. DeepSeek (64K–128K context)
  {
    id: "deepseek",
    familyLabel: "DeepSeek",
    modelMatch: /\bdeepseek\b/i,
    recommendedSoftTokenLimit: 32000,
    contextTier: "mid-64k-128k",
    referenceInputUsdPer1M: 0.28,
    referenceOutputUsdPer1M: 0.42,
    referenceCacheReadMultiplier: 0.1,
    reasonZh: "64K–128K 档位模型，32K 软切 / 48K 硬切可有效防止中后段注意力衰减",
    reasonEn: "32K soft / 48K hard prevents mid-context degradation on 64K-128K windows",
  },
  // 6. Qwen / GLM / Kimi / Moonshot / MiniMax (64K–128K mainstream)
  {
    id: "cn-flagship-128k",
    familyLabel: "Qwen / GLM / Kimi",
    modelMatch: /\b(?:qwen|glm-?[45]|kimi|moonshot|minimax|doubao|hunyuan)\b/i,
    recommendedSoftTokenLimit: 32000,
    contextTier: "mid-64k-128k",
    referenceInputUsdPer1M: 0.5,
    referenceOutputUsdPer1M: 1.5,
    referenceCacheReadMultiplier: 0.1,
    reasonZh: "64K–128K 档位模型，32K 软切 / 48K 硬切兼顾响应速度与长文准确度",
    reasonEn: "32K soft / 48K hard keeps response snappy and avoids long-context drift",
  },
];

/**
 * Resolve recommended token sweet-spot profile for a given provider + model.
 * Note: Specific model name patterns take priority over generic CLI provider names
 * (e.g. running Claude via gemini-cli/agy or running DeepSeek via openai-compatible).
 */
export function resolveModelTokenProfile(
  provider?: string | null,
  model?: string | null,
): ModelTokenProfile {
  const p = String(provider || "").trim();
  const m = String(model || "").trim();
  const pricingName = m ? normalizeModelForPricing(m) : "";
  const finePricing = pricingName
    ? FINE_GRAINED_PRICING.find((entry) => entry.match.test(pricingName))
    : undefined;

  // Ollama local runtime always wins for context sweet-spot, while still resolving cloud-API market value
  if (/^ollama$/i.test(p)) {
    const r = MODEL_PROFILE_RULES[0];
    return {
      matched: true,
      familyLabel: r.familyLabel,
      recommendedSoftTokenLimit: r.recommendedSoftTokenLimit,
      recommendedHardTokenLimit: Math.ceil(r.recommendedSoftTokenLimit * 1.5),
      contextTier: r.contextTier,
      referenceInputUsdPer1M: finePricing ? finePricing.inputUsdPer1M : r.referenceInputUsdPer1M,
      referenceOutputUsdPer1M: finePricing ? finePricing.outputUsdPer1M : r.referenceOutputUsdPer1M,
      referenceCacheReadMultiplier: finePricing
        ? finePricing.cacheReadMultiplier
        : r.referenceCacheReadMultiplier,
      reasonZh: r.reasonZh,
      reasonEn: r.reasonEn,
    };
  }

  // Prefer explicit model-name matching first (works across gateways like ZenGate / NineRouter / OpenAI-compatible)
  if (m) {
    for (const rule of MODEL_PROFILE_RULES) {
      if (rule.modelMatch && rule.modelMatch.test(m)) {
        return {
          matched: true,
          familyLabel: rule.familyLabel,
          recommendedSoftTokenLimit: rule.recommendedSoftTokenLimit,
          recommendedHardTokenLimit: Math.ceil(rule.recommendedSoftTokenLimit * 1.5),
          contextTier: rule.contextTier,
          referenceInputUsdPer1M: finePricing ? finePricing.inputUsdPer1M : rule.referenceInputUsdPer1M,
          referenceOutputUsdPer1M: finePricing ? finePricing.outputUsdPer1M : rule.referenceOutputUsdPer1M,
          referenceCacheReadMultiplier: finePricing
            ? finePricing.cacheReadMultiplier
            : rule.referenceCacheReadMultiplier,
          reasonZh: rule.reasonZh,
          reasonEn: rule.reasonEn,
        };
      }
    }
  }

  // Fallback to known first-party CLI providers when model string is omitted/generic
  if (p) {
    for (const rule of MODEL_PROFILE_RULES) {
      if (rule.providerMatch && rule.providerMatch.test(p)) {
        return {
          matched: true,
          familyLabel: rule.familyLabel,
          recommendedSoftTokenLimit: rule.recommendedSoftTokenLimit,
          recommendedHardTokenLimit: Math.ceil(rule.recommendedSoftTokenLimit * 1.5),
          contextTier: rule.contextTier,
          referenceInputUsdPer1M: finePricing ? finePricing.inputUsdPer1M : rule.referenceInputUsdPer1M,
          referenceOutputUsdPer1M: finePricing ? finePricing.outputUsdPer1M : rule.referenceOutputUsdPer1M,
          referenceCacheReadMultiplier: finePricing
            ? finePricing.cacheReadMultiplier
            : rule.referenceCacheReadMultiplier,
          reasonZh: rule.reasonZh,
          reasonEn: rule.reasonEn,
        };
      }
    }
  }

  const fallbackInputUsd = isFreeSuffixModel(m) ? 0.5 : 1.5;
  const fallbackOutputUsd = isFreeSuffixModel(m) ? 1.5 : 6.0;

  return {
    matched: false,
    familyLabel: m || p || "Unknown",
    recommendedSoftTokenLimit: null,
    recommendedHardTokenLimit: null,
    contextTier: "unknown",
    referenceInputUsdPer1M: finePricing ? finePricing.inputUsdPer1M : fallbackInputUsd,
    referenceOutputUsdPer1M: finePricing ? finePricing.outputUsdPer1M : fallbackOutputUsd,
    referenceCacheReadMultiplier: finePricing ? finePricing.cacheReadMultiplier : 0.1,
    reasonZh: "未收录模型，保持当前配置不做自动覆盖",
    reasonEn: "Unrecognized model; keeping your current limit without auto-override",
  };
}

export type EffectiveTokenLimitSource = "calibrated" | "manual" | "builtin" | "fallback";

/**
 * Canonical lookup key for binding calibrated or manually chosen limits to a specific provider + model.
 */
export function buildModelTokenKey(provider?: string | null, model?: string | null): string {
  const p = String(provider || "").trim().toLowerCase() || "default";
  const m = String(model || "").trim().toLowerCase() || "default";
  return `${p}::${m}`;
}

export function normalizeModelTokenOverrideMap(
  raw: unknown,
): Record<string, ModelTokenOverride> {
  const result: Record<string, ModelTokenOverride> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = String(key || "").trim().toLowerCase();
    if (!cleanKey || !entry || typeof entry !== "object") continue;
    const obj = entry as Partial<ModelTokenOverride>;
    if (
      typeof obj.softTokenLimit !== "number" ||
      !Number.isFinite(obj.softTokenLimit) ||
      obj.softTokenLimit < 4000
    ) {
      continue;
    }
    const clamped = Math.max(4000, Math.min(128000, Math.round(obj.softTokenLimit)));
    const source: "calibrated" | "manual" =
      obj.source === "calibrated" ? "calibrated" : "manual";
    const updatedAt =
      typeof obj.updatedAt === "string" && obj.updatedAt.trim()
        ? obj.updatedAt.trim()
        : new Date().toISOString();
    const note =
      typeof obj.note === "string" && obj.note.trim()
        ? obj.note.trim().slice(0, 160)
        : undefined;
    result[cleanKey] = {
      softTokenLimit: clamped,
      updatedAt,
      source,
      ...(note ? { note } : {}),
    };
  }
  return result;
}

/**
 * Generalized EOQ optimal rollover prediction (docs/29):
 *   L* = (P_shared + P_rewrite) + sqrt(2 * (beta - alpha) * g * P_rewrite / alpha)
 * Maps continuous L* to Tedcub's 5 discrete presets with safety guardrails:
 *   - Guardrail A: hardLimit (1.5 * soft) strictly < cliffLimit (200K -> soft cap 120K)
 *   - Guardrail B: mid-64k-128k cap 32K; local-compact cap 16K
 *   - Guardrail C: when 60K vs adjacent preset cost delta < 5%, prefer conservative 60K
 */
export interface EoqCalibrationPrediction {
  continuousOptimalTokens: number;
  recommendedPreset: TokenLimitPreset;
  hardLimitTokens: number;
  presetCosts: Array<{
    preset: TokenLimitPreset;
    hardLimit: number;
    equivTokensPerStep: number;
    deltaVsBestPct: number;
  }>;
}

export function computeGeneralizedEoqPrediction(params: {
  pShared?: number;
  pRewrite: number;
  avgStepGrowth: number;
  cacheReadMult?: number;
  cacheWriteMult?: number;
  cliffLimit?: number | null;
  cliffMultiplier?: number;
  contextTier?: ModelTokenProfile["contextTier"];
}): EoqCalibrationPrediction {
  const pShared = Math.max(0, Number(params.pShared) || 0);
  const pRewrite = Math.max(1_000, Number(params.pRewrite) || 22_000);
  const g = Math.max(300, Number(params.avgStepGrowth) || 2_139);
  const alpha = Math.max(0.01, Math.min(1, Number(params.cacheReadMult ?? 0.1)));
  const beta = Math.max(alpha + 0.05, Number(params.cacheWriteMult ?? 1.0));
  const cliffLimit = params.cliffLimit === null ? 0 : Math.max(0, Number(params.cliffLimit ?? 200_000));
  const cliffMult = Math.max(1, Number(params.cliffMultiplier ?? 2.0));

  const continuousOptimalTokens = Math.round(
    pShared + pRewrite + Math.sqrt((2 * (beta - alpha) * g * pRewrite) / alpha),
  );

  // Guardrails A & B: allowed discrete presets
  const maxAllowedSoft =
    params.contextTier === "local-compact"
      ? 16000
      : params.contextTier === "mid-64k-128k"
        ? 32000
        : cliffLimit > 0
          ? Math.floor((cliffLimit - 1) / 1.5)
          : 120000;

  const allowedPresets = TOKEN_LIMIT_PRESETS.filter((p) => p <= maxAllowedSoft);
  const candidates: TokenLimitPreset[] =
    allowedPresets.length > 0 ? [...allowedPresets] : [TOKEN_LIMIT_PRESETS[0]];

  // Discrete average per-step equivalent input cost for each preset across a 500-step session
  const rawCosts = candidates.map((preset) => {
    const hardLimit = Math.ceil(preset * 1.5);
    const startDepth = pShared + pRewrite;
    const stepsPerSeg = Math.max(1, Math.round(Math.max(g, preset - startDepth) / g));
    let totalCost = 0;
    const totalSteps = 500;
    let stepInSeg = 0;
    for (let s = 0; s < totalSteps; s += 1) {
      const depth = startDepth + stepInSeg * g;
      const mult = cliffLimit > 0 && depth > cliffLimit ? cliffMult : 1.0;
      if (stepInSeg === 0) {
        totalCost += (pShared * alpha + pRewrite * beta) * mult;
      } else {
        totalCost += ((depth - g) * alpha + g) * mult;
      }
      stepInSeg += 1;
      if (stepInSeg >= stepsPerSeg || startDepth + stepInSeg * g >= hardLimit) {
        stepInSeg = 0;
      }
    }
    return {
      preset,
      hardLimit,
      equivTokensPerStep: Math.round(totalCost / totalSteps),
    };
  });

  const bestCost = Math.min(...rawCosts.map((c) => c.equivTokensPerStep));
  const presetCosts = rawCosts.map((c) => ({
    ...c,
    deltaVsBestPct: bestCost > 0 ? Number((((c.equivTokensPerStep - bestCost) / bestCost) * 100).toFixed(2)) : 0,
  }));

  const bestEntry = presetCosts.reduce((a, b) =>
    b.equivTokensPerStep < a.equivTokensPerStep ? b : a,
  );
  // Guardrail C: U-curve flat valley preference -> favor 60K when within 5% of optimal
  const sixty = presetCosts.find((c) => c.preset === 60000);
  const recommendedPreset =
    sixty && sixty.deltaVsBestPct <= 5.0 && bestEntry.preset > 60000
      ? 60000
      : bestEntry.preset;

  return {
    continuousOptimalTokens,
    recommendedPreset,
    hardLimitTokens: Math.ceil(recommendedPreset * 1.5),
    presetCosts,
  };
}

export interface ModelTraceTelemetry {
  provider: string;
  model: string;
  modelKey: string;
  sampleTurns: number;
  enoughSamples: boolean;
  medianDepthTokens: number;
  avgFirstStepTokens: number;
  avgStepGrowthTokens: number;
  cacheHitRate: number;
  cliffHits: number;
  rolloverCount: number;
}

/**
 * Summarize real local trace telemetry for a specific `provider::model` (read-only, zero token cost)
 * to feed the one-click calibration partner with ground-truth measurements.
 */
export function summarizeModelTraceTelemetry(
  traces: TurnTrace[],
  provider?: string | null,
  model?: string | null,
): ModelTraceTelemetry {
  const pNorm = String(provider || "").trim().toLowerCase();
  const mNorm = String(model || "").trim().toLowerCase();
  const modelKey = buildModelTokenKey(provider, model);

  const matched = traces
    .filter((t) => {
      const tp = String(t.engineMode || "").trim().toLowerCase();
      const tm = String(t.model || "").trim().toLowerCase();
      if (mNorm && tm) {
        if (tm === mNorm && (!pNorm || tp === pNorm)) return true;
        return false;
      }
      return Boolean(pNorm && tp === pNorm);
    })
    .sort((a, b) => (Date.parse(a.timestamp || "") || 0) - (Date.parse(b.timestamp || "") || 0));

  const depths: number[] = [];
  const firstStepDepths: number[] = [];
  const stepGrowths: number[] = [];
  const lastDepthBySeg = new Map<string, number>();

  let freshSum = 0;
  let cacheSum = 0;
  let cliffHits = 0;
  let rolloverCount = 0;

  for (const t of matched) {
    const cs = t.contextStats;
    const fresh = Math.max(0, Number(cs?.inputTokens) || 0);
    const cache = Math.max(0, Number(cs?.cacheReadTokens) || 0);
    const out = Math.max(0, Number(cs?.outputTokens) || 0);
    const tools = Array.isArray(t.toolEvents) ? t.toolEvents.length : 0;
    const calls = Math.max(1, tools + 1);
    const prompt = fresh + cache;
    if (prompt <= 0) continue;

    freshSum += fresh;
    cacheSum += cache;
    if (t.rolloverTriggered) rolloverCount += 1;

    const depth = prompt / calls;
    depths.push(depth);
    if (depth > 200_000) cliffHits += 1;

    const segKey = `${t.roomId || "r"}::${t.segmentId || "seg"}`;
    const prevDepth = lastDepthBySeg.get(segKey);
    if (prevDepth === undefined) {
      firstStepDepths.push(depth);
    } else {
      const delta = depth - prevDepth;
      if (delta > 150 && delta < 40_000) {
        stepGrowths.push(delta / calls);
      } else {
        const est = Math.min(18_000, Math.max(400, out * 1.5 + tools * 500)) / calls;
        stepGrowths.push(est);
      }
    }
    lastDepthBySeg.set(segKey, depth);
  }

  depths.sort((a, b) => a - b);
  const medianDepthTokens =
    depths.length > 0 ? Math.round(depths[Math.floor(depths.length * 0.5)]) : 0;
  const avgFirstStepTokens =
    firstStepDepths.length > 0
      ? Math.round(firstStepDepths.reduce((s, v) => s + v, 0) / firstStepDepths.length)
      : 0;
  const avgStepGrowthTokens =
    stepGrowths.length > 0
      ? Math.round(stepGrowths.reduce((s, v) => s + v, 0) / stepGrowths.length)
      : 0;
  const totalPrompt = freshSum + cacheSum;
  const cacheHitRate = totalPrompt > 0 ? Number((cacheSum / totalPrompt).toFixed(4)) : 0;

  return {
    provider: String(provider || "").trim() || "default",
    model: String(model || "").trim() || "default",
    modelKey,
    sampleTurns: depths.length,
    enoughSamples: depths.length >= 6,
    medianDepthTokens,
    avgFirstStepTokens,
    avgStepGrowthTokens,
    cacheHitRate,
    cliffHits,
    rolloverCount,
  };
}

/**
 * Compute effective soft token limit with per-model override priority (docs/29):
 * 1. If `modelTokenOverrides[provider::model]` exists -> ALWAYS apply that model's latest calibrated/bound limit.
 * 2. Else if `mode === "auto"` and matched in built-in sweet-spot table -> apply built-in optimal preset.
 * 3. Else -> keep `configuredLimit` without overriding unknown/manual settings.
 */
export function resolveEffectiveSoftTokenLimit(params: {
  mode: RolloverSoftTokenMode;
  configuredLimit: number;
  provider?: string | null;
  model?: string | null;
  modelTokenOverrides?: Record<string, ModelTokenOverride> | null;
}): {
  effectiveLimit: number;
  profile: ModelTokenProfile;
  modelKey: string;
  activeOverride: ModelTokenOverride | null;
  source: EffectiveTokenLimitSource;
} {
  const profile = resolveModelTokenProfile(params.provider, params.model);
  const modelKey = buildModelTokenKey(params.provider, params.model);
  const overrideEntry = params.modelTokenOverrides?.[modelKey];
  if (
    overrideEntry &&
    typeof overrideEntry.softTokenLimit === "number" &&
    Number.isFinite(overrideEntry.softTokenLimit) &&
    overrideEntry.softTokenLimit >= 4000
  ) {
    const clamped = Math.max(4000, Math.min(128000, Math.round(overrideEntry.softTokenLimit)));
    return {
      effectiveLimit: clamped,
      profile,
      modelKey,
      activeOverride: { ...overrideEntry, softTokenLimit: clamped },
      source: overrideEntry.source === "calibrated" ? "calibrated" : "manual",
    };
  }
  if (params.mode === "auto" && profile.matched && profile.recommendedSoftTokenLimit) {
    return {
      effectiveLimit: profile.recommendedSoftTokenLimit,
      profile,
      modelKey,
      activeOverride: null,
      source: "builtin",
    };
  }
  return {
    effectiveLimit: params.configuredLimit,
    profile,
    modelKey,
    activeOverride: null,
    source: params.mode === "manual" ? "manual" : "fallback",
  };
}
