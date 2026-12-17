import React from "react";
import { AlarmClock, Gauge, MessageCircle, RefreshCw, Settings, Terminal, Users } from "lucide-react";
import type { HealthInfo } from "../api";
import { useAppPreferences } from "../preferences";
import type { ScheduleIndicatorState } from "../plugins/scheduler";
import {
  handleFramelessTopbarMouseDown,
  isMacOsFramelessShell,
  type AppUpdateState,
} from "../shell-bridge";
import type { RailSectionId } from "../workspace-state";
import { TedcubDiceAvatar } from "./TedcubDiceAvatar";

interface ActivityRailProps {
  activeRail: RailSectionId;
  typingCount?: number;
  attentionCount?: number;
  schedulerEnabled?: boolean;
  schedulerActive?: boolean;
  scheduleIndicator?: ScheduleIndicatorState | null;
  health: HealthInfo | null;
  appUpdateState?: AppUpdateState | null;
  devReloading?: boolean;
  onSelectRail: (rail: RailSectionId) => void;
  onOpenScheduler?: () => void;
  onDevReload?: () => void;
  onOpenSettings: () => void;
}

/**
 * WeChat-aligned leftmost vertical Activity Rail (76px, directly on frosted baseplate).
 * - Width (76px) symmetrically frames the 3 macOS traffic lights (12..64px), leaving 12px
 *   clearance on both sides so the traffic lights never collide with the unified white card corner.
 * - Top: clean macOS traffic-light clearance (52px) + 36px rounded Tedcub brand avatar
 * - Primary nav: Chats, Contacts & optional Quick Tools (Schedules)
 * - Bottom: Unified Settings gear icon with live engine status dot
 */
export const ActivityRail = React.memo(function ActivityRail({
  activeRail,
  typingCount = 0,
  attentionCount = 0,
  schedulerEnabled = false,
  schedulerActive = false,
  scheduleIndicator = null,
  health,
  appUpdateState = null,
  devReloading = false,
  onSelectRail,
  onOpenScheduler,
  onDevReload,
  onOpenSettings,
}: ActivityRailProps) {
  const { t, language } = useAppPreferences();
  const isFramelessMac = isMacOsFramelessShell();

  const isLive = Boolean(health?.llm.mode && health.llm.mode !== "demo");
  const isDevMode = Boolean(health?.runtime?.isDevMode);
  const isBackendStale = Boolean(isDevMode && health?.runtime?.backendStale);
  const devReloadTooltip = isBackendStale
    ? language === "en"
      ? "Backend updated — click to restart core & refresh UI (⌘R)"
      : "检测到后端更新：点击自动平滑重启核心并刷新（⌘R）"
    : language === "en"
      ? "Dev Reload: check backend & refresh UI (⌘R)"
      : "开发版刷新：热检后端并重载界面（⌘R）";
  const showSettingsWarningDot = Boolean(health && !isLive);
  const hasAppUpdate =
    appUpdateState?.status === "available" ||
    appUpdateState?.status === "downloading" ||
    appUpdateState?.status === "verifying" ||
    appUpdateState?.status === "installing";
  const updateVersionLabel = appUpdateState?.release?.version
    ? `v${appUpdateState.release.version}`
    : "";
  const settingsTooltipParts: string[] = [t("sidebar.openSettings")];
  if (hasAppUpdate) {
    settingsTooltipParts.push(
      language === "en"
        ? `Update available ${updateVersionLabel}`.trim()
        : `有可用更新 ${updateVersionLabel}`.trim(),
    );
  }
  if (showSettingsWarningDot) {
    settingsTooltipParts.push(t("sidebar.demoMode"));
  }
  const settingsTooltip = settingsTooltipParts.join(" · ");
  const chatsTooltip =
    attentionCount > 0
      ? language === "en"
        ? `${t("rail.chats")} (${attentionCount} unread · click to jump)`
        : `${t("rail.chats")}（${attentionCount} 个新回复，点击直达）`
      : t("rail.chats");
  const scheduleDotTone = scheduleIndicator?.dotTone ?? null;
  const unreadExpiredCount = scheduleIndicator?.unreadExpiredCount ?? 0;
  const todayScheduleCount = scheduleIndicator?.todayCount ?? 0;
  const schedulesTooltip =
    unreadExpiredCount > 0
      ? language === "en"
        ? `${t("rail.schedules")} (${unreadExpiredCount} need attention)`
        : `${t("rail.schedules")}（${unreadExpiredCount} 条异常或逾期待处理）`
      : todayScheduleCount > 0
        ? language === "en"
          ? `${t("rail.schedules")} (${todayScheduleCount} due today)`
          : `${t("rail.schedules")}（今日 ${todayScheduleCount} 项待触发）`
        : t("rail.schedules");

  const navBtnCls = (active: boolean) =>
    `tedcub-rail-btn relative flex h-9 w-9 items-center justify-center rounded-[10px] transition outline-none focus:outline-none ${
      active ? "tedcub-rail-btn--active" : ""
    }`;

  return (
    <nav
      aria-label="Tedcub Robot Navigation"
      onMouseDown={handleFramelessTopbarMouseDown}
      className={`tedcub-activity-rail flex h-full w-[76px] shrink-0 select-none flex-col items-center justify-between pb-4 ${
        isFramelessMac ? "pt-[52px]" : "pt-4"
      }`}
    >
      {/* Top: Brand Avatar (Dice Easter Egg) + Tedcub Robot Micro-Badge + Primary Views */}
      <div className="flex flex-col items-center gap-2.5">
        <div className="flex flex-col items-center">
          <TedcubDiceAvatar language={language} />
          <span
            title={`${health?.app?.name || "Tedcub Robot"} ${health?.app?.displayVersion || "v0.8.1"}`}
            className="-mt-1 max-w-[68px] truncate rounded-full border border-sky-200/80 bg-sky-50/90 px-1.5 py-[1px] font-mono text-[9px] font-semibold tracking-tight text-sky-800 shadow-2xs"
          >
            {health?.app?.name || "Tedcub Robot"}
          </span>
        </div>

        {/* 1. Chats */}
        <button
          type="button"
          onClick={() => onSelectRail("chats")}
          title={chatsTooltip}
          aria-label={chatsTooltip}
          aria-pressed={activeRail === "chats"}
          className={navBtnCls(activeRail === "chats" && !schedulerActive)}
        >
          <MessageCircle className="h-[19px] w-[19px]" />
          {attentionCount > 0 ? (
            <span
              className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-orange-500"
              aria-hidden="true"
            />
          ) : typingCount > 0 ? (
            <span
              className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-emerald-500"
              aria-hidden="true"
            />
          ) : null}
        </button>

        {/* 2. Contacts */}
        <button
          type="button"
          onClick={() => onSelectRail("contacts")}
          title={t("rail.contacts")}
          aria-label={t("rail.contacts")}
          aria-pressed={activeRail === "contacts"}
          className={navBtnCls(activeRail === "contacts" && !schedulerActive)}
        >
          <Users className="h-[19px] w-[19px]" />
        </button>

        {/* 3. Schedules & Reminders (modular plugin quick entry) */}
        {schedulerEnabled && onOpenScheduler && (
          <button
            type="button"
            onClick={onOpenScheduler}
            title={schedulesTooltip}
            aria-label={schedulesTooltip}
            aria-pressed={schedulerActive}
            className={navBtnCls(schedulerActive)}
          >
            <AlarmClock className="h-[19px] w-[19px]" />
            {scheduleDotTone === "expired_unread" ? (
              <span
                data-schedule-dot="expired"
                className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-white/80"
                aria-hidden="true"
              />
            ) : scheduleDotTone === "today" ? (
              <span
                data-schedule-dot="today"
                className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-amber-500"
                aria-hidden="true"
              />
            ) : null}
          </button>
        )}
        {/* 4. Token Optimization (standalone savings & context strategy panel) */}
        <button
          type="button"
          onClick={() => onSelectRail("token-opt")}
          title={t("rail.tokenOpt")}
          aria-label={t("rail.tokenOpt")}
          aria-pressed={activeRail === "token-opt" && !schedulerActive}
          className={navBtnCls(activeRail === "token-opt" && !schedulerActive)}
        >
          <Gauge className="h-[19px] w-[19px]" />
        </button>

        {/* 5. Robot Debug & Run Console (isolated diagnostics, 4-layer faults, modular sensors & SOP) */}
        <button
          type="button"
          onClick={() => onSelectRail("robot-console")}
          title={language === "en" ? "Robot Debug Console" : "机器人运行调试控制台（流水/四层排错/传感器/SOP）"}
          aria-label={language === "en" ? "Robot Debug Console" : "机器人运行调试控制台"}
          aria-pressed={activeRail === "robot-console" && !schedulerActive}
          className={navBtnCls(activeRail === "robot-console" && !schedulerActive)}
        >
          <Terminal className="h-[19px] w-[19px]" />
        </button>
      </div>

      {/* Bottom: Dev Reload (dev source mode only) + Settings Gear */}
      <div className="flex flex-col items-center gap-2">
        {isDevMode && onDevReload && (
          <button
            type="button"
            disabled={devReloading}
            onClick={onDevReload}
            title={devReloadTooltip}
            aria-label={devReloadTooltip}
            className="tedcub-rail-btn relative flex h-9 w-9 items-center justify-center rounded-[10px] transition outline-none focus:outline-none disabled:opacity-60"
          >
            <RefreshCw className={`h-[18px] w-[18px] ${devReloading ? "animate-spin" : ""}`} />
            {isBackendStale && (
              <span
                className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-sky-500 ring-2 ring-white/80"
                aria-hidden="true"
              />
            )}
          </button>
        )}
        <button
          type="button"
          onClick={onOpenSettings}
          title={settingsTooltip}
          aria-label={t("rail.settings")}
          className="tedcub-rail-btn relative flex h-9 w-9 items-center justify-center rounded-[10px] transition outline-none focus:outline-none"
        >
          <Settings className="h-[19px] w-[19px]" />
          {hasAppUpdate && (
            <span
              data-settings-update-dot="true"
              title={
                language === "en"
                  ? `Software update ${updateVersionLabel}`.trim()
                  : `发现新版本 ${updateVersionLabel}`.trim()
              }
              className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-white/80"
            />
          )}
          {showSettingsWarningDot && (
            <span
              title={t("sidebar.demoMode")}
              className="absolute bottom-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-400"
            />
          )}
        </button>
      </div>
    </nav>
  );
});
