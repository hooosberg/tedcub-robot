import crypto from "node:crypto";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type Model,
  type TextContent,
  type ThinkingContent,
  type Tool,
  type ToolCall,
  type ToolResultMessage,
} from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";

export const DEFAULT_GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const DEFAULT_GEMINI_ROBOTICS_MODEL = "gemini-robotics-er-2-preview";

export type GeminiThinkingLevel = "minimal" | "low" | "medium" | "high";
export type GeminiThinkingMode = "auto" | GeminiThinkingLevel;

export interface Gemini2DPoint {
  label: string;
  /** Normalized [y, x] on 0..1000 scale (Gemini Robotics-ER convention). */
  pointYx: [number, number];
  /** Normalized [x, y] on 0..1 scale. */
  normUv: [number, number];
  /** Image pixel coordinates [u, v]. */
  pixelUv: [number, number];
}

export interface VisualAnchorLike {
  anchor_id: string;
  label?: string;
  ref_hint?: string;
  pixel_uv?: [number, number];
  norm_uv?: [number, number];
  gemini_point_yx?: [number, number];
  est_world_xy?: [number, number];
  est_world_z?: number;
  est_depth_m?: number;
}

export interface GroundedSpatialPoint {
  point: Gemini2DPoint;
  anchorId: string | null;
  refHint: string | null;
  anchorLabel: string | null;
  normDistance: number | null;
  estWorldXy: [number, number] | null;
  estWorldZ: number | null;
  matched: boolean;
}

export interface GeminiTurnTelemetry {
  thinkingLevels: Record<string, number>;
  thoughtsTokens: number;
  totalPromptTokens: number;
  totalCacheReadTokens: number;
  explicitCacheName?: string;
  spatialPointsCount: number;
  stepCount: number;
  lastThinkingLevel?: GeminiThinkingLevel;
}

export interface GeminiRoboticsStreamOptions {
  apiKey?: string;
  baseUrl?: string;
  thinkingMode?: GeminiThinkingMode;
  temperature?: number;
  maxOutputTokens?: number;
  /** Enable optional explicit v1beta/cachedContents creation when prefix >= explicitCacheMinChars. */
  explicitCache?: boolean;
  explicitCacheMinChars?: number;
  explicitCacheTtlSeconds?: number;
  /** Min incremental chars before rolling explicit cache checkpoint forward on long multi-step turns (default 12000). */
  checkpointMinDeltaChars?: number;
  /** Optional shared cache manager across turns in a segment. */
  cacheManager?: GeminiContextCacheManager;
  /** Optional telemetry accumulator for TurnTrace.roboticsStats. */
  telemetry?: GeminiTurnTelemetry;
  /** Injectable fetch for offline unit tests. */
  fetchImpl?: typeof fetch;
}

/**
 * Resolves the Gemini API key strictly from runtime config or environment variables.
 * Never hardcodes or logs any secret.
 */
export function resolveGeminiApiKey(configuredKey?: string): string {
  const direct = (configuredKey || "").trim();
  if (direct) return direct;
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    ""
  ).trim();
}

export function normalizeGeminiBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl || "").trim();
  if (!raw) return DEFAULT_GEMINI_API_BASE;
  return raw.replace(/\/+$/, "");
}

export function createEmptyGeminiTurnTelemetry(): GeminiTurnTelemetry {
  return {
    thinkingLevels: {},
    thoughtsTokens: 0,
    totalPromptTokens: 0,
    totalCacheReadTokens: 0,
    spatialPointsCount: 0,
    stepCount: 0,
  };
}

/**
 * Parses Gemini Robotics-ER 2D spatial pointing JSON outputs (`[{"point": [y, x], "label": "..."}]`),
 * normalized to 0..1000 in `[y, x]` order, and maps them to image pixel `(u, v)` coordinates.
 */
export function parseGemini2DPoints(
  text: string,
  imageWidth = 640,
  imageHeight = 480,
): Gemini2DPoint[] {
  if (!text || !text.includes("point")) return [];
  const candidates: string[] = [];
  const fencedRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fencedRe.exec(text)) !== null) {
    if (m[1]?.trim()) candidates.push(m[1].trim());
  }
  const trimmed = text.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    candidates.push(trimmed);
  }
  const inlineArrayRe = /\[\s*\{[\s\S]*?"point"\s*:\s*\[\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\][\s\S]*?\}\s*\]/g;
  while ((m = inlineArrayRe.exec(text)) !== null) {
    candidates.push(m[0]);
  }

  const out: Gemini2DPoint[] = [];
  const seen = new Set<string>();

  const pushItem = (item: unknown) => {
    if (!item || typeof item !== "object") return;
    const obj = item as Record<string, unknown>;
    const pt = obj.point;
    if (!Array.isArray(pt) || pt.length < 2) return;
    const yRaw = Number(pt[0]);
    const xRaw = Number(pt[1]);
    if (!Number.isFinite(yRaw) || !Number.isFinite(xRaw)) return;
    const y = Math.max(0, Math.min(1000, yRaw));
    const x = Math.max(0, Math.min(1000, xRaw));
    const label = typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : "point";
    const key = `${label}:${Math.round(y)}:${Math.round(x)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const normU = Number((x / 1000).toFixed(4));
    const normV = Number((y / 1000).toFixed(4));
    out.push({
      label,
      pointYx: [Math.round(y), Math.round(x)],
      normUv: [normU, normV],
      pixelUv: [Math.round(normU * imageWidth), Math.round(normV * imageHeight)],
    });
  };

  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) pushItem(item);
      } else if (parsed && typeof parsed === "object") {
        const rec = parsed as Record<string, unknown>;
        if (Array.isArray(rec.points)) {
          for (const item of rec.points) pushItem(item);
        } else {
          pushItem(rec);
        }
      }
    } catch {
      // ignore malformed JSON fragments
    }
  }
  return out;
}

/**
 * Aligns Gemini Robotics-ER 2D normalized `[y, x]` points onto MuJoCo onboard visual anchors.
 */
export function ground2DPointsToAnchors(
  points: Gemini2DPoint[],
  anchors: VisualAnchorLike[],
  maxNormDistance = 0.16,
  imageWidth = 640,
  imageHeight = 480,
): GroundedSpatialPoint[] {
  return points.map((point) => {
    let bestAnchor: VisualAnchorLike | null = null;
    let bestDist = Infinity;
    for (const anchor of anchors) {
      let au: number | null = null;
      let av: number | null = null;
      if (Array.isArray(anchor.gemini_point_yx) && anchor.gemini_point_yx.length >= 2) {
        av = Number(anchor.gemini_point_yx[0]) / 1000;
        au = Number(anchor.gemini_point_yx[1]) / 1000;
      } else if (Array.isArray(anchor.norm_uv) && anchor.norm_uv.length >= 2) {
        au = Number(anchor.norm_uv[0]);
        av = Number(anchor.norm_uv[1]);
      } else if (Array.isArray(anchor.pixel_uv) && anchor.pixel_uv.length >= 2) {
        au = Number(anchor.pixel_uv[0]) / Math.max(1, imageWidth);
        av = Number(anchor.pixel_uv[1]) / Math.max(1, imageHeight);
      }
      if (au === null || av === null || !Number.isFinite(au) || !Number.isFinite(av)) continue;
      const dist = Math.hypot(point.normUv[0] - au, point.normUv[1] - av);
      if (dist < bestDist) {
        bestDist = dist;
        bestAnchor = anchor;
      }
    }
    const matched = Boolean(bestAnchor && bestDist <= maxNormDistance);
    return {
      point,
      anchorId: matched && bestAnchor ? bestAnchor.anchor_id : null,
      refHint: matched && bestAnchor ? bestAnchor.ref_hint ?? null : null,
      anchorLabel: matched && bestAnchor ? bestAnchor.label ?? null : null,
      normDistance: Number.isFinite(bestDist) ? Number(bestDist.toFixed(4)) : null,
      estWorldXy: matched && bestAnchor && bestAnchor.est_world_xy ? bestAnchor.est_world_xy : null,
      estWorldZ: matched && bestAnchor && typeof bestAnchor.est_world_z === "number" ? bestAnchor.est_world_z : null,
      matched,
    };
  });
}

const ERROR_RECOVERY_RE =
  /"ok"\s*:\s*false|payload_dropped|tilt_guard|collision|obstacle_path|unreachable|stale_observation|andon|blocked|failed|timeout|error_domain|fault_layer/i;

const ROUTINE_EXEC_TOOLS = new Set([
  "robot_gripper",
  "robot_move_to",
  "robot_motor_command",
  "robot_drive_wheels",
  "robot_check",
  "skill_approach_and_grasp",
  "skill_safe_transfer",
  "skill_navigate_to",
  "skill_drive_heading",
  "tedcub_robot_env",
]);

function extractToolResultText(msg: ToolResultMessage): string {
  if (!Array.isArray(msg.content)) return "";
  return msg.content
    .map((c) => (c.type === "text" ? c.text : ""))
    .filter(Boolean)
    .join("\n");
}

function toolResultHasImage(msg: ToolResultMessage): boolean {
  return Array.isArray(msg.content) && msg.content.some((c) => c.type === "image");
}

/**
 * Dynamic tiered thinking selector for Gemini Robotics-ER:
 * - Step 0 (initial global plan) or any error / obstacle / drop recovery -> `high`
 * - First visual observation frame -> `high` (spatial grounding); subsequent visual frames -> `medium`
 * - After `skill_verify_task` passed -> `minimal` (fast final summary)
 * - Routine successful cerebellum execution (`tedcub_robot_act` ok=true) -> `low` (or `minimal` right after `skill_safe_transfer`)
 */
export function selectDynamicThinkingLevel(
  context: Context,
  stepIndex: number,
  modeOverride?: GeminiThinkingMode,
): { level: GeminiThinkingLevel; reason: string } {
  const envOverride = (process.env.TEDCUB_GEMINI_THINKING_MODE || "").trim().toLowerCase();
  const mode = (modeOverride || (envOverride as GeminiThinkingMode) || "auto") as GeminiThinkingMode;
  if (mode === "minimal" || mode === "low" || mode === "medium" || mode === "high") {
    return { level: mode, reason: `override:${mode}` };
  }

  if (stepIndex === 0) {
    return { level: "high", reason: "initial_global_planning" };
  }

  // Inspect trailing tool results from the most recent execution step
  const trailingToolResults: ToolResultMessage[] = [];
  for (let i = context.messages.length - 1; i >= 0; i -= 1) {
    const m = context.messages[i];
    if (m.role === "toolResult") {
      trailingToolResults.push(m as ToolResultMessage);
    } else {
      break;
    }
  }

  if (trailingToolResults.length === 0) {
    return { level: "medium", reason: "followup_user_turn" };
  }

  // 1) Any failure, collision, drop, tilt_guard, or narrow-passage fault -> HIGH reasoning
  //    (Exception: routine `navigation_incomplete` multi-segment continuation without drop/tip -> LOW)
  for (const tr of trailingToolResults) {
    const txt = extractToolResultText(tr);
    if (
      /navigation_incomplete/i.test(txt) &&
      !/payload_dropped|tipped_over|ik_unreachable|grasp_failed/i.test(txt)
    ) {
      return { level: "low", reason: "nav_continue" };
    }
    if (tr.isError || ERROR_RECOVERY_RE.test(txt)) {
      return { level: "high", reason: `recovery:${tr.toolName}` };
    }
  }

  // 2) Verification passed -> MINIMAL for snappy final response
  for (const tr of trailingToolResults) {
    const txt = extractToolResultText(tr);
    if (
      (tr.toolName === "skill_verify_task" || (tr.toolName === "tedcub_robot_act" && txt.includes('"passed":true'))) &&
      /"passed"\s*:\s*true/i.test(txt)
    ) {
      return { level: "minimal", reason: "verify_passed_summary" };
    }
  }

  // 3) Visual observation frames -> HIGH on first observation in turn, MEDIUM on subsequent frames
  const hasObserve = trailingToolResults.some(
    (tr) => tr.toolName === "tedcub_robot_observe" || tr.toolName === "robot_observe" || toolResultHasImage(tr),
  );
  if (hasObserve) {
    const priorObserveCount = context.messages.filter(
      (m) => m.role === "toolResult" && ((m as ToolResultMessage).toolName === "tedcub_robot_observe" || (m as ToolResultMessage).toolName === "robot_observe"),
    ).length;
    if (priorObserveCount <= 1) {
      return { level: "high", reason: "first_visual_spatial_grounding" };
    }
    return { level: "medium", reason: "visual_regrounding" };
  }

  // 4) Routine successful cerebellum execution -> LOW (or MINIMAL after safe_transfer before verify)
  for (const tr of trailingToolResults) {
    const txt = extractToolResultText(tr);
    if (tr.toolName === "tedcub_robot_act") {
      if (txt.includes('"released":true') || txt.includes('"skill":"skill_safe_transfer"')) {
        return { level: "minimal", reason: "post_transfer_verify" };
      }
      return { level: "low", reason: "routine_cerebellum_step" };
    }
    if (ROUTINE_EXEC_TOOLS.has(tr.toolName)) {
      return { level: "low", reason: `routine:${tr.toolName}` };
    }
  }

  return { level: "low", reason: "default_step" };
}

/**
 * Builds the Gemini `thinkingConfig` object while strictly respecting the API rule:
 * NEVER set `thinkingLevel` and `thinkingBudget` together (causes 400 Bad Request).
 */
export function buildGeminiThinkingConfig(
  modelId: string,
  level: GeminiThinkingLevel,
): Record<string, unknown> {
  const lower = (modelId || "").toLowerCase();
  const usesLegacyBudget =
    lower.startsWith("gemini-2.5") || lower.includes("robotics-er-1.5");
  if (usesLegacyBudget) {
    const budgetMap: Record<GeminiThinkingLevel, number> = {
      minimal: 0,
      low: 256,
      medium: 1024,
      high: 4096,
    };
    const cfg: Record<string, unknown> = { thinkingBudget: budgetMap[level] };
    if (level !== "minimal") {
      cfg.includeThoughts = true;
    }
    return cfg;
  }
  const cfg: Record<string, unknown> = { thinkingLevel: level };
  if (level !== "minimal") {
    cfg.includeThoughts = true;
  }
  return cfg;
}

const GEMINI_TYPE_MAP: Record<string, string> = {
  object: "OBJECT",
  string: "STRING",
  number: "NUMBER",
  integer: "INTEGER",
  boolean: "BOOLEAN",
  array: "ARRAY",
};

/**
 * Sanitizes TypeBox / JSON Schema definitions into valid Gemini v1beta Schema objects.
 */
export function sanitizeGeminiSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object") {
    return { type: "OBJECT", properties: {} };
  }
  const src = schema as Record<string, unknown>;

  // Simplify anyOf / oneOf unions (common in TypeBox Optional/Union schemas)
  if (Array.isArray(src.anyOf) && src.anyOf.length > 0) {
    const nonNull = src.anyOf.filter(
      (s) => !(s && typeof s === "object" && (s as Record<string, unknown>).type === "null"),
    );
    const chosen = nonNull[0] || src.anyOf[0];
    const base = sanitizeGeminiSchema(chosen);
    if (typeof src.description === "string" && !base.description) {
      base.description = src.description;
    }
    return base;
  }
  if (Array.isArray(src.oneOf) && src.oneOf.length > 0) {
    const nonNull = src.oneOf.filter(
      (s) => !(s && typeof s === "object" && (s as Record<string, unknown>).type === "null"),
    );
    const chosen = nonNull[0] || src.oneOf[0];
    const base = sanitizeGeminiSchema(chosen);
    if (typeof src.description === "string" && !base.description) {
      base.description = src.description;
    }
    return base;
  }

  const out: Record<string, unknown> = {};
  let rawType = typeof src.type === "string" ? src.type.toLowerCase() : "";
  if (Array.isArray(src.type)) {
    const firstNonNull = src.type.find((t) => typeof t === "string" && t !== "null");
    rawType = typeof firstNonNull === "string" ? firstNonNull.toLowerCase() : "string";
  }
  if (!rawType) {
    if (src.properties) rawType = "object";
    else if (src.items) rawType = "array";
    else if (src.enum || src.const !== undefined) rawType = "string";
    else rawType = "object";
  }
  out.type = GEMINI_TYPE_MAP[rawType] || "STRING";

  if (typeof src.description === "string" && src.description.trim()) {
    out.description = src.description.trim();
  }
  if (src.const !== undefined) {
    out.enum = [String(src.const)];
    out.type = "STRING";
  } else if (Array.isArray(src.enum) && src.enum.length > 0) {
    out.enum = src.enum.map((v) => String(v));
    out.type = "STRING";
  }

  if (out.type === "OBJECT") {
    const propsOut: Record<string, unknown> = {};
    if (src.properties && typeof src.properties === "object" && !Array.isArray(src.properties)) {
      for (const [k, v] of Object.entries(src.properties as Record<string, unknown>)) {
        propsOut[k] = sanitizeGeminiSchema(v);
      }
    }
    out.properties = propsOut;
    if (Array.isArray(src.required) && src.required.length > 0) {
      const validReq = src.required
        .map((r) => String(r))
        .filter((r) => Object.prototype.hasOwnProperty.call(propsOut, r));
      if (validReq.length > 0) {
        out.required = validReq;
      }
    }
  } else if (out.type === "ARRAY") {
    out.items = src.items ? sanitizeGeminiSchema(src.items) : { type: "STRING" };
  }

  return out;
}

export function buildGeminiFunctionDeclarations(tools?: Tool[]): Array<Record<string, unknown>> {
  if (!tools || tools.length === 0) return [];
  return tools.map((t) => ({
    name: t.name,
    description: t.description || t.name,
    parameters: sanitizeGeminiSchema(t.parameters),
  }));
}

export interface GeminiContentPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { id?: string; name: string; args: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}

export interface GeminiContentMessage {
  role: "user" | "model";
  parts: GeminiContentPart[];
}

/**
 * Converts Pi-Agent conversation messages into Gemini v1beta `contents[]`:
 * - Merges adjacent `user` turns (including multiple parallel `toolResult`s) to keep strict user/model alternation.
 * - Preserves `thoughtSignature` on `functionCall` parts (or uses official skip sentinel for older cross-turn calls).
 * - Preserves inline camera PNG images on `toolResult` messages alongside `functionResponse`.
 */
export function convertContextToGeminiContents(
  context: Context,
  thoughtSignatures: Map<string, string>,
): GeminiContentMessage[] {
  const out: GeminiContentMessage[] = [];

  const pushTurn = (role: "user" | "model", parts: GeminiContentPart[]) => {
    if (parts.length === 0) return;
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      out.push({ role, parts: [...parts] });
    }
  };

  for (const msg of context.messages) {
    if (msg.role === "user") {
      const parts: GeminiContentPart[] = [];
      if (typeof msg.content === "string") {
        if (msg.content.trim()) parts.push({ text: msg.content });
      } else if (Array.isArray(msg.content)) {
        for (const blk of msg.content) {
          if (blk.type === "text" && blk.text) {
            parts.push({ text: blk.text });
          } else if (blk.type === "image" && blk.data) {
            parts.push({
              inlineData: {
                mimeType: blk.mimeType || "image/png",
                data: blk.data,
              },
            });
          }
        }
      }
      pushTurn("user", parts.length > 0 ? parts : [{ text: " " }]);
      continue;
    }

    if (msg.role === "assistant") {
      const parts: GeminiContentPart[] = [];
      let assignedSigToFirstCall = false;
      for (const blk of msg.content) {
        if (blk.type === "text" && blk.text) {
          parts.push({ text: blk.text });
        } else if (blk.type === "toolCall") {
          const sig =
            thoughtSignatures.get(blk.id) ||
            (!assignedSigToFirstCall ? "skip_thought_signature_validator" : undefined);
          if (sig) assignedSigToFirstCall = true;
          const fcPart: GeminiContentPart = {
            functionCall: {
              ...(blk.id ? { id: blk.id } : {}),
              name: blk.name,
              args: (blk.arguments || {}) as Record<string, unknown>,
            },
            ...(sig ? { thoughtSignature: sig } : {}),
          };
          parts.push(fcPart);
        }
      }
      if (parts.length > 0) {
        pushTurn("model", parts);
      }
      continue;
    }

    if (msg.role === "toolResult") {
      const tr = msg as ToolResultMessage;
      const parts: GeminiContentPart[] = [];
      const textBody = extractToolResultText(tr);
      let parsedPayload: Record<string, unknown>;
      try {
        const parsed = JSON.parse(textBody) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedPayload = parsed as Record<string, unknown>;
        } else {
          parsedPayload = { result: parsed };
        }
      } catch {
        parsedPayload = { result: textBody || (tr.isError ? "error" : "ok") };
      }
      if (tr.isError && parsedPayload.ok === undefined) {
        parsedPayload = { ok: false, ...parsedPayload };
      }

      parts.push({
        functionResponse: {
          ...(tr.toolCallId ? { id: tr.toolCallId } : {}),
          name: tr.toolName,
          response: parsedPayload,
        },
      });

      if (Array.isArray(tr.content)) {
        for (const blk of tr.content) {
          if (blk.type === "image" && blk.data) {
            parts.push({
              inlineData: {
                mimeType: blk.mimeType || "image/png",
                data: blk.data,
              },
            });
          }
        }
      }
      pushTurn("user", parts);
    }
  }

  return out;
}

interface ExplicitCacheEntry {
  cacheName: string;
  expiresAtMs: number;
}

/**
 * Manages optional explicit Gemini v1beta Context Caching (`cachedContents`) keyed by SHA-256 of
 * `(model, systemInstruction, functionDeclarations)`. Automatically falls back to Gemini's native
 * implicit Context Caching when prefix size is below threshold or explicit creation fails.
 */
export class GeminiContextCacheManager {
  private readonly entries = new Map<string, ExplicitCacheEntry>();
  private readonly disabledForModel = new Set<string>();

  computePrefixKey(
    modelId: string,
    systemPrompt: string,
    functionDeclarations: Array<Record<string, unknown>>,
    prefixContents?: GeminiContentMessage[],
  ): string {
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          modelId,
          systemPrompt,
          functionDeclarations,
          ...(prefixContents && prefixContents.length > 0 ? { prefixContents } : {}),
        }),
      )
      .digest("hex");
  }

  async maybeGetOrCreate(opts: {
    baseUrl: string;
    apiKey: string;
    modelId: string;
    systemPrompt: string;
    functionDeclarations: Array<Record<string, unknown>>;
    prefixContents?: GeminiContentMessage[];
    minChars: number;
    ttlSeconds: number;
    fetchImpl: typeof fetch;
    signal?: AbortSignal;
  }): Promise<string | undefined> {
    if (this.disabledForModel.has(opts.modelId)) return undefined;
    const prefixContentsLen = opts.prefixContents ? JSON.stringify(opts.prefixContents).length : 0;
    const prefixChars =
      opts.systemPrompt.length + JSON.stringify(opts.functionDeclarations).length + prefixContentsLen;
    if (prefixChars < opts.minChars) return undefined;

    const key = this.computePrefixKey(
      opts.modelId,
      opts.systemPrompt,
      opts.functionDeclarations,
      opts.prefixContents,
    );
    const existing = this.entries.get(key);
    if (existing && existing.expiresAtMs > Date.now() + 30_000) {
      return existing.cacheName;
    }

    try {
      const body: Record<string, unknown> = {
        model: `models/${opts.modelId}`,
        ttl: `${Math.max(60, Math.floor(opts.ttlSeconds))}s`,
        ...(opts.systemPrompt
          ? { systemInstruction: { parts: [{ text: opts.systemPrompt }] } }
          : {}),
        ...(opts.functionDeclarations.length > 0
          ? {
              tools: [{ functionDeclarations: opts.functionDeclarations }],
              toolConfig: { functionCallingConfig: { mode: "AUTO" } },
            }
          : {}),
        ...(opts.prefixContents && opts.prefixContents.length > 0
          ? { contents: opts.prefixContents }
          : {}),
      };
      const res = await opts.fetchImpl(`${opts.baseUrl}/cachedContents`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": opts.apiKey,
        },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
      if (!res.ok) {
        if (res.status === 400 || res.status === 404 || res.status === 403) {
          // Prefix too small or explicit cache unsupported for this model -> rely on implicit cache cleanly
          this.disabledForModel.add(opts.modelId);
        }
        return undefined;
      }
      const data = (await res.json()) as { name?: string };
      if (typeof data.name === "string" && data.name.startsWith("cachedContents/")) {
        this.entries.set(key, {
          cacheName: data.name,
          expiresAtMs: Date.now() + opts.ttlSeconds * 1000,
        });
        return data.name;
      }
    } catch {
      // Graceful fallback to implicit caching
    }
    return undefined;
  }
}

function makeEmptyAssistantMessage(model: Model<any>): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

interface GeminiSseChunk {
  candidates?: Array<{
    content?: {
      role?: string;
      parts?: Array<{
        text?: string;
        thought?: boolean;
        thoughtSignature?: string;
        functionCall?: {
          id?: string;
          name?: string;
          args?: Record<string, unknown>;
        };
      }>;
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
    totalTokenCount?: number;
  };
  error?: { code?: number; message?: string; status?: string };
}

function estimateContentsCacheChars(messages: GeminiContentMessage[]): number {
  let total = 0;
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.inlineData) {
        // Count each inline camera frame at ~5k text-char equivalent (approx 1.2k vision tokens)
        // instead of raw 100KB+ base64 string length so Tier-3 cadence stays balanced.
        total += 5_000;
      } else {
        total += JSON.stringify(p).length;
      }
    }
  }
  return total;
}

/**
 * Native Google Gemini Robotics-ER `StreamFn` for Pi Agent Core.
 *
 * Implements the 4-piece cost & latency engine:
 * 1. Dynamic `thinking_level` (`minimal`/`low`/`medium`/`high`, or `thinkingBudget` for 2.5 models)
 * 2. Implicit + optional Explicit Context Caching with fixed prefix alignment & accurate `cacheRead` accounting
 * 3. Native multimodal inline camera PNG frames (paired with `evictStaleImageFrames` in `transformContext`)
 * 4. Preserves encrypted `thoughtSignature` across multi-step tool calls & detects 2D `[y, x]` spatial points
 */
export function createGeminiRoboticsStreamFn(
  opts: GeminiRoboticsStreamOptions = {},
): StreamFn {
  const thoughtSignatures = new Map<string, string>();
  const cacheManager = opts.cacheManager || new GeminiContextCacheManager();
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  let stepIndex = 0;
  // Tracks the highest stable prefix message count already frozen into an explicit cache checkpoint in this turn.
  let cachedPrefixLen = 0;
  let cachedPrefixSnapshot = "";

  return (model: Model<any>, context: Context, streamOpts?: { signal?: AbortSignal; apiKey?: string }) => {
    const stream = createAssistantMessageEventStream();
    const currentStep = stepIndex;
    stepIndex += 1;

    (async () => {
      const msg = makeEmptyAssistantMessage(model);
      try {
        const apiKey = resolveGeminiApiKey(streamOpts?.apiKey || opts.apiKey);
        if (!apiKey) {
          throw new Error(
            "Missing Gemini API Key: set GEMINI_API_KEY env var or configure the Gemini Robotics-ER module.",
          );
        }

        const baseUrl = normalizeGeminiBaseUrl(opts.baseUrl || model.baseUrl);
        const modelId = model.id || DEFAULT_GEMINI_ROBOTICS_MODEL;
        const systemPrompt = (context.systemPrompt || "").trim();
        const functionDeclarations = buildGeminiFunctionDeclarations(context.tools);
        const contents = convertContextToGeminiContents(context, thoughtSignatures);
        const { level: thinkingLevel } = selectDynamicThinkingLevel(
          context,
          currentStep,
          opts.thinkingMode,
        );

        if (opts.telemetry) {
          opts.telemetry.stepCount += 1;
          opts.telemetry.lastThinkingLevel = thinkingLevel;
          opts.telemetry.thinkingLevels[thinkingLevel] =
            (opts.telemetry.thinkingLevels[thinkingLevel] || 0) + 1;
        }

        let explicitCacheName: string | undefined;
        let requestContents = contents;
        const explicitCacheEnabled =
          opts.explicitCache ?? (!opts.fetchImpl && process.env.TEDCUB_GEMINI_EXPLICIT_CACHE !== "0");
        if (explicitCacheEnabled) {
          // Three-tier Context Caching:
          // - Tier 1 (Step 0, contents.length === 1): cache { systemInstruction, tools, toolConfig }.
          // - Tier 2 (Step 1+, contents.length >= 2): freeze { systemInstruction, tools, toolConfig, contents[0] }
          //   where contents[0] is pure text (SOP + dynamic turn context + task).
          // - Tier 3 (Multi-step turns, contents.length >= 7): roll a checkpoint cache forward over the
          //   stable prefix (contents.slice(0, candidateLen), including earlier inline camera frames and tool
          //   results, keeping odd prefix length so cachedContent ends with `user` and requestContents starts
          //   with `model`, leaving >= 2 recent turns unfrozen) whenever uncached tail grows by >= 4 messages
          //   and >= checkpointMinDeltaChars.
          const canCacheUser0 =
            contents.length >= 2 &&
            contents[0]?.role === "user" &&
            contents[0].parts.every((p) => !p.inlineData);

          let targetPrefixLen = canCacheUser0 ? 1 : 0;
          if (canCacheUser0) {
            // Preserve existing Tier-3 checkpoint if the previously frozen prefix is unchanged
            if (cachedPrefixLen > 1 && cachedPrefixLen < contents.length) {
              const curSnap = JSON.stringify(contents.slice(0, cachedPrefixLen));
              if (curSnap === cachedPrefixSnapshot) {
                targetPrefixLen = cachedPrefixLen;
              } else {
                // Early message changed (e.g. old image frame evicted after >4 observations) -> reset cleanly
                cachedPrefixLen = 1;
                cachedPrefixSnapshot = JSON.stringify(contents.slice(0, 1));
              }
            }
            const minDeltaChars = opts.checkpointMinDeltaChars ?? 4_500;
            // Advance Tier-3 checkpoint every >= 4 new messages (2 tool steps), leaving trailing >= 2 messages unfrozen
            if (contents.length >= Math.max(7, targetPrefixLen + 6)) {
              let candidateLen = contents.length - 2;
              if (candidateLen % 2 === 0) {
                candidateLen -= 1;
              }
              if (candidateLen >= targetPrefixLen + 4 && candidateLen < contents.length) {
                const deltaChars = estimateContentsCacheChars(
                  contents.slice(targetPrefixLen, candidateLen),
                );
                if (deltaChars >= minDeltaChars) {
                  targetPrefixLen = candidateLen;
                }
              }
            }
          }

          const prefixContents = targetPrefixLen > 0 ? contents.slice(0, targetPrefixLen) : undefined;
          explicitCacheName = await cacheManager.maybeGetOrCreate({
            baseUrl,
            apiKey,
            modelId,
            systemPrompt,
            functionDeclarations,
            prefixContents,
            minChars: opts.explicitCacheMinChars ?? 5_000,
            ttlSeconds: opts.explicitCacheTtlSeconds ?? 600,
            fetchImpl,
            signal: streamOpts?.signal,
          });
          if (explicitCacheName) {
            if (targetPrefixLen > 0) {
              requestContents = contents.slice(targetPrefixLen);
              cachedPrefixLen = targetPrefixLen;
              cachedPrefixSnapshot = JSON.stringify(contents.slice(0, targetPrefixLen));
            }
            if (opts.telemetry) {
              opts.telemetry.explicitCacheName = explicitCacheName;
            }
          }
        }

        const generationConfig: Record<string, unknown> = {
          temperature: opts.temperature ?? 0.2,
          maxOutputTokens: opts.maxOutputTokens ?? model.maxTokens ?? 8192,
          thinkingConfig: buildGeminiThinkingConfig(modelId, thinkingLevel),
        };

        const body: Record<string, unknown> = {
          contents: requestContents,
          generationConfig,
        };
        if (explicitCacheName) {
          body.cachedContent = explicitCacheName;
        } else {
          if (systemPrompt) {
            body.systemInstruction = { parts: [{ text: systemPrompt }] };
          }
          if (functionDeclarations.length > 0) {
            body.tools = [{ functionDeclarations }];
            body.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
          }
        }

        const url = `${baseUrl}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
        const res = await fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify(body),
          signal: streamOpts?.signal,
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          const safeErr = errText.replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED]").slice(0, 600);
          throw new Error(`Gemini API HTTP ${res.status}: ${safeErr || res.statusText}`);
        }
        if (!res.body) {
          throw new Error("Gemini API returned empty response body");
        }

        stream.push({ type: "start", partial: msg });

        let activeTextIndex: number | null = null;
        let activeThinkIndex: number | null = null;
        let callCounter = 0;

        const closeActiveText = () => {
          if (activeTextIndex !== null) {
            const blk = msg.content[activeTextIndex] as TextContent;
            stream.push({ type: "text_end", contentIndex: activeTextIndex, content: blk.text, partial: msg });
            activeTextIndex = null;
          }
        };

        const closeActiveThink = () => {
          if (activeThinkIndex !== null) {
            const blk = msg.content[activeThinkIndex] as ThinkingContent;
            stream.push({
              type: "thinking_end",
              contentIndex: activeThinkIndex,
              content: blk.thinking,
              partial: msg,
            });
            activeThinkIndex = null;
          }
        };

        let lastUsage: GeminiSseChunk["usageMetadata"] | undefined;
        let lastFinishReason: string | undefined;

        const processChunk = (chunk: GeminiSseChunk) => {
          if (chunk.error?.message) {
            throw new Error(`Gemini API error: ${chunk.error.message}`);
          }
          if (chunk.usageMetadata) {
            lastUsage = chunk.usageMetadata;
          }
          const cand = chunk.candidates?.[0];
          if (cand?.finishReason) {
            lastFinishReason = cand.finishReason;
          }
          const parts = cand?.content?.parts || [];
          for (const part of parts) {
            if (part.thought && typeof part.text === "string" && part.text.length > 0) {
              closeActiveText();
              if (activeThinkIndex === null) {
                const thinkBlock: ThinkingContent = { type: "thinking", thinking: "" };
                activeThinkIndex = msg.content.length;
                msg.content.push(thinkBlock);
                stream.push({ type: "thinking_start", contentIndex: activeThinkIndex, partial: msg });
              }
              const blk = msg.content[activeThinkIndex] as ThinkingContent;
              blk.thinking += part.text;
              stream.push({
                type: "thinking_delta",
                contentIndex: activeThinkIndex,
                delta: part.text,
                partial: msg,
              });
              continue;
            }

            if (part.functionCall && part.functionCall.name) {
              closeActiveThink();
              closeActiveText();
              callCounter += 1;
              const callId =
                part.functionCall.id || `gemini_call_${currentStep}_${callCounter}_${Date.now()}`;
              if (part.thoughtSignature) {
                thoughtSignatures.set(callId, part.thoughtSignature);
              }
              const tc: ToolCall = {
                type: "toolCall",
                id: callId,
                name: part.functionCall.name,
                arguments: (part.functionCall.args || {}) as Record<string, unknown>,
              };
              const idx = msg.content.length;
              msg.content.push(tc);
              stream.push({ type: "toolcall_start", contentIndex: idx, partial: msg });
              stream.push({
                type: "toolcall_delta",
                contentIndex: idx,
                delta: JSON.stringify(tc.arguments),
                partial: msg,
              });
              stream.push({ type: "toolcall_end", contentIndex: idx, toolCall: tc, partial: msg });
              continue;
            }

            if (typeof part.text === "string" && part.text.length > 0) {
              closeActiveThink();
              if (activeTextIndex === null) {
                const textBlock: TextContent = { type: "text", text: "" };
                activeTextIndex = msg.content.length;
                msg.content.push(textBlock);
                stream.push({ type: "text_start", contentIndex: activeTextIndex, partial: msg });
              }
              const blk = msg.content[activeTextIndex] as TextContent;
              blk.text += part.text;
              stream.push({
                type: "text_delta",
                contentIndex: activeTextIndex,
                delta: part.text,
                partial: msg,
              });
            }
          }
        };

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !line.startsWith("data:")) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr || jsonStr === "[DONE]") continue;
            const parsed = JSON.parse(jsonStr) as GeminiSseChunk;
            processChunk(parsed);
          }
        }
        if (buffer.trim().startsWith("data:")) {
          const tail = buffer.trim().slice(5).trim();
          if (tail && tail !== "[DONE]") {
            processChunk(JSON.parse(tail) as GeminiSseChunk);
          }
        }

        closeActiveThink();
        closeActiveText();

        // Populate exact token usage & cache read accounting
        if (lastUsage) {
          const promptTotal = lastUsage.promptTokenCount || 0;
          const cacheRead = Math.min(promptTotal, lastUsage.cachedContentTokenCount || 0);
          const uncachedInput = Math.max(0, promptTotal - cacheRead);
          const thoughts = lastUsage.thoughtsTokenCount || 0;
          const candidates = lastUsage.candidatesTokenCount || 0;
          const outputTotal = candidates + thoughts;
          msg.usage = {
            input: uncachedInput,
            output: outputTotal,
            cacheRead,
            cacheWrite: 0,
            totalTokens: lastUsage.totalTokenCount || promptTotal + outputTotal,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          };
          if (opts.telemetry) {
            opts.telemetry.thoughtsTokens += thoughts;
            opts.telemetry.totalPromptTokens += promptTotal;
            opts.telemetry.totalCacheReadTokens += cacheRead;
          }
        }

        // Detect any 2D spatial pointing JSON emitted in text/thinking
        if (opts.telemetry) {
          const combinedText = msg.content
            .map((c) => (c.type === "text" ? c.text : c.type === "thinking" ? c.thinking : ""))
            .join("\n");
          const pts = parseGemini2DPoints(combinedText);
          if (pts.length > 0) {
            opts.telemetry.spatialPointsCount += pts.length;
          }
        }

        const hasToolCall = msg.content.some((c) => c.type === "toolCall");
        msg.stopReason = hasToolCall
          ? "toolUse"
          : lastFinishReason === "MAX_TOKENS"
            ? "length"
            : "stop";

        stream.push({
          type: "done",
          reason: hasToolCall ? "toolUse" : msg.stopReason === "length" ? "length" : "stop",
          message: msg,
        });
        stream.end(msg);
      } catch (err) {
        const aborted = Boolean(streamOpts?.signal?.aborted) || (err as Error)?.name === "AbortError";
        msg.stopReason = aborted ? "aborted" : "error";
        msg.errorMessage = aborted
          ? "Aborted"
          : ((err as Error)?.message || String(err)).replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED]");
        stream.push({ type: "error", reason: aborted ? "aborted" : "error", error: msg });
        stream.end(msg);
      }
    })();

    return stream;
  };
}
