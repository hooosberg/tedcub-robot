import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ALL_PERSONA_AVATARS,
  EMOJI_AVATAR_CATEGORIES,
  isPixelAvatar,
  parsePixelAvatar,
  UNKNOWN_PERSONA_AVATAR,
} from "./avatars.js";
import { SopKernel } from "./kernel.js";
import {
  extractAndStripPersonaInit,
  extractPersonNamePart,
  isSubstantiveTopic,
  parsePersonaInitPayload,
  PersonaInitStreamFilter,
} from "./persona-init.js";
import {
  ChatSopEngine,
  type GroupReviewStreamEvent,
  type StreamTurnEvent,
} from "../../harness-pi/src/engine.js";

async function main() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-v06-"));
  try {
    // 0. Emoji Avatar Library & Streaming Tag Stripper unit tests
    assert.ok(EMOJI_AVATAR_CATEGORIES.length >= 4, "Expected at least 4 emoji categories");
    assert.ok(ALL_PERSONA_AVATARS.length >= 48, "Expected rich built-in emoji avatar library");

    // Greeting vs substantive topic classifier edge cases (including compound greetings & particles)
    assert.equal(isSubstantiveTopic("你好"), false);
    assert.equal(isSubstantiveTopic("在吗？"), false);
    assert.equal(isSubstantiveTopic("在吗？你好"), false);
    assert.equal(isSubstantiveTopic("你好呀，在吗？"), false);
    assert.equal(isSubstantiveTopic("hi, 你好!"), false);
    assert.equal(isSubstantiveTopic("早上好啊"), false);
    assert.equal(isSubstantiveTopic("hi!"), false);
    assert.equal(isSubstantiveTopic("   "), false);
    assert.equal(isSubstantiveTopic("你好，帮我排查 iOS 打包签名错误"), true);
    assert.equal(isSubstantiveTopic("你好呀，在吗？帮我看看架构设计"), true);
    assert.equal(isSubstantiveTopic("App Store 上架合规清单"), true);

    // 1-char-at-a-time streaming filter test (hardest chunk boundary case + case-insensitive tags)
    {
      const filter = new PersonaInitStreamFilter();
      const raw =
        '这是正文，包含 <code>HTML</code> 与 1 < 2。\n<Persona_Init>{"name":"架构老陈","role":"系统架构师","bio":"专注极简架构","avatar":"🦉"}</PERSONA_INIT>';
      let streamed = "";
      for (const ch of raw) {
        streamed += filter.push(ch);
      }
      const flushed = filter.flush();
      streamed += flushed.remainingText;
      assert.equal(streamed.toLowerCase().includes("<persona_init>"), false, "Tag must never leak during streaming (case-insensitive)");
      assert.equal(streamed.includes("<code>HTML</code>"), true, "Normal angle brackets must stay intact");
      assert.equal(streamed.includes("1 < 2"), true, "Lone < operator must stay intact");
      assert.ok(flushed.extractedRaw?.includes("架构老陈"), "Expected extracted JSON payload");
    }

    // Unclosed tag edge case must never leak raw tag
    {
      const stripped = extractAndStripPersonaInit(
        '正常回答完毕。\n<persona_init>{"name":"截断测试","avatar":"🦊"}',
      );
      assert.equal(stripped.cleanText, "正常回答完毕。");
      assert.ok(stripped.extractedRaw?.includes("截断测试"));
    }

    // Parametric pixel avatar + humanName · role payload parsing + de-duplication tests
    {
      const parsed1 = parsePersonaInitPayload(
        JSON.stringify({
          personName: "沈知微",
          role: "命名策略助理",
          bio: "帮你打磨产品命名与差异化表达",
          avatarStyle: { hair: "long", glasses: true, hat: false, mood: "happy", bg: "violet" },
        }),
        "帮我给新产品取名字",
        1,
        [],
      );
      assert.ok(parsed1, "Expected valid parsed persona payload");
      assert.equal(parsed1.name, "沈知微 · 命名策略助理");
      assert.equal(parsed1.role, "命名策略助理");
      assert.equal(isPixelAvatar(parsed1.avatar), true, "Expected parametric pixel avatar URI");
      const traits = parsePixelAvatar(parsed1.avatar);
      assert.equal(traits?.hair, "long");
      assert.equal(traits?.glasses, true);
      assert.equal(traits?.bg, "ede9fe");

      // Duplicate human name must be replaced automatically
      const parsedDup = parsePersonaInitPayload(
        JSON.stringify({
          personName: "沈知微",
          role: "定价增长总监",
          bio: "梳理软件定价阶梯与转化方案",
        }),
        "聊聊定价方案",
        2,
        [parsed1.name],
      );
      assert.ok(parsedDup);
      assert.notEqual(
        extractPersonNamePart(parsedDup.name),
        "沈知微",
        "Duplicate human name must be avoided",
      );
      assert.equal(parsedDup.role, "定价增长总监");
      assert.equal(isPixelAvatar(parsedDup.avatar), true);

      // Bare job-title-only output must still be paired with a natural human name
      const parsedBareRole = parsePersonaInitPayload(
        JSON.stringify({ name: "产品总监", bio: "梳理核心路线图" }),
        "聊聊产品路线图",
        3,
        [parsed1.name, parsedDup.name],
      );
      assert.ok(parsedBareRole);
      assert.ok(
        parsedBareRole.name.includes(" · 产品总监"),
        `Expected human name paired with role, got: ${parsedBareRole.name}`,
      );
      assert.equal(isPixelAvatar(parsedBareRole.avatar), true);
    }

    const kernel = new SopKernel({
      dataDir: tmpDataDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
    });
    // Zero built-in job-title presets invariant
    assert.equal(kernel.listPersonas().length, 0, "Fresh workspace must contain zero built-in preset personas");
    assert.equal(kernel.listRooms().length, 0, "Fresh workspace must contain zero built-in preset rooms");
    const engine = new ChatSopEngine(kernel, { mode: "demo" });

    // ==================== Requirement 2: Unknown -> Emerge -> Permanent Lock ====================
    const greetingEvents: StreamTurnEvent[] = [];
    const greetRes = await engine.sendDraftMessage("你好", (ev) => greetingEvents.push(ev));
    const draftRoomId = greetRes.room.id;
    const draftPersonaId = greetRes.room.personas[0].id;

    assert.equal(greetRes.room.icon, UNKNOWN_PERSONA_AVATAR, "Greeting must keep unknown ❔ avatar");
    assert.equal(greetRes.room.personas[0].profileInitialized, false, "Greeting must stay uninitialized");
    assert.equal(
      greetingEvents.some((e) => e.type === "persona_initialized"),
      false,
      "Greeting must not fire persona_initialized",
    );

    // Second pure greeting still stays unknown
    const greetRes2 = await engine.sendMessage(draftRoomId, "在吗？");
    assert.equal(greetRes2.room.personas[0].profileInitialized, false);
    assert.equal(greetRes2.room.icon, UNKNOWN_PERSONA_AVATAR);

    // First substantive turn triggers emergence & locks permanently, stripping <persona_init> from stream & persisted message
    const emergeEvents: StreamTurnEvent[] = [];
    let streamedReply = "";
    const emergeRes = await engine.sendMessage(
      draftRoomId,
      "帮我检查一下 App Store 上架合规清单和隐私声明",
      (ev) => {
        emergeEvents.push(ev);
        if (ev.type === "delta") streamedReply += ev.text;
      },
    );

    assert.equal(
      emergeEvents.some((e) => e.type === "persona_initialized"),
      true,
      "Expected persona_initialized event on first substantive topic",
    );
    assert.equal(streamedReply.includes("<persona_init>"), false, "Streamed delta must not contain <persona_init>");
    assert.equal(
      emergeRes.assistantMessage.content.includes("<persona_init>"),
      false,
      "Persisted message must not contain <persona_init>",
    );
    assert.equal(emergeRes.room.personas[0].profileInitialized, true, "Identity must be locked true");
    assert.notEqual(emergeRes.room.icon, UNKNOWN_PERSONA_AVATAR, "Avatar must upgrade from ❔");
    assert.equal(
      isPixelAvatar(emergeRes.room.icon),
      true,
      `Emerged avatar must be parametric pixel URI, got: ${emergeRes.room.icon}`,
    );
    assert.equal(
      emergeRes.room.name.includes(" · "),
      true,
      `Emerged name must follow '人名 · 角色' format, got: ${emergeRes.room.name}`,
    );
    assert.equal(
      (emergeRes.room.personas[0].bio || "").includes("由首轮对话初始化"),
      false,
      "Bio must not contain stiff legacy copy",
    );
    assert.ok(
      emergeRes.room.latestTopicSummary && emergeRes.room.latestTopicSummary.includes("App Store"),
      `Expected dynamic latestTopicSummary, got: ${emergeRes.room.latestTopicSummary}`,
    );
    assert.notEqual(
      emergeRes.room.runState.goal,
      "等待明确本轮协作主题",
      "Placeholder goal must upgrade on first substantive topic",
    );
    assert.notEqual(
      emergeRes.room.runState.currentStep,
      "等待破冰",
      "Placeholder currentStep must upgrade on first substantive topic",
    );

    const lockedName = emergeRes.room.personas[0].name;
    const lockedAvatar = emergeRes.room.personas[0].avatar;
    const lockedBio = emergeRes.room.personas[0].bio;

    // Subsequent different substantive topic must NOT overwrite locked identity, but MUST update latestTopicSummary
    const nextTopicRes = await engine.sendMessage(
      draftRoomId,
      "另外帮我重构一下 React 前端路由架构",
    );
    assert.equal(nextTopicRes.room.personas[0].name, lockedName, "Locked persona name must not change");
    assert.equal(nextTopicRes.room.personas[0].avatar, lockedAvatar, "Locked avatar must not change");
    assert.equal(nextTopicRes.room.personas[0].bio, lockedBio, "Locked bio must not change");
    assert.ok(
      nextTopicRes.room.latestTopicSummary?.includes("React"),
      "Dynamic topic subtitle should update to latest focus",
    );

    // ==================== Requirement 4: Invisible Segment Topic Bookmarks ====================
    const rolloverEv = kernel.forceRollover(draftRoomId, "测试段落书签生成");
    assert.equal(rolloverEv.triggered, true);
    assert.ok(rolloverEv.topicSummary && rolloverEv.topicSummary.length >= 4, "Expected auto-generated topicSummary on rollover");

    const bookmarks = kernel.listSegmentBookmarks(draftRoomId);
    assert.equal(bookmarks.length, 2, "Expected 2 segment bookmarks");
    assert.equal(bookmarks[0].segmentId, "seg_002", "Newest segment should be first");
    assert.equal(bookmarks[0].isActive, true);
    assert.equal(bookmarks[1].segmentId, "seg_001");
    assert.equal(bookmarks[1].isActive, false);
    assert.equal(bookmarks[1].topicSummary, rolloverEv.topicSummary);

    // ==================== Requirement 3: Semantic Packing Group + Zero Broadcast + 📢 群会审 ====================
    const techRes = await engine.sendDraftMessage("帮我设计后端数据库索引优化方案");
    const techRoomId = techRes.room.id;
    const techPersonaId = techRes.room.personas[0].id;
    const techMsgCountBefore = kernel.getSegmentMessages(techRoomId).messages.length;

    // Merge both direct rooms into a Semantic Packing Group
    const mergeRes = kernel.addOrMergePersonaIntoRoom(draftRoomId, techPersonaId);
    assert.equal(mergeRes.createdNewGroup, true);
    const groupId = mergeRes.room.id;

    // Verify both direct rooms are packed under parentGroupId
    assert.equal(kernel.getRoom(draftRoomId)?.parentGroupId, groupId, "Direct room A must be packed into group");
    assert.equal(kernel.getRoom(techRoomId)?.parentGroupId, groupId, "Direct room B must be packed into group");

    // Set shared SOP brief on group
    kernel.updateRoom(groupId, {
      goal: "本周五完成 v1.2 上架与性能优化",
      sharedBrief: "核心约束：不改支付回调逻辑，优先保一次过审",
    });

    // Talk 1-on-1 with member A inside group -> verify shared anchor injected & ZERO broadcast to member B!
    const preCheck = kernel.preTurn(draftRoomId, "我先核对一下隐私政策链接", {
      groupContextId: groupId,
    });
    assert.ok(
      preCheck.context.systemPrompt.includes("所属协作群共享 SOP 锚点"),
      "Expected lightweight shared group SOP anchor in member's context",
    );
    assert.ok(
      preCheck.context.systemPrompt.includes("不改支付回调逻辑"),
      "Expected sharedBrief synced into member's context",
    );
    assert.equal(
      kernel.getSegmentMessages(techRoomId).messages.length,
      techMsgCountBefore,
      "Member B must receive ZERO broadcasted messages during 1-on-1 chat with Member A",
    );

    // Run `📢 群会审` Parallel Cross-Review
    const reviewEvents: GroupReviewStreamEvent[] = [];
    const reviewRes = await engine.runGroupReview(
      groupId,
      "App Store v1.2 上架方案评审：准备本周五提审，请各自挑刺",
      (ev) => reviewEvents.push(ev),
    );

    assert.equal(reviewRes.opinions.length, 2, "Expected 1 independent opinion per group member");
    assert.equal(
      reviewEvents.filter((e) => e.type === "review_member_done").length,
      2,
      "Expected review_member_done for both members",
    );
    assert.equal(
      reviewEvents[reviewEvents.length - 1]?.type,
      "review_done",
      "Expected review_done as final event",
    );
    const reviewSegMsgs = kernel.getSegmentMessages(groupId).messages;
    assert.equal(
      reviewSegMsgs.filter((m) => m.meta?.kind === "group_review_topic").length,
      1,
    );
    assert.equal(
      reviewSegMsgs.filter((m) => m.meta?.kind === "group_review_opinion").length,
      2,
    );
    // Verify member B's personal direct chat still untouched (zero broadcast pollution)
    assert.equal(
      kernel.getSegmentMessages(techRoomId).messages.length,
      techMsgCountBefore,
      "Group review must not pollute individual direct chat histories",
    );

    // Verify SOP Tool-Guard hard-inhibit [x] is enforced inside `📢 群会审` too!
    const guardReviewRes = await engine.runGroupReview(
      groupId,
      "测试拦截 legacy-spam-channel 是否在群会审中被硬抑制门禁拦住",
    );
    assert.equal(guardReviewRes.opinions.length, 2);
    for (const op of guardReviewRes.opinions) {
      assert.ok(
        op.content.includes("拦截") || op.content.includes("硬抑制"),
        `Expected SOP Tool-Guard block in group review, got: ${op.content}`,
      );
    }

    // Remove member B from group -> lossless return to outer list
    kernel.removePersonaFromGroup(groupId, techPersonaId);
    assert.equal(kernel.getRoom(techRoomId)?.parentGroupId, undefined, "Removed member direct room must return to outer list");
    assert.equal(
      kernel.getSegmentMessages(techRoomId).messages.length,
      techMsgCountBefore,
      "Removed member's direct history must be 100% intact",
    );

    // Re-add member B then dissolve group -> BOTH members return losslessly
    kernel.addOrMergePersonaIntoRoom(groupId, techPersonaId);
    assert.equal(kernel.getRoom(techRoomId)?.parentGroupId, groupId);
    const dissolved = kernel.dissolveGroup(groupId);
    assert.equal(dissolved.dissolvedGroupId, groupId);
    assert.equal(kernel.getRoom(groupId), null, "Dissolved group container should be removed");
    assert.equal(kernel.getRoom(draftRoomId)?.parentGroupId, undefined, "Member A must return to outer list");
    assert.equal(kernel.getRoom(techRoomId)?.parentGroupId, undefined, "Member B must return to outer list");

    // ==================== Requirement 1: Archive / Restore / Safe Delete ====================
    kernel.updateRoom(techRoomId, { pinned: true });
    const archivedRoom = kernel.updateRoom(techRoomId, { archived: true });
    assert.equal(archivedRoom.archived, true);
    assert.equal(archivedRoom.pinned, false, "Archiving should clear pinned flag");

    const restoredRoom = kernel.updateRoom(techRoomId, { archived: false });
    assert.equal(restoredRoom.archived, false);

    // Delete direct room -> deletes room and cleans up orphaned persona
    const delRes = kernel.deleteRoom(techRoomId);
    assert.equal(delRes.deleted, true);
    assert.equal(kernel.getRoom(techRoomId), null);
    assert.equal(kernel.getPersona(techPersonaId), null, "Unreferenced orphaned persona should be cleaned up");
    assert.ok(kernel.getPersona(draftPersonaId), "Other persona must remain intact");

    // Delete group with packed members -> safely unlinks direct rooms (re-anchors if still in another active group)
    const partner1 = kernel.createPersona({ name: "周牧野 · 增长策划", role: "增长策划" });
    const partner2 = kernel.createPersona({ name: "许昭宁 · 架构审查", role: "架构审查" });
    assert.equal(isPixelAvatar(partner1.avatar), true, "Manually created persona should default to pixel avatar");
    const activeGroup1 = kernel.createGroupFromPersonas({
      name: "长期保留群",
      personaIds: [draftPersonaId, partner1.id],
    });
    const tempGroup = kernel.createGroupFromPersonas({
      name: "待删除测试群",
      personaIds: [draftPersonaId, partner2.id],
    });
    assert.equal(kernel.getRoom(draftRoomId)?.parentGroupId, tempGroup.id);

    // Read-only getGroupMemberDirectRooms on an archived group must NOT steal parentGroupId
    kernel.updateRoom(activeGroup1.id, { archived: true });
    kernel.getGroupMemberDirectRooms(activeGroup1.id);
    assert.equal(
      kernel.getRoom(draftRoomId)?.parentGroupId,
      tempGroup.id,
      "Reading archived group member rooms must not steal parentGroupId",
    );
    kernel.updateRoom(activeGroup1.id, { archived: false });

    // Deleting tempGroup must re-anchor shared member draftPersonaId back to activeGroup1 (not duplicate in outer list)
    const delGroupRes = kernel.deleteRoom(tempGroup.id);
    assert.equal(delGroupRes.deleted, true);
    assert.equal(kernel.getRoom(tempGroup.id), null);
    assert.equal(
      kernel.getRoom(draftRoomId)?.parentGroupId,
      activeGroup1.id,
      "Deleting a group must re-anchor shared member to another active group",
    );

    // Deleting the last remaining group releases draftRoomId cleanly back to outer list
    kernel.deleteRoom(activeGroup1.id);
    assert.equal(
      kernel.getRoom(draftRoomId)?.parentGroupId,
      undefined,
      "Deleting final group must unlink packed direct rooms safely",
    );

    console.log("PASS: Chat-SOP-OS v0.6 full regression verification succeeded!", {
      emojiCategories: EMOJI_AVATAR_CATEGORIES.length,
      totalAvatars: ALL_PERSONA_AVATARS.length,
      emergedPersona: `${lockedAvatar} ${lockedName}`,
      segmentBookmarksCount: bookmarks.length,
      groupReviewOpinions: reviewRes.opinions.length,
    });
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("VERIFY V0.6 FAILED:", err);
  process.exit(1);
});
