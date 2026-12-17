import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Crown,
  Shield,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import type {
  CreatedEmployeePresetPolicy,
  ManagerDispatchMode,
  PermissionProfilePreset,
  WorkspaceGovernanceConfig,
} from "@chat-sop/harness-auth";
import { api, type HealthInfo, type VirtualRoom } from "../api";
import { useAppPreferences } from "../preferences";
import { MacOsPermissionsSection } from "./MacOsPermissionsSection";
import { PersonaAvatar } from "./PersonaAvatar";

interface ManagerGovernanceItem {
  roomId: string;
  name: string;
  role: string;
  avatar?: string;
  orchestrate: ManagerDispatchMode;
  dispatchesToday: number;
  dailyOverrideActive: boolean;
}

const DEFAULT_GOVERNANCE: WorkspaceGovernanceConfig = {
  dispatchDailyBudget: 30,
  defaultManagerMode: "allow",
  createdEmployeeDefaultPreset: "inherit",
};

const DEFAULT_AUTH_OPTIONS: Array<{
  id: PermissionProfilePreset;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
}> = [
  {
    id: "readonly",
    titleZh: "只读观察",
    titleEn: "Read-Only",
    descZh: "仅分析 · 禁止改文件",
    descEn: "Read-only · No edits",
  },
  {
    id: "workspace",
    titleZh: "审批执行",
    titleEn: "Ask to Act",
    descZh: "改文件 / 命令先询问",
    descEn: "Edits & commands ask",
  },
  {
    id: "full-auto",
    titleZh: "全自动",
    titleEn: "Full Auto",
    descZh: "非高危免弹窗 · 保留红线",
    descEn: "Auto non-destructive",
  },
];

const BUDGET_PRESETS = [
  { value: 10, labelZh: "10 单", labelEn: "10 / day" },
  { value: 30, labelZh: "30 单（推荐）", labelEn: "30 (Rec)" },
  { value: 100, labelZh: "100 单", labelEn: "100 / day" },
  { value: 0, labelZh: "关闭 (0)", labelEn: "Off (0)" },
];

const EMPLOYEE_PRESET_OPTIONS: Array<{
  id: CreatedEmployeePresetPolicy;
  labelZh: string;
  labelEn: string;
}> = [
  { id: "inherit", labelZh: "跟随全局新建对话权限（默认）", labelEn: "Follow global new-chat default" },
  { id: "readonly", labelZh: "固定为：只读观察", labelEn: "Lock to: Read-Only" },
  { id: "workspace", labelZh: "固定为：审批执行", labelEn: "Lock to: Ask to Act" },
  { id: "full-auto", labelZh: "固定为：全自动", labelEn: "Lock to: Full Auto" },
];

export function PermissionsSettingsPanel({
  active = true,
  health = null,
  onPolicyUpdated,
  onRoomUpdated,
}: {
  active?: boolean;
  health?: HealthInfo | null;
  onPolicyUpdated?: () => void;
  onRoomUpdated?: (room: VirtualRoom) => void;
}) {
  const { language } = useAppPreferences();
  const isZh = language === "zh-CN";

  const [saving, setSaving] = useState(false);
  const [savedTip, setSavedTip] = useState<string | null>(null);
  const [defaultPreset, setDefaultPreset] = useState<PermissionProfilePreset>(
    health?.auth?.defaultPreset || health?.auth?.preset || "readonly",
  );
  const [governance, setGovernance] = useState<WorkspaceGovernanceConfig>({
    ...DEFAULT_GOVERNANCE,
    ...(health?.auth?.governance || {}),
  });
  const [budgetDraft, setBudgetDraft] = useState<string>(
    String(health?.auth?.governance?.dispatchDailyBudget ?? DEFAULT_GOVERNANCE.dispatchDailyBudget),
  );
  const [managers, setManagers] = useState<ManagerGovernanceItem[]>([]);
  const [loadingManagers, setLoadingManagers] = useState(true);
  const [updatingRoomId, setUpdatingRoomId] = useState<string | null>(null);
  const [showManagerGovernance, setShowManagerGovernance] = useState(false);

  const flashSaved = useCallback((msg: string) => {
    setSavedTip(msg);
    window.setTimeout(() => {
      setSavedTip((cur) => (cur === msg ? null : cur));
    }, 1800);
  }, []);

  const loadPolicySnapshot = useCallback(async () => {
    try {
      const res = await api.getAuthPolicy();
      setDefaultPreset(res.policy.preset);
      const nextGov: WorkspaceGovernanceConfig = {
        ...DEFAULT_GOVERNANCE,
        ...(res.policy.governance || {}),
      };
      setGovernance(nextGov);
      setBudgetDraft(String(nextGov.dispatchDailyBudget));
      if (Array.isArray(res.managers)) {
        setManagers(res.managers);
        if (res.managers.length > 0) {
          setShowManagerGovernance(true);
        }
      }
    } catch {
      // Keep health fallback
    } finally {
      setLoadingManagers(false);
    }
  }, []);

  useEffect(() => {
    void loadPolicySnapshot();
  }, [loadPolicySnapshot]);

  const handleSelectDefaultPreset = async (preset: PermissionProfilePreset) => {
    if (saving || preset === defaultPreset) return;
    setSaving(true);
    try {
      const res = await api.updateAuthPolicy({ applyPresetOnly: preset });
      setDefaultPreset(res.policy.preset);
      onPolicyUpdated?.();
      flashSaved(isZh ? "已更新默认权限" : "Default permission saved");
    } finally {
      setSaving(false);
    }
  };

  const saveGovernancePatch = async (patch: Partial<WorkspaceGovernanceConfig>, tip?: string) => {
    if (saving) return;
    setSaving(true);
    try {
      const merged: WorkspaceGovernanceConfig = {
        ...governance,
        ...patch,
      };
      const res = await api.updateAuthPolicy({ governance: merged });
      const nextGov: WorkspaceGovernanceConfig = {
        ...DEFAULT_GOVERNANCE,
        ...(res.policy.governance || merged),
      };
      setGovernance(nextGov);
      setBudgetDraft(String(nextGov.dispatchDailyBudget));
      if (Array.isArray(res.managers)) {
        setManagers(res.managers);
        if (res.managers.length > 0) {
          setShowManagerGovernance(true);
        }
      }
      onPolicyUpdated?.();
      flashSaved(tip || (isZh ? "已保存" : "Saved"));
    } finally {
      setSaving(false);
    }
  };

  const commitBudgetInput = () => {
    const parsed = Number(budgetDraft.trim());
    if (!Number.isFinite(parsed) || parsed < 0) {
      setBudgetDraft(String(governance.dispatchDailyBudget));
      return;
    }
    const clamped = Math.max(0, Math.min(10000, Math.floor(parsed)));
    if (clamped === governance.dispatchDailyBudget) {
      setBudgetDraft(String(clamped));
      return;
    }
    void saveGovernancePatch(
      { dispatchDailyBudget: clamped },
      isZh
        ? clamped === 0
          ? "已关闭自动派单"
          : `每日限额已设为 ${clamped} 单`
        : clamped === 0
          ? "Auto-dispatch disabled"
          : `Daily budget set to ${clamped}`,
    );
  };

  const handleManagerModeChange = async (roomId: string, nextMode: ManagerDispatchMode | null) => {
    if (updatingRoomId) return;
    setUpdatingRoomId(roomId);
    try {
      const res = await api.updateRoomAuth(roomId, {
        capabilities: { orchestrate: nextMode },
      });
      if (res.room) {
        onRoomUpdated?.(res.room);
      }
      await loadPolicySnapshot();
      onPolicyUpdated?.();
      flashSaved(
        nextMode === null
          ? isZh
            ? "已卸任主管"
            : "Demoted to employee"
          : isZh
            ? "已更新主管调度模式"
            : "Manager mode updated",
      );
    } finally {
      setUpdatingRoomId(null);
    }
  };

  return (
    <div className="space-y-6 p-6">
      {/* Header status banner when saved */}
      {savedTip && (
        <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/90 px-3.5 py-2 text-[12px] font-medium text-emerald-700">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{savedTip}</span>
        </div>
      )}

      {/* 0. Native macOS System Permissions (auto-hidden on Windows/Linux) */}
      <MacOsPermissionsSection active={active} />

      <div className="border-t border-slate-100" />

      {/* 1. Default New Chat Permission */}
      <section className="space-y-3">
        <div>
          <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
            <Shield className="h-4 w-4 text-slate-500" />
            {isZh ? "普通对话与新建默认权限" : "Default New Chat Permission"}
          </h3>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
            {isZh
              ? "所有新建单聊与群聊默认采用此档位；任意聊天窗底部仍可随时单独覆盖。"
              : "Applied to every newly created chat or group; individual rooms can still override it from the composer."}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {DEFAULT_AUTH_OPTIONS.map((opt) => {
            const active = defaultPreset === opt.id;
            const Icon =
              opt.id === "full-auto"
                ? ShieldAlert
                : opt.id === "workspace"
                  ? ShieldCheck
                  : Shield;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={saving}
                onClick={() => void handleSelectDefaultPreset(opt.id)}
                className={`flex flex-col rounded-xl border p-3 text-left transition disabled:opacity-50 ${
                  active
                    ? "border-slate-900 bg-slate-50/90 ring-1 ring-slate-900/15"
                    : "border-slate-200/90 bg-white hover:border-slate-300 hover:bg-slate-50/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-900">
                    <Icon
                      className={`h-3.5 w-3.5 ${
                        opt.id === "full-auto"
                          ? "text-amber-600"
                          : opt.id === "workspace"
                            ? "text-emerald-600"
                            : "text-slate-500"
                      }`}
                    />
                    {isZh ? opt.titleZh : opt.titleEn}
                  </span>
                  {active && (
                    <span className="flex h-4 w-4 items-center justify-center rounded-full bg-slate-900 text-white">
                      <Check className="h-2.5 w-2.5" />
                    </span>
                  )}
                </div>
                <span className="mt-1 text-[11px] leading-snug text-slate-500">
                  {isZh ? opt.descZh : opt.descEn}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="border-t border-slate-100" />

      {/* 2. Manager Governance & Active Managers (collapsed by default when no managers assigned) */}
      <section className="space-y-4">
        <button
          type="button"
          onClick={() => setShowManagerGovernance((v) => !v)}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5 text-left transition hover:bg-slate-50"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
              <Crown className="h-4 w-4 text-rose-500" />
              <span>{isZh ? "多搭档主管调度治理" : "Manager Dispatch Governance"}</span>
              <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-[10.5px] font-medium text-slate-600">
                {managers.length > 0
                  ? isZh
                    ? `${managers.length} 位主管`
                    : `${managers.length} active`
                  : isZh
                    ? "未启用"
                    : "None"}
              </span>
            </div>
            <p className="mt-0.5 text-[11.5px] text-slate-500">
              {isZh
                ? "管理主管每日免审派单额度、新晋主管调度方式及当前主管列表。"
                : "Configure daily auto-dispatch limits, defaults for new managers and hires, and active managers."}
            </p>
          </div>
          {showManagerGovernance ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {showManagerGovernance && (
          <div className="space-y-4">

        {/* 2.1 Daily Dispatch Budget */}
        <div className="rounded-xl border border-slate-200/90 bg-slate-50/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[12.5px] font-semibold text-slate-900">
                {isZh ? "每位主管每日免审派单上限" : "Daily Auto-Dispatch Limit per Manager"}
              </div>
              <div className="mt-0.5 text-[11.5px] text-slate-500">
                {isZh
                  ? "超额后弹出一次性确认卡，批准一次即当天免审，次日 00:00 自动恢复限额；填 0 关闭自动派单。"
                  : "Exceeding prompts one confirmation card; approving once unlocks the rest of today and resets at 00:00. Set 0 to disable."}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                max={10000}
                step={1}
                value={budgetDraft}
                disabled={saving}
                onChange={(e) => setBudgetDraft(e.target.value)}
                onBlur={commitBudgetInput}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                aria-label={isZh ? "每日免审派单上限" : "Daily dispatch budget"}
                className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-right text-[13px] font-semibold text-slate-900 outline-none focus:border-slate-400"
              />
              <span className="text-[12px] text-slate-500">{isZh ? "单 / 天" : "/ day"}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {BUDGET_PRESETS.map((preset) => {
              const active = governance.dispatchDailyBudget === preset.value;
              return (
                <button
                  key={preset.value}
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    void saveGovernancePatch(
                      { dispatchDailyBudget: preset.value },
                      isZh
                        ? preset.value === 0
                          ? "已关闭自动派单"
                          : `每日限额已设为 ${preset.value} 单`
                        : preset.value === 0
                          ? "Auto-dispatch disabled"
                          : `Daily budget set to ${preset.value}`,
                    )
                  }
                  className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition disabled:opacity-50 ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                  }`}
                >
                  {isZh ? preset.labelZh : preset.labelEn}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2.2 Default Manager Mode & Created Employee Preset */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 space-y-2.5">
            <div className="text-[12.5px] font-semibold text-slate-900">
              {isZh ? "新晋主管默认调度模式" : "Default Mode for New Managers"}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  {
                    id: "allow" as ManagerDispatchMode,
                    zh: "额度内直接派",
                    en: "Auto in Budget",
                  },
                  {
                    id: "ask" as ManagerDispatchMode,
                    zh: "每次先确认",
                    en: "Ask Each Time",
                  },
                ] as const
              ).map((opt) => {
                const active = governance.defaultManagerMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={saving}
                    onClick={() => void saveGovernancePatch({ defaultManagerMode: opt.id })}
                    className={`rounded-lg border px-2.5 py-2 text-center text-[12px] font-medium transition disabled:opacity-50 ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-slate-50/70 text-slate-600 hover:border-slate-300 hover:text-slate-900"
                    }`}
                  >
                    {isZh ? opt.zh : opt.en}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] leading-snug text-slate-500">
              {isZh
                ? "在通讯录把搭档「升为主管」时自动套用此档位。"
                : "Applied automatically when promoting a partner to manager."}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 space-y-2.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-900">
              <UserPlus className="h-3.5 w-3.5 text-slate-500" />
              {isZh ? "主管新建员工的默认权限" : "Manager-Created Employee Default"}
            </div>
            <select
              value={governance.createdEmployeeDefaultPreset}
              disabled={saving}
              onChange={(e) =>
                void saveGovernancePatch({
                  createdEmployeeDefaultPreset: e.target.value as CreatedEmployeePresetPolicy,
                })
              }
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[12px] font-medium text-slate-900 outline-none focus:border-slate-400 disabled:opacity-50"
            >
              {EMPLOYEE_PRESET_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {isZh ? opt.labelZh : opt.labelEn}
                </option>
              ))}
            </select>
            <p className="text-[11px] leading-snug text-slate-500">
              {isZh
                ? "主管通过工作区工具新建的新人一律为普通员工，初始权限按此项生效。"
                : "New hires created by managers are always employees with this initial preset."}
            </p>
          </div>
        </div>

        <div className="border-t border-slate-100" />

        {/* 3. Active Managers Overview */}
        <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
              <Users className="h-4 w-4 text-slate-500" />
              {isZh ? "当前主管一览" : "Active Managers"}
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                {managers.length}
              </span>
            </h3>
            <p className="mt-0.5 text-[12px] text-slate-500">
              {isZh
                ? "查看每位主管今日派单进度，可随时切换调度模式或卸任；任命新主管请前往「通讯录」搭档名片。"
                : "Monitor today's dispatches per manager, switch approval mode, or demote. Promote new managers from Contacts."}
            </p>
          </div>
        </div>

        {loadingManagers ? (
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 px-4 py-5 text-center text-[12px] text-slate-400">
            {isZh ? "正在加载主管列表…" : "Loading managers…"}
          </div>
        ) : managers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/40 px-4 py-5 text-center text-[12px] text-slate-500">
            {isZh
              ? "当前尚未任命任何主管。可在「通讯录」中选中任意搭档点击「升为主管」。"
              : "No managers assigned yet. Open Contacts and click Promote to Manager on any partner."}
          </div>
        ) : (
          <div className="space-y-2">
            {managers.map((m) => {
              const busy = updatingRoomId === m.roomId;
              const budget = governance.dispatchDailyBudget;
              const usageText =
                budget <= 0
                  ? isZh
                    ? "自动派单已关闭"
                    : "Auto-dispatch off"
                  : m.dailyOverrideActive
                    ? isZh
                      ? `今日已派 ${m.dispatchesToday} 单 · 今日已免审`
                      : `${m.dispatchesToday} today · Unlocked today`
                    : isZh
                      ? `今日已派 ${m.dispatchesToday} / ${budget} 单`
                      : `${m.dispatchesToday} / ${budget} today`;
              return (
                <div
                  key={m.roomId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <PersonaAvatar
                      name={m.name}
                      avatar={m.avatar}
                      className="h-9 w-9 rounded-xl"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-semibold text-slate-900">
                          {m.name}
                        </span>
                        <span className="shrink-0 rounded-md bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-600">
                          {isZh ? "主管" : "Manager"}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        {m.role && <span className="truncate max-w-[180px]">{m.role}</span>}
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">
                          {usageText}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleManagerModeChange(m.roomId, "allow")}
                        className={`rounded-md px-2 py-1 font-medium transition ${
                          m.orchestrate === "allow"
                            ? "bg-white text-slate-900 shadow-2xs"
                            : "text-slate-500 hover:text-slate-800"
                        }`}
                      >
                        {isZh ? "直接派单" : "Auto"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleManagerModeChange(m.roomId, "ask")}
                        className={`rounded-md px-2 py-1 font-medium transition ${
                          m.orchestrate === "ask"
                            ? "bg-white text-slate-900 shadow-2xs"
                            : "text-slate-500 hover:text-slate-800"
                        }`}
                      >
                        {isZh ? "每次确认" : "Ask"}
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleManagerModeChange(m.roomId, null)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                    >
                      {isZh ? "卸任" : "Demote"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </div>
          </div>
        )}
      </section>
    </div>
  );
}
