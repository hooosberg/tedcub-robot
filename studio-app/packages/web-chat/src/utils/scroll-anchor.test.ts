import assert from "node:assert/strict";
import test from "node:test";
import {
  HEAD_ANCHOR_TOP_GAP_PX,
  computeCappedChaseTarget,
  computeMessageHeadScrollTop,
  computePrependScrollTop,
  computeReadingAnchorFromRects,
  computeRestoredScrollTop,
  computeSmartDownTarget,
  createRoomScrollStore,
  findFirstUnreadAssistantMessageId,
  findLastPersistedMessageId,
  findLatestAssistantMessageId,
  findLatestMessageHeadId,
  isUnreadEntrySignalReady,
  shouldPersistRoomScrollCleanup,
  shouldShowBackToLatestHeadButton,
  shouldStopAutoChaseOnScroll,
  shouldStopAutoChaseOnWheel,
} from "./scroll-anchor";

test("shouldPersistRoomScrollCleanup rejects cross-room DOM pollution after room switch", () => {
  assert.equal(
    shouldPersistRoomScrollCleanup({
      cleanupRoomId: "room_a",
      currentRoomId: "room_b",
      settledForRoomId: "room_a",
      messagesReady: true,
      wasViewingHistoricalSegment: false,
      isViewingHistoricalSegment: false,
      hasHighlightedMessage: false,
    }),
    false,
  );

  // Also skips cleanup if leaving a historical segment back to latest
  assert.equal(
    shouldPersistRoomScrollCleanup({
      cleanupRoomId: "room_a",
      currentRoomId: "room_a",
      settledForRoomId: "room_a",
      messagesReady: true,
      wasViewingHistoricalSegment: true,
      isViewingHistoricalSegment: false,
      hasHighlightedMessage: false,
    }),
    false,
  );

  // Allows cleanup only when still on the same settled active room
  assert.equal(
    shouldPersistRoomScrollCleanup({
      cleanupRoomId: "room_a",
      currentRoomId: "room_a",
      settledForRoomId: "room_a",
      messagesReady: true,
      wasViewingHistoricalSegment: false,
      isViewingHistoricalSegment: false,
      hasHighlightedMessage: false,
    }),
    true,
  );
});

test("computeReadingAnchorFromRects captures exact message ratio away from bottom", () => {
  const anchor = computeReadingAnchorFromRects({
    scrollTop: 1500,
    scrollHeight: 4000,
    clientHeight: 700,
    isNearBottom: false,
    containerTop: 100,
    containerHeight: 700,
    nodes: [
      { messageId: "m1", top: -200, bottom: 150, height: 350 },
      { messageId: "m2", top: 166, bottom: 566, height: 400 },
      { messageId: "m3", top: 582, bottom: 982, height: 400 },
    ],
    fallbackAnchor: { pinnedBottom: true },
  });

  // readingLineOffset = min(120, round(700 * 0.25)) = 120 -> readingLineY = 220 (inside m2)
  assert.equal(anchor.pinnedBottom, false);
  if (!anchor.pinnedBottom) {
    assert.equal(anchor.messageId, "m2");
    assert.equal(anchor.mode, "ratio");
    assert.equal(anchor.viewportOffsetPx, 120);
    assert.ok(Math.abs(anchor.ratioInMessage - (220 - 166) / 400) < 1e-6);
  }
});

test("computeRestoredScrollTop restores exact anchor even if scrollTop started at 0", () => {
  // Capture anchor while scrolled to scrollTop=1500
  const anchor = computeReadingAnchorFromRects({
    scrollTop: 1500,
    scrollHeight: 4000,
    clientHeight: 700,
    isNearBottom: false,
    containerTop: 100,
    containerHeight: 700,
    nodes: [{ messageId: "m2", top: 166, bottom: 566, height: 400 }],
    fallbackAnchor: { pinnedBottom: true },
  });

  // Simulate returning to roomA when scrollTop was reset to 0 (so m2 is currently at top = 1666)
  // and even after an earlier message grew by +300px (so m2 is at top = 1966)!
  const restored = computeRestoredScrollTop({
    anchor,
    currentScrollTop: 0,
    scrollHeight: 4300,
    clientHeight: 700,
    containerTop: 100,
    containerHeight: 700,
    targetRect: { top: 1966, height: 400 },
    fallbackScrollTop: 1500,
  });

  // m2 was at absTop 1566 before (+300 growth -> 1866), so restored scrollTop should be 1800
  assert.equal(restored.nextScrollTop, 1800);
  assert.equal(restored.isNearBottom, false);
});

test("computeRestoredScrollTop handles missing target via fallbackScrollTop and skips hidden containers", () => {
  const hidden = computeRestoredScrollTop({
    anchor: {
      pinnedBottom: false,
      messageId: "m2",
      mode: "ratio",
      viewportOffsetPx: 120,
      ratioInMessage: 0.2,
    },
    currentScrollTop: 0,
    scrollHeight: 4000,
    clientHeight: 0,
    containerTop: 0,
    containerHeight: 0,
    targetRect: { top: 0, height: 0 },
    fallbackScrollTop: 1500,
  });
  assert.equal(hidden.nextScrollTop, null);

  const fallback = computeRestoredScrollTop({
    anchor: {
      pinnedBottom: false,
      messageId: "missing",
      mode: "ratio",
      viewportOffsetPx: 120,
      ratioInMessage: 0.2,
    },
    currentScrollTop: 0,
    scrollHeight: 2000,
    clientHeight: 700,
    containerTop: 100,
    containerHeight: 700,
    targetRect: null,
    fallbackScrollTop: 1500,
  });
  assert.equal(fallback.nextScrollTop, 1300); // clamped to maxTop (2000 - 700)
  assert.equal(fallback.isNearBottom, true);
});

test("auto-chase yields on any upward micro-wheel or small drag and store evicts LRU", () => {
  assert.equal(shouldStopAutoChaseOnWheel(-1), true);
  assert.equal(shouldStopAutoChaseOnWheel(0), false);
  assert.equal(shouldStopAutoChaseOnWheel(4), false);

  assert.equal(shouldStopAutoChaseOnScroll(997, 1000), true);
  assert.equal(shouldStopAutoChaseOnScroll(999, 1000), false);

  assert.equal(computePrependScrollTop(40, 1200, 3200), 2040);
  assert.equal(computePrependScrollTop(40, 1200, 1200), null);

  const store = createRoomScrollStore(2);
  store.save("r1", { anchor: { pinnedBottom: true }, scrollTop: 100, isNearBottom: true });
  store.save("r2", { anchor: { pinnedBottom: true }, scrollTop: 200, isNearBottom: true });
  store.save("r3", { anchor: { pinnedBottom: true }, scrollTop: 300, isNearBottom: true });
  assert.equal(store.size(), 2);
  assert.equal(store.get("r1"), undefined);
  assert.equal(store.get("r3")?.scrollTop, 300);
});

test("findFirstUnreadAssistantMessageId picks first assistant reply in a multi-message unread batch", () => {
  const msgs = [
    { id: "u1", role: "user" as const },
    { id: "a1", role: "assistant" as const },
    { id: "u2", role: "user" as const },
    { id: "sys1", role: "system" as const },
    { id: "a2", role: "assistant" as const },
    { id: "a3", role: "assistant" as const },
    { id: "a4", role: "assistant" as const },
  ];

  // Normal unread entry with known last-seen message: skips system notice and lands on first AI reply (a2)
  assert.equal(findFirstUnreadAssistantMessageId(msgs, "u2"), "a2");
  // When user left before u2 as well: still lands on first new assistant reply after a1 -> a2
  assert.equal(findFirstUnreadAssistantMessageId(msgs, "a1"), "a2");
  // Cold boot / missing last-seen ID: falls back to the LATEST assistant reply (a4) so users
  // never land on an older consecutive AI message from hours ago
  assert.equal(findFirstUnreadAssistantMessageId(msgs, null), "a4");
  assert.equal(findFirstUnreadAssistantMessageId(msgs, "older_evicted_id"), "a4");
  // Stale cache where afterMessageId is still the tail: returns null so caller waits for fresh fetch
  assert.equal(findFirstUnreadAssistantMessageId(msgs, "a4"), null);

  // Notification-only room with no user messages: lands on latest assistant message
  const notifMsgs = [
    { id: "n1", role: "assistant" as const },
    { id: "n2", role: "assistant" as const },
  ];
  assert.equal(findFirstUnreadAssistantMessageId(notifMsgs, null), "n2");
  assert.equal(findFirstUnreadAssistantMessageId(notifMsgs, "n1"), "n2");
});

test("computeMessageHeadScrollTop anchors long replies at avatar top and clamps short replies cleanly", () => {
  // Long reply extending well below viewport: places avatar top at containerTop + 14px
  const longReply = computeMessageHeadScrollTop({
    currentScrollTop: 1000,
    scrollHeight: 3600,
    clientHeight: 700,
    containerTop: 100,
    targetTop: 1200, // absTop = 1000 + (1200 - 100) = 2100
  });
  assert.equal(longReply.nextScrollTop, 2100 - HEAD_ANCHOR_TOP_GAP_PX);
  assert.equal(longReply.isNearBottom, false);
  assert.equal(longReply.clampedByBottom, false);

  // Short reply (< 1 viewport tall): naturally clamped to maxTop without artificial blank space
  const shortReply = computeMessageHeadScrollTop({
    currentScrollTop: 0,
    scrollHeight: 2000,
    clientHeight: 700,
    containerTop: 100,
    targetTop: 1800, // absTop = 1700, desiredTop = 1686 > maxTop (1300)
  });
  assert.equal(shortReply.nextScrollTop, 1300);
  assert.equal(shortReply.isNearBottom, true);
  assert.equal(shortReply.clampedByBottom, true);
});

test("computeCappedChaseTarget brakes at reply avatar top once streaming exceeds one viewport", () => {
  // 1. Short streaming reply (< 1 viewport): chases bottom freely
  const shortStream = computeCappedChaseTarget({
    currentScrollTop: 800,
    scrollHeight: 1650,
    clientHeight: 700,
    containerTop: 100,
    headElementTop: 400, // absTop = 800 + 300 = 1100 -> headCapTop = 1086; maxBottomTop = 950 <= 1086
  });
  assert.equal(shortStream.targetScrollTop, 950);
  assert.equal(shortStream.hitHeadCap, false);

  // 2. Long streaming reply (> 1 viewport): brakes smoothly at avatar top (1086) instead of pushing opening off-screen
  const longStream = computeCappedChaseTarget({
    currentScrollTop: 1020,
    scrollHeight: 2500,
    clientHeight: 700,
    containerTop: 100,
    headElementTop: 180, // absTop = 1020 + 80 = 1100 -> headCapTop = 1086; maxBottomTop = 1800 > 1086
  });
  assert.equal(longStream.targetScrollTop, 1100 - HEAD_ANCHOR_TOP_GAP_PX);
  assert.equal(longStream.hitHeadCap, true);

  // 3. User manually scrolled downward past headCapTop to read the live tail: stops capping
  const userScrolledDown = computeCappedChaseTarget({
    currentScrollTop: 1300,
    scrollHeight: 2500,
    clientHeight: 700,
    containerTop: 100,
    headElementTop: -100, // absTop = 1300 + (-200) = 1100 -> headCapTop = 1086; currentScrollTop 1300 > 1094
  });
  assert.equal(userScrolledDown.targetScrollTop, 1800);
  assert.equal(userScrolledDown.hitHeadCap, false);
});

test("findLatestAssistantMessageId and shouldShowBackToLatestHeadButton gate transient ↑ button strictly", () => {
  assert.equal(
    findLatestAssistantMessageId([
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "u2", role: "user" },
      { id: "a2", role: "assistant" },
      { id: "s1", role: "system" },
    ]),
    "a2",
  );
  assert.equal(findLatestAssistantMessageId([{ id: "u1", role: "user" }]), null);

  // At bottom AND latest reply head is scrolled above viewport -> show ↑
  assert.equal(
    shouldShowBackToLatestHeadButton({
      distanceToBottom: 0,
      latestHeadTop: -120,
      containerTop: 100,
    }),
    true,
  );

  // At bottom BUT short reply (head still visible inside viewport) -> do NOT show ↑
  assert.equal(
    shouldShowBackToLatestHeadButton({
      distanceToBottom: 0,
      latestHeadTop: 220,
      containerTop: 100,
    }),
    false,
  );

  // Not at bottom -> do NOT show ↑
  assert.equal(
    shouldShowBackToLatestHeadButton({
      distanceToBottom: 80,
      latestHeadTop: -120,
      containerTop: 100,
    }),
    false,
  );

  // Missing DOM node -> do NOT show ↑
  assert.equal(
    shouldShowBackToLatestHeadButton({
      distanceToBottom: 0,
      latestHeadTop: null,
      containerTop: 100,
    }),
    false,
  );
});

test("findLatestMessageHeadId and computeSmartDownTarget unify ↓ to jump to latest message head first, then bottom", () => {
  assert.equal(
    findLatestMessageHeadId([
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "u2", role: "user" },
      { id: "s1", role: "system" },
    ]),
    "u2",
  );
  assert.equal(findLatestMessageHeadId([{ id: "s1", role: "system" }]), null);

  // 1. Reading far above a long latest message: first ↓ jumps to latest message avatar top (1600 - 14 = 1586)
  const aboveHead = computeSmartDownTarget({
    currentScrollTop: 200,
    scrollHeight: 3000,
    clientHeight: 700,
    containerTop: 100,
    targetHeadTop: 1500, // absTop = 200 + (1500 - 100) = 1600 -> headScrollTop = 1586
  });
  assert.equal(aboveHead.action, "head");
  assert.equal(aboveHead.nextScrollTop, 1600 - HEAD_ANCHOR_TOP_GAP_PX);

  // 2. Already landed at the latest message head (or reading halfway through it): second ↓ jumps to bottom (2300)
  const atHead = computeSmartDownTarget({
    currentScrollTop: 1586,
    scrollHeight: 3000,
    clientHeight: 700,
    containerTop: 100,
    targetHeadTop: 114, // absTop = 1586 + (114 - 100) = 1600 -> headScrollTop = 1586
  });
  assert.equal(atHead.action, "bottom");
  assert.equal(atHead.nextScrollTop, 2300);

  const midReply = computeSmartDownTarget({
    currentScrollTop: 1900,
    scrollHeight: 3000,
    clientHeight: 700,
    containerTop: 100,
    targetHeadTop: -200, // absTop = 1900 + (-300) = 1600 -> headScrollTop = 1586 < 1900
  });
  assert.equal(midReply.action, "bottom");
  assert.equal(midReply.nextScrollTop, 2300);

  // 3. Short latest message (< 1 viewport): headScrollTop clamps naturally to maxTop (1300)
  const shortLatest = computeSmartDownTarget({
    currentScrollTop: 100,
    scrollHeight: 2000,
    clientHeight: 700,
    containerTop: 100,
    targetHeadTop: 1700, // absTop = 100 + 1600 = 1700 -> desired 1686 clamped to maxTop 1300
  });
  assert.equal(shortLatest.action, "head");
  assert.equal(shortLatest.nextScrollTop, 1300);
});

test("findLastPersistedMessageId skips optimistic temp IDs & isUnreadEntrySignalReady waits for fresh fetch", () => {
  assert.equal(
    findLastPersistedMessageId([
      { id: "msg_1", role: "user" },
      { id: "msg_2", role: "assistant" },
      { id: "temp_176500001", role: "user" },
      { id: "reattach_temp_2", role: "user" },
    ]),
    "msg_2",
  );
  assert.equal(
    findLastPersistedMessageId([{ id: "temp_only", role: "user" }]),
    null,
  );

  const signal = {
    roomId: "room_a",
    afterMessageId: "msg_2",
    seq: 1,
    minFreshVersion: 2,
  };
  // Stale cache hydration (version still 1) MUST NOT consume the unread signal prematurely
  assert.equal(
    isUnreadEntrySignalReady({ signal, roomId: "room_a", roomFreshVersion: 1 }),
    false,
  );
  // Different room never matches
  assert.equal(
    isUnreadEntrySignalReady({ signal, roomId: "room_b", roomFreshVersion: 2 }),
    false,
  );
  // Once server fresh fetch bumps version to 2, signal becomes ready
  assert.equal(
    isUnreadEntrySignalReady({ signal, roomId: "room_a", roomFreshVersion: 2 }),
    true,
  );
});
