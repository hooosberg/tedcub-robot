import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveFallbackWorkspaceDir, resolvePlatformDocumentsDir } from "./fallback-workspace.js";
import { SopKernel } from "./kernel.js";

function run(): void {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-fallback-ws-"));

  try {
    // 1. Dynamic envDocumentsDir (Windows relocated / OneDrive / macOS shell injection)
    const fakeHome = path.join(tmpRoot, "home");
    const customDocs = path.join(tmpRoot, "D_Drive", "MyDocuments");
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(customDocs, { recursive: true });

    const resolvedDocs = resolvePlatformDocumentsDir({
      envDocumentsDir: customDocs,
      homeDir: fakeHome,
      platform: "win32",
    });
    assert.equal(resolvedDocs, path.resolve(customDocs));

    const ensuredPrimary = resolveFallbackWorkspaceDir({
      dataDir: path.join(tmpRoot, "data"),
      envDocumentsDir: customDocs,
      envOverride: "",
      homeDir: fakeHome,
      platform: "win32",
      ensure: true,
    });
    assert.equal(ensuredPrimary, path.join(customDocs, "Tedcub"));
    assert.ok(fs.existsSync(ensuredPrimary), "Primary fallback dir should be created lazily on ensure:true");

    // 2. Silent fallback to ~/Tedcub when Documents is blocked / non-writable (e.g. macOS TCC denial simulation)
    const blockedDocs = path.join(tmpRoot, "blocked-docs-file");
    // A regular file at the Documents path blocks mkdirSync(..., { recursive: true }) just like EPERM/ENOTDIR
    fs.writeFileSync(blockedDocs, "not-a-dir", "utf8");
    const fallbackHomeTedcub = resolveFallbackWorkspaceDir({
      dataDir: path.join(tmpRoot, "data2"),
      envDocumentsDir: blockedDocs,
      envOverride: "",
      homeDir: fakeHome,
      platform: "darwin",
      ensure: true,
    });
    assert.equal(fallbackHomeTedcub, path.join(fakeHome, "Tedcub"));
    assert.ok(fs.existsSync(fallbackHomeTedcub), "Secondary ~/Tedcub fallback must succeed when Documents is blocked");

    // 3. Lazy creation guarantee: power user with workspaceRootDir NEVER creates fallback dir
    const powerWorkspace = path.join(tmpRoot, "power-ws");
    fs.mkdirSync(powerWorkspace, { recursive: true });
    const uncreatedFallback = path.join(tmpRoot, "should-not-exist-yet", "Tedcub");
    const powerDataDir = path.join(tmpRoot, "power-data");
    const powerKernel = new SopKernel({
      dataDir: powerDataDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
      workspaceRootDir: powerWorkspace,
      fallbackWorkspaceDir: uncreatedFallback,
    });
    assert.equal(powerKernel.resolveDefaultWorkDir(), path.resolve(powerWorkspace));
    assert.ok(!fs.existsSync(uncreatedFallback), "Fallback dir must NOT be created when workspaceRootDir hits");
    const powerPersona = powerKernel.createPersona({
      name: "Test Power",
      role: "Developer",
      systemPrompt: "Test",
    });
    const powerRoom = powerKernel.createRoom({
      name: "Test Power",
      kind: "direct",
      personas: [powerPersona],
    });
    const powerPre = powerKernel.preTurn(powerRoom.id, "帮我看下当前项目结构", { locale: "zh-CN" });
    assert.ok(
      !powerPre.context.systemPrompt.includes("保底总目录"),
      "Power user with workspaceRootDir should not receive fallback directory prompt noise",
    );
    powerKernel.dispose();

    // 4. Ordinary unbound user: converges to fallback dir, grants room-focused auth, & keeps KV cache byte-frozen
    const ordinaryFallback = path.join(tmpRoot, "ordinary-docs", "Tedcub");
    const ordinaryDataDir = path.join(tmpRoot, "ordinary-data");
    const ordinaryKernel = new SopKernel({
      dataDir: ordinaryDataDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
      fallbackWorkspaceDir: ordinaryFallback,
    });
    const ordinaryPersona = ordinaryKernel.createPersona({
      name: "Ordinary Partner",
      role: "Assistant",
      systemPrompt: "Helpful partner",
    });
    const ordinaryRoom = ordinaryKernel.createRoom({
      name: "Ordinary Partner",
      kind: "direct",
      personas: [ordinaryPersona],
    });

    const pre1 = ordinaryKernel.preTurn(ordinaryRoom.id, "帮我下载这个资料并整理成 Markdown", { locale: "zh-CN" });
    assert.ok(
      pre1.context.systemPrompt.includes(`保底总目录：${path.resolve(ordinaryFallback)}`),
      "Unbound ordinary room must expose weak-guidance fallback root in frozen prompt",
    );
    assert.ok(
      pre1.context.systemPrompt.includes("弱引导"),
      "Prompt must include weak-guidance file convergence principle",
    );

    const resolvedCwd = ordinaryKernel.resolveDefaultWorkDir(ordinaryRoom.id, "整理资料");
    assert.equal(resolvedCwd, path.resolve(ordinaryFallback));
    assert.ok(fs.existsSync(resolvedCwd), "Unbound resolveDefaultWorkDir must lazily create fallback root");

    const focused = ordinaryKernel.resolveRoomFocusedDirs(ordinaryRoom.id);
    assert.deepEqual(focused, [path.resolve(ordinaryFallback)]);

    // Simulate AI saving a file into a topic subfolder and registering it -> next turn auto-focuses that subfolder,
    // while segment systemPrompt stays byte-frozen for KV Prefix Cache!
    const topicDir = path.join(resolvedCwd, "资料整理");
    fs.mkdirSync(topicDir, { recursive: true });
    const reportPath = path.join(topicDir, "summary.md");
    fs.writeFileSync(reportPath, "# Summary\n", "utf8");
    ordinaryKernel.registerAsset(ordinaryRoom.id, {
      label: "summary.md",
      location: reportPath,
      kind: "file",
    });

    assert.equal(
      ordinaryKernel.resolveDefaultWorkDir(ordinaryRoom.id, "继续补充"),
      path.resolve(topicDir),
      "Once an asset is saved under a topic subfolder, resolveDefaultWorkDir must focus that subfolder",
    );

    const pre2 = ordinaryKernel.preTurn(ordinaryRoom.id, "继续补充第二部分", { locale: "zh-CN" });
    assert.equal(
      pre1.context.systemPrompt,
      pre2.context.systemPrompt,
      "Frozen segment systemPrompt must stay byte-identical for KV cache even after asset registration",
    );
    ordinaryKernel.dispose();

    console.log("PASS: fallback-workspace verification (platform Docs resolution, TCC-safe silent fallback, lazy creation, room auth convergence, weak guidance & KV-cache invariance)");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run();
