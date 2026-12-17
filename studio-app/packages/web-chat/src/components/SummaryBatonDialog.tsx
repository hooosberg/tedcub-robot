import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowRight,
  Check,
  Copy,
  FileText,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import {
  api,
  type EnhancedSummaryBaton,
  type SummaryScope,
  type VirtualRoom,
} from "../api";
import { PersonaAvatar } from "./PersonaAvatar";

function formatShortTime(iso?: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function SummaryBatonDialog({
  open,
  room,
  onOpenChange,
  onStartNewChatWithBaton,
}: {
  open: boolean;
  room: VirtualRoom | null;
  onOpenChange: (open: boolean) => void;
  onStartNewChatWithBaton: (plainText: string) => void;
}) {
  const roomId = room?.id || "";
  const isGroup = Boolean(room && (room.kind === "group" || room.personas.length > 1));

  const [scope, setScope] = useState<SummaryScope>("room_only");
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  // Default to Overall Summary first; Handoff Baton is lazy-loaded on demand when switched or explicitly refreshed
  const [activeTab, setActiveTab] = useState<"summary" | "handoff">("summary");
  const [handoffActivated, setHandoffActivated] = useState(false);

  const [loading, setLoading] = useState(false);
  const [loadingKind, setLoadingKind] = useState<"fast" | "llm">("fast");
  const [baton, setBaton] = useState<EnhancedSummaryBaton | null>(null);
  const [handoffText, setHandoffText] = useState("");
  const [summaryText, setSummaryText] = useState("");
  const [copiedKind, setCopiedKind] = useState<"handoff" | "summary" | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [selectionDirty, setSelectionDirty] = useState(false);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const fetchSummary = useCallback(
    async (opts: {
      targetScope: SummaryScope;
      memberIds?: string[];
      forceRefresh?: boolean;
      mode?: "fast" | "auto";
      populateHandoff?: boolean;
    }) => {
      if (!roomId) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++reqSeqRef.current;
      const effectiveMode = opts.mode ?? "fast";
      setLoading(true);
      setLoadingKind(effectiveMode === "auto" ? "llm" : "fast");
      setInlineNotice(null);
      try {
        const res = await api.generateSummary(roomId, {
          scope: opts.targetScope,
          memberPersonaIds:
            opts.targetScope === "group_with_members" ? opts.memberIds : undefined,
          forceRefresh: opts.forceRefresh,
          mode: effectiveMode,
          signal: controller.signal,
        });
        if (seq !== reqSeqRef.current) return;
        const s = res.summary;
        setBaton(s);
        setSummaryText(s.summaryMarkdown || s.plainText);
        if (opts.populateHandoff) {
          setHandoffText(s.handoffText || s.plainText);
          setHandoffActivated(true);
        }
        setSelectionDirty(false);
      } catch (err) {
        if (controller.signal.aborted || (err as Error)?.name === "AbortError") {
          return;
        }
        if (seq === reqSeqRef.current) {
          setInlineNotice(`生成摘要失败：${(err as Error).message}`);
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [roomId],
  );

  // Reset state & load zero-token fast local summary on open (never burns LLM tokens passively)
  useEffect(() => {
    if (!open || !room) {
      abortRef.current?.abort();
      abortRef.current = null;
      return;
    }
    const allIds = room.personas.map((p) => p.id);
    setScope("room_only");
    setSelectedMemberIds(allIds);
    setActiveTab("summary");
    setHandoffActivated(false);
    setHandoffText("");
    setSummaryText("");
    setSelectionDirty(false);
    setBaton(null);
    void fetchSummary({
      targetScope: "room_only",
      memberIds: allIds,
      forceRefresh: false,
      mode: "fast",
      populateHandoff: false,
    });
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [open, room?.id, fetchSummary]);

  const memberOptions = useMemo(() => {
    if (!isGroup) return [];
    if (baton?.availableMembers && baton.availableMembers.length > 0) {
      return baton.availableMembers;
    }
    return (room?.personas || []).map((p) => ({
      personaId: p.id,
      name: p.name,
      avatar: p.avatar,
      role: p.role,
      directRoomId: "",
      directMessageCount: 0,
    }));
  }, [isGroup, baton?.availableMembers, room?.personas]);

  const totalMemberDirectCount = useMemo(
    () => memberOptions.reduce((sum, m) => sum + (m.directMessageCount || 0), 0),
    [memberOptions],
  );

  const handleSwitchScope = (nextScope: SummaryScope) => {
    if (nextScope === scope) return;
    setScope(nextScope);
    const ids =
      selectedMemberIds.length > 0
        ? selectedMemberIds
        : memberOptions.map((m) => m.personaId);
    if (nextScope === "group_with_members" && selectedMemberIds.length === 0) {
      setSelectedMemberIds(ids);
    }
    setSelectionDirty(false);
    void fetchSummary({
      targetScope: nextScope,
      memberIds: ids,
      forceRefresh: false,
      mode: "fast",
      populateHandoff: activeTab === "handoff",
    });
  };

  const handleSelectTab = (nextTab: "summary" | "handoff") => {
    setActiveTab(nextTab);
    if (nextTab === "handoff" && !handoffActivated) {
      if (baton) {
        // Lazy-materialize handoff baton on first tab switch (zero extra tokens by default)
        setHandoffText(baton.handoffText || baton.plainText);
        setHandoffActivated(true);
      } else if (!loading) {
        void fetchSummary({
          targetScope: scope,
          memberIds: selectedMemberIds,
          forceRefresh: false,
          mode: "fast",
          populateHandoff: true,
        });
      }
    }
  };

  const handleToggleMember = (personaId: string) => {
    setSelectedMemberIds((prev) => {
      const exists = prev.includes(personaId);
      const next = exists ? prev.filter((id) => id !== personaId) : [...prev, personaId];
      return next;
    });
    setSelectionDirty(true);
  };

  const handleSelectAllMembers = () => {
    setSelectedMemberIds(memberOptions.map((m) => m.personaId));
    setSelectionDirty(true);
  };

  const handleRefresh = (mode: "fast" | "auto" = "auto") => {
    if (loading || !roomId) return;
    if (scope === "group_with_members" && selectedMemberIds.length === 0) {
      setInlineNotice("请至少勾选 1 位成员，或切换到「仅本群主屏」");
      return;
    }
    setInlineNotice(null);
    void fetchSummary({
      targetScope: scope,
      memberIds: selectedMemberIds,
      forceRefresh: true,
      mode,
      populateHandoff: activeTab === "handoff" || handoffActivated,
    });
  };

  const currentEditableText = activeTab === "handoff" ? handoffText : summaryText;
  const setCurrentEditableText = (val: string) => {
    if (activeTab === "handoff") setHandoffText(val);
    else setSummaryText(val);
  };

  const handleCopy = async (kind: "handoff" | "summary") => {
    const content = (kind === "handoff" ? handoffText : summaryText).trim();
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopiedKind(kind);
      setInlineNotice(null);
      setTimeout(() => setCopiedKind(null), 1800);
    } catch {
      setInlineNotice("复制失败，请手动全选复制");
    }
  };

  const activeSources = useMemo(
    () => (baton?.sources || []).filter((s) => s.messageCount > 0),
    [baton?.sources],
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-50 bg-slate-900/32" />
        <Dialog.Content className="tedcub-dialog-content fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[94vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
          {/* Header with explicit Refresh / Regenerate */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
            <div className="flex min-w-0 items-center gap-2">
              <FileText className="h-4 w-4 shrink-0 text-slate-600" />
              <Dialog.Title className="truncate text-sm font-semibold text-slate-900">
                {isGroup ? "群聊摘要 · 交接接力棒" : "对话摘要 · 交接接力棒"}
              </Dialog.Title>
              {baton && !loading && (
                <span className="hidden shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-500 sm:inline-flex">
                  {baton.generatedBy === "llm" ? (
                    <>
                      <Sparkles className="h-2.5 w-2.5 text-indigo-500" />
                      <span>AI 提炼</span>
                    </>
                  ) : (
                    <span>本地汇总 · 0 Token</span>
                  )}
                  {baton.generatedAt && <span>· {formatShortTime(baton.generatedAt)}</span>}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={loading || !roomId}
                onClick={() => handleRefresh("auto")}
                title="按需调用模型深度提炼整体摘要与交接接力棒（仅点击时消耗 Token）"
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                  selectionDirty
                    ? "border-slate-900 bg-slate-900 text-white hover:bg-slate-800"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {loading ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                )}
                <span>
                  {loading
                    ? loadingKind === "llm"
                      ? "AI 提炼中…"
                      : "汇总中…"
                    : selectionDirty
                      ? "按勾选重生成"
                      : baton?.generatedBy === "llm"
                        ? "重新 AI 提炼"
                        : "AI 深度提炼"}
                </span>
              </button>

              <Dialog.Close asChild>
                <button
                  type="button"
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          {inlineNotice && (
            <div className="border-b border-slate-100 bg-slate-50 px-5 py-2 text-[11.5px] text-slate-500">
              {inlineNotice}
            </div>
          )}

          <div className="flex-1 space-y-3 overflow-y-auto p-5">
            {/* Group Scope Selector: Main Group Only vs Group + Members' Direct Chats Rollup */}
            {isGroup && (
              <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                    <Layers className="h-3.5 w-3.5 text-slate-500" />
                    <span>汇总范围</span>
                  </span>

                  <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5 text-[11.5px]">
                    <button
                      type="button"
                      onClick={() => handleSwitchScope("room_only")}
                      className={`rounded-md px-2.5 py-1 font-medium transition ${
                        scope === "room_only"
                          ? "bg-white text-slate-900 shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      仅本群主屏
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchScope("group_with_members")}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                        scope === "group_with_members"
                          ? "bg-white text-slate-900 shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      <Users className="h-3 w-3" />
                      <span>主群 + 成员私聊总汇</span>
                      {totalMemberDirectCount > 0 && (
                        <span className="rounded bg-indigo-50 px-1 text-[10px] text-indigo-600">
                          +{totalMemberDirectCount}条
                        </span>
                      )}
                    </button>
                  </div>
                </div>

                {scope === "room_only" &&
                  baton &&
                  baton.messageCount === 0 &&
                  totalMemberDirectCount > 0 && (
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-indigo-50/80 px-3 py-2 text-[11.5px] text-indigo-800">
                      <span>
                        本群主屏暂无消息，但群成员各自已有 {totalMemberDirectCount} 条私聊记录
                      </span>
                      <button
                        type="button"
                        onClick={() => handleSwitchScope("group_with_members")}
                        className="shrink-0 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-700"
                      >
                        一键合并总汇
                      </button>
                    </div>
                  )}

                {scope === "group_with_members" && memberOptions.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-200/70 pt-2">
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>
                        勾选要纳入总摘要与总交接的成员私聊（已选 {selectedMemberIds.length}/
                        {memberOptions.length}）：
                      </span>
                      {selectedMemberIds.length < memberOptions.length && (
                        <button
                          type="button"
                          onClick={handleSelectAllMembers}
                          className="font-medium text-blue-600 hover:underline"
                        >
                          全选
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {memberOptions.map((m) => {
                        const checked = selectedMemberIds.includes(m.personaId);
                        return (
                          <button
                            key={m.personaId}
                            type="button"
                            disabled={loading}
                            onClick={() => handleToggleMember(m.personaId)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11.5px] transition ${
                              checked
                                ? "border-slate-900 bg-slate-900 text-white"
                                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                            }`}
                          >
                            <PersonaAvatar
                              avatar={m.avatar}
                              name={m.name}
                              className="h-4 w-4 rounded-sm"
                              emojiClassName="text-[10px]"
                            />
                            <span className="max-w-[120px] truncate">{m.name}</span>
                            <span
                              className={`text-[10px] ${
                                checked ? "text-slate-300" : "text-slate-400"
                              }`}
                            >
                              {m.directMessageCount}条
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {selectionDirty && !loading && (
                      <div className="text-[11px] text-amber-700">
                        成员勾选已变更，请点击右上角「按勾选重生成」更新下方内容
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Unified View Switcher: Overall Summary (1st, default) -> Handoff Baton (2nd, lazy on demand) */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => handleSelectTab("summary")}
                  className={`rounded-lg px-3 py-1.5 font-medium transition ${
                    activeTab === "summary"
                      ? "bg-white text-slate-900 shadow-2xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  整体摘要
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectTab("handoff")}
                  className={`rounded-lg px-3 py-1.5 font-medium transition ${
                    activeTab === "handoff"
                      ? "bg-white text-slate-900 shadow-2xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  交接接力棒
                </button>
              </div>

              <span className="text-[11px] text-slate-400">
                {activeTab === "summary"
                  ? "默认零 Token 本地秒出；需要深度精炼可点右上角「AI 深度提炼」"
                  : "点此按需生成，像员工交接一样可直接发给同事、其他 AI 或跨项目续聊"}
              </span>
            </div>

            {loading ? (
              <div className="flex min-h-[260px] flex-col items-center justify-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/60 text-xs text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-slate-600" />
                <span>
                  {loadingKind === "llm"
                    ? scope === "group_with_members"
                      ? "正在调用模型汇总主群聊与成员私聊，深度提炼摘要与接力棒…"
                      : "正在调用模型基于近期对话深度提炼整体摘要与接力棒…"
                    : "正在本地快速整理近期聊天记录（0 Token）…"}
                </span>
              </div>
            ) : (
              <textarea
                rows={13}
                value={currentEditableText}
                onChange={(e) => setCurrentEditableText(e.target.value)}
                placeholder="暂无内容，可点击右上角「AI 深度提炼」"
                className="w-full resize-none rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 font-mono text-xs leading-relaxed text-slate-800 outline-none focus:border-slate-400 focus:bg-white"
              />
            )}

            {/* Source breakdown footer */}
            {baton && !loading && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                <span>
                  共汇总 {activeSources.length || baton.sources.length} 份来源 · {baton.messageCount}{" "}
                  条记录
                </span>
                {activeSources.length > 0 && (
                  <>
                    <span>·</span>
                    {activeSources.map((src) => (
                      <span
                        key={src.roomId}
                        className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] text-slate-600"
                      >
                        {src.label} ({src.messageCount}条)
                      </span>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-5 py-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loading || !summaryText.trim()}
                onClick={() => void handleCopy("summary")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-40"
              >
                {copiedKind === "summary" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedKind === "summary" ? "已复制摘要" : "复制摘要"}</span>
              </button>

              <button
                type="button"
                disabled={loading || !(handoffText.trim() || baton?.handoffText?.trim())}
                onClick={() => {
                  if (!handoffActivated && baton) {
                    setHandoffText(baton.handoffText || baton.plainText);
                    setHandoffActivated(true);
                  }
                  const targetText = (handoffText || baton?.handoffText || baton?.plainText || "").trim();
                  if (!targetText) return;
                  void navigator.clipboard.writeText(targetText).then(() => {
                    setCopiedKind("handoff");
                    setInlineNotice(null);
                    setTimeout(() => setCopiedKind(null), 1800);
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-40"
              >
                {copiedKind === "handoff" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedKind === "handoff" ? "已复制接力棒" : "复制交接接力棒"}</span>
              </button>
            </div>

            <button
              type="button"
              disabled={loading || !(handoffText.trim() || baton?.handoffText?.trim())}
              onClick={() => {
                const payload = (handoffText || baton?.handoffText || baton?.plainText || "").trim();
                if (!payload) return;
                onStartNewChatWithBaton(payload);
                onOpenChange(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-slate-800 disabled:opacity-40"
            >
              <span>带着接力棒开新对话</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
