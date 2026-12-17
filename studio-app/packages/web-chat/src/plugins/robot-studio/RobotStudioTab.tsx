import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BatteryCharging,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eye,
  EyeOff,
  Navigation,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { useAppPreferences } from "../../preferences";
import {
  ROBOT_STUDIO_PROXY,
  type NoiseProfileCatalogItem,
  type RecordingFrameMeta,
  type RobotCatalogItem,
  type RobotTelemetryData,
  type SceneCatalogItem,
} from "./types";

interface RobotStudioTabProps {
  isVisible: boolean;
  onOpenConsole?: () => void;
}

export function RobotStudioTab({ isVisible }: RobotStudioTabProps) {
  const { language } = useAppPreferences();
  const isEn = language === "en";

  const [telemetry, setTelemetry] = useState<RobotTelemetryData | null>(null);
  const [robots, setRobots] = useState<RobotCatalogItem[]>([]);
  const [scenes, setScenes] = useState<SceneCatalogItem[]>([]);
  const [noiseProfiles, setNoiseProfiles] = useState<NoiseProfileCatalogItem[]>([]);
  const [connected, setConnected] = useState(false);
  const [supervisorManaged, setSupervisorManaged] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionToast, setActionToast] = useState<{ ok: boolean; text: string } | null>(null);

  // Real-time replay player state
  const [recordings, setRecordings] = useState<RecordingFrameMeta[]>([]);
  const [replayIndex, setReplayIndex] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);

  const angleRef = useRef({ azimuth: 128, elevation: -30, distance: 1.35 });
  const dragRef = useRef<{ active: boolean; x: number; y: number; az: number; el: number }>({
    active: false,
    x: 0,
    y: 0,
    az: 128,
    el: -30,
  });
  const angleTimerRef = useRef<number | null>(null);

  const showToast = useCallback((ok: boolean, text: string) => {
    setActionToast({ ok, text });
  }, []);

  const fetchCatalog = useCallback(async () => {
    try {
      const res = await fetch(`${ROBOT_STUDIO_PROXY}/api/catalog`, { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json.robots)) setRobots(json.robots);
      if (Array.isArray(json.scenes)) setScenes(json.scenes);
      if (Array.isArray(json.noise_profiles)) setNoiseProfiles(json.noise_profiles);
    } catch {
      // ignore
    }
  }, []);

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch(`${ROBOT_STUDIO_PROXY}/api/state`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.telemetry) {
        setTelemetry(json.telemetry);
        if (json.telemetry.camera_angle) {
          angleRef.current = { ...json.telemetry.camera_angle };
        }
        setConnected(true);
      }
    } catch {
      setConnected(false);
    }
  }, []);

  const fetchRecordings = useCallback(async () => {
    try {
      const res = await fetch(`${ROBOT_STUDIO_PROXY}/api/recordings`, { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json.frames)) {
        setRecordings(json.frames);
      }
    } catch {
      // ignore
    }
  }, []);

  // Initial load + SSE live stream
  useEffect(() => {
    if (!isVisible) return;
    void fetchCatalog();
    void fetchState();
    void fetchRecordings();
    fetch("/api/plugins/robot-studio/supervisor", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (res?.supervisorManaged) setSupervisorManaged(true);
      })
      .catch(() => {});

    let closed = false;
    let es: EventSource | null = null;
    try {
      es = new EventSource(`${ROBOT_STUDIO_PROXY}/api/events`);
      es.onopen = () => {
        if (!closed) setConnected(true);
      };
      es.onerror = () => {
        if (!closed) setConnected(false);
      };
      es.addEventListener("hello", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          if (data.telemetry) {
            setTelemetry(data.telemetry);
            if (data.telemetry.camera_angle) angleRef.current = { ...data.telemetry.camera_angle };
            setConnected(true);
          }
        } catch {
          // ignore
        }
      });
      es.addEventListener("telemetry_frame", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          if (data.telemetry) {
            setTelemetry(data.telemetry);
            setConnected(true);
          }
        } catch {
          // ignore
        }
      });
      es.addEventListener("andon_update", () => {
        void fetchState();
      });
    } catch {
      // fallback polling handles it
    }

    const pollTimer = window.setInterval(() => {
      if (!closed) void fetchRecordings();
    }, 2500);

    return () => {
      closed = true;
      window.clearInterval(pollTimer);
      es?.close();
    };
  }, [isVisible, fetchCatalog, fetchState, fetchRecordings]);

  // Auto-playback timer for recorded frames
  useEffect(() => {
    if (!isPlaying) return;
    if (recordings.length <= 1) {
      setIsPlaying(false);
      return;
    }
    const intervalMs = Math.max(80, Math.round(220 / playbackSpeed));
    const timer = window.setInterval(() => {
      setReplayIndex((prev) => {
        const cur = prev === null ? 0 : prev;
        if (cur >= recordings.length - 1) {
          setIsPlaying(false);
          return recordings.length - 1;
        }
        return cur + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, playbackSpeed, recordings.length]);

  const postProxy = useCallback(async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`${ROBOT_STUDIO_PROXY}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (json.telemetry) {
      setTelemetry(json.telemetry);
      if (json.telemetry.camera_angle) angleRef.current = { ...json.telemetry.camera_angle };
    }
    return json;
  }, []);

  const handleSwitchEnvironment = useCallback(
    async (nextRobotId: string, nextSceneId?: string, nextNoiseProfile?: string) => {
      setBusyAction("switch_env");
      setIsPlaying(false);
      setReplayIndex(null);
      try {
        const robotMeta = robots.find((r) => r.id === nextRobotId);
        const resolvedScene = nextSceneId || robotMeta?.default_scene || undefined;
        const resolvedNoise = nextNoiseProfile || telemetry?.noise_profile || "clean";
        await postProxy("/api/env/switch", {
          robot_id: nextRobotId,
          scene_id: resolvedScene,
          noise_profile: resolvedNoise,
        });
        await fetchRecordings();
        const rTitle = robotMeta?.title || nextRobotId;
        const sTitle = scenes.find((s) => s.id === resolvedScene)?.title || resolvedScene || "";
        const nTag = resolvedNoise !== "clean" ? ` [${resolvedNoise}]` : "";
        showToast(true, `已切换：${rTitle}${sTitle ? ` · ${sTitle}` : ""}${nTag}`);
      } catch (err) {
        showToast(false, (err as Error).message);
      } finally {
        setBusyAction(null);
      }
    },
    [robots, scenes, telemetry?.noise_profile, postProxy, fetchRecordings, showToast],
  );

  const handleResetScene = useCallback(async () => {
    setBusyAction("reset_scene");
    setIsPlaying(false);
    setReplayIndex(null);
    try {
      await postProxy("/api/env/reset_scene", {});
      await fetchRecordings();
      showToast(true, isEn ? "Scene reset" : "物理场景已重置");
    } catch (err) {
      showToast(false, (err as Error).message);
    } finally {
      setBusyAction(null);
    }
  }, [postProxy, fetchRecordings, showToast, isEn]);

  const handleRestartSim = useCallback(async () => {
    setBusyAction("restart_sim");
    try {
      const res = await fetch("/api/plugins/robot-studio/supervisor/restart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "sim" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      await fetchCatalog();
      await fetchState();
      await fetchRecordings();
      showToast(true, isEn ? "MuJoCo sim restarted" : "MuJoCo 仿真引擎已平滑重启");
    } catch (err) {
      showToast(false, (err as Error).message);
    } finally {
      setBusyAction(null);
    }
  }, [fetchCatalog, fetchState, fetchRecordings, showToast, isEn]);

  const handleResolveAndon = useCallback(
    async (actionId: string) => {
      setBusyAction(`andon:${actionId}`);
      try {
        await postProxy("/api/andon/resolve", { action_id: actionId });
        showToast(true, isEn ? "Andon resolved" : "安灯停线已处理");
      } catch (err) {
        showToast(false, (err as Error).message);
      } finally {
        setBusyAction(null);
      }
    },
    [postProxy, showToast, isEn],
  );

  // Unified single-source-of-truth tool caller (always uses `observation_id`)
  const runQuickTool = useCallback(
    async (label: string, tool: string, args: Record<string, unknown> = {}) => {
      setBusyAction(label);
      setIsPlaying(false);
      setReplayIndex(null);
      try {
        const latest = await fetch(`${ROBOT_STUDIO_PROXY}/api/state`, { cache: "no-store" }).then((r) =>
          r.json(),
        );
        const obsId = latest?.telemetry?.observation_id;
        const payloadArgs: Record<string, unknown> = { ...args };
        if (
          obsId &&
          tool !== "robot_observe" &&
          tool !== "skill_verify_task" &&
          tool !== "robot_reset" &&
          tool !== "robot_capabilities"
        ) {
          payloadArgs.observation_id = String(obsId);
        }
        const res = await postProxy("/api/robot/tool", {
          tool,
          args: payloadArgs,
          owner_id: "human_ui",
        });
        await fetchRecordings();
        const ok = res?.ok !== false && res?.passed !== false;
        const detail =
          typeof res?.message === "string"
            ? res.message
            : typeof res?.summary === "string"
              ? res.summary
              : typeof res?.error === "string"
                ? `${res.error}${res.fault_layer_label ? ` (${res.fault_layer_label})` : ""}`
                : ok
                  ? `${label} 完成`
                  : `${label} 未通过`;
        showToast(ok, detail);
      } catch (err) {
        showToast(false, (err as Error).message);
      } finally {
        setBusyAction(null);
      }
    },
    [postProxy, fetchRecordings, showToast],
  );

  const scheduleCameraUpdate = useCallback((az: number, el: number, dist: number, annotate?: boolean) => {
    angleRef.current = { azimuth: az, elevation: el, distance: dist };
    if (angleTimerRef.current) window.clearTimeout(angleTimerRef.current);
    angleTimerRef.current = window.setTimeout(() => {
      void fetch(`${ROBOT_STUDIO_PROXY}/api/camera/angle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ azimuth: az, elevation: el, distance: dist, annotate }),
      }).catch(() => {});
    }, 35);
  }, []);

  const onOverviewPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (replayIndex !== null) return;
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      x: e.clientX,
      y: e.clientY,
      az: angleRef.current.azimuth,
      el: angleRef.current.elevation,
    };
  };

  const onOverviewPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    const nextAz = Math.max(-180, Math.min(180, dragRef.current.az - dx * 0.45));
    const nextEl = Math.max(-85, Math.min(-8, dragRef.current.el - dy * 0.35));
    scheduleCameraUpdate(nextAz, nextEl, angleRef.current.distance);
  };

  const onOverviewPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    try {
      (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const onOverviewWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (replayIndex !== null) return;
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.08 : 0.92;
    const nextDist = Math.max(0.6, Math.min(6.0, angleRef.current.distance * factor));
    scheduleCameraUpdate(angleRef.current.azimuth, angleRef.current.elevation, nextDist);
  };

  const toggleAnnotate = () => {
    const next = !(telemetry?.annotate_onboard ?? true);
    scheduleCameraUpdate(angleRef.current.azimuth, angleRef.current.elevation, angleRef.current.distance, next);
  };

  const handleTogglePlay = () => {
    if (recordings.length <= 1) return;
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (replayIndex === null || replayIndex >= recordings.length - 1) {
      setReplayIndex(0);
    }
    setIsPlaying(true);
  };

  const seq = telemetry?.frame_seq ?? 0;
  const robotId = telemetry?.robot_id || "so101_arm";
  const sceneId = telemetry?.scene_id || "workbench";
  const noiseProfile = telemetry?.noise_profile || "clean";
  const isRover = robotId !== "so101_arm";
  const batteryPct = telemetry?.sensors?.battery?.percent;
  const shockCount = telemetry?.sensors?.imu_shock?.chassis_hit_count ?? 0;
  const activeFrame = replayIndex !== null ? recordings[replayIndex] : null;

  const overviewSrc = activeFrame
    ? `${ROBOT_STUDIO_PROXY}/api/recordings/${activeFrame.id}.png`
    : `${ROBOT_STUDIO_PROXY}/api/camera/overview.png?s=${seq}`;

  return (
    <div className="flex h-full flex-col bg-transparent text-slate-800 dark:text-slate-100">
      {/* Row 1: Responsive Grid Environment Switcher (Zero Overlap at Any Width) */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.72fr)] items-center gap-1.5 border-b border-slate-200/70 px-3 py-2 dark:border-slate-700/60">
        <span
          className={`inline-flex h-2 w-2 shrink-0 rounded-full ${
            connected ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]" : "bg-amber-400"
          }`}
          title={connected ? "独立物理仿真舞台在线" : "正在连接仿真舞台"}
        />

        {/* Robot Selector */}
        <select
          aria-label="选择机器人型号"
          disabled={busyAction !== null || !connected}
          value={robotId}
          onChange={(e) => void handleSwitchEnvironment(e.target.value)}
          className="h-7 w-full min-w-0 truncate rounded-lg border border-slate-200/80 bg-white px-2 text-[11px] font-medium text-slate-700 outline-none transition focus:border-sky-400 disabled:opacity-50 dark:border-slate-700/80 dark:bg-slate-800/90 dark:text-slate-100"
        >
          {robots.length > 0 ? (
            robots.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))
          ) : (
            <>
              <option value="so101_arm">SO-101 6轴机械臂</option>
              <option value="diff_rover_arm">差速移动操作车</option>
              <option value="scout_lift_arm">四轮升降操作车</option>
              <option value="bionic_quadruped">仿生四足机器狗</option>
            </>
          )}
        </select>

        {/* Scene Selector */}
        <select
          aria-label="选择仿真场景"
          disabled={busyAction !== null || !connected}
          value={sceneId}
          onChange={(e) => void handleSwitchEnvironment(robotId, e.target.value, noiseProfile)}
          className="h-7 w-full min-w-0 truncate rounded-lg border border-slate-200/80 bg-white px-2 text-[11px] font-medium text-slate-700 outline-none transition focus:border-sky-400 disabled:opacity-50 dark:border-slate-700/80 dark:bg-slate-800/90 dark:text-slate-100"
        >
          {scenes.length > 0 ? (
            scenes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))
          ) : (
            <>
              <option value="workbench">精密实验工作台</option>
              <option value="lab_room">开放物理实验室</option>
              <option value="home_bedroom">未知杂乱家庭卧室</option>
              <option value="rough_terrain">室外起伏越障地形</option>
            </>
          )}
        </select>

        {/* Noise Profile Selector */}
        <select
          aria-label="选择噪声干扰档位"
          disabled={busyAction !== null || !connected}
          value={noiseProfile}
          onChange={(e) => void handleSwitchEnvironment(robotId, sceneId, e.target.value)}
          className="h-7 w-full min-w-0 truncate rounded-lg border border-slate-200/80 bg-white px-1.5 text-[11px] font-medium text-slate-700 outline-none transition focus:border-sky-400 disabled:opacity-50 dark:border-slate-700/80 dark:bg-slate-800/90 dark:text-slate-100"
        >
          {noiseProfiles.length > 0 ? (
            noiseProfiles.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))
          ) : (
            <>
              <option value="clean">洁净</option>
              <option value="noisy_home">家居噪声</option>
              <option value="rough_outdoor">野外扰动</option>
            </>
          )}
        </select>
      </div>

      {/* Row 2: Compact Live Status + Minimal Essential Controls */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-slate-200/60 bg-slate-50/60 px-3 py-1.5 text-[11px] dark:border-slate-700/50 dark:bg-slate-900/30">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
            <BatteryCharging className="h-3.5 w-3.5 text-emerald-500" />
            {batteryPct !== undefined ? `${batteryPct.toFixed(0)}%` : "-"}
          </span>
          {shockCount > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
              <Zap className="h-3 w-3" />
              {shockCount}
            </span>
          )}
          <span className="font-mono text-[10px] tabular-nums">
            {telemetry?.actions_used ?? 0}/{telemetry?.max_actions ?? 60}步
          </span>
          <span className="font-mono text-[10px] tabular-nums">
            {(telemetry?.sim_time_s ?? 0).toFixed(1)}s
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={busyAction !== null || !connected}
            onClick={() => void handleResetScene()}
            title="重置机器人姿态与物理场景"
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/80 bg-white/90 px-2 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-700/80"
          >
            <RefreshCw className={`h-3 w-3 shrink-0 ${busyAction === "reset_scene" ? "animate-spin" : ""}`} />
            重置
          </button>
          {supervisorManaged && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleRestartSim()}
              title="通过 Tedcub Robot 守护器热重启 MuJoCo 仿真进程（不断开聊天）"
              className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-sky-200/80 bg-sky-50/90 px-2 text-[11px] font-medium text-sky-700 transition hover:bg-sky-100 disabled:opacity-50 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:hover:bg-sky-500/25"
            >
              <Zap className={`h-3 w-3 shrink-0 ${busyAction === "restart_sim" ? "animate-pulse" : ""}`} />
              重启仿真
            </button>
          )}
        </div>
      </div>

      {/* Andon Stop Banner */}
      {telemetry?.andon && (
        <div className="mx-3 mt-2 rounded-xl border border-amber-300/80 bg-amber-50/90 p-2.5 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/50 dark:text-amber-200">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                安灯停线（{telemetry.andon.domain === "simulation" ? "物理舞台异常" : "保护熔断"}）
              </div>
              <div className="mt-0.5 text-[11px] opacity-90">
                {telemetry.andon.message || telemetry.andon.reason || telemetry.stop_reason}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleResolveAndon("clear_andon")}
                  className="rounded-md bg-amber-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-amber-700"
                >
                  解除停线
                </button>
                <button
                  type="button"
                  onClick={() => void handleResolveAndon("reset_robot")}
                  className="rounded-md border border-amber-400/60 bg-white/80 px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-white"
                >
                  姿态复位
                </button>
                <button
                  type="button"
                  onClick={() => void handleResolveAndon("reset_scene")}
                  className="rounded-md border border-amber-400/60 bg-white/80 px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-white"
                >
                  重置场景
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Stage Viewport + Replay + Onboard Cameras */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {!connected ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-slate-300/80 p-6 text-center dark:border-slate-700">
            <Bot className="h-9 w-9 text-slate-400" />
            <div className="text-sm font-medium">独立物理仿真舞台未连接</div>
            <div className="max-w-xs text-xs text-slate-500 dark:text-slate-400">
              等待本地 MuJoCo 仿真后端就绪，请确认已通过「启动机器人聊天台.command」启动。
            </div>
            <button
              type="button"
              onClick={() => void fetchState()}
              className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
            >
              重新探测
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Overview Interactive 3D Viewport + Real-Time Replay Bar */}
            <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-950 shadow-sm dark:border-slate-700/70">
              <div className="flex items-center justify-between bg-slate-900/90 px-2.5 py-1.5 text-[11px] text-slate-300">
                <span className="inline-flex items-center gap-1.5 truncate font-medium">
                  <Compass className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  {activeFrame
                    ? `回放 #${(replayIndex ?? 0) + 1}/${recordings.length} · ${activeFrame.action_label || "step"} (${activeFrame.sim_time_s.toFixed(1)}s)`
                    : "上帝视角监控 · 拖拽旋转 / 滚轮缩放"}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {replayIndex !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsPlaying(false);
                        setReplayIndex(null);
                      }}
                      className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/30"
                    >
                      回到实况
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const def = isRover
                        ? { az: 135, el: -34, dist: 3.4 }
                        : { az: 128, el: -30, dist: 1.35 };
                      scheduleCameraUpdate(def.az, def.el, def.dist);
                    }}
                    className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-white/20"
                  >
                    复位视角
                  </button>
                </div>
              </div>

              <div
                onPointerDown={onOverviewPointerDown}
                onPointerMove={onOverviewPointerMove}
                onPointerUp={onOverviewPointerUp}
                onWheel={onOverviewWheel}
                className="relative aspect-[16/10] w-full cursor-grab select-none overflow-hidden active:cursor-grabbing"
              >
                <img
                  src={overviewSrc}
                  alt="Overview Stage Camera"
                  draggable={false}
                  className="h-full w-full object-cover"
                />
                {busyAction && (
                  <div className="absolute bottom-2 left-2 rounded-full bg-slate-900/80 px-2.5 py-1 text-[11px] text-sky-300 backdrop-blur">
                    物理引擎执行中…
                  </div>
                )}
              </div>

              {/* Full Real-Time Task Replay Controls */}
              <div className="flex items-center gap-1.5 border-t border-slate-800 bg-slate-900/95 px-2.5 py-1.5 text-[11px] text-slate-300">
                <button
                  type="button"
                  disabled={recordings.length <= 1}
                  onClick={handleTogglePlay}
                  title={isPlaying ? "暂停回放" : "从头/继续实时回放本次任务"}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-sky-500/20 text-sky-300 hover:bg-sky-500/30 disabled:opacity-40"
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  disabled={recordings.length <= 1}
                  onClick={() => {
                    setIsPlaying(false);
                    setReplayIndex((prev) => Math.max(0, (prev ?? recordings.length - 1) - 1));
                  }}
                  title="上一帧"
                  className="inline-flex h-6 w-5 items-center justify-center rounded text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, recordings.length - 1)}
                  disabled={recordings.length <= 1}
                  value={replayIndex ?? Math.max(0, recordings.length - 1)}
                  onChange={(e) => {
                    setIsPlaying(false);
                    setReplayIndex(Number(e.target.value));
                  }}
                  className="h-1 flex-1 accent-sky-400 disabled:opacity-40"
                />
                <button
                  type="button"
                  disabled={recordings.length <= 1}
                  onClick={() => {
                    setIsPlaying(false);
                    setReplayIndex((prev) =>
                      Math.min(recordings.length - 1, (prev ?? recordings.length - 1) + 1),
                    );
                  }}
                  title="下一帧"
                  className="inline-flex h-6 w-5 items-center justify-center rounded text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPlaybackSpeed((s) => (s === 1 ? 2 : s === 2 ? 0.5 : 1))}
                  title="切换回放倍速"
                  className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 hover:bg-white/20"
                >
                  {playbackSpeed}x
                </button>
                <span className="w-11 text-right font-mono text-[10px] text-slate-400">
                  {recordings.length > 0 ? `${(replayIndex ?? recordings.length - 1) + 1}/${recordings.length}` : "0/0"}
                </span>
              </div>
            </div>

            {/* Onboard First-Person + Wrist Dual Cameras (AI Black-Box Input) */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span className="font-medium">机载双视角（AI 唯一可见的外部世界输入）</span>
                <button
                  type="button"
                  onClick={toggleAnnotate}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {telemetry?.annotate_onboard !== false ? (
                    <>
                      <Eye className="h-3 w-3 text-sky-500" />
                      视觉锚点：开
                    </>
                  ) : (
                    <>
                      <EyeOff className="h-3 w-3 text-slate-400" />
                      视觉锚点：关
                    </>
                  )}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-950 dark:border-slate-700/70">
                  <div className="bg-slate-900/90 px-2 py-1 text-[10px] text-slate-300">
                    前置第一视角 (robot)
                  </div>
                  <img
                    src={`${ROBOT_STUDIO_PROXY}/api/camera/robot.png?s=${seq}`}
                    alt="Robot First-Person Camera"
                    className="aspect-[4/3] w-full object-cover"
                  />
                </div>
                <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-950 dark:border-slate-700/70">
                  <div className="bg-slate-900/90 px-2 py-1 text-[10px] text-slate-300">
                    手腕抓手视角 (wrist)
                  </div>
                  <img
                    src={`${ROBOT_STUDIO_PROXY}/api/camera/wrist.png?s=${seq}`}
                    alt="Wrist Camera"
                    className="aspect-[4/3] w-full object-cover"
                  />
                </div>
              </div>
            </div>

            {/* Verified Quick Stage Controls (all aligned with unified controller.py schema) */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-2.5 dark:border-slate-700/60 dark:bg-slate-800/40">
              <div className="mb-2 flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  快捷联调操作（正常任务请在左侧直接对 AI 下指令）
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {!isRover ? (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runQuickTool("扫描工作区", "skill_scan_workspace", {
                          center_x: 0.0,
                          center_y: 0.08,
                          radius_m: 0.08,
                          grid_n: 3,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-sky-500/50 dark:hover:text-sky-300"
                    >
                      <Play className="h-3 w-3 text-sky-500" />
                      扫描工作区
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runQuickTool("独立裁判验收", "skill_verify_task", {
                          mode: "zone",
                          target_ref: "red_block",
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      独立裁判验收
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runQuickTool("自动绕障导航至绿区前", "skill_navigate_to", {
                          target_x: 0.45,
                          target_y: 0.35,
                          stop_distance_m: 0.36,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-sky-700 disabled:opacity-50"
                    >
                      <Navigation className="h-3 w-3" />
                      绕障导航测试
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runQuickTool("安全前进 0.35m", "skill_drive_heading", {
                          distance_m: 0.35,
                          turn_deg: 0,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:border-sky-300 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-sky-500/50"
                    >
                      前进 0.35m
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runQuickTool("左转 45°", "skill_drive_heading", {
                          distance_m: 0,
                          turn_deg: 45,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:border-sky-300 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-sky-500/50"
                    >
                      左转 45°
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runQuickTool("右转 45°", "skill_drive_heading", {
                          distance_m: 0,
                          turn_deg: -45,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:border-sky-300 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-sky-500/50"
                    >
                      右转 45°
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runQuickTool("独立裁判验收", "skill_verify_task", {
                          mode: "zone",
                          target_ref: "red_block",
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      独立裁判
                    </button>
                  </>
                )}
              </div>

              {actionToast && (
                <div
                  className={`mt-2 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] ${
                    actionToast.ok
                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "bg-rose-500/10 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {actionToast.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="break-words">{actionToast.text}</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
