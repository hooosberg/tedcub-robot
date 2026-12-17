import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Lock,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useAppPreferences } from "../preferences";
import {
  shellBridge,
  type OsPermissionCheckItem,
  type OsPrivacyPane,
  type OsShellInfo,
} from "../shell-bridge";

const FOLDER_PERM_IDS = new Set(["documents", "desktop", "downloads"]);

const PERM_GROUP_META: Record<
  string,
  {
    group: "files" | "desktop";
    shortZh: string;
    shortEn: string;
    labelZh: string;
    labelEn: string;
    detailDeniedZh: string;
    detailDeniedEn: string;
    privacyPane: OsPrivacyPane;
  }
> = {
  documents: {
    group: "files",
    shortZh: "文稿",
    shortEn: "Documents",
    labelZh: "文稿目录 (~/Documents)",
    labelEn: "Documents (~/Documents)",
    detailDeniedZh: "允许 AI 读取你授权的文稿文件",
    detailDeniedEn: "Allow AI to read files in Documents",
    privacyPane: "files_and_folders",
  },
  desktop: {
    group: "files",
    shortZh: "桌面",
    shortEn: "Desktop",
    labelZh: "桌面目录 (~/Desktop)",
    labelEn: "Desktop (~/Desktop)",
    detailDeniedZh: "允许 AI 读取你放在桌面的文件",
    detailDeniedEn: "Allow AI to read files on Desktop",
    privacyPane: "files_and_folders",
  },
  downloads: {
    group: "files",
    shortZh: "下载",
    shortEn: "Downloads",
    labelZh: "下载目录 (~/Downloads)",
    labelEn: "Downloads (~/Downloads)",
    detailDeniedZh: "允许 AI 读取下载目录中的安装包或素材",
    detailDeniedEn: "Allow AI to read files in Downloads",
    privacyPane: "files_and_folders",
  },
  full_disk_access: {
    group: "files",
    shortZh: "完全磁盘访问",
    shortEn: "Full Disk Access",
    labelZh: "完全磁盘访问",
    labelEn: "Full Disk Access",
    detailDeniedZh: "跨目录检索或访问受保护路径时建议开启",
    detailDeniedEn: "Recommended for cross-folder search and protected paths",
    privacyPane: "full_disk_access",
  },
  accessibility: {
    group: "desktop",
    shortZh: "辅助功能",
    shortEn: "Accessibility",
    labelZh: "辅助功能",
    labelEn: "Accessibility",
    detailDeniedZh: "AI 操控本机桌面应用、点击与输入时需要",
    detailDeniedEn: "Required for AI to click, type, and inspect desktop apps",
    privacyPane: "accessibility",
  },
  screen_recording: {
    group: "desktop",
    shortZh: "屏幕录制",
    shortEn: "Screen Recording",
    labelZh: "屏幕录制",
    labelEn: "Screen Recording",
    detailDeniedZh: "AI 查看屏幕画面定位元素时需要（首次开启需重开应用）",
    detailDeniedEn: "Required for AI to see the screen (reopen app after enabling)",
    privacyPane: "screen_recording",
  },
};

const CANONICAL_ORDER = [
  "documents",
  "desktop",
  "downloads",
  "full_disk_access",
  "accessibility",
  "screen_recording",
];

export function MacOsPermissionsSection({ active = true }: { active?: boolean }) {
  const { language } = useAppPreferences();
  const isZh = language === "zh-CN";
  const [shellInfo, setShellInfo] = useState<OsShellInfo | null>(null);
  const [osPerms, setOsPerms] = useState<OsPermissionCheckItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyPermId, setBusyPermId] = useState<string | null>(null);
  const [installingApp, setInstallingApp] = useState(false);
  const [expandedWhenAllGranted, setExpandedWhenAllGranted] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  const refreshOsPermissionsOnly = useCallback(async () => {
    try {
      const perms = await shellBridge.checkOsPermissions();
      setOsPerms(perms);
    } catch {
      // Ignore silent refresh error
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [info, perms] = await Promise.all([
        shellBridge.getShellInfo(),
        shellBridge.checkOsPermissions(),
      ]);
      setShellInfo(info);
      setOsPerms(perms);
      setInlineNotice(null);
    } catch (err) {
      setInlineNotice((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) {
      void loadAll();
    }
  }, [active, loadAll]);

  // Zero-polling auto-refresh when returning from macOS System Settings
  useEffect(() => {
    if (!active) return;
    const onFocusRefresh = () => {
      void refreshOsPermissionsOnly();
    };
    window.addEventListener("tedcub:window-focus", onFocusRefresh);
    window.addEventListener("focus", onFocusRefresh);
    return () => {
      window.removeEventListener("tedcub:window-focus", onFocusRefresh);
      window.removeEventListener("focus", onFocusRefresh);
    };
  }, [active, refreshOsPermissionsOnly]);

  const normalizedPerms = useMemo(() => {
    const byId = new Map<string, OsPermissionCheckItem>();
    for (const item of osPerms) {
      byId.set(item.id, item);
    }
    const ordered: OsPermissionCheckItem[] = [];
    for (const id of CANONICAL_ORDER) {
      const existing = byId.get(id);
      const meta = PERM_GROUP_META[id];
      if (existing) {
        ordered.push({
          ...existing,
          label: isZh ? meta.labelZh : meta.labelEn,
          privacyPane: existing.privacyPane || meta.privacyPane,
        });
      } else if (shellInfo?.isNativeDesktop) {
        // Older native shell fallback: keep unknown/pending items visible so users see the full list
        ordered.push({
          id,
          label: isZh ? meta.labelZh : meta.labelEn,
          status: "unknown",
          detail: isZh ? meta.detailDeniedZh : meta.detailDeniedEn,
          privacyPane: meta.privacyPane,
        });
      }
    }
    // Append any extra items returned by future native shells
    for (const item of osPerms) {
      if (!CANONICAL_ORDER.includes(item.id)) {
        ordered.push(item);
      }
    }
    return ordered;
  }, [osPerms, shellInfo?.isNativeDesktop, isZh]);

  const grantedCount = normalizedPerms.filter((p) => p.status === "granted").length;
  const totalCount = normalizedPerms.length;
  const allGranted = totalCount > 0 && grantedCount === totalCount;

  const grantedItems = normalizedPerms.filter((p) => p.status === "granted");
  const pendingItems = normalizedPerms.filter((p) => p.status !== "granted");

  const handleInstallToApplications = async () => {
    setInstallingApp(true);
    setInlineNotice(null);
    try {
      const res = await shellBridge.installToApplications(false);
      if (res.ok) {
        const info = await shellBridge.getShellInfo();
        setShellInfo(info);
      } else {
        setInlineNotice(
          isZh
            ? `安装到应用程序失败：${res.error || "未知错误"}`
            : `Failed to install to Applications: ${res.error || "Unknown error"}`,
        );
      }
    } finally {
      setInstallingApp(false);
    }
  };

  const handleGrantItem = async (item: OsPermissionCheckItem) => {
    if (busyPermId) return;
    setBusyPermId(item.id);
    setInlineNotice(null);
    try {
      if (FOLDER_PERM_IDS.has(item.id)) {
        const perms = await shellBridge.requestFolderPermissions();
        setOsPerms(perms);
        const updated = perms.find((p) => p.id === item.id);
        if (updated?.status !== "granted") {
          await shellBridge.openPermissionAssistant("files_and_folders");
          setInlineNotice(
            isZh
              ? "若此前拒绝过系统弹窗，请在刚打开的「文件和文件夹」设置中勾选或拖入 Tedcub。"
              : "If previously denied, enable or drag Tedcub into Privacy & Security → Files and Folders.",
          );
        }
        return;
      }

      const pane: OsPrivacyPane = item.privacyPane || "full_disk_access";
      if (shellInfo?.isNativeDesktop) {
        const res = await shellBridge.openPermissionAssistant(pane);
        if (!res.openedSettings) {
          await shellBridge.openSystemPrivacy(pane);
        }
      } else {
        const ok = await shellBridge.openSystemPrivacy(pane);
        if (!ok) {
          setInlineNotice(
            isZh
              ? "请在原生 Tedcub Robot 桌面窗口中完成系统授权。"
              : "Complete system authorization inside the native Tedcub Robot window.",
          );
        }
      }
    } finally {
      setBusyPermId(null);
    }
  };

  const isMac =
    shellInfo?.platform === "macos" ||
    (typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent));

  if (!isMac) return null;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
            <Lock className="h-4 w-4 text-slate-500" />
            <span>{isZh ? "本机系统权限（macOS）" : "macOS System Permissions"}</span>
            {shellInfo?.isNativeDesktop && totalCount > 0 && (
              <span
                className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                  allGranted
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-amber-50 text-amber-700"
                }`}
              >
                {grantedCount}/{totalCount}
              </span>
            )}
          </h3>
          <p className="mt-0.5 text-[12px] text-slate-500">
            {isZh
              ? "提前列出文件访问与桌面操控所需的系统权限，按需点击「去授权」即可；在系统设置勾选后切回窗口会自动刷新。"
              : "System permissions for file access and desktop control. Click Grant on any item; status refreshes automatically when you return."}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {shellInfo?.isNativeDesktop && !shellInfo.isInApplications && (
            <button
              type="button"
              disabled={installingApp}
              onClick={() => void handleInstallToApplications()}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
            >
              <Download className="h-3 w-3" />
              <span>
                {installingApp
                  ? isZh
                    ? "安装中…"
                    : "Installing…"
                  : isZh
                    ? "移至应用程序"
                    : "Move to /Applications"}
              </span>
            </button>
          )}
          {shellInfo?.isNativeDesktop && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAll()}
              title={isZh ? "刷新权限状态" : "Refresh status"}
              aria-label={isZh ? "刷新权限状态" : "Refresh status"}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          )}
        </div>
      </div>

      {inlineNotice && (
        <div className="rounded-xl bg-slate-100/90 px-3 py-2 text-[11.5px] leading-relaxed text-slate-600">
          {inlineNotice}
        </div>
      )}

      {!shellInfo?.isNativeDesktop ? (
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-3 text-[12px] text-slate-500">
          {isZh
            ? "当前为浏览器视图，本机系统权限需在原生 Tedcub Robot 桌面窗口中检测与授权。"
            : "System permission checks are available inside the native Tedcub Robot desktop window."}
        </div>
      ) : allGranted && !expandedWhenAllGranted ? (
        <button
          type="button"
          onClick={() => setExpandedWhenAllGranted(true)}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-3.5 py-2.5 text-left transition hover:bg-emerald-50"
        >
          <span className="flex items-center gap-2 text-[12.5px] font-medium text-emerald-800">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>
              {isZh
                ? "本机系统权限已全部就绪（文件访问 · 辅助功能 · 屏幕录制）"
                : "All macOS permissions are ready (Files · Accessibility · Screen Recording)"}
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-700">
            <span>{isZh ? "查看明细" : "Details"}</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </span>
        </button>
      ) : (
        <div className="space-y-2.5 rounded-xl border border-slate-200/90 bg-slate-50/60 p-3">
          {/* Compact green chips for already-granted items */}
          {grantedItems.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/90 px-3 py-2 ring-1 ring-slate-200/70">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-400">
                  {isZh ? "已授权：" : "Granted:"}
                </span>
                {grantedItems.map((item) => {
                  const meta = PERM_GROUP_META[item.id];
                  const shortLabel = meta
                    ? isZh
                      ? meta.shortZh
                      : meta.shortEn
                    : item.label;
                  return (
                    <span
                      key={item.id}
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700"
                    >
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
                      <span>{shortLabel}</span>
                    </span>
                  );
                })}
              </div>
              {allGranted && (
                <button
                  type="button"
                  onClick={() => setExpandedWhenAllGranted(false)}
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                >
                  <span>{isZh ? "收起" : "Collapse"}</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Actionable pending items with single "Grant" action */}
          {pendingItems.length > 0 && (
            <div className="space-y-1.5">
              {pendingItems.map((item) => {
                const meta = PERM_GROUP_META[item.id];
                const isBusy = busyPermId === item.id;
                const detailText =
                  meta && item.status !== "granted"
                    ? isZh
                      ? meta.detailDeniedZh
                      : meta.detailDeniedEn
                    : item.detail;
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2.5 ring-1 ring-slate-200/80"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[12.5px] font-medium text-slate-900">
                            {item.label}
                          </span>
                          {meta?.group === "desktop" && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                              {isZh ? "桌面操控" : "Desktop"}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] leading-snug text-slate-500">
                          {detailText}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleGrantItem(item)}
                      className="shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11.5px] font-medium text-slate-800 transition hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {isBusy ? (isZh ? "打开中…" : "Opening…") : isZh ? "去授权" : "Grant"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
