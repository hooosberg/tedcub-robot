import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { CoreCapabilitiesManager, getUserExtensionStableDir } from "./core-capabilities.js";
import { listTedcubToolSurface } from "./mcp-bridge.js";
import { createNativeSopTools } from "./tools.js";

async function main(): Promise<void> {
  // C1: Brand-new user with clean $HOME -> built-in agentlimb & cua-driver auto-owned by Tedcub
  const freshHome = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-core-cap-fresh-home-"));
  const freshData = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-core-cap-fresh-data-"));
  try {
    const mgr = new CoreCapabilitiesManager({ dataDir: freshData, homeDir: freshHome });
    const status = await mgr.getStatus(false);
    assert.equal(status.desktop.enabled, true, "desktop control enabled by default");
    assert.equal(status.browser.enabled, true, "browser control enabled by default");
    assert.equal(status.browser.externalConfigured, false, "fresh home has no external agentlimb");
    assert.equal(status.desktop.externalConfigured, false, "fresh home has no external cua-driver");

    const acpServers = mgr.getAcpMcpServers();
    if (status.browser.bundled) {
      assert.equal(status.browser.owner, "tedcub");
      assert.ok(acpServers.some((s) => s.name === "agentlimb" && s.type === "stdio"), "fresh user gets bundled agentlimb ACP stdio");
      const prep = mgr.prepareAgentLimbExtension();
      assert.equal(prep.ok, true, "extension sync succeeds");
      assert.ok(fs.existsSync(path.join(prep.extensionDir, "manifest.json")), "extension manifest synced to stable user dir");
    }
    if (status.desktop.binaryPath) {
      assert.equal(status.desktop.owner, "tedcub");
      assert.ok(acpServers.some((s) => s.name === "cua-driver" && s.type === "stdio"), "fresh user gets bundled cua-driver ACP stdio");
    }

    // Channel parity: model-API & MCP surface expose the exact same core capability tools
    const kernel = new SopKernel({ dataDir: freshData, rolloverSoftTokenLimit: 60000, rolloverWindowTurns: 6 });
    const room = kernel.createRoom({ kind: "direct", name: "核心能力测试" });
    const surfaceNames = listTedcubToolSurface(kernel, { defaultRoomId: room.id, coreCapabilities: mgr }).map((t) => t.name);
    const piNames = createNativeSopTools(kernel, room.id, { profile: "full", coreCapabilities: mgr }).map((t) => t.name);
    assert.ok(surfaceNames.includes("tedcub_browser_control"), "MCP surface includes tedcub_browser_control");
    assert.ok(surfaceNames.includes("tedcub_desktop_control"), "MCP surface includes tedcub_desktop_control");
    assert.ok(piNames.includes("tedcub_browser_control"), "model-API includes tedcub_browser_control");
    assert.ok(piNames.includes("tedcub_desktop_control"), "model-API includes tedcub_desktop_control");

    // Toggle off -> removed from both ACP and tool surface
    mgr.setEnabled("browser-control", false);
    mgr.setEnabled("desktop-control", false);
    assert.equal(mgr.getAcpMcpServers().length, 0, "disabled capabilities must not inject ACP servers");
    const afterOffNames = listTedcubToolSurface(kernel, { defaultRoomId: room.id, coreCapabilities: mgr }).map((t) => t.name);
    assert.ok(!afterOffNames.includes("tedcub_browser_control"));
    assert.ok(!afterOffNames.includes("tedcub_desktop_control"));
    mgr.dispose();
    kernel.dispose();
    console.log("PASS C1: fresh user auto-owns bundled capabilities, channel parity & toggle off verified");
  } finally {
    fs.rmSync(freshHome, { recursive: true, force: true });
    fs.rmSync(freshData, { recursive: true, force: true });
  }

  // C2: Existing developer with external mcp_config.json -> Detect-First, zero duplicate ACP injection
  const devHome = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-core-cap-dev-home-"));
  const devData = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-core-cap-dev-data-"));
  try {
    const geminiCfgDir = path.join(devHome, ".gemini", "config");
    fs.mkdirSync(geminiCfgDir, { recursive: true });
    fs.writeFileSync(
      path.join(geminiCfgDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          agentlimb: { command: "node", args: ["/external/agentlimb/mcp-server.mjs"] },
          "cua-driver": { command: "/usr/local/bin/cua-driver", args: ["mcp"] },
        },
      }),
      "utf8",
    );
    const mgr = new CoreCapabilitiesManager({ dataDir: devData, homeDir: devHome });
    const status = await mgr.getStatus(false);
    assert.equal(status.browser.externalConfigured, true);
    assert.equal(status.desktop.externalConfigured, true);
    assert.equal(status.browser.owner, "external");
    assert.equal(status.desktop.owner, "external");
    assert.equal(mgr.getAcpMcpServers().length, 0, "must NOT duplicate external agentlimb/cua-driver in ACP");
    mgr.dispose();
    console.log("PASS C2: existing external MCP configs respected with zero duplicate ACP injection");
  } finally {
    fs.rmSync(devHome, { recursive: true, force: true });
    fs.rmSync(devData, { recursive: true, force: true });
  }

  // C3: Paired user toggles browser-control OFF -> ON -> stays connected (no false newbie reset)
  const pairedHome = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-core-cap-paired-home-"));
  const pairedData = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-core-cap-paired-data-"));
  try {
    const limbDir = path.join(pairedHome, ".agentlimb");
    fs.mkdirSync(limbDir, { recursive: true });
    fs.writeFileSync(
      path.join(limbDir, "paired-clients.json"),
      JSON.stringify({
        "client-1": { id: "client-1", name: "Tedcub", kind: "tedcub", pairedAt: new Date().toISOString() },
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(limbDir, "trust-revoked.json"),
      JSON.stringify({ id: "client-revoked", name: "Old", kind: "generic", revoked: true }),
      "utf8",
    );
    const mgr = new CoreCapabilitiesManager({ dataDir: pairedData, homeDir: pairedHome });
    const initial = await mgr.getStatus(false);
    assert.equal(initial.browser.pairedClients, 1, "must read real ~/.agentlimb/paired-clients.json and ignore revoked");
    assert.equal(initial.browser.connected, true, "paired user must be detected as connected");

    mgr.setEnabled("browser-control", false);
    const whenOff = await mgr.getStatus(false);
    assert.equal(whenOff.browser.enabled, false);
    assert.equal(whenOff.browser.connected, false, "disabled browser control must not report connected");

    mgr.setEnabled("browser-control", true);
    const whenReEnabled = await mgr.getStatus(false);
    assert.equal(whenReEnabled.browser.enabled, true);
    assert.equal(whenReEnabled.browser.connected, true, "re-enabling browser control must preserve connected state");

    // C4: Live bridge reports 0 browsers (extension deleted/disabled in Chrome) -> must NOT lie connected=true
    let liveBrowsers = 0;
    let liveAuthorized = false;
    const mockBridge = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            service: "agentlimb-bridge",
            browsers: liveBrowsers,
            authorized: liveAuthorized,
            paired: true,
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => mockBridge.listen(0, "127.0.0.1", resolve));
    try {
      const addr = mockBridge.address() as { port: number };
      const disconnectedLive = await mgr.getStatus(true, [addr.port]);
      assert.equal(disconnectedLive.browser.bridgeRunning, true);
      assert.equal(disconnectedLive.browser.liveConnected, false);
      assert.equal(
        disconnectedLive.browser.connected,
        false,
        "when live bridge is running with 0 browsers, stale pairedClients must not report connected=true",
      );

      liveBrowsers = 1;
      liveAuthorized = true;
      const reconnectedLive = await mgr.getStatus(true, [addr.port]);
      assert.equal(reconnectedLive.browser.bridgeRunning, true);
      assert.equal(reconnectedLive.browser.liveConnected, true);
      assert.equal(reconnectedLive.browser.connected, true);
    } finally {
      await new Promise<void>((resolve) => mockBridge.close(() => resolve()));
    }

    mgr.dispose();
    console.log("PASS C3+C4: paired-clients.json & live-bridge disconnect detection verified");
  } finally {
    fs.rmSync(pairedHome, { recursive: true, force: true });
    fs.rmSync(pairedData, { recursive: true, force: true });
  }

  // C5: Startup auto-sync for local AgentLimb extension (no-op for Web Store users; auto-updates outdated local copy)
  const extSyncHome = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-core-cap-extsync-home-"));
  const extSyncData = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-core-cap-extsync-data-"));
  try {
    const mgr = new CoreCapabilitiesManager({ dataDir: extSyncData, homeDir: extSyncHome });
    const stableDir = getUserExtensionStableDir(extSyncHome);

    // Web Store / fresh user has no local folder -> must NOT create it
    const noopRes = mgr.syncInstalledAgentLimbExtensionIfOutdated();
    assert.equal(noopRes.synced, false, "must not sync when local extension dir does not exist");
    assert.equal(fs.existsSync(stableDir), false, "must not create local extension dir for Web Store users");

    const bundled = mgr.resolveBundledAgentLimb();
    if (bundled.extensionSourceDir) {
      // Simulate outdated local extension folder v0.0.1
      fs.mkdirSync(stableDir, { recursive: true });
      fs.writeFileSync(
        path.join(stableDir, "manifest.json"),
        JSON.stringify({ manifest_version: 3, name: "AgentLimb", version: "0.0.1" }),
        "utf8",
      );
      const upgraded = mgr.syncInstalledAgentLimbExtensionIfOutdated();
      assert.equal(upgraded.synced, true, "outdated local extension must auto-sync on startup");
      assert.equal(upgraded.previousVersion, "0.0.1");
      const statusAfter = await mgr.getStatus(false);
      assert.equal(statusAfter.browser.extensionReloadNeeded, true, "status should hint Chrome reload after auto-sync");

      // Second run when already aligned -> no-op
      const second = mgr.syncInstalledAgentLimbExtensionIfOutdated();
      assert.equal(second.synced, false, "already-aligned local extension must skip copy");
    }
    mgr.dispose();
    console.log("PASS C5: AgentLimb startup local extension auto-sync & Web Store isolation verified");
  } finally {
    fs.rmSync(extSyncHome, { recursive: true, force: true });
    fs.rmSync(extSyncData, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL verify-core-capabilities:", err);
  process.exit(1);
});
