export type ReadingAnchor =
  | { pinnedBottom: true }
  | {
      pinnedBottom: false;
      messageId: string;
      mode: "top" | "ratio";
      viewportOffsetPx: number;
      ratioInMessage: number;
    };

export interface SavedRoomScrollState {
  anchor: ReadingAnchor;
  scrollTop: number;
  isNearBottom: boolean;
}

export interface MessageRectSample {
  messageId: string;
  top: number;
  bottom: number;
  height: number;
}

export interface RoomScrollStore {
  get: (roomId: string) => SavedRoomScrollState | undefined;
  save: (roomId: string, state: SavedRoomScrollState) => void;
  delete: (roomId: string) => void;
  clear: () => void;
  size: () => number;
}

export function createRoomScrollStore(maxEntries = 120): RoomScrollStore {
  const store = new Map<string, SavedRoomScrollState>();
  return {
    get: (roomId: string) => store.get(roomId),
    save: (roomId: string, state: SavedRoomScrollState) => {
      store.delete(roomId);
      store.set(roomId, state);
      if (store.size > maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey) store.delete(oldestKey);
      }
    },
    delete: (roomId: string) => {
      store.delete(roomId);
    },
    clear: () => {
      store.clear();
    },
    size: () => store.size,
  };
}

/**
 * Compute a message-anchored reading position from viewport geometry.
 * Returns `{ pinnedBottom: true }` when near the bottom, otherwise binds to the
 * message intersecting the upper-quarter reading line (or first visible fallback).
 */
export function computeReadingAnchorFromRects(params: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  isNearBottom: boolean;
  containerTop: number;
  containerHeight: number;
  nodes: MessageRectSample[];
  fallbackAnchor: ReadingAnchor;
}): ReadingAnchor {
  const distance = params.scrollHeight - params.scrollTop - params.clientHeight;
  if (distance < 90 || params.isNearBottom) {
    return { pinnedBottom: true };
  }
  if (params.containerHeight < 40) {
    return params.fallbackAnchor;
  }

  const readingLineOffset = Math.min(120, Math.round(params.containerHeight * 0.25));
  const readingLineY = params.containerTop + readingLineOffset;
  let fallbackNode: MessageRectSample | null = null;

  for (let i = 0; i < params.nodes.length; i += 1) {
    const node = params.nodes[i];
    if (node.height <= 0 || !node.messageId) continue;
    if (node.top <= readingLineY && node.bottom >= readingLineY) {
      const ratio = Math.max(0, Math.min(1, (readingLineY - node.top) / Math.max(1, node.height)));
      return {
        pinnedBottom: false,
        messageId: node.messageId,
        mode: "ratio",
        viewportOffsetPx: readingLineOffset,
        ratioInMessage: ratio,
      };
    }
    if (!fallbackNode && node.bottom > params.containerTop + 8) {
      fallbackNode = node;
    }
  }

  if (fallbackNode) {
    return {
      pinnedBottom: false,
      messageId: fallbackNode.messageId,
      mode: "top",
      viewportOffsetPx: fallbackNode.top - params.containerTop,
      ratioInMessage: 0,
    };
  }

  return { pinnedBottom: true };
}

/**
 * Compute the exact `scrollTop` needed to restore a saved `ReadingAnchor`.
 * Returns `nextScrollTop: null` when layout geometry is not measurable yet (e.g. collapsed/hidden)
 * or when the target node is missing and no fallback `scrollTop` is available.
 */
export function computeRestoredScrollTop(params: {
  anchor: ReadingAnchor | null;
  currentScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  containerTop: number;
  containerHeight: number;
  targetRect: { top: number; height: number } | null;
  fallbackScrollTop: number | null;
}): { nextScrollTop: number | null; isNearBottom: boolean } {
  const { anchor } = params;
  if (!anchor) {
    return { nextScrollTop: null, isNearBottom: true };
  }
  const maxTop = Math.max(0, params.scrollHeight - params.clientHeight);
  if (anchor.pinnedBottom) {
    return { nextScrollTop: maxTop, isNearBottom: true };
  }
  if (!params.targetRect) {
    if (params.fallbackScrollTop === null) {
      return { nextScrollTop: null, isNearBottom: false };
    }
    const clampedFallback = Math.max(0, Math.min(maxTop, params.fallbackScrollTop));
    const distance = params.scrollHeight - clampedFallback - params.clientHeight;
    return { nextScrollTop: clampedFallback, isNearBottom: distance < 90 };
  }
  if (params.containerHeight < 40 || params.targetRect.height <= 0) {
    return { nextScrollTop: null, isNearBottom: false };
  }

  const targetAbsTop = params.currentScrollTop + (params.targetRect.top - params.containerTop);
  const rawNextTop =
    anchor.mode === "ratio"
      ? targetAbsTop + anchor.ratioInMessage * params.targetRect.height - anchor.viewportOffsetPx
      : targetAbsTop - anchor.viewportOffsetPx;
  const clampedTop = Math.max(0, Math.min(maxTop, rawNextTop));
  const distance = params.scrollHeight - clampedTop - params.clientHeight;
  return { nextScrollTop: clampedTop, isNearBottom: distance < 90 };
}

/**
 * Cleanup effects run AFTER React has committed the next room's DOM to the shared scroll element.
 * Only snapshot the DOM when still attached to the same room (e.g. unmount), never across room switches.
 */
export function shouldPersistRoomScrollCleanup(params: {
  cleanupRoomId: string;
  currentRoomId: string;
  settledForRoomId: string | null;
  messagesReady: boolean;
  wasViewingHistoricalSegment: boolean;
  isViewingHistoricalSegment: boolean;
  hasHighlightedMessage: boolean;
}): boolean {
  return (
    Boolean(params.cleanupRoomId) &&
    params.currentRoomId === params.cleanupRoomId &&
    params.settledForRoomId === params.cleanupRoomId &&
    params.messagesReady &&
    !params.wasViewingHistoricalSegment &&
    !params.isViewingHistoricalSegment &&
    !params.hasHighlightedMessage
  );
}

export function shouldStopAutoChaseOnWheel(deltaY: number): boolean {
  return deltaY < 0;
}

export function shouldStopAutoChaseOnScroll(scrollTop: number, lastWrittenTop: number): boolean {
  return scrollTop < lastWrittenTop - 2;
}

export const HEAD_ANCHOR_TOP_GAP_PX = 14;

export interface MessageAnchorMeta {
  id: string;
  role: "user" | "assistant" | "system";
}

export interface UnreadEntrySignal {
  roomId: string;
  afterMessageId: string | null;
  seq: number;
  /** Minimum per-room server-fresh load version required before consuming the signal. */
  minFreshVersion: number;
}

export function isOptimisticMessageId(id: string | null | undefined): boolean {
  if (!id) return true;
  return id.startsWith("temp_") || id.startsWith("reattach_temp_");
}

/**
 * Find the latest persisted (non-optimistic) message ID so room last-seen checkpoints
 * never store transient `temp_*` IDs that disappear after server reconciliation.
 */
export function findLastPersistedMessageId(
  messages: readonly MessageAnchorMeta[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const id = messages[i]?.id;
    if (id && !isOptimisticMessageId(id)) {
      return id;
    }
  }
  return null;
}

/**
 * Guard against consuming an unread-entry anchor signal while rendering stale
 * in-memory cached messages before the fresh server response arrives.
 */
export function isUnreadEntrySignalReady(params: {
  signal: UnreadEntrySignal | null | undefined;
  roomId: string;
  roomFreshVersion: number;
}): boolean {
  const { signal, roomId, roomFreshVersion } = params;
  if (!signal || signal.roomId !== roomId) return false;
  return roomFreshVersion >= signal.minFreshVersion;
}

export function computePrependScrollTop(
  prevScrollTop: number,
  prevScrollHeight: number,
  nextScrollHeight: number,
): number | null {
  if (nextScrollHeight <= prevScrollHeight) return null;
  return prevScrollTop + (nextScrollHeight - prevScrollHeight);
}

/**
 * Find the first unread assistant reply to anchor at its avatar top.
 * - When `afterMessageId` is found in `messages`, returns the first assistant message after it.
 * - When `afterMessageId` is null or outside the loaded slice (e.g. cold boot / deep backlog),
 *   falls back to the LATEST assistant message so users always land on the newest reply's avatar
 *   instead of an older consecutive AI reply from hours/days ago.
 */
export function findFirstUnreadAssistantMessageId(
  messages: readonly MessageAnchorMeta[],
  afterMessageId: string | null,
): string | null {
  if (messages.length === 0) return null;

  if (afterMessageId) {
    const idx = messages.findIndex((m) => m.id === afterMessageId);
    if (idx >= 0) {
      for (let i = idx + 1; i < messages.length; i += 1) {
        if (messages[i].role === "assistant") {
          return messages[i].id;
        }
      }
      return null;
    }
  }

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "assistant") {
      return messages[i].id;
    }
  }
  return null;
}

const ROOM_LAST_SEEN_STORAGE_KEY = "tedcub_room_last_seen_msg_v1";

export function loadRoomLastSeenMap(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(ROOM_LAST_SEEN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === "string" && typeof v === "string" && v && !isOptimisticMessageId(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveRoomLastSeenMap(map: Record<string, string>, maxEntries = 120): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(map).filter(([, v]) => Boolean(v) && !isOptimisticMessageId(v));
    const trimmed = entries.length > maxEntries ? entries.slice(-maxEntries) : entries;
    window.localStorage.setItem(ROOM_LAST_SEEN_STORAGE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

/**
 * Use smooth scrolling for nearby jumps (<= 3 viewports) and instant jumps for very long
 * history leaps so clicking ↓ from 20,000px above lands cleanly on the avatar top without lag.
 */
export function shouldUseSmoothScroll(
  currentScrollTop: number,
  targetScrollTop: number,
  clientHeight: number,
): boolean {
  const maxSmoothDistance = Math.max(clientHeight * 3, 1800);
  return Math.abs(targetScrollTop - currentScrollTop) <= maxSmoothDistance;
}

/**
 * Compute the scrollTop that places a target message's avatar top at `topGapPx`
 * below the viewport top, naturally clamped to `maxTop` so short replies never leave
 * artificial blank space at the bottom.
 */
export function computeMessageHeadScrollTop(params: {
  currentScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  containerTop: number;
  targetTop: number;
  topGapPx?: number;
}): { nextScrollTop: number; isNearBottom: boolean; clampedByBottom: boolean } {
  const topGapPx = params.topGapPx ?? HEAD_ANCHOR_TOP_GAP_PX;
  const maxTop = Math.max(0, params.scrollHeight - params.clientHeight);
  const targetAbsTop = params.currentScrollTop + (params.targetTop - params.containerTop);
  const desiredTop = Math.max(0, targetAbsTop - topGapPx);
  const clampedByBottom = desiredTop >= maxTop;
  const nextScrollTop = Math.min(maxTop, desiredTop);
  const distance = params.scrollHeight - nextScrollTop - params.clientHeight;
  return {
    nextScrollTop,
    isNearBottom: distance < 90,
    clampedByBottom,
  };
}

/**
 * Compute the smooth auto-chase target during live streaming so a long AI reply
 * never pushes its own avatar/opening paragraph above the top of the viewport.
 * - Short replies (< 1 viewport): chases all the way to `maxBottomTop` naturally.
 * - Long replies (> 1 viewport): brakes smoothly once the reply's avatar top reaches `topGapPx`.
 * - If the user has already scrolled past the head cap (reading downward), stops capping.
 */
export function computeCappedChaseTarget(params: {
  currentScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  containerTop: number;
  headElementTop: number | null;
  topGapPx?: number;
}): { targetScrollTop: number; hitHeadCap: boolean } {
  const maxBottomTop = Math.max(0, params.scrollHeight - params.clientHeight);
  if (params.headElementTop === null) {
    return { targetScrollTop: maxBottomTop, hitHeadCap: false };
  }
  const topGapPx = params.topGapPx ?? HEAD_ANCHOR_TOP_GAP_PX;
  const headAbsTop = params.currentScrollTop + (params.headElementTop - params.containerTop);
  const headCapTop = Math.max(0, headAbsTop - topGapPx);

  if (maxBottomTop <= headCapTop) {
    return { targetScrollTop: maxBottomTop, hitHeadCap: false };
  }
  // User manually scrolled downward past the reply head: let them chase bottom freely
  if (params.currentScrollTop > headCapTop + 8) {
    return { targetScrollTop: maxBottomTop, hitHeadCap: false };
  }
  return { targetScrollTop: headCapTop, hitHeadCap: true };
}

/**
 * Find the most recent conversation message (assistant or user, ignoring system notices)
 * so both smart-down (↓) and bottom-triggered back-to-head (↑) share the exact same
 * "start of the latest person's message (with avatar)" anchor.
 */
export function findLatestMessageHeadId(
  messages: readonly MessageAnchorMeta[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "assistant" || messages[i].role === "user") {
      return messages[i].id;
    }
  }
  return null;
}

/**
 * Backward-compatible alias kept for callers/tests targeting the latest assistant reply.
 */
export function findLatestAssistantMessageId(
  messages: readonly MessageAnchorMeta[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "assistant") {
      return messages[i].id;
    }
  }
  return null;
}

/**
 * Unified smart-down (↓) target resolution:
 * - When reading older history above the latest message's avatar top (`currentScrollTop < headTop - 16`),
 *   clicking ↓ jumps to the start (avatar top) of the latest message instead of mindlessly slamming to the bottom
 *   (short messages naturally clamp to bottom via `maxTop`).
 * - Once the viewport is already at or past the latest message's head, clicking ↓ smoothly jumps to the bottom.
 */
export function computeSmartDownTarget(params: {
  currentScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  containerTop: number;
  targetHeadTop: number | null;
  topGapPx?: number;
}): { action: "head" | "bottom"; nextScrollTop: number } {
  const maxTop = Math.max(0, params.scrollHeight - params.clientHeight);
  if (params.targetHeadTop === null) {
    return { action: "bottom", nextScrollTop: maxTop };
  }
  const { nextScrollTop: headScrollTop } = computeMessageHeadScrollTop({
    currentScrollTop: params.currentScrollTop,
    scrollHeight: params.scrollHeight,
    clientHeight: params.clientHeight,
    containerTop: params.containerTop,
    targetTop: params.targetHeadTop,
    topGapPx: params.topGapPx,
  });
  if (params.currentScrollTop < headScrollTop - 16) {
    return { action: "head", nextScrollTop: headScrollTop };
  }
  return { action: "bottom", nextScrollTop: maxTop };
}

/**
 * Decide whether the transient bottom-triggered "jump back to latest message head" (↑)
 * button should appear:
 * - Only when the scroll position has reached the bottom (`distanceToBottom <= 24`).
 * - Only when the latest message's avatar top is already scrolled above the
 *   viewport top (`latestHeadTop < containerTop + topGapPx - 24`), so short replies
 *   whose head is already visible never trigger a pointless button.
 */
export function shouldShowBackToLatestHeadButton(params: {
  distanceToBottom: number;
  latestHeadTop: number | null;
  containerTop: number;
  topGapPx?: number;
}): boolean {
  if (params.distanceToBottom > 24) return false;
  if (params.latestHeadTop === null) return false;
  const topGapPx = params.topGapPx ?? HEAD_ANCHOR_TOP_GAP_PX;
  return params.latestHeadTop < params.containerTop + topGapPx - 24;
}
