import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { ChatSopEngine } from "@chat-sop/harness-pi";
import { ActiveTurnHub, type RoomTurnStatusEvent } from "./active-turns.js";

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-verify-turns-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
    });
    const engine = new ChatSopEngine(kernel, { mode: "demo", model: "demo" });
    const hub = new ActiveTurnHub();

    const globalEvents: RoomTurnStatusEvent[] = [];
    const unsubGlobal = hub.subscribeGlobalStatus((ev) => globalEvents.push(ev));

    // 1. Defect 2: Pre-room_created abort by runId (both after createRun and before createRun)
    {
      const preId = "run_pre_abort_01";
      const preRes = hub.abortRun(preId, "user_aborted");
      assert.equal(preRes.aborted, true, "pre-create abortRun should succeed");
      const preRun = hub.createRun(null, "draft hello", undefined, "demo", { runId: preId });
      assert.equal(preRun.abortController.signal.aborted, true, "pre-aborted run should start aborted");

      const roomsBefore = kernel.listRooms().length;
      const draftEvents: string[] = [];
      const draftRes = await engine.sendDraftMessage(
        "should not create room",
        (ev) => draftEvents.push(ev.type),
        { signal: preRun.abortController.signal },
      );
      assert.equal(draftRes.aborted, true, "aborted draft send should return aborted=true");
      assert.equal(kernel.listRooms().length, roomsBefore, "aborted draft before room_created must not create orphan room");
      assert.ok(draftEvents.includes("aborted"), "aborted draft should emit aborted event");
      assert.ok(!draftEvents.includes("room_created"), "aborted draft must not emit room_created");

      // Also test abort AFTER createRun (before room_created)
      const draftRun2 = hub.createRun(null, "draft 2", undefined, "demo", { runId: "run_draft_02" });
      assert.equal(draftRun2.abortController.signal.aborted, false);
      const abortRes2 = hub.abortRun("run_draft_02", "user_aborted");
      assert.equal(abortRes2.aborted, true);
      assert.equal(draftRun2.abortController.signal.aborted, true);

      // Pre-aborted run bound to an existing room must not emit a spurious `running` global event
      globalEvents.length = 0;
      const preRoomRunId = "run_pre_room_abort_01";
      hub.abortRun(preRoomRunId, "user_aborted");
      const preRoomRun = hub.createRun("room_pre_abort_01", "never start", undefined, "demo", {
        runId: preRoomRunId,
      });
      assert.equal(preRoomRun.abortController.signal.aborted, true);
      assert.equal(
        globalEvents.filter((e) => e.runId === preRoomRunId && e.status === "running").length,
        0,
        "pre-aborted run must not emit spurious running global status",
      );
      hub.forceAbortRoom("room_pre_abort_01");
    }

    // 2. Defect 6: Newer run in same room must NOT be clobbered by stale events from superseded older run
    {
      globalEvents.length = 0;
      const roomId = "room_race_01";
      const run1 = hub.createRun(roomId, "first message", undefined, "demo", { runId: "run_old_1" });
      const run2 = hub.createRun(roomId, "second message", undefined, "demo", { runId: "run_new_2" });

      assert.equal(hub.getRunningRun(roomId)?.runId, "run_new_2");

      // Push stale aborted & permission events to run1
      hub.pushEvent(run1, {
        type: "permission_request",
        request: {
          requestId: "req_stale",
          roomId,
          source: "harness-pi",
          toolName: "read_file",
          capability: "read",
          title: "stale",
          detail: "",
          reason: "test stale approval",
          createdAt: new Date().toISOString(),
        },
      });
      hub.pushEvent(run1, { type: "aborted", roomId, partialSaved: false });

      assert.equal(hub.getRunningRun(roomId)?.runId, "run_new_2", "run2 must remain active");
      const badStatuses = globalEvents.filter((e) => e.runId === "run_old_1" && e.status !== "running");
      assert.equal(
        badStatuses.length,
        0,
        `superseded run1 must not emit terminal/approval global status, got: ${JSON.stringify(badStatuses)}`,
      );

      // Finish run2 cleanly and verify Defect 5 getRecentFinishedRun
      hub.pushEvent(run2, { type: "aborted", roomId, partialSaved: false });
      assert.equal(hub.getRunningRun(roomId), null);
      const recent = hub.getRecentFinishedRun(roomId);
      assert.ok(recent, "getRecentFinishedRun should return recently finished run");
      assert.equal(recent?.runId, "run_new_2");
      assert.equal(recent?.status, "aborted");
      assert.ok(typeof recent?.finishedAt === "number");
      assert.equal(
        hub.listRecentlyFinishedRoomIds().includes(roomId),
        false,
        "non-partial aborted run should not appear in listRecentlyFinishedRoomIds",
      );

      // Completed / partial-saved runs MUST appear in listRecentlyFinishedRoomIds for refresh reconciliation
      const run3 = hub.createRun(roomId, "prompt 3", undefined, "demo", { runId: "run_done_3" });
      hub.pushEvent(run3, {
        type: "aborted",
        roomId,
        partialSaved: true,
      });
      assert.equal(
        hub.listRecentlyFinishedRoomIds().includes(roomId),
        true,
        "partial-saved aborted run must appear in listRecentlyFinishedRoomIds",
      );
    }

    // 3. Defect 3: Group review hosted in ActiveTurnHub survives subscriber disconnect & snapshots progress
    {
      globalEvents.length = 0;
      const p1 = kernel.createPersona({ name: "Reviewer A", role: "QA" });
      const p2 = kernel.createPersona({ name: "Reviewer B", role: "Arch" });
      const group = kernel.createGroupFromPersonas({
        name: "Review Group",
        personaIds: [p1.id, p2.id],
      });

      const reviewRun = hub.createRun(group.id, "Check architecture", undefined, "demo", {
        kind: "group_review",
        runId: "run_group_rev_1",
      });
      reviewRun.room = group;

      assert.equal(hub.listRunningRoomIds().includes(group.id), true);
      const seenTypes: string[] = [];
      const unsub = hub.subscribe(reviewRun, (ev) => seenTypes.push(ev.type));
      // Simulate user switching away (subscriber disconnects)
      unsub();
      assert.equal(
        reviewRun.abortController.signal.aborted,
        false,
        "unsubscribing from group review must NOT abort execution",
      );

      // Run actual group review in background
      const revResult = await engine.runGroupReview(
        group.id,
        "Check architecture",
        (ev) => hub.pushEvent(reviewRun, ev),
        { signal: reviewRun.abortController.signal },
      );
      assert.equal(revResult.opinions.length, 2, "both members should finish in background");
      assert.equal(reviewRun.status, "done", "group review run should transition to done");
      assert.ok(
        globalEvents.some((e) => e.roomId === group.id && e.runId === "run_group_rev_1" && e.status === "completed"),
        "group review completion should broadcast global completed status",
      );
      const snap = hub.getSnapshot(reviewRun);
      assert.equal(snap.kind, "group_review");
      assert.equal(snap.review?.members.length, 2);
      assert.ok(snap.review?.members.every((m) => m.status === "done"));

      // Pre-aborted group review must NOT persist an orphan topic message
      const beforeMsgsCount = kernel.getRoomMessagesWindow(group.id).messages.length;
      const preAbortedReviewCtrl = new AbortController();
      preAbortedReviewCtrl.abort(new Error("user_aborted"));
      const abortedRev = await engine.runGroupReview(group.id, "Should not persist topic", undefined, {
        signal: preAbortedReviewCtrl.signal,
      });
      assert.equal(abortedRev.aborted, true);
      assert.equal(
        kernel.getRoomMessagesWindow(group.id).messages.length,
        beforeMsgsCount,
        "pre-aborted group review must not persist orphan topic message",
      );
    }

    // 4. Observation 9: Offline zengate / openai-compatible fallback + getActiveModelInfo + TurnTrace snapshot consistency
    {
      const offlineZenEngine = new ChatSopEngine(kernel, {
        mode: "zengate",
        baseUrl: "",
        apiKey: "",
        model: "some-offline-model",
      });
      const activeInfo = offlineZenEngine.getActiveModelInfo();
      assert.equal(activeInfo.model, "demo", "offline zengate active model must be demo");
      assert.equal(activeInfo.provider, "demo", "offline zengate provider must be demo");

      await offlineZenEngine.updateLlmConfig({
        mode: "openai-compatible",
        baseUrl: "",
        apiKey: "",
        model: "some-offline-openai",
      });
      assert.equal(offlineZenEngine.getLlmPublicConfig().mode, "demo");
      assert.equal(offlineZenEngine.getActiveModelInfo().model, "demo");

      const direct = kernel.createDirectRoomFromPrompt("trace test");
      const res = await offlineZenEngine.sendMessage(direct.room.id, "hello model snapshot");
      assert.equal(res.userMessage.meta?.model, "demo");
      assert.equal(res.assistantMessage.meta?.model, "demo");
      assert.equal(res.trace.model, "demo");
      assert.equal(res.trace.engineMode, "demo");

      // Also verify early-aborted sendMessage under offline zengate still reports demo in trace
      const offlineZenEngine2 = new ChatSopEngine(kernel, {
        mode: "zengate",
        baseUrl: "",
        apiKey: "",
        model: "stale-zengate-model",
      });
      const earlyAbortCtrl = new AbortController();
      earlyAbortCtrl.abort(new Error("user_aborted"));
      const earlyRes = await offlineZenEngine2.sendMessage(direct.room.id, "aborted early", undefined, {
        signal: earlyAbortCtrl.signal,
      });
      assert.equal(earlyRes.aborted, true);
      assert.equal(earlyRes.engineMode, "demo");
      assert.equal(earlyRes.trace.engineMode, "demo");
      assert.equal(earlyRes.trace.model, "demo");
    }

    // 5. Defect 1: forceAbortRoom + clearRoomChat blocks ghost writes
    {
      const direct = kernel.createDirectRoomFromPrompt("ghost write test");
      const run = hub.createRun(direct.room.id, "msg", undefined, "demo", { runId: "run_clear_1" });
      assert.equal(hub.forceAbortRoom(direct.room.id), true);
      assert.equal(run.abortController.signal.aborted, true);
      assert.equal(hub.getRunningRun(direct.room.id), null);
      assert.equal(hub.listRunningRoomIds().includes(direct.room.id), false);

      const startedBeforeClear = Date.now() - 100;
      const clearRes = kernel.clearRoomChat(direct.room.id);
      assert.equal(clearRes.cleared, true);
      assert.equal(
        engine.isRoomStillEligibleForTurn(direct.room.id, startedBeforeClear),
        false,
        "cleared room must fail eligibility check to prevent orphan AI replies",
      );
    }

    unsubGlobal();
    console.log("PASS: ActiveTurnHub + Draft Abort + Group Review Background + Race Guards + Offline Model Consistency verified!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
