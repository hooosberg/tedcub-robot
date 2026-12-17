import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "./kernel.js";
import { ChatSopEngine } from "../../harness-pi/src/engine.js";

async function main() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-verify-"));
  try {
    // Low threshold (160 tokens) to deterministically trigger Auto-Rollover in test
    const kernel = new SopKernel({
      dataDir: tmpDataDir,
      rolloverSoftTokenLimit: 160,
      rolloverWindowTurns: 4,
    });
    const engine = new ChatSopEngine(kernel, { mode: "demo" });

    // 1. Virtual 1v1 direct chat without any physical folder binding
    const persona = kernel.createPersona({
      name: "毒舌产品经理",
      role: "交互挑刺",
      avatar: "🌶️",
      systemPrompt: "说话一针见血，专挑交互拧巴的地方。",
    });
    const room = kernel.openDirectChatForPersona(persona.id).room;
    kernel.updateRunState(room.id, { goal: "验证跨段 SOP 状态保持与工具硬抑制拦截" });
    assert.equal(room.activeSegmentId, "seg_001");
    assert.equal(kernel.getRoom(room.id)?.activePersonaId, persona.id);

    // 3. Send a turn that records a decision & triggers Auto-Rollover
    const r1 = await engine.sendMessage(
      room.id,
      "决定：顶部状态卡只保留当前节点和最近决策，绝不堆砌多余按钮。这是一个很长的测试段落用来推动当前分段超过软阈值并自动触发静默切段验证。",
    );
    assert.equal(r1.rollover.triggered, true, "Expected Auto-Rollover to trigger cleanly");
    assert.equal(r1.rollover.fromSegmentId, "seg_001");
    assert.equal(r1.rollover.toSegmentId, "seg_002");

    // 4. Verify external SOP state survived rollover into seg_002
    const afterRollover = kernel.getRoom(room.id)!;
    assert.equal(afterRollover.activeSegmentId, "seg_002");
    assert.ok(afterRollover.runState.lastDecision.includes("顶部状态卡只保留当前节点"));

    // 5. Verify lossless cross-segment history search from seg_002 finds seg_001 verbatim
    const r2 = await engine.sendMessage(room.id, "查一下 顶部状态卡");
    assert.ok(
      r2.assistantMessage.content.includes("[seg_001]"),
      "Expected cross-segment search to locate verbatim message in seg_001",
    );

    // 6. Verify L2 SOP Tool-Guard blocks `[x] legacy-spam-channel` inside pi-agent-core `beforeToolCall`
    const r3 = await engine.sendMessage(room.id, "帮我测试拦截 legacy-spam-channel");
    assert.equal(r3.toolAudit[0]?.status, "blocked");
    assert.ok(r3.assistantMessage.content.includes("已当场拦截"));

    console.log("PASS: Chat-SOP-OS L2+L3 verification succeeded!");
    console.log(
      JSON.stringify(
        {
          roomId: room.id,
          segmentsCount: kernel.getRoom(room.id)?.segments.length,
          activeSegment: kernel.getRoom(room.id)?.activeSegmentId,
          lastDecision: kernel.getRoom(room.id)?.runState.lastDecision,
          toolGuardBlocked: r3.toolAudit[0],
        },
        null,
        2,
      ),
    );
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
