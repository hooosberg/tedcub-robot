import React, { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  FolderOpen,
  FolderPlus,
  History,
  Link2,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  AuthAuditEntry,
  PermissionAction,
  PermissionProfilePreset,
  ToolCapability,
} from "@chat-sop/harness-auth";
import { api, type RoomAuthSnapshot, type VirtualRoom } from "../api";
import { useAppPreferences } from "../preferences";
import { shellBridge, type OsShellInfo } from "../shell-bridge";

const PRESET_CARDS: Array<{
  id: PermissionProfilePreset;
  titleEn: string;
  titleZh: string;
  descEn: string;
  descZh: string;
}> = [
  {
    id: "readonly",
    titleEn: "Read-Only",
    titleZh: "只读观察",
    descEn: "Read & analyze only; blocks edits, asks before commands.",
    descZh: "允许读取与分析，禁止修改文件，终端与扩展工具需确认。",
  },
  {
    id: "workspace",
    titleEn: "Ask to Act",
    titleZh: "审批执行",
    descEn: "Safe reads auto-allow; edits & commands ask for confirmation.",
    descZh: "读取与安全查询放行，改文件、跑命令或跨目录时弹窗确认。",
  },
  {
    id: "full-auto",
    titleEn: "Full Auto",
    titleZh: "全自动",
    descEn: "Auto-runs non-destructive actions; keeps sensitive guards.",
    descZh: "非高危操作免弹窗自动执行，仍硬拦截敏感路径与破坏性命令。",
  },
];

const CAPABILITY_ROWS: Array<{
  key: ToolCapability;
  labelEn: string;
  labelZh: string;
  descEn: string;
  descZh: string;
}> = [
  {
    key: "read",
    labelEn: "Read Files & Folders (read)",
    labelZh: "读取文件与目录 (read)",
    descEn: "Read file contents, list directories, and search text",
    descZh: "查看文件内容、目录列表、全文搜索",
  },
  {
    key: "edit",
    labelEn: "Write & Edit Files (edit)",
    labelZh: "写入与修改文件 (edit)",
    descEn: "Create, modify, or replace local file contents",
    descZh: "创建、编辑、替换本地文件内容",
  },
  {
    key: "bash",
    labelEn: "Run Shell Commands (bash)",
    labelZh: "执行终端命令 (bash)",
    descEn: "Execute terminal commands, scripts, or local CLIs",
    descZh: "运行命令行脚本或系统工具",
  },
  {
    key: "web",
    labelEn: "Web Search & Fetch (web)",
    labelZh: "联网检索 (web)",
    descEn: "Search the web or fetch external URLs",
    descZh: "搜索网页、抓取外部链接内容",
  },
  {
    key: "mcp",
    labelEn: "MCP & External Tools (mcp)",
    labelZh: "MCP / 扩展工具 (mcp)",
    descEn: "Invoke connected external MCP servers and skills",
    descZh: "调用外部挂载的 MCP 或技能插件",
  },
  {
    key: "external_directory",
    labelEn: "Unpinned Directory Access",
    labelZh: "范围外目录访问",
    descEn: "Access host paths outside this chat's focused & pinned folders",
    descZh: "访问本聊天聚焦目录与白名单以外的本机路径",
  },
];

const ACTION_OPTIONS: Array<{ value: PermissionAction; labelEn: string; labelZh: string }> = [
  { value: "allow", labelEn: "Allow", labelZh: "允许" },
  { value: "ask", labelEn: "Ask", labelZh: "每次询问" },
  { value: "deny", labelEn: "Deny", labelZh: "禁止" },
];

export function RoomAuthModal({
  open,
  room,
  onOpenChange,
  onRoomUpdated,
  allRooms,
}: {
  /** Used only to show friendly names for `room_read:<id>` (老板 @ 过的房间). */
  allRooms?: VirtualRoom[];
  open: boolean;
  room: VirtualRoom | null;
  onOpenChange: (open: boolean) => void;
  onRoomUpdated?: (room: VirtualRoom) => void;
}) {
  const { language } = useAppPreferences();
  const isZh = language === "zh-CN";
  const [snapshot, setSnapshot] = useState<RoomAuthSnapshot | null>(null);
  const [audit, setAudit] = useState<AuthAuditEntry[]>([]);
  const [shellInfo, setShellInfo] = useState<OsShellInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newDirInput, setNewDirInput] = useState("");
  const [showAudit, setShowAudit] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  const loadRoomAuth = useCallback(async () => {
    if (!room?.id) return;
    setLoading(true);
    try {
      const [res, info] = await Promise.all([
        api.getRoomAuth(room.id),
        shellBridge.getShellInfo(),
      ]);
      setSnapshot(res.snapshot);
      setAudit(res.audit || []);
      setShellInfo(info);
      setInlineNotice(null);
    } catch (err) {
      setInlineNotice((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [room?.id]);

  useEffect(() => {
    if (open && room?.id) {
      void loadRoomAuth();
    }
  }, [open, room?.id, loadRoomAuth]);

  const applyPatch = async (patch: Parameters<typeof api.updateRoomAuth>[1]) => {
    if (!room?.id) return;
    setSaving(true);
    setInlineNotice(null);
    try {
      const res = await api.updateRoomAuth(room.id, patch);
      setSnapshot(res.snapshot);
      setAudit(res.audit || []);
      if (res.room) {
        onRoomUpdated?.(res.room);
      }
    } catch (err) {
      setInlineNotice((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handlePickNativeDirectory = async () => {
    const picked = await shellBridge.pickDirectory(
      isZh ? "选择仅授权给当前聊天的文件夹" : "Choose a folder for this chat only",
    );
    if (!picked) return;
    await applyPatch({ addDirectory: picked });
  };

  const handleAddDirectory = async (dirPath: string) => {
    const clean = dirPath.trim();
    if (!clean) return;
    await applyPatch({ addDirectory: clean });
    setNewDirInput("");
  };

  const policy = snapshot?.effectivePolicy;
  const authState = snapshot?.authState;
  const explicitDirs = authState?.allowedDirectories || [];
  const focusedDirs = snapshot?.focusedDirs || [];
  const sessionGrants = snapshot?.sessionGrants || [];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-40 bg-slate-900/28" />
        <Dialog.Content
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="tedcub-dialog-content fixed left-1/2 top-1/2 z-50 flex max-h-[86vh] w-[94vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white">
                <Shield className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <Dialog.Title className="truncate text-base font-semibold text-slate-900">
                  {isZh
                    ? `本聊天权限 · ${room?.name || "当前对话"}`
                    : `Chat Permissions · ${room?.name || "Current Chat"}`}
                </Dialog.Title>
                <p className="text-[11px] text-slate-500">
                  {isZh
                    ? "仅对当前聊天与派发任务生效，随聊天状态持久保存，不影响其他聊天"
                    : "Applies strictly to this chat and its tasks without affecting global defaults"}
                </p>
              </div>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5 text-xs">
            {inlineNotice && (
              <div className="rounded-xl bg-slate-100 px-3.5 py-2 text-[11.5px] leading-relaxed text-slate-600">
                {inlineNotice}
              </div>
            )}

            {loading && !snapshot ? (
              <div className="py-10 text-center text-slate-400">
                {isZh ? "正在加载本聊天授权状态…" : "Loading chat authorization state…"}
              </div>
            ) : snapshot && policy && authState ? (
              <>
                {snapshot.inheritedFromGroupId && (
                  <div className="flex items-center gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3.5 py-2 text-[11px] text-indigo-800">
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {isZh
                        ? "当前正继承所属群聊的权限策略；若在此微调，将转为本单聊独立配置。"
                        : "Currently inheriting permissions from its parent group; edits here specialize this chat."}
                    </span>
                  </div>
                )}

                {/* 1. Preset Level */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="font-semibold text-slate-800">
                      {isZh ? "1. 本聊天权限档位" : "1. Chat Permission Preset"}
                    </h3>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void applyPatch({ reset: true })}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>{isZh ? "恢复初始默认" : "Reset to default"}</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {PRESET_CARDS.map((card) => {
                      const active = authState.preset === card.id;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          disabled={saving}
                          onClick={() => void applyPatch({ preset: card.id })}
                          className={`rounded-xl border p-3 text-left transition ${
                            active
                              ? "border-slate-900 bg-slate-900 text-white shadow-sm"
                              : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
                          }`}
                        >
                          <div className="text-xs font-semibold">
                            {isZh ? card.titleZh : card.titleEn}
                          </div>
                          <p
                            className={`mt-1.5 text-[11px] leading-relaxed ${
                              active ? "text-slate-200" : "text-slate-500"
                            }`}
                          >
                            {isZh ? card.descZh : card.descEn}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* 2. Live Chat State Linkage */}
                <section className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                        <Link2 className="h-3.5 w-3.5 text-blue-600" />
                        <span>
                          {isZh
                            ? "2. 当下状态联动（自动关联本聊天聚焦目录）"
                            : "2. Live State Linkage (Auto-Bind Focused Folders)"}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {isZh
                          ? "根据本聊天当前打开的文件资产、聚焦项目与目标状态，自动将该聊天的工作根目录纳入允许范围。"
                          : "Automatically scopes allowed directories to the project folders referenced in this chat's current state."}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      disabled={saving}
                      aria-checked={authState.autoBindFocusDir !== false}
                      onClick={() =>
                        void applyPatch({ autoBindFocusDir: authState.autoBindFocusDir === false })
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition disabled:opacity-50 ${
                        authState.autoBindFocusDir !== false ? "bg-emerald-500" : "bg-slate-200"
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                          authState.autoBindFocusDir !== false
                            ? "translate-x-5"
                            : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>

                  {authState.autoBindFocusDir !== false && (
                    <div className="mt-2.5 space-y-1">
                      {focusedDirs.length === 0 ? (
                        <div className="text-[11px] text-slate-400">
                          {isZh
                            ? "当前对话尚未聚焦到具体本地项目目录（一旦提及或操作具体项目文件将自动联动）。"
                            : "No concrete project folder linked to this chat's current state yet."}
                        </div>
                      ) : (
                        focusedDirs.map((dir) => (
                          <div
                            key={dir}
                            className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 ring-1 ring-slate-200/80"
                          >
                            <span
                              className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-700"
                              title={dir}
                            >
                              {dir}
                            </span>
                            <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                              {isZh ? "状态联动" : "State-linked"}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>

                {/* 3. Per-Chat Capability Rules */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="font-semibold text-slate-800">
                      {isZh ? "3. 本聊天能力开关" : "3. Capability Rules (This Chat)"}
                    </h3>
                    <span className="text-[11px] text-slate-400">
                      {policy.sandboxMode} · {policy.approvalPolicy}
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {CAPABILITY_ROWS.map((row) => {
                      const current = policy.capabilities[row.key] || "ask";
                      return (
                        <div
                          key={row.key}
                          className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-slate-800">
                              {isZh ? row.labelZh : row.labelEn}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {isZh ? row.descZh : row.descEn}
                            </div>
                          </div>
                          <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
                            {ACTION_OPTIONS.map((opt) => {
                              const selected = current === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  disabled={saving}
                                  onClick={() =>
                                    void applyPatch({
                                      capabilities: { [row.key]: opt.value },
                                    })
                                  }
                                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                                    selected
                                      ? opt.value === "deny"
                                        ? "bg-rose-600 text-white shadow-2xs"
                                        : opt.value === "allow"
                                          ? "bg-emerald-600 text-white shadow-2xs"
                                          : "bg-slate-900 text-white shadow-2xs"
                                      : "text-slate-600 hover:text-slate-900"
                                  }`}
                                >
                                  {isZh ? opt.labelZh : opt.labelEn}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* 4. Per-Chat Explicit Allowed Directories */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="font-semibold text-slate-800">
                      {isZh ? "4. 本聊天专属允许目录（可选）" : "4. Pinned Folders for This Chat"}
                    </h3>
                    {shellInfo?.isNativeDesktop && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handlePickNativeDirectory()}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800"
                      >
                        <FolderPlus className="h-3.5 w-3.5" />
                        <span>{isZh ? "选择文件夹" : "Choose Folder"}</span>
                      </button>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200 p-3">
                    {explicitDirs.length === 0 ? (
                      <div className="py-2 text-[11px] text-slate-400">
                        {isZh
                          ? "暂未手动固定额外目录；访问其他目录时会在本聊天弹窗确认，或由上方状态联动自动识别。"
                          : "No manually pinned folders yet. Outside paths prompt in this chat or follow state linkage."}
                      </div>
                    ) : (
                      <div className="mb-2.5 space-y-1.5">
                        {explicitDirs.map((dir) => (
                          <div
                            key={dir}
                            className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5"
                          >
                            <span
                              className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-700"
                              title={dir}
                            >
                              {dir}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {shellInfo?.isNativeDesktop && (
                                <button
                                  type="button"
                                  onClick={() => void shellBridge.revealInFileManager(dir)}
                                  title={isZh ? "在访达中显示" : "Reveal in Finder"}
                                  className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                                >
                                  <FolderOpen className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void applyPatch({ removeDirectory: dir })}
                                title={isZh ? "移除目录" : "Remove folder"}
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleAddDirectory(newDirInput);
                      }}
                      className="flex gap-2"
                    >
                      <input
                        value={newDirInput}
                        onChange={(e) => setNewDirInput(e.target.value)}
                        placeholder={
                          isZh
                            ? "输入仅限本聊天访问的文件夹路径…"
                            : "Enter a folder path for this chat…"
                        }
                        className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-slate-400"
                      />
                      <button
                        type="submit"
                        disabled={saving || !newDirInput.trim()}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      >
                        {isZh ? "添加" : "Add"}
                      </button>
                    </form>
                  </div>
                </section>

                {/* 5. Persisted In-Chat Session Grants */}
                {sessionGrants.length > 0 && (
                  <section className="rounded-xl border border-slate-200 p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-semibold text-slate-800">
                        {isZh
                          ? `5. 本聊天已记忆的同类放行（${sessionGrants.length}）`
                          : `5. Remembered Chat Grants (${sessionGrants.length})`}
                      </span>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void applyPatch({ clearSessionGrants: true })}
                        className="rounded-lg border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-rose-50 hover:text-rose-600"
                      >
                        {isZh ? "清空记忆放行" : "Clear grants"}
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {sessionGrants.map((g) => {
                        if (g.startsWith("room_read:")) {
                          const rid = g.slice("room_read:".length);
                          const label = allRooms?.find((r) => r.id === rid)?.name || (isZh ? "已删除的房间" : "Deleted chat");
                          return (
                            <span
                              key={g}
                              className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-[11px] text-sky-700 ring-1 ring-sky-200/80"
                            >
                              {isZh ? `可查看：${label}` : `Can read: ${label}`}
                              <button
                                type="button"
                                disabled={saving}
                                title={isZh ? "撤销这条授权" : "Revoke"}
                                onClick={() => void applyPatch({ removeSessionGrant: g })}
                                className="rounded px-0.5 text-sky-500 hover:bg-sky-100 hover:text-rose-600"
                              >
                                ×
                              </button>
                            </span>
                          );
                        }
                        return (
                          <span
                            key={g}
                            className="rounded-md bg-emerald-50 px-2 py-0.5 font-mono text-[10.5px] text-emerald-700 ring-1 ring-emerald-200/80"
                          >
                            {g}
                          </span>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* 6. Recent Room Audit Log */}
                <section>
                  <button
                    type="button"
                    onClick={() => setShowAudit((v) => !v)}
                    className="flex w-full items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2.5 text-left hover:bg-slate-50"
                  >
                    <span className="flex items-center gap-2 font-medium text-slate-700">
                      <History className="h-3.5 w-3.5 text-slate-500" />
                      <span>
                        {isZh
                          ? `本聊天近期授权审计（${audit.length}）`
                          : `Chat Authorization Audit (${audit.length})`}
                      </span>
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {showAudit ? (isZh ? "收起" : "Hide") : isZh ? "展开" : "Show"}
                    </span>
                  </button>
                  {showAudit && (
                    <div className="mt-2 max-h-44 space-y-1.5 overflow-y-auto rounded-xl border border-slate-200 p-2.5">
                      {audit.length === 0 ? (
                        <div className="py-3 text-center text-[11px] text-slate-400">
                          {isZh ? "本聊天暂无工具授权记录" : "No authorization audit entries in this chat yet"}
                        </div>
                      ) : (
                        audit.map((a) => (
                          <div
                            key={a.id}
                            className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px]"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                {a.allowed ? (
                                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                ) : (
                                  <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                                )}
                                <span className="font-medium text-slate-800">{a.title}</span>
                                <span className="font-mono text-[10px] text-slate-400">
                                  {a.source}
                                </span>
                              </div>
                              {a.detail && (
                                <div className="mt-0.5 truncate font-mono text-[10.5px] text-slate-500">
                                  {a.detail}
                                </div>
                              )}
                              <div className="text-[10.5px] text-slate-400">{a.reason}</div>
                            </div>
                            <span className="shrink-0 font-mono text-[10px] text-slate-400">
                              {a.timestamp.slice(11, 19)}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>
              </>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
