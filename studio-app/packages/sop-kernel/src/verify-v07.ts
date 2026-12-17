import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "./kernel.js";
import { ChatSopEngine, type StreamTurnEvent } from "../../harness-pi/src/engine.js";

async function main() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-v07-"));
  try {
    // 0. Seed a legacy JSON room + jsonl segment BEFORE constructing SopKernel to verify lossless auto-migration
    const legacyRoomId = "room_legacy01";
    const legacySegDir = path.join(tmpDataDir, "rooms", legacyRoomId, "segments");
    fs.mkdirSync(legacySegDir, { recursive: true });
    const legacyTs = "2026-12-01T08:30:00.000Z";
    fs.writeFileSync(
      path.join(tmpDataDir, "rooms", legacyRoomId, "room.json"),
      JSON.stringify({
        id: legacyRoomId,
        kind: "direct",
        primaryPersonaId: "persona_legacy",
        name: "旧版迁移搭档",
        description: "测试从旧 JSON 自动导入 chat.db",
        icon: "📦",
        personas: [
          {
            id: "persona_legacy",
            name: "旧版迁移搭档",
            avatar: "📦",
            role: "迁移验证",
            bio: "验证旧版 JSONL 无损导入 SQLite",
            systemPrompt: "测试",
            accentColor: "#2563EB",
            profileInitialized: true,
          },
        ],
        activePersonaId: "persona_legacy",
        activeSegmentId: "seg_001",
        segments: [
          {
            segmentId: "seg_001",
            index: 1,
            messageCount: 1,
            estimatedTokens: 12,
            startedAt: legacyTs,
          },
        ],
        runState: {
          activeSopName: "general.sop",
          goal: "旧版数据迁移",
          status: "running",
          currentStep: "完成",
          steps: [],
          lastDecision: "使用单文件 chat.db",
          updatedAt: legacyTs,
        },
        assets: [],
        createdAt: legacyTs,
        updatedAt: legacyTs,
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(legacySegDir, "seg_001.jsonl"),
      JSON.stringify({
        id: "msg_legacy01",
        segmentId: "seg_001",
        role: "user",
        content: "这是一条来自旧版 jsonl 的历史记录，包含暗号 SQLITE_MIGRATION_OK",
        createdAt: legacyTs,
        estimatedTokens: 18,
      }) + "\n",
      "utf8",
    );

    const kernel = new SopKernel({
      dataDir: tmpDataDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
    });
    const engine = new ChatSopEngine(kernel, { mode: "demo" });

    try {
      // 1. Single-file SQLite chat.db exists without -wal/-shm clutter & migrated legacy message
      const dbPath = path.join(tmpDataDir, "chat.db");
      assert.equal(fs.existsSync(dbPath), true, "Expected single-file data/chat.db to exist");
      assert.equal(fs.existsSync(`${dbPath}-wal`), false, "Expected strict single-file mode without -wal");
      assert.equal(fs.existsSync(`${dbPath}-shm`), false, "Expected strict single-file mode without -shm");

      const migratedMsgs = kernel.getSegmentMessages(legacyRoomId).messages;
      assert.equal(migratedMsgs.length, 1, "Expected legacy JSONL message migrated into chat.db");
      assert.ok(migratedMsgs[0].content.includes("SQLITE_MIGRATION_OK"));

      // 2. Attachments upload + path traversal protection + message persistence
      const textBuf = Buffer.from("SOP_CHECKLIST:\n1. 零 PII\n2. 单文件归档\n", "utf8");
      const uploadedFile = kernel.saveUpload({
        name: "release-notes.md",
        mimeType: "text/markdown",
        buffer: textBuf,
        kind: "file",
        textExcerpt: textBuf.toString("utf8"),
      });
      assert.ok(uploadedFile.storageName, "Expected storageName on uploaded attachment");
      assert.ok(
        kernel.resolveUploadPath(uploadedFile.storageName!) !== null,
        "Expected valid upload path to resolve",
      );
      assert.equal(
        kernel.resolveUploadPath("../chat.db"),
        null,
        "Path traversal must be strictly blocked",
      );
      assert.equal(
        kernel.resolveUploadPath("../../etc/passwd"),
        null,
        "Multi-level path traversal must be strictly blocked",
      );

      const draftWithAtt = await engine.sendDraftMessage(
        "决定：统一使用微信式极简三点菜单。请帮我看这份 release-notes.md",
        undefined,
        { attachments: [uploadedFile] },
      );
      const reloadedMsgs = kernel.getSegmentMessages(draftWithAtt.room.id).messages;
      const savedUserMsg = reloadedMsgs.find((m) => m.id === draftWithAtt.userMessage.id);
      assert.equal(savedUserMsg?.attachments?.length, 1, "Attachment must persist inside chat.db");
      assert.equal(savedUserMsg?.attachments?.[0].name, "release-notes.md");

      // 3. Plain-text Summary Baton ("对话摘要 / 接力棒")
      const baton = kernel.generateSummaryBaton(draftWithAtt.room.id);
      assert.ok(baton.plainText.includes("【对话摘要 · 接力棒】"));
      assert.ok(baton.plainText.includes("统一使用微信式极简三点菜单"), "Expected decision in baton");
      assert.ok(baton.messageCount >= 2);
      assert.ok(baton.timeRange.startAt && baton.timeRange.endAt);

      // 4. Timestamped Cross-Room Dataset Query (for AI & SOP)
      const dsHits = kernel.queryChatDataset({ query: "SQLITE_MIGRATION_OK" });
      assert.equal(dsHits.length, 1, "Expected cross-room dataset query to find migrated record");
      assert.equal(dsHits[0].createdAt, legacyTs);
      assert.ok(dsHits[0].createdTs > 0);
      assert.equal(dsHits[0].roomName, "旧版迁移搭档");

      const rangeFiltered = kernel.queryChatDataset({
        since: "2026-12-01T00:00:00.000Z",
        until: "2026-12-01T23:59:59.000Z",
      });
      assert.ok(
        rangeFiltered.some((r) => r.id === "msg_legacy01"),
        "Expected time-window query to include legacy message",
      );

      // Date-only `until` (`YYYY-MM-DD`) must include messages created later that same day
      const dateOnlyFiltered = kernel.queryChatDataset({
        since: "2026-12-01",
        until: "2026-12-01",
      });
      assert.ok(
        dateOnlyFiltered.some((r) => r.id === "msg_legacy01"),
        "Date-only until=YYYY-MM-DD must include full day through 23:59:59.999Z",
      );

      // 5. Group Chat Auto-Host when user doesn't @-mention anyone + `@Member` override
      const p1 = kernel.createPersona({ name: "产品小周", role: "产品设计", avatar: "🎨" });
      const p2 = kernel.createPersona({ name: "测试老李", role: "质量把关", avatar: "🧪" });
      const group = kernel.createGroupFromPersonas({
        name: "极简测试群",
        personaIds: [p1.id, p2.id],
      });
      assert.equal(group.personas.length, 2);

      // Speaking in group without @ with autoHostIfUnspecified -> auto-conjures Host and emits speaker_resolved!
      const hostStreamEvents: StreamTurnEvent[] = [];
      const hostTurn1 = await engine.sendMessage(
        group.id,
        "大家好，我们先聊聊下周上线节奏",
        (ev) => hostStreamEvents.push(ev),
        { autoHostIfUnspecified: true },
      );
      assert.equal(hostTurn1.assistantMessage.personaName, "群主持人", "Expected auto-conjured Host");
      assert.equal(hostTurn1.assistantMessage.personaAvatar, "🎙️");
      const resolvedHostEv = hostStreamEvents.find((e) => e.type === "speaker_resolved");
      assert.ok(
        resolvedHostEv && resolvedHostEv.type === "speaker_resolved" && resolvedHostEv.persona.name === "群主持人",
        "Expected speaker_resolved SSE event with auto-conjured Host",
      );
      const groupAfterHost = kernel.getRoom(group.id)!;
      assert.equal(groupAfterHost.personas.length, 3, "Host should join group once");
      assert.equal(groupAfterHost.description, "3 位成员协作群", "Group description should reflect Host joining");
      const hostId = hostTurn1.assistantMessage.personaId;

      // Second unspecified message reuses same Host without duplicating
      const hostTurn2 = await engine.sendMessage(
        group.id,
        "继续补充一下灰度范围",
        undefined,
        { autoHostIfUnspecified: true },
      );
      assert.equal(hostTurn2.assistantMessage.personaId, hostId, "Must reuse existing group Host");
      assert.equal(kernel.getRoom(group.id)?.personas.length, 3, "Must not duplicate Host");

      // Explicit `@Member` routes straight to that member and emits speaker_resolved
      const mentionStreamEvents: StreamTurnEvent[] = [];
      const mentionTurn = await engine.sendMessage(
        group.id,
        "@测试老李 帮我看一下回归清单",
        (ev) => mentionStreamEvents.push(ev),
        { autoHostIfUnspecified: true },
      );
      assert.equal(mentionTurn.assistantMessage.personaId, p2.id);
      const resolvedMentionEv = mentionStreamEvents.find((e) => e.type === "speaker_resolved");
      assert.ok(
        resolvedMentionEv && resolvedMentionEv.type === "speaker_resolved" && resolvedMentionEv.persona.id === p2.id,
        "Expected speaker_resolved SSE event with @-mentioned member",
      );

      // 6. WeChat Profile "Send Message" action jumps to independent 1-on-1 direct chat
      const openedDirect = kernel.openDirectChatForPersona(p1.id);
      assert.equal(openedDirect.room.kind, "direct");
      assert.equal(openedDirect.room.primaryPersonaId, p1.id);
      assert.equal(openedDirect.room.parentGroupId, undefined, "Must surface to outer list");
      assert.equal(openedDirect.room.archived, false);
      // Group membership remains intact
      assert.ok(kernel.getRoom(group.id)?.personas.some((p) => p.id === p1.id));

      // 6b. Manual Folder Group Equivalence: `@ShortName` routes via member's direct room & dissolve preserves original updatedAt
      const folderA = kernel.createPersona({ name: "林书瑶 · 文案策划", role: "文案", avatar: "✍️" });
      const folderB = kernel.createPersona({ name: "顾怀川 · 剪辑指导", role: "剪辑", avatar: "🎬" });
      const roomA = kernel.ensureDirectRoomForPersona(folderA.id);
      const roomB = kernel.ensureDirectRoomForPersona(folderB.id);
      await engine.sendMessage(roomA.id, "记住我的口播偏好：每句不超过15字");
      const roomBOriginalUpdatedAt = kernel.getRoom(roomB.id)!.updatedAt;
      await new Promise((r) => setTimeout(r, 15));

      const manualFolderGroup = kernel.createGroupFromPersonas({
        name: "视频文案聚合组",
        personaIds: [folderA.id, folderB.id],
      });
      // Packing must preserve untouched member B's original updatedAt
      assert.equal(
        kernel.getRoom(roomB.id)!.updatedAt,
        roomBOriginalUpdatedAt,
        "Packing into manual group must preserve original direct room updatedAt",
      );

      // Talking to `@林书瑶` (short name) in the group executes against roomA and mirrors into group!
      const folderMentionTurn = await engine.sendMessage(
        manualFolderGroup.id,
        "@林书瑶 按刚才说的口播偏好写两句开场白",
        undefined,
        { autoHostIfUnspecified: false },
      );
      assert.equal(folderMentionTurn.assistantMessage.personaId, folderA.id);
      const roomAMsgsAfter = kernel.getSegmentMessages(roomA.id).messages;
      assert.ok(
        roomAMsgsAfter.some((m) => m.role === "user" && m.content.includes("按刚才说的口播偏好")),
        "Group @member turn must persist in member's canonical 1-on-1 direct room",
      );
      assert.ok(
        kernel.getSegmentMessages(manualFolderGroup.id).messages.some(
          (m) => m.role === "assistant" && m.personaId === folderA.id,
        ),
        "Group @member reply must mirror cleanly into group timeline",
      );

      // Dissolving manual group releases untouched member B back at its exact original updatedAt
      kernel.dissolveGroup(manualFolderGroup.id);
      assert.equal(kernel.getRoom(roomB.id)?.parentGroupId, undefined);
      assert.equal(
        kernel.getRoom(roomB.id)?.updatedAt,
        roomBOriginalUpdatedAt,
        "Dissolving group must return untouched member to exact original chat-list position",
      );

      // 6c. Sticky `@Member` follow-up in 3-member manual group (including 1-char short name `@Q`)
      const folderC = kernel.createPersona({ name: "Q · 音频顾问", role: "音频", avatar: "🎧" });
      const stickyGroup = kernel.createGroupFromPersonas({
        name: "三人聚合群",
        personaIds: [folderA.id, folderB.id, folderC.id],
      });
      const turnSwitchToC = await engine.sendMessage(
        stickyGroup.id,
        "@Q 帮我检查一下混响参数",
        undefined,
        { autoHostIfUnspecified: false },
      );
      assert.equal(turnSwitchToC.assistantMessage.personaId, folderC.id);
      assert.equal(kernel.getRoom(stickyGroup.id)?.activePersonaId, folderC.id);
      const turnFollowUpNoAt = await engine.sendMessage(
        stickyGroup.id,
        "再把低频降一点",
        undefined,
        { autoHostIfUnspecified: false },
      );
      assert.equal(
        turnFollowUpNoAt.assistantMessage.personaId,
        folderC.id,
        "Subsequent message without @ must stick to last @-mentioned member",
      );

      // Multi-mention `@A @B` in group must behave as a one-shot context turn and preserve sticky `folderC`
      const turnMultiMention = await engine.sendMessage(
        stickyGroup.id,
        "@林书瑶 @顾怀川 结合他俩意见帮我看下混响",
        undefined,
        { autoHostIfUnspecified: false },
      );
      assert.equal(
        turnMultiMention.assistantMessage.personaId,
        folderC.id,
        "Multi-mention @A @B in group must stay on current sticky speaker without hijacking",
      );
      assert.equal(
        kernel.getRoom(stickyGroup.id)?.activePersonaId,
        folderC.id,
        "Multi-mention must preserve sticky activePersonaId",
      );
      const turnAfterMulti = await engine.sendMessage(
        stickyGroup.id,
        "好，继续下一步",
        undefined,
        { autoHostIfUnspecified: false },
      );
      assert.equal(
        turnAfterMulti.assistantMessage.personaId,
        folderC.id,
        "Turn after multi-mention must automatically stay on previous sticky speaker",
      );

      // 1 in-group + 1 external partner mention (`@林书瑶 @外部搭档`) is also 2 distinct mentions -> keeps sticky `folderC`
      const externalPartner = kernel.createPersona({ name: "外部统筹 · 陆明", role: "统筹", avatar: "🧭" });
      kernel.ensureDirectRoomForPersona(externalPartner.id);
      const turnMixedMulti = await engine.sendMessage(
        stickyGroup.id,
        "@林书瑶 @外部统筹 参考一下他俩",
        undefined,
        { autoHostIfUnspecified: false },
      );
      assert.equal(
        turnMixedMulti.assistantMessage.personaId,
        folderC.id,
        "In-group + external multi-mention must also keep sticky speaker intact",
      );
      kernel.dissolveGroup(stickyGroup.id);

      // 7. Soft-Delete -> Trash Recovery -> Permanent Purge inside chat.db
      const delTargetId = draftWithAtt.room.id;
      const delRes = kernel.deleteRoom(delTargetId);
      assert.equal(delRes.deleted, true);
      assert.equal(kernel.getRoom(delTargetId), null, "Soft-deleted room must be hidden from active rooms");

      const deletedList = kernel.listDeletedRooms();
      const inTrash = deletedList.find((r) => r.id === delTargetId);
      assert.ok(inTrash, "Soft-deleted room must remain recoverable in chat.db trash");
      assert.ok(inTrash.messageCount >= 2, "Deleted room messages must remain intact in chat.db");

      // Restore cleanly (including soft-deleted persona!)
      const deletedPersonaId = draftWithAtt.room.primaryPersonaId!;
      assert.equal(
        kernel.listPersonas().some((p) => p.id === deletedPersonaId),
        false,
        "Orphaned persona should be soft-deleted when direct room deleted",
      );
      const restored = kernel.restoreRoom(delTargetId);
      assert.ok(restored.room, "Restored room should return cleanly");
      assert.ok(
        restored.personas.some((p) => p.id === deletedPersonaId),
        "Restored room must also restore its persona into active registry",
      );
      assert.ok(kernel.getRoom(delTargetId), "Restored room must be active again");
      assert.ok(
        kernel.getSegmentMessages(delTargetId).messages.length >= 2,
        "All messages must survive delete -> restore roundtrip",
      );

      // Soft-delete again then permanently purge
      kernel.deleteRoom(delTargetId);
      const purgeRes = kernel.purgeRoom(delTargetId);
      assert.equal(purgeRes.purged, true);
      assert.equal(
        kernel.listDeletedRooms().some((r) => r.id === delTargetId),
        false,
        "Purged room must be permanently removed",
      );

      // 8. Archive stats & full export snapshot (must NOT silently truncate at 200 messages!)
      for (let i = 0; i < 210; i++) {
        kernel.preTurn(legacyRoomId, `批量归档完整性校验消息 #${i}`);
      }
      const stats = kernel.getArchiveStats();
      assert.equal(stats.dbFileName, "chat.db");
      assert.ok(stats.dbSizeBytes > 0);
      assert.ok(stats.totalMessages >= 214);
      const exported = kernel.exportChatArchive();
      assert.equal(exported.schemaVersion, "chat-archive-v1");
      assert.ok(
        exported.messages.length >= 214,
        `Export must NOT clamp at 200 messages (got ${exported.messages.length})`,
      );

      // 9. Chinese `@所有人` / `@全体` / `@all` trigger regex verification
      const reviewMentionRe = /@(?:所有人|全体|all)(?=\s|$|[，。！？,.!?:：])/i;
      assert.equal(reviewMentionRe.test("@所有人 帮我评审"), true);
      assert.equal(reviewMentionRe.test("@所有人"), true);
      assert.equal(reviewMentionRe.test("@全体，请评审"), true);
      assert.equal(reviewMentionRe.test("@all check this"), true);
      assert.equal(reviewMentionRe.test("email@alligator.com"), false);

      console.log("PASS: Chat-SOP-OS v0.7 micro-SQLite, auto-host, attachments & baton verification succeeded!", {
        dbSizeBytes: stats.dbSizeBytes,
        activeRooms: stats.activeRooms,
        totalMessages: stats.totalMessages,
      });
    } finally {
      kernel.dispose();
    }
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("VERIFY V0.7 FAILED:", err);
  process.exit(1);
});
