import React, { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowRight, Bookmark, Calendar, Clock, Search, X } from "lucide-react";
import { api, type ChatMessage, type ParsedChatSearchQuery, type SegmentBookmark } from "../api";
import { useAppPreferences } from "../preferences";
import { formatBubbleTimestamp, formatFullTimestampTooltip } from "../utils/chat-time";

export function HistorySearchDialog({
  open,
  onOpenChange,
  roomId,
  roomLabel,
  onJumpToSegment,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roomId: string;
  roomLabel?: string;
  onJumpToSegment: (segmentId: string, topicSummary?: string, messageId?: string) => void;
}) {
  const { language, t } = useAppPreferences();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ChatMessage[]>([]);
  const [parsedQuery, setParsedQuery] = useState<ParsedChatSearchQuery | null>(null);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [bookmarks, setBookmarks] = useState<SegmentBookmark[]>([]);
  const [loadingBookmarks, setLoadingBookmarks] = useState(false);

  useEffect(() => {
    if (!open || !roomId) return;
    setLoadingBookmarks(true);
    setSearchError("");
    api
      .listSegmentBookmarks(roomId)
      .then((res) => setBookmarks(res.bookmarks))
      .catch(() => setBookmarks([]))
      .finally(() => setLoadingBookmarks(false));
  }, [open, roomId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomId || !query.trim()) {
      setHits([]);
      setSearched(false);
      setSearchError("");
      return;
    }
    try {
      setSearchError("");
      const res = await api.searchHistory(roomId, query.trim());
      setHits(res.hits);
      setParsedQuery(res.parsed ?? null);
      setSearched(true);
    } catch (err) {
      setSearchError((err as Error).message || "检索失败，请稍后重试");
      setHits([]);
      setParsedQuery(null);
      setSearched(true);
    }
  };

  const handleJump = (segmentId: string, topicSummary?: string, messageId?: string) => {
    onOpenChange(false);
    onJumpToSegment(segmentId, topicSummary, messageId);
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        if (!v) {
          setQuery("");
          setHits([]);
          setSearched(false);
        }
        onOpenChange(v);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-40 bg-slate-900/28" />
        <Dialog.Content className="tedcub-dialog-content fixed left-1/2 top-1/2 z-50 flex max-h-[82vh] w-[92vw] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <Dialog.Title className="text-base font-semibold text-slate-900">
                {t("history.title")}
              </Dialog.Title>
              {roomLabel && (
                <p className="mt-0.5 text-[11.5px] text-slate-500">
                  当前范围：{roomLabel}（无损跨段保留，零二级对话负担）
                </p>
              )}
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          {/* Keyword Search Bar */}
          <form onSubmit={handleSubmit} className="mb-3 flex gap-2">
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!e.target.value.trim()) {
                  setSearched(false);
                  setHits([]);
                }
              }}
              placeholder="搜关键词或日期（如：昨天、12月9日 配音）…"
              autoFocus
              className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              <Search className="h-3.5 w-3.5" />
              搜索
            </button>
          </form>

          {/* Content Area: Search Results OR Segment Topic Bookmarks */}
          <div className="flex-1 space-y-2 overflow-y-auto pr-0.5 text-xs">
            {searched ? (
              searchError ? (
                <div className="py-10 text-center text-rose-500">
                  {searchError}
                </div>
              ) : hits.length === 0 ? (
                <div className="py-10 text-center text-slate-400">
                  未在历史分段中找到匹配原话
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] font-medium text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <span>找到 {hits.length} 条匹配原话（点击直达消息）</span>
                      {parsedQuery?.dateLabel && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700">
                          <Calendar className="h-2.5 w-2.5" />
                          {parsedQuery.dateLabel}
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setQuery("");
                        setSearched(false);
                        setHits([]);
                        setParsedQuery(null);
                      }}
                      className="text-blue-600 hover:underline"
                    >
                      返回书签列表
                    </button>
                  </div>
                  {hits.map((h) => {
                    const bm = bookmarks.find((b) => b.segmentId === h.segmentId);
                    return (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => handleJump(h.segmentId, bm?.topicSummary, h.id)}
                        className="block w-full rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-left transition hover:border-blue-300 hover:bg-blue-50/40"
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10.5px] text-slate-400">
                          <span className="truncate" title={formatFullTimestampTooltip(h.createdAt)}>
                            {h.createdAt ? `${formatBubbleTimestamp(h.createdAt, language)} · ` : ""}
                            [{h.segmentId}] {h.role === "user" ? t("common.me") : h.personaName || "系统"}
                            {bm?.topicSummary ? ` · ${bm.topicSummary}` : ""}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-blue-600">
                            跳转 <ArrowRight className="h-3 w-3" />
                          </span>
                        </div>
                        <div className="line-clamp-3 whitespace-pre-wrap leading-relaxed text-slate-700">
                          {h.content}
                        </div>
                      </button>
                    );
                  })}
                </>
              )
            ) : (
              <>
                <div className="flex items-center justify-between px-1 text-[11px] font-medium text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <Bookmark className="h-3.5 w-3.5 text-blue-600" />
                    历史段落主题书签（共 {bookmarks.length} 段）
                  </span>
                  <span className="text-[10.5px] font-normal text-slate-400">
                    切段时自动打标 · 点击直达
                  </span>
                </div>

                {loadingBookmarks ? (
                  <div className="py-10 text-center text-slate-400">加载段落书签中…</div>
                ) : bookmarks.length === 0 ? (
                  <div className="py-10 text-center text-slate-400">
                    暂无历史段落记录
                  </div>
                ) : (
                  bookmarks.map((bm) => (
                    <button
                      key={bm.segmentId}
                      type="button"
                      onClick={() => handleJump(bm.segmentId, bm.topicSummary)}
                      className="group flex w-full items-start justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 text-left transition hover:border-blue-300 hover:bg-white hover:shadow-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-slate-900 group-hover:text-blue-700">
                            {bm.topicSummary}
                          </span>
                          {bm.isActive && (
                            <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 ring-1 ring-emerald-200/80">
                              当前段
                            </span>
                          )}
                        </div>
                        {bm.previewText && bm.previewText !== bm.topicSummary && (
                          <p className="mt-1 truncate text-[11.5px] text-slate-500">
                            {bm.previewText}
                          </p>
                        )}
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10.5px] text-slate-400">
                          <span className="font-mono">{bm.segmentId}</span>
                          <span>·</span>
                          <span>{bm.messageCount} 条消息</span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {bm.startedAt ? formatBubbleTimestamp(bm.startedAt, language) : ""}
                            {bm.closedAt ? ` ~ ${formatBubbleTimestamp(bm.closedAt, language)}` : " 至今"}
                          </span>
                        </div>
                      </div>
                      <span className="mt-1 inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-white px-2 py-1 text-[11px] font-medium text-slate-500 ring-1 ring-slate-200/80 transition group-hover:bg-blue-600 group-hover:text-white group-hover:ring-blue-600">
                        定位
                        <ArrowRight className="h-3 w-3" />
                      </span>
                    </button>
                  ))
                )}
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
