/**
 * In-Turn Watermark Gate — closes the blind spot of Tedcub's between-turn segmenter.
 *
 * `shouldTriggerRollover` (sop-kernel) only runs AFTER a turn. One long agentic turn (e.g. a
 * self-iteration programmer doing 85–99 tool calls) can inflate a black-box agent session to 250k+
 * tokens before the segmenter ever gets a say: slow, expensive, and prone to upstream idle stalls.
 *
 * One policy (the kernel's emergency watermark, `computeEmergencyWatermark`), one gauge (this file),
 * two channel actuators — no model-specific logic:
 *   - external agents (agy / claude / codex / opencode): the runner stops the sub-run at a tool
 *     boundary with `timeoutReason = "context_rollover"`; the engine continues in a FRESH session
 *     carrying a structured baton (original request + completed steps + touched files).
 *   - model APIs (pi runtime): `foldStaleToolResults` is used as `transformContext`, replacing the
 *     bodies of the oldest tool outputs in the outgoing payload with a re-read hint. The stored
 *     transcript is untouched (lossless), and folds are monotonic (prefix-cache friendly).
 */

/** Same CJK-aware estimate family used by the kernel (chars → tokens). */
export function estimatePayloadTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk++;
  }
  return Math.ceil(cjk * 0.85 + (text.length - cjk) / 3.5);
}

export function payloadChars(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "string") return value.length;
  try {
    return Math.min(JSON.stringify(value).length, 2_000_000);
  } catch {
    return 0;
  }
}

export class InTurnWatermark {
  private readonly baseTokens: number;
  private streamedChars = 0;
  private fired = false;

  constructor(
    private readonly limitTokens: number,
    promptText: string,
    /** Never rotate before this many completed tools (protects short turns / warm sessions). */
    private readonly minCompletedTools = 6,
  ) {
    this.baseTokens = estimatePayloadTokens(promptText);
  }

  /** Feed any context-growing payload (tool inputs/outputs, streamed agent text). */
  add(chars: number): void {
    if (chars > 0) this.streamedChars += chars;
  }

  estimateTokens(): number {
    return this.baseTokens + Math.ceil(this.streamedChars / 3.5);
  }

  get limit(): number {
    return this.limitTokens;
  }

  /** True exactly once, only at a safe tool boundary (no tool in flight). */
  shouldRotate(activeTools: number, completedTools: number): boolean {
    if (this.fired || !(this.limitTokens > 0)) return false;
    if (activeTools > 0 || completedTools < this.minCompletedTools) return false;
    if (this.estimateTokens() < this.limitTokens) return false;
    this.fired = true;
    return true;
  }
}

const FOLD_MARK = "[Tedcub 回合内水位折叠]";
export const IMAGE_EVICT_MARK = "[Tedcub 历史帧瘦身]";

type FoldableMessage = {
  role?: string;
  toolName?: string;
  content?: unknown;
  [k: string]: unknown;
};

export interface ImageEvictionOptions {
  /** Number of most recent messages carrying visual frames / observe payloads to keep verbatim (default 2, clamped to [1, 4]). */
  keepRecentFrames?: number;
  /** Also fold verbose historical robot observation JSON payloads into single-line MembraneFilter capsules (default true). */
  foldStaleObservePayloads?: boolean;
}

export interface ImageEvictionStats {
  evictedImages: number;
  evictedObservePayloads: number;
  keptFrames: number;
  savedChars: number;
}

const VISUAL_OBSERVE_TOOLS = new Set([
  "tedcub_robot_observe",
  "robot_observe",
  "robot_camera",
]);

function isImageContentBlock(block: unknown): boolean {
  if (!block || typeof block !== "object") return false;
  const t = (block as { type?: unknown }).type;
  return t === "image" || t === "image_url";
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" ? String((b as { text?: unknown }).text ?? "") : ""))
    .filter(Boolean)
    .join("\n");
}

function summarizeRobotObservePayload(rawText: string, toolName?: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("{")) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
  const obs =
    parsed.observation && typeof parsed.observation === "object"
      ? (parsed.observation as Record<string, unknown>)
      : parsed;
  const capsule = typeof obs.capsule === "string" ? obs.capsule.trim() : "";
  const obsId = typeof obs.observation_id === "string" ? obs.observation_id : "";
  const cams =
    parsed.cameras && typeof parsed.cameras === "object"
      ? (parsed.cameras as Record<string, Record<string, unknown>>)
      : null;
  const camBits: string[] = [];
  if (cams) {
    for (const [camName, info] of Object.entries(cams)) {
      if (!info || typeof info !== "object") continue;
      const bytes = typeof info.image_bytes === "number" ? `${Math.round(info.image_bytes / 1024)}KB` : "";
      const anchors = Array.isArray(info.visual_anchors)
        ? `${info.visual_anchors.length} anchors`
        : typeof info.anchor_count === "number"
          ? `${info.anchor_count} anchors`
          : "";
      const meta = [bytes, anchors].filter(Boolean).join(",");
      camBits.push(meta ? `${camName}(${meta})` : camName);
    }
  } else if (typeof parsed.camera === "string") {
    camBits.push(parsed.camera);
  }
  if (!capsule && !obsId && camBits.length === 0) return null;
  const head = capsule || `obs=${obsId || "unknown"}`;
  const camPart = camBits.length > 0 ? ` | frames_evicted=[${camBits.join(", ")}]` : "";
  return `${IMAGE_EVICT_MARK} ${toolName || "observe"} 历史视觉帧已折叠为 Membrane 胶囊：${head}${camPart}`;
}

function messageHasImageBlock(m: FoldableMessage): boolean {
  return Array.isArray(m.content) && m.content.some(isImageContentBlock);
}

function messageIsFoldableObserveResult(m: FoldableMessage, foldObserve: boolean): boolean {
  if (!foldObserve || m.role !== "toolResult") return false;
  const txt = extractTextFromContent(m.content);
  if (!txt || txt.includes(IMAGE_EVICT_MARK) || txt.includes(FOLD_MARK)) return false;
  if (m.toolName && VISUAL_OBSERVE_TOOLS.has(m.toolName) && txt.length >= 360) return true;
  if (txt.length >= 520 && txt.includes('"observation"') && txt.includes('"capsule"')) return true;
  return false;
}

/**
 * Image Frame Eviction ("用完即瘦身") — keeps only the latest `keepRecentFrames` (default 2)
 * visual frames verbatim in outgoing model requests and collapses older image blocks / verbose
 * robot observation payloads into compact MembraneFilter text capsules.
 *
 * - Never mutates stored transcript messages (pure copy-on-write).
 * - Monotonic & idempotent across turns so KV / Context Caching prefix remains stable.
 */
export function evictStaleImageFrames<T extends FoldableMessage>(
  messages: T[],
  opts?: ImageEvictionOptions,
): { messages: T[]; stats: ImageEvictionStats } {
  const keepRecent = Math.max(1, Math.min(4, Math.floor(opts?.keepRecentFrames ?? 2)));
  const foldObserve = opts?.foldStaleObservePayloads !== false;
  const stats: ImageEvictionStats = {
    evictedImages: 0,
    evictedObservePayloads: 0,
    keptFrames: 0,
    savedChars: 0,
  };
  if (messages.length === 0) return { messages, stats };

  const frameIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (messageHasImageBlock(m) || messageIsFoldableObserveResult(m, foldObserve)) {
      frameIndices.push(i);
    }
  }
  if (frameIndices.length <= keepRecent) {
    stats.keptFrames = frameIndices.length;
    return { messages, stats };
  }

  stats.keptFrames = keepRecent;
  const evictSet = new Set(frameIndices.slice(0, frameIndices.length - keepRecent));
  const out = messages.slice();

  for (const idx of evictSet) {
    const m = out[idx];
    const beforeChars = payloadChars(m.content);
    const hasImg = messageHasImageBlock(m);

    if (hasImg && Array.isArray(m.content)) {
      const textParts: string[] = [];
      let imgCount = 0;
      for (const blk of m.content) {
        if (isImageContentBlock(blk)) {
          imgCount += 1;
        } else if (blk && typeof blk === "object" && (blk as { type?: unknown }).type === "text") {
          const t = String((blk as { text?: unknown }).text ?? "");
          if (t) textParts.push(t);
        }
      }
      const joinedText = textParts.join("\n").trim();
      const capsuleLine =
        summarizeRobotObservePayload(joinedText, m.toolName) ??
        `${IMAGE_EVICT_MARK} 已折叠 ${imgCount} 帧较早相机原图（仅保留最近 ${keepRecent} 帧原图，原始记录完整保留）${
          joinedText ? `；附带文本摘要：${joinedText.replace(/\s+/g, " ").slice(0, 220)}` : ""
        }`;
      out[idx] = { ...m, content: [{ type: "text", text: capsuleLine }] } as T;
      stats.evictedImages += imgCount;
      const afterChars = payloadChars(out[idx].content);
      stats.savedChars += Math.max(0, beforeChars - afterChars);
      continue;
    }

    if (messageIsFoldableObserveResult(m, foldObserve)) {
      const rawText = extractTextFromContent(m.content);
      const summary =
        summarizeRobotObservePayload(rawText, m.toolName) ??
        `${IMAGE_EVICT_MARK} 工具「${m.toolName || "observe"}」较早观测帧（约 ${rawText.length} 字符）已折叠为胶囊，最新状态以近期帧为准。`;
      out[idx] = { ...m, content: [{ type: "text", text: summary }] } as T;
      stats.evictedObservePayloads += 1;
      const afterChars = payloadChars(out[idx].content);
      stats.savedChars += Math.max(0, beforeChars - afterChars);
    }
  }

  return { messages: out, stats };
}

/**
 * Model-API actuator. Returns `messages` unchanged while under `limitTokens`; otherwise folds the
 * oldest tool-result bodies (keeping the most recent `keepRecent`) until the payload fits.
 */
export function foldStaleToolResults<T extends FoldableMessage>(
  messages: T[],
  limitTokens: number,
  keepRecent = 6,
): T[] {
  if (!(limitTokens > 0) || messages.length === 0) return messages;
  const sizeOf = (m: FoldableMessage) => estimatePayloadTokens(JSON.stringify(m.content ?? ""));
  let total = messages.reduce((acc, m) => acc + sizeOf(m), 0);
  if (total < limitTokens) return messages;

  const toolIdx = messages
    .map((m, i) => (m.role === "toolResult" ? i : -1))
    .filter((i) => i >= 0);
  const foldable = toolIdx.slice(0, Math.max(0, toolIdx.length - keepRecent));
  if (foldable.length === 0) return messages;

  const out = messages.slice();
  for (const i of foldable) {
    if (total < limitTokens) break;
    const m = out[i];
    if (JSON.stringify(m.content ?? "").includes(FOLD_MARK)) continue; // already folded → stable
    const before = sizeOf(m);
    const chars = payloadChars(m.content);
    const stub = `${FOLD_MARK} 工具「${m.toolName || "tool"}」较早的输出（约 ${chars} 字符）已从本次请求中折叠以控制上下文；原始记录完整保留，如仍需要请重新调用该工具读取。`;
    out[i] = { ...m, content: [{ type: "text", text: stub }] } as T;
    total -= before - sizeOf(out[i]);
  }
  return out;
}

export type RolloverBatonMode = "continue" | "final_continue" | "force_wrapup";

export interface RolloverBatonStep {
  kind?: string;
  title?: string;
  detail?: string;
  outputPreview?: string;
  state?: string;
}

export interface RolloverBatonToolCall {
  toolName: string;
  paths?: string[];
}

/**
 * Builds a compact, amnesia-proof handoff baton when an external agent rotates to a fresh session
 * mid-turn. Preserves the agent's latest thinking/root-cause conclusions, already-read files,
 * modified files, and recent tool outputs so the new session continues instead of re-reading from 0.
 */
export function buildInTurnRolloverBaton(params: {
  steps: RolloverBatonStep[];
  rawToolCalls?: RolloverBatonToolCall[];
  partialText?: string;
  isZh: boolean;
  mode: RolloverBatonMode;
  abortReason?: string;
}): string {
  const { steps, rawToolCalls = [], partialText = "", isZh, mode, abortReason = "" } = params;
  const completedDoneTools = steps.filter((s) => s.kind === "tool" && s.state === "done");
  const failedOrBlockedTools = steps.filter(
    (s) => s.kind === "tool" && (s.state === "error" || s.state === "blocked"),
  );

  // Preserve the AI's own latest reasoning/conclusions (captured from agent_thought_chunk)
  const thinkingTail = steps
    .filter((s) => s.kind === "thinking" && typeof s.outputPreview === "string" && s.outputPreview.trim())
    .slice(-3)
    .map((s) => s.outputPreview!.trim())
    .join("\n---\n")
    .slice(-3200);

  const recent = completedDoneTools
    .slice(-12)
    .map((s, idx) => {
      const preview = (s.outputPreview || "").replace(/\s+/g, " ").trim().slice(0, 140);
      return `${idx + 1}. ${s.title || "tool"}${s.detail ? ` (${s.detail})` : ""}${preview ? ` → ${preview}` : ""}`;
    })
    .join("\n");

  const recentFailures = failedOrBlockedTools
    .slice(-5)
    .map((s, idx) => {
      const preview = (s.outputPreview || "").replace(/\s+/g, " ").trim().slice(0, 180);
      return `${idx + 1}. [${s.state}] ${s.title || "tool"}${s.detail ? ` (${s.detail})` : ""}${preview ? ` → ${preview}` : ""}`;
    })
    .join("\n");

  const touched = Array.from(
    new Set(
      rawToolCalls
        .filter((ev) => /write|edit|replace|create|patch|file_change|multi_edit/i.test(ev.toolName))
        .flatMap((ev) => ev.paths || []),
    ),
  ).slice(0, 30);

  const readFiles = Array.from(
    new Set([
      ...rawToolCalls
        .filter((ev) => /read|view|open|cat/i.test(ev.toolName))
        .flatMap((ev) => ev.paths || []),
      ...completedDoneTools
        .filter((s) => /读取文件|read_file|view_file/i.test(s.title || "") && s.detail)
        .map((s) => s.detail!.trim()),
    ]),
  ).slice(0, 25);

  const isFailureWrapup = mode === "force_wrapup" && Boolean(abortReason.trim());

  const directiveZh = isFailureWrapup
    ? "【强制收尾模式 · 异常中止汇报】本轮任务未能自动跑完，已由系统安全中止。严禁再调用任何工具（不要读文件、不要搜索、不要跑命令）；请立刻基于上述已完成步骤、报错记录与中止原因，用自然、直接的语气向用户清楚交代：1）已经完成了哪些具体进度；2）卡在哪一步、为什么没能完成；3）建议用户下一步怎么处理或是否直接回复「继续」。"
    : mode === "force_wrapup"
      ? "【强制收尾模式】本轮已达到自动换段上限。严禁再调用任何工具（不要读文件、不要搜索、不要跑命令）；请立刻基于上述已查明的分析结论、已完成步骤与已改动文件，直接向用户输出清晰、诚实的阶段性汇报（已定位的问题、已完成修改、剩余待办与下一步建议）。"
      : mode === "final_continue"
        ? "【最终接力】这是本轮最后一次自动换段，严禁再从头重复读取上方已读文件或大范围检索；请直接复用上述推理结论，立刻完成核心修改或直接向用户输出最终答复收尾。"
        : "请以磁盘真实状态和上方已查明的推理结论为准继续完成「当前用户消息」的剩余工作：严禁从头重读已经分析过的文件，直接动手修改或只精读尚未看过的关键片段；剩余工作量大时，优先收尾当前子任务并向用户汇报进度。";

  const directiveEn = isFailureWrapup
    ? "[Forced Wrap-Up Mode · Interrupted Task Report] This turn could not finish and was stopped by the runtime. Do NOT call any more tools (no file reads, searches, or commands); immediately give the user a clear, honest summary based on the completed steps, tool errors, and stop reason above: (1) what was completed, (2) where it got stuck and why it could not finish, and (3) recommended next steps."
    : mode === "force_wrapup"
      ? "[Forced Wrap-Up Mode] This turn reached the automatic rollover cap. Do NOT call any more tools (no file reads, searches, or commands); immediately deliver a clear, honest status report to the user based on the findings, completed steps, and touched files above (what was diagnosed, what was changed, and what remains)."
      : mode === "final_continue"
        ? "[Final Handoff] This is the last automatic rollover for this turn. Do NOT re-read the files listed above or do broad searches; reuse the reasoning findings above and immediately apply the core fix or deliver your final answer."
        : "Continue the remaining work of the Current User Message using the real disk state and the reasoning findings above: do NOT re-read already-inspected files from scratch; apply edits directly or read only missing snippets, and wrap up cleanly if much work remains.";

  const header = isFailureWrapup
    ? isZh
      ? `[系统异常中止收尾] 本轮长任务在执行过程中被中止（原因：${abortReason.trim()}），系统已为你切到干净只读收尾会话，请向用户说明已完成进度与失败原因。`
      : `[System Interrupted-Task Wrap-Up] This turn stopped early (${abortReason.trim()}). You are in a clean 0-tool wrap-up session to report completed progress and the failure reason to the user.`
    : isZh
      ? "[系统回合内换段接力] 本轮任务上下文已到达水位，系统在工具间隙把你切到了干净新会话（磁盘上的改动与以下分析成果全部保留）。"
      : "[System In-Turn Rollover Baton] This turn's context hit the watermark; you were moved to a fresh session at a tool boundary (all disk changes and findings below are preserved).";

  const blocks = isZh
    ? [
        header,
        thinkingTail ? `换段前核心推理与已查明结论（直接复用，勿重查）：\n${thinkingTail}` : "",
        `累计已完成 ${completedDoneTools.length} 步，最近操作：\n${recent || "（无）"}`,
        recentFailures ? `最近失败/受阻操作：\n${recentFailures}` : "",
        touched.length > 0 ? `已改动文件：\n${touched.map((p) => `- ${p}`).join("\n")}` : "",
        readFiles.length > 0 ? `已读取过的文件（勿从头重读）：\n${readFiles.map((p) => `- ${p}`).join("\n")}` : "",
        partialText.trim() ? `中止前已输出：\n${partialText.trim().slice(-1200)}` : "",
        directiveZh,
      ]
    : [
        header,
        thinkingTail ? `Prior reasoning & findings (reuse directly, do not re-investigate):\n${thinkingTail}` : "",
        `${completedDoneTools.length} steps completed in total. Recent:\n${recent || "(none)"}`,
        recentFailures ? `Recent failed/blocked operations:\n${recentFailures}` : "",
        touched.length > 0 ? `Files touched:\n${touched.map((p) => `- ${p}`).join("\n")}` : "",
        readFiles.length > 0 ? `Files already read (do not re-read from scratch):\n${readFiles.map((p) => `- ${p}`).join("\n")}` : "",
        partialText.trim() ? `Output so far:\n${partialText.trim().slice(-1200)}` : "",
        directiveEn,
      ];

  return blocks.filter(Boolean).join("\n\n");
}

/**
 * Replaces stale per-subturn tool counts (e.g. `（已完成 1 次工具操作）`) in timeout/abort
 * error strings with the true cumulative count across all in-turn continuations/rollovers.
 */
export function patchCumulativeToolCountInError(
  errorMsg: string,
  totalCompletedTools: number,
): string {
  if (!errorMsg || totalCompletedTools <= 0) return errorMsg;
  if (/（(?:累计)?已完成 \d+ 次工具操作）/.test(errorMsg)) {
    return errorMsg.replace(
      /（(?:累计)?已完成 \d+ 次工具操作）/,
      `（累计已完成 ${totalCompletedTools} 次工具操作）`,
    );
  }
  return errorMsg;
}

/**
 * Pure deterministic local fallback report used when a long turn aborts with tool progress
 * and even the 0-tool LLM wrap-up synthesis call fails (e.g. upstream outage).
 */
export function buildDeterministicFailureProgressReport(params: {
  steps: RolloverBatonStep[];
  rawToolCalls?: RolloverBatonToolCall[];
  isZh: boolean;
}): string {
  const { steps, rawToolCalls = [], isZh } = params;
  const completed = steps.filter((s) => s.kind === "tool" && s.state === "done");
  const failed = steps.filter(
    (s) => s.kind === "tool" && (s.state === "error" || s.state === "blocked"),
  );
  if (completed.length === 0 && failed.length === 0) return "";

  const recentDone = completed
    .slice(-6)
    .map((s) => `- ${s.title || "tool"}${s.detail ? `：${s.detail.slice(0, 120)}` : ""}`);
  const recentFail = failed
    .slice(-3)
    .map((s) => {
      const preview = (s.outputPreview || "").replace(/\s+/g, " ").trim().slice(0, 140);
      return `- [${s.state}] ${s.title || "tool"}${s.detail ? `（${s.detail.slice(0, 100)}）` : ""}${preview ? ` → ${preview}` : ""}`;
    });
  const touched = Array.from(
    new Set(
      rawToolCalls
        .filter((ev) => /write|edit|replace|create|patch|file_change|multi_edit/i.test(ev.toolName))
        .flatMap((ev) => ev.paths || []),
    ),
  ).slice(0, 10);

  if (isZh) {
    const lines: string[] = [
      `本轮任务因运行异常提前中止（累计已完成 **${completed.length}** 次工具操作），未能完成最终收尾。内核已自动保留当前现场进度：`,
    ];
    if (recentDone.length > 0) {
      lines.push(`**中止前最近已完成步骤**：\n${recentDone.join("\n")}`);
    }
    if (recentFail.length > 0) {
      lines.push(`**中止前捕获到的失败/受阻操作**：\n${recentFail.join("\n")}`);
    }
    if (touched.length > 0) {
      lines.push(`**已改动文件**：\n${touched.map((p) => `- ${p}`).join("\n")}`);
    }
    lines.push("你可以直接回复「继续」从当前进度接续剩余工作。");
    return lines.join("\n\n");
  }

  const lines: string[] = [
    `This turn stopped early due to a runtime error (**${completed.length}** tool operations completed in total). Preserved progress snapshot:`,
  ];
  if (recentDone.length > 0) {
    lines.push(`**Recent completed steps**:\n${recentDone.join("\n")}`);
  }
  if (recentFail.length > 0) {
    lines.push(`**Recent failed/blocked operations**:\n${recentFail.join("\n")}`);
  }
  if (touched.length > 0) {
    lines.push(`**Touched files**:\n${touched.map((p) => `- ${p}`).join("\n")}`);
  }
  lines.push('Reply "continue" to resume from the current state.');
  return lines.join("\n\n");
}
