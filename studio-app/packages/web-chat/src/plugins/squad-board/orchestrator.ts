import {
  api,
  type GroupOriginExcerpt,
  type Persona,
  type VirtualRoom,
} from "../../api";
import type {
  SquadDelegateSpec,
  SquadDispatchRunRecord,
  SquadLiveFlowSnapshot,
  SquadPlanSpec,
  SquadRemoveSpec,
} from "./types";

const SQUAD_EVENT_NAME = "tedcub:squad-progress";
const SQUAD_LIVE_EVENT_NAME = "tedcub:squad-live-flow";

const memoryRuns = new Map<string, SquadDispatchRunRecord>();
const liveSnapshotsByGroup = new Map<string, SquadLiveFlowSnapshot>();

function dispatchProgressEvent(record: SquadDispatchRunRecord): void {
  const cloned: SquadDispatchRunRecord = {
    ...record,
    members: record.members.map((m) => ({ ...m })),
  };
  memoryRuns.set(cloned.key, cloned);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SQUAD_EVENT_NAME, { detail: cloned }));
  }
}

function dispatchLiveFlowEvent(groupRoomId: string, snapshot: SquadLiveFlowSnapshot | null): void {
  if (snapshot) {
    const cloned: SquadLiveFlowSnapshot = {
      ...snapshot,
      steps: [...snapshot.steps],
      ...(snapshot.plan ? { plan: snapshot.plan.map((s) => ({ ...s })) } : {}),
      ...(snapshot.interactivePrompt !== undefined
        ? { interactivePrompt: snapshot.interactivePrompt }
        : {}),
      ...(snapshot.pendingApprovals
        ? { pendingApprovals: snapshot.pendingApprovals.map((a) => ({ ...a })) }
        : {}),
    };
    liveSnapshotsByGroup.set(groupRoomId, cloned);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(SQUAD_LIVE_EVENT_NAME, {
          detail: { groupRoomId, snapshot: cloned },
        }),
      );
    }
  } else {
    liveSnapshotsByGroup.delete(groupRoomId);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(SQUAD_LIVE_EVENT_NAME, {
          detail: { groupRoomId, snapshot: null },
        }),
      );
    }
  }
}

export interface SquadBackendSyncHandlers {
  onRoomUpdated?: (room: VirtualRoom) => void;
  onGroupMessagesUpdated?: (groupRoomId: string, room?: VirtualRoom) => void;
  onNotice?: (message: string, roomId?: string) => void;
  onHydrated?: (state: {
    records: SquadDispatchRunRecord[];
    liveFlows: Record<string, SquadLiveFlowSnapshot>;
  }) => void;
}

/**
 * Connects the browser UI as a pure stateless observer to the backend-authoritative
 * SquadPipelineRunner via `/api/squads/events` SSE.
 * Refreshing or reopening the window immediately restores every live squad flow,
 * member status, thinking timeline, and paused micro-control banner with zero execution loss.
 */
export function connectSquadBackendSync(handlers: SquadBackendSyncHandlers = {}): () => void {
  const applySnapshot = (data: {
    records: SquadDispatchRunRecord[];
    liveFlows: Record<string, SquadLiveFlowSnapshot>;
  }) => {
    memoryRuns.clear();
    for (const rec of data.records) {
      memoryRuns.set(rec.key, { ...rec, members: rec.members.map((m) => ({ ...m })) });
    }
    const prevGroupIds = new Set(liveSnapshotsByGroup.keys());
    liveSnapshotsByGroup.clear();
    for (const [groupId, snap] of Object.entries(data.liveFlows)) {
      dispatchLiveFlowEvent(groupId, snap);
      prevGroupIds.delete(groupId);
    }
    for (const clearedGroupId of prevGroupIds) {
      dispatchLiveFlowEvent(clearedGroupId, null);
    }
    for (const rec of data.records) {
      dispatchProgressEvent(rec);
    }
    handlers.onHydrated?.(data);
  };

  // Immediate REST hydration fallback (parallel with SSE connect so first paint is instant)
  void api
    .getSquadState()
    .then(applySnapshot)
    .catch(() => {});

  return api.subscribeSquadEvents({
    onSnapshot: applySnapshot,
    onProgress: ({ record, room }) => {
      dispatchProgressEvent(record);
      if (room) {
        handlers.onRoomUpdated?.(room);
      }
    },
    onLiveFlow: ({ groupRoomId, snapshot }) => {
      dispatchLiveFlowEvent(groupRoomId, snapshot);
    },
    onMessagesUpdated: ({ groupRoomId, room }) => {
      if (room) {
        handlers.onRoomUpdated?.(room);
      }
      handlers.onGroupMessagesUpdated?.(groupRoomId, room);
    },
    onNotice: ({ roomId, message }) => {
      handlers.onNotice?.(message, roomId);
    },
  });
}

export function getSquadDispatchRecord(key: string): SquadDispatchRunRecord | null {
  return memoryRuns.get(key) || null;
}

export function findLatestSquadRecordForRoom(roomId: string): SquadDispatchRunRecord | null {
  if (!roomId) return null;
  let best: SquadDispatchRunRecord | null = null;
  for (const rec of memoryRuns.values()) {
    const matchesRoom =
      rec.groupRoomId === roomId ||
      rec.sourceRoomId === roomId ||
      rec.members.some((m) => m.subRoomId === roomId);
    if (matchesRoom && (!best || rec.updatedAt > best.updatedAt)) {
      best = rec;
    }
  }
  return best;
}

export function getPausedSquadRecordForRoom(roomId: string): SquadDispatchRunRecord | null {
  if (!roomId) return null;
  let best: SquadDispatchRunRecord | null = null;
  for (const rec of memoryRuns.values()) {
    if (rec.phase !== "paused" && rec.phase !== "error") continue;
    if (rec.groupRoomId && liveSnapshotsByGroup.has(rec.groupRoomId)) continue;
    const isGroupMatch = rec.groupRoomId === roomId;
    const isSubMatch =
      rec.pausedSubRoomId === roomId ||
      rec.members.some(
        (m) => m.subRoomId === roomId && (m.status === "paused" || m.status === "error"),
      );
    if ((isGroupMatch || isSubMatch) && (!best || rec.updatedAt > best.updatedAt)) {
      best = rec;
    }
  }
  return best;
}

export function getSquadLiveFlow(groupRoomId: string): SquadLiveFlowSnapshot | null {
  if (!groupRoomId) return null;
  return liveSnapshotsByGroup.get(groupRoomId) || null;
}

export function getAllSquadLiveFlows(): Record<string, SquadLiveFlowSnapshot> {
  const out: Record<string, SquadLiveFlowSnapshot> = {};
  for (const [k, v] of liveSnapshotsByGroup.entries()) {
    out[k] = { ...v, steps: [...v.steps] };
  }
  return out;
}

export function getActiveSquadGroupForRoom(roomId: string): {
  groupRoomId: string;
  role: "group" | "member";
  activeBackendRoomId: string | null;
} | null {
  if (!roomId) return null;
  const directLive = liveSnapshotsByGroup.get(roomId);
  if (directLive) {
    return {
      groupRoomId: directLive.groupRoomId,
      role: "group",
      activeBackendRoomId: directLive.activeBackendRoomId,
    };
  }
  for (const [groupRoomId, snap] of liveSnapshotsByGroup.entries()) {
    if (snap.activeBackendRoomId === roomId) {
      return {
        groupRoomId,
        role: groupRoomId === roomId ? "group" : "member",
        activeBackendRoomId: snap.activeBackendRoomId,
      };
    }
    const rec = memoryRuns.get(snap.recordKey);
    if (rec && rec.members.some((m) => m.subRoomId === roomId)) {
      return {
        groupRoomId,
        role: "member",
        activeBackendRoomId: snap.activeBackendRoomId,
      };
    }
  }
  return null;
}

export function subscribeSquadProgress(
  listener: (record: SquadDispatchRunRecord) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<SquadDispatchRunRecord>).detail;
    if (detail) listener(detail);
  };
  window.addEventListener(SQUAD_EVENT_NAME, handler);
  return () => window.removeEventListener(SQUAD_EVENT_NAME, handler);
}

export function subscribeSquadLiveFlow(
  listener: (ev: { groupRoomId: string; snapshot: SquadLiveFlowSnapshot | null }) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (ev: Event) => {
    const detail = (
      ev as CustomEvent<{ groupRoomId: string; snapshot: SquadLiveFlowSnapshot | null }>
    ).detail;
    if (detail) listener(detail);
  };
  window.addEventListener(SQUAD_LIVE_EVENT_NAME, handler);
  return () => window.removeEventListener(SQUAD_LIVE_EVENT_NAME, handler);
}

export async function recordSquadFollowUpForGroup(
  groupRoom: VirtualRoom,
  followUpText: string,
): Promise<VirtualRoom | null> {
  const clean = followUpText.trim();
  if (!clean) return null;
  try {
    const res = await api.recordSquadFollowUp(groupRoom.id, clean);
    return res.room;
  } catch {
    return null;
  }
}

export function stopSquadFlowByRoom(
  roomId: string,
  source: "group" | "member",
  options?: { skipBackendAbort?: boolean; locale?: "en" | "zh-CN" },
): {
  stopped: boolean;
  groupRoomId: string | null;
  abortedBackendRoomId: string | null;
  record: SquadDispatchRunRecord | null;
} {
  const active = getActiveSquadGroupForRoom(roomId);
  if (!active) {
    return { stopped: false, groupRoomId: null, abortedBackendRoomId: null, record: null };
  }
  const snap = liveSnapshotsByGroup.get(active.groupRoomId);
  const rec = snap ? memoryRuns.get(snap.recordKey) || null : null;

  // Immediate optimistic UI feedback while backend executes authoritative stop
  dispatchLiveFlowEvent(active.groupRoomId, null);
  if (!options?.skipBackendAbort) {
    void api
      .stopSquadFlow({
        roomId,
        source,
        locale: options?.locale,
      })
      .then((res) => {
        if (res.record) dispatchProgressEvent(res.record);
      })
      .catch(() => {});
  }

  return {
    stopped: true,
    groupRoomId: active.groupRoomId,
    abortedBackendRoomId: active.activeBackendRoomId,
    record: rec,
  };
}

export async function pauseSquadFlowForSteer(
  roomId: string,
  source: "group" | "member",
  followUpText?: string,
): Promise<{
  stopped: boolean;
  groupRoomId: string | null;
  abortedBackendRoomId: string | null;
  record: SquadDispatchRunRecord | null;
}> {
  const active = getActiveSquadGroupForRoom(roomId);
  if (!active) {
    return { stopped: false, groupRoomId: null, abortedBackendRoomId: null, record: null };
  }
  dispatchLiveFlowEvent(active.groupRoomId, null);
  const res = await api.stopSquadFlow({
    roomId,
    source,
    reason: "user_append_steer",
    keepUserMessage: source === "member",
    wait: true,
    followUpText,
  });
  if (res.record) {
    dispatchProgressEvent(res.record);
  }
  return {
    stopped: res.stopped,
    groupRoomId: res.groupRoomId,
    abortedBackendRoomId: res.abortedBackendRoomId,
    record: res.record,
  };
}

export function abandonSquadFlow(groupRoomId: string, locale: "en" | "zh-CN" = "zh-CN"): void {
  dispatchLiveFlowEvent(groupRoomId, null);
  void api
    .abandonSquadFlow(groupRoomId, locale)
    .catch(() => {});
}

export interface ExecuteSquadPlanCallbacks {
  onRoomsAndPersonasUpdated: (rooms: VirtualRoom[], personas: Persona[]) => void;
  onFocusGroup: (groupRoom: VirtualRoom) => void;
  onGroupMessagesUpdated?: (groupRoomId: string) => Promise<void> | void;
  onSystemNotice?: (message: string, roomId?: string) => void;
  locale?: "en" | "zh-CN";
}

export async function executeShallowSquadDispatch(params: {
  recordKey: string;
  sourceRoom: VirtualRoom;
  originalUserMessage?: string;
  hadEarlierDirectHistory?: boolean;
  priorDirectExcerpts?: GroupOriginExcerpt[];
  plan: SquadPlanSpec;
  selectedDelegates: SquadDelegateSpec[];
  selectedRemovals?: SquadRemoveSpec[];
  existingPersonas: Persona[];
  callbacks: ExecuteSquadPlanCallbacks;
}): Promise<SquadDispatchRunRecord> {
  const res = await api.executeSquadDispatch({
    recordKey: params.recordKey,
    sourceRoomId: params.sourceRoom.id,
    originalUserMessage: params.originalUserMessage,
    hadEarlierDirectHistory: params.hadEarlierDirectHistory,
    priorDirectExcerpts: params.priorDirectExcerpts,
    plan: params.plan,
    selectedDelegates: params.selectedDelegates,
    selectedRemovals: params.selectedRemovals,
    locale: params.callbacks.locale,
  });
  dispatchProgressEvent(res.record);
  params.callbacks.onRoomsAndPersonasUpdated(res.rooms, res.personas);
  params.callbacks.onFocusGroup(res.groupRoom);
  await params.callbacks.onGroupMessagesUpdated?.(res.groupRoom.id);
  return res.record;
}

export async function resumeSquadFlow(params: {
  recordKey: string;
  mode: "with_latest" | "skip_current";
  allRooms: VirtualRoom[];
  existingPersonas: Persona[];
  callbacks: ExecuteSquadPlanCallbacks;
}): Promise<SquadDispatchRunRecord | null> {
  const res = await api.resumeSquadFlow({
    recordKey: params.recordKey,
    mode: params.mode,
    locale: params.callbacks.locale,
  });
  dispatchProgressEvent(res.record);
  params.callbacks.onRoomsAndPersonasUpdated(res.rooms, res.personas);
  params.callbacks.onFocusGroup(res.groupRoom);
  await params.callbacks.onGroupMessagesUpdated?.(res.groupRoom.id);
  return res.record;
}
