import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { ChatSopEngine, type StreamTurnEvent } from "./engine.js";
import {
  formatInteractivePromptFallbackText,
  interactivePromptSignature,
  isInteractivePromptToolName,
  normalizeInteractivePromptPayload,
} from "./interactive-prompt-parser.js";

async function main() {
  console.log("=== 1. Tool Name Matching ===");
  assert.equal(isInteractivePromptToolName("ask_question"), true);
  assert.equal(isInteractivePromptToolName("default_api:ask_question"), true);
  assert.equal(isInteractivePromptToolName("AskUserQuestion"), true);
  assert.equal(isInteractivePromptToolName("ask_user_question"), true);
  assert.equal(isInteractivePromptToolName("request_user_input"), true);
  assert.equal(isInteractivePromptToolName("confirm_action"), true);
  assert.equal(isInteractivePromptToolName("update_plan"), false);
  assert.equal(isInteractivePromptToolName("read_file"), false);
  assert.equal(isInteractivePromptToolName(""), false);
  assert.equal(isInteractivePromptToolName(null), false);

  console.log("=== 2. Antigravity `ask_question` Multi-Step Normalization ===");
  const agyPrompt = normalizeInteractivePromptPayload(
    {
      questions: [
        {
          is_multi_select: false,
          question: "这个新项目预计是什么形态？",
          options: [
            "(Recommended) macOS / iOS 原生应用（Swift / SwiftUI）",
            "Web 应用 / 网站（Next.js / React）",
            "命令行工具 / 自动化脚本",
            "其他形态（请在补充说明里告诉我）",
          ],
        },
        {
          is_multi_select: true,
          question: "需要同时支持哪些能力？",
          options: ["离线优先（推荐）", "云端同步", "插件扩展"],
        },
      ],
    },
    "agy-acp",
  );
  assert.ok(agyPrompt, "agy payload should parse");
  assert.equal(agyPrompt.source, "agy-acp");
  assert.equal(agyPrompt.questions.length, 2);
  // Q1: trailing "其他形态（...）" deduplicated, (Recommended) stripped & marked
  assert.equal(agyPrompt.questions[0].kind, "single");
  assert.equal(agyPrompt.questions[0].options.length, 3);
  assert.equal(agyPrompt.questions[0].options[0].recommended, true);
  assert.equal(
    agyPrompt.questions[0].options[0].label,
    "macOS / iOS 原生应用（Swift / SwiftUI）",
  );
  // Q2: multi-select + Chinese trailing （推荐） marker
  assert.equal(agyPrompt.questions[1].kind, "multi");
  assert.equal(agyPrompt.questions[1].options[0].recommended, true);
  assert.equal(agyPrompt.questions[1].options[0].label, "离线优先");

  console.log("=== 3. Claude Code `AskUserQuestion` & Codex `request_user_input` ===");
  const claudePrompt = normalizeInteractivePromptPayload(
    {
      rawInput: {
        questions: [
          {
            header: "Storage",
            question: "Which database backend should we use?",
            multiSelect: false,
            options: [
              { label: "SQLite (Recommended)", description: "Single local file, zero setup" },
              { label: "PostgreSQL", description: "Multi-tenant server DB" },
            ],
          },
        ],
      },
    },
    "harness-pi",
  );
  assert.ok(claudePrompt);
  assert.equal(claudePrompt.questions[0].header, "Storage");
  assert.equal(claudePrompt.questions[0].kind, "single");
  assert.equal(claudePrompt.questions[0].options[0].label, "SQLite");
  assert.equal(claudePrompt.questions[0].options[0].recommended, true);
  assert.equal(claudePrompt.questions[0].options[0].description, "Single local file, zero setup");

  console.log("=== 4. Binary Yes/No Confirmation Detection & Non-Binary Guard ===");
  const implicitConfirmZh = normalizeInteractivePromptPayload({
    questions: [
      {
        question: "是否确认按此方案立即执行？",
        options: ["是，确认执行", "否，暂不执行"],
      },
    ],
  });
  assert.ok(implicitConfirmZh);
  assert.equal(implicitConfirmZh.questions[0].kind, "confirm");
  assert.equal(implicitConfirmZh.questions[0].options[0].confirmValue, "yes");
  assert.equal(implicitConfirmZh.questions[0].options[1].confirmValue, "no");

  const reversedConfirmEn = normalizeInteractivePromptPayload({
    questions: [
      {
        question: "Deploy to production now?",
        options: ["Cancel deployment", "Confirm and deploy"],
      },
    ],
  });
  assert.ok(reversedConfirmEn);
  assert.equal(reversedConfirmEn.questions[0].kind, "confirm");
  assert.equal(reversedConfirmEn.questions[0].options[0].confirmValue, "no");
  assert.equal(reversedConfirmEn.questions[0].options[1].confirmValue, "yes");

  const explicitConfirmNoOpts = normalizeInteractivePromptPayload({
    question: "是否同步推送到远程仓库？",
    kind: "confirm",
  });
  assert.ok(explicitConfirmNoOpts);
  assert.equal(explicitConfirmNoOpts.questions[0].kind, "confirm");
  assert.equal(explicitConfirmNoOpts.questions[0].options.length, 2);
  assert.equal(explicitConfirmNoOpts.questions[0].options[0].confirmValue, "yes");
  assert.equal(explicitConfirmNoOpts.questions[0].options[1].confirmValue, "no");

  // Two non-binary options should remain "single", NOT "confirm"
  const twoChoiceNotConfirm = normalizeInteractivePromptPayload({
    questions: [
      {
        question: "优先哪个端？",
        options: ["macOS 桌面端", "Web 浏览器端"],
      },
    ],
  });
  assert.ok(twoChoiceNotConfirm);
  assert.equal(twoChoiceNotConfirm.questions[0].kind, "single");

  // Only 2 options where 2nd is "其他" should NOT strip down to 1 option
  const keepMinTwoOpts = normalizeInteractivePromptPayload({
    questions: [
      {
        question: "选一个",
        options: ["默认方案", "其他"],
      },
    ],
  });
  assert.ok(keepMinTwoOpts);
  assert.equal(keepMinTwoOpts.questions[0].options.length, 2);

  console.log("=== 5. Malformed, Duplicate IDs, Stringified JSON & Expanded Other Dedup ===");
  assert.equal(normalizeInteractivePromptPayload(null), null);
  assert.equal(normalizeInteractivePromptPayload({}), null);
  assert.equal(normalizeInteractivePromptPayload({ questions: [] }), null);
  assert.equal(
    normalizeInteractivePromptPayload({ questions: [{ question: "No options", options: [] }] }),
    null,
  );

  // Stringified JSON payload + duplicate question/option IDs + expanded "其他 / 自定义" dedup
  const tricky = normalizeInteractivePromptPayload(
    JSON.stringify({
      questions: [
        {
          id: "dup_q",
          question: "问题一？",
          options: [
            { id: "dup_opt", label: "选项 1" },
            { id: "dup_opt", label: "选项 2" },
            { id: "dup_opt", label: "其他 / 自定义" },
          ],
        },
        {
          id: "dup_q",
          question: "问题二？",
          options: ["方案甲", "方案乙", "以上都不是，我来补充"],
        },
      ],
    }),
    "harness-pi",
  );
  assert.ok(tricky, "stringified JSON payload should parse");
  assert.equal(tricky.questions.length, 2);
  assert.notEqual(
    tricky.questions[0].id,
    tricky.questions[1].id,
    "duplicate question IDs must be deduplicated",
  );
  assert.equal(tricky.questions[0].options.length, 2, "trailing '其他 / 自定义' should be stripped");
  assert.notEqual(
    tricky.questions[0].options[0].id,
    tricky.questions[0].options[1].id,
    "duplicate option IDs must be deduplicated",
  );
  assert.equal(
    tricky.questions[1].options.length,
    2,
    "trailing '以上都不是，我来补充' should be stripped",
  );

  console.log("=== 6. Fallback Markdown Formatting & Signatures ===");
  const zhFallback = formatInteractivePromptFallbackText(agyPrompt, "zh-CN");
  assert.match(zhFallback, /\*\*A\.\*\* macOS \/ iOS 原生应用/);
  assert.match(zhFallback, /（推荐）/);
  const enFallback = formatInteractivePromptFallbackText(claudePrompt, "en");
  assert.match(enFallback, /\*\*A\.\*\* SQLite \(Recommended\)/);
  assert.ok(interactivePromptSignature(agyPrompt).length > 10);

  console.log("=== 7. Full Pi Harness Engine + SQLite Persistence Round-Trip ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-prompt-verify-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
    });
    const engine = new ChatSopEngine(kernel, { mode: "demo" });

    const events1: StreamTurnEvent[] = [];
    const res1 = await engine.sendDraftMessage(
      "请帮我测试选择题和计划确认",
      (ev) => events1.push(ev),
      { locale: "zh-CN" },
    );

    const promptEvents = events1.filter((e) => e.type === "interactive_prompt");
    assert.equal(promptEvents.length, 1, "should emit interactive_prompt SSE event");
    assert.ok(res1.interactivePrompt, "SendMessageResult should include interactivePrompt");
    assert.equal(res1.interactivePrompt.questions.length, 3);
    assert.equal(res1.interactivePrompt.questions[0].kind, "single");
    assert.equal(res1.interactivePrompt.questions[1].kind, "multi");
    assert.equal(res1.interactivePrompt.questions[2].kind, "confirm");
    assert.ok(
      res1.assistantMessage.meta?.interactivePrompt,
      "assistantMessage.meta should persist interactivePrompt",
    );
    // Verify ExecutionTimeline does NOT contain raw JSON tool spam for ask_user_question
    assert.equal(
      res1.steps.some((s) => s.title.includes("ask_user_question")),
      false,
      "Pi Harness must intercept ask_user_question cleanly instead of dumping raw tool step",
    );
    assert.equal(
      res1.steps.some((s) => s.kind === "status" && s.title.includes("向你确认 3 个问题")),
      true,
      "Pi Harness should emit clean status step for interactive confirmation",
    );

    // Reload from SQLite to confirm persistence across refresh / room switch
    const reloaded = kernel.getSegmentMessages(res1.room.id);
    const lastMsg = reloaded.messages[reloaded.messages.length - 1];
    assert.equal(lastMsg.role, "assistant");
    assert.equal(lastMsg.meta?.interactivePrompt?.id, res1.interactivePrompt.id);

    // Turn 2: Submit formatted wizard answer -> conversation continues cleanly
    const res2 = await engine.sendMessage(
      res1.room.id,
      "已确认以下选择：\n1. **这个新模块优先采用哪种交互承载方式？**：输入框上方无缝滑出抽屉\n2. **交互面板需要同时启用哪些增强能力？（可多选）**：末尾自定义补充输入框；自定义：暗黑模式兼容\n3. **方案确定后，是否立即自动跑完类型检查与本地打包验证？**：是，确认并自动验收",
    );
    assert.equal(res2.assistantMessage.meta?.interactivePrompt, undefined);

    // Turn 3: Single-question Yes/No confirmation
    const res3 = await engine.sendMessage(res1.room.id, "只测确认，是否确认执行");
    assert.ok(res3.interactivePrompt);
    assert.equal(res3.interactivePrompt.questions.length, 1);
    assert.equal(res3.interactivePrompt.questions[0].kind, "confirm");
    assert.equal(res3.interactivePrompt.questions[0].options[0].confirmValue, "yes");
    assert.equal(res3.interactivePrompt.questions[0].options[1].confirmValue, "no");

    // Turn 4: Pi Harness empty-text fallback after ask_user_question (must generate clean Markdown, NOT "模型返回了空内容")
    const res4 = await engine.sendMessage(res1.room.id, "测试空正文提问", undefined, {
      locale: "zh-CN",
    });
    assert.ok(res4.interactivePrompt, "Turn 4 should capture interactivePrompt");
    assert.equal(
      res4.assistantMessage.content.includes("模型返回了空内容"),
      false,
      "Empty post-tool text must NOT fall back to empty-reply error text",
    );
    assert.match(
      res4.assistantMessage.content,
      /\*\*A\.\*\*/,
      "Empty post-tool text should render clean Markdown options fallback",
    );

    console.log("ALL INTERACTIVE PROMPT CHECKS PASSED!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
