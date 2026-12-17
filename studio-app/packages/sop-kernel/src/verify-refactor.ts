import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { isPixelAvatar } from "./avatars.js";
import { SopKernel } from "./kernel.js";
import { extractPersonNamePart } from "./persona-init.js";
import { UpstreamSopCoreBridge } from "./upstream-core.js";
import { ChatSopEngine, type StreamTurnEvent } from "../../harness-pi/src/engine.js";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-refactor-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDataDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
      sopHubDir: process.env.SOP_HUB_DIR || null,
      sopCoreDir: process.env.SOP_CORE_DIR || null,
    });

    // 1. Upstream SOP.md core status & real cmd_activate / cmd_smell / cmd_trail
    const coreStatus = kernel.getUpstreamCoreStatus();
    assert.equal(coreStatus.available, true, "Upstream sop_md core must be available");
    assert.ok(coreStatus.version && coreStatus.version !== "fallback", "Expected real sop_md version");
    assert.ok(
      ["local-dev", "vendored", "python-env"].includes(coreStatus.mode),
      `Unexpected core mode: ${coreStatus.mode}`,
    );

    if (process.env.SOP_HUB_DIR) {
      const matched = await kernel.activateSopForQuery("苹果上架 合规预检");
      assert.equal(matched.summary.engine, "upstream-core");
      assert.equal(matched.summary.mode, "matched", "Expected cmd_activate to match app-store SOP");
      assert.equal(matched.summary.matchedMasterId, "app-store-single-pass-release");
      assert.ok(matched.summary.unitsCount >= 1, "Expected activated units");
      assert.ok(matched.summary.fieldNotesCount >= 1, "Expected extracted Field Notes");
      assert.ok(
        matched.summary.inhibitedTargets?.includes("reddit"),
        "Expected real hard-inhibited targets from hub trails",
      );
      assert.ok(
        matched.promptBlock.includes("app-store-single-pass-release"),
        "Expected promptBlock to include matched Master SOP",
      );

      // Edge case: query starting with dashes must not confuse Python argparse
      const dashed = await kernel.activateSopForQuery("--dash-edge-case -x --help");
      assert.equal(dashed.summary.engine, "upstream-core");
    }

    // Edge case: appendTrail with '-' sign & dashed note + '~' with until/req via upstream cmd_trail
    kernel.appendTrail("-", "test-dashed-channel", "--leading-dash note content");
    kernel.appendTrail("~", "test-cooldown-channel", "temporary cooldown test", {
      until: "2099-01-01",
      req: ["quota_reset"],
    });
    const smelled = kernel.smellTrails("test-cooldown-channel");
    assert.ok(smelled.some((t) => t.target === "test-cooldown-channel"), "Expected appended trail in smellTrails");

    // 2. Draft Mode -> First Message auto-creates Direct Persona Chat & emits live steps
    const engine = new ChatSopEngine(kernel, { mode: "demo" });
    const draftEvents: StreamTurnEvent[] = [];
    const draftRes = await engine.sendDraftMessage("帮我重构一下 React 前端架构", (ev) => {
      draftEvents.push(ev);
    });

    assert.equal(draftEvents[0]?.type, "room_created", "Expected room_created to be emitted first");
    assert.ok(
      draftEvents.some((e) => e.type === "step_upsert" && e.step.id === "sop_activate" && e.step.state === "done"),
      "Expected live sop_activate step completion event",
    );
    assert.equal(draftRes.room.kind, "direct");
    assert.equal(draftRes.room.personas.length, 1);
    assert.ok(
      draftRes.room.name.includes(" · "),
      `Expected '人名 · 角色' format, got: ${draftRes.room.name}`,
    );
    assert.equal(
      isPixelAvatar(draftRes.room.icon),
      true,
      `Expected pixel avatar URI, got: ${draftRes.room.icon}`,
    );
    assert.ok(
      (draftRes.assistantMessage.meta?.steps?.length || 0) >= 1,
      "Expected persisted execution steps on assistant message",
    );

    const personaA = draftRes.room.personas[0];

    // 3. Second Draft Persona & Persona rename/bio/prompt propagation
    const draftRes2 = await engine.sendDraftMessage("聊聊 App Store 上架合规清单");
    const personaB = draftRes2.room.personas[0];
    assert.ok(
      personaB.name.includes(" · "),
      `Expected '人名 · 角色' format for persona B: ${personaB.name}`,
    );
    assert.notEqual(
      extractPersonNamePart(personaB.name),
      extractPersonNamePart(personaA.name),
      "Two distinct emerged personas must have different human names",
    );
    assert.notEqual(personaB.avatar, personaA.avatar, "Two personas must have unique pixel avatars");

    const { persona: renamedA } = kernel.updatePersona(personaA.id, {
      name: "资深架构师老王",
      avatar: "🦉",
      bio: "专治过度设计",
      systemPrompt: "回答直接犀利",
    });
    assert.equal(renamedA.name, "资深架构师老王");
    assert.equal(kernel.getRoom(draftRes.room.id)?.name, "资深架构师老王");
    assert.equal(kernel.getRoom(draftRes.room.id)?.icon, "🦉");

    // Regression: updateRoom on direct chat with name+description must preserve description
    const updatedDirect = kernel.updateRoom(draftRes.room.id, {
      name: "架构师",
      description: "保持极简架构备注",
    });
    assert.equal(updatedDirect.name, "架构师");
    assert.equal(updatedDirect.description, "保持极简架构备注");
    assert.equal(kernel.getPersona(personaA.id)?.bio, "保持极简架构备注");

    // Restore name for subsequent checks
    kernel.updatePersona(personaA.id, { name: "资深架构师老王", bio: "专治过度设计" });

    // 4. Pinning sorts pinned chats to the top
    kernel.updateRoom(draftRes2.room.id, { pinned: true });
    const sortedRooms = kernel.listRooms();
    assert.equal(sortedRooms[0]?.id, draftRes2.room.id, "Expected newly pinned room at top of list");

    // 5. Drag Persona B onto Direct Room A -> automatically creates a new Group!
    const merged = kernel.addOrMergePersonaIntoRoom(draftRes.room.id, personaB.id);
    assert.equal(merged.createdNewGroup, true, "Dropping persona onto direct chat should create a new group");
    assert.equal(merged.room.kind, "group");
    assert.equal(merged.room.personas.length, 2);

    // 6. Drag Persona C into the existing Group (and test idempotency + alreadyMember flag)
    const personaC = kernel.createPersona({ name: "陆景行 · 核验专员", role: "核验专员" });
    const added1 = kernel.addOrMergePersonaIntoRoom(merged.room.id, personaC.id);
    assert.equal(added1.createdNewGroup, false);
    assert.equal(added1.alreadyMember, false);
    assert.equal(added1.room.personas.length, 3);
    const addedDup = kernel.addOrMergePersonaIntoRoom(merged.room.id, personaC.id);
    assert.equal(addedDup.alreadyMember, true, "Duplicate add must report alreadyMember=true");
    assert.equal(addedDup.room.personas.length, 3, "Duplicate add must be idempotent");
    const selfDrop = kernel.addOrMergePersonaIntoRoom(draftRes.room.id, personaA.id);
    assert.equal(selfDrop.alreadyMember, true, "Self-drop onto own direct chat must report alreadyMember=true");

    // 7. Renaming Persona A propagates into the Group too!
    kernel.updatePersona(personaA.id, { name: "老王Architect" });
    const groupAfterRename = kernel.getRoom(merged.room.id)!;
    assert.ok(
      groupAfterRename.personas.some((p) => p.id === personaA.id && p.name === "老王Architect"),
      "Expected persona rename to propagate into group members",
    );

    // 8. `@PersonaName` routing in Group Chat + real [x] Tool-Guard interception
    const mentionRes = await engine.sendMessage(
      merged.room.id,
      `@${personaC.name} 帮我测试拦截硬抑制目标`,
    );
    assert.equal(mentionRes.assistantMessage.personaId, personaC.id);
    assert.equal(mentionRes.assistantMessage.personaName, personaC.name);
    assert.equal(mentionRes.toolAudit[0]?.status, "blocked");
    assert.ok(
      mentionRes.steps.some((s) => s.state === "blocked"),
      "Expected blocked tool step in execution timeline",
    );
    // Regression: longest `@PersonaName` match prevents prefix shadowing
    const shortP = kernel.createPersona({ name: "老王", role: "顾问" });
    const longP = kernel.createPersona({ name: "老王Pro", role: "高级顾问" });
    const prefixGroup = kernel.createGroupFromPersonas({
      name: "前缀测试群",
      personaIds: [shortP.id, longP.id],
    });
    const prefixRes = await engine.sendMessage(prefixGroup.id, "@老王Pro 帮我看看这个方案");
    assert.equal(prefixRes.assistantMessage.personaId, longP.id, "Expected @老王Pro not to be shadowed by @老王");

    // Regression: setSegmentCliSessionId persists cliPersonaSyncedAt
    kernel.setSegmentCliSessionId(prefixGroup.id, "seg_001", "sess_test_123", "2026-12-08T00:00:00.000Z");
    assert.equal(kernel.getActiveSegmentMeta(prefixGroup.id).cliPersonaSyncedAt, "2026-12-08T00:00:00.000Z");

    if (process.env.SOP_HUB_DIR) {
      const redditGuard = kernel.guardToolCall(merged.room.id, "run_channel_action", {
        target: "reddit",
        action: "post",
      });
      assert.equal(redditGuard.allowed, false, "Expected real hub [x] reddit to be hard-blocked");
    }

    // 9. Remove members from group, enforcing >= 1 member invariant
    const afterRem1 = kernel.removePersonaFromGroup(merged.room.id, personaC.id);
    assert.equal(afterRem1.personas.length, 2);
    const afterRem2 = kernel.removePersonaFromGroup(merged.room.id, personaB.id);
    assert.equal(afterRem2.personas.length, 1);
    assert.throws(
      () => kernel.removePersonaFromGroup(merged.room.id, personaA.id),
      /至少需要保留 1 位成员/,
      "Expected error when removing last remaining group member",
    );

    // 10. Hot-reload watcher test on a temporary SOP_CORE_DIR copy
    const tmpCoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-hotcore-"));
    try {
      const dummyCorePkg = path.join(tmpCoreDir, "sop_md", "core");
      fs.mkdirSync(dummyCorePkg, { recursive: true });
      fs.writeFileSync(path.join(dummyCorePkg, "__init__.py"), "", "utf8");
      fs.writeFileSync(path.join(dummyCorePkg, "constants.py"), 'CLI_VERSION = "0.3.99-dev"\n', "utf8");

      const hotBridge = new UpstreamSopCoreBridge({ sopCoreDir: tmpCoreDir, enableWatch: true });
      try {
        assert.equal(hotBridge.getStatus().watching, true, "Expected fs.watch active on local SOP_CORE_DIR");
        assert.equal(hotBridge.getStatus().version, "0.3.99-dev");
        fs.writeFileSync(path.join(dummyCorePkg, "constants.py"), 'CLI_VERSION = "0.3.100-dev"\n', "utf8");
        await new Promise((r) => setTimeout(r, 200));
        const afterEdit = hotBridge.getStatus();
        assert.equal(afterEdit.version, "0.3.100-dev", "Expected instant version pickup on edit");
        assert.ok((afterEdit.hotReloadCount || 0) >= 1, "Expected hotReloadCount >= 1 after file edit");
      } finally {
        hotBridge.dispose();
      }
    } finally {
      fs.rmSync(tmpCoreDir, { recursive: true, force: true });
    }

    // 11. SOP.md v0.3.9 integration: Level-0 SOP.md hub, validate-graph, backprop & strict ISO until
    const tmpL0Dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-l0-"));
    try {
      fs.writeFileSync(
        path.join(tmpL0Dir, "SOP.md"),
        [
          "---",
          'sop_version: "0.3"',
          "id: l0-smoke",
          'title: "Level-0 Smoke Flow"',
          "type: master",
          "gate: auto",
          "triggers:",
          '  - "release smoke"',
          "inputs: []",
          "outputs: []",
          "units: []",
          "---",
          "",
          "# Level-0 Smoke Flow",
          "",
          "## 1. Field Notes",
          "",
          "- [verified: 2026-12] **Seed**: Initial baseline note.",
          "",
        ].join("\n"),
        "utf8",
      );
      const l0Kernel = new SopKernel({
        dataDir: tmpDataDir,
        rolloverSoftTokenLimit: 12000,
        rolloverWindowTurns: 6,
        sopHubDir: tmpL0Dir,
        sopCoreDir: process.env.SOP_CORE_DIR || null,
      });
      const l0Hub = l0Kernel.getHubSnapshot();
      assert.equal(l0Hub.connected, true, "Expected Level-0 standalone SOP.md hub to connect");

      const valRes = l0Kernel.validateSopHubGraph();
      assert.equal(valRes.ok, true, `Expected Level-0 validate-graph ok, got: ${valRes.errors.join("; ")}`);

      const bpRes = l0Kernel.backpropFieldNote(
        "SOP.md",
        "Strict ISO Guard",
        "Always pass YYYY-MM-DD dates to trail --until.",
      );
      assert.equal(bpRes.ok, true, `Expected v0.3.9 Level-0 backprop ok, got: ${bpRes.error}`);
      assert.equal(bpRes.skippedDuplicate, false);
      assert.equal(bpRes.fieldNotesCount, 2);

      const bpDup = l0Kernel.backpropFieldNote(
        "SOP.md",
        "Strict ISO Guard",
        "Always pass YYYY-MM-DD dates to trail --until.",
      );
      assert.equal(bpDup.ok, true);
      assert.equal(bpDup.skippedDuplicate, true, "Expected duplicate backprop to be skipped");

      const l0Bridge = new UpstreamSopCoreBridge({
        sopCoreDir: process.env.SOP_CORE_DIR || null,
        enableWatch: false,
      });
      const badDateRes = l0Bridge.appendTrailSync(tmpL0Dir, {
        sign: "~",
        target: "bad-date-channel",
        note: "Compact date must be rejected",
        until: "20261231",
      });
      assert.equal(badDateRes.ok, false, "Expected compact YYYYMMDD until date to be rejected");

      const goodDateRes = l0Bridge.appendTrailSync(tmpL0Dir, {
        sign: "~",
        target: "good-date-channel",
        note: "Strict ISO date accepted",
        until: "2026-12-31",
      });
      assert.equal(goodDateRes.ok, true, `Expected strict YYYY-MM-DD until accepted, got: ${goodDateRes.error}`);

      const enAct = await l0Kernel.activateSopForQuery("release smoke", "en");
      assert.equal(enAct.summary.mode, "matched", "Expected Level-0 SOP.md activation match");
      assert.ok(
        enAct.promptBlock.includes("SOP.md Sparse Activation Match"),
        "Expected English promptBlock header for English turns",
      );
    } finally {
      fs.rmSync(tmpL0Dir, { recursive: true, force: true });
    }

    console.log("PASS: Chat-SOP-OS refactor verification succeeded!", {
      coreVersion: coreStatus.version,
      coreMode: coreStatus.mode,
      commitSha: coreStatus.commitSha,
      draftPersonaA: renamedA.name,
      groupId: merged.room.id,
    });
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("VERIFY REFACTOR FAILED:", err);
  process.exit(1);
});
