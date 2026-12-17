import type { ExecutionStep, SopActivationSummary } from "../api";
import type { AppLanguage } from "../i18n";

export type ExecutionPhase =
  | "boot"
  | "sop_context"
  | "waiting_approval"
  | "scheduling_waiting"
  | "testing"
  | "building_checking"
  | "reading"
  | "searching"
  | "editing"
  | "web_research"
  | "gui_automation"
  | "running_command"
  | "tool_generic"
  | "error_recovery"
  | "digesting"
  | "deep_thinking"
  | "drafting_reply";

export interface ExecutionPhaseContext {
  live: boolean;
  hasStartedText?: boolean;
  hasPendingApproval?: boolean;
  steps: ExecutionStep[];
}

const PHASE_PHRASES: Record<ExecutionPhase, { zh: string[]; en: string[] }> = {
  boot: {
    zh: [
      "正在梳理思路",
      "搭档热身准备中",
      "拆解你的问题中",
      "抖抖耳朵准备开干",
    ],
    en: [
      "Warming up",
      "Parsing your request",
      "Percolating",
      "Organizing thoughts",
    ],
  },
  sop_context: {
    zh: [
      "查阅 SOP 上下文",
      "扫描避坑记忆中",
      "翻找历史对话线索",
      "对齐工作区规范",
    ],
    en: [
      "Checking SOP context",
      "Sniffing trail guardrails",
      "Recalling chat history",
      "Aligning workspace rules",
    ],
  },
  waiting_approval: {
    zh: [
      "等你拍板确认",
      "举手请示中，等你点头",
      "停在门禁前，等你授权",
    ],
    en: [
      "Waiting for your nod",
      "Awaiting confirmation",
      "Paused for your approval",
    ],
  },
  scheduling_waiting: {
    zh: [
      "安排定时待命中",
      "静静候场等触发",
      "上好闹钟等时机",
      "屏息等待倒计时",
    ],
    en: [
      "Setting schedule",
      "Standing by",
      "Waiting on timer",
      "Ticking patiently",
    ],
  },
  testing: {
    zh: [
      "正在跑测试",
      "逐项核验断言中",
      "实盘验货中",
      "祈祷测试全绿通过",
    ],
    en: [
      "Running tests",
      "Verifying assertions",
      "Checking edge cases",
      "Hoping for all green",
    ],
  },
  building_checking: {
    zh: [
      "类型检查与构建中",
      "编译打包装配中",
      "拧紧最后一颗螺丝",
      "校验代码健壮性",
    ],
    en: [
      "Checking types & building",
      "Compiling artifacts",
      "Tightening the bolts",
      "Validating build",
    ],
  },
  reading: {
    zh: [
      "正在翻看文件",
      "逐行摸清底细中",
      "戴上放大镜看细节",
      "翻阅目录结构中",
    ],
    en: [
      "Reading files",
      "Inspecting details",
      "Skimming source lines",
      "Checking directory",
    ],
  },
  searching: {
    zh: [
      "全库检索线索中",
      "顺藤摸瓜找位置",
      "地毯式排查关联项",
      "锁定关键符号中",
    ],
    en: [
      "Searching codebase",
      "Tracing references",
      "Hunting down clues",
      "Locating symbols",
    ],
  },
  editing: {
    zh: [
      "正在改写文件",
      "精准落盘写入中",
      "敲键盘打磨细节",
      "稳步落笔修改中",
    ],
    en: [
      "Editing files",
      "Writing changes to disk",
      "Polishing implementation",
      "Applying patch",
    ],
  },
  web_research: {
    zh: [
      "联网检索资料中",
      "冲浪翻找一手线索",
      "扒拉网页信息中",
      "核对外部文档中",
    ],
    en: [
      "Searching the web",
      "Browsing sources",
      "Gathering web intel",
      "Checking online docs",
    ],
  },
  gui_automation: {
    zh: [
      "实盘界面操控中",
      "点按屏幕核验状态",
      "盯着页面反馈看",
      "驱动模拟器实测中",
    ],
    en: [
      "Driving UI & browser",
      "Clicking & verifying",
      "Inspecting live screen",
      "Testing in simulator",
    ],
  },
  running_command: {
    zh: [
      "执行终端命令中",
      "命令行里干活中",
      "盯着终端输出看",
      "跑脚本拉结果中",
    ],
    en: [
      "Running command",
      "Executing in shell",
      "Watching stdout",
      "Running local script",
    ],
  },
  tool_generic: {
    zh: [
      "调用工具处理中",
      "借用外部能力干活",
      "小工具连轴转中",
      "等待工具回传结果",
    ],
    en: [
      "Running tool",
      "Invoking capability",
      "Working with tools",
      "Awaiting tool output",
    ],
  },
  error_recovery: {
    zh: [
      "遇到报错，换路排查中",
      "稳住，看看哪里卡住了",
      "调整思路再试一招",
      "绕开暗礁重新规划",
    ],
    en: [
      "Hit a snag, rerouting",
      "Diagnosing tool error",
      "Adjusting the plan",
      "Trying another angle",
    ],
  },
  digesting: {
    zh: [
      "消化结果，推演下一步",
      "拿着刚查到的线索琢磨",
      "串联信息拼版图中",
      "盘算下一招怎么走",
    ],
    en: [
      "Digesting tool output",
      "Connecting the findings",
      "Planning next step",
      "Weighing options",
    ],
  },
  deep_thinking: {
    zh: [
      "深度推理中",
      "大脑高速运转中",
      "小熊挠头琢磨中",
      "疯狂头脑风暴中",
      "权衡方案利弊中",
      "顺着线头往下捋",
    ],
    en: [
      "Pondering",
      "Ruminating",
      "Cogitating",
      "Connecting the dots",
      "Crunching thoughts",
      "Marinating ideas",
    ],
  },
  drafting_reply: {
    zh: [
      "正在撰写回复",
      "奋笔疾书整理答案",
      "把思路写成大白话",
      "收尾敲字中",
    ],
    en: [
      "Drafting reply",
      "Writing response",
      "Putting words together",
      "Wrapping up answer",
    ],
  },
};

const TOOL_TITLE_TRANSLATIONS: Record<string, { zh: string; en: string }> = {
  run_command: { zh: "执行终端命令", en: "Run command" },
  bash: { zh: "执行终端命令", en: "Run command" },
  execute: { zh: "执行操作", en: "Execute" },
  command_execution: { zh: "执行命令", en: "Run command" },
  view_file: { zh: "读取文件", en: "Read file" },
  read_file: { zh: "读取文件", en: "Read file" },
  read: { zh: "读取文件", en: "Read file" },
  write_to_file: { zh: "写入文件", en: "Write file" },
  write_file: { zh: "写入文件", en: "Write file" },
  replace_file_content: { zh: "修改文件", en: "Edit file" },
  multi_replace_file_content: { zh: "批量修改文件", en: "Multi-edit file" },
  edit_file: { zh: "修改文件", en: "Edit file" },
  edit: { zh: "修改文件", en: "Edit file" },
  file_change: { zh: "修改文件", en: "Edit file" },
  grep_search: { zh: "检索文本", en: "Search text" },
  find_by_name: { zh: "查找文件", en: "Find files" },
  list_dir: { zh: "查看目录", en: "List directory" },
  search_web: { zh: "联网检索", en: "Web search" },
  read_url_content: { zh: "读取网页", en: "Read webpage" },
  call_mcp_tool: { zh: "调用 MCP 工具", en: "Call MCP tool" },
  tedcub_schedule: { zh: "定时提醒与执行", en: "Schedule task" },
  schedule: { zh: "定时等待", en: "Schedule / Wait" },
  search_chat_history: { zh: "检索历史对话", en: "Search chat history" },
  tedcub_search_chat_history: { zh: "检索历史对话", en: "Search chat history" },
  query_chat_dataset: { zh: "查询本地记忆库", en: "Query chat dataset" },
  tedcub_query_chat_dataset: { zh: "查询本地记忆库", en: "Query chat dataset" },
  get_hot_context: { zh: "读取热点上下文", en: "Get hot context" },
  tedcub_get_hot_context: { zh: "读取热点上下文", en: "Get hot context" },
  sop_hub_search: { zh: "检索 SOP 中枢", en: "Search SOP hub" },
  sop_hub_read_node: { zh: "读取 SOP 节点", en: "Read SOP node" },
  sop_validate_graph: { zh: "校验 SOP 图谱", en: "Validate SOP graph" },
  sop_backprop: { zh: "沉淀 SOP 经验", en: "Record SOP field note" },
  tedcub_sop_backprop: { zh: "沉淀 SOP 经验", en: "Record SOP field note" },
  update_sop_state: { zh: "更新 SOP 状态", en: "Update SOP state" },
  tedcub_update_sop_state: { zh: "更新 SOP 状态", en: "Update SOP state" },
  register_logical_asset: { zh: "登记关联资产", en: "Register asset" },
  tedcub_register_asset: { zh: "登记关联资产", en: "Register asset" },
  append_trail: { zh: "记录避坑痕量", en: "Append trail" },
  tedcub_append_trail: { zh: "记录避坑痕量", en: "Append trail" },
  run_channel_action: { zh: "执行通道动作", en: "Run channel action" },
  tedcub_robot_observe: { zh: "观察物理机器人", en: "Observe physical robot" },
  tedcub_robot_act: { zh: "操控物理机器人", en: "Control physical robot" },
  tedcub_robot_env: { zh: "管理机器人仿真环境", en: "Manage robot environment" },
};

function findLatestActiveStep(steps: ExecutionStep[]): ExecutionStep | undefined {
  let fallback: ExecutionStep | undefined;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.state !== "active") continue;
    if (step.kind === "tool") return step;
    if (!fallback) fallback = step;
  }
  return fallback;
}

export function classifyToolStepPhase(step: ExecutionStep): ExecutionPhase {
  const hay = `${step.id} ${step.title} ${step.detail || ""}`.toLowerCase();

  if (
    /授权确认|等待你的确认|向你确认|approval\s*·|confirming \d+ question|waiting for your/.test(
      hay,
    )
  ) {
    return "waiting_approval";
  }

  if (
    /\b(?:tedcub_schedule|schedule)\b|定时提醒|定时等待|\bsleep\s+\d+(?:\.\d+)?|\btimeout\b.*\/t|倒计时/.test(
      hay,
    )
  ) {
    return "scheduling_waiting";
  }

  if (
    /\b(?:vitest|jest|pytest|mocha|ava|playwright|cypress)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::\S+)?\b|\bcargo\s+test\b|\bgo\s+test\b|test:resilience|test:clis|verify-[a-z0-9-]+/.test(
      hay,
    )
  ) {
    return "testing";
  }

  if (
    /\btsc\b|typecheck|\b(?:eslint|prettier|biome)\b|\b(?:vite|esbuild)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build(?::\S+)?\b|\bcargo\s+build\b|\b(?:xcodebuild|swift\s+build)\b|build:web|build:server/.test(
      hay,
    )
  ) {
    return "building_checking";
  }

  if (
    /\b(?:cua-driver|agentlimb|tabs_context|tab_new|tab_activate|read_page|form_input|upload_file)\b|\bbrowser_(?:prepare|navigate|click|type|select|pointer|screenshot)\b/.test(
      hay,
    )
  ) {
    return "gui_automation";
  }

  if (
    /\b(?:search_web|read_url_content|web_search)\b|联网检索|读取网页|\bcurl\s+https?:\/\//.test(
      hay,
    )
  ) {
    return "web_research";
  }

  if (
    /\bsop_|\b(?:search_chat_history|query_chat_dataset|get_hot_context|update_sop_state|register_logical_asset|append_trail|tedcub_query_chat_dataset|tedcub_search_chat_history|tedcub_get_hot_context|tedcub_update_sop_state|tedcub_register_asset|tedcub_append_trail|tedcub_sop_backprop|tedcub_sop_update_run)\b|检索历史|记忆库|热点上下文|sop\s*中枢|sop\s*节点|sop\s*状态/.test(
      hay,
    )
  ) {
    return "sop_context";
  }

  if (
    /\b(?:write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|file_change)\b|写入文件|修改文件|批量修改/.test(
      hay,
    )
  ) {
    return "editing";
  }

  if (
    /\b(?:grep_search|find_by_name)\b|检索文本|查找文件|(?:^|[:：\s])(?:rg|grep|ag|fd)\s+/.test(
      hay,
    )
  ) {
    return "searching";
  }

  if (
    /\b(?:read_file|view_file|list_dir)\b|读取文件|查看目录|(?:^|[:：\s])(?:cat|head|tail|ls|wc)\s+/.test(
      hay,
    )
  ) {
    return "reading";
  }

  if (
    /\b(?:run_command|bash|command_execution)\b|执行终端命令|执行命令/.test(hay)
  ) {
    return "running_command";
  }

  return "tool_generic";
}

/**
 * Classifies the current live turn into an accurate semantic phase so the status bar
 * always reflects reality (Start -> Process/Tool/Wait -> Drafting -> Done).
 */
export function classifyExecutionPhase(ctx: ExecutionPhaseContext): ExecutionPhase {
  if (ctx.hasPendingApproval) {
    return "waiting_approval";
  }

  const activeStep = findLatestActiveStep(ctx.steps);
  const hasCompletedTools = ctx.steps.some(
    (s) => s.kind === "tool" && s.state !== "active",
  );

  if (activeStep) {
    if (activeStep.kind === "sop") {
      return "sop_context";
    }
    if (activeStep.kind === "status") {
      const titleLower = activeStep.title.toLowerCase();
      if (/确认|approval|confirm|waiting/.test(titleLower)) {
        return "waiting_approval";
      }
      return "digesting";
    }
    if (activeStep.kind === "tool") {
      return classifyToolStepPhase(activeStep);
    }
    // activeStep.kind === "thinking"
    const titleLower = activeStep.title.toLowerCase();
    if (/报错|调整路径|error|adjusting plan|连通性探活|自动探活|connectivity probe|half-open probe/.test(titleLower)) {
      return "error_recovery";
    }
    if (/消化|规划下一步|reviewing tool|planning next/.test(titleLower)) {
      return "digesting";
    }
    if (/深度推理|deep reasoning/.test(titleLower) || Boolean(activeStep.outputPreview?.trim())) {
      return "deep_thinking";
    }
    if (activeStep.id === "boot" || (!hasCompletedTools && /思考与规划|thinking & planning/.test(titleLower))) {
      return "boot";
    }
    return hasCompletedTools ? "digesting" : "deep_thinking";
  }

  if (ctx.live && ctx.hasStartedText) {
    return "drafting_reply";
  }

  if (ctx.steps.length === 0) {
    return "boot";
  }

  return hasCompletedTools ? "digesting" : "deep_thinking";
}

export function getPhasePhrases(phase: ExecutionPhase, language: AppLanguage): string[] {
  const entry = PHASE_PHRASES[phase];
  return language === "en" ? entry.en : entry.zh;
}

export function formatDurationCompact(ms?: number): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return "";
  const safeMs = Math.max(0, ms);
  if (safeMs < 1000) return `${Math.round(safeMs)}ms`;
  const totalTenths = Math.round(safeMs / 100);
  if (totalTenths < 600) {
    return `${(totalTenths / 10).toFixed(1)}s`;
  }
  const totalSec = safeMs < 60_000 ? 60 : Math.floor(safeMs / 1000);
  if (totalSec < 3600) {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}m ${String(secs).padStart(2, "0")}s`;
  }
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${hours}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
}

export function buildDoneSummary(params: {
  steps: ExecutionStep[];
  sopActivation?: SopActivationSummary;
  totalDurationMs?: number;
  language: AppLanguage;
}): string {
  const { steps, sopActivation, totalDurationMs, language } = params;
  const isEn = language === "en";
  const toolSteps = steps.filter((s) => s.kind === "tool");
  const blockedCount = steps.filter((s) => s.state === "blocked").length;
  const errorCount = steps.filter((s) => s.state === "error").length;
  const matchedSop =
    sopActivation?.mode === "matched" ? sopActivation.matchedMasterId : null;

  const hasTests = toolSteps.some((s) => classifyToolStepPhase(s) === "testing");
  const hasBuilds = toolSteps.some(
    (s) => classifyToolStepPhase(s) === "building_checking",
  );

  const head = totalDurationMs
    ? toolSteps.length > 0
      ? isEn
        ? `Worked for ${formatDurationCompact(totalDurationMs)}`
        : `已处理 ${formatDurationCompact(totalDurationMs)}`
      : isEn
        ? `Thought for ${formatDurationCompact(totalDurationMs)}`
        : `已思考 ${formatDurationCompact(totalDurationMs)}`
    : isEn
      ? `Completed ${steps.length} steps`
      : `已完成 ${steps.length} 步`;

  const highlight =
    errorCount > 0
      ? null
      : hasTests
        ? isEn
          ? "tested"
          : "已验测试"
        : hasBuilds
          ? isEn
            ? "checked"
            : "已校验"
          : null;

  return [
    head,
    matchedSop ? `SOP: ${matchedSop}` : null,
    toolSteps.length > 0
      ? isEn
        ? `${toolSteps.length} tool${toolSteps.length > 1 ? "s" : ""}`
        : `${toolSteps.length} 次工具`
      : null,
    highlight,
    blockedCount > 0
      ? isEn
        ? `${blockedCount} blocked`
        : `拦截 ${blockedCount}`
      : null,
    errorCount > 0
      ? isEn
        ? `${errorCount} error${errorCount > 1 ? "s" : ""}`
        : `异常 ${errorCount}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function formatExecutionStepTitle(
  title: string,
  language: AppLanguage,
): string {
  const isZh = language === "zh-CN";

  // Handle prefixed raw tool names emitted by Pi engine / CLI runners
  const toolPrefixes = ["执行工具 · ", "调用工具 · ", "Tool · ", "调用工具 "];
  for (const prefix of toolPrefixes) {
    if (title.startsWith(prefix)) {
      const rawName = title.slice(prefix.length).trim();
      const mapped = TOOL_TITLE_TRANSLATIONS[rawName];
      if (mapped) {
        return isZh ? mapped.zh : mapped.en;
      }
      return `${isZh ? "执行工具" : "Tool"} · ${rawName}`;
    }
  }

  if (isZh) {
    if (title === "SOP sparse activation & trail sniff") {
      return "SOP 内核稀疏激活与避坑嗅探";
    }
    if (title === "SOP guardrail check") return "SOP 避坑护栏嗅探";
    if (title.startsWith("SOP Activated · ")) {
      return `SOP 稀疏激活 · ${title.slice("SOP Activated · ".length)}`;
    }
    if (title === "Thinking & planning" || title === "Warming up") {
      return "模型思考与规划";
    }
    if (title === "Deep reasoning") return "深度推理中";
    if (title === "Reasoning") return "推理过程";
    if (title === "Handling tool error & adjusting plan") {
      return "处理工具报错并调整路径";
    }
    if (title === "Reviewing tool output & planning next step") {
      return "消化工具结果并规划下一步";
    }
    return title;
  }

  if (title === "SOP 内核稀疏激活与避坑嗅探") {
    return "SOP sparse activation & trail sniff";
  }
  if (title === "SOP 避坑护栏嗅探") return "SOP guardrail check";
  if (title.startsWith("SOP 稀疏激活 · ")) {
    return `SOP Activated · ${title.slice("SOP 稀疏激活 · ".length)}`;
  }
  if (title === "模型思考与规划" || title === "正在梳理思路") {
    return "Thinking & planning";
  }
  if (title === "深度推理中") return "Deep reasoning";
  if (title === "推理过程") return "Reasoning";
  if (title === "分析与决策") return "Analyzing & deciding";
  if (title.startsWith("授权确认 · ")) {
    return `Approval · ${title.slice("授权确认 · ".length)}`;
  }
  if (title.startsWith("SOP 门禁拦截 · ")) {
    return `SOP Gate Blocked · ${title.slice("SOP 门禁拦截 · ".length)}`;
  }
  if (title.startsWith("授权策略拦截 · ")) {
    return `Policy Blocked · ${title.slice("授权策略拦截 · ".length)}`;
  }
  if (title === "处理工具报错并调整路径") {
    return "Handling tool error & adjusting plan";
  }
  if (title === "消化工具结果并规划下一步") {
    return "Reviewing tool output & planning next step";
  }
  if (title === "续接缓存已失效，自动重开干净会话") {
    return "Session cache expired; restarted cleanly";
  }

  for (const mapped of Object.values(TOOL_TITLE_TRANSLATIONS)) {
    if (title === mapped.zh) return mapped.en;
  }
  return title;
}
