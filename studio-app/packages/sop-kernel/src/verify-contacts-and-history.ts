import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SopKernel } from "./kernel.js";

function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-contacts-history-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
      sopHubDir: null,
    });

    // ==================== 1. Multi-Day Continuous History Loading (No 24h Cutoff) ====================
    const { room: directRoom, persona: tempPartner } = kernel.createDirectRoomFromPrompt(
      "帮我规划一个跨周的产品发布计划",
      "zh-CN",
    );
    assert.equal(
      tempPartner.inContacts,
      false,
      "Temporary 1v1 chat partner must NOT auto-register into Contacts",
    );
    assert.equal(
      directRoom.userInitiatedDirect,
      true,
      "Temporary 1v1 chat must be marked userInitiatedDirect=true so it appears in Messages",
    );

    // Seed 6 messages across 6 distinct days (each > 24h apart) directly into SQLite
    const dbPath = path.join(tmpDir, "chat.db");
    const rawDb = new DatabaseSync(dbPath);
    const nowTs = Date.now();
    const insertMsg = rawDb.prepare(
      `INSERT INTO messages (
        id, room_id, segment_id, role, persona_id, persona_name, persona_avatar,
        content, attachments_json, meta_json, estimated_tokens, created_at, created_ts, deleted_at
      ) VALUES (?, ?, 'seg_001', ?, ?, ?, '🤖', ?, NULL, NULL, 10, ?, ?, NULL)`,
    );
    for (let dayOffset = 5; dayOffset >= 0; dayOffset -= 1) {
      const ts = nowTs - dayOffset * 30 * 3600 * 1000; // 30h apart (> 24h each!)
      const role = dayOffset % 2 === 1 ? "user" : "assistant";
      insertMsg.run(
        `multiday_${dayOffset}`,
        directRoom.id,
        role,
        role === "assistant" ? tempPartner.id : null,
        role === "assistant" ? tempPartner.name : null,
        `Day-${dayOffset} message content`,
        new Date(ts).toISOString(),
        ts,
      );
    }

    // Default count-based pagination (no windowHours) MUST return all 6 multi-day messages immediately!
    const multiDayDefault = kernel.getRoomMessagesWindow(directRoom.id, { limit: 50 });
    assert.equal(
      multiDayDefault.messages.length,
      6,
      "Default history load must NOT truncate messages older than 24 hours",
    );
    assert.equal(multiDayDefault.hasMoreOlder, false);
    assert.equal(multiDayDefault.messages[0].id, "multiday_5");
    assert.equal(multiDayDefault.messages[5].id, "multiday_0");

    // Backward-compatible explicit windowHours=24 still filters to the last 24h when explicitly requested
    const multiDay24h = kernel.getRoomMessagesWindow(directRoom.id, { limit: 50, windowHours: 24 });
    assert.equal(multiDay24h.messages.length, 1, "Explicit windowHours=24 keeps backward compatibility");
    assert.equal(multiDay24h.hasMoreOlder, true);

    // Count-based keyset pagination across 65 multi-day messages (Page 1: 50, Page 2: 15, 0 duplicates)
    const { room: longRoom } = kernel.createDirectRoomFromPrompt("长对话跨天翻页测试", "zh-CN");
    for (let i = 0; i < 65; i += 1) {
      const ts = nowTs - (65 - i) * 5 * 3600 * 1000; // spans ~13.5 days
      insertMsg.run(
        `paged_${i}`,
        longRoom.id,
        i % 2 === 0 ? "user" : "assistant",
        null,
        null,
        `Paged message #${i}`,
        new Date(ts).toISOString(),
        ts,
      );
    }
    rawDb.close();

    const p1 = kernel.getRoomMessagesWindow(longRoom.id, { limit: 50 });
    assert.equal(p1.messages.length, 50);
    assert.equal(p1.hasMoreOlder, true);
    assert.equal(p1.messages[0].id, "paged_15");
    assert.equal(p1.messages[49].id, "paged_64");

    const p2 = kernel.getRoomMessagesWindow(longRoom.id, {
      beforeTs: p1.nextBeforeTs ?? undefined,
      beforeId: p1.nextBeforeId ?? undefined,
      limit: 50,
    });
    assert.equal(p2.messages.length, 15);
    assert.equal(p2.hasMoreOlder, false);
    assert.equal(p2.messages[0].id, "paged_0");
    assert.equal(p2.messages[14].id, "paged_14");

    // ==================== 2. Group Origin Context Card Persistence ====================
    const lead = kernel.createPersona({
      name: "唐简白 · 统筹",
      role: "统筹",
      inContacts: true,
    });
    const delA = kernel.createPersona({
      name: "温宁 · 配音",
      role: "声音配音",
      systemPrompt: "你是温宁。\n<!-- tedcub:squad-delegate -->",
      inContacts: false,
    });
    const delB = kernel.createPersona({
      name: "韩子昂 · 剪辑",
      role: "剪辑引擎",
      systemPrompt: "你是韩子昂。\n<!-- tedcub:squad-delegate -->",
      inContacts: false,
    });
    assert.equal(lead.inContacts, true);
    assert.equal(delA.inContacts, false);
    assert.equal(delB.inContacts, false);

    const group = kernel.createGroupFromPersonas({
      name: "宣传片落地群",
      leadPersonaId: lead.id,
      personaIds: [lead.id, delA.id, delB.id],
    });
    // Record origin context system card + first group user message
    const originRec = kernel.recordRoomMessage(group.id, {
      role: "system",
      content: "前期与「唐简白 · 统筹」的单聊脉络（共 2 条）",
      meta: {
        kind: "group_origin_context",
        originContext: {
          sourceRoomId: directRoom.id,
          leadPersonaId: lead.id,
          leadPersonaName: lead.name,
          totalTurns: 2,
          excerpts: [
            { role: "user", speakerName: "我", content: "最早的问题：宣传片做到一半接着推进" },
            { role: "assistant", speakerName: lead.name, content: "收到，我先盘点进度" },
          ],
        },
      },
    });
    assert.equal(originRec.message.meta?.kind, "group_origin_context");
    assert.equal(originRec.message.meta?.originContext?.excerpts.length, 2);
    kernel.recordRoomMessage(group.id, {
      role: "user",
      content: "顺便片尾加一个剧组彩蛋",
    });

    const groupWin = kernel.getRoomMessagesWindow(group.id, { limit: 50 });
    assert.equal(groupWin.messages.length, 2);
    assert.equal(groupWin.messages[0].meta?.kind, "group_origin_context");
    assert.equal(
      groupWin.messages[0].meta?.originContext?.excerpts[0]?.content,
      "最早的问题：宣传片做到一半接着推进",
    );

    // ==================== 3. Three-Tier Funnel & Anti-Explosion Verification ====================
    const memberRoomsBefore = kernel.getGroupMemberDirectRooms(group.id);
    const delARoom = memberRoomsBefore[delA.id];
    const delBRoom = memberRoomsBefore[delB.id];
    assert.equal(delARoom.parentGroupId, group.id);
    assert.equal(delBRoom.parentGroupId, group.id);
    assert.ok(!delARoom.userInitiatedDirect);
    assert.ok(!delBRoom.userInitiatedDirect);

    // Observing delB from Task Mindmap (`observeOnly: true`) MUST keep parentGroupId & userInitiatedDirect=false!
    const observedDelB = kernel.openDirectChatForPersona(delB.id, {
      observeOnly: true,
      groupRoomId: group.id,
    });
    assert.equal(
      observedDelB.room.parentGroupId,
      group.id,
      "Observe-only open must keep group member tucked under parentGroupId",
    );
    assert.ok(
      !observedDelB.room.userInitiatedDirect,
      "Observe-only open must NOT promote temporary delegate into outer Chat Sidebar",
    );

    // User explicitly opens 1-on-1 chat with delA -> surfaces to Sidebar, STILL not in Contacts!
    const openedDelA = kernel.openDirectChatForPersona(delA.id);
    assert.equal(openedDelA.room.parentGroupId, undefined);
    assert.equal(openedDelA.room.userInitiatedDirect, true);
    assert.equal(
      kernel.getPersona(delA.id)?.inContacts,
      false,
      "Opening 1v1 chat with temp group member must NOT auto-add them to Contacts",
    );

    // Read-only Task Map hydration MUST NOT steal/re-pack user-opened delA back under parentGroupId!
    kernel.getGroupMemberDirectRooms(group.id);
    assert.equal(
      kernel.getRoom(delARoom.id)?.parentGroupId,
      undefined,
      "Task Map read-only hydration must preserve user-surfaced 1v1 direct chat",
    );

    // Global search MUST mirror Sidebar isolation: un-graduated active-group delegates' private
    // sub-rooms must NOT pollute global search results until explicitly added to Contacts!
    kernel.recordRoomMessage(delARoom.id, {
      role: "user",
      content: "[主线派单] 专属临时子房关键词_ALPHA99",
    });
    const searchBeforeContact = kernel.searchGlobalChatHistory("ALPHA99");
    assert.equal(
      searchBeforeContact.groups.some((g) => g.roomId === delARoom.id),
      false,
      "Global search must exclude un-graduated active-group delegate sub-rooms (1:1 with Sidebar)",
    );

    // Manually Add delA to Contacts -> inContacts=true, delegate marker stripped, synced to group
    const promoted = kernel.setPersonaInContacts(delA.id, true);
    const searchAfterContact = kernel.searchGlobalChatHistory("ALPHA99");
    assert.equal(
      searchAfterContact.groups.some((g) => g.roomId === delARoom.id),
      true,
      "Global search must include direct chat once persona is explicitly added to Contacts",
    );
    assert.equal(promoted.persona.inContacts, true);
    assert.equal(
      promoted.persona.systemPrompt.includes("<!-- tedcub:squad-delegate -->"),
      false,
      "Adding to Contacts must graduate delegate into a full-fledged partner",
    );
    const updatedGroup = promoted.rooms.find((r) => r.id === group.id);
    assert.equal(
      updatedGroup?.personas.find((p) => p.id === delA.id)?.inContacts,
      true,
      "Room persona snapshot must reflect inContacts=true immediately",
    );

    // Manually Remove delA from Contacts -> inContacts=false, WITHOUT destroying chat or kicking from group
    const demoted = kernel.setPersonaInContacts(delA.id, false);
    assert.equal(demoted.persona.inContacts, false);
    assert.ok(
      demoted.rooms.find((r) => r.id === group.id)?.personas.some((p) => p.id === delA.id),
      "Removing from Contacts must keep active group membership intact",
    );

    // Dissolve group -> untouched temp delegate delB MUST be silently archived (0 sidebar flood!),
    // while registered Contact lead & user-chatted delA stay cleanly accessible!
    const dissolved = kernel.dissolveGroup(group.id);
    const delBAfterDissolve = kernel.getRoom(delBRoom.id);
    assert.equal(
      delBAfterDissolve?.archived,
      true,
      "Untouched temporary delegate room must silently archive on group dissolve",
    );
    assert.equal(
      dissolved.releasedRoomIds.includes(delBRoom.id),
      false,
      "Archived untouched temp delegate must not appear in releasedRoomIds",
    );
    const leadRoomAfterDissolve = kernel.getRoom(memberRoomsBefore[lead.id].id);
    assert.equal(
      leadRoomAfterDissolve?.archived,
      false,
      "Registered Contact room must stay accessible after group dissolve",
    );

    // ==================== 4. Legacy DB Smooth Migration Test ====================
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-legacy-contacts-"));
    try {
      const legacyDb = new DatabaseSync(path.join(legacyDir, "chat.db"));
      legacyDb.exec(`
        CREATE TABLE personas (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          avatar TEXT NOT NULL,
          role TEXT NOT NULL,
          bio TEXT NOT NULL DEFAULT '',
          system_prompt TEXT NOT NULL DEFAULT '',
          accent_color TEXT NOT NULL DEFAULT '#2563EB',
          profile_initialized INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
        INSERT INTO personas VALUES (
          'p_old', '旧搭档', '🤖', '顾问', '', '你是顾问', '#2563EB', 1,
          '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NULL
        );
      `);
      legacyDb.close();

      const migratedKernel = new SopKernel({
        dataDir: legacyDir,
        rolloverSoftTokenLimit: 12000,
        rolloverWindowTurns: 6,
        sopHubDir: null,
      });
      const migrated = migratedKernel.getPersona("p_old");
      assert.ok(migrated, "Legacy persona must survive migration intact");
      assert.equal(
        migrated.inContacts,
        false,
        "Migrated legacy personas start unregistered (pure manual Contacts collection)",
      );
      migratedKernel.setPersonaInContacts("p_old", true);
      assert.equal(migratedKernel.getPersona("p_old")?.inContacts, true);
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }

    console.log("PASS: Contacts registration, 3-tier anti-explosion & multi-day history verified!", {
      multiDayLoaded: multiDayDefault.messages.length,
      pagedTotal: p1.messages.length + p2.messages.length,
      originExcerpts: groupWin.messages[0].meta?.originContext?.excerpts.length,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
