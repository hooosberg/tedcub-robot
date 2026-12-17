import React, { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowRight,
  Bot,
  Brain,
  Cpu,
  Puzzle,
  ShieldCheck,
  X,
} from "lucide-react";
import { useAppPreferences } from "../preferences";
import {
  BUILTIN_UI_PLUGINS,
  type UiPluginId,
  type UiPluginStateMap,
} from "../plugins";

interface RobotBridgeStatus {
  enabled: boolean;
  simHealthy?: boolean;
  simUrl?: string;
}

export function PluginsDialog({
  open,
  onOpenChange,
  pluginStates,
  onTogglePlugin,
  embedded = false,
  onOpenKernelDashboard,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pluginStates: UiPluginStateMap;
  onTogglePlugin: (id: UiPluginId) => void;
  embedded?: boolean;
  activeTab?: "ui" | "pi";
  onTabChange?: (tab: "ui" | "pi") => void;
  onOpenKernelDashboard?: () => void;
  onOpenPermissionsTab?: () => void;
  onStartAiGuide?: (prompt: string, title?: string) => void;
}) {
  const { language } = useAppPreferences();
  const isZh = language === "zh-CN";
  const [robotStatus, setRobotStatus] = useState<RobotBridgeStatus | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch("/api/plugins/robot-studio/status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (!cancelled && res?.status) {
          setRobotStatus(res.status as RobotBridgeStatus);
        }
      })
      .catch(() => {
        if (!cancelled) setRobotStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Exclude self-referential "pi-capabilities" toggle; kernel inspection lives in System Dashboard
  const actionableUiPlugins = BUILTIN_UI_PLUGINS.filter((p) => p.id !== "pi-capabilities");

  const coreEmbodiedModules = [
    {
      id: "mujoco-bridge",
      icon: Bot,
      iconClass: "text-emerald-600",
      title: isZh ? "MuJoCo 真物理仿真桥接" : "MuJoCo Real-Physics Bridge",
      badge: robotStatus?.simHealthy
        ? isZh
          ? "仿真在线"
          : "Sim Online"
        : robotStatus?.enabled
          ? isZh
            ? "已挂载"
            : "Mounted"
          : isZh
            ? "待启动"
            : "Standby",
      badgeClass: robotStatus?.simHealthy
        ? "bg-emerald-50 text-emerald-700"
        : "bg-slate-100 text-slate-600",
      desc: isZh
        ? "通过 tedcub_robot_env / observe / act 暴露 4 种真物理形态（6 轴固定臂、差速轮臂、四轮升降臂、12-DOF 仿生四足）、盲盒多视角感知与 1mm 独立物理裁判。"
        : "Exposes 4 real-physics morphologies (6-DOF arm, diff rover arm, 4-wheel torso-lift arm, 12-DOF quadruped), blind-box multi-view sensing, and the 1mm independent verifier via tedcub_robot_* MCP tools.",
    },
    {
      id: "sop-memory",
      icon: Brain,
      iconClass: "text-indigo-600",
      title: isZh ? "SOP.md v0.3 具身长期记忆与抗投毒门禁" : "SOP.md v0.3 Embodied Memory & Anti-Poisoning Gate",
      badge: isZh ? "内置启用" : "Built-in",
      badgeClass: "bg-emerald-50 text-emerald-700",
      desc: isZh
        ? "按 robot_id 稀疏激活安全与操作契约、记录 5 符号避坑账本（trails.log），并通过 6 层写入校验阻止将失败尝试或提示词注入固化为长期记忆。"
        : "Sparsely activates robot-specific SOP.md contracts, maintains 5-symbol pitfall trails (trails.log), and enforces a 6-rule write gate against failed recipes, prompt injection, and secret leaks.",
    },
    {
      id: "gemini-robotics",
      icon: Cpu,
      iconClass: "text-sky-600",
      title: isZh ? "Gemini Robotics-ER 与多大脑适配器" : "Gemini Robotics-ER & Multi-Brain Adapter",
      badge: isZh ? "已就绪" : "Ready",
      badgeClass: "bg-sky-50 text-sky-700",
      desc: isZh
        ? "原生支持动态 thinking_level（规划用 HIGH、技能派发用 LOW）、历史视觉帧淘汰与 Tier-3 含图滚动 Context Caching，同时兼容 OpenAI / Claude / Ollama 本地模型。"
        : "Native support for dynamic thinking_level, history image-frame eviction, and Tier-3 rolling multimodal context caching, alongside OpenAI, Claude, and local Ollama brains.",
    },
    {
      id: "cerebellum-reflex",
      icon: ShieldCheck,
      iconClass: "text-amber-600",
      title: isZh ? "确定性小脑技能与脊髓反射保护" : "Deterministic Cerebellum & Spinal Reflexes",
      badge: isZh ? "常驻守护" : "Always On",
      badgeClass: "bg-amber-50 text-amber-700",
      desc: isZh
        ? "负责 240° LiDAR SLAM + A* 避障导航、阻尼最小二乘 IK 抓取、掉落/滑脱脊髓反射检出，以及 bridge vs. simulation 二分法故障归因与安灯停线。"
        : "Runs 240° LiDAR SLAM + A* navigation, damped least-squares IK grasping, drop/slip spinal reflex detection, and bridge-vs-simulation fault attribution with Andon stops.",
    },
  ];

  const innerContent = (
    <div className="flex-1 space-y-6 overflow-y-auto p-6 text-xs">
      {/* 1. Built-in Embodied Robotics Core Capabilities */}
      <section className="space-y-2.5">
        <div>
          <h3 className="text-[13.5px] font-semibold text-slate-900">
            {isZh ? "具身核心能力（内置）" : "Core Embodied Capabilities (Built-in)"}
          </h3>
          <p className="mt-0.5 text-[12px] text-slate-500">
            {isZh
              ? "Tedcub Robot 原生集成的真物理仿真、SOP 长期记忆与多大脑控制链路。"
              : "Native real-physics MuJoCo simulation, SOP.md lifelong memory, and multi-brain robotics harness."}
          </p>
        </div>

        <div className="space-y-2.5">
          {coreEmbodiedModules.map((mod) => {
            const Icon = mod.icon;
            return (
              <div
                key={mod.id}
                className="rounded-xl border border-slate-200/90 bg-white p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
                    <Icon className={`h-4 w-4 ${mod.iconClass}`} />
                    <span>{mod.title}</span>
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${mod.badgeClass}`}
                  >
                    {mod.badge}
                  </span>
                </div>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-500">
                  {mod.desc}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      <div className="border-t border-slate-100" />

      {/* 2. Interface & Collaboration Toggles */}
      <section className="space-y-2.5">
        <div>
          <h3 className="text-[13.5px] font-semibold text-slate-900">
            {isZh ? "工作台界面模块" : "Workbench UI Modules"}
          </h3>
          <p className="mt-0.5 text-[12px] text-slate-500">
            {isZh
              ? "按需开关工作台附加模块，保持实验与控制界面简洁无干扰。"
              : "Toggle optional workbench panels and helpers on or off without clutter."}
          </p>
        </div>

        <div className="space-y-2">
          {actionableUiPlugins.map((plugin) => {
            const enabled = pluginStates[plugin.id];
            return (
              <div
                key={plugin.id}
                className="flex items-center justify-between gap-4 rounded-xl border border-slate-200/90 bg-white px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold text-slate-900">
                    {isZh ? plugin.nameZh : plugin.name}
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-snug text-slate-500">
                    {isZh ? plugin.descriptionZh : plugin.description}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  onClick={() => onTogglePlugin(plugin.id)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                    enabled ? "bg-emerald-600" : "bg-slate-300"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition ${
                      enabled ? "translate-x-4.5" : "translate-x-1"
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Link to Read-Only Kernel Skeleton */}
      {onOpenKernelDashboard && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/70 bg-slate-50/60 px-3.5 py-2.5 text-[11.5px] text-slate-500">
          <span>
            {isZh
              ? "底层内核骨架、实时 MCP 工具与 SOP 中枢状态已统一收纳至「系统仪表盘」。"
              : "Read-only kernel topology, live MCP tools, and SOP hub status live in System Dashboard."}
          </span>
          <button
            type="button"
            onClick={onOpenKernelDashboard}
            className="inline-flex shrink-0 items-center gap-1 font-medium text-slate-700 hover:text-slate-900"
          >
            <span>{isZh ? "查看内核" : "View Kernel"}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );

  if (embedded) {
    return <div className="flex h-full min-h-0 flex-col">{innerContent}</div>;
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/25 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(94vw,680px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Puzzle className="h-4 w-4 text-slate-700" />
              <Dialog.Title className="text-sm font-semibold text-slate-900">
                {isZh ? "具身能力与模块" : "Embodied Capabilities & Modules"}
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={isZh ? "关闭" : "Close"}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>
          {innerContent}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
