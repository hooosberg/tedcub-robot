import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { SopKernel } from "./kernel.js";
import { ChatSopEngine } from "../../harness-pi/src/engine.js";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-agy-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDataDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
      sopHubDir: process.env.SOP_HUB_DIR || null,
    });

    const engine = new ChatSopEngine(kernel, {
      mode: "gemini-cli",
      model: "gemini-4-hydrogen-high",
    });

    const room = kernel.createRoom({
      name: "agy-切段同步实测群",
      goal: "验证 gemini-4-hydrogen-high 同段复用与切段同步新开 CLI 会话",
    });

    // Turn 1 (seg_001): cold start with SOP hub + record decision
    const t1 = await engine.sendMessage(
      room.id,
      "决定：暗号是蓝鲸42。另外请一句话告诉我 trails.log 里现在有哪 4 个 [x] 硬抑制目标？",
    );
    const seg1Id = kernel.getActiveSegmentMeta(room.id).cliSessionId;
    assert.ok(seg1Id, "Expected seg_001 to bind a fresh agy conversation_id");
    console.log("Turn 1 (seg_001 new):", {
      cliSessionId: seg1Id,
      totalMs: t1.trace.timings.totalMs,
      ttftMs: t1.trace.timings.ttftMs,
      reply: t1.assistantMessage.content.slice(0, 140),
    });

    // Turn 2 (seg_001): same segment -> resume existing CLI session
    const t2 = await engine.sendMessage(room.id, "刚才的暗号是什么？只回复暗号本身。");
    const seg1IdAfter = kernel.getActiveSegmentMeta(room.id).cliSessionId;
    assert.equal(seg1IdAfter, seg1Id, "Expected Turn 2 in same segment to reuse cliSessionId");
    console.log("Turn 2 (seg_001 resumed):", {
      cliSessionId: seg1IdAfter,
      totalMs: t2.trace.timings.totalMs,
      ttftMs: t2.trace.timings.ttftMs,
      reply: t2.assistantMessage.content.slice(0, 80),
    });

    // Trigger Auto-Rollover: seg_001 -> seg_002
    const roll = kernel.forceRollover(room.id, "验证 CLI 同步开新会话");
    assert.equal(roll.toSegmentId, "seg_002");
    assert.equal(kernel.getActiveSegmentMeta(room.id).cliSessionId, undefined);

    // Turn 3 (seg_002): must spawn a brand-new agy session, yet remember SOP decision + sliding window!
    const t3 = await engine.sendMessage(room.id, "切段后你还记得暗号是什么吗？只回复暗号。");
    const seg2Id = kernel.getActiveSegmentMeta(room.id).cliSessionId;
    assert.ok(seg2Id, "Expected seg_002 to bind a new agy conversation_id");
    assert.notEqual(seg2Id, seg1Id, "Expected seg_002 to open a brand-new agy session after rollover");
    console.log("Turn 3 (seg_002 fresh session):", {
      cliSessionId: seg2Id,
      totalMs: t3.trace.timings.totalMs,
      ttftMs: t3.trace.timings.ttftMs,
      reply: t3.assistantMessage.content.slice(0, 80),
    });

    console.log("PASS: agy CLI (gemini-4-hydrogen-high) 1:1 rollover sync verified!");
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("VERIFY AGY FAILED:", err);
  process.exit(1);
});
