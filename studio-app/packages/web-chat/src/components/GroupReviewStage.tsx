import React, { useEffect, useMemo, useRef } from "react";
import { ArrowRight, ArrowUp, CheckCircle2, Loader2, Megaphone, AlertCircle } from "lucide-react";
import type { ChatMessage, Persona, VirtualRoom } from "../api";
import { formatDurationCompact } from "../utils/execution-status";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { PersonaAvatar } from "./PersonaAvatar";

export interface LiveReviewMemberState {
  personaId: string;
  name: string;
  avatar: string;
  role: string;
  focus?: string;
  status: "waiting" | "streaming" | "done" | "error";
  text: string;
  durationMs?: number;
  error?: string;
}

export interface LiveReviewLeadSummaryState {
  personaId: string;
  name: string;
  avatar: string;
  role: string;
  status: "streaming" | "done" | "error";
  text: string;
  error?: string;
}

export interface LiveReviewState {
  reviewId: string;
  topic: string;
  members: LiveReviewMemberState[];
  leadSummary?: LiveReviewLeadSummaryState;
}

interface ReviewRound {
  reviewId: string;
  topicMessage: ChatMessage;
  opinions: ChatMessage[];
}

export function GroupReviewStage({
  group,
  messages,
  inputText,
  reviewRunning,
  liveReview,
  onInputChange,
  onSendReview,
  onContinueWithMember,
}: {
  group: VirtualRoom;
  messages: ChatMessage[];
  inputText: string;
  reviewRunning: boolean;
  liveReview: LiveReviewState | null;
  onInputChange: (val: string) => void;
  onSendReview: () => void;
  onContinueWithMember: (personaId: string) => void;
}) {
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(144, Math.max(24, el.scrollHeight))}px`;
  }, [inputText]);

  const rounds = useMemo<ReviewRound[]>(() => {
    const byId = new Map<string, ReviewRound>();
    const ordered: ReviewRound[] = [];

    for (const msg of messages) {
      const kind = msg.meta?.kind;
      const rid = msg.meta?.reviewId;
      if (!rid) continue;
      if (kind === "group_review_topic") {
        const round: ReviewRound = { reviewId: rid, topicMessage: msg, opinions: [] };
        byId.set(rid, round);
        ordered.push(round);
      } else if (kind === "group_review_opinion") {
        const round = byId.get(rid);
        if (round) {
          round.opinions.push(msg);
        }
      }
    }
    return ordered;
  }, [messages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [rounds.length, liveReview?.members.map((m) => m.text.length).join(",")]);

  const personaById = useMemo(
    () => new Map<string, Persona>(group.personas.map((p) => [p.id, p])),
    [group.personas],
  );

  const completedRounds = liveReview
    ? rounds.filter((r) => r.reviewId !== liveReview.reviewId)
    : rounds;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Review Stream */}
      <section className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <div className="mx-auto flex max-w-4xl flex-col gap-6">
          {/* Empty State Explainer */}
          {completedRounds.length === 0 && !liveReview && (
            <div className="mx-auto my-8 max-w-xl rounded-2xl border border-indigo-200/70 bg-white p-6 text-center shadow-xs">
              <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200/70">
                <Megaphone className="h-5 w-5" />
              </div>
              <h2 className="text-sm font-semibold text-slate-900">
                📢 群会审 · 关键节点并行交叉审核
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-slate-500">
                平时在上方点选成员标签即可零广播原位单聊；需要多视角把关时，在这里发出 1 条评审议题，将并行分发给本群{" "}
                <span className="font-medium text-slate-700">{group.personas.length} 位成员</span>
                ，各自基于人设与群共享 SOP 独立产出 1 份评审意见，审完即止、绝不循环互聊烧 Token。
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                {group.personas.map((p) => (
                  <span
                    key={p.id}
                    className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11.5px] text-slate-700"
                  >
                    <PersonaAvatar
                      avatar={p.avatar}
                      name={p.name}
                      unknown={p.profileInitialized === false}
                      className="h-4 w-4 rounded-sm"
                      emojiClassName="text-[10px]"
                    />
                    <span className="font-medium">{p.name}</span>
                    {p.role && !p.name.includes(p.role) && (
                      <span className="text-slate-400">· {p.role}</span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Persisted Historical Review Rounds */}
          {completedRounds.map((round) => (
            <div key={round.reviewId} className="space-y-3">
              {/* Topic Card */}
              <div className="tedcub-user-bubble rounded-2xl px-4 py-3">
                <div className="mb-1 flex items-center gap-2 text-[11px] text-blue-100">
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/18 px-2 py-0.5 font-medium text-white">
                    📢 群会审议题
                  </span>
                  <span>
                    {round.opinions.length} 位成员并行独立评审
                  </span>
                </div>
                <div className="whitespace-pre-wrap text-[14px] leading-relaxed">
                  {round.topicMessage.content}
                </div>
              </div>

              {/* Independent Member Opinion Cards */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {round.opinions.map((op) => {
                  const persona = op.personaId ? personaById.get(op.personaId) : undefined;
                  const roleLabel = op.meta?.personaRole || persona?.role || "群成员";
                  const isErr = op.meta?.reviewStatus === "error";
                  return (
                    <div
                      key={op.id}
                      className="flex flex-col rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
                    >
                      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <PersonaAvatar
                            avatar={op.personaAvatar || persona?.avatar}
                            name={op.personaName || persona?.name}
                            className="h-8 w-8 rounded-xl"
                            emojiClassName="text-base"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-slate-900">
                              {op.personaName || persona?.name || "成员"}
                            </div>
                            <div className="truncate text-[11px] text-slate-500">{roleLabel}</div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5 text-[10.5px]">
                          {isErr ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-rose-600">
                              <AlertCircle className="h-3 w-3" /> 异常
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" />
                              {op.meta?.durationMs
                                ? formatDurationCompact(op.meta.durationMs)
                                : "已完成"}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex-1 text-[13.5px]">
                        <MarkdownRenderer text={op.content} />
                      </div>

                      {op.personaId && personaById.has(op.personaId) && (
                        <div className="mt-3 flex justify-end border-t border-slate-100 pt-2">
                          <button
                            type="button"
                            onClick={() => onContinueWithMember(op.personaId!)}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-blue-600 transition hover:bg-blue-50"
                          >
                            <span>切回与 {op.personaName} 1对1深聊</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {/* Live Parallel Streaming Review Round */}
          {liveReview && (
            <div className="space-y-3">
              <div className="tedcub-user-bubble rounded-2xl px-4 py-3">
                <div className="mb-1 flex items-center gap-2 text-[11px] text-white/95">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>📢 群会审并行分发中（{liveReview.members.length} 位成员独立评审，审完即止）</span>
                </div>
                <div className="whitespace-pre-wrap text-[14px] leading-relaxed">
                  {liveReview.topic}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {liveReview.members.map((m) => (
                  <div
                    key={m.personaId}
                    className={`flex flex-col rounded-2xl border bg-white p-4 shadow-xs transition ${
                      m.status === "streaming"
                        ? "border-indigo-300 ring-1 ring-indigo-100"
                        : "border-slate-200/90"
                    }`}
                  >
                    <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <PersonaAvatar
                          avatar={m.avatar}
                          name={m.name}
                          className="h-8 w-8 rounded-xl"
                          emojiClassName="text-base"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-slate-900">
                            {m.name}
                          </div>
                          <div className="truncate text-[11px] text-slate-500">{m.role}</div>
                        </div>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                          m.status === "done"
                            ? "bg-emerald-50 text-emerald-700"
                            : m.status === "error"
                              ? "bg-rose-50 text-rose-600"
                              : "bg-indigo-50 text-indigo-600"
                        }`}
                      >
                        {(m.status === "waiting" || m.status === "streaming") && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        {m.status === "done" && <CheckCircle2 className="h-3 w-3" />}
                        {m.status === "error" && <AlertCircle className="h-3 w-3" />}
                        {m.status === "waiting"
                          ? "等待响应…"
                          : m.status === "streaming"
                            ? "独立评审中…"
                            : m.status === "error"
                              ? "异常"
                              : m.durationMs
                                ? formatDurationCompact(m.durationMs)
                                : "已完成"}
                      </span>
                    </div>

                    <div className="min-h-[60px] flex-1 text-[13.5px]">
                      {m.text ? (
                        <MarkdownRenderer text={m.text} />
                      ) : (
                        <div className="py-4 text-xs text-slate-400">
                          正在结合角色专长与群 SOP 锚点独立思考…
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div ref={endRef} />
        </div>
      </section>

      {/* Bottom Review Composer */}
      <footer className="shrink-0 bg-gradient-to-t from-[#f8fafc] via-[#f8fafc] to-transparent px-4 pb-4 pt-2 sm:px-6">
        <div className="mx-auto max-w-4xl">
          <div className="flex items-end gap-2 rounded-2xl border border-indigo-200/90 bg-white px-3.5 py-2.5 shadow-[0_4px_20px_rgba(79,70,229,0.06)] transition focus-within:border-indigo-400">
            <span className="mb-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-xs">
              📢
            </span>
            <textarea
              ref={textareaRef}
              rows={1}
              value={inputText}
              onChange={(e) => onInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onSendReview();
                }
              }}
              placeholder={`发起群会审议题（并行分发给 ${group.personas.length} 位成员独立评审，审完即止）…`}
              className="max-h-36 min-h-[24px] flex-1 resize-none bg-transparent text-[14px] leading-relaxed text-slate-900 outline-none placeholder:text-slate-400"
            />
            <button
              type="button"
              disabled={reviewRunning || !inputText.trim()}
              onClick={onSendReview}
              title="发起并行群会审 (Enter)"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
