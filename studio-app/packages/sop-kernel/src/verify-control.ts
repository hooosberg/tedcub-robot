import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatSopEngine } from "../../harness-pi/src/engine.js";
import { createNativeSopTools } from "../../harness-pi/src/tools.js";
import type { FileMutationRecord } from "./types.js";
import { SopKernel } from "./kernel.js";

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-control-"));
  const kernel = new SopKernel({
    dataDir: tmpDir,
    rolloverSoftTokenLimit: 12000,
    rolloverWindowTurns: 6,
  });
  const engine = new ChatSopEngine(kernel, { mode: "demo" });

  try {
    // 1. Seed a room with 2 turns in seg_001
    const { room } = kernel.createDirectRoomFromPrompt("讨论产品架构");
    const r1 = await engine.sendMessage(room.id, "第一轮：我们准备做 AI 暂停和回溯功能");
    const r2 = await engine.sendMessage(room.id, "第二轮：确认下数据库要支持软删除撤销", undefined, {
      attachments: [
        {
          id: "att_test_1",
          name: "spec.md",
          mimeType: "text/markdown",
          size: 512,
          kind: "file",
          textExcerpt: "rewind spec",
        },
      ],
    });
    assert.equal(kernel.getSegmentMessages(room.id).messages.length, 4);

    // 2. Rollover to seg_002 and send a 3rd turn + simulate a bound CLI session ID
    const rollover = kernel.forceRollover(room.id, "测试跨段回溯");
    assert.equal(rollover.triggered, true);
    assert.equal(rollover.toSegmentId, "seg_002");
    const r3 = await engine.sendMessage(room.id, "第三轮：在新分段继续讨论前端交互");
    kernel.setSegmentCliSessionId(room.id, "seg_001", "cli_old_seg1");
    kernel.setSegmentCliSessionId(room.id, "seg_002", "cli_old_seg2");
    assert.equal(kernel.getActiveSegmentMeta(room.id).cliSessionId, "cli_old_seg2");

    // 3. Test Abort before text output (thinking stage stop) -> rolls back user msg & restores input
    const preAbortController = new AbortController();
    preAbortController.abort();
    const abortedEvents: Array<Record<string, any>> = [];
    const abortRes = await engine.sendMessage(
      room.id,
      "这条消息在思考前就按了暂停",
      (ev) => {
        if (ev.type === "aborted") abortedEvents.push(ev);
      },
      { signal: preAbortController.signal },
    );
    assert.equal(abortRes.aborted, true);
    assert.equal(abortedEvents.length, 1);
    assert.equal(abortedEvents[0].partialSaved, false);
    assert.equal(abortedEvents[0].restoredUserText, "这条消息在思考前就按了暂停");
    // Ensure the aborted prompt did not pollute seg_002 messages
    const seg2AfterAbort = kernel.getSegmentMessages(room.id, "seg_002").messages;
    assert.equal(
      seg2AfterAbort.some((m) => m.content.includes("这条消息在思考前就按了暂停")),
      false,
    );

    // 4. Test Partial Aborted Assistant Persistence (meta.aborted = true, no auto rollover)
    const partialPost = kernel.postTurn(room.id, "这是 AI 说到一半被用户按停的内容……", {
      aborted: true,
    });
    assert.equal(partialPost.assistantMessage.meta?.aborted, true);
    assert.equal(partialPost.rollover.triggered, false);

    // 5. Test Cross-Segment Rewind (mode: "after" back to seg_001 turn 1 assistant reply)
    const rewindAfter = kernel.rewindRoomToMessage(room.id, r1.assistantMessage.id, "after");
    assert.equal(rewindAfter.activeSegmentId, "seg_001");
    assert.equal(rewindAfter.room.segments.length, 1);
    assert.ok(rewindAfter.removedCount >= 5, `Expected >=5 removed, got ${rewindAfter.removedCount}`);
    // Verify CLI session was cleared so upstream CLI never retains future ghosts
    assert.equal(kernel.getActiveSegmentMeta(room.id).cliSessionId, undefined);
    const msgsAfterRewind = kernel.getSegmentMessages(room.id).messages;
    assert.equal(msgsAfterRewind.length, 2);
    assert.equal(msgsAfterRewind[1].id, r1.assistantMessage.id);

    // 6. Test Undo Rewind -> restores all soft-deleted messages & seg_002 cleanly
    const undoRes = kernel.undoLastRewind(room.id, rewindAfter.rewindId);
    assert.equal(undoRes.restoredCount, rewindAfter.removedCount);
    assert.equal(undoRes.room.activeSegmentId, "seg_002");
    assert.equal(undoRes.room.segments.length, 2);
    // CLI session stays cleared after undo too so next turn re-aligns safely
    assert.equal(kernel.getActiveSegmentMeta(room.id).cliSessionId, undefined);
    const seg2Restored = kernel.getSegmentMessages(room.id, "seg_002").messages;
    assert.equal(
      seg2Restored.some((m) => m.id === r3.assistantMessage.id),
      true,
    );

    // 7. Test Rewind & Edit on FIRST user message after rollover (`seg_002`):
    //    Continuous active window (`getSegmentMessages(room.id)`) MUST preserve all prior `seg_001` messages!
    const rewindSeg2First = kernel.rewindRoomToMessage(room.id, r3.userMessage.id, "before");
    assert.equal(rewindSeg2First.activeSegmentId, "seg_002");
    assert.equal(rewindSeg2First.restoredInputText, r3.userMessage.content);
    const continuousAfterSeg2Edit = kernel.getSegmentMessages(room.id);
    assert.ok(
      continuousAfterSeg2Edit.messages.length >= 5,
      `Rewinding first message in seg_002 must preserve seg_001 history (got ${continuousAfterSeg2Edit.messages.length})`,
    );
    assert.equal(
      continuousAfterSeg2Edit.messages.some((m) => m.id === r1.userMessage.id),
      true,
      "Earliest seg_001 user message must remain visible after rewinding seg_002 first message",
    );
    assert.equal(
      continuousAfterSeg2Edit.messages.some((m) => m.id === r3.userMessage.id),
      false,
      "Rewound seg_002 user message must be removed from stream",
    );
    const undoSeg2Edit = kernel.undoLastRewind(room.id, rewindSeg2First.rewindId);
    assert.equal(undoSeg2Edit.restoredCount, rewindSeg2First.removedCount);
    assert.equal(
      kernel.getSegmentMessages(room.id).messages.some((m) => m.id === r3.assistantMessage.id),
      true,
      "Undo rewind on seg_002 must restore the removed turn cleanly",
    );

    // 8. Test Rewind & Edit (mode: "before" on user message with attachment in seg_001)
    const rewindBefore = kernel.rewindRoomToMessage(room.id, r2.userMessage.id, "before");
    assert.equal(rewindBefore.activeSegmentId, "seg_001");
    assert.equal(rewindBefore.restoredInputText, r2.userMessage.content);
    assert.equal(rewindBefore.restoredAttachments?.length, 1);
    assert.equal(rewindBefore.restoredAttachments?.[0].name, "spec.md");
    const msgsBeforeEdit = kernel.getSegmentMessages(room.id).messages;
    assert.equal(msgsBeforeEdit.length, 2);
    assert.equal(msgsBeforeEdit[1].id, r1.assistantMessage.id);

    // 9. Test Lightweight File Rewind (tools.ts pre-image + multi-turn collapse + conflict detection + safe Trash/Restore)
    const fileRoomRes = kernel.createDirectRoomFromPrompt("文件撤回测试");
    const fileRoomId = fileRoomRes.room.id;
    const workDir = path.join(tmpDir, "work");
    fs.mkdirSync(workDir, { recursive: true });
    const existingPath = path.join(workDir, "existing.md");
    const createdPath = path.join(workDir, "created.md");
    const untouchedExternalPath = path.join(workDir, "external.py");
    fs.writeFileSync(existingPath, "v0 original line\n", "utf8");
    fs.writeFileSync(untouchedExternalPath, "print('external')\n", "utf8");

    // Turn A: write_file creates created.md, edit_file modifies existing.md
    const turnAUser = kernel.preTurn(fileRoomId, "第一轮新建和修改文件").userMessage;
    const turnAMutations: FileMutationRecord[] = [];
    const toolsA = createNativeSopTools(kernel, fileRoomId, {
      onFileMutation: (m) => turnAMutations.push(m),
    });
    const writeTool = toolsA.find((t) => t.name === "write_file")!;
    const editTool = toolsA.find((t) => t.name === "edit_file")!;
    await writeTool.execute("tc1", { path: createdPath, content: "created v1\n" });
    await editTool.execute("tc2", {
      path: existingPath,
      target: "v0 original line",
      replacement: "v1 edited line",
    });
    kernel.postTurn(fileRoomId, "已完成第一轮文件写入与修改", {
      fileMutations: turnAMutations,
    });

    // Turn B: edit_file modifies created.md and existing.md again + unbacked external-cli touch
    const turnBUser = kernel.preTurn(fileRoomId, "第二轮继续修改").userMessage;
    const turnBMutations: FileMutationRecord[] = [];
    const toolsB = createNativeSopTools(kernel, fileRoomId, {
      onFileMutation: (m) => turnBMutations.push(m),
    });
    const editToolB = toolsB.find((t) => t.name === "edit_file")!;
    await editToolB.execute("tc3", {
      path: createdPath,
      target: "created v1",
      replacement: "created v2",
    });
    await editToolB.execute("tc4", {
      path: existingPath,
      target: "v1 edited line",
      replacement: "v2 edited line",
    });
    const extTouched = kernel.createTouchedFileRecord(
      untouchedExternalPath,
      "external-cli",
      "command_execution",
    );
    if (extTouched) turnBMutations.push(extTouched);
    kernel.postTurn(fileRoomId, "已完成第二轮修改", {
      fileMutations: turnBMutations,
    });

    // Simulate user manually editing existing.md after AI finished Turn B
    fs.writeFileSync(existingPath, "v3 manual user edit\n", "utf8");

    // Preview rewinding Turn B only: created.md should be `modified` (to restore v1), not `created`
    const previewTurnB = kernel.previewRewindToMessage(fileRoomId, turnBUser.id, "before");
    const bCreatedItem = previewTurnB.files.find((f) => f.path === path.resolve(createdPath));
    const bExistingItem = previewTurnB.files.find((f) => f.path === path.resolve(existingPath));
    const bExternalItem = previewTurnB.files.find(
      (f) => f.path === path.resolve(untouchedExternalPath),
    );
    assert.equal(bCreatedItem?.action, "modified");
    assert.equal(bCreatedItem?.reversible, true);
    assert.equal(bExistingItem?.conflict, true);
    assert.equal(bExistingItem?.conflictKind, "modified");
    assert.equal(bExternalItem?.action, "touched");
    assert.equal(bExternalItem?.reversible, false);

    // Preview rewinding across Turn A + B: created.md collapses to `created` (trash), existing.md keeps v0 backup!
    const previewTurnA = kernel.previewRewindToMessage(fileRoomId, turnAUser.id, "before");
    const aCreatedItem = previewTurnA.files.find((f) => f.path === path.resolve(createdPath));
    const aExistingItem = previewTurnA.files.find((f) => f.path === path.resolve(existingPath));
    assert.equal(aCreatedItem?.action, "created");
    assert.equal(aCreatedItem?.reversible, true);
    assert.equal(aExistingItem?.action, "modified");
    assert.equal(aExistingItem?.reversible, true);
    assert.equal(aExistingItem?.conflict, true);

    // Execute rewind across Turn A + B with all 3 paths passed (external must safely skip)
    const fileRewindRes = kernel.rewindRoomToMessage(fileRoomId, turnAUser.id, "before", {
      revertPaths: [createdPath, existingPath, untouchedExternalPath],
    });
    assert.equal(fileRewindRes.fileRewind?.trashedCount, 1);
    assert.equal(fileRewindRes.fileRewind?.restoredCount, 1);
    assert.equal(fileRewindRes.fileRewind?.skippedCount, 1);
    assert.equal(fs.existsSync(createdPath), false, "Newly created file must be moved to trash");
    assert.equal(
      fs.readFileSync(existingPath, "utf8"),
      "v0 original line\n",
      "Modified file must restore earliest pre-turn backup",
    );
    assert.equal(
      fs.readFileSync(untouchedExternalPath, "utf8"),
      "print('external')\n",
      "Unbacked external-cli file must remain untouched",
    );

    console.log("PASS: Stop/Abort + Cross-Segment Rewind + Post-Rollover Edit-Before + Undo Rewind + File Rewind verified!", {
      roomId: room.id,
      crossSegRemoved: rewindAfter.removedCount,
      postRolloverVisibleCount: continuousAfterSeg2Edit.messages.length,
      undoRestored: undoRes.restoredCount,
      editRestoredText: rewindBefore.restoredInputText,
      fileRewind: fileRewindRes.fileRewind,
    });
  } finally {
    kernel.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
