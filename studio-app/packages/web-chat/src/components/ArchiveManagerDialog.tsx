import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckSquare,
  Download,
  Loader2,
  MessageSquareText,
  MoreHorizontal,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  api,
  type ChatArchiveStats,
  type ChatDatasetRecord,
  type Persona,
  type TrashCharacterItem,
  type VirtualRoom,
} from "../api";
import { useAppPreferences } from "../preferences";
import { GroupAvatarGrid, PersonaAvatar } from "./PersonaAvatar";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTs(iso?: string | null): string {
  if (!iso) return "-";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso.replace("T", " ").slice(0, 16);
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

const ARCHIVE_PAGE_SIZE = 50;
const PREVIEW_WINDOW_HOURS = 24 * 365 * 10;

type ConfirmAction =
  | { kind: "clear_all_chats" }
  | { kind: "purge_all" }
  | { kind: "purge_selected"; items: TrashCharacterItem[] };

export function ArchiveManagerDialog({
  open,
  onOpenChange,
  onRestoredFromTrash,
  onAllChatsCleared,
  activeChatCount = 0,
  embedded = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRestoredFromTrash: (
    rooms: VirtualRoom[],
    restoredRoom: VirtualRoom,
    personas: Persona[],
  ) => void;
  onAllChatsCleared?: (rooms: VirtualRoom[], personas: Persona[]) => void;
  activeChatCount?: number;
  embedded?: boolean;
}) {
  const { language, t } = useAppPreferences();

  // Storage footprint metadata
  const [dbMeta, setDbMeta] = useState<Pick<ChatArchiveStats, "dbFileName" | "dbSizeBytes"> | null>(
    null,
  );

  // Trash list state
  const [trashItems, setTrashItems] = useState<TrashCharacterItem[]>([]);
  const [trashTotal, setTrashTotal] = useState(0);
  const [trashHasMore, setTrashHasMore] = useState(false);
  const [trashNextCursor, setTrashNextCursor] = useState<number | null>(null);
  const [loadingTrash, setLoadingTrash] = useState(false);
  const [trashQuery, setTrashQuery] = useState("");

  // Read-only chat history preview state
  const [previewItem, setPreviewItem] = useState<TrashCharacterItem | null>(null);
  const [previewRecords, setPreviewRecords] = useState<ChatDatasetRecord[]>([]);
  const [previewHasMore, setPreviewHasMore] = useState(false);
  const [previewNextBeforeTs, setPreviewNextBeforeTs] = useState<number | null>(null);
  const [previewNextBeforeId, setPreviewNextBeforeId] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedTrashIds, setSelectedTrashIds] = useState<Set<string>>(() => new Set());
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [trashContextMenu, setTrashContextMenu] = useState<{
    x: number;
    y: number;
    item: TrashCharacterItem;
  } | null>(null);

  const visibleTrashItems = useMemo(() => {
    const q = trashQuery.trim().toLowerCase();
    if (!q) return trashItems;
    return trashItems.filter((item) => {
      if (item.name.toLowerCase().includes(q)) return true;
      return item.personas.some(
        (p) => p.name.toLowerCase().includes(q) || (p.role || "").toLowerCase().includes(q),
      );
    });
  }, [trashItems, trashQuery]);

  const orderedPreviewRecords = useMemo(() => {
    return [...previewRecords].sort((a, b) => {
      const ta = Date.parse(a.createdAt || "") || 0;
      const tb = Date.parse(b.createdAt || "") || 0;
      if (ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });
  }, [previewRecords]);

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedTrashIds(new Set());
  };

  const toggleTrashSelect = (id: string) => {
    setSelectedTrashIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!trashContextMenu) return;
    const close = () => setTrashContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTrashContextMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [trashContextMenu]);

  useEffect(() => {
    if (!selectMode) return;
    const alive = new Set(trashItems.map((item) => item.id));
    setSelectedTrashIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (alive.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [trashItems, selectMode]);

  const loadTrashFirstPage = useCallback(async () => {
    setLoadingTrash(true);
    try {
      const [sRes, dRes] = await Promise.all([
        api.getArchiveStats(),
        api.listDeletedRooms({ limit: ARCHIVE_PAGE_SIZE }),
      ]);
      setDbMeta({
        dbFileName: sRes.stats.dbFileName,
        dbSizeBytes: sRes.stats.dbSizeBytes,
      });
      setTrashItems(dRes.deletedRooms);
      setTrashTotal(dRes.totalCount ?? dRes.deletedRooms.length);
      setTrashHasMore(Boolean(dRes.hasMore));
      setTrashNextCursor(dRes.nextBeforeTs ?? null);
      setInlineNotice(null);
    } catch (err) {
      setInlineNotice(
        language === "en"
          ? `Failed to load Trash: ${(err as Error).message}`
          : `读取回收站失败：${(err as Error).message}`,
      );
    } finally {
      setLoadingTrash(false);
    }
  }, []);

  const loadMoreTrash = async () => {
    if (!trashHasMore || trashNextCursor === null || loadingTrash) return;
    setLoadingTrash(true);
    try {
      const dRes = await api.listDeletedRooms({
        beforeTs: trashNextCursor,
        limit: ARCHIVE_PAGE_SIZE,
      });
      setTrashItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const next = dRes.deletedRooms.filter((item) => !seen.has(item.id));
        return [...prev, ...next];
      });
      setTrashHasMore(Boolean(dRes.hasMore));
      setTrashNextCursor(dRes.nextBeforeTs ?? null);
    } catch (err) {
      setInlineNotice(
        language === "en"
          ? `Failed to load more: ${(err as Error).message}`
          : `加载更多失败：${(err as Error).message}`,
      );
    } finally {
      setLoadingTrash(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setPreviewItem(null);
    void loadTrashFirstPage();
  }, [open, loadTrashFirstPage]);

  const openHistoryPreview = async (item: TrashCharacterItem) => {
    setPreviewItem(item);
    setPreviewRecords([]);
    setPreviewHasMore(false);
    setPreviewNextBeforeTs(null);
    setPreviewNextBeforeId(null);
    setLoadingPreview(true);
    setInlineNotice(null);
    try {
      const dsRes = await api.queryDataset({
        roomId: item.id,
        limit: ARCHIVE_PAGE_SIZE,
        windowHours: PREVIEW_WINDOW_HOURS,
        includeDeleted: true,
      });
      setPreviewRecords(dsRes.records);
      setPreviewHasMore(Boolean(dsRes.hasMore));
      setPreviewNextBeforeTs(dsRes.nextBeforeTs ?? null);
      setPreviewNextBeforeId(dsRes.nextBeforeId ?? null);
    } catch (err) {
      setInlineNotice(
        language === "en"
          ? `Failed to load history: ${(err as Error).message}`
          : `读取聊天记录失败：${(err as Error).message}`,
      );
    } finally {
      setLoadingPreview(false);
    }
  };

  const loadOlderPreviewRecords = async () => {
    if (!previewItem || !previewHasMore || previewNextBeforeTs === null || loadingPreview) return;
    setLoadingPreview(true);
    try {
      const dsRes = await api.queryDataset({
        roomId: previewItem.id,
        beforeTs: previewNextBeforeTs,
        beforeId: previewNextBeforeId || undefined,
        limit: ARCHIVE_PAGE_SIZE,
        windowHours: PREVIEW_WINDOW_HOURS,
        includeDeleted: true,
      });
      setPreviewRecords((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        const next = dsRes.records.filter((r) => !seen.has(r.id));
        return [...prev, ...next];
      });
      setPreviewHasMore(Boolean(dsRes.hasMore));
      setPreviewNextBeforeTs(dsRes.nextBeforeTs ?? null);
      setPreviewNextBeforeId(dsRes.nextBeforeId ?? null);
    } catch (err) {
      setInlineNotice(
        language === "en"
          ? `Failed to load earlier messages: ${(err as Error).message}`
          : `加载更早记录失败：${(err as Error).message}`,
      );
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleRestoreDeleted = async (roomId: string) => {
    setBusyId(roomId);
    setInlineNotice(null);
    try {
      const res = await api.restoreDeletedRoom(roomId);
      setTrashItems(res.deletedRooms);
      setTrashTotal(res.totalCount ?? res.deletedRooms.length);
      setTrashHasMore(Boolean(res.hasMore));
      setTrashNextCursor(res.nextBeforeTs ?? null);
      setDbMeta({
        dbFileName: res.stats.dbFileName,
        dbSizeBytes: res.stats.dbSizeBytes,
      });
      if (previewItem?.id === roomId) {
        setPreviewItem(null);
      }
      onRestoredFromTrash(res.rooms, res.room, res.personas);
    } catch (err) {
      setInlineNotice(
        language === "en"
          ? `Failed to restore: ${(err as Error).message}`
          : `恢复失败：${(err as Error).message}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmAction = async () => {
    if (!confirmAction || actionPending) return;
    setActionPending(true);
    setInlineNotice(null);
    try {
      if (confirmAction.kind === "clear_all_chats") {
        const res = await api.clearAllActiveChats();
        setTrashItems(res.deletedRooms);
        setTrashTotal(res.totalCount ?? res.deletedRooms.length);
        setTrashHasMore(Boolean(res.hasMore));
        setTrashNextCursor(res.nextBeforeTs ?? null);
        setDbMeta({
          dbFileName: res.stats.dbFileName,
          dbSizeBytes: res.stats.dbSizeBytes,
        });
        onAllChatsCleared?.(res.rooms, res.personas);
        setConfirmAction(null);
        if (selectMode) exitSelectMode();
        setInlineNotice(
          language === "en"
            ? `Moved ${res.clearedCount} active chat(s) into Trash. Saved contacts remain intact.`
            : `已将 ${res.clearedCount} 个活跃聊天移入回收站，通讯录常驻搭档不受影响。`,
        );
      } else {
        const removedIds =
          confirmAction.kind === "purge_selected"
            ? new Set(confirmAction.items.map((item) => item.id))
            : null;
        const res =
          confirmAction.kind === "purge_all"
            ? await api.purgeDeletedRoomsBatch({ purgeAll: true })
            : await api.purgeDeletedRoomsBatch({
                roomIds: confirmAction.items.map((item) => item.id),
              });
        setTrashItems(res.deletedRooms);
        setTrashTotal(res.totalCount ?? res.deletedRooms.length);
        setTrashHasMore(Boolean(res.hasMore));
        setTrashNextCursor(res.nextBeforeTs ?? null);
        setDbMeta({
          dbFileName: res.stats.dbFileName,
          dbSizeBytes: res.stats.dbSizeBytes,
        });
        if (
          previewItem &&
          (confirmAction.kind === "purge_all" || removedIds?.has(previewItem.id))
        ) {
          setPreviewItem(null);
        }
        setConfirmAction(null);
        if (selectMode) exitSelectMode();
      }
    } catch (err) {
      setConfirmAction(null);
      setInlineNotice(
        language === "en"
          ? `Action failed: ${(err as Error).message}`
          : `操作失败：${(err as Error).message}`,
      );
    } finally {
      setActionPending(false);
    }
  };

  const allVisibleSelected =
    visibleTrashItems.length > 0 &&
    visibleTrashItems.every((item) => selectedTrashIds.has(item.id));

  const storageSummaryText = useMemo(() => {
    const sizeText = dbMeta ? formatSize(dbMeta.dbSizeBytes) : "-";
    if (language === "en") {
      return trashTotal > 0 ? `${trashTotal} items · ${sizeText}` : `Empty · ${sizeText}`;
    }
    return trashTotal > 0 ? `共 ${trashTotal} 项 · 占用 ${sizeText}` : `暂无记录 · 占用 ${sizeText}`;
  }, [dbMeta, language, trashTotal]);

  const innerContent = previewItem ? (
    <>
      {/* Preview Sub-View Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setPreviewItem(null)}
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{language === "en" ? "Back" : "返回"}</span>
          </button>
          <div className="h-4 w-px bg-slate-200" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-slate-900">
                {previewItem.name}
              </span>
              <span className="shrink-0 text-[11px] text-slate-400">
                · {previewItem.messageCount} {language === "en" ? "msgs" : "条"}
              </span>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={busyId === previewItem.id}
            onClick={() => void handleRestoreDeleted(previewItem.id)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{language === "en" ? "Restore" : "恢复"}</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirmAction({ kind: "purge_selected", items: [previewItem] })}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-200/80 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-50"
          >
            <Trash2 className="h-3 w-3" />
            <span>{language === "en" ? "Delete" : "彻底删除"}</span>
          </button>
        </div>
      </div>

      {inlineNotice && (
        <div className="border-b border-slate-100 bg-slate-50 px-5 py-2 text-[11.5px] text-slate-500">
          {inlineNotice}
        </div>
      )}

      {/* Read-Only Chat Transcript */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        {loadingPreview && orderedPreviewRecords.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-14 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{language === "en" ? "Loading chat history…" : "正在读取历史聊天记录…"}</span>
          </div>
        ) : orderedPreviewRecords.length === 0 ? (
          <div className="py-14 text-center text-xs text-slate-400">
            {language === "en"
              ? "No chat messages recorded in this session."
              : "该会话没有留存具体的文字消息记录。"}
          </div>
        ) : (
          <div className="space-y-3">
            {previewHasMore && (
              <div className="pb-1 text-center">
                <button
                  type="button"
                  disabled={loadingPreview}
                  onClick={() => void loadOlderPreviewRecords()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
                >
                  {loadingPreview && <Loader2 className="h-3 w-3 animate-spin" />}
                  <span>{language === "en" ? "Load earlier messages" : "加载更早记录"}</span>
                </button>
              </div>
            )}

            {orderedPreviewRecords.map((rec) => {
              const isUser = rec.role === "user";
              return (
                <div
                  key={rec.id}
                  className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
                >
                  <div className="mb-1 flex items-center gap-1.5 px-1 text-[10.5px] text-slate-400">
                    <span className="font-medium text-slate-500">
                      {isUser
                        ? t("common.me")
                        : rec.personaName || (language === "en" ? "Partner" : "搭档")}
                    </span>
                    <span>{formatTs(rec.createdAt)}</span>
                  </div>
                  <div
                    className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                      isUser
                        ? "bg-slate-900 text-white"
                        : "border border-slate-200/80 bg-slate-50 text-slate-800"
                    }`}
                  >
                    {rec.content}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  ) : (
    <>
      {/* Single Clean Top Bar: Footprint Summary + Select + Empty Trash + Overflow Menu */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-5 py-2.5">
        <span className="text-xs font-medium text-slate-500">{storageSummaryText}</span>

        <div className="flex items-center gap-1.5">
          {!selectMode ? (
            <>
              {trashItems.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setSelectMode(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50"
                  >
                    <CheckSquare className="h-3 w-3 text-slate-500" />
                    <span>{language === "en" ? "Select" : "选择"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ kind: "purge_all" })}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200/80 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{language === "en" ? "Empty Trash" : "清空回收站"}</span>
                  </button>
                </>
              )}

              {/* Overflow Menu for Low-Frequency Global Actions */}
              <div ref={moreMenuRef} className="relative">
                <button
                  type="button"
                  aria-label={language === "en" ? "More actions" : "更多操作"}
                  title={language === "en" ? "More actions" : "更多操作"}
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
                {moreMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full z-40 mt-1.5 w-48 rounded-xl border border-slate-200/90 bg-white/95 p-1 shadow-xl"
                  >
                    <a
                      href="/api/archive/export"
                      download
                      role="menuitem"
                      onClick={() => setMoreMenuOpen(false)}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 transition hover:bg-slate-100"
                    >
                      <Download className="h-3.5 w-3.5 text-slate-500" />
                      <span>
                        {language === "en" ? "Export backup (JSON)" : "导出全部备份 (JSON)"}
                      </span>
                    </a>
                    <div className="my-1 h-px bg-slate-100" />
                    <button
                      type="button"
                      role="menuitem"
                      disabled={activeChatCount <= 0}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setConfirmAction({ kind: "clear_all_chats" });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-600 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>
                        {language === "en"
                          ? `Clear all active chats (${activeChatCount})`
                          : `清空全部活跃聊天 (${activeChatCount})`}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <span className="text-[11px] font-medium text-slate-500">
                {language === "en"
                  ? `${selectedTrashIds.size} selected`
                  : `已选 ${selectedTrashIds.size} 项`}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (allVisibleSelected) {
                    setSelectedTrashIds(new Set());
                  } else {
                    setSelectedTrashIds(new Set(visibleTrashItems.map((item) => item.id)));
                  }
                }}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50"
              >
                {allVisibleSelected
                  ? language === "en"
                    ? "Deselect all"
                    : "取消全选"
                  : language === "en"
                    ? "Select all"
                    : "全选"}
              </button>
              <button
                type="button"
                disabled={selectedTrashIds.size === 0}
                onClick={() => {
                  const targets = trashItems.filter((item) => selectedTrashIds.has(item.id));
                  if (targets.length > 0) {
                    setConfirmAction({ kind: "purge_selected", items: targets });
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" />
                <span>
                  {language === "en"
                    ? `Delete (${selectedTrashIds.size})`
                    : `删除 (${selectedTrashIds.size})`}
                </span>
              </button>
              <button
                type="button"
                onClick={exitSelectMode}
                className="rounded-lg px-2 py-1 text-[11px] text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
              >
                {language === "en" ? "Cancel" : "取消"}
              </button>
            </>
          )}
        </div>
      </div>

      {inlineNotice && (
        <div className="border-b border-slate-100 bg-slate-50 px-5 py-2 text-[11.5px] text-slate-500">
          {inlineNotice}
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5">
        <div className="space-y-3">
          {trashItems.length > 0 && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-1.5 text-xs focus-within:border-slate-400 focus-within:bg-white">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <input
                type="text"
                value={trashQuery}
                onChange={(e) => setTrashQuery(e.target.value)}
                placeholder={
                  language === "en"
                    ? "Filter by character or group name…"
                    : "按角色或群聊名称筛选…"
                }
                className="w-full bg-transparent text-slate-800 outline-none placeholder:text-slate-400"
              />
              {trashQuery && (
                <button
                  type="button"
                  onClick={() => setTrashQuery("")}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {trashItems.length === 0 && !loadingTrash ? (
            <div className="py-12 text-center text-xs leading-relaxed text-slate-400">
              {t("archive.trashEmpty")}
            </div>
          ) : visibleTrashItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              {language === "en"
                ? "No matching items in Trash."
                : "回收站中没有匹配的角色或群聊。"}
            </div>
          ) : (
            <div className="space-y-2">
              {visibleTrashItems.map((room) => {
                const isChatCleared = room.trashReason === "chat_cleared";
                const isHidden = room.trashReason === "hidden";
                const isSelected = selectedTrashIds.has(room.id);
                return (
                  <div
                    key={room.id}
                    onClick={() => {
                      if (selectMode) {
                        toggleTrashSelect(room.id);
                      } else {
                        void openHistoryPreview(room);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const x = Math.min(e.clientX, window.innerWidth - 168);
                      const y = Math.min(e.clientY, window.innerHeight - 132);
                      setTrashContextMenu({ x: Math.max(8, x), y: Math.max(8, y), item: room });
                    }}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition ${
                      selectMode
                        ? isSelected
                          ? "border-slate-900/30 bg-slate-900/[0.04]"
                          : "border-slate-200/80 bg-white hover:bg-slate-50/70"
                        : "border-slate-200/80 bg-white hover:border-slate-300/90 hover:bg-slate-50/60"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {selectMode && (
                        <span
                          role="checkbox"
                          aria-checked={isSelected}
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition ${
                            isSelected
                              ? "border-slate-900 bg-slate-900 text-white"
                              : "border-slate-300 bg-white text-transparent"
                          }`}
                        >
                          <Check className="h-2.5 w-2.5 stroke-[3]" />
                        </span>
                      )}
                      {room.kind === "group" ? (
                        <GroupAvatarGrid
                          personas={room.personas}
                          fallbackIcon={room.icon}
                          className="h-9 w-9 shrink-0 rounded-xl"
                        />
                      ) : (
                        <PersonaAvatar
                          avatar={room.personas[0]?.avatar || room.icon}
                          name={room.name}
                          unknown={room.personas[0]?.profileInitialized === false}
                          className="h-9 w-9 shrink-0 rounded-xl"
                          emojiClassName="text-base"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-slate-900">
                            {room.name}
                          </span>
                          <span
                            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                              isChatCleared || isHidden
                                ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70"
                                : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {isHidden
                              ? t("archive.badge.hidden")
                              : isChatCleared
                                ? t("archive.badge.chatCleared")
                                : t("archive.badge.unfollowed")}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-slate-400">
                          {formatTs(room.trashedAt || room.deletedAt || room.clearedAt)} ·{" "}
                          {room.messageCount}{" "}
                          {language === "en" ? "messages" : "条记录"}
                        </div>
                      </div>
                    </div>
                    {!selectMode && (
                      <div
                        className="flex shrink-0 items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => void openHistoryPreview(room)}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
                        >
                          <MessageSquareText className="h-3.5 w-3.5" />
                          <span>{language === "en" ? "View" : "查看记录"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyId === room.id}
                          onClick={() => void handleRestoreDeleted(room.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-900 hover:bg-slate-900 hover:text-white disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>{language === "en" ? "Restore" : "恢复"}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              {trashHasMore && !trashQuery.trim() && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    disabled={loadingTrash}
                    onClick={() => void loadMoreTrash()}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
                  >
                    {loadingTrash && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{t("archive.loadMore")}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );

  const overlays = (
    <>
      {trashContextMenu &&
        createPortal(
        <div
          role="menu"
          style={{ left: `${trashContextMenu.x}px`, top: `${trashContextMenu.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-[60] w-40 rounded-xl border border-slate-200/90 bg-white/95 p-1 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = trashContextMenu.item;
              setTrashContextMenu(null);
              void openHistoryPreview(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 transition hover:bg-slate-100"
          >
            <MessageSquareText className="h-3.5 w-3.5 text-slate-500" />
            <span>{language === "en" ? "View history" : "查看聊天记录"}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const id = trashContextMenu.item.id;
              setTrashContextMenu(null);
              setSelectMode(true);
              setSelectedTrashIds((prev) => {
                const next = new Set(prev);
                next.add(id);
                return next;
              });
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 transition hover:bg-slate-100"
          >
            <CheckSquare className="h-3.5 w-3.5 text-slate-500" />
            <span>{language === "en" ? "Select multiple" : "多选"}</span>
          </button>
          <div className="my-1 h-px bg-slate-100" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = trashContextMenu.item;
              setTrashContextMenu(null);
              setConfirmAction({ kind: "purge_selected", items: [target] });
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-600 transition hover:bg-rose-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{language === "en" ? "Delete permanently" : "彻底删除"}</span>
          </button>
        </div>,
          document.body,
        )}

      <Dialog.Root
        open={Boolean(confirmAction)}
        onOpenChange={(v) => {
          if (!v && !actionPending) setConfirmAction(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-[70] bg-slate-900/32" />
          <Dialog.Content className="tedcub-dialog-content fixed left-1/2 top-1/2 z-[70] w-[90vw] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl outline-none">
            <div className="mb-3 flex items-center gap-2.5 text-rose-600">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-50">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <Dialog.Title className="text-base font-semibold text-slate-900">
                {confirmAction?.kind === "clear_all_chats"
                  ? language === "en"
                    ? `Clear all ${activeChatCount} active chat(s)?`
                    : `清空当前全部 ${activeChatCount} 个活跃聊天？`
                  : confirmAction?.kind === "purge_all"
                    ? language === "en"
                      ? `Empty entire Trash (${trashTotal} items)?`
                      : `清空回收站全部 ${trashTotal} 项记录？`
                    : language === "en"
                      ? `Permanently delete ${confirmAction?.items.length || 0} item(s)?`
                      : `彻底删除选中的 ${confirmAction?.items.length || 0} 项记录？`}
              </Dialog.Title>
            </div>
            <p className="mb-4 text-xs leading-relaxed text-slate-600">
              {confirmAction?.kind === "clear_all_chats"
                ? language === "en"
                  ? "All active direct and group chats will be moved into Trash so you can restore them later. Saved contacts in your directory will stay untouched."
                  : "清空后，当前所有活跃私聊与群聊都会移入回收站（随时可恢复）；已加入通讯录的常驻搭档不会被删除。"
                : language === "en"
                  ? "This action permanently erases these archived records from local storage and cannot be undone."
                  : "彻底删除后会永久清除这些历史记录，删除后无法恢复。"}
            </p>
            {confirmAction?.kind === "purge_selected" && confirmAction.items.length > 0 && (
              <div className="mb-4 max-h-20 overflow-y-auto rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-2 text-[11.5px] leading-relaxed text-slate-600">
                {confirmAction.items
                  .slice(0, 5)
                  .map((i) => i.name)
                  .join("、")}
                {confirmAction.items.length > 5
                  ? language === "en"
                    ? ` and ${confirmAction.items.length - 5} more`
                    : ` 等共 ${confirmAction.items.length} 项`
                  : ""}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <button
                  type="button"
                  disabled={actionPending}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  {language === "en" ? "Cancel" : "取消"}
                </button>
              </Dialog.Close>
              <button
                type="button"
                disabled={actionPending}
                onClick={() => void handleConfirmAction()}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {actionPending
                  ? language === "en"
                    ? "Processing…"
                    : "正在处理…"
                  : confirmAction?.kind === "clear_all_chats"
                    ? language === "en"
                      ? "Clear All Chats"
                      : "确认清空聊天"
                    : confirmAction?.kind === "purge_all"
                      ? language === "en"
                        ? "Empty Trash"
                        : "确认清空"
                      : language === "en"
                        ? "Delete Permanently"
                        : "确认彻底删除"}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );

  if (embedded) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {innerContent}
        {overlays}
      </div>
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-50 bg-slate-900/32" />
        <Dialog.Content className="tedcub-dialog-content fixed left-1/2 top-1/2 z-50 flex max-h-[82vh] w-[92vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                <Trash2 className="h-4 w-4" />
              </span>
              <div>
                <Dialog.Title className="text-sm font-semibold text-slate-900">
                  {t("settings.nav.archive.label")}
                </Dialog.Title>
                <p className="text-[11px] text-slate-500">
                  {t("settings.nav.archive.subtitle")}
                </p>
              </div>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>
          {innerContent}
          {overlays}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
