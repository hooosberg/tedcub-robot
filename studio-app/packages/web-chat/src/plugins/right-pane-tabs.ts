/**
 * Modular Right-Pane Tab Contract (Layer 1 Unified UI Host)
 *
 * The right pane acts as the single unified Chrome-like tabbed workspace host
 * inside the floating rounded card:
 * - Hosts built-in `artifact-preview` file/article/HTML/PDF/image Reader tabs.
 * - Hosts core `chat-info` ("聊天详情") inspector & member/group management tab.
 * - Hosts removable UI plugins (e.g. `squad-board` topology inspector, future extensions)
 *   straight into the exact same tab strip, resizer, and expand/collapse lifecycle.
 */

export type RightPaneTabKind = "artifact" | "plugin";

export const CHAT_INFO_PLUGIN_ID = "chat-info";
export const CHAT_INFO_TAB_ID = "system:chat-info";

export interface RightPaneTab {
  /** Stable unique tab id, e.g. `artifact:/abs/path`, `system:chat-info`, or `plugin:<pluginId>` */
  id: string;
  kind: RightPaneTabKind;
  /** Owner id (e.g. `artifact-preview`, `chat-info`, `squad-board`) */
  pluginId: string;
  title: string;
  subtitle?: string;
  /** Local file path or URL when `kind === "artifact"` */
  targetPath?: string;
  openedAt: number;
}

export function createChatInfoTab(
  room?: { name?: string; kind?: string; personas?: unknown[] } | null,
  language: "en" | "zh-CN" = "zh-CN",
): RightPaneTab {
  const isGroup = Boolean(
    room && (room.kind === "group" || (Array.isArray(room.personas) && room.personas.length > 1)),
  );
  const isEn = language === "en";
  return {
    id: CHAT_INFO_TAB_ID,
    kind: "plugin",
    pluginId: CHAT_INFO_PLUGIN_ID,
    title: isEn ? (isGroup ? "Group Info" : "Chat Details") : isGroup ? "聊天信息" : "聊天详情",
    subtitle: room?.name
      ? isEn
        ? `Current: ${room.name}`
        : `当前会话：${room.name}`
      : isEn
        ? "Members, groups & settings"
        : "成员管理、建群与会话设置",
    openedAt: Date.now(),
  };
}

export interface RightPaneRecentItem {
  id: string;
  kind: RightPaneTabKind;
  pluginId: string;
  title: string;
  subtitle?: string;
  targetPath?: string;
  lastOpenedAt: number;
}

const RIGHT_PANE_RECENT_STORAGE_KEY = "tedcub_right_pane_recent_v1";
const MAX_RECENT_ITEMS = 12;

export function inferTabTitle(targetPath: string, label?: string): string {
  if (/^data:image\//i.test(targetPath.trim())) {
    const cleanLabel = label?.trim();
    return cleanLabel && !/^data:image\//i.test(cleanLabel) ? cleanLabel : "Image";
  }
  const pickBase = (raw: string): string => {
    const clean = raw.trim().split(/[?#]/)[0].replace(/\/+$/, "");
    const base = clean.split("/").pop() || clean;
    if (raw.includes("/api/uploads/")) {
      return base.replace(/^\d{10,}_[a-z0-9]{4,}_/i, "") || base;
    }
    return base;
  };
  if (label && label.trim()) {
    const trimmed = label.trim();
    if (!trimmed.includes("/") && !trimmed.startsWith("file://")) {
      return trimmed;
    }
    return pickBase(trimmed);
  }
  return pickBase(targetPath);
}

export function createArtifactTab(targetPath: string, label?: string): RightPaneTab {
  const clean = targetPath.trim();
  return {
    id: `artifact:${clean}`,
    kind: "artifact",
    pluginId: "artifact-preview",
    title: inferTabTitle(clean, label),
    subtitle: clean,
    targetPath: clean,
    openedAt: Date.now(),
  };
}

export function loadRightPaneRecent(): RightPaneRecentItem[] {
  try {
    const raw = window.localStorage.getItem(RIGHT_PANE_RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RightPaneRecentItem =>
          Boolean(item) &&
          typeof item.id === "string" &&
          typeof item.title === "string" &&
          typeof item.pluginId === "string",
      )
      .slice(0, MAX_RECENT_ITEMS);
  } catch {
    return [];
  }
}

export function saveRightPaneRecent(items: RightPaneRecentItem[]): void {
  try {
    window.localStorage.setItem(
      RIGHT_PANE_RECENT_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_RECENT_ITEMS)),
    );
  } catch {
    // ignore storage quota errors
  }
}

export function recordRightPaneRecent(
  prev: RightPaneRecentItem[],
  tab: RightPaneTab,
): RightPaneRecentItem[] {
  const entry: RightPaneRecentItem = {
    id: tab.id,
    kind: tab.kind,
    pluginId: tab.pluginId,
    title: tab.title,
    subtitle: tab.subtitle,
    targetPath: tab.targetPath,
    lastOpenedAt: Date.now(),
  };
  const next = [entry, ...prev.filter((item) => item.id !== tab.id)].slice(0, MAX_RECENT_ITEMS);
  saveRightPaneRecent(next);
  return next;
}

export function removeRightPaneRecent(
  prev: RightPaneRecentItem[],
  id: string,
): RightPaneRecentItem[] {
  const next = prev.filter((item) => item.id !== id);
  saveRightPaneRecent(next);
  return next;
}
