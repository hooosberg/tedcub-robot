import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Check,
  Cpu,
  Gauge,
  Layers,
  Menu,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  api,
  type ActiveTokenOptimizationState,
  type HealthInfo,
  type TokenBenchmarkId,
  type TokenOptimizationDailyPoint,
  type TokenOptimizationSummaryResponse,
} from "../api";
import { useAppPreferences } from "../preferences";
import { handleFramelessTopbarMouseDown } from "../shell-bridge";

interface TokenOptimizationStageProps {
  health: HealthInfo | null;
  onToggleMobileSidebar?: () => void;
  onConfigUpdated?: () => Promise<void> | void;
  onOpenModelSettings?: () => void;
  onStartCalibration?: () => Promise<void> | void;
}

const DEFAULT_PRESETS = [16000, 32000, 60000, 90000, 120000];

const BENCHMARK_OPTIONS: Array<{
  id: TokenBenchmarkId;
  shortZh: string;
  shortEn: string;
  clientZh: string;
  clientEn: string;
  hintZh: string;
  hintEn: string;
}> = [
  {
    id: "conservative",
    shortZh: "OpenCode",
    shortEn: "OpenCode",
    clientZh: "OpenCode",
    clientEn: "OpenCode",
    hintZh: "对比 OpenCode 约 167K 才压缩的默认策略（保守基准）",
    hintEn: "Compare with OpenCode's ~167K passive compaction (Conservative)",
  },
  {
    id: "large_window",
    shortZh: "Antigravity",
    shortEn: "Antigravity",
    clientZh: "Antigravity",
    clientEn: "Antigravity",
    hintZh: "对比 Antigravity（Gemini CLI 大窗策略，含超 200K 翻倍计费）",
    hintEn: "Compare with Antigravity (Gemini CLI ~700K window, incl. >200K 2x pricing)",
  },
  {
    id: "standard",
    shortZh: "Codex / Claude",
    shortEn: "Codex / Claude",
    clientZh: "Codex / Claude",
    clientEn: "Codex / Claude",
    hintZh: "对比 Codex / Claude Code 约 270K 才压缩的默认策略（标准基准）",
    hintEn: "Compare with Codex / Claude Code's ~270K passive compaction (Standard)",
  },
];

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

function formatPresetLabel(limit: number): string {
  return `${Math.round(limit / 1000)}K`;
}

function formatMoney(amount: number, currency: "CNY" | "USD"): string {
  const prefix = currency === "CNY" ? "¥" : "$";
  if (!Number.isFinite(amount) || amount <= 0) return `${prefix}0.00`;
  if (amount < 0.01) return `<${prefix}0.01`;
  if (amount >= 1000) return `${prefix}${Math.round(amount).toLocaleString("en-US")}`;
  if (amount >= 10) return `${prefix}${amount.toFixed(1)}`;
  return `${prefix}${amount.toFixed(2)}`;
}

function formatMultiplier(mult: number): string {
  if (!Number.isFinite(mult) || mult <= 1) return "1.0";
  if (mult >= 10) return mult.toFixed(0);
  return mult.toFixed(1);
}

function formatShortDate(dateStr: string): string {
  const parts = dateStr.split("-");
  if (parts.length !== 3) return dateStr;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

/** Polar coordinate helper (0 deg = 12 o'clock, clockwise) */
function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/** Build smooth Catmull-Rom-like quadratic SVG path through points */
function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const midX = (p0.x + p1.x) / 2;
    const midY = (p0.y + p1.y) / 2;
    if (i === 0) {
      d += ` Q ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
    } else {
      d += ` T ${midX.toFixed(1)} ${midY.toFixed(1)}`;
    }
  }
  const last = points[points.length - 1];
  d += ` T ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export const TokenOptimizationStage = React.memo(function TokenOptimizationStage({
  health,
  onToggleMobileSidebar,
  onConfigUpdated,
  onOpenModelSettings,
  onStartCalibration,
}: TokenOptimizationStageProps) {
  const { language } = useAppPreferences();
  const isZh = language !== "en";
  const uid = useId().replace(/:/g, "");

  const [daysWindow, setDaysWindow] = useState<7 | 30 | 0>(7);
  const [baseline, setBaseline] = useState<TokenBenchmarkId>("large_window");
  const [data, setData] = useState<TokenOptimizationSummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [calibrating, setCalibrating] = useState<boolean>(false);
  const [savedFlash, setSavedFlash] = useState<boolean>(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const dataRef = useRef<TokenOptimizationSummaryResponse | null>(null);
  const onConfigUpdatedRef = useRef(onConfigUpdated);
  onConfigUpdatedRef.current = onConfigUpdated;
  const healthSyncRef = useRef({
    effectiveLimit: health?.tokenOptimization?.effectiveLimit,
    mode: health?.tokenOptimization?.mode,
  });
  healthSyncRef.current = {
    effectiveLimit: health?.tokenOptimization?.effectiveLimit,
    mode: health?.tokenOptimization?.mode,
  };

  const loadSummary = useCallback(
    async (days: number, bm: TokenBenchmarkId, options?: { manual?: boolean }) => {
      setLoading(true);
      const prev = dataRef.current;
      try {
        const res = await api.getTokenOptimizationSummary(days, bm);
        dataRef.current = res;
        setData(res);

        if (options?.manual) {
          const prevTurns = prev?.summary.totals.turns ?? 0;
          const nextTurns = res.summary.totals.turns ?? 0;
          const turnsDelta = nextTurns - prevTurns;
          const prevTokens = prev?.summary.rawUsage.totalTokens ?? 0;
          const nextTokens = res.summary.rawUsage.totalTokens ?? 0;
          const tokensDelta = nextTokens - prevTokens;

          if (turnsDelta > 0 || tokensDelta > 0) {
            toast.success(
              isZh
                ? turnsDelta > 0
                  ? `已刷新 · 新增 ${turnsDelta} 轮（当前共 ${nextTurns} 轮）`
                  : `已刷新 · 最新用量已同步（共 ${nextTurns} 轮）`
                : turnsDelta > 0
                  ? `Refreshed · +${turnsDelta} turns (${nextTurns} total)`
                  : `Refreshed · latest usage synced (${nextTurns} turns)`,
            );
          } else if (nextTurns === 0) {
            toast.success(
              isZh
                ? "已就绪 · 发出第一条消息后就会自动开始记账"
                : "Ready · Tracking starts automatically after your first message",
            );
          } else {
            toast.success(
              isZh
                ? `已经是最新数据（共 ${nextTurns} 轮）`
                : `Already up to date (${nextTurns} turns)`,
            );
          }
        }

        const prevLimit = prev?.tokenOptimization?.effectiveLimit ?? healthSyncRef.current.effectiveLimit;
        const prevMode = prev?.tokenOptimization?.mode ?? healthSyncRef.current.mode;
        if (
          res.tokenOptimization &&
          ((prevLimit !== undefined && res.tokenOptimization.effectiveLimit !== prevLimit) ||
            (prevMode !== undefined && res.tokenOptimization.mode !== prevMode))
        ) {
          void onConfigUpdatedRef.current?.();
        }
      } catch {
        if (options?.manual) {
          toast.error(isZh ? "刷新失败，请检查本地服务连接" : "Failed to refresh, please try again");
        }
      } finally {
        setLoading(false);
      }
    },
    [isZh],
  );

  useEffect(() => {
    void loadSummary(daysWindow, baseline);
  }, [daysWindow, baseline, loadSummary, health?.llm?.model, health?.llm?.mode]);

  const tokenOpt: ActiveTokenOptimizationState | null =
    data?.tokenOptimization ?? health?.tokenOptimization ?? null;
  const ctx = data?.context ?? health?.kernelConfig ?? null;

  const currentMode = tokenOpt?.mode ?? (ctx?.rolloverSoftTokenMode === "manual" ? "manual" : "auto");
  const effectiveLimit = tokenOpt?.effectiveLimit ?? ctx?.rolloverSoftTokenLimit ?? 60000;
  const activeOverride = tokenOpt?.activeOverride ?? null;
  const effectiveSource =
    tokenOpt?.effectiveSource ??
    (activeOverride
      ? activeOverride.source
      : currentMode === "manual"
        ? "manual"
        : tokenOpt?.profile?.matched
          ? "builtin"
          : "fallback");
  const recommendedLimit = tokenOpt?.profile?.matched
    ? tokenOpt.profile.recommendedSoftTokenLimit
    : null;
  const presets = tokenOpt?.presets?.length ? tokenOpt.presets : DEFAULT_PRESETS;
  const autoRolloverBaton = ctx?.autoRolloverBaton !== false;
  const carryoverTurns = ctx?.rolloverCarryoverTurns ?? 2;

  const triggerSavedFlash = useCallback(() => {
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1600);
  }, []);

  const persistPatch = useCallback(
    async (patch: {
      rolloverSoftTokenLimit?: number;
      rolloverSoftTokenMode?: "auto" | "manual";
      autoRolloverBaton?: boolean;
      rolloverCarryoverTurns?: number;
      modelTokenOverride?: {
        key?: string;
        provider?: string;
        model?: string;
        softTokenLimit: number | null;
        source?: "calibrated" | "manual";
        note?: string;
      };
    }) => {
      setSaving(true);
      try {
        const res = await api.updateContextConfig(patch);
        setData((prev) =>
          prev
            ? {
                ...prev,
                context: res.context,
                tokenOptimization: res.tokenOptimization ?? prev.tokenOptimization,
              }
            : prev,
        );
        triggerSavedFlash();
        await onConfigUpdated?.();
      } finally {
        setSaving(false);
      }
    },
    [onConfigUpdated, triggerSavedFlash],
  );

  const handleSelectLimit = useCallback(
    (limit: number) => {
      if (recommendedLimit && limit === recommendedLimit && !activeOverride && currentMode === "auto") {
        void persistPatch({
          rolloverSoftTokenLimit: limit,
          rolloverSoftTokenMode: "auto",
        });
        return;
      }
      // Bind directly to the active provider::model so switching models keeps each model's own setting
      void persistPatch({
        rolloverSoftTokenMode: "auto",
        modelTokenOverride: {
          softTokenLimit: limit,
          source: "manual",
        },
      });
    },
    [activeOverride, currentMode, persistPatch, recommendedLimit],
  );

  const handleRestoreAuto = useCallback(() => {
    void persistPatch({
      rolloverSoftTokenMode: "auto",
      modelTokenOverride: { softTokenLimit: null },
      ...(recommendedLimit ? { rolloverSoftTokenLimit: recommendedLimit } : {}),
    });
  }, [persistPatch, recommendedLimit]);

  const handleStartCalibration = useCallback(async () => {
    if (!onStartCalibration || calibrating) return;
    setCalibrating(true);
    try {
      await onStartCalibration();
    } catch {
      toast.error(isZh ? "启动校准助手失败，请重试" : "Failed to start calibration assistant");
    } finally {
      setCalibrating(false);
    }
  }, [calibrating, isZh, onStartCalibration]);

  const totals = data?.summary.totals;
  const mech = data?.summary.mechanisms;
  const rawUsage = data?.summary.rawUsage;

  const activeBenchmark =
    BENCHMARK_OPTIONS.find((opt) => opt.id === baseline) ?? BENCHMARK_OPTIONS[1];

  const totalTurns = totals?.turns ?? 0;
  const totalToolCalls = rawUsage?.toolCalls ?? 0;
  const isInitialLoading = loading && data === null;
  const isInitializedEmpty = !isInitialLoading && data !== null && totalTurns === 0;
  const activeModelLabel = tokenOpt?.profile?.matched
    ? tokenOpt.profile.familyLabel
    : tokenOpt?.model || health?.llm?.model || (isZh ? "默认策略" : "Default");

  const netSavingsRate = Math.max(0, Math.min(1, totals?.netSavingsRate ?? 0));
  const netSavingsPct = (netSavingsRate * 100).toFixed(1);
  const hitRate = Math.max(0, Math.min(1, totals?.cacheHitRate ?? 0));
  const hitRatePct = (hitRate * 100).toFixed(1);
  const safeRatePct = ((mech?.cliffShield.safeRate ?? 1) * 100).toFixed(1);
  const avoidedCliffTurns = Math.max(
    0,
    (mech?.cliffShield.baselineCliffTurns ?? 0) - (mech?.cliffShield.tedcubCliffTurns ?? 0),
  );

  // Raw usage & unified 3-number bill math:
  // Official Estimated Cost = Tedcub Actual Cost + Net Saved Cost
  const rawTotalTokens =
    rawUsage?.totalTokens ??
    (totals ? totals.freshInputTokens + totals.cacheReadTokens + totals.outputTokens : 0);
  const rawFreshInput = rawUsage?.freshInputTokens ?? totals?.freshInputTokens ?? 0;
  const rawCacheRead = rawUsage?.cacheReadTokens ?? totals?.cacheReadTokens ?? 0;
  const rawOutput = rawUsage?.outputTokens ?? totals?.outputTokens ?? 0;
  const rawApiUsd = Math.max(0, rawUsage?.apiEquivalentUsd ?? 0);
  const savedUsd = Math.max(0, totals?.estimatedSavedUsd ?? 0);
  const officialEstimatedUsd = rawApiUsd + savedUsd;
  const quotaStretchMultiplier =
    rawApiUsd > 0.005 ? officialEstimatedUsd / rawApiUsd : 1;
  const rawByModel = rawUsage?.byModel ?? [];

  const freshSharePct = rawTotalTokens > 0 ? ((rawFreshInput / rawTotalTokens) * 100).toFixed(1) : "0.0";
  const cacheSharePct = rawTotalTokens > 0 ? ((rawCacheRead / rawTotalTokens) * 100).toFixed(1) : "0.0";
  const outputSharePct = rawTotalTokens > 0 ? ((rawOutput / rawTotalTokens) * 100).toFixed(1) : "0.0";

  // Depth bar ratio for "Why Tedcub vs Official Client"
  const tedcubDepth = mech?.rollover.tedcubMedianDepth ?? 0;
  const baseDepth = Math.max(tedcubDepth, mech?.rollover.baselineAvgDepth ?? 0);
  const tedcubDepthBarPct = baseDepth > 0 ? Math.max(12, Math.round((tedcubDepth / baseDepth) * 100)) : 0;

  // 240-deg arc gauge geometry (-120 deg to +120 deg)
  const gaugeStart = -120;
  const gaugeSweep = 240;
  const gaugeEnd = gaugeStart + gaugeSweep;
  const activeSweep = Math.max(netSavingsRate > 0 ? 4 : 0, netSavingsRate * gaugeSweep);
  const activeEnd = gaugeStart + activeSweep;
  const cx = 140;
  const cy = 128;
  const r = 104;
  const trackArc = describeArc(cx, cy, r, gaugeStart, gaugeEnd);
  const activeArc = activeSweep > 0 ? describeArc(cx, cy, r, gaugeStart, activeEnd) : "";
  const tipPos = polarToCartesian(cx, cy, r, activeEnd);

  const ticks = useMemo(() => {
    const count = 32;
    const out: Array<{ x1: number; y1: number; x2: number; y2: number; lit: boolean; major: boolean }> = [];
    for (let i = 0; i <= count; i += 1) {
      const ratio = i / count;
      const angle = gaugeStart + ratio * gaugeSweep;
      const major = i % 8 === 0;
      const pOuter = polarToCartesian(cx, cy, r - 13, angle);
      const pInner = polarToCartesian(cx, cy, r - (major ? 22 : 18), angle);
      out.push({
        x1: pOuter.x,
        y1: pOuter.y,
        x2: pInner.x,
        y2: pInner.y,
        lit: ratio <= netSavingsRate && netSavingsRate > 0,
        major,
      });
    }
    return out;
  }, [netSavingsRate]);

  // Daily series (up to 14 points)
  const dailySeries = useMemo(() => {
    const raw = data?.summary.dailySeries ?? [];
    return raw.length > 14 ? raw.slice(-14) : raw;
  }, [data?.summary.dailySeries]);

  // Daily Comparison Chart Geometry: Official Client Est. vs Tedcub Actual
  const chartGeom = useMemo(() => {
    const W = 640;
    const H = 146;
    const padX = 16;
    const padTop = 14;
    const padBottom = 18;
    const plotW = W - padX * 2;
    const plotH = H - padTop - padBottom;

    let maxVal = 0;
    for (const pt of dailySeries) {
      maxVal = Math.max(maxVal, pt.baselineBillableTokens, pt.tedcubBillableTokens);
    }

    const n = dailySeries.length;
    const stepX = n > 1 ? plotW / (n - 1) : 0;

    const basePts = dailySeries.map((pt, idx) => ({
      x: n > 1 ? padX + idx * stepX : W / 2,
      y: maxVal > 0 ? padTop + plotH * (1 - pt.baselineBillableTokens / maxVal) : padTop + plotH,
    }));
    const tedcubPts = dailySeries.map((pt, idx) => ({
      x: n > 1 ? padX + idx * stepX : W / 2,
      y: maxVal > 0 ? padTop + plotH * (1 - pt.tedcubBillableTokens / maxVal) : padTop + plotH,
    }));

    const baseY = padTop + plotH;
    const baseLine = buildSmoothPath(basePts);
    const tedcubLine = buildSmoothPath(tedcubPts);
    const tedcubArea =
      tedcubPts.length > 0
        ? `${tedcubLine} L ${tedcubPts[tedcubPts.length - 1].x.toFixed(1)} ${baseY} L ${tedcubPts[0].x.toFixed(1)} ${baseY} Z`
        : "";
    const baseArea =
      basePts.length > 0
        ? `${baseLine} L ${basePts[basePts.length - 1].x.toFixed(1)} ${baseY} L ${basePts[0].x.toFixed(1)} ${baseY} Z`
        : "";

    return { W, H, padX, padTop, baseY, maxVal, basePts, tedcubPts, baseLine, tedcubLine, tedcubArea, baseArea };
  }, [dailySeries]);

  const activeIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < dailySeries.length
      ? hoveredIdx
      : dailySeries.length > 0
        ? dailySeries.length - 1
        : null;
  const activeDay: TokenOptimizationDailyPoint | null =
    activeIdx !== null ? dailySeries[activeIdx] : null;

  const modelStatusTone =
    currentMode === "manual"
      ? "manual"
      : tokenOpt?.profile?.matched
        ? "auto-matched"
        : "unknown";

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-white">
      {/* Unified Header */}
      <header
        onMouseDown={handleFramelessTopbarMouseDown}
        className="flex h-13 shrink-0 select-none items-center justify-between gap-2 border-b border-slate-200/70 px-5 max-md:px-3"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {onToggleMobileSidebar && (
            <button
              type="button"
              onClick={onToggleMobileSidebar}
              aria-label={isZh ? "打开导航" : "Open navigation"}
              className="hidden h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 max-md:inline-flex"
            >
              <Menu className="h-[18px] w-[18px]" />
            </button>
          )}

          <div className="inline-flex min-w-0 items-center gap-2">
            <Gauge className="h-4 w-4 shrink-0 text-emerald-500" />
            <h1 className="truncate text-[14px] font-semibold text-slate-900">
              {isZh ? "省流与账单" : "Savings & Usage"}
            </h1>
          </div>

          {/* Quiet Active Model Status Pill (Desktop) */}
          <button
            type="button"
            onClick={onOpenModelSettings}
            title={tokenOpt?.profile ? (isZh ? tokenOpt.profile.reasonZh : tokenOpt.profile.reasonEn) : undefined}
            className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-slate-200/90 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 transition hover:border-slate-300 hover:text-slate-900 max-md:hidden"
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                modelStatusTone === "auto-matched"
                  ? "bg-emerald-500"
                  : modelStatusTone === "manual"
                    ? "bg-blue-500"
                    : "bg-slate-400"
              }`}
            />
            <span className="max-w-[150px] truncate font-medium">
              {tokenOpt?.profile?.matched
                ? tokenOpt.profile.familyLabel
                : tokenOpt?.model || health?.llm?.model || (isZh ? "未连接" : "Offline")}
            </span>
            <span className="text-slate-400">·</span>
            <span className="tabular-nums text-slate-500">
              {formatPresetLabel(effectiveLimit)}
              {modelStatusTone === "auto-matched"
                ? isZh
                  ? " 自动"
                  : " Auto"
                : modelStatusTone === "manual"
                  ? isZh
                    ? " 手动"
                    : " Manual"
                  : ""}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <div
            role="tablist"
            aria-label={isZh ? "统计周期" : "Time window"}
            className="inline-flex items-center rounded-lg border border-slate-200/90 bg-slate-50 p-0.5 text-[11px]"
          >
            {(
              [
                { value: 7 as const, zh: "7天", en: "7D" },
                { value: 30 as const, zh: "30天", en: "30D" },
                { value: 0 as const, zh: "全部", en: "All" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="tab"
                aria-selected={daysWindow === opt.value}
                onClick={() => setDaysWindow(opt.value)}
                className={`whitespace-nowrap rounded-md px-2.5 py-0.5 font-medium transition max-md:px-1.5 ${
                  daysWindow === opt.value
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                {isZh ? opt.zh : opt.en}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadSummary(daysWindow, baseline, { manual: true })}
            disabled={loading}
            title={isZh ? "刷新" : "Refresh"}
            aria-label={isZh ? "刷新" : "Refresh"}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200/90 bg-white text-slate-500 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </header>

      {/* Unified Single-Page Dashboard: Total Bill First → Why Saved → Daily Trend → Detailed Receipt → Settings */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 max-md:px-4 max-md:py-4">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-5">
          {/* 1. HERO: Savings Gauge + Clear 3-Column Bill (Original vs Actual vs Saved) */}
          <section className="flex flex-col items-center">
            <div className="mb-1 flex flex-wrap items-center justify-center gap-2">
              <span className="text-[11px] font-medium text-slate-400">
                {isZh ? "对比客户端" : "Compare vs"}
              </span>
              <div
                role="tablist"
                aria-label={isZh ? "对比客户端" : "Comparison client"}
                className="inline-flex flex-wrap items-center justify-center rounded-full border border-slate-200/90 bg-slate-50/90 p-0.5 text-[11px]"
              >
                {BENCHMARK_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={baseline === opt.id}
                    title={isZh ? opt.hintZh : opt.hintEn}
                    onClick={() => setBaseline(opt.id)}
                    className={`rounded-full px-3 py-1 font-medium transition ${
                      baseline === opt.id
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    {isZh ? opt.shortZh : opt.shortEn}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative flex w-full max-w-[280px] flex-col items-center">
              <svg
                viewBox="0 0 280 214"
                className="w-full overflow-visible select-none"
                role="img"
                aria-label={
                  isZh
                    ? `相比 ${activeBenchmark.clientZh} 帮你省下 ${netSavingsPct}%`
                    : `Saved ${netSavingsPct}% compared with ${activeBenchmark.clientEn}`
                }
              >
                <defs>
                  <linearGradient id={`gauge-grad-${uid}`} x1="0%" y1="100%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#10b981" />
                    <stop offset="55%" stopColor="#14b8a6" />
                    <stop offset="100%" stopColor="#0ea5e9" />
                  </linearGradient>
                  <filter id={`gauge-glow-${uid}`} x="-20%" y="-20%" width="140%" height="140%">
                    <feGaussianBlur stdDeviation="3.5" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                {/* Subtle Inner Scale Ticks */}
                {ticks.map((tk, idx) => (
                  <line
                    key={idx}
                    x1={tk.x1}
                    y1={tk.y1}
                    x2={tk.x2}
                    y2={tk.y2}
                    stroke={tk.lit ? "#10b981" : "currentColor"}
                    strokeWidth={tk.major ? 1.8 : 1.1}
                    strokeLinecap="round"
                    className={tk.lit ? "opacity-75" : "text-slate-300 opacity-65"}
                  />
                ))}

                {/* Base Track Arc */}
                <path
                  d={trackArc}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="12"
                  strokeLinecap="round"
                  className="text-slate-100"
                />

                {/* Active Gradient Arc */}
                {activeArc && (
                  <path
                    d={activeArc}
                    fill="none"
                    stroke={`url(#gauge-grad-${uid})`}
                    strokeWidth="12"
                    strokeLinecap="round"
                    style={{ transition: "all 450ms cubic-bezier(0.22, 1, 0.36, 1)" }}
                  />
                )}

                {/* Glowing Tip Indicator */}
                {netSavingsRate > 0 && (
                  <circle
                    cx={tipPos.x}
                    cy={tipPos.y}
                    r="5.5"
                    fill="#ffffff"
                    stroke="#0ea5e9"
                    strokeWidth="3"
                    filter={`url(#gauge-glow-${uid})`}
                  />
                )}

                {/* Scale Endpoints */}
                <text
                  x="44"
                  y="202"
                  textAnchor="middle"
                  fill="currentColor"
                  className="text-slate-400 text-[10px] font-medium tabular-nums"
                >
                  0%
                </text>
                <text
                  x="236"
                  y="202"
                  textAnchor="middle"
                  fill="currentColor"
                  className="text-slate-400 text-[10px] font-medium tabular-nums"
                >
                  100%
                </text>
              </svg>

              {/* Center Readout Overlay */}
              <div className="pointer-events-none absolute inset-x-0 top-[59%] flex -translate-y-1/2 flex-col items-center justify-center">
                <span
                  className={`text-[46px] leading-none font-semibold tracking-tight tabular-nums ${
                    isInitialLoading || isInitializedEmpty ? "text-slate-400" : "text-slate-900"
                  } ${isInitialLoading ? "animate-pulse" : ""}`}
                >
                  {isInitialLoading || isInitializedEmpty ? "--%" : `${netSavingsPct}%`}
                </span>
                <span className="mt-1.5 text-[11px] font-medium text-slate-400">
                  {isZh ? "已帮你省掉" : "Total Saved"}
                </span>
              </div>
            </div>

            {/* Checkout-Style 3-Column Bill: Original vs Actual (Lower is Better) vs Net Saved */}
            {isInitialLoading ? (
              <div className="-mt-1 inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3.5 py-1 text-[12px] font-medium text-slate-500">
                {isZh ? "正在计算账单与省流数据..." : "Calculating your savings & usage..."}
              </div>
            ) : isInitializedEmpty ? (
              <div className="-mt-1 flex flex-col items-center gap-1.5 text-center">
                <div className="inline-flex flex-wrap items-center justify-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-3.5 py-1 text-[11.5px] font-medium text-emerald-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  <span>
                    {isZh
                      ? "省流记账已就绪 · 发出第一条消息后自动开始统计"
                      : "Ready to track · Stats appear automatically after your first message"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-slate-500">
                  <span>
                    {isZh
                      ? `当前已按「${activeModelLabel}」配好 ${formatPresetLabel(effectiveLimit)} 自动切段与缓存省钱策略`
                      : `Auto-tuned for ${activeModelLabel} with ${formatPresetLabel(effectiveLimit)} rollover & cache lock`}
                  </span>
                  {!tokenOpt?.model && !health?.llm?.model && onOpenModelSettings && (
                    <button
                      type="button"
                      onClick={onOpenModelSettings}
                      className="font-medium text-emerald-600 underline-offset-2 hover:underline"
                    >
                      {isZh ? "去配置模型" : "Configure model"}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-1 flex w-full flex-col gap-3">
                <div className="grid w-full grid-cols-3 gap-3 max-md:grid-cols-1 max-md:gap-2.5">
                  {/* Card 1: Official Estimated Cost (What you WOULD have spent) */}
                  <div className="rounded-2xl border border-slate-200/80 bg-slate-50/60 px-4 py-3.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-slate-500">
                      <span className="truncate">
                        {isZh ? `${activeBenchmark.clientZh} 原本要花` : `${activeBenchmark.clientEn} Est.`}
                      </span>
                      <span className="shrink-0 rounded-md bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                        {isZh ? "预估原价" : "Est. Cost"}
                      </span>
                    </div>
                    <div className="mt-1.5 text-[26px] leading-tight font-semibold tracking-tight text-slate-500 line-through decoration-slate-300 tabular-nums">
                      ~{formatMoney(officialEstimatedUsd, "USD")}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      {isZh
                        ? `同样干完这 ${totalTurns.toLocaleString("en-US")} 轮活的预计花费`
                        : `Estimated cost for the same ${totalTurns.toLocaleString("en-US")} turns`}
                    </div>
                  </div>

                  {/* Card 2: Tedcub Actual Spent (Fuel Gauge - Lower is Better!) */}
                  <div className="rounded-2xl border border-slate-200/90 bg-white px-4 py-3.5 shadow-2xs">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-700">
                      <span>{isZh ? "Tedcub 实际花了" : "Tedcub Actually Spent"}</span>
                      <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                        {isZh ? "越低越省" : "Lower = Better"}
                      </span>
                    </div>
                    <div className="mt-1.5 text-[26px] leading-tight font-semibold tracking-tight text-slate-900 tabular-nums">
                      {formatMoney(rawApiUsd, "USD")}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      {isZh
                        ? `真实消耗 · ${totalTurns.toLocaleString("en-US")} 轮 · ${formatCompactTokens(totalToolCalls)} 次工具`
                        : `Actual burn · ${totalTurns.toLocaleString("en-US")} turns · ${formatCompactTokens(totalToolCalls)} tools`}
                    </div>
                  </div>

                  {/* Card 3: Net Saved + Quota Stretch Multiplier */}
                  <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/70 px-4 py-3.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-emerald-700">
                      <span>{isZh ? "实打实帮你省了" : "You Saved"}</span>
                      {quotaStretchMultiplier >= 1.1 && (
                        <span className="rounded-md bg-emerald-100/90 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 tabular-nums">
                          {isZh
                            ? `额度多顶 ${formatMultiplier(quotaStretchMultiplier)} 倍`
                            : `${formatMultiplier(quotaStretchMultiplier)}× more mileage`}
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 text-[26px] leading-tight font-semibold tracking-tight text-emerald-700 tabular-nums">
                      {formatMoney(savedUsd, "USD")}
                    </div>
                    <div className="mt-1 text-[11px] text-emerald-700/80 tabular-nums">
                      {isZh
                        ? `少烧了 ${formatCompactTokens(totals?.estimatedSavedTokens ?? 0)} 计费 Token`
                        : `${formatCompactTokens(totals?.estimatedSavedTokens ?? 0)} fewer billable tokens`}
                    </div>
                  </div>
                </div>

                {/* Plain-Language Takeaway Banner */}
                <div className="rounded-xl border border-emerald-200/70 bg-emerald-50/50 px-4 py-2.5 text-center text-[12px] leading-relaxed text-slate-700 tabular-nums">
                  {isZh ? (
                    <>
                      <span className="font-semibold text-emerald-700">直白说：</span>
                      你实际只烧了 <span className="font-semibold text-slate-900">{formatMoney(rawApiUsd, "USD")}</span> 的额度，却干完了{" "}
                      {activeBenchmark.clientZh} 预计要花{" "}
                      <span className="font-semibold text-slate-900">~{formatMoney(officialEstimatedUsd, "USD")}</span>{" "}
                      才能跑完的活
                      {quotaStretchMultiplier >= 1.1 ? (
                        <>
                          ——同一份套餐或额度，在这里能当{" "}
                          <span className="font-semibold text-emerald-700">
                            {formatMultiplier(quotaStretchMultiplier)} 份
                          </span>
                          用。
                        </>
                      ) : (
                        "。"
                      )}
                    </>
                  ) : (
                    <>
                      <span className="font-semibold text-emerald-700">In plain terms: </span>
                      You only burned <span className="font-semibold text-slate-900">{formatMoney(rawApiUsd, "USD")}</span> of quota to finish work that would cost{" "}
                      <span className="font-semibold text-slate-900">~{formatMoney(officialEstimatedUsd, "USD")}</span> on {activeBenchmark.clientEn}
                      {quotaStretchMultiplier >= 1.1 ? (
                        <>
                          {" "}— stretching the same plan{" "}
                          <span className="font-semibold text-emerald-700">
                            {formatMultiplier(quotaStretchMultiplier)}×
                          </span>{" "}
                          further.
                        </>
                      ) : (
                        "."
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 2. HOW IT SAVES: 3 Plain-Language Mechanism Cards */}
          <section className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between px-0.5">
              <h2 className="text-[12.5px] font-semibold text-slate-900">
                {isZh ? "怎么省下来的？" : "How Tedcub Saves Your Quota"}
              </h2>
              <span className="text-[11px] text-slate-400">
                {isZh ? "全程后台自动运行，不用操心" : "Runs automatically in the background"}
              </span>
            </div>

            <div className="grid w-full grid-cols-3 gap-3 max-md:grid-cols-1 max-md:gap-2.5">
              {/* Mechanism 1: Auto Rollover */}
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3.5">
                <div className="flex items-center justify-between text-[11.5px] font-semibold text-slate-700">
                  <span className="inline-flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 text-emerald-600" />
                    {isZh ? "自动切段轻装聊" : "Auto Segment Rollover"}
                  </span>
                  <span className="text-[10.5px] font-medium text-emerald-600 tabular-nums">
                    {isInitializedEmpty
                      ? isZh
                        ? "已开启"
                        : "Ready"
                      : isZh
                        ? `切了 ${mech?.rollover.count ?? 0} 次`
                        : `${mech?.rollover.count ?? 0}x`}
                  </span>
                </div>

                <div className="mt-2 flex items-baseline gap-1.5 tabular-nums">
                  <span className="text-[20px] font-semibold tracking-tight text-slate-900">
                    {isInitializedEmpty
                      ? formatPresetLabel(effectiveLimit)
                      : formatCompactTokens(tedcubDepth)}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {isInitializedEmpty
                      ? isZh
                        ? "切段门槛已设好"
                        : "Rollover threshold"
                      : isZh
                        ? `对比 ${activeBenchmark.clientZh} ${formatCompactTokens(baseDepth)}`
                        : `vs ${activeBenchmark.clientEn} ${formatCompactTokens(baseDepth)}`}
                  </span>
                </div>

                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                  <div
                    style={{ width: `${tedcubDepthBarPct}%` }}
                    className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                  />
                </div>
                <div className="mt-2 text-[10.5px] leading-snug text-slate-500">
                  {isZh
                    ? "聊太长自动开新段接力，不用每句话都重背旧历史"
                    : "Starts a fresh segment with a brief handoff instead of resending old history"}
                </div>
              </div>

              {/* Mechanism 2: Avoid 2x Long-Context Pricing */}
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3.5">
                <div className="flex items-center justify-between text-[11.5px] font-semibold text-slate-700">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-sky-600" />
                    {isZh ? "避开超长翻倍价" : "2x Price Cliff Guard"}
                  </span>
                  <span className="text-[10.5px] font-medium text-sky-600 tabular-nums">
                    {isInitializedEmpty
                      ? isZh
                        ? "已防护"
                        : "Armed"
                      : avoidedCliffTurns > 0
                        ? isZh
                          ? `挡掉 ${avoidedCliffTurns} 次`
                          : `-${avoidedCliffTurns} hits`
                        : isZh
                          ? "零翻倍"
                          : "0 hits"}
                  </span>
                </div>

                <div className="mt-2 flex items-baseline gap-1.5 tabular-nums">
                  <span className="text-[20px] font-semibold tracking-tight text-slate-900">
                    {isInitializedEmpty ? "200K" : `${safeRatePct}%`}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {isInitializedEmpty
                      ? isZh
                        ? "200K 红线防护"
                        : "200K guard line"
                      : isZh
                        ? "稳在低价区"
                        : "in base tier"}
                  </span>
                </div>

                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                  <div
                    style={{
                      width: `${
                        isInitializedEmpty || isInitialLoading
                          ? 0
                          : Math.min(100, Math.round((mech?.cliffShield.safeRate ?? 1) * 100))
                      }%`,
                    }}
                    className="h-full rounded-full bg-sky-500 transition-all duration-500"
                  />
                </div>
                <div className="mt-2 text-[10.5px] leading-snug text-slate-500">
                  {isZh
                    ? "对话超 200K 厂商会翻倍计费，帮你稳稳压在低价区"
                    : "Keeps prompts under 200K so providers don't charge 2x long-context rates"}
                </div>
              </div>

              {/* Mechanism 3: On-demand Memory + Cache Discount */}
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3.5">
                <div className="flex items-center justify-between text-[11.5px] font-semibold text-slate-700">
                  <span className="inline-flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-teal-600" />
                    {isZh ? "按需记事 + 缓存打折" : "On-Demand Memory + Cache"}
                  </span>
                  <span className="text-[10.5px] font-medium text-teal-600 tabular-nums">
                    {isInitializedEmpty
                      ? isZh
                        ? "已就绪"
                        : "Ready"
                      : isZh
                        ? `${totals?.turns ?? 0} 轮`
                        : `${totals?.turns ?? 0}t`}
                  </span>
                </div>

                <div className="mt-2 flex items-baseline gap-1.5 tabular-nums">
                  <span className="text-[20px] font-semibold tracking-tight text-slate-900">
                    {isInitializedEmpty ? (isZh ? "就绪" : "Ready") : `${hitRatePct}%`}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {isInitializedEmpty
                      ? isZh
                        ? "自动吃满缓存折扣"
                        : "Cache discount ready"
                      : isZh
                        ? "命中缓存折扣"
                        : "cache hit"}
                  </span>
                </div>

                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                  <div
                    style={{
                      width: `${isInitializedEmpty || isInitialLoading ? 0 : Math.min(100, Math.round(hitRate * 100))}%`,
                    }}
                    className="h-full rounded-full bg-teal-500 transition-all duration-500"
                  />
                </div>
                <div className="mt-2 text-[10.5px] leading-snug text-slate-500">
                  {isZh
                    ? "背景资料需要时才翻看，固定开头让厂商给你打折"
                    : "Loads notes only when needed and keeps prefixes stable for cache discounts"}
                </div>
              </div>
            </div>
          </section>

          {/* 3. DAILY COMPARISON CHART: Official Estimated vs Tedcub Actual */}
          <section className="rounded-2xl border border-slate-200/80 bg-white px-5 py-4 max-md:px-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[12.5px] font-semibold text-slate-900">
                  {isZh ? "每天消耗对比" : "Daily Consumption Comparison"}
                </span>
                <div className="flex items-center gap-2.5 text-[11px] text-slate-500">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-0.5 w-3 border-t-2 border-dashed border-slate-400" />
                    {isZh ? `${activeBenchmark.clientZh} 预计` : `${activeBenchmark.clientEn} Est.`}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    {isZh ? "Tedcub 实际" : "Tedcub Actual"}
                  </span>
                </div>
              </div>

              {activeDay && (
                <div className="inline-flex flex-wrap items-center gap-2 rounded-full bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 tabular-nums">
                  <span className="font-medium text-slate-800">{formatShortDate(activeDay.date)}</span>
                  <span className="text-slate-400">
                    {formatCompactTokens(activeDay.baselineBillableTokens)} →{" "}
                    <span className="font-medium text-slate-800">
                      {formatCompactTokens(activeDay.tedcubBillableTokens)}
                    </span>
                  </span>
                  {(activeDay.rawApiEquivalentUsd ?? 0) > 0 && (
                    <span className="text-slate-400">
                      ({isZh ? "实耗 " : ""}
                      {formatMoney(activeDay.rawApiEquivalentUsd ?? 0, "USD")})
                    </span>
                  )}
                  <span className="font-medium text-emerald-600">
                    {isZh
                      ? `省了 ${formatCompactTokens(activeDay.estimatedSavedTokens)}`
                      : `-${formatCompactTokens(activeDay.estimatedSavedTokens)}`}
                  </span>
                </div>
              )}
            </div>

            {dailySeries.length === 0 || chartGeom.maxVal === 0 ? (
              <div className="mt-3 flex h-32 items-center justify-center rounded-xl bg-slate-50/60 text-xs text-slate-400">
                {isZh ? "开始聊天后，这里会自动画出每天省了多少" : "Daily savings chart will appear after your first turns"}
              </div>
            ) : (
              <div className="mt-3">
                <svg
                  viewBox={`0 0 ${chartGeom.W} ${chartGeom.H}`}
                  className="h-[136px] w-full overflow-visible select-none"
                  onMouseLeave={() => setHoveredIdx(null)}
                >
                  <defs>
                    <linearGradient id={`base-gap-${uid}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#94a3b8" stopOpacity="0.14" />
                      <stop offset="100%" stopColor="#94a3b8" stopOpacity="0.01" />
                    </linearGradient>
                    <linearGradient id={`tedcub-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.26" />
                      <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>

                  {[0, 0.5, 1].map((ratio, idx) => {
                    const y = chartGeom.padTop + (chartGeom.baseY - chartGeom.padTop) * ratio;
                    return (
                      <line
                        key={idx}
                        x1={chartGeom.padX}
                        y1={y}
                        x2={chartGeom.W - chartGeom.padX}
                        y2={y}
                        stroke="currentColor"
                        strokeDasharray={ratio === 1 ? undefined : "3 4"}
                        strokeWidth="1"
                        className="text-slate-200/80"
                      />
                    );
                  })}

                  {chartGeom.baseArea && (
                    <path d={chartGeom.baseArea} fill={`url(#base-gap-${uid})`} />
                  )}
                  {chartGeom.baseLine && (
                    <path
                      d={chartGeom.baseLine}
                      fill="none"
                      stroke="#94a3b8"
                      strokeWidth="1.8"
                      strokeDasharray="4 3"
                      strokeLinecap="round"
                    />
                  )}

                  {chartGeom.tedcubArea && (
                    <path d={chartGeom.tedcubArea} fill={`url(#tedcub-area-${uid})`} />
                  )}
                  {chartGeom.tedcubLine && (
                    <path
                      d={chartGeom.tedcubLine}
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="2.3"
                      strokeLinecap="round"
                    />
                  )}

                  {activeIdx !== null && chartGeom.tedcubPts[activeIdx] && (
                    <g>
                      <line
                        x1={chartGeom.tedcubPts[activeIdx].x}
                        y1={chartGeom.padTop}
                        x2={chartGeom.tedcubPts[activeIdx].x}
                        y2={chartGeom.baseY}
                        stroke="#10b981"
                        strokeWidth="1"
                        strokeDasharray="2 3"
                        className="opacity-50"
                      />
                      <circle
                        cx={chartGeom.basePts[activeIdx].x}
                        cy={chartGeom.basePts[activeIdx].y}
                        r="3.5"
                        fill="#ffffff"
                        stroke="#94a3b8"
                        strokeWidth="2"
                      />
                      <circle
                        cx={chartGeom.tedcubPts[activeIdx].x}
                        cy={chartGeom.tedcubPts[activeIdx].y}
                        r="4.5"
                        fill="#ffffff"
                        stroke="#10b981"
                        strokeWidth="2.5"
                      />
                    </g>
                  )}

                  {dailySeries.map((pt, idx) => {
                    const x = chartGeom.tedcubPts[idx].x;
                    const colW =
                      dailySeries.length > 1
                        ? (chartGeom.W - chartGeom.padX * 2) / dailySeries.length
                        : chartGeom.W;
                    const showLabel =
                      dailySeries.length <= 8 ||
                      idx === 0 ||
                      idx === dailySeries.length - 1 ||
                      idx % 2 === 0;
                    return (
                      <g key={pt.date}>
                        <rect
                          x={x - colW / 2}
                          y={0}
                          width={colW}
                          height={chartGeom.H}
                          fill="transparent"
                          className="cursor-pointer"
                          onMouseEnter={() => setHoveredIdx(idx)}
                          onClick={() => setHoveredIdx(idx)}
                        />
                        {showLabel && (
                          <text
                            x={x}
                            y={chartGeom.H - 2}
                            textAnchor="middle"
                            fill="currentColor"
                            className={`text-[10px] tabular-nums ${
                              activeIdx === idx
                                ? "text-slate-900 font-semibold"
                                : "text-slate-400"
                            }`}
                          >
                            {formatShortDate(pt.date)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </section>

          {/* 4. ACTUAL RECEIPT BREAKDOWN (Merged from former Usage & Value tab) */}
          <section className="rounded-2xl border border-slate-200/80 bg-white px-5 py-4 max-md:px-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Receipt className="h-3.5 w-3.5 text-sky-500" />
                <h2 className="text-[12.5px] font-semibold text-slate-900">
                  {isZh ? "真实消耗明细" : "Actual Spend Breakdown"}
                </h2>
              </div>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {isInitializedEmpty
                  ? isZh
                    ? "暂无消耗记录"
                    : "No usage yet"
                  : isZh
                    ? `实际花掉的 ${formatMoney(rawApiUsd, "USD")}（共 ${formatCompactTokens(rawTotalTokens)} Token）构成如下`
                    : `Breakdown of your ${formatMoney(rawApiUsd, "USD")} actual spend (${formatCompactTokens(rawTotalTokens)} tokens)`}
              </span>
            </div>

            {/* 3-Part Token Composition */}
            <div className="mt-3 grid grid-cols-3 gap-3 max-md:grid-cols-1 max-md:gap-2.5">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600">
                  <span>{isZh ? "新发内容（全价）" : "New Input (Full Price)"}</span>
                  <span className="text-[10.5px] font-medium text-sky-600 tabular-nums">
                    {freshSharePct}%
                  </span>
                </div>
                <div className="mt-1.5 text-[20px] font-semibold tracking-tight text-slate-900 tabular-nums">
                  {formatCompactTokens(rawFreshInput)}
                </div>
                <div className="mt-1 text-[10.5px] text-slate-500">
                  {isZh ? "你新发的问题和文件，按原价算" : "Newly sent messages & files at full rate"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600">
                  <span>{isZh ? "命中缓存（打折）" : "Cached Context (Discounted)"}</span>
                  <span className="text-[10.5px] font-medium text-emerald-600 tabular-nums">
                    {cacheSharePct}%
                  </span>
                </div>
                <div className="mt-1.5 text-[20px] font-semibold tracking-tight text-slate-900 tabular-nums">
                  {formatCompactTokens(rawCacheRead)}
                </div>
                <div className="mt-1 text-[10.5px] text-slate-500">
                  {isZh ? "重复读到的背景资料，享厂商大幅折扣" : "Reused context billed at provider cache discount"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600">
                  <span>{isZh ? "AI 回复与干活" : "AI Replies & Tool Calls"}</span>
                  <span className="text-[10.5px] font-medium text-violet-600 tabular-nums">
                    {outputSharePct}%
                  </span>
                </div>
                <div className="mt-1.5 text-[20px] font-semibold tracking-tight text-slate-900 tabular-nums">
                  {formatCompactTokens(rawOutput)}
                </div>
                <div className="mt-1 text-[10.5px] text-slate-500">
                  {isZh ? "AI 写出的回答和调用工具产生的内容" : "Generated answers and tool call arguments"}
                </div>
              </div>
            </div>

            {/* Per-Model / Per-Engine List */}
            <div className="mt-4 border-t border-slate-100 pt-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-800">
                  <Cpu className="h-3.5 w-3.5 text-sky-500" />
                  {isZh ? "按模型分项账单" : "Spend by Model"}
                </span>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {isZh ? `${rawByModel.length} 个模型` : `${rawByModel.length} models`}
                </span>
              </div>

              {rawByModel.length === 0 ? (
                <div className="mt-2.5 flex h-20 items-center justify-center rounded-xl bg-slate-50/60 text-xs text-slate-400">
                  {isZh ? "这个时间段还没有模型调用记录" : "No model calls recorded in this window"}
                </div>
              ) : (
                <div className="mt-2.5 divide-y divide-slate-100">
                  {rawByModel.map((item) => {
                    const share =
                      rawTotalTokens > 0
                        ? Math.max(2, Math.round((item.totalTokens / rawTotalTokens) * 100))
                        : 0;
                    return (
                      <div key={`${item.provider}::${item.model}`} className="py-2.5 first:pt-1 last:pb-1">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-[12.5px] font-medium text-slate-900">
                              {item.model}
                            </span>
                            <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                              {item.provider}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-baseline gap-2.5 tabular-nums">
                            <span className="text-[11.5px] text-slate-500">
                              {formatCompactTokens(item.totalTokens)}
                            </span>
                            <span className="min-w-[58px] text-right text-[12.5px] font-semibold text-slate-900">
                              {formatMoney(item.apiEquivalentUsd, "USD")}
                            </span>
                          </div>
                        </div>

                        <div className="mt-1 flex items-center justify-between gap-3 text-[10.5px] text-slate-400 tabular-nums">
                          <span>
                            {isZh
                              ? `${item.turns} 轮 · 新发 ${formatCompactTokens(item.freshInputTokens)} · 缓存 ${formatCompactTokens(item.cacheReadTokens)} · 回复 ${formatCompactTokens(item.outputTokens)}`
                              : `${item.turns}t · New ${formatCompactTokens(item.freshInputTokens)} · Cache ${formatCompactTokens(item.cacheReadTokens)} · Out ${formatCompactTokens(item.outputTokens)}`}
                          </span>
                        </div>

                        <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            style={{ width: `${share}%` }}
                            className="h-full rounded-full bg-sky-500/80 transition-all duration-500"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* 5. AUTO-ROLLOVER SETTINGS (Plain Language) */}
          <section className="rounded-2xl border border-slate-200/80 bg-slate-50/50 px-5 py-4 max-md:px-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-slate-900">
                <span>{isZh ? "自动切段档位" : "Auto-Rollover Limit"}</span>
                <span className="text-[11px] font-normal text-slate-400 tabular-nums">
                  {isZh
                    ? `满 ${formatPresetLabel(effectiveLimit)} 柔和切段 · 满 ${formatPresetLabel(Math.ceil(effectiveLimit * 1.5))} 强制切段`
                    : `Soft ${formatPresetLabel(effectiveLimit)} · Hard ${formatPresetLabel(Math.ceil(effectiveLimit * 1.5))}`}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {savedFlash && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                    <Check className="h-3.5 w-3.5" />
                    {isZh ? "已生效" : "Saved"}
                  </span>
                )}
                {(activeOverride !== null || currentMode === "manual") && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleRestoreAuto}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 transition hover:text-slate-900 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {isZh ? "恢复默认" : "Reset"}
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 grid grid-cols-5 gap-1.5">
              {presets.map((limit) => {
                const isSelected = effectiveLimit === limit;
                const isRec = recommendedLimit === limit;
                return (
                  <button
                    key={limit}
                    type="button"
                    disabled={saving}
                    onClick={() => handleSelectLimit(limit)}
                    className={`flex items-center justify-center gap-1 rounded-xl border py-2 text-xs font-medium transition disabled:opacity-60 ${
                      isSelected
                        ? "border-slate-900 bg-slate-900 text-white shadow-xs"
                        : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300"
                    }`}
                  >
                    <span className="tabular-nums">{formatPresetLabel(limit)}</span>
                    {isRec && (
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isSelected ? "bg-emerald-400" : "bg-emerald-500"
                        }`}
                        title={isZh ? "当前模型推荐" : "Recommended for active model"}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 pt-3 text-[12px]">
              <label className="flex cursor-pointer items-center gap-2.5 text-slate-700">
                <span className="font-medium">{isZh ? "切段时自动带摘要" : "Auto Handoff Summary"}</span>
                <button
                  type="button"
                  role="switch"
                  disabled={saving}
                  aria-checked={autoRolloverBaton}
                  onClick={() =>
                    void persistPatch({ autoRolloverBaton: !autoRolloverBaton })
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition disabled:opacity-50 ${
                    autoRolloverBaton ? "bg-emerald-600" : "bg-slate-300"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition ${
                      autoRolloverBaton ? "translate-x-4.5" : "translate-x-1"
                    }`}
                  />
                </button>
              </label>

              <div className="flex items-center gap-2 text-slate-700">
                <span className="font-medium">{isZh ? "顺带保留最近原话" : "Keep Recent Turns"}</span>
                <select
                  value={carryoverTurns}
                  disabled={saving}
                  onChange={(e) =>
                    void persistPatch({ rolloverCarryoverTurns: Number(e.target.value) })
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 outline-none focus:border-slate-400 disabled:opacity-50"
                >
                  <option value={0}>{isZh ? "不保留" : "0 turns"}</option>
                  <option value={1}>{isZh ? "最近 1 轮" : "1 turn"}</option>
                  <option value={2}>{isZh ? "最近 2 轮（推荐）" : "2 turns (Rec)"}</option>
                  <option value={4}>{isZh ? "最近 4 轮" : "4 turns"}</option>
                </select>
              </div>
            </div>
          </section>

          {/* 6. MODEL CALIBRATION FOOTER (Minimalist Status + Black-Box Note + One-Click Calibrate) */}
          <section className="rounded-2xl border border-slate-200/80 bg-slate-50/50 px-5 py-4 max-md:px-3.5">
            <div className="flex items-start justify-between gap-4 max-md:flex-col max-md:items-stretch max-md:gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-slate-900">
                  <span>
                    {isZh
                      ? `当前：${activeModelLabel}${tokenOpt?.model && tokenOpt.model !== activeModelLabel ? ` (${tokenOpt.model})` : ""}`
                      : `Active: ${activeModelLabel}${tokenOpt?.model && tokenOpt.model !== activeModelLabel ? ` (${tokenOpt.model})` : ""}`}
                  </span>
                  <span className="inline-flex items-center rounded-md border border-slate-200/80 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                    {formatPresetLabel(effectiveLimit)} ·{" "}
                    {effectiveSource === "calibrated"
                      ? isZh
                        ? `本机已复测${activeOverride?.updatedAt ? ` · ${formatShortDate(activeOverride.updatedAt.slice(0, 10))}` : ""}`
                        : `Calibrated${activeOverride?.updatedAt ? ` · ${formatShortDate(activeOverride.updatedAt.slice(0, 10))}` : ""}`
                      : effectiveSource === "manual"
                        ? isZh
                          ? "已绑定本模型"
                          : "Pinned for model"
                        : effectiveSource === "builtin"
                          ? isZh
                            ? "内置最优"
                            : "Built-in optimal"
                          : isZh
                            ? "默认策略"
                            : "Default"}
                  </span>
                </div>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-500">
                  {isZh
                    ? "我们重点内置并随版本维护 Antigravity、Claude Code、Codex 三家最优基线。但各家缓存倍率、TTL 与个人工具规模属动态黑盒，无法一套参数通吃所有模型与套餐；你可以随时对当前模型做一次实测校准，结果会自动绑定到该模型（未复测的模型默认走内置最优）。"
                    : "Optimal baselines are built-in and updated for Antigravity, Claude Code, and Codex. Because cache pricing, TTL tiers, and local tool footprints vary dynamically, run a quick calibration anytime—results bind automatically to this model while others stay on built-in defaults."}
                </p>
              </div>

              {onStartCalibration && (
                <div className="flex shrink-0 items-center gap-2 self-center max-md:self-start">
                  <button
                    type="button"
                    disabled={calibrating || saving}
                    onClick={() => void handleStartCalibration()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-[12px] font-medium text-white shadow-xs transition hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Sparkles className={`h-3.5 w-3.5 ${calibrating ? "animate-pulse" : ""}`} />
                    {calibrating
                      ? isZh
                        ? "正在启动…"
                        : "Starting…"
                      : isZh
                        ? "一键复测优化"
                        : "Calibrate Now"}
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Plain-Language Footnote */}
          <p className="pb-2 text-center text-[10.5px] leading-relaxed text-slate-400">
            {isZh
              ? `* 就算你用的是免费额度、包月订阅或本地模型，这里也统一按主流云端 API 公开价折算，方便你直观对比「${activeBenchmark.clientZh} 原本要花多少」和「实际只花多少」。`
              : `* Free tiers, subscriptions, and local models are all converted using public cloud API rates so you can directly compare what ${activeBenchmark.clientEn} would have cost vs what you actually spent.`}
          </p>
        </div>
      </div>
    </div>
  );
});
