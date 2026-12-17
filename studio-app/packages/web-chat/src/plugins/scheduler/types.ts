import type { RightPaneTab } from "../right-pane-tabs";

export const SCHEDULER_PLUGIN_ID = "scheduler" as const;
export const SCHEDULER_TAB_ID = "plugin:scheduler" as const;

export function createSchedulerTab(
  room?: { id?: string; name?: string } | null,
  language: "en" | "zh-CN" = "zh-CN",
): RightPaneTab {
  const isEn = language === "en";
  return {
    id: SCHEDULER_TAB_ID,
    kind: "plugin",
    pluginId: SCHEDULER_PLUGIN_ID,
    title: isEn ? "Schedules" : "定时任务",
    subtitle: room?.name
      ? isEn
        ? `Reminders & tasks · ${room.name}`
        : `提醒与执行 · ${room.name}`
      : isEn
        ? "Notifications & executions"
        : "定时通知与定时执行",
    openedAt: Date.now(),
  };
}
