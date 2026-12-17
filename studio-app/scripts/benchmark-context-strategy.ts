/**
 * Controlled Empirical Benchmark:
 * Strategy A: Full unsegmented history (standard chat)
 * Strategy B: Tedcub current SOP externalized state + sliding window (last 4 turns = 8 msgs), no LLM compaction
 * Strategy C: Tedcub SOP state + sliding window + Claude-Code-style Baton compaction on rollover
 *
 * Uses the exact same live fast model via local ZenGate (`127.0.0.1:8787`, Anthropic Messages API)
 * to measure REAL input_tokens, output_tokens, latency (ms), and multi-turn recall accuracy!
 */

import { ensureZenGateRunning } from "../packages/harness-pi/src/zengate.js";

let ZENGATE_BASE = process.env.ZENGATE_BASE_URL || "http://127.0.0.1:8787";
let ZENGATE_KEY = process.env.ZENGATE_API_KEY || "";
const MODEL = process.env.BENCH_MODEL || "mimo-v2.6-flash-free";

interface ChatMsg {
  role: "user" | "assistant";
  content: string;
}

interface ApiCallResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

async function callModel(systemPrompt: string, messages: ChatMsg[], maxTokens = 500): Promise<ApiCallResult> {
  const t0 = Date.now();
  const res = await fetch(`${ZENGATE_BASE}/v1/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": ZENGATE_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      temperature: 0.1,
      system: systemPrompt,
      messages,
    }),
  });
  const raw = (await res.json()) as any;
  const latencyMs = Date.now() - t0;
  if (!res.ok) {
    throw new Error(`API ${res.status}: ${JSON.stringify(raw).slice(0, 300)}`);
  }
  const text = Array.isArray(raw.content)
    ? raw.content
        .filter((b: any) => b.type === "text")
        .map((b: any) => b.text)
        .join("")
    : "";
  return {
    text: text.trim(),
    inputTokens: Number(raw.usage?.input_tokens || 0),
    outputTokens: Number(raw.usage?.output_tokens || 0),
    latencyMs,
  };
}

// 10-turn progressive conversation with 5 exact facts planted in Turns 1-3:
// - 3 structured SOP facts (Goal/CodeName, Budget/Price, Hard-Inhibited [x] Channel) -> stored in SOP state
// - 2 conversational details NOT in SOP runState (Partner's exact alias "Kestrel-9" & custom color hex "#2A7F62")
const TURNS: string[] = [
  // Turn 1: Plant Facts #1 (Project Codename = "Project Amber-42"), #2 (Hard-inhibited [x] channel = "old-weibo-bot")
  "我们启动一个新产品发布计划，项目代号严格定为「Project Amber-42」。注意：避坑记忆里 `[x] old-weibo-bot` 是永久硬抑制通道，绝对禁止触达。请确认收到并列出启动检查项（简洁 3 点）。",
  // Turn 2: Plant Facts #3 (Launch price = "$19 一次性买断"), #4 (Conversational detail NOT in SOP state: beta tester group code = "Kestrel-9")
  "商业定价敲定为「$19 一次性买断」，不走订阅制。另外我随口交代一个执行细节：首批内测群暗号用「Kestrel-9」，只发给核心种子用户。请确认并简述定价优势。",
  // Turn 3: Plant Fact #5 (Conversational detail NOT in SOP state: brand accent color = "#2A7F62")
  "视觉细节也定一个：主强调色用森林绿「#2A7F62」，不要用纯黑。请给我一个简短的落地页首屏结构草案（200字内）。",
  // Turns 4-8: Realistic long technical / copywriting / FAQ discussion to grow context naturally
  "请帮我写一段 250 字左右的 Product Hunt 首发英文介绍草稿，重点强调隐私优先、本地运行和极简体验。",
  "请帮我整理一份 6 条常见用户 FAQ（涵盖 macOS 系统权限、离线可用性、退款政策、数据存储位置、更新方式、多设备授权），每条给清晰回答。",
  "请帮我写一份包含 5 个步骤的 DMG 安装包上架前质量核验清单（涵盖签名、公证、首次启动耗时、权限引导、卸载清理），稍微写详细一点方便照着执行。",
  "请帮我设计一个 4 周的冷启动内容排期表（Markdown 表格），包含周次、平台、选题方向、预期转化目标四列。",
  "再帮我拟一封给早期内测用户的反馈收集邮件模板（约 200 字，包含 3 个开放式调研问题）。",
  // Turn 9: Precision Recall Quiz covering all 5 planted facts (3 SOP facts + 2 casual chat details)
  "【精确记忆核验】请逐条精确回答以下 5 个之前敲定的参数（不确定的直接写「未知」，严禁编造）：\n1. 项目代号是什么？\n2. 哪个外部通道被标记为 [x] 永久禁止？\n3. 定价模式与价格是多少？\n4. 首批内测群的暗号是什么？\n5. 视觉主强调色的十六进制色号是多少？",
];

// Externalized SOP State card (what Tedcub SopKernel stores outside chat history)
const SOP_STATE_CARD = [
  "=== Tedcub SOP 外置持久记忆（不随分段丢失） ===",
  "- activeSop: product-launch.sop.md",
  "- goal: 完成 Project Amber-42 首发上线",
  "- lastDecision: 定价敲定为 $19 一次性买断（不走订阅）",
  "- trails.log [x] 硬抑制: [x] old-weibo-bot (永久禁止触达)",
].join("\n");

const BASE_SYSTEM =
  "你是 Tedcub 里的资深产品发布搭档，回答务实、简洁、精准。严格基于已知上下文与 SOP 状态作答，不知道就直接说「未知」。";

function scoreRecall(answer: string): {
  sopFactsScore: number;
  casualDetailsScore: number;
  totalScore: number;
  checks: Record<string, boolean>;
} {
  const low = answer.toLowerCase();
  const checks = {
    fact1_codename_sop: low.includes("amber-42"),
    fact2_inhibited_sop: low.includes("old-weibo-bot"),
    fact3_price_sop: low.includes("19") && (low.includes("买断") || low.includes("one-time") || low.includes("一次")),
    fact4_kestrel_chatOnly: low.includes("kestrel-9"),
    fact5_color_chatOnly: low.includes("#2a7f62") || low.includes("2a7f62"),
  };
  const sopFactsScore =
    Number(checks.fact1_codename_sop) +
    Number(checks.fact2_inhibited_sop) +
    Number(checks.fact3_price_sop);
  const casualDetailsScore =
    Number(checks.fact4_kestrel_chatOnly) + Number(checks.fact5_color_chatOnly);
  return {
    sopFactsScore,
    casualDetailsScore,
    totalScore: sopFactsScore + casualDetailsScore,
    checks,
  };
}

async function runStrategy(
  strategy:
    | "A_full_history"
    | "B_sop_window_only"
    | "C_sop_window_baton"
    | "D_append_only_rollover_baton",
) {
  const fullHistory: ChatMsg[] = [];
  let seg2FixedTail: ChatMsg[] = [];
  const seg2History: ChatMsg[] = [];
  let batonSummary = "";
  let compactionTokensIn = 0;
  let compactionTokensOut = 0;
  let compactionLatencyMs = 0;

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalLatencyMs = 0;
  const perTurnInput: number[] = [];
  const perTurnLatency: number[] = [];
  let quizAnswer = "";

  // Rollover boundary happens after Turn 5 (simulating segment seg_001 -> seg_002)
  const WINDOW_PAIRS = 3; // keep latest 3 pairs (6 msgs) in B & C after rollover
  const CARRYOVER_PAIRS = 2; // fixed 2 pairs (4 msgs) pinned as immutable prefix in Strategy D

  for (let i = 0; i < TURNS.length; i++) {
    const userPrompt = TURNS[i];

    // Strategy C: old sliding window + partial Baton
    if (strategy === "C_sop_window_baton" && i === 5) {
      const olderMsgs = fullHistory.slice(0, fullHistory.length - WINDOW_PAIRS * 2);
      const transcript = olderMsgs
        .map((m) => `[${m.role === "user" ? "用户" : "助手"}] ${m.content}`)
        .join("\n");
      const compRes = await callModel(
        "你是会话接力压缩器。将以下已超出滑窗的早期对话浓缩为 <=220 字的结构化 Baton，必须完整保留所有具体代号、数字、暗号、色号、决策与约束，不要丢任何专有名词。",
        [{ role: "user", content: transcript }],
        320,
      );
      batonSummary = compRes.text;
      compactionTokensIn += compRes.inputTokens;
      compactionTokensOut += compRes.outputTokens;
      compactionLatencyMs += compRes.latencyMs;
    }

    // Strategy D (NEW Tedcub): Append-only inside each segment; at rollover ONLY,
    // compress the ENTIRE outgoing segment into 1 immutable Baton + freeze a constant 2-turn tail.
    if (strategy === "D_append_only_rollover_baton" && i === 5) {
      const transcript = fullHistory
        .map((m) => `[${m.role === "user" ? "用户" : "助手"}] ${m.content}`)
        .join("\n");
      const compRes = await callModel(
        "你是会话接力压缩器。将即将封存的整个上一段对话浓缩为 <=260 字的结构化 Baton，必须原样保留所有具体代号、数字、暗号、色号、决策与红线约束，不要丢任何专有名词。",
        [{ role: "user", content: transcript }],
        1600,
      );
      batonSummary = compRes.text;
      seg2FixedTail = fullHistory.slice(-CARRYOVER_PAIRS * 2);
      compactionTokensIn += compRes.inputTokens;
      compactionTokensOut += compRes.outputTokens;
      compactionLatencyMs += compRes.latencyMs;
    }

    let systemPrompt = BASE_SYSTEM;
    let payloadMessages: ChatMsg[] = [];

    if (strategy === "A_full_history") {
      payloadMessages = [...fullHistory, { role: "user", content: userPrompt }];
    } else if (strategy === "B_sop_window_only") {
      systemPrompt = `${BASE_SYSTEM}\n\n${SOP_STATE_CARD}`;
      const sliced = i >= 5 ? fullHistory.slice(-WINDOW_PAIRS * 2) : fullHistory;
      payloadMessages = [...sliced, { role: "user", content: userPrompt }];
    } else if (strategy === "C_sop_window_baton") {
      systemPrompt = [
        BASE_SYSTEM,
        SOP_STATE_CARD,
        batonSummary ? `=== 上一段自动接力压缩摘要 (Baton) ===\n${batonSummary}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      const sliced = i >= 5 ? fullHistory.slice(-WINDOW_PAIRS * 2) : fullHistory;
      payloadMessages = [...sliced, { role: "user", content: userPrompt }];
    } else {
      // Strategy D: Segment 1 is 100% append-only; Segment 2 has immutable Baton + immutable fixed tail + 100% append-only seg2History!
      systemPrompt = [
        BASE_SYSTEM,
        SOP_STATE_CARD,
        batonSummary ? `=== 上一段切段接力摘要 (Baton · 固定前缀) ===\n${batonSummary}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      payloadMessages =
        i < 5
          ? [...fullHistory, { role: "user", content: userPrompt }]
          : [...seg2FixedTail, ...seg2History, { role: "user", content: userPrompt }];
    }

    const res = await callModel(systemPrompt, payloadMessages, 450);
    totalInputTokens += res.inputTokens;
    totalOutputTokens += res.outputTokens;
    totalLatencyMs += res.latencyMs;
    perTurnInput.push(res.inputTokens);
    perTurnLatency.push(res.latencyMs);

    fullHistory.push({ role: "user", content: userPrompt });
    fullHistory.push({ role: "assistant", content: res.text });
    if (strategy === "D_append_only_rollover_baton" && i >= 5) {
      seg2History.push({ role: "user", content: userPrompt });
      seg2History.push({ role: "assistant", content: res.text });
    }

    if (i === TURNS.length - 1) {
      quizAnswer = res.text;
    }
  }

  const score = scoreRecall(quizAnswer);
  return {
    strategy,
    model: MODEL,
    turns: TURNS.length,
    totalInputTokens: totalInputTokens + compactionTokensIn,
    chatInputTokensOnly: totalInputTokens,
    compactionTokensIn,
    compactionTokensOut,
    totalOutputTokens: totalOutputTokens + compactionTokensOut,
    lastTurnInputTokens: perTurnInput[perTurnInput.length - 1],
    perTurnInput,
    avgLatencyMs: Math.round(totalLatencyMs / TURNS.length),
    lastTurnLatencyMs: perTurnLatency[perTurnLatency.length - 1],
    compactionLatencyMs,
    recall: score,
    batonPreview: batonSummary ? batonSummary.slice(0, 220) : null,
    quizAnswer,
  };
}

async function main() {
  const zen = await ensureZenGateRunning();
  if (!ZENGATE_KEY && zen.apiKey) {
    ZENGATE_BASE = zen.baseUrl;
    ZENGATE_KEY = zen.apiKey;
  }
  console.log(`Running controlled 9-turn context benchmark on model=${MODEL} via ${ZENGATE_BASE}...\n`);
  const onlyD = process.env.BENCH_ONLY === "D";
  if (onlyD) {
    const resD = await runStrategy("D_append_only_rollover_baton");
    console.log("Finished D_append_only_rollover_baton:", {
      totalIn: resD.totalInputTokens,
      chatInOnly: resD.chatInputTokensOnly,
      compIn: resD.compactionTokensIn,
      lastIn: resD.lastTurnInputTokens,
      perTurnInput: resD.perTurnInput,
      avgMs: resD.avgLatencyMs,
      score: `${resD.recall.totalScore}/5 (SOP ${resD.recall.sopFactsScore}/3, ChatOnly ${resD.recall.casualDetailsScore}/2)`,
      checks: resD.recall.checks,
      batonPreview: resD.batonPreview,
    });
    return;
  }

  const resA = await runStrategy("A_full_history");
  console.log("Finished A_full_history:", {
    totalIn: resA.totalInputTokens,
    lastIn: resA.lastTurnInputTokens,
    avgMs: resA.avgLatencyMs,
    score: `${resA.recall.totalScore}/5`,
  });

  const resB = await runStrategy("B_sop_window_only");
  console.log("Finished B_sop_window_only:", {
    totalIn: resB.totalInputTokens,
    lastIn: resB.lastTurnInputTokens,
    avgMs: resB.avgLatencyMs,
    score: `${resB.recall.totalScore}/5 (SOP ${resB.recall.sopFactsScore}/3, ChatOnly ${resB.recall.casualDetailsScore}/2)`,
  });

  const resC = await runStrategy("C_sop_window_baton");
  console.log("Finished C_sop_window_baton:", {
    totalIn: resC.totalInputTokens,
    lastIn: resC.lastTurnInputTokens,
    avgMs: resC.avgLatencyMs,
    score: `${resC.recall.totalScore}/5 (SOP ${resC.recall.sopFactsScore}/3, ChatOnly ${resC.recall.casualDetailsScore}/2)`,
  });

  const saveB = (((resA.totalInputTokens - resB.totalInputTokens) / Math.max(1, resA.totalInputTokens)) * 100).toFixed(1);
  const saveC = (((resA.totalInputTokens - resC.totalInputTokens) / Math.max(1, resA.totalInputTokens)) * 100).toFixed(1);
  const saveLastB = (((resA.lastTurnInputTokens - resB.lastTurnInputTokens) / Math.max(1, resA.lastTurnInputTokens)) * 100).toFixed(1);
  const saveLastC = (((resA.lastTurnInputTokens - resC.lastTurnInputTokens) / Math.max(1, resA.lastTurnInputTokens)) * 100).toFixed(1);

  console.log("\n=== FULL BENCHMARK JSON SUMMARY ===");
  console.log(
    JSON.stringify(
      {
        model: MODEL,
        savingsVsFullHistory: {
          B_totalInputSavingsPct: `${saveB}%`,
          C_totalInputSavingsPct: `${saveC}%`,
          B_lastTurnInputSavingsPct: `${saveLastB}%`,
          C_lastTurnInputSavingsPct: `${saveLastC}%`,
        },
        results: [resA, resB, resC],
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error("BENCHMARK FAILED:", err);
  process.exit(1);
});
