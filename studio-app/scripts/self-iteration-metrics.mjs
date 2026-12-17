#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function parseArgs(argv) {
  const out = {
    dataDir: process.env.TEDCUB_DATA_DIR?.trim() || "",
    compareHours: 24,
    compareTurns: 0,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--data-dir" && argv[i + 1]) {
      out.dataDir = argv[++i];
    } else if (a === "--compare-hours" && argv[i + 1]) {
      out.compareHours = Math.max(1, Number(argv[++i]) || 24);
    } else if (a === "--compare-turns" && argv[i + 1]) {
      out.compareTurns = Math.max(1, Number(argv[++i]) || 0);
    } else if (a === "--json") {
      out.json = true;
    }
  }
  return out;
}

function resolveDefaultDataDir(explicitDir) {
  if (explicitDir) return path.resolve(explicitDir);
  if (process.platform === "darwin") {
    const appSupport = path.join(os.homedir(), "Library/Application Support/Tedcub/data");
    if (fs.existsSync(appSupport)) return appSupport;
  } else if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData/Roaming");
    const winDir = path.join(appData, "Tedcub/data");
    if (fs.existsSync(winDir)) return winDir;
  }
  return path.resolve(process.cwd(), "../data");
}

function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8");
  const rows = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      // skip malformed trailing line
    }
  }
  return rows;
}

function percentile(sortedNums, p) {
  if (sortedNums.length === 0) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.floor(sortedNums.length * p));
  return Math.round(sortedNums[idx]);
}

function classifyError(errText) {
  const e = String(errText || "");
  if (/300s|180s|无进展|超时|timeout/i.test(e)) return "idle_or_wall_timeout";
  if (/敏感保护规则|未获授权|permission/i.test(e)) return "policy_or_perm_denied";
  if (/trails|红线/i.test(e)) return "sop_guard";
  if (/死循环|loop/i.test(e)) return "loop_breaker";
  return "channel_or_empty";
}

function summarizeTraces(traces) {
  const totalTurns = traces.length;
  const errorTraces = traces.filter((t) => t.status === "error");
  const smoothTurns = totalTurns - errorTraces.length;
  const interruptionBreakdown = {};
  for (const t of errorTraces) {
    const k = classifyError(t.error);
    interruptionBreakdown[k] = (interruptionBreakdown[k] || 0) + 1;
  }

  let totalTools = 0;
  let errTools = 0;
  let sumIn = 0;
  let sumCache = 0;
  let sumOut = 0;
  let zeroTokenWithTools = 0;
  let rolloverCount = 0;
  const totalDurs = [];
  const overheadDurs = [];
  const ttfts = [];

  for (const t of traces) {
    const tools = Array.isArray(t.toolEvents) ? t.toolEvents : [];
    totalTools += tools.length;
    errTools += tools.filter((e) => e.status === "error" || e.status === "blocked").length;

    const inTok = Number(t.contextStats?.inputTokens || 0);
    const cacheTok = Number(t.contextStats?.cacheReadTokens || 0);
    const outTok = Number(t.contextStats?.outputTokens || 0);
    sumIn += inTok;
    sumCache += cacheTok;
    sumOut += outTok;
    if (tools.length > 0 && inTok === 0 && outTok === 0) {
      zeroTokenWithTools += 1;
    }
    if (t.rolloverTriggered) {
      rolloverCount += 1;
    }
    if (typeof t.timings?.totalMs === "number") totalDurs.push(t.timings.totalMs);
    const pre = Number(t.timings?.preTurnMs || 0);
    const post = Number(t.timings?.postTurnMs || 0);
    if (pre > 0 || post > 0) overheadDurs.push(pre + post);
    if (typeof t.timings?.ttftMs === "number" && t.timings.ttftMs > 0) {
      ttfts.push(t.timings.ttftMs);
    }
  }

  totalDurs.sort((a, b) => a - b);
  overheadDurs.sort((a, b) => a - b);
  ttfts.sort((a, b) => a - b);

  const fluencyPct = totalTurns > 0 ? Number(((smoothTurns / totalTurns) * 100).toFixed(2)) : 100;
  const interruptionPct =
    totalTurns > 0 ? Number(((errorTraces.length / totalTurns) * 100).toFixed(2)) : 0;
  const toolErrorPct =
    totalTools > 0 ? Number(((errTools / totalTools) * 100).toFixed(2)) : 0;
  const cacheHitPct =
    sumIn + sumCache > 0 ? Number(((sumCache / (sumIn + sumCache)) * 100).toFixed(2)) : 0;
  const rolloverPct =
    totalTurns > 0 ? Number(((rolloverCount / totalTurns) * 100).toFixed(2)) : 0;

  return {
    totalTurns,
    smoothTurns,
    errorTurns: errorTraces.length,
    fluencyPct,
    interruptionPct,
    interruptionBreakdown,
    speed: {
      p50TotalMs: percentile(totalDurs, 0.5),
      p95TotalMs: percentile(totalDurs, 0.95),
      p50HarnessOverheadMs: percentile(overheadDurs, 0.5),
      p50TtftMs: percentile(ttfts, 0.5),
    },
    tokens: {
      avgInputTokens: totalTurns > 0 ? Math.round(sumIn / totalTurns) : 0,
      avgCacheReadTokens: totalTurns > 0 ? Math.round(sumCache / totalTurns) : 0,
      avgOutputTokens: totalTurns > 0 ? Math.round(sumOut / totalTurns) : 0,
      cacheHitPct,
      rolloverPct,
      zeroTokenBlindTurns: zeroTokenWithTools,
    },
    tools: {
      totalTools,
      errTools,
      toolErrorPct,
    },
  };
}

function summarizeTopToolErrors(toolErrors, limit = 5) {
  const counts = new Map();
  for (const row of toolErrors) {
    const tool = String(row.toolName || "unknown");
    const rawErr = String(row.error || "")
      .replace(/\/Users\/[^/\s"']+/g, "<HOME>")
      .replace(/\b\d{4,}\b/g, "<N>")
      .slice(0, 90);
    const key = `${tool} :: ${rawErr}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([pattern, count]) => ({ pattern, count }));
}

function formatDelta(recentVal, baseVal, unit = "", lowerIsBetter = false) {
  if (baseVal === 0 && recentVal === 0) return `0${unit}`;
  const diff = Number((recentVal - baseVal).toFixed(2));
  const sign = diff > 0 ? "+" : "";
  const good = lowerIsBetter ? diff <= 0 : diff >= 0;
  return `${sign}${diff}${unit} (${good ? "改善/持平" : "退化"})`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataDir = resolveDefaultDataDir(args.dataDir);
  const tracesPath = path.join(dataDir, "diagnostics/traces.jsonl");
  const errorsPath = path.join(dataDir, "diagnostics/tool-errors.jsonl");

  const traces = readJsonl(tracesPath);
  const toolErrors = readJsonl(errorsPath);

  let baselineTraces = [];
  let recentTraces = [];
  let windowLabel = "";

  if (args.compareTurns > 0 && traces.length > args.compareTurns) {
    recentTraces = traces.slice(-args.compareTurns);
    baselineTraces = traces.slice(0, traces.length - args.compareTurns);
    windowLabel = `最近 ${args.compareTurns} 轮 vs 此前 ${baselineTraces.length} 轮`;
  } else {
    const cutoffMs = Date.now() - args.compareHours * 3600_000;
    recentTraces = traces.filter((t) => Date.parse(String(t.timestamp || "")) >= cutoffMs);
    baselineTraces = traces.filter((t) => Date.parse(String(t.timestamp || "")) < cutoffMs);
    windowLabel = `最近 ${args.compareHours}h (${recentTraces.length} 轮) vs 历史基线 (${baselineTraces.length} 轮)`;
  }

  const overall = summarizeTraces(traces);
  const recent = summarizeTraces(recentTraces);
  const baseline = summarizeTraces(baselineTraces);
  const topToolErrors = summarizeTopToolErrors(toolErrors, 5);

  const kpiTargets = {
    fluencyPctTarget: ">= 98.5%",
    harnessOverheadP50Target: "<= 350ms",
    cacheHitPctTarget: ">= 85.0%",
    toolErrorPctTarget: "<= 1.5%",
    zeroTokenBlindTurnsTarget: "== 0",
  };

  const report = {
    generatedAt: new Date().toISOString(),
    dataDir,
    windowLabel,
    kpiTargets,
    overall,
    recent,
    baseline,
    topToolErrors,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log("=== Tedcub 自我迭代运行遥测与 KPI 体检 ===");
  console.log(`数据目录: ${dataDir}`);
  console.log(`对比窗口: ${windowLabel}`);
  console.log("");
  console.log("[1] 全量基线汇总");
  console.log(
    `  - 流畅无中断率: ${overall.fluencyPct}% (${overall.smoothTurns}/${overall.totalTurns} 轮成功, ${overall.errorTurns} 轮中断) [目标 ${kpiTargets.fluencyPctTarget}]`,
  );
  console.log(`  - 中断分布: ${JSON.stringify(overall.interruptionBreakdown)}`);
  console.log(
    `  - 速度: p50=${overall.speed.p50TotalMs}ms | p95=${overall.speed.p95TotalMs}ms | 引擎附加开销 p50=${overall.speed.p50HarnessOverheadMs}ms [目标 ${kpiTargets.harnessOverheadP50Target}]`,
  );
  console.log(
    `  - Token 与缓存: 均值 in=${overall.tokens.avgInputTokens} cache=${overall.tokens.avgCacheReadTokens} out=${overall.tokens.avgOutputTokens} | KV 命中率=${overall.tokens.cacheHitPct}% [目标 ${kpiTargets.cacheHitPctTarget}] | 切段率=${overall.tokens.rolloverPct}% | 零Token盲区=${overall.tokens.zeroTokenBlindTurns} 轮`,
  );
  console.log(
    `  - 工具稳定性: 总调用=${overall.tools.totalTools} | 失败/拦截=${overall.tools.errTools} (${overall.tools.toolErrorPct}%) [目标 ${kpiTargets.toolErrorPctTarget}]`,
  );

  if (baseline.totalTurns > 0 && recent.totalTurns > 0) {
    console.log("");
    console.log("[2] 近期窗口 vs 历史基线对比（Delta）");
    console.log(
      `  - 流畅度变化: ${recent.fluencyPct}% vs ${baseline.fluencyPct}% → ${formatDelta(recent.fluencyPct, baseline.fluencyPct, "pp", false)}`,
    );
    console.log(
      `  - 引擎开销 p50: ${recent.speed.p50HarnessOverheadMs}ms vs ${baseline.speed.p50HarnessOverheadMs}ms → ${formatDelta(recent.speed.p50HarnessOverheadMs, baseline.speed.p50HarnessOverheadMs, "ms", true)}`,
    );
    console.log(
      `  - KV 缓存命中: ${recent.tokens.cacheHitPct}% vs ${baseline.tokens.cacheHitPct}% → ${formatDelta(recent.tokens.cacheHitPct, baseline.tokens.cacheHitPct, "pp", false)}`,
    );
    console.log(
      `  - 均值未缓存输入: ${recent.tokens.avgInputTokens} vs ${baseline.tokens.avgInputTokens} → ${formatDelta(recent.tokens.avgInputTokens, baseline.tokens.avgInputTokens, " tok", true)}`,
    );
    console.log(
      `  - 工具出错率: ${recent.tools.toolErrorPct}% vs ${baseline.tools.toolErrorPct}% → ${formatDelta(recent.tools.toolErrorPct, baseline.tools.toolErrorPct, "pp", true)}`,
    );
  }

  if (topToolErrors.length > 0) {
    console.log("");
    console.log("[3] Top 5 高频工具报错（用于下轮精准止损）");
    topToolErrors.forEach((item, idx) => {
      console.log(`  ${idx + 1}. (${item.count}x) ${item.pattern}`);
    });
  }
}

main();
