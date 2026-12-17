import crypto from "node:crypto";
import type {
  AppLocale,
  InteractivePromptPayload,
  InteractiveQuestion,
  InteractiveQuestionKind,
  InteractiveQuestionOption,
} from "@chat-sop/sop-kernel";

const INTERACTIVE_PROMPT_TOOL_NAMES = new Set([
  "ask_question",
  "ask_user_question",
  "askuserquestion",
  "request_user_input",
  "ask_user",
  "confirm_action",
  "request_confirmation",
]);

export function isInteractivePromptToolName(toolName: string | undefined | null): boolean {
  if (!toolName) return false;
  const normalized = toolName.trim().toLowerCase();
  if (INTERACTIVE_PROMPT_TOOL_NAMES.has(normalized)) return true;
  // Tolerate namespaced tool names such as "default_api:ask_question" or "mcp__ask_user_question"
  const tail = normalized.split(/[:/.]/).pop() || normalized;
  return INTERACTIVE_PROMPT_TOOL_NAMES.has(tail);
}

const RECOMMENDED_PREFIX_RE = /^(?:\(recommended\)|\[recommended\]|（推荐）|\(推荐\)|【推荐】|推荐[:：])\s*/i;
const RECOMMENDED_SUFFIX_RE = /\s*(?:\(recommended\)|\[recommended\]|（推荐）|\(推荐\)|【推荐】)$/i;

const OTHER_OPTION_RE =
  /^(?:(?:other|custom|none of the above|其他|其它|自定义|以上都不是)(?:[形态方式方案选项想法补充说明填写]*)(?:\s*[/／、,，]\s*(?:other|custom|其他|其它|自定义|自己写|补充说明)[填写]*)?(?:\s*[（(【\[][^）)】\]]*[）)】\]])?(?:\s*[，,：:]\s*(?:我来补充|我自己写|请补充|自定义填写|please specify|specify))?)\s*$/i;

const AFFIRMATIVE_RE =
  /^(?:是(?:的|，|,|。|！|!|\s|$)|确认|同意|继续|好(?:的|，|,|\s|$)|可以|允许|批准|执行|开始|yes\b|confirm\b|approve\b|proceed\b|continue\b|accept\b|ok\b)/i;

const NEGATIVE_RE =
  /^(?:否(?:，|,|。|！|!|\s|$)|取消|拒绝|暂不|不要|不(?:同意|需要|执行|继续|用|了|，|,|\s|$)|先不|稍后|停止|放弃|no\b|cancel\b|reject\b|deny\b|decline\b|abort\b|stop\b|skip\b)/i;

function stripRecommendedMarker(raw: string): { text: string; recommended: boolean } {
  let text = raw.trim();
  let recommended = false;
  if (RECOMMENDED_PREFIX_RE.test(text)) {
    text = text.replace(RECOMMENDED_PREFIX_RE, "").trim();
    recommended = true;
  }
  if (RECOMMENDED_SUFFIX_RE.test(text)) {
    text = text.replace(RECOMMENDED_SUFFIX_RE, "").trim();
    recommended = true;
  }
  return { text, recommended };
}

function normalizeOption(raw: unknown, idx: number): InteractiveQuestionOption | null {
  if (typeof raw === "string") {
    const { text, recommended } = stripRecommendedMarker(raw);
    if (!text) return null;
    return {
      id: `opt_${idx + 1}`,
      label: text.slice(0, 180),
      ...(recommended ? { recommended: true } : {}),
    };
  }
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const rawLabel = [rec.label, rec.title, rec.text, rec.name, rec.value].find(
    (v) => typeof v === "string" && v.trim(),
  ) as string | undefined;
  if (!rawLabel) return null;

  const { text: cleanLabel, recommended: markerRec } = stripRecommendedMarker(rawLabel);
  if (!cleanLabel) return null;

  const rawDesc = [rec.description, rec.detail, rec.subtitle, rec.hint].find(
    (v) => typeof v === "string" && v.trim(),
  ) as string | undefined;

  const rawId =
    typeof rec.id === "string" && rec.id.trim()
      ? rec.id.trim()
      : typeof rec.optionId === "string" && rec.optionId.trim()
        ? rec.optionId.trim()
        : `opt_${idx + 1}`;

  const recommended = rec.recommended === true || markerRec;
  const confirmValue =
    rec.confirmValue === "yes" || rec.confirmValue === "no" ? rec.confirmValue : undefined;

  return {
    id: rawId,
    label: cleanLabel.slice(0, 180),
    ...(rawDesc ? { description: rawDesc.trim().slice(0, 220) } : {}),
    ...(recommended ? { recommended: true } : {}),
    ...(confirmValue ? { confirmValue } : {}),
  };
}

function classifyBinaryConfirm(
  options: InteractiveQuestionOption[],
): InteractiveQuestionOption[] | null {
  if (options.length !== 2) return null;
  const [first, second] = options;
  if (first.confirmValue && second.confirmValue && first.confirmValue !== second.confirmValue) {
    return options;
  }
  const firstYes = AFFIRMATIVE_RE.test(first.label);
  const firstNo = NEGATIVE_RE.test(first.label);
  const secondYes = AFFIRMATIVE_RE.test(second.label);
  const secondNo = NEGATIVE_RE.test(second.label);

  if (firstYes && !firstNo && secondNo && !secondYes) {
    return [
      { ...first, confirmValue: "yes" },
      { ...second, confirmValue: "no" },
    ];
  }
  if (firstNo && !firstYes && secondYes && !secondNo) {
    return [
      { ...first, confirmValue: "no" },
      { ...second, confirmValue: "yes" },
    ];
  }
  return null;
}

function normalizeSingleQuestion(raw: unknown, idx: number): InteractiveQuestion | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const questionText = [rec.question, rec.prompt, rec.title, rec.text, rec.message].find(
    (v) => typeof v === "string" && v.trim(),
  ) as string | undefined;
  if (!questionText) return null;

  const header =
    typeof rec.header === "string" && rec.header.trim()
      ? rec.header.trim().slice(0, 32)
      : undefined;

  const rawMulti =
    rec.is_multi_select === true ||
    rec.isMultiSelect === true ||
    rec.multiSelect === true ||
    rec.multi_select === true ||
    rec.kind === "multi";

  const explicitConfirm =
    rec.kind === "confirm" || rec.type === "confirm" || rec.confirm === true;

  const rawOptionsList = Array.isArray(rec.options)
    ? rec.options
    : Array.isArray(rec.choices)
      ? rec.choices
      : [];

  let options: InteractiveQuestionOption[] = [];
  const seenOptionIds = new Set<string>();
  for (let i = 0; i < rawOptionsList.length && options.length < 8; i += 1) {
    const opt = normalizeOption(rawOptionsList[i], i);
    if (opt) {
      let uniqueId = opt.id;
      let suffix = 2;
      while (seenOptionIds.has(uniqueId)) {
        uniqueId = `${opt.id}_${suffix++}`;
      }
      seenOptionIds.add(uniqueId);
      options.push(uniqueId === opt.id ? opt : { ...opt, id: uniqueId });
    }
  }

  // Strip redundant trailing "Other / 其他（请补充说明）" option because the UI provides
  // a dedicated first-class custom text row below the lettered options.
  const allowCustom = rec.allowCustom !== false && rec.allow_custom !== false;
  if (allowCustom && options.length >= 3) {
    const last = options[options.length - 1];
    if (OTHER_OPTION_RE.test(last.label)) {
      options = options.slice(0, -1);
    }
  }

  let kind: InteractiveQuestionKind = rawMulti ? "multi" : "single";

  if (explicitConfirm) {
    kind = "confirm";
    if (options.length === 0) {
      const hasCjk = /[\u4e00-\u9fff]/.test(questionText);
      options = hasCjk
        ? [
            { id: "yes", label: "是，确认执行", confirmValue: "yes", recommended: true },
            { id: "no", label: "否，暂不执行", confirmValue: "no" },
          ]
        : [
            { id: "yes", label: "Yes, proceed", confirmValue: "yes", recommended: true },
            { id: "no", label: "No, cancel", confirmValue: "no" },
          ];
    } else if (options.length === 2) {
      const classified = classifyBinaryConfirm(options);
      if (classified) {
        options = classified;
      } else {
        options = [
          { ...options[0], confirmValue: options[0].confirmValue ?? "yes" },
          { ...options[1], confirmValue: options[1].confirmValue ?? "no" },
        ];
      }
    }
  } else if (!rawMulti && options.length === 2) {
    const classified = classifyBinaryConfirm(options);
    if (classified) {
      kind = "confirm";
      options = classified;
    }
  }

  if (options.length === 0) {
    return null;
  }

  const rawId =
    typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `q_${idx + 1}`;

  const customPlaceholder =
    typeof rec.customPlaceholder === "string" && rec.customPlaceholder.trim()
      ? rec.customPlaceholder.trim().slice(0, 80)
      : undefined;

  return {
    id: rawId,
    ...(header ? { header } : {}),
    question: questionText.trim().slice(0, 320),
    kind,
    options,
    allowCustom,
    ...(customPlaceholder ? { customPlaceholder } : {}),
  };
}

/**
 * Normalizes interactive question / confirmation payloads across:
 * - Antigravity (`agy`) `ask_question` ({ questions: [{ question, options: string[], is_multi_select }] })
 * - Claude Code `AskUserQuestion` ({ questions: [{ question, header, options: [{ label, description }], multiSelect }] })
 * - Codex `request_user_input` ({ questions: [{ id, header, question, options: [{ label, description }] }] })
 * - Tedcub Pi `ask_user_question` ({ title?, questions: [{ question, kind?, options, allowCustom? }] })
 * - Single-question confirm payloads ({ question, kind: "confirm", options? })
 */
export function normalizeInteractivePromptPayload(
  payload: unknown,
  source: InteractivePromptPayload["source"] = "harness-pi",
): InteractivePromptPayload | null {
  if (typeof payload === "string") {
    const trimmed = payload.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        return Array.isArray(parsed)
          ? normalizeInteractivePromptPayload({ questions: parsed }, source)
          : normalizeInteractivePromptPayload(parsed, source);
      } catch {
        return null;
      }
    }
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const rec = payload as Record<string, unknown>;

  // Unwrap common ACP/tool envelopes
  if (!Array.isArray(rec.questions) && typeof rec.questions !== "string" && !rec.question) {
    if (rec.args && (typeof rec.args === "object" || typeof rec.args === "string")) {
      return normalizeInteractivePromptPayload(rec.args, source);
    }
    if (rec.rawInput && (typeof rec.rawInput === "object" || typeof rec.rawInput === "string")) {
      return normalizeInteractivePromptPayload(rec.rawInput, source);
    }
    if (rec.parameters && (typeof rec.parameters === "object" || typeof rec.parameters === "string")) {
      return normalizeInteractivePromptPayload(rec.parameters, source);
    }
    if (rec.input && (typeof rec.input === "object" || typeof rec.input === "string")) {
      return normalizeInteractivePromptPayload(rec.input, source);
    }
  }

  let parsedQuestionsField: unknown = rec.questions;
  if (typeof parsedQuestionsField === "string") {
    const trimmedQ = parsedQuestionsField.trim();
    if (trimmedQ.startsWith("[")) {
      try {
        parsedQuestionsField = JSON.parse(trimmedQ);
      } catch {
        parsedQuestionsField = null;
      }
    }
  }

  const rawQuestions: unknown[] = Array.isArray(parsedQuestionsField)
    ? parsedQuestionsField
    : typeof rec.question === "string" && rec.question.trim()
      ? [rec]
      : [];

  if (rawQuestions.length === 0) return null;

  const questions: InteractiveQuestion[] = [];
  const seenQuestionIds = new Set<string>();
  for (let i = 0; i < rawQuestions.length && questions.length < 8; i += 1) {
    const q = normalizeSingleQuestion(rawQuestions[i], i);
    if (q) {
      let uniqueId = q.id;
      let suffix = 2;
      while (seenQuestionIds.has(uniqueId)) {
        uniqueId = `${q.id}_${suffix++}`;
      }
      seenQuestionIds.add(uniqueId);
      questions.push(uniqueId === q.id ? q : { ...q, id: uniqueId });
    }
  }

  if (questions.length === 0) return null;

  const title =
    typeof rec.title === "string" && rec.title.trim()
      ? rec.title.trim().slice(0, 80)
      : undefined;

  const id =
    typeof rec.id === "string" && rec.id.trim()
      ? rec.id.trim()
      : `prompt_${crypto.randomBytes(4).toString("hex")}`;

  return {
    id,
    ...(title ? { title } : {}),
    source,
    questions,
    allowFreeformReply: rec.allowFreeformReply !== false,
  };
}

export function interactivePromptSignature(prompt: InteractivePromptPayload): string {
  return prompt.questions
    .map((q) => `${q.kind}:${q.question}:${q.options.map((o) => o.label).join(",")}`)
    .join("||");
}

/**
 * Generates clean, readable chat-bubble text when an external runner (e.g. `agy acp` in plan mode)
 * invokes `ask_question` and ends its turn without emitting `agent_message_chunk` text.
 */
export function formatInteractivePromptFallbackText(
  prompt: InteractivePromptPayload,
  locale: AppLocale = "zh-CN",
): string {
  const isEn = locale === "en";
  const count = prompt.questions.length;
  const header =
    prompt.title ||
    (count === 1
      ? isEn
        ? "Please confirm before proceeding:"
        : "推进前先向你确认一个问题："
      : isEn
        ? `Please confirm the following ${count} points before proceeding:`
        : `推进前先向你确认以下 ${count} 个关键问题：`);

  const lines = [header, ""];
  prompt.questions.forEach((q, idx) => {
    const prefix = count > 1 ? `${idx + 1}. ` : "";
    lines.push(`**${prefix}${q.question}**`);
    q.options.forEach((opt, optIdx) => {
      const letter = String.fromCharCode(65 + optIdx);
      const recTag = opt.recommended ? (isEn ? " (Recommended)" : "（推荐）") : "";
      const desc = opt.description ? ` — ${opt.description}` : "";
      lines.push(`- **${letter}.** ${opt.label}${recTag}${desc}`);
    });
    lines.push("");
  });

  lines.push(
    isEn
      ? "_Use the interactive drawer above the input box to select/customize your answers, or reply directly in the chat box._"
      : "_可直接在输入框上方的交互面板点选或自定义填写，也可以直接在聊天框输入你的想法。_",
  );
  return lines.join("\n").trim();
}
