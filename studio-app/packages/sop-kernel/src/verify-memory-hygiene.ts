import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifyBottleneck } from "./diagnostics.js";
import {
  HotContextStore,
  inferProjectRoot,
  isNoisePath,
} from "./hot-context.js";
import { SopHubAdapter, parseSimpleWorkspaceYaml } from "./hub.js";
import { SopKernel, isNoisyAssetPath } from "./kernel.js";
import { buildWorkingContext } from "./rollover.js";
import type { TrailEntry } from "./types.js";

function run(): void {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-memory-hygiene-"));
  try {
    // 1. Expired cooldown & faded bucket filtering in buildWorkingContext()
    const dataDir = path.join(tmpRoot, "data");
    const hubDir = path.join(tmpRoot, "hub");
    const childProjDir = path.join(tmpRoot, "child-app");
    const containerMountDir = path.join(tmpRoot, "workspace-container");
    const subProj1 = path.join(containerMountDir, "alpha-app");
    const subProj2 = path.join(containerMountDir, "beta-app");
    const mediaMountDir = path.join(tmpRoot, "media-lib");

    fs.mkdirSync(path.join(hubDir, "runs"), { recursive: true });
    fs.mkdirSync(path.join(childProjDir, "runs", "2026-12-15_active-release"), { recursive: true });
    fs.mkdirSync(path.join(childProjDir, "runs", "2026-12-01_done-release"), { recursive: true });
    fs.mkdirSync(path.join(subProj1, ".git"), { recursive: true });
    fs.mkdirSync(path.join(subProj2, ".git"), { recursive: true });
    fs.mkdirSync(path.join(mediaMountDir, "sfx"), { recursive: true });

    fs.writeFileSync(
      path.join(hubDir, "master.sop.md"),
      '---\nsop_version: "0.3"\nid: hub-master\nkind: master\ntitle: "Hub Master"\ngate: auto\n---\nBody.\n',
      "utf8",
    );
    fs.writeFileSync(
      path.join(hubDir, "sop-workspace.yaml"),
      [
        'workspace_version: "0.3"',
        'name: "hygiene-hub"',
        'runs_dir: "runs"',
        "extra_runs_dirs:",
        '  - "../child-app/runs"',
        'trails_file: "trails.log"',
        "mounts:",
        '  container: "../workspace-container"',
        '  media: "../media-lib"',
        "masters:",
        '  - "master.sop.md"',
      ].join("\n") + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(hubDir, "trails.log"),
      [
        "2026-12-05 | x | blocked-chan | Hard inhibited target",
        "2026-12-06 | ~ | expired-only-chan | Pace 1/day until:2026-12-07",
        "2026-12-05 | + | recovered-chan | Published ok",
        "2026-12-06 | ~ | recovered-chan | Short cooldown until:2026-12-08",
        "2026-12-15 | ~ | active-cd-chan | Still cooling until:2099-12-31",
        "2026-12-05 | ! | incident-chan | Cloudflare check note",
      ].join("\n") + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(childProjDir, "runs", "2026-12-15_active-release", "run.yaml"),
      'run_id: "2026-12-15_active-release"\nsop_id: "hub-master"\nstatus: running\nstage: "step-2"\nupdated_at: "2026-12-15T10:00:00Z"\n',
      "utf8",
    );
    fs.writeFileSync(
      path.join(childProjDir, "runs", "2026-12-01_done-release", "run.yaml"),
      'run_id: "2026-12-01_done-release"\nsop_id: "hub-master"\nstatus: completed\nstage: "done"\nupdated_at: "2026-12-01T10:00:00Z"\n',
      "utf8",
    );

    // 2. Hub extra_runs_dirs + active-only scanRuns
    const parsedWs = parseSimpleWorkspaceYaml(fs.readFileSync(path.join(hubDir, "sop-workspace.yaml"), "utf8"));
    assert.deepEqual(parsedWs.extraRunsDirs, ["../child-app/runs"]);
    const hubClient = new SopHubAdapter(hubDir);
    const snap = hubClient.getSnapshot();
    assert.equal(snap.runsCount, 1, "Only active (non-completed) runs across extra_runs_dirs must be counted");
    assert.equal(snap.activeRuns[0]?.name, "2026-12-15_active-release");

    // 3. End-to-end kernel smell + buildWorkingContext must drop expired cooldowns while keeping active guardrails
    const kernel = new SopKernel({
      dataDir,
      rolloverSoftTokenLimit: 24000,
      rolloverWindowTurns: 6,
      sopHubDir: hubDir,
    });
    const persona = kernel.createPersona({
      name: "Verifier",
      role: "Engineer",
      systemPrompt: "Verify memory hygiene.",
    });
    const room = kernel.createRoom({
      name: "Hygiene Room",
      kind: "direct",
      personas: [persona],
    });

    const pre = kernel.preTurn(room.id, "Check routing status", { locale: "en" });
    const dyn = pre.context.dynamicTurnContext || "";
    assert.ok(dyn.includes("blocked-chan"), "Hard-inhibited [x] target must be injected");
    assert.ok(dyn.includes("active-cd-chan"), "Active [~] cooldown must be injected");
    assert.ok(dyn.includes("incident-chan"), "Active [!] incident must be injected");
    assert.ok(!dyn.includes("expired-only-chan"), "Expired standalone [~] cooldown must NOT pollute dynamic prompt");
    assert.ok(!dyn.includes("recovered-chan"), "Expired [~] after [+] must NOT be resurrected as cooling in prompt");

    // Fallback (no upstream bucket) expired cooldown check
    const rawTrails: TrailEntry[] = [
      { sign: "x", target: "hard-x", note: "blocked", timestamp: "2026-12-01" },
      { sign: "~", target: "stale-no-bucket", note: "pace until:2020-01-01", until: "2020-01-01", timestamp: "2020-01-01" },
      { sign: "~", target: "future-no-bucket", note: "pace until:2099-01-01", until: "2099-01-01", timestamp: "2026-12-15" },
    ];
    const ctxFallback = buildWorkingContext({
      room,
      persona,
      activeSegmentMessages: [],
      previousSegmentTail: [],
      trails: rawTrails,
      windowTurns: 4,
      locale: "en",
    });
    assert.ok((ctxFallback.dynamicTurnContext || "").includes("hard-x"));
    assert.ok((ctxFallback.dynamicTurnContext || "").includes("future-no-bucket"));
    assert.ok(!(ctxFallback.dynamicTurnContext || "").includes("stale-no-bucket"));

    // 4. Path & Asset Hygiene (globs, regexes, shell vars, printf specs, API routes, bare roots, container mounts, media)
    const dirtyPaths = [
      "/Users",
      os.homedir(),
      "/api/health",
      "/dev/null",
      "/until:(\\d{4}-\\d{2}-\\d{2})/.test(l)).map(l",
      "/workspace/parts/part*",
      "/workspace/audio/$f",
      "/tmp/qa/t_${idx}.jpg",
      "/tmp/qa/t_%02d.jpg",
      "/Users/demo/Library/Application\\",
      "/System/Library/Fonts/PingFang*",
      "/opt/homebrew/bin/ffmpeg",
      "/><rect",
    ];
    for (const dp of dirtyPaths) {
      assert.equal(isNoisePath(dp), true, `isNoisePath must reject: ${dp}`);
      assert.equal(isNoisyAssetPath(dp), true, `isNoisyAssetPath must reject: ${dp}`);
    }

    // Container mount root (holds >=2 real sub-projects, not itself a project) must NOT become a fake project
    fs.writeFileSync(path.join(containerMountDir, "INDEX.md"), "# Index\n", "utf8");
    assert.equal(
      inferProjectRoot(path.join(containerMountDir, "INDEX.md"), [containerMountDir]),
      null,
      "Multi-project container mount root must not be tracked as a project",
    );
    assert.equal(
      inferProjectRoot(path.join(subProj1, "README.md"), [containerMountDir]),
      subProj1,
      "Child project inside container mount must resolve to child project root",
    );

    // Media sfx subdir collapses cleanly and ephemeral media does not create new projects
    const sfxWav = path.join(mediaMountDir, "sfx", "click.wav");
    fs.writeFileSync(sfxWav, "RIFF", "utf8");
    const hotStore = new HotContextStore(path.join(tmpRoot, "hot-context.yaml"));
    hotStore.recordPathActivity({
      filePath: sfxWav,
      mountAbsPaths: [mediaMountDir],
    });
    assert.equal(hotStore.load().projects.length, 0, "Ephemeral media .wav must not spawn a hot project entry");

    // Self-healing hot-context.yaml load strips legacy malformed/root entries and dedupes scripts
    fs.writeFileSync(
      path.join(tmpRoot, "hot-context.yaml"),
      [
        'version: "1"',
        'updated_at: "2026-12-15T00:00:00Z"',
        "projects:",
        '  - id: "users"',
        '    label: "Users"',
        '    root: "/Users"',
        "    partners: []",
        "    key_files: []",
        "    hits: 5",
        '    last_active: "2026-12-15T00:00:00Z"',
        "    pinned: false",
        '  - id: "alpha-app"',
        '    label: "alpha-app"',
        `    root: "${subProj1}"`,
        "    partners: []",
        '    key_files: ["README.md", "/tmp/bad*.txt"]',
        "    hits: 3",
        '    last_active: "2026-12-15T00:00:00Z"',
        "    pinned: false",
        "scripts:",
        '  - label: "dup.py"',
        `    path: "${path.join(subProj1, "dup.py")}"`,
        '    last_used: "2026-12-15T00:00:00Z"',
        "    hits: 2",
        '  - label: "dup.py"',
        `    path: "${path.join(subProj1, "dup.py")}"`,
        '    last_used: "2026-12-14T00:00:00Z"',
        "    hits: 1",
        '  - label: "bad"',
        '    path: "/Users/demo/Library/Application\\\\"',
        '    last_used: "2026-12-15T00:00:00Z"',
        "    hits: 1",
        "decisions: []",
      ].join("\n") + "\n",
      "utf8",
    );
    const healed = hotStore.load();
    assert.equal(healed.projects.length, 1);
    assert.equal(healed.projects[0]?.id, "alpha-app");
    assert.deepEqual(healed.projects[0]?.keyFiles, ["README.md"]);
    assert.equal(healed.scripts.length, 1);

    // registerAsset rejects dirty paths and enforces LRU cap (<= 12)
    for (const dp of dirtyPaths) {
      kernel.registerAsset(room.id, { label: path.basename(dp) || "x", location: dp, kind: "file" });
    }
    for (let i = 1; i <= 18; i += 1) {
      kernel.registerAsset(room.id, {
        label: `mod_${i}.ts`,
        location: path.join(subProj1, `mod_${i}.ts`),
        kind: "file",
      });
    }
    const afterReg = kernel.getRoom(room.id)!;
    assert.equal(afterReg.assets.length, 12, "registerAsset must enforce MAX_ROOM_ASSETS_LRU=12");
    assert.equal(
      afterReg.assets.some((a) => isNoisyAssetPath(a.location)),
      false,
      "registerAsset must store zero noisy paths",
    );

    // 5. Diagnostics classifyBottleneck splits long tool execution from genuine slowness
    const longBuildTurn = classifyBottleneck({
      timings: { preTurnMs: 18, ttftMs: 1400, llmTotalMs: 92_000, postTurnMs: 12, totalMs: 92_030 },
      toolEvents: [{ name: "run_command", status: "allowed", durationMs: 85_000, summary: "npm run build" }],
    });
    assert.equal(longBuildTurn.status, "ok", "Normal long build tool turn must NOT be flagged slow");
    assert.ok(longBuildTurn.hint.includes("含长耗时工具"));

    const slowTtftTurn = classifyBottleneck({
      timings: { preTurnMs: 20, ttftMs: 22_000, llmTotalMs: 65_000, postTurnMs: 10, totalMs: 65_030 },
      toolEvents: [{ name: "run_command", status: "allowed", durationMs: 40_000 }],
    });
    assert.equal(slowTtftTurn.status, "slow", "High TTFT must still be flagged slow even with a long tool");
    assert.ok(slowTtftTurn.hint.includes("首包延迟"));

    const slowKernelTurn = classifyBottleneck({
      timings: { preTurnMs: 1200, ttftMs: 500, llmTotalMs: 3000, postTurnMs: 10, totalMs: 4210 },
      toolEvents: [],
    });
    assert.equal(slowKernelTurn.status, "slow", "Slow SOP kernel activation must still be flagged slow");

    console.log("PASS: verify-memory-hygiene (trails expiry, extra_runs_dirs, path/asset hygiene, LRU cap, diagnostics split)");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run();
