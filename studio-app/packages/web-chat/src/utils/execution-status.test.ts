import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionStep } from "../api";
import {
  buildDoneSummary,
  classifyExecutionPhase,
  classifyToolStepPhase,
  formatDurationCompact,
  formatExecutionStepTitle,
  getPhasePhrases,
} from "./execution-status";

test("classifyExecutionPhase covers Start -> Process (tool/think/wait) -> Drafting -> Done", () => {
  // Start / boot
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: false,
      steps: [],
    }),
    "boot",
  );

  // SOP context check
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: false,
      steps: [
        {
          id: "sop_activate",
          kind: "sop",
          title: "SOP 内核稀疏激活与避坑嗅探",
          state: "active",
        },
      ],
    }),
    "sop_context",
  );

  // Screenshot scenario: model emitted interim text AND is actively running a test command!
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: true,
      steps: [
        {
          id: "t1",
          kind: "tool",
          title: "执行终端命令",
          detail: "npm run test:resilience",
          state: "active",
        },
      ],
    }),
    "testing",
  );

  // Building / typecheck
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: true,
      steps: [
        {
          id: "t2",
          kind: "tool",
          title: "执行终端命令",
          detail: "npm run typecheck && npm run build:web",
          state: "active",
        },
      ],
    }),
    "building_checking",
  );

  // Scheduled task / waiting
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: false,
      steps: [
        {
          id: "t3",
          kind: "tool",
          title: "执行工具 · tedcub_schedule",
          detail: "action=create, mode=execute",
          state: "active",
        },
      ],
    }),
    "scheduling_waiting",
  );

  // Pending approval overrides everything
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: false,
      hasPendingApproval: true,
      steps: [
        {
          id: "t4",
          kind: "tool",
          title: "执行终端命令",
          detail: "rm -rf dist",
          state: "active",
        },
      ],
    }),
    "waiting_approval",
  );

  // Post-tool digesting vs error recovery
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: false,
      steps: [
        { id: "t1", kind: "tool", title: "读取文件", state: "done" },
        {
          id: "next",
          kind: "thinking",
          title: "消化工具结果并规划下一步",
          state: "active",
        },
      ],
    }),
    "digesting",
  );
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: false,
      steps: [
        { id: "t1", kind: "tool", title: "执行终端命令", state: "error" },
        {
          id: "next",
          kind: "thinking",
          title: "处理工具报错并调整路径",
          state: "active",
        },
      ],
    }),
    "error_recovery",
  );

  // Live streaming final reply (no active step)
  assert.equal(
    classifyExecutionPhase({
      live: true,
      hasStartedText: true,
      steps: [{ id: "t1", kind: "tool", title: "读取文件", state: "done" }],
    }),
    "drafting_reply",
  );
});

test("classifyToolStepPhase distinguishes read, search, edit, web, gui, and command", () => {
  const mk = (title: string, detail?: string): ExecutionStep => ({
    id: "x",
    kind: "tool",
    title,
    detail,
    state: "active",
  });

  assert.equal(classifyToolStepPhase(mk("执行工具 · read_file", "App.tsx")), "reading");
  assert.equal(classifyToolStepPhase(mk("检索文本", "ExecutionTimeline")), "searching");
  assert.equal(classifyToolStepPhase(mk("执行工具 · edit_file", "styles.css")), "editing");
  assert.equal(classifyToolStepPhase(mk("联网检索", "Claude Code spinner")), "web_research");
  assert.equal(
    classifyToolStepPhase(mk("调用 MCP 工具", "agentlimb:read_page")),
    "gui_automation",
  );
  assert.equal(
    classifyToolStepPhase(mk("执行终端命令", "git status")),
    "running_command",
  );
});

test("getPhasePhrases & buildDoneSummary & formatExecutionStepTitle produce bilingual output", () => {
  assert.ok(getPhasePhrases("deep_thinking", "zh-CN").length >= 4);
  assert.ok(getPhasePhrases("deep_thinking", "en").length >= 4);

  assert.equal(formatExecutionStepTitle("执行工具 · tedcub_schedule", "zh-CN"), "定时提醒与执行");
  assert.equal(formatExecutionStepTitle("Tool · read_file", "en"), "Read file");

  const doneWithTools = buildDoneSummary({
    steps: [
      { id: "1", kind: "thinking", title: "深度推理中", state: "done" },
      {
        id: "2",
        kind: "tool",
        title: "执行终端命令",
        detail: "npm test",
        state: "done",
      },
    ],
    totalDurationMs: 6420,
    language: "zh-CN",
  });
  assert.equal(doneWithTools, "已处理 6.4s · 1 次工具 · 已验测试");

  const doneThinkOnly = buildDoneSummary({
    steps: [{ id: "1", kind: "thinking", title: "深度推理中", state: "done" }],
    totalDurationMs: 2100,
    language: "en",
  });
  assert.equal(doneThinkOnly, "Thought for 2.1s");
});

test("formatDurationCompact rolls over cleanly from ms to s, m, and h", () => {
  assert.equal(formatDurationCompact(0), "0ms");
  assert.equal(formatDurationCompact(450), "450ms");
  assert.equal(formatDurationCompact(2100), "2.1s");
  assert.equal(formatDurationCompact(59_900), "59.9s");
  assert.equal(formatDurationCompact(59_960), "1m 00s");
  assert.equal(formatDurationCompact(60_000), "1m 00s");
  assert.equal(formatDurationCompact(65_000), "1m 05s");
  assert.equal(formatDurationCompact(3_599_000), "59m 59s");
  assert.equal(formatDurationCompact(3_600_000), "1h 00m 00s");
  assert.equal(formatDurationCompact(3_665_000), "1h 01m 05s");

  const doneLong = buildDoneSummary({
    steps: [{ id: "1", kind: "thinking", title: "深度推理中", state: "done" }],
    totalDurationMs: 3_665_000,
    language: "zh-CN",
  });
  assert.equal(doneLong, "已思考 1h 01m 05s");
});
