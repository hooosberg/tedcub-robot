import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SopKernel } from "./kernel.js";

function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-lifecycle-perf-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
      sopHubDir: null,
    });

    // 1. Create a partner & have a multi-turn conversation
    const { room, persona } = kernel.createDirectRoomFromPrompt(
      "Plan our launch checklist for v2.0",
      "en",
    );
    kernel.updatePersona(persona.id, {
      name: "Alex Rivera",
      role: "Release Lead",
      profileInitialized: true,
    });

    const t1 = kernel.preTurn(room.id, "First message before delete chat", { locale: "en" });
    kernel.postTurn(room.id, "Understood, tracking first message.", { persona: t1.context.persona });
    assert.equal(t1.context.windowMessages.length, 1);

    const beforeClear = kernel.getRoomMessagesWindow(room.id, { limit: 50, windowHours: 24 });
    assert.equal(beforeClear.messages.length, 2, "Expected 2 visible messages before clear");

    // 2. Layer 1: Delete Chat (clearRoomChat)
    const clearRes = kernel.clearRoomChat(room.id);
    assert.equal(clearRes.cleared, true);
    // Room is removed from active Chats list (archived=true)
    const clearedRoom = clearRes.rooms.find((r) => r.id === room.id);
    assert.ok(clearedRoom?.archived, "Cleared chat should be hidden from active Chats list");
    // Persona MUST remain in Contacts!
    assert.ok(
      clearRes.personas.some((p) => p.id === persona.id),
      "Deleting chat must keep persona in Contacts",
    );

    // 3. Re-opening from Contacts shows 0 visible messages and 0 LLM context
    const reopened = kernel.openDirectChatForPersona(persona.id);
    assert.equal(reopened.room.archived, false, "Messaging from Contacts brings chat back");
    const afterClearWin = kernel.getRoomMessagesWindow(room.id, { limit: 50, windowHours: 24 });
    assert.equal(afterClearWin.messages.length, 0, "Cleared chat must show 0 visible messages");

    const t2 = kernel.preTurn(room.id, "Brand new fresh conversation", { locale: "en" });
    assert.equal(
      t2.context.windowMessages.length,
      1,
      "LLM working context after Delete Chat must only contain the new message (zero leaked prior history)",
    );
    assert.equal(t2.context.windowMessages[0].content, "Brand new fresh conversation");
    kernel.postTurn(room.id, "Fresh reply!", { persona: t2.context.persona });

    // Global dataset search still finds the pre-clear underlying history!
    const globalHits = kernel.queryChatDatasetPaged({
      query: "First message before delete chat",
      includeDeleted: true,
      limit: 50,
    });
    assert.equal(globalHits.records.length, 1, "Pre-clear message must remain searchable in chat.db");

    // Trash shows this character with reason "chat_cleared" and restores ALL history!
    const trashCleared = kernel.listRecoverableTrashPaged({ limit: 50 });
    const clearedTrashItem = trashCleared.deletedRooms.find((r) => r.id === room.id);
    assert.ok(clearedTrashItem, "Cleared-chat character must appear in Settings -> Trash");
    assert.equal(clearedTrashItem.trashReason, "chat_cleared");
    assert.equal(clearedTrashItem.messageCount, 4, "Underlying DB must hold all 4 messages");

    const restoredCleared = kernel.restoreRoom(room.id);
    assert.ok(restoredCleared.room, "Restore must succeed");
    const afterRestoreWin = kernel.getRoomMessagesWindow(room.id, { limit: 50, windowHours: 24 });
    assert.equal(
      afterRestoreWin.messages.length,
      4,
      "Restoring from Trash must bring back ALL historical + new messages",
    );

    // 4. Layer 2: Unfollow Persona in Contacts
    const unfollowRes = kernel.unfollowPersona(persona.id);
    assert.equal(unfollowRes.unfollowed, true);
    assert.equal(
      unfollowRes.personas.some((p) => p.id === persona.id),
      false,
      "Unfollowed persona must leave Contacts",
    );
    assert.equal(
      unfollowRes.rooms.some((r) => r.id === room.id),
      false,
      "Unfollowed persona's chat must leave Chats",
    );

    const trashUnfollowed = kernel.listRecoverableTrashPaged({ limit: 50 });
    const unfollowedItem = trashUnfollowed.deletedRooms.find((r) => r.id === room.id);
    assert.ok(unfollowedItem, "Unfollowed character must appear in Trash");
    assert.equal(unfollowedItem.trashReason, "unfollowed");
    assert.equal(unfollowedItem.messageCount, 4);

    // Restore from Trash brings back BOTH persona AND full chat history!
    const restoredUnfollowed = kernel.restoreRoom(room.id);
    assert.ok(
      restoredUnfollowed.personas.some((p) => p.id === persona.id),
      "Trash restore must bring persona back to Contacts",
    );
    assert.ok(
      restoredUnfollowed.rooms.some((r) => r.id === room.id && !r.archived),
      "Trash restore must bring chat back to Chats",
    );
    const restoredWin = kernel.getRoomMessagesWindow(room.id, { limit: 50, windowHours: 24 });
    assert.equal(restoredWin.messages.length, 4, "Trash restore must recover all 4 messages");

    // 5. 100,000-Message Scale & 24h / 50-Item Lazy Pagination Benchmark
    const dbPath = path.join(tmpDir, "chat.db");
    const rawDb = new DatabaseSync(dbPath);
    const baseTs = Date.UTC(2026, 11, 8, 12, 0, 0);
    const TOTAL_SYNTHETIC = 100_000;
    rawDb.exec("BEGIN");
    const insertStmt = rawDb.prepare(
      `INSERT INTO messages (
        id, room_id, segment_id, role, persona_id, persona_name, persona_avatar,
        content, attachments_json, meta_json, estimated_tokens, created_at, created_ts, deleted_at
      ) VALUES (?, ?, 'seg_001', ?, ?, 'Alex Rivera', '🤖', ?, NULL, NULL, 12, ?, ?, NULL)`,
    );
    // Spread 100,000 messages evenly across 100 days (1,000 msgs/day -> ~41/hour)
    for (let i = 0; i < TOTAL_SYNTHETIC; i++) {
      const ts = baseTs - (TOTAL_SYNTHETIC - 1 - i) * 86_400; // 86.4s apart = 1000/day
      const iso = new Date(ts).toISOString();
      const role = i % 2 === 0 ? "user" : "assistant";
      insertStmt.run(
        `bench_msg_${i}`,
        room.id,
        role,
        role === "assistant" ? persona.id : null,
        `Synthetic message #${i} payload for 100k scale verification`,
        iso,
        ts,
      );
    }
    rawDb.exec("COMMIT");
    rawDb.close();

    // Benchmark 1: listRooms() O(1) cached preview hydration over 100k DB
    const tList0 = performance.now();
    const roomsList = kernel.listRooms();
    const listRoomsMs = performance.now() - tList0;
    assert.ok(roomsList.length >= 1);

    // Benchmark 2: Chat viewport initial 24h / 50-item lazy load + second page cursor step
    const tWin0 = performance.now();
    const page1 = kernel.getRoomMessagesWindow(room.id, { limit: 50, windowHours: 24 });
    const winPage1Ms = performance.now() - tWin0;
    assert.equal(page1.messages.length, 50, "Initial chat load must cap at 50 messages");
    assert.equal(page1.hasMoreOlder, true, "Must report hasMoreOlder=true on 100k room");
    assert.ok(page1.nextBeforeTs !== null && page1.nextBeforeId !== null);

    const tWin1 = performance.now();
    const page2 = kernel.getRoomMessagesWindow(room.id, {
      beforeTs: page1.nextBeforeTs!,
      beforeId: page1.nextBeforeId!,
      limit: 50,
      windowHours: 24,
    });
    const winPage2Ms = performance.now() - tWin1;
    assert.equal(page2.messages.length, 50, "Second lazy page must cap at 50 messages");
    assert.ok(
      Date.parse(page2.messages[page2.messages.length - 1].createdAt) <=
        Date.parse(page1.messages[0].createdAt),
      "Page 2 messages must be strictly older than page 1",
    );

    // Benchmark 3: Global Dataset 24h day-window lazy load + next page step
    const tDs0 = performance.now();
    const ds1 = kernel.queryChatDatasetPaged({ limit: 50, windowHours: 24, includeDeleted: true });
    const dsPage1Ms = performance.now() - tDs0;
    assert.equal(ds1.records.length, 50, "Global dataset must cap at 50 records");
    assert.equal(ds1.hasMore, true);
    assert.equal(ds1.mode, "day_window");

    const tDs1 = performance.now();
    const ds2 = kernel.queryChatDatasetPaged({
      beforeTs: ds1.nextBeforeTs!,
      beforeId: ds1.nextBeforeId!,
      limit: 50,
      windowHours: 24,
      includeDeleted: true,
    });
    const dsPage2Ms = performance.now() - tDs1;
    assert.equal(ds2.records.length, 50);

    // Assert strict sub-50ms performance budgets even at 100,000+ rows!
    assert.ok(listRoomsMs < 50, `listRooms took too long at 100k rows: ${listRoomsMs.toFixed(2)}ms`);
    assert.ok(winPage1Ms < 50, `room window page1 took too long: ${winPage1Ms.toFixed(2)}ms`);
    assert.ok(winPage2Ms < 50, `room window page2 took too long: ${winPage2Ms.toFixed(2)}ms`);
    assert.ok(dsPage1Ms < 50, `dataset page1 took too long: ${dsPage1Ms.toFixed(2)}ms`);
    assert.ok(dsPage2Ms < 50, `dataset page2 took too long: ${dsPage2Ms.toFixed(2)}ms`);

    kernel.dispose();
    console.log("PASS: Two-Layer Lifecycle + 100,000-Message 24h/50-Item Performance verified!", {
      totalMessages: TOTAL_SYNTHETIC + 4,
      listRoomsMs: Number(listRoomsMs.toFixed(2)),
      roomWindowPage1Ms: Number(winPage1Ms.toFixed(2)),
      roomWindowPage2Ms: Number(winPage2Ms.toFixed(2)),
      datasetDayWindowPage1Ms: Number(dsPage1Ms.toFixed(2)),
      datasetDayWindowPage2Ms: Number(dsPage2Ms.toFixed(2)),
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
