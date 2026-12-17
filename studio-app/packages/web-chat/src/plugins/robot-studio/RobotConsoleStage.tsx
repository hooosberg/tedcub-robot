import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Cpu,
  FileText,
  Flame,
  Layers,
  Menu,
  Radar,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Thermometer,
  Trash2,
  Wind,
  Zap,
} from "lucide-react";
import {
  ROBOT_STUDIO_PROXY,
  type FaultLayerId,
  type RobotTelemetryData,
  type RunLogEntry,
  type RunLogsPayload,
  type SopPayload,
} from "./types";

interface RobotConsoleStageProps {
  onToggleMobileSidebar?: () => void;
  onOpenStagePane?: () => void;
}

type ConsoleTab = "runs" | "sensors" | "sop";

const FAULT_LAYER_META: Record<
  FaultLayerId,
  { label: string; short: string; tone: string; desc: string }
> = {
  control_software: {
    label: "控制软件层",
    short: "软件/协议",
    tone: "bg-indigo-50 text-indigo-700 border-indigo-200",
    desc: "聊天控制台、工具 Schema 参数契约与熔断预算",
  },
  edge_runtime: {
    label: "机载插件层",
    short: "机载/小脑",
    tone: "bg-sky-50 text-sky-700 border-sky-200",
    desc: "observation_id 因果锁步、小脑轨迹规划与控制租约",
  },
  robot_hardware: {
    label: "本体与传感层",
    short: "本体/传感",
    tone: "bg-amber-50 text-amber-800 border-amber-200",
    desc: "底盘碰撞堵转、关节限位、抓持打滑与低电量告警",
  },
  world_scene: {
    label: "外部世界舞台层",
    short: "物理/场景",
    tone: "bg-rose-50 text-rose-700 border-rose-200",
    desc: "MuJoCo 求解器数值发散或场景几何/物理异常",
  },
};

function formatTime(ts: number): string {
  try {
    const d = new Date(ts > 1e12 ? ts : ts * 1000);
    return d.toLocaleTimeString("zh-CN", { hour12: false });
  } catch {
    return "-";
  }
}

export function RobotConsoleStage({
  onToggleMobileSidebar,
  onOpenStagePane,
}: RobotConsoleStageProps) {
  const [activeTab, setActiveTab] = useState<ConsoleTab>("runs");
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [telemetry, setTelemetry] = useState<RobotTelemetryData | null>(null);
  const [runLogs, setRunLogs] = useState<RunLogsPayload | null>(null);
  const [sopData, setSopData] = useState<SopPayload | null>(null);
  const [recordingsCount, setRecordingsCount] = useState(0);
  const [layerFilter, setLayerFilter] = useState<FaultLayerId | "all" | "errors">("all");
  const [selectedLog, setSelectedLog] = useState<RunLogEntry | null>(null);
  const [trailSymbol, setTrailSymbol] = useState("!");
  const [trailNote, setTrailNote] = useState("");
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${ROBOT_STUDIO_PROXY}/api/diagnostics/runs?limit=120`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.ok) {
        setConnected(true);
        if (json.telemetry) setTelemetry(json.telemetry);
        if (json.runs) setRunLogs(json.runs);
        if (json.sop) setSopData(json.sop);
        if (typeof json.recordings_count === "number") setRecordingsCount(json.recordings_count);
      }
    } catch {
      setConnected(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void fetchAll();
    }, 2500);
    return () => window.clearInterval(id);
  }, [autoRefresh, fetchAll]);

  const handleClearLogs = async () => {
    try {
      const res = await fetch(`${ROBOT_STUDIO_PROXY}/api/diagnostics/clear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSelectedLog(null);
      setToast({ ok: true, text: "已清空本次运行日志" });
      await fetchAll();
    } catch (err) {
      setToast({ ok: false, text: (err as Error).message });
    }
  };

  const handleAddTrail = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = trailNote.trim();
    if (!note) return;
    try {
      const res = await fetch(`${ROBOT_STUDIO_PROXY}/api/sop/trails`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: trailSymbol,
          scope: telemetry?.robot_id || "global",
          note,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTrailNote("");
      setToast({ ok: true, text: "已写入仓内隔离 trails.log" });
      await fetchAll();
    } catch (err) {
      setToast({ ok: false, text: (err as Error).message });
    }
  };

  const filteredLogs = useMemo(() => {
    const items = runLogs?.logs ?? [];
    if (layerFilter === "all") return items;
    if (layerFilter === "errors") return items.filter((l) => !l.ok);
    return items.filter((l) => l.fault_layer === layerFilter);
  }, [runLogs, layerFilter]);

  const totalCalls = runLogs?.total_calls ?? 0;
  const errorCalls = runLogs?.error_calls ?? 0;
  const successRate =
    totalCalls > 0 ? Math.round(((totalCalls - errorCalls) / totalCalls) * 100) : 100;
  const battery = telemetry?.sensors?.battery;
  const imu = telemetry?.sensors?.imu_shock;
  const thermal = telemetry?.sensors?.thermal;
  const olfactory = telemetry?.sensors?.olfactory;
  const tactile = telemetry?.tactile;
  const jointEntries = useMemo(() => {
    if (!telemetry?.joints || typeof telemetry.joints !== "object") return [];
    return Object.entries(telemetry.joints);
  }, [telemetry?.joints]);

  return (
    <div className="flex h-full flex-col bg-slate-50/70 text-slate-800">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-5 py-3.5">
        <div className="flex items-center gap-3">
          {onToggleMobileSidebar && (
            <button
              type="button"
              onClick={onToggleMobileSidebar}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 md:hidden"
              aria-label="打开侧边栏"
            >
              <Menu className="h-5 w-5" />
            </button>
          )}
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-sky-400 shadow-xs">
            <Terminal className="h-4.5 w-4.5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[15px] font-semibold tracking-tight text-slate-900">
                Tedcub 机器人运行调试控制台
              </h1>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  connected
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-amber-50 text-amber-700"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    connected ? "bg-emerald-500" : "bg-amber-400"
                  }`}
                />
                {connected ? "引擎在线" : "等待仿真后端"}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              当前机型：<span className="font-mono text-slate-700">{telemetry?.robot_id ?? "-"}</span>
              {" · "}场景：<span className="font-mono text-slate-700">{telemetry?.scene_id ?? "-"}</span>
              {" · "}obs <span className="font-mono text-slate-700">{telemetry?.observation_id ?? "-"}</span>
              {" · "}回放帧 <span className="font-mono text-slate-700">{recordingsCount}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {onOpenStagePane && (
            <button
              type="button"
              onClick={onOpenStagePane}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Radar className="h-3.5 w-3.5 text-sky-600" />
              打开右侧仿真舞台
            </button>
          )}
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="rounded accent-sky-600"
            />
            自动刷新
          </label>
          <button
            type="button"
            onClick={() => void fetchAll()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
          <button
            type="button"
            onClick={() => void handleClearLogs()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
          >
            <Trash2 className="h-3.5 w-3.5" />
            清空流水
          </button>
        </div>
      </header>

      {/* Sub-navigation + Toast */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-5 py-2">
        <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
          <button
            type="button"
            onClick={() => setActiveTab("runs")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
              activeTab === "runs"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            运行流水与四层排错 ({totalCalls})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("sensors")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
              activeTab === "sensors"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            模块化传感与本体遥测
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("sop")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
              activeTab === "sop"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            SOP 长期记忆与避坑账本
          </button>
        </div>

        {toast && (
          <div
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${
              toast.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
            }`}
          >
            {toast.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
            {toast.text}
          </div>
        )}
      </div>

      {/* Main Scroll Area */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {!connected ? (
          <div className="mx-auto mt-10 flex max-w-md flex-col items-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
            <Cpu className="h-10 w-10 text-slate-400" />
            <div className="text-sm font-semibold text-slate-800">仿真后端未连接</div>
            <p className="text-xs leading-relaxed text-slate-500">
              未能连上本地 MuJoCo 后端（<code>127.0.0.1:8790</code>）。请先通过「启动机器人聊天台.command」启动服务后点击刷新。
            </p>
            <button
              type="button"
              onClick={() => void fetchAll()}
              className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
            >
              重新探测连接
            </button>
          </div>
        ) : (
          <div className="mx-auto max-w-6xl space-y-4">
            {/* Top 4 KPI Summary Cards */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>调用总次数 / 成功率</span>
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-semibold text-slate-900">{totalCalls}</span>
                  <span
                    className={`text-xs font-medium ${
                      successRate >= 90 ? "text-emerald-600" : successRate >= 70 ? "text-amber-600" : "text-rose-600"
                    }`}
                  >
                    {successRate}% 通过 ({errorCalls} 报错)
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  动作预算：{telemetry?.actions_used ?? 0} / {telemetry?.max_actions ?? 60}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>机载电源与续航</span>
                  <BatteryCharging className="h-4 w-4 text-emerald-500" />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-semibold text-slate-900">
                    {battery?.percent !== undefined ? `${battery.percent.toFixed(1)}%` : "-"}
                  </span>
                  <span className="font-mono text-xs text-slate-500">
                    {battery?.voltage_v !== undefined ? `${battery.voltage_v.toFixed(2)}V` : ""}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  瞬时功耗 {battery?.power_draw_w?.toFixed(1) ?? "-"}W · 剩余 {battery?.remaining_wh?.toFixed(2) ?? "-"}Wh
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>IMU 震动与碰撞监测</span>
                  <Zap
                    className={`h-4 w-4 ${
                      (imu?.chassis_hit_count ?? 0) > 0 ? "text-amber-500" : "text-slate-400"
                    }`}
                  />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-semibold text-slate-900">
                    {imu?.peak_g !== undefined ? `${imu.peak_g.toFixed(2)}g` : "0.00g"}
                  </span>
                  <span className="text-xs text-slate-500">
                    底盘撞击 {imu?.chassis_hit_count ?? 0} 次
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  实时冲击 {imu?.current_g?.toFixed(2) ?? "0.00"}g · 物理稳定 {telemetry?.stable ? "正常" : "异常"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>环境传感（温/气味）</span>
                  <Thermometer className="h-4 w-4 text-sky-500" />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-semibold text-slate-900">
                    {thermal?.ambient_c !== undefined ? `${thermal.ambient_c.toFixed(1)}°C` : "-"}
                  </span>
                  <span className="font-mono text-xs text-slate-500">
                    电机 {thermal?.motor_c?.toFixed(1) ?? "-"}°C
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  VOC 气味 {olfactory?.voc_ppm?.toFixed(1) ?? "-"} ppm · 气味源 {olfactory?.detected_odors?.length ?? 0}
                </div>
              </div>
            </div>

            {activeTab === "runs" && (
              <div className="space-y-4">
                {/* 4-Layer Fault Attribution Filter Strip */}
                <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-xs font-semibold text-slate-800">
                        四层故障边界归因筛选（快速定位是场景、机体、机载插件还是软件层的问题）
                      </h2>
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setLayerFilter("all")}
                        className={`rounded-full border px-2.5 py-0.5 font-medium transition ${
                          layerFilter === "all"
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        全部 ({totalCalls})
                      </button>
                      <button
                        type="button"
                        onClick={() => setLayerFilter("errors")}
                        className={`rounded-full border px-2.5 py-0.5 font-medium transition ${
                          layerFilter === "errors"
                            ? "border-rose-600 bg-rose-600 text-white"
                            : "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                        }`}
                      >
                        仅报错 ({errorCalls})
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {(Object.keys(FAULT_LAYER_META) as FaultLayerId[]).map((layerId) => {
                      const meta = FAULT_LAYER_META[layerId];
                      const count = runLogs?.fault_by_layer?.[layerId] ?? 0;
                      const active = layerFilter === layerId;
                      return (
                        <button
                          key={layerId}
                          type="button"
                          onClick={() => setLayerFilter(active ? "all" : layerId)}
                          className={`rounded-lg border p-2.5 text-left transition ${
                            active
                              ? "border-sky-500 bg-sky-50/70 ring-1 ring-sky-500/30"
                              : "border-slate-200/80 bg-slate-50/60 hover:border-slate-300"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.tone}`}>
                              {meta.label}
                            </span>
                            <span
                              className={`font-mono text-sm font-semibold ${
                                count > 0 ? "text-rose-600" : "text-slate-400"
                              }`}
                            >
                              {count}
                            </span>
                          </div>
                          <div className="mt-1.5 text-[11px] leading-snug text-slate-500">{meta.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Run Trace Table + Detail Inspector */}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-2xs lg:col-span-2">
                    <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-xs font-semibold text-slate-700">
                      <span>工具调用与数据流明细（最新在上）</span>
                      <span className="font-mono text-[11px] font-normal text-slate-400">
                        显示 {filteredLogs.length} 条
                      </span>
                    </div>
                    <div className="max-h-[460px] divide-y divide-slate-100 overflow-y-auto">
                      {filteredLogs.length === 0 ? (
                        <div className="py-12 text-center text-xs text-slate-400">
                          暂无匹配的工具执行记录，去左侧聊天或右侧仿真台运行一次任务即可实时捕获。
                        </div>
                      ) : (
                        filteredLogs.map((entry) => {
                          const isSelected = selectedLog?.id === entry.id;
                          const layerMeta = entry.fault_layer ? FAULT_LAYER_META[entry.fault_layer] : null;
                          return (
                            <button
                              key={entry.id}
                              type="button"
                              onClick={() => setSelectedLog(entry)}
                              className={`flex w-full items-start gap-2.5 px-4 py-2.5 text-left text-xs transition ${
                                isSelected ? "bg-sky-50/70" : "hover:bg-slate-50"
                              }`}
                            >
                              <span className="mt-0.5 shrink-0">
                                {entry.ok ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <ShieldAlert className="h-3.5 w-3.5 text-rose-500" />
                                )}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono font-semibold text-slate-800">{entry.tool}</span>
                                  {layerMeta && (
                                    <span className={`rounded border px-1.5 py-0.2 text-[10px] font-medium ${layerMeta.tone}`}>
                                      {layerMeta.short}
                                    </span>
                                  )}
                                  {entry.error && (
                                    <span className="rounded bg-rose-50 px-1.5 py-0.2 font-mono text-[10px] text-rose-700">
                                      {entry.error}
                                    </span>
                                  )}
                                  <span className="ml-auto font-mono text-[10px] text-slate-400">
                                    {typeof entry.sim_time_s === "number" ? `t=${entry.sim_time_s.toFixed(1)}s · ` : ""}{entry.duration_ms.toFixed(1)}ms · {formatTime(entry.ts)}
                                  </span>
                                </div>
                                <div className="mt-0.5 truncate text-[11px] text-slate-500">
                                  {entry.summary || JSON.stringify(entry.args)}
                                </div>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Detail Drawer */}
                  <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                    <div className="mb-2.5 text-xs font-semibold text-slate-700">单步数据流详情</div>
                    {selectedLog ? (
                      <div className="space-y-3 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-slate-900">{selectedLog.tool}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              selectedLog.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                            }`}
                          >
                            {selectedLog.ok ? "OK" : selectedLog.error || "FAIL"}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-50 p-2 font-mono text-[11px] text-slate-600">
                          <div>机型：{selectedLog.robot_id}</div>
                          <div>场景：{selectedLog.scene_id}</div>
                          <div>耗时：{selectedLog.duration_ms.toFixed(1)}ms</div>
                          <div>仿真时间：{typeof selectedLog.sim_time_s === "number" ? `${selectedLog.sim_time_s.toFixed(2)}s` : "-"}</div>
                          <div>调用方：{selectedLog.owner_id}</div>
                          <div className="col-span-2 truncate">obs：{selectedLog.observation_id || "-"}</div>
                        </div>
                        {selectedLog.fault_layer_label && (
                          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-[11px] text-amber-900">
                            <div className="font-semibold">故障归因：{selectedLog.fault_layer_label}</div>
                            <div className="mt-1">{selectedLog.summary}</div>
                          </div>
                        )}
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-slate-500">输入参数 (Args)</div>
                          <pre className="max-h-40 overflow-auto rounded-lg bg-slate-900 p-2.5 font-mono text-[11px] text-slate-100">
                            {JSON.stringify(selectedLog.args, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-slate-500">输出摘要</div>
                          <div className="rounded-lg bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-700">
                            {selectedLog.summary || "-"}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="py-12 text-center text-xs text-slate-400">
                        点击左侧任意一条工具调用记录，查看完整入参、输出摘要与四层归因。
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {activeTab === "sensors" && (
              <div className="space-y-4">
                {/* Dehydrated Capsule */}
                {telemetry?.capsule && (
                  <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                    <div className="mb-1.5 text-xs font-semibold text-slate-700">
                      细胞膜脱水感知胶囊（AI 实际拿到的纯机载黑盒输入，无作弊世界真值）
                    </div>
                    <pre className="whitespace-pre-wrap break-words rounded-lg bg-slate-900 p-3 font-mono text-[11px] leading-relaxed text-emerald-300">
                      {telemetry.capsule}
                    </pre>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* Tactile + End Effector + Wrist Rangefinder */}
                  <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                    <div className="mb-3 flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-800">末端姿态、双指触觉与腕部测距</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        夹爪 {telemetry?.gripper_opening_m !== undefined ? `${(telemetry.gripper_opening_m * 1000).toFixed(1)}mm` : "-"}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-lg bg-slate-50 p-2.5">
                        <div className="text-[11px] text-slate-400">末端位置 (m)</div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-800">
                          {Array.isArray(telemetry?.ee_position_m)
                            ? telemetry.ee_position_m.map((v) => Number(v).toFixed(3)).join(", ")
                            : "-"}
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-50 p-2.5">
                        <div className="text-[11px] text-slate-400">底盘里程计 (x, y, yaw)</div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-800">
                          {telemetry?.base_pose
                            ? `${Number(telemetry.base_pose.x ?? 0).toFixed(2)}, ${Number(telemetry.base_pose.y ?? 0).toFixed(2)}, ${((Number(telemetry.base_pose.yaw ?? 0) * 180) / Math.PI).toFixed(1)}°`
                            : "固定底座"}
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-50 p-2.5">
                        <div className="text-[11px] text-slate-400">双指触觉力 (N)</div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-800">
                          左 {Number(tactile?.left_pad?.force_N ?? 0).toFixed(2)}N · 右{" "}
                          {Number(tactile?.right_pad?.force_N ?? 0).toFixed(2)}N
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          双指夹持：{tactile?.bilateral_held || "无"}
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-50 p-2.5">
                        <div className="text-[11px] text-slate-400">腕部激光测距</div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-800">
                          {telemetry?.wrist_rangefinder?.distance_m != null
                            ? `${Number(telemetry.wrist_rangefinder.distance_m).toFixed(3)} m`
                            : "无回波"}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          命中：{telemetry?.wrist_rangefinder?.hit_geom || "-"} ({telemetry?.wrist_rangefinder?.surface_type || "-"})
                        </div>
                      </div>
                    </div>
                    {(tactile?.chassis_contacts?.length || tactile?.arm_obstacle_contacts?.length) ? (
                      <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                        碰撞接触：底盘 [{(tactile?.chassis_contacts ?? []).join(", ") || "无"}] ({Number(tactile?.chassis_impact_N ?? 0).toFixed(1)}N) ·
                        连杆 [{(tactile?.arm_obstacle_contacts ?? []).join(", ") || "无"}]
                      </div>
                    ) : null}
                  </div>

                  {/* Modular Environmental & Shock Sensors */}
                  <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                    <div className="mb-3 flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-800">
                        拓展传感套件（IMU 冲击 / 温控 / 气味 / 跌落监测）
                      </span>
                      <span className="text-[11px] text-slate-400">
                        已挂接 {telemetry?.sensors?.enabled?.length ?? 0} 路
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-lg bg-slate-50 p-2.5">
                        <div className="flex items-center gap-1 text-[11px] text-slate-400">
                          <Flame className="h-3 w-3 text-orange-500" />
                          温度探针 & 电机温升
                        </div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-800">
                          探针 {thermal?.probe_c?.toFixed(1) ?? "-"}°C · 电机 {thermal?.motor_c?.toFixed(1) ?? "-"}°C
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          环境 {thermal?.ambient_c?.toFixed(1) ?? "-"}°C · {thermal?.overheat_alert ? "过热告警" : "正常"}
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-50 p-2.5">
                        <div className="flex items-center gap-1 text-[11px] text-slate-400">
                          <Wind className="h-3 w-3 text-teal-500" />
                          嗅觉 / VOC 气体传感
                        </div>
                        <div className="mt-0.5 font-mono font-semibold text-slate-800">
                          VOC {olfactory?.voc_ppm?.toFixed(1) ?? "-"} ppm
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {olfactory?.gas_alert ? "气体超标告警" : "空气正常"}
                        </div>
                      </div>
                    </div>

                    <div className="mt-3">
                      <div className="mb-1 text-[11px] font-medium text-slate-500">近期物理撞击 / 物体跌落震动记录</div>
                      {(imu?.recent_impacts?.length || imu?.recent_object_drops?.length) ? (
                        <div className="max-h-28 space-y-1 overflow-y-auto font-mono text-[11px]">
                          {(imu?.recent_impacts ?? []).map((imp, idx) => (
                            <div key={`imp-${idx}`} className="rounded bg-amber-50 px-2 py-1 text-amber-900">
                              [撞击 t={Number(imp.sim_time_s ?? 0).toFixed(2)}s] {imp.part} → {imp.target} ({Number(imp.shock_g ?? 0).toFixed(2)}g / {Number(imp.force_N ?? 0).toFixed(0)}N)
                            </div>
                          ))}
                          {(imu?.recent_object_drops ?? []).map((drop, idx) => (
                            <div key={`drop-${idx}`} className="rounded bg-sky-50 px-2 py-1 text-sky-900">
                              [落地震动 t={Number(drop.sim_time_s ?? 0).toFixed(2)}s] {drop.object_ref || drop.object || "object"} 冲击 {Number(drop.impact_g ?? drop.impact_vel_m_s ?? 0).toFixed(2)}g
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-400">
                          本轮尚未检测到异常撞击或物体跌落震动。
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Onboard 9-Sector LiDAR (for mobile robots) */}
                {Array.isArray(telemetry?.onboard_lidar) && telemetry.onboard_lidar.length > 0 && (
                  <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-800">
                        机载 9 扇区激光雷达（-60° 右 → 0° 正前 → +60° 左，无自遮挡真射线）
                      </span>
                      <span className="text-[11px] text-slate-400">红 &lt; 0.35m · 橙 &lt; 0.65m · 绿 安全</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-9">
                      {telemetry.onboard_lidar.map((sec) => {
                        const d = sec.distance_m;
                        const tone =
                          d == null
                            ? "border-emerald-200 bg-emerald-50/50 text-emerald-700"
                            : d < 0.35
                              ? "border-rose-300 bg-rose-50 text-rose-700"
                              : d < 0.65
                                ? "border-amber-300 bg-amber-50 text-amber-800"
                                : "border-emerald-200 bg-emerald-50/60 text-emerald-700";
                        return (
                          <div key={sec.bearing_deg} className={`rounded-lg border p-2 text-center font-mono ${tone}`}>
                            <div className="text-[10px] opacity-75">
                              {sec.bearing_deg > 0 ? `+${sec.bearing_deg}°` : `${sec.bearing_deg}°`}
                            </div>
                            <div className="mt-0.5 text-xs font-bold">
                              {d == null ? "∞" : `${d.toFixed(2)}m`}
                            </div>
                            <div className="mt-0.5 truncate text-[10px] opacity-80" title={sec.hit || sec.type}>
                              {sec.hit || sec.type}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Articulated Joints */}
                {jointEntries.length > 0 && (
                  <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                    <div className="mb-2.5 text-xs font-semibold text-slate-800">
                      真实物理关节读数（MuJoCo qpos / qvel）
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {jointEntries.map(([jname, reading]) => {
                        const pos = Number(reading?.pos ?? 0);
                        const vel = Number(reading?.vel ?? 0);
                        const lim = telemetry?.joint_limits?.[jname] ?? [-3.14, 3.14];
                        const pct = Math.max(0, Math.min(100, ((pos - lim[0]) / Math.max(0.001, lim[1] - lim[0])) * 100));
                        return (
                          <div key={jname} className="rounded-lg bg-slate-50 p-2.5">
                            <div className="flex items-center justify-between font-mono text-[11px]">
                              <span className="font-semibold text-slate-700">{jname}</span>
                              <span className="text-slate-500">
                                {pos.toFixed(3)} rad · {vel.toFixed(2)}/s
                              </span>
                            </div>
                            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                              <div className="h-full rounded-full bg-sky-500" style={{ width: `${pct}%` }} />
                            </div>
                            <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-400">
                              <span>{lim[0]}</span>
                              <span>{lim[1]}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === "sop" && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800">
                      仓内隔离避坑账本 (sop/trails.log)
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {sopData?.trails?.length ?? 0} 条记录
                    </span>
                  </div>
                  <form onSubmit={handleAddTrail} className="mb-3 flex gap-1.5">
                    <select
                      value={trailSymbol}
                      onChange={(e) => setTrailSymbol(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
                    >
                      <option value="!">[!] 前提/注意</option>
                      <option value="+">[+] 验证可行</option>
                      <option value="-">[-] 摩擦降级</option>
                      <option value="~">[~] 冷却中</option>
                      <option value="x">[x] 硬禁止</option>
                    </select>
                    <input
                      value={trailNote}
                      onChange={(e) => setTrailNote(e.target.value)}
                      placeholder="沉淀一条实盘物理或控制避坑经验…"
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-sky-400 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      写入
                    </button>
                  </form>
                  <div className="max-h-96 space-y-1.5 overflow-y-auto font-mono text-[11px]">
                    {sopData?.trails?.length ? (
                      sopData.trails.map((tr, idx) => (
                        <div key={idx} className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-slate-700">
                          {tr.raw || `[${tr.symbol || "!"}] ${tr.scope || ""} ${tr.note || ""}`}
                        </div>
                      ))
                    ) : (
                      <div className="py-8 text-center text-slate-400">暂无避坑记录</div>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
                  <div className="mb-2.5 text-xs font-semibold text-slate-800">
                    稀疏激活机体规范 ({sopData?.robot_id || telemetry?.robot_id || "-"}.sop.md)
                  </div>
                  <pre className="max-h-[440px] overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700">
                    {sopData?.sop_markdown || "暂无内容"}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
