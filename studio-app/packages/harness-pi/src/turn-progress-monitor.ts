/**
 * Universal Black-Box Turn Progress & Loop Guard (`TurnProgressMonitor`)
 *
 * Provider-agnostic runtime sentinel that answers three operational questions in real time:
 * 1. Is the turn stuck in a repeated-error loop (same tool + normalized error failing N times in a row)?
 * 2. Is the turn spinning in a no-progress polling loop (e.g. `wait`/`tabs_context` or stagnant `javascript_eval` repeating with identical outcomes and zero writes/actions)?
 * 3. Is a long-running turn still making genuine forward progress near `maxTimeoutMs` (deserving a bounded grace extension instead of abrupt termination)?
 */

export type LoopBreakerKind = "repeated_error_loop" | "polling_spin_loop";

export interface LoopBreakerTripped {
  kind: LoopBreakerKind;
  reason: string;
  signature: string;
  count: number;
}

export interface TurnProgressMonitorOptions {
  /** Consecutive identical normalized tool errors before tripping. Default 5. */
  maxConsecutiveSameError?: number;
  /** Sliding window length for pure polling/wait spin detection. Default 18. */
  pollingSpinWindow?: number;
  /** Maximum bounded grace extensions when genuine progress is active near maxTimeoutMs. Default 2. */
  maxGraceExtensions?: number;
  /** Consider progress "fresh" if last real progress happened within this window (ms). Default 60s. */
  recentProgressWindowMs?: number;
}

/**
 * Strictly passive wait / status-probe / read-only inspection tools.
 * Note: `javascript_eval` is intentionally excluded because it is the primary DOM
 * mutation/interaction driver in multi-tab browser automation; stuck eval loops are
 * instead caught via output-stagnation / wait-pairing checks below.
 */
const PURE_POLLING_OR_WAIT_RE =
  /^(?:wait|sleep|ping|tabs_context|read_page|read_console_messages|read_network_requests|get_window_state|get_desktop_state|list_windows|list_apps|manage_task|get_recording_state|get_browser_state|get_session|list_sessions|check_permissions|health_report|get_cursor_position)$/i;

const PURE_TIME_WAIT_RE = /^(?:wait|sleep|manage_task)$/i;
const EVAL_OR_PROBE_RE = /^(?:javascript_eval)$/i;

const WRITE_OR_ADVANCE_TOOL_RE =
  /^(?:write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|patch|save|run_command|bash|shell|execute|navigate|tab_new|tab_activate|tab_close|form_input|upload_file|computer|browser_batch|browser_navigate|browser_click|browser_type|browser_select|browser_dialog|browser_set_input_files|browser_download|browser_pointer|say|click|double_click|right_click|drag|type_text|press_key|hotkey|set_value|scroll|invoke_menu|launch_app|kill_app|bring_to_front|set_window_frame|run_steps|run_script|replay_trajectory|tedcub_schedule|tedcub_update_sop_state|tedcub_append_trail|tedcub_sop_backprop|tedcub_sop_update_run|tedcub_register_asset|sop_init_run|sop_update_run|sop_backprop|sop_trail|invoke_subagent|send_message|swarm|run_workflow|search_web)$/i;

const NON_TARGET_HARD_ERROR_RE =
  /unknown tool|invalid (?:argument|param|parameter|schema)|permission denied|connected authorized browsers:|missing required|unauthorized/i;

function normalizeSignature(raw: string, maxLen = 140): string {
  return raw
    .toLowerCase()
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds|kb|mb|bytes?)\b/g, "<num>")
    .replace(/\b0x[0-9a-f]+\b/g, "<hex>")
    .replace(/\b\d{2,}\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizeToolKey(toolName: string, detail?: string): string {
  const cleanTool = toolName.trim().toLowerCase();
  if (cleanTool === "call_mcp_tool" && detail) {
    // Extract e.g. `agentlimb:javascript_eval` or `agentlimb:click`
    const m = detail.match(/([a-z0-9_-]+:[a-z0-9_.-]+)/i);
    if (m?.[1]) return m[1].toLowerCase();
  }
  return cleanTool;
}

function extractMcpSubtool(toolKey: string): string {
  const idx = toolKey.indexOf(":");
  return idx >= 0 ? toolKey.slice(idx + 1) : toolKey;
}

interface ToolWindowEntry {
  toolKey: string;
  subtool: string;
  isPureWait: boolean;
  isPollingLike: boolean;
  isEvalOrProbe: boolean;
  isAdvance: boolean;
  isError: boolean;
  detailSig: string;
  outcomeSig: string;
  hasOutcome: boolean;
}

export class TurnProgressMonitor {
  private readonly maxConsecutiveSameError: number;
  private readonly pollingSpinWindow: number;
  private readonly maxGraceExtensions: number;
  private readonly recentProgressWindowMs: number;

  private lastRealProgressAt: number;
  private graceExtensionsUsed = 0;
  private totalToolsObserved = 0;
  private effectiveToolsCount = 0;

  private lastToolErrorSig = "";
  private consecutiveSameToolErrorCount = 0;
  private lastTargetErrorSig = "";
  private consecutiveSameTargetErrorCount = 0;

  private readonly recentToolWindow: ToolWindowEntry[] = [];
  private tripped: LoopBreakerTripped | null = null;

  constructor(opts: TurnProgressMonitorOptions = {}, now = Date.now()) {
    this.maxConsecutiveSameError = Math.max(3, opts.maxConsecutiveSameError ?? 5);
    this.pollingSpinWindow = Math.max(8, opts.pollingSpinWindow ?? 18);
    this.maxGraceExtensions = Math.max(0, opts.maxGraceExtensions ?? 2);
    this.recentProgressWindowMs = Math.max(5_000, opts.recentProgressWindowMs ?? 60_000);
    this.lastRealProgressAt = now;
  }

  /** Record meaningful assistant output text (counts as genuine progress). */
  recordAssistantText(deltaLen: number, now = Date.now()): void {
    if (deltaLen > 0) {
      this.lastRealProgressAt = now;
    }
  }

  /**
   * Record a completed/failed tool step and evaluate loop-breaker invariants.
   * Returns a LoopBreakerTripped descriptor immediately if a runaway loop is detected.
   */
  recordToolResult(
    params: {
      toolName: string;
      detail?: string;
      outputPreview?: string;
      isError: boolean;
      /** True even when `isBenignToolProbeMiss` downgraded display state, if the raw tool actually failed. */
      rawError?: boolean;
    },
    now = Date.now(),
  ): LoopBreakerTripped | null {
    if (this.tripped) return this.tripped;

    this.totalToolsObserved += 1;
    const toolKey = normalizeToolKey(params.toolName, params.detail);
    const subtool = extractMcpSubtool(toolKey);
    const failed = Boolean(params.isError || params.rawError);
    const isPureWait = PURE_TIME_WAIT_RE.test(subtool);
    const isPollingLike = PURE_POLLING_OR_WAIT_RE.test(subtool);
    const isEvalOrProbe = isPollingLike || EVAL_OR_PROBE_RE.test(subtool);
    const isAdvance = !failed && WRITE_OR_ADVANCE_TOOL_RE.test(subtool);
    const detailSig = `${toolKey}|${(params.detail || "").slice(0, 80).toLowerCase()}`;
    const cleanOutcome = (params.outputPreview || "").trim();
    const outcomeSig = `${toolKey}::${normalizeSignature(cleanOutcome, 140)}`;

    if (failed) {
      const rawErrText = params.outputPreview || params.detail || "error";
      const errNorm = normalizeSignature(rawErrText, 140);
      const toolErrSig = `${toolKey}::${errNorm}`;
      const isHardNonTargetError = NON_TARGET_HARD_ERROR_RE.test(rawErrText);
      const targetErrSig = isHardNonTargetError ? toolErrSig : `${detailSig}::${errNorm}`;

      if (toolErrSig === this.lastToolErrorSig) {
        this.consecutiveSameToolErrorCount += 1;
      } else {
        this.lastToolErrorSig = toolErrSig;
        this.consecutiveSameToolErrorCount = 1;
      }

      if (targetErrSig === this.lastTargetErrorSig) {
        this.consecutiveSameTargetErrorCount += 1;
      } else {
        this.lastTargetErrorSig = targetErrSig;
        this.consecutiveSameTargetErrorCount = 1;
      }

      const crossTargetCap = this.maxConsecutiveSameError + 3;
      const hitSameTargetCap = this.consecutiveSameTargetErrorCount >= this.maxConsecutiveSameError;
      const hitCrossTargetCap = this.consecutiveSameToolErrorCount >= crossTargetCap;
      if (hitSameTargetCap || hitCrossTargetCap) {
        const tripCount = hitSameTargetCap
          ? this.consecutiveSameTargetErrorCount
          : this.consecutiveSameToolErrorCount;
        const sampleErr = (params.outputPreview || params.detail || "重复报错").slice(0, 120);
        this.tripped = {
          kind: "repeated_error_loop",
          signature: hitSameTargetCap ? targetErrSig : toolErrSig,
          count: tripCount,
          reason: `检测到重复报错死循环：工具「${toolKey}」连续 ${tripCount} 次出现相同失败（${sampleErr}），已自动熔断止损（已完成 ${this.effectiveToolsCount} 次有效操作），请调整调用方式或跳过该步后继续。`,
        };
        return this.tripped;
      }
    } else {
      // Genuine non-wait success resets repeated-error streak
      if (subtool !== "wait" && subtool !== "sleep") {
        this.lastToolErrorSig = "";
        this.consecutiveSameToolErrorCount = 0;
        this.lastTargetErrorSig = "";
        this.consecutiveSameTargetErrorCount = 0;
      }
      if (!isPollingLike) {
        this.effectiveToolsCount += 1;
        this.lastRealProgressAt = now;
      }
    }

    this.recentToolWindow.push({
      toolKey,
      subtool,
      isPureWait,
      isPollingLike,
      isEvalOrProbe,
      isAdvance,
      isError: failed,
      detailSig,
      outcomeSig,
      hasOutcome: cleanOutcome.length > 0,
    });
    if (this.recentToolWindow.length > this.pollingSpinWindow) {
      this.recentToolWindow.shift();
    }

    // Detect no-progress polling spin loop: window is full, zero write/advance tools,
    // low tool diversity (<=3 unique tools), and either pure wait tools dominate or outputs/targets are stagnant.
    if (this.recentToolWindow.length >= this.pollingSpinWindow) {
      const hasAdvance = this.recentToolWindow.some((item) => item.isAdvance);
      if (!hasAdvance) {
        const uniqueTools = new Set(this.recentToolWindow.map((item) => item.toolKey));
        const spinCandidates = this.recentToolWindow.filter((item) => item.isEvalOrProbe);
        const evalOrProbeCount = spinCandidates.length;
        const threshold = Math.ceil(this.pollingSpinWindow * 0.85);

        if (uniqueTools.size <= 3 && evalOrProbeCount >= threshold) {
          const pollingCount = spinCandidates.filter((item) => item.isPollingLike).length;
          const pureWaitCount = spinCandidates.filter((item) => item.isPureWait).length;
          const uniqueOutcomes = new Set(spinCandidates.map((item) => item.outcomeSig));
          const uniqueDetails = new Set(spinCandidates.map((item) => item.detailSig));
          const nonEmptyOutcomeCount = spinCandidates.filter((item) => item.hasOutcome).length;

          const isHardWaitSpin = pureWaitCount >= Math.ceil(this.pollingSpinWindow * 0.35);
          const isStagnantPolling =
            pollingCount >= threshold &&
            (uniqueOutcomes.size <= Math.max(3, Math.floor(pollingCount * 0.35)) ||
              uniqueDetails.size <= 2);
          const isStagnantEvalLoop =
            (nonEmptyOutcomeCount >= Math.ceil(evalOrProbeCount * 0.5) || uniqueDetails.size <= 2) &&
            uniqueOutcomes.size <= Math.max(3, Math.floor(evalOrProbeCount * 0.25));

          if (isHardWaitSpin || isStagnantPolling || isStagnantEvalLoop) {
            const toolsLabel = Array.from(uniqueTools).join(" / ");
            this.tripped = {
              kind: "polling_spin_loop",
              signature: `spin:${toolsLabel}`,
              count: this.recentToolWindow.length,
              reason: `检测到无进展轮询死循环：最近连续 ${this.recentToolWindow.length} 次工具调用仅在「${toolsLabel}」间反复空转且无实质写入/推进，已自动熔断止损。若需等待长耗时后台任务，请改用后台执行 + tedcub_schedule(purpose="self_check") 定时复查。`,
            };
            return this.tripped;
          }
        }
      }
    }

    return null;
  }

  /**
   * Called when `maxTimeoutMs` expires: grants a bounded grace extension if genuine forward
   * progress occurred recently, preventing abrupt mid-wrapup termination of healthy long tasks.
   */
  tryGrantGraceExtension(now = Date.now()): { granted: boolean; used: number; max: number } {
    if (this.tripped) {
      return { granted: false, used: this.graceExtensionsUsed, max: this.maxGraceExtensions };
    }
    const freshProgress = now - this.lastRealProgressAt <= this.recentProgressWindowMs;
    if (freshProgress && this.graceExtensionsUsed < this.maxGraceExtensions) {
      this.graceExtensionsUsed += 1;
      return { granted: true, used: this.graceExtensionsUsed, max: this.maxGraceExtensions };
    }
    return { granted: false, used: this.graceExtensionsUsed, max: this.maxGraceExtensions };
  }

  getSnapshot(now = Date.now()) {
    return {
      tripped: this.tripped,
      totalToolsObserved: this.totalToolsObserved,
      effectiveToolsCount: this.effectiveToolsCount,
      consecutiveSameErrorCount: Math.max(
        this.consecutiveSameTargetErrorCount,
        this.consecutiveSameToolErrorCount,
      ),
      graceExtensionsUsed: this.graceExtensionsUsed,
      msSinceLastRealProgress: Math.max(0, now - this.lastRealProgressAt),
    };
  }
}
