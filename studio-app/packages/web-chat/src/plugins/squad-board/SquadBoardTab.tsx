import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  GitBranch,
  Loader2,
  RefreshCw,
} from "lucide-react";
import {
  api,
  type ChatMessage,
  type Persona,
  type VirtualRoom,
} from "../../api";
import { PersonaAvatar } from "../../components/PersonaAvatar";
import { useAppPreferences } from "../../preferences";
import {
  findLatestSquadRecordForRoom,
  subscribeSquadProgress,
} from "./orchestrator";
import {
  hasGroupActiveWorkflow,
  isAutoConjuredHostPersona,
  isEphemeralSquadPersona,
  resolveGroupLeadPersonaClient,
  resolveSquadWorkflowTargetGroup,
  type SquadDispatchRunRecord,
  type SquadLiveFlowSnapshot,
} from "./types";

interface MemberQuickInfo {
  task: string | null;
  latestReply: string | null;
  msgCount: number;
}

function cleanPlainLine(raw: string, maxLen = 140): string {
  const s = raw
    .replace(/\[主线派单[^\]]*\]/g, "")
    .replace(/\[Task Dispatch[^\]]*\]/gi, "")
    .replace(/主任务背景：[^\n]+\n?/g, "")
    .replace(/共享主线背景：[^\n]+\n?/g, "")
    .replace(/Main goal:[^\n]+\n?/gi, "")
    .replace(/请以你自己的身份[\s\S]*$/g, "")
    .replace(/请直接输出你的专项[\s\S]*$/g, "")
    .replace(/Reply naturally in first person[\s\S]*$/gi, "")
    .replace(/^分配给你的任务：/m, "")
    .replace(/^你的专项任务：/m, "")
    .replace(/^Your assigned task:\s*/im, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/^#+\s+/gm, "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…`;
}

const PLACEHOLDER_GOALS = new Set([
  "等待明确本轮协作主题",
  "Awaiting collaboration topic",
]);

/**
 * Minimal Mind-Map Task Board (`SquadBoardTab`)
 *
 * - Calm idle state in solo 1-on-1 chats (no jargon, no noisy CTA buttons).
 * - Clean mind-map tree in groups: Main Task -> Lead -> Member branches (status + 1-line task).
 * - Detailed replies stay collapsed until the user clicks a member node to peek or jump to chat.
 */
export function SquadBoardTab({
  activeRoom,
  allRooms,
  liveRoomTurnStatuses = {},
  liveSquadFlow = null,
  preferredGroupRoomId = null,
  onJumpToDirectPersona,
  onOpenGroupRoom,
}: {
  activeRoom: VirtualRoom | null;
  allRooms: VirtualRoom[];
  liveRoomTurnStatuses?: Record<string, "typing" | "waiting_approval">;
  liveSquadFlow?: SquadLiveFlowSnapshot | null;
  preferredGroupRoomId?: string | null;
  onJumpToDirectPersona?: (
    persona: Persona,
    options?: { observeOnly?: boolean; groupRoomId?: string },
  ) => void;
  onOpenGroupRoom?: (groupRoomId: string) => void;
}) {
  const { language } = useAppPreferences();
  const isEn = language === "en";

  const [memberInfoMap, setMemberInfoMap] = useState<Record<string, MemberQuickInfo>>({});
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [liveDispatch, setLiveDispatch] = useState<SquadDispatchRunRecord | null>(null);

  const targetGroup = useMemo(() => {
    if (!activeRoom) return null;
    const latestRec = findLatestSquadRecordForRoom(activeRoom.id);
    return resolveSquadWorkflowTargetGroup(activeRoom, allRooms, {
      preferredGroupRoomId,
      latestRecordForActiveRoom: latestRec,
      liveSquadFlowsByGroup: liveSquadFlow
        ? { [liveSquadFlow.groupRoomId]: liveSquadFlow }
        : undefined,
    });
  }, [activeRoom, allRooms, preferredGroupRoomId, liveSquadFlow]);

  const { leadPersona, spokePersonas } = useMemo(() => {
    if (!targetGroup) {
      const solo = activeRoom?.personas[0] || null;
      return { leadPersona: solo, spokePersonas: [] as Persona[] };
    }
    const list = targetGroup.personas;
    if (list.length === 0) return { leadPersona: null, spokePersonas: [] as Persona[] };
    const matchedLiveLeadId =
      liveDispatch && liveDispatch.groupRoomId === targetGroup.id
        ? liveDispatch.leadPersonaId
        : undefined;
    const lead = resolveGroupLeadPersonaClient(targetGroup, matchedLiveLeadId);
    const hasRealLead = Boolean(lead && !isAutoConjuredHostPersona(lead));
    const persistedNodes = targetGroup.squadState?.nodes || [];
    const liveMembers =
      liveDispatch && liveDispatch.groupRoomId === targetGroup.id ? liveDispatch.members : [];
    const hasStructuredNodes = persistedNodes.length > 0 || liveMembers.length > 0;
    const spokes = list.filter((p) => {
      if (lead && p.id === lead.id) return false;
      const assignedInLive = liveMembers.some((m) => m.personaId === p.id);
      const assignedInPersisted = persistedNodes.some((n) => n.personaId === p.id);
      if (hasRealLead && isAutoConjuredHostPersona(p) && !assignedInLive && !assignedInPersisted) {
        return false;
      }
      // When an AI workflow has explicit task nodes, keep unrelated casual group buddies out of the workflow tree
      if (hasStructuredNodes && !assignedInLive && !assignedInPersisted && !isEphemeralSquadPersona(p)) {
        return false;
      }
      return true;
    });
    return { leadPersona: lead, spokePersonas: spokes };
  }, [targetGroup, activeRoom, liveDispatch]);

  const hasWorkflow = useMemo(
    () =>
      hasGroupActiveWorkflow(
        targetGroup,
        liveDispatch && targetGroup && liveDispatch.groupRoomId === targetGroup.id
          ? liveDispatch
          : null,
        liveSquadFlow,
      ),
    [targetGroup, liveDispatch, liveSquadFlow],
  );

  useEffect(() => {
    const refId = targetGroup?.id || activeRoom?.id;
    setLiveDispatch(refId ? findLatestSquadRecordForRoom(refId) : null);
    return subscribeSquadProgress((rec) => {
      if (
        (targetGroup && (rec.groupRoomId === targetGroup.id || rec.sourceRoomId === targetGroup.id)) ||
        (activeRoom && (rec.sourceRoomId === activeRoom.id || rec.groupRoomId === activeRoom.id))
      ) {
        setLiveDispatch({ ...rec, members: [...rec.members] });
      }
    });
  }, [targetGroup?.id, activeRoom?.id]);

  const loadSnapshot = useCallback(async () => {
    if (!targetGroup) {
      setMemberInfoMap({});
      return;
    }
    setLoading(true);
    try {
      const [memberRes, groupMsgsRes] = await Promise.all([
        api.getGroupMemberRooms(targetGroup.id).catch(() => ({ memberRooms: {} as Record<string, VirtualRoom> })),
        api.getMessages(targetGroup.id, undefined, { limit: 40 }).catch(() => null),
      ]);

      const groupMessages: ChatMessage[] = groupMsgsRes?.messages || [];
      const groupCreatedMs = Date.parse(targetGroup.createdAt || "") || 0;
      const nextMap: Record<string, MemberQuickInfo> = {};

      await Promise.all(
        targetGroup.personas.map(async (p) => {
          const mRoom = memberRes.memberRooms?.[p.id];
          let subMsgs: ChatMessage[] = [];
          if (mRoom) {
            try {
              const res = await api.getMessages(mRoom.id, undefined, { limit: 10 });
              // Only consider messages belonging to THIS group's timeline (prevents stale replies
              // from earlier unrelated groups from falsely marking reused members as "Done"!)
              subMsgs = (res.messages || []).filter((m) => {
                if (m.role === "system") return false;
                if (groupCreatedMs > 0) {
                  const msgMs = Date.parse(m.createdAt || "") || 0;
                  if (msgMs > 0 && msgMs + 5000 < groupCreatedMs) return false;
                }
                return true;
              });
            } catch {
              // ignore
            }
          }
          const latestUserSub = [...subMsgs].reverse().find((m) => m.role === "user");
          const latestAsstSub = [...subMsgs].reverse().find((m) => m.role === "assistant");
          const latestGroupAsst = [...groupMessages]
            .reverse()
            .find((m) => m.role === "assistant" && m.personaId === p.id);

          const rawTaskMeta = (latestGroupAsst?.meta as Record<string, unknown> | undefined)
            ?.squadMemberTask;
          const taskMeta = typeof rawTaskMeta === "string" ? rawTaskMeta : null;

          nextMap[p.id] = {
            task: taskMeta
              ? cleanPlainLine(taskMeta, 120)
              : latestUserSub
                ? cleanPlainLine(latestUserSub.content, 120)
                : null,
            latestReply: latestGroupAsst
              ? cleanPlainLine(latestGroupAsst.content, 180)
              : latestAsstSub
                ? cleanPlainLine(latestAsstSub.content, 180)
                : null,
            msgCount: subMsgs.length + groupMessages.filter((m) => m.personaId === p.id).length,
          };
        }),
      );

      setMemberInfoMap(nextMap);
    } finally {
      setLoading(false);
    }
  }, [targetGroup?.id, targetGroup?.updatedAt, liveDispatch?.phase]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  // Idle state: no active chat selected
  if (!activeRoom) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-[#fafbfc] p-6 text-center">
        <GitBranch className="h-5 w-5 text-slate-300" />
        <p className="text-xs text-slate-400">
          {isEn
            ? "Open a chat to view its task map here."
            : "打开一个聊天后，任务结构会显示在这里。"}
        </p>
      </div>
    );
  }

  // Calm idle state: no active AI-formed workflow (e.g. solo 1-on-1 or casual user-grouped folder)
  if (!targetGroup || !hasWorkflow || spokePersonas.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#fafbfc] p-6">
        <div className="flex max-w-[260px] flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-200/80 bg-white shadow-2xs">
            <GitBranch className="h-5 w-5 text-slate-400" />
          </div>
          <div className="mt-3 text-[13px] font-medium text-slate-700">
            {isEn ? "No Active Workflow" : "暂无工作流脑图"}
          </div>
          <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-400">
            {isEn
              ? "When AI decides a task needs multi-role pipelined collaboration, the Task Map will appear here automatically."
              : "日常单聊与手动聚合群保持轻量化。当 AI 判断需要拆解多角色工作流时，任务脑图会自动在此出现。"}
          </p>
        </div>
      </div>
    );
  }

  const activeLiveForGroup =
    liveDispatch && liveDispatch.groupRoomId === targetGroup.id ? liveDispatch : null;
  const persistedSquad = targetGroup.squadState;

  const mainTaskText = (() => {
    if (persistedSquad?.mainBrief?.trim()) return cleanPlainLine(persistedSquad.mainBrief, 160);
    if (targetGroup.sharedBrief?.trim()) return cleanPlainLine(targetGroup.sharedBrief, 160);
    if (targetGroup.runState.goal && !PLACEHOLDER_GOALS.has(targetGroup.runState.goal)) {
      return cleanPlainLine(targetGroup.runState.goal, 160);
    }
    if (activeLiveForGroup?.mainBrief) return cleanPlainLine(activeLiveForGroup.mainBrief, 160);
    return targetGroup.name;
  })();

  const resolveSpokeStatus = (spoke: Persona) => {
    const live = activeLiveForGroup?.members.find(
      (m) => m.personaId === spoke.id || m.personaName === spoke.name,
    );
    const persisted = persistedSquad?.nodes.find(
      (n) => n.personaId === spoke.id || n.name === spoke.name,
    );
    const info = memberInfoMap[spoke.id];
    const directSubRoom = allRooms.find(
      (r) =>
        r.kind === "direct" &&
        (r.primaryPersonaId === spoke.id || r.personas[0]?.id === spoke.id),
    );
    const subRoomId = live?.subRoomId || persisted?.subRoomId || directSubRoom?.id;
    const backendSubRunning = Boolean(subRoomId && liveRoomTurnStatuses[subRoomId]);
    const liveFlowSpeaking = Boolean(
      liveSquadFlow &&
        liveSquadFlow.groupRoomId === targetGroup.id &&
        liveSquadFlow.phase === "dispatching" &&
        (liveSquadFlow.speaker?.id === spoke.id ||
          (subRoomId && liveSquadFlow.activeBackendRoomId === subRoomId)),
    );
    const authoritativeStatus = live?.status || persisted?.status;
    // Closed-loop invariant: ZERO ghost spinners! A node is `running` ONLY while genuinely
    // executing in backend `activeTurnHub` or active `liveSquadFlow`. Stale persisted `running`
    // without a live backend turn automatically degrades to `paused` (interrupted).
    const isRunning = backendSubRunning || liveFlowSpeaking;
    const isStaleRunning = !isRunning && authoritativeStatus === "running";
    const isError = !isRunning && authoritativeStatus === "error";
    const isPaused = !isRunning && (authoritativeStatus === "paused" || isStaleRunning);
    const isSkipped = !isRunning && authoritativeStatus === "skipped";
    const isDone =
      !isRunning &&
      !isError &&
      !isPaused &&
      !isSkipped &&
      (authoritativeStatus ? authoritativeStatus === "done" : Boolean(info?.latestReply));
    const statusReason =
      live?.error ||
      live?.statusReason ||
      persisted?.statusReason ||
      (isStaleRunning
        ? isEn
          ? "Backend execution not active — held as paused"
          : "后台未在运行，已自动归位为暂停"
        : undefined);
    return {
      live,
      persisted,
      info,
      isRunning,
      isError,
      isPaused,
      isSkipped,
      isDone,
      statusReason,
    };
  };

  const doneCount = spokePersonas.filter((spoke) => resolveSpokeStatus(spoke).isDone).length;
  const pendingFollowUps = persistedSquad?.pendingFollowUps || [];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[#f8fafc] px-4 py-4">
      <div className="mx-auto flex min-h-[calc(100%+1px)] w-full max-w-lg shrink-0 flex-col gap-3.5">
        {/* Top Row: Compact Progress + Refresh */}
        <div className="flex items-center justify-between px-0.5">
          <div className="flex items-center gap-2 text-[11.5px] text-slate-500">
            <span className="font-medium text-slate-700">
              {isEn ? "Task Map" : "任务脑图"}
            </span>
            <span>·</span>
            <span>
              {isEn
                ? `${doneCount}/${spokePersonas.length} done`
                : `${doneCount}/${spokePersonas.length} 已完成`}
            </span>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSnapshot()}
            title={isEn ? "Refresh" : "刷新进度"}
            className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-200/60 hover:text-slate-700 disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* 1. Root Node: Main Task */}
        <div className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_4px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] font-medium text-slate-400">
              {isEn ? "Main Task" : "主任务"}
            </div>
            {activeRoom && activeRoom.id !== targetGroup.id && onOpenGroupRoom && (
              <button
                type="button"
                onClick={() => onOpenGroupRoom(targetGroup.id)}
                className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
              >
                <span>{isEn ? "Back to group" : "返回群聊"}</span>
                <ArrowUpRight className="h-3 w-3" />
              </button>
            )}
          </div>
          <div className="mt-1 text-[13.5px] font-semibold leading-snug text-slate-900">
            {targetGroup.name}
          </div>
          {mainTaskText !== targetGroup.name && (
            <p className="mt-1 text-xs leading-relaxed text-slate-600">{mainTaskText}</p>
          )}
          {pendingFollowUps.length > 0 && (
            <div className="mt-2 rounded-xl border border-blue-100 bg-blue-50/70 px-2.5 py-1.5 text-[11px] text-blue-800">
              <span className="font-medium">
                {isEn ? "Appended follow-up: " : "待合并追加需求："}
              </span>
              <span>{pendingFollowUps[pendingFollowUps.length - 1]}</span>
            </div>
          )}
        </div>

        {/* 2. Mind-Map Tree: Lead -> Assigned Members */}
        <div className="pl-2">
          {/* Lead Node */}
          {leadPersona && (
            <div className="flex items-center gap-2.5 rounded-xl border border-slate-200/85 bg-white px-3 py-2.5 shadow-2xs">
              <PersonaAvatar
                avatar={leadPersona.avatar}
                name={leadPersona.name}
                className="h-8 w-8 shrink-0 rounded-lg ring-1 ring-slate-200/70"
                emojiClassName="text-sm"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-semibold text-slate-900">
                    {leadPersona.name}
                  </span>
                  <span className="shrink-0 rounded-md bg-slate-900 px-1.5 py-0.5 text-[9.5px] font-medium text-white">
                    {isEn ? "Lead" : "统筹"}
                  </span>
                </div>
                <div className="truncate text-[11px] text-slate-500">
                  {liveDispatch?.phase === "summarizing"
                    ? isEn
                      ? "Wrapping up final delivery…"
                      : "正在汇总收尾…"
                    : isEn
                      ? "Coordinating members & final wrap-up"
                      : "负责拉人、分工与最终收尾"}
                </div>
              </div>
            </div>
          )}

          {/* Mind-Map Branch Connector + Member Nodes */}
          <div className="relative ml-4 mt-1 border-l-2 border-slate-200/90 pl-4 pt-2">
            <div className="space-y-2">
              {spokePersonas.map((spoke) => {
                const {
                  live,
                  persisted,
                  info,
                  isRunning,
                  isError,
                  isPaused,
                  isSkipped,
                  isDone,
                  statusReason,
                } = resolveSpokeStatus(spoke);
                const isExpanded = expandedMemberId === spoke.id;

                const currentTask =
                  live?.task ||
                  persisted?.task ||
                  info?.task ||
                  spoke.role ||
                  (isEn ? "Ready in group" : "群内待命");

                const replyPreview = live?.liveText
                  ? cleanPlainLine(live.liveText, 220)
                  : live?.replyExcerpt || persisted?.replySummary || info?.latestReply || null;

                return (
                  <div key={spoke.id} className="relative">
                    {/* Horizontal Mind-Map Branch Line */}
                    <span
                      aria-hidden="true"
                      className="absolute -left-4 top-5 h-0.5 w-4 bg-slate-200/90"
                    />

                    <div
                      className={`overflow-hidden rounded-xl border bg-white transition ${
                        isExpanded
                          ? "border-slate-300 shadow-xs"
                          : "border-slate-200/85 hover:border-slate-300"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedMemberId((prev) => (prev === spoke.id ? null : spoke.id))
                        }
                        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left"
                      >
                        <PersonaAvatar
                          avatar={spoke.avatar}
                          name={spoke.name}
                          className="h-8 w-8 shrink-0 rounded-lg ring-1 ring-slate-200/70"
                          emojiClassName="text-sm"
                        />

                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-slate-900">
                            {spoke.name}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-slate-500">
                            {currentTask}
                          </div>
                        </div>

                        {/* Crisp Status Indicator (never overlaps avatar) */}
                        <div className="flex shrink-0 items-center gap-1.5">
                          {isRunning ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-600">
                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              <span>{isEn ? "Working" : "处理中"}</span>
                            </span>
                          ) : isError ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-700">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              <span>{isEn ? "Halted" : "异常停机"}</span>
                            </span>
                          ) : isPaused ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                              <Circle className="h-2 w-2 fill-current" />
                              <span>{isEn ? "Paused" : "已暂停"}</span>
                            </span>
                          ) : isSkipped ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                              <Circle className="h-2 w-2" />
                              <span>{isEn ? "Skipped" : "已跳过"}</span>
                            </span>
                          ) : isDone ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                              <CheckCircle2 className="h-2.5 w-2.5" />
                              <span>{isEn ? "Done" : "已完成"}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                              <Circle className="h-2 w-2" />
                              <span>{isEn ? "Idle" : "待命"}</span>
                            </span>
                          )}
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                          )}
                        </div>
                      </button>

                      {/* Collapsible Details (Hidden by default to keep mind-map clean) */}
                      {isExpanded && (
                        <div className="space-y-2.5 border-t border-slate-100 bg-slate-50/60 px-3 py-2.5 text-[11.5px]">
                          <div>
                            <div className="text-[10.5px] font-medium text-slate-400">
                              {isEn ? "Assigned Task" : "当前分工"}
                            </div>
                            <p className="mt-0.5 leading-relaxed text-slate-700">{currentTask}</p>
                          </div>

                          {statusReason && (
                            <div
                              className={`rounded-lg px-2.5 py-1.5 text-[11px] ${
                                isError
                                  ? "border border-rose-200/80 bg-rose-50/80 text-rose-800"
                                  : "border border-amber-200/80 bg-amber-50/75 text-amber-900"
                              }`}
                            >
                              <span className="font-medium">
                                {isError
                                  ? isEn
                                    ? "Halt reason: "
                                    : "停机原因："
                                  : isEn
                                    ? "Status note: "
                                    : "状态说明："}
                              </span>
                              <span>{statusReason}</span>
                            </div>
                          )}

                          {replyPreview && (
                            <div>
                              <div className="text-[10.5px] font-medium text-slate-400">
                                {isEn ? "Latest Update" : "最新进展"}
                              </div>
                              <p className="mt-0.5 leading-relaxed text-slate-600">
                                {replyPreview}
                              </p>
                            </div>
                          )}

                          {onJumpToDirectPersona && (
                            <div className="flex justify-end pt-0.5">
                              <button
                                type="button"
                                onClick={() =>
                                  onJumpToDirectPersona(spoke, {
                                    observeOnly: true,
                                    groupRoomId: targetGroup?.id,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900"
                              >
                                <span>{isEn ? "Open Member Chat" : "查看单独对话"}</span>
                                <ArrowUpRight className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
