import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  aggregateTokenOptimizationSummary,
  buildModelTokenKey,
  computeGeneralizedEoqPrediction,
  resolveEffectiveSoftTokenLimit,
  resolveModelTokenProfile,
  summarizeModelTraceTelemetry,
} from "./model-token-profile.js";
import { buildWorkingContext } from "./rollover.js";
import { SopKernel } from "./kernel.js";
import type { TurnTrace } from "./diagnostics.js";

function run(): void {
  // 1. Mainstream 200k+ models -> 60K sweet spot
  const gemini = resolveModelTokenProfile("gemini-cli", "gemini-2.5-pro");
  assert.equal(gemini.matched, true);
  assert.equal(gemini.recommendedSoftTokenLimit, 60000);
  assert.equal(gemini.recommendedHardTokenLimit, 90000);

  const claude = resolveModelTokenProfile("gemini-cli", "claude-sonnet-4");
  assert.equal(claude.matched, true);
  assert.equal(claude.familyLabel, "Claude");
  assert.equal(claude.recommendedSoftTokenLimit, 60000);

  const codex = resolveModelTokenProfile("codex-cli", "gpt-5-codex");
  assert.equal(codex.matched, true);
  assert.equal(codex.recommendedSoftTokenLimit, 60000);

  // 2. 64K-128K models -> 32K sweet spot
  const deepseek = resolveModelTokenProfile("openai-compatible", "deepseek-chat");
  assert.equal(deepseek.matched, true);
  assert.equal(deepseek.recommendedSoftTokenLimit, 32000);
  assert.equal(deepseek.recommendedHardTokenLimit, 48000);

  const qwen = resolveModelTokenProfile("zengate", "qwen-2.5-coder-32b");
  assert.equal(qwen.matched, true);
  assert.equal(qwen.recommendedSoftTokenLimit, 32000);

  // 3. Ollama local compact models -> 16K sweet spot + cloud API market-equivalent pricing
  const ollama = resolveModelTokenProfile("ollama", "llama3.2:latest");
  assert.equal(ollama.matched, true);
  assert.equal(ollama.recommendedSoftTokenLimit, 16000);
  assert.ok(ollama.referenceInputUsdPer1M > 0, "Local Ollama model must have positive cloud-equivalent input rate");
  assert.ok(ollama.referenceOutputUsdPer1M > 0, "Local Ollama model must have positive cloud-equivalent output rate");

  // 3b. Free-suffix models must strip :free/-free and resolve market-equivalent API value (never $0)
  const freeFlash = resolveModelTokenProfile("ninerouter", "oc/hy4-flash-free");
  assert.equal(freeFlash.referenceInputUsdPer1M, 0.3);
  assert.equal(freeFlash.referenceOutputUsdPer1M, 1.5);
  const freeUltra = resolveModelTokenProfile("zengate", "nvidia/nemotron-3-ultra-550b-a55b:free");
  assert.equal(freeUltra.referenceInputUsdPer1M, 1.0);
  assert.equal(freeUltra.referenceOutputUsdPer1M, 3.0);
  const freeGeneric = resolveModelTokenProfile("zengate", "kilo-auto/free");
  assert.ok(freeGeneric.referenceInputUsdPer1M > 0 && freeGeneric.referenceOutputUsdPer1M > 0);

  // 4. Unknown / custom models -> NEVER guess or force-override
  const unknown = resolveModelTokenProfile("openai-compatible", "my-custom-finetune-v1");
  assert.equal(unknown.matched, false);
  assert.equal(unknown.recommendedSoftTokenLimit, null);

  const autoUnknown = resolveEffectiveSoftTokenLimit({
    mode: "auto",
    configuredLimit: 90000,
    provider: "openai-compatible",
    model: "my-custom-finetune-v1",
  });
  assert.equal(autoUnknown.effectiveLimit, 90000, "Unknown model in auto mode must keep user configured limit");

  // 5. Auto vs Manual override semantics
  const autoKnown = resolveEffectiveSoftTokenLimit({
    mode: "auto",
    configuredLimit: 90000,
    provider: "openai-compatible",
    model: "deepseek-reasoner",
  });
  assert.equal(autoKnown.effectiveLimit, 32000, "Auto mode must apply matched recommendation");

  const manualKnown = resolveEffectiveSoftTokenLimit({
    mode: "manual",
    configuredLimit: 90000,
    provider: "openai-compatible",
    model: "deepseek-reasoner",
  });
  assert.equal(manualKnown.effectiveLimit, 90000, "Manual mode must never be overridden by model switch");

  // 6. Peer-auditable counterfactual savings aggregation (apples-to-apples 90% cache discount)
  const nowMs = Date.parse("2026-12-13T12:00:00.000Z");
  // Simulate a 12-turn continuous agent room with 15 tool calls/turn
  const sampleTraces: TurnTrace[] = Array.from({ length: 12 }, (_, idx) => {
    const isFree = idx === 11;
    return {
      traceId: `t${idx + 1}`,
      timestamp: new Date(Date.parse("2026-12-12T08:00:00.000Z") + idx * 10 * 60_000).toISOString(),
      roomId: "r1",
      roomName: "Room 1",
      segmentId: `seg_${String(Math.floor(idx / 2) + 1).padStart(3, "0")}`,
      personaName: "P1",
      engineMode: isFree ? "zengate" : "gemini-cli",
      model: isFree ? "qwen-flash-free" : "gemini-2.5-pro",
      status: "ok",
      userPreview: `turn ${idx + 1}`,
      timings: { preTurnMs: 10, ttftMs: 100, llmTotalMs: 500, postTurnMs: 10, totalMs: 520 },
      contextStats: {
        systemPromptChars: 6000,
        windowMessagesCount: 4,
        inputTokens: 40_000,
        cacheReadTokens: 600_000,
        outputTokens: 3_000,
      },
      toolEvents: Array.from({ length: 15 }, (_, j) => ({
        name: `tool_${j}`,
        durationMs: 20,
        status: "allowed" as const,
      })),
      rolloverTriggered: idx % 2 === 1,
      bottleneckHint: "ok",
    };
  });

  const cons = aggregateTokenOptimizationSummary(sampleTraces, { days: 7, nowMs, baseline: "conservative" });
  const std = aggregateTokenOptimizationSummary(sampleTraces, { days: 7, nowMs, baseline: "standard" });
  const large = aggregateTokenOptimizationSummary(sampleTraces, { days: 7, nowMs, baseline: "large_window" });

  assert.equal(std.totals.turns, 12);
  assert.equal(std.dailySeries.length, 7);
  assert.equal(std.benchmark.id, "standard");
  assert.ok(std.totals.baselineBillableTokens > std.totals.tedcubBillableTokens, "Counterfactual baseline must exceed Tedcub billable");
  assert.ok(std.totals.netSavingsRate > 0.2 && std.totals.netSavingsRate < 0.9, `Net savings rate should be realistic, got ${std.totals.netSavingsRate}`);
  assert.ok(std.totals.estimatedSavedUsd > 0, "Should compute positive reference USD savings on paid turns");
  assert.ok(
    cons.totals.estimatedSavedTokens <= std.totals.estimatedSavedTokens &&
      std.totals.estimatedSavedTokens <= large.totals.estimatedSavedTokens,
    "Higher native compaction thresholds must yield monotonically >= savings",
  );
  assert.ok(std.mechanisms.rollover.baselineAvgDepth > std.mechanisms.rollover.tedcubMedianDepth);
  assert.ok(std.mechanisms.sopPrefixLock.cacheHitRate > 0.9);
  assert.equal(std.rawUsage.turns, 12);
  assert.equal(std.rawUsage.toolCalls, 180);
  assert.equal(
    std.rawUsage.totalTokens,
    std.rawUsage.freshInputTokens + std.rawUsage.cacheReadTokens + std.rawUsage.outputTokens,
  );
  assert.ok(std.rawUsage.apiEquivalentUsd > 0, "Raw usage API equivalent USD should be positive on paid turns");
  assert.equal(std.rawUsage.byModel.length, 2, "Should split raw usage into 2 distinct provider/model entries");

  // Local/free-only rooms must report positive cloud-API market-equivalent USD value (never $0)
  const localOnly = aggregateTokenOptimizationSummary(
    sampleTraces.map((t) => ({ ...t, engineMode: "ollama", model: "qwen3:8b" })),
    { days: 7, nowMs, baseline: "standard" },
  );
  assert.ok(localOnly.totals.estimatedSavedUsd > 0, "Local/free models must report positive market-equivalent saved USD");
  assert.ok(localOnly.rawUsage.apiEquivalentUsd > 0, "Local/free models must report positive market-equivalent raw API USD");

  // Fresh-user cold start (0 traces) must be 100% safe without NaN/Infinity
  const emptySummary = aggregateTokenOptimizationSummary([], { days: 7, nowMs, baseline: "standard" });
  assert.equal(emptySummary.totals.turns, 0);
  assert.equal(emptySummary.totals.netSavingsRate, 0);
  assert.equal(emptySummary.rawUsage.apiEquivalentUsd, 0);
  assert.equal(emptySummary.rawUsage.byModel.length, 0);
  assert.equal(emptySummary.dailySeries.length, 7);

  // 7. Per-model binding (`modelTokenOverrides`) isolation & priority (docs/29)
  const claudeKey = buildModelTokenKey("claude-cli", "claude-sonnet-4");
  const overrides = {
    [claudeKey]: {
      softTokenLimit: 90000,
      updatedAt: "2026-12-15T12:00:00.000Z",
      source: "calibrated" as const,
      note: "1h TTL calibrated",
    },
  };
  const claudeBound = resolveEffectiveSoftTokenLimit({
    mode: "auto",
    configuredLimit: 60000,
    provider: "claude-cli",
    model: "claude-sonnet-4",
    modelTokenOverrides: overrides,
  });
  assert.equal(claudeBound.effectiveLimit, 90000, "Bound model must apply its own calibrated override");
  assert.equal(claudeBound.source, "calibrated");
  assert.equal(claudeBound.activeOverride?.softTokenLimit, 90000);

  // Switching to another model without override must automatically fall back to its built-in optimal
  const geminiUnbound = resolveEffectiveSoftTokenLimit({
    mode: "auto",
    configuredLimit: 90000,
    provider: "gemini-cli",
    model: "gemini-2.5-pro",
    modelTokenOverrides: overrides,
  });
  assert.equal(geminiUnbound.effectiveLimit, 60000, "Unbound model must stay on built-in optimal");
  assert.equal(geminiUnbound.source, "builtin");
  assert.equal(geminiUnbound.activeOverride, null);

  // 8. Generalized EOQ prediction alignment (docs/29: community 197K vs Tedcub 60K/90K + prefix hoisting)
  const communityCheck = computeGeneralizedEoqPrediction({
    pShared: 49_500,
    pRewrite: 45_000,
    avgStepGrowth: 3_000,
    cacheReadMult: 0.05,
    cacheWriteMult: 2.0,
    cliffLimit: null,
  });
  assert.ok(
    communityCheck.continuousOptimalTokens >= 195_000 && communityCheck.continuousOptimalTokens <= 200_000,
    `Community Claude Desktop check should land ~197K, got ${communityCheck.continuousOptimalTokens}`,
  );

  const tedcubGemini = computeGeneralizedEoqPrediction({
    pShared: 0,
    pRewrite: 22_000,
    avgStepGrowth: 2_139,
    cacheReadMult: 0.1,
    cacheWriteMult: 1.0,
    cliffLimit: 200_000,
    contextTier: "large-200k+",
  });
  assert.equal(tedcubGemini.recommendedPreset, 60000);

  const tedcubPrefixHoisted = computeGeneralizedEoqPrediction({
    pShared: 18_000,
    pRewrite: 4_000,
    avgStepGrowth: 2_139,
    cacheReadMult: 0.05,
    cacheWriteMult: 2.0,
    cliffLimit: 200_000,
    contextTier: "large-200k+",
  });
  assert.ok(
    tedcubPrefixHoisted.continuousOptimalTokens < 55_000,
    `Prefix hoisting should bring even 40x TTL L* below 55K, got ${tedcubPrefixHoisted.continuousOptimalTokens}`,
  );
  assert.equal(tedcubPrefixHoisted.recommendedPreset, 60000);

  // Guardrails: mid-64k-128k caps at 32K, local-compact caps at 16K
  const midCap = computeGeneralizedEoqPrediction({
    pRewrite: 22_000,
    avgStepGrowth: 2_500,
    cacheReadMult: 0.05,
    cacheWriteMult: 2.0,
    contextTier: "mid-64k-128k",
  });
  assert.ok(midCap.recommendedPreset <= 32000, "mid-64k-128k must cap at 32K");

  const localCap = computeGeneralizedEoqPrediction({
    pRewrite: 22_000,
    avgStepGrowth: 2_500,
    cacheReadMult: 0.05,
    cacheWriteMult: 2.0,
    contextTier: "local-compact",
  });
  assert.equal(localCap.recommendedPreset, 16000, "local-compact must cap at 16K");

  // 9. Per-model telemetry summarization & low-sample guard
  const geminiTelemetry = summarizeModelTraceTelemetry(sampleTraces, "gemini-cli", "gemini-2.5-pro");
  assert.equal(geminiTelemetry.sampleTurns, 11);
  assert.equal(geminiTelemetry.enoughSamples, true);
  assert.ok(geminiTelemetry.cacheHitRate > 0.9);
  const sparseTelemetry = summarizeModelTraceTelemetry(sampleTraces, "claude-cli", "claude-sonnet-4");
  assert.equal(sparseTelemetry.sampleTurns, 0);
  assert.equal(sparseTelemetry.enoughSamples, false);

  // 10. Cross-segment static prefix hoisting in buildWorkingContext (docs/29 Step 4)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-token-opt-"));
  try {
    const k1 = new SopKernel({ dataDir: tmpDir, rolloverSoftTokenLimit: 60000, rolloverWindowTurns: 6 });
    k1.setModelTokenOverride({
      provider: "claude-cli",
      model: "claude-sonnet-4",
      softTokenLimit: 90000,
      source: "calibrated",
      note: "verified",
    });
    // Reload kernel from disk to verify persistence
    const k2 = new SopKernel({ dataDir: tmpDir, rolloverSoftTokenLimit: 60000, rolloverWindowTurns: 6 });
    const persisted = k2.getContextConfig().modelTokenOverrides?.[claudeKey];
    assert.equal(persisted?.softTokenLimit, 90000, "modelTokenOverrides must persist across restarts");
    assert.equal(persisted?.source, "calibrated");

    // Clear override must remove binding cleanly
    k2.setModelTokenOverride({ key: claudeKey, softTokenLimit: null });
    assert.equal(k2.getContextConfig().modelTokenOverrides?.[claudeKey], undefined);

    const persona = k2.createPersona({ name: "TestBot", role: "Tester", systemPrompt: "Stable identity" });
    const { room } = k2.openDirectChatForPersona(persona.id);
    const seg1 = { ...room.segments[0], segmentId: "seg_001", carryoverBaton: "Baton A" };
    const seg2 = { ...room.segments[0], segmentId: "seg_002", carryoverBaton: "Baton B" };
    const ctx1 = buildWorkingContext({
      room: { ...room, activeSegmentId: "seg_001", segments: [seg1] },
      persona,
      activeSegment: seg1,
      activeSegmentMessages: [],
      previousSegmentTail: [],
      trails: [],
      windowTurns: 6,
      locale: "zh-CN",
      hotContextPrompt: "Hot context A",
    });
    const ctx2 = buildWorkingContext({
      room: { ...room, activeSegmentId: "seg_002", segments: [seg2] },
      persona,
      activeSegment: seg2,
      activeSegmentMessages: [],
      previousSegmentTail: [],
      trails: [],
      windowTurns: 6,
      locale: "zh-CN",
      hotContextPrompt: "Hot context B",
    });
    const anchorMarker = "=== 当前段冻结锚点";
    const idx1 = ctx1.systemPrompt.indexOf(anchorMarker);
    const idx2 = ctx2.systemPrompt.indexOf(anchorMarker);
    assert.ok(idx1 > 100 && idx1 === idx2, "Cross-segment static prefix must appear before segment anchor");
    assert.equal(
      ctx1.systemPrompt.slice(0, idx1),
      ctx2.systemPrompt.slice(0, idx2),
      "Cross-segment static prefix bytes must be 100% identical across seg_001 and seg_002",
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(
    "PASS: model-token-profile, per-model overrides, generalized EOQ, cross-segment prefix hoisting & persistence (15/15)",
  );
}

run();
