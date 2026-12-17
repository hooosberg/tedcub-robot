import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectSingleFileFastPath,
  estimateTokens,
  SopKernel,
} from "@chat-sop/sop-kernel";

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-fastpath-"));
  const hubDir = path.join(tmpRoot, "hub");
  const dataDir = path.join(tmpRoot, "data");
  const projDir = path.join(tmpRoot, "demo-app");
  fs.mkdirSync(path.join(hubDir, "masters"), { recursive: true });
  fs.mkdirSync(path.join(hubDir, "shared"), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(projDir, "src"), { recursive: true });

  fs.writeFileSync(
    path.join(hubDir, "sop-workspace.yaml"),
    [
      'workspace_version: "0.3"',
      'name: "fast-path-test-hub"',
      "mounts:",
      `  demo: "${projDir}"`,
      "registry:",
      '  global/platform-constraints: "shared/platform-constraints.sop.md"',
      "masters:",
      '  - "masters/release-flow.sop.md"',
      'trails_file: "trails.log"',
      'runs_dir: "runs"',
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(hubDir, "shared", "platform-constraints.sop.md"),
    '---\nsop_version: "0.3"\nid: platform-constraints\nkind: sub\ntitle: "Platform Constraints"\ngate: auto\n---\nNever touch banned targets.\n',
    "utf8",
  );
  fs.writeFileSync(
    path.join(hubDir, "masters", "release-flow.sop.md"),
    '---\nsop_version: "0.3"\nid: release-flow\nkind: master\ntitle: "Release Flow"\ngate: human_signoff\ntriggers:\n  - release\n  - 发版\nunits:\n  - use: sop://global/platform-constraints\n---\nRelease steps.\n',
    "utf8",
  );
  fs.writeFileSync(
    path.join(hubDir, "trails.log"),
    [
      "2026-12-08 | x | reddit-promo | Account read-only hard veto",
      "2026-12-08 | ~ | juejin-cn | Cooldown until:2026-12-20",
      "2026-12-08 | + | dev-to | Healthy publishing channel with canonical url",
      "2026-12-08 | + | qiita-jp | Healthy technical channel",
    ].join("\n") + "\n",
    "utf8",
  );

  const targetFile = path.join(projDir, "src", "server.ts");
  fs.writeFileSync(targetFile, "export const PORT = 4321;\n", "utf8");

  const kernel = new SopKernel({
    dataDir,
    sopHubDir: hubDir,
    rolloverSoftTokenLimit: 12000,
    rolloverWindowTurns: 6,
  });
  kernel.recordHotPath({
    filePath: targetFile,
    partnerName: "Partner A",
    topic: "Discussed demo-app server port and architecture",
  });
  kernel.recordHotDecision({
    decision: "Use port 4321 for local API",
    roomName: "Prior Room",
    partnerName: "Partner A",
  });

  const room = kernel.createRoom({ name: "FastPath Test", kind: "direct" });
  const groupRoom = kernel.createRoom({ name: "Group Chat", kind: "group" });

  // 1. Positive detector cases
  const pos1 = detectSingleFileFastPath(`读一下 ${targetFile} 的端口号是多少`, { room });
  assert.equal(pos1.hit, true, "Chinese explicit single-file query should hit Fast-Path");
  assert.equal(pos1.targetPath, targetFile);

  const pos2 = detectSingleFileFastPath(`Read ./src/server.ts and tell me what PORT is exported`, { room });
  assert.equal(pos2.hit, true, "English relative single-file query should hit Fast-Path");

  // 2. Negative detector cases (must NEVER hit Fast-Path)
  assert.equal(
    detectSingleFileFastPath("帮我看看之前聊过的取名文档在哪", { room }).hit,
    false,
    "Fuzzy recall without explicit path must NOT hit Fast-Path",
  );
  assert.equal(
    detectSingleFileFastPath(`按 SOP 流程帮我发版 ${targetFile}`, { room }).hit,
    false,
    "SOP/release intent must NOT hit Fast-Path",
  );
  assert.equal(
    detectSingleFileFastPath(`读一下 ${path.join(hubDir, "masters", "release-flow.sop.md")}`, { room }).hit,
    false,
    "Explicit .sop.md file must NOT hit Fast-Path",
  );
  assert.equal(
    detectSingleFileFastPath(`@林知夏 看看 ${targetFile}`, { room }).hit,
    false,
    "@mention must NOT hit Fast-Path",
  );
  assert.equal(
    detectSingleFileFastPath(`Confirmed my choices: use ${targetFile}`, { room }).hit,
    false,
    "Structured choice confirmation must NOT hit Fast-Path",
  );
  assert.equal(
    detectSingleFileFastPath(`读一下 ${targetFile} 的端口号是多少`, { room: groupRoom }).hit,
    false,
    "Group chat must NOT hit Fast-Path",
  );

  // 3. Compare systemPrompt token footprint & verify [x] guardrail preservation
  const normalRoom = kernel.createRoom({ name: "Normal Room", kind: "direct" });
  const normalTurn = kernel.preTurn(normalRoom.id, `读一下 ${targetFile} 的端口号是多少`, {
    locale: "zh-CN",
    fastPath: false,
  });
  const fastTurn = kernel.preTurn(room.id, `读一下 ${targetFile} 的端口号是多少`, {
    locale: "zh-CN",
    fastPath: true,
    fastPathTarget: targetFile,
  });

  const normalTokens = estimateTokens(normalTurn.context.systemPrompt);
  const fastTokens = estimateTokens(fastTurn.context.systemPrompt);
  const savedPct = Math.round(((normalTokens - fastTokens) / normalTokens) * 100);

  assert.equal(fastTurn.context.fastPath, true);
  assert.ok(
    fastTokens < normalTokens * 0.5,
    `Expected Fast-Path to cut systemPrompt tokens by >50% (normal=${normalTokens}, fast=${fastTokens})`,
  );
  assert.ok(
    fastTurn.context.systemPrompt.includes("reddit-promo"),
    "Fast-Path MUST still carry compact [x] hard-inhibited target names",
  );
  assert.ok(
    !fastTurn.context.systemPrompt.includes("已接入个人 SOP 中枢"),
    "Fast-Path should skip heavy hub catalog dump",
  );

  // 4. Hard guardrail tool blocking MUST stay 100% active on Fast-Path room
  const guardDecision = kernel.guardToolCall(room.id, "web_post", { target: "reddit-promo" });
  assert.equal(guardDecision.allowed, false, "[x] guardToolCall must remain 100% active");

  // 5. Deferred hotContextSnapshot hydration: undefined after Turn 1 Fast-Path, populated on Turn 2 normal turn
  const segAfterTurn1 = kernel.getActiveSegmentMeta(room.id);
  assert.equal(
    segAfterTurn1.hotContextSnapshot,
    undefined,
    "Turn 1 Fast-Path should defer pinning hotContextSnapshot",
  );
  kernel.preTurn(room.id, "我们最近还在做什么项目", { locale: "zh-CN", fastPath: false });
  const segAfterTurn2 = kernel.getActiveSegmentMeta(room.id);
  assert.ok(
    typeof segAfterTurn2.hotContextSnapshot === "string" && segAfterTurn2.hotContextSnapshot.length > 0,
    "Turn 2 non-Fast-Path should hydrate hotContextSnapshot seamlessly",
  );

  console.log(
    `[PASS] verify-fast-path: normal=${normalTokens}t -> fast=${fastTokens}t (-${savedPct}%), [x] guard=ACTIVE, deferred hydration=OK`,
  );
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

main().catch((err) => {
  console.error("[FAIL] verify-fast-path:", err);
  process.exit(1);
});
