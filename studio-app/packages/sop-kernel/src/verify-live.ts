import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { SopKernel } from "./kernel.js";
import { ChatSopEngine } from "../../harness-pi/src/engine.js";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sop-live-"));
  try {
    const kernel = new SopKernel({
      dataDir: tmpDataDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
      sopHubDir: process.env.SOP_HUB_DIR || null,
    });

    const hub = kernel.getHubSnapshot();
    console.log("Hub connected:", hub.connected, "nodes:", hub.nodes.length, "trails:", hub.trails.length);

    const engine = new ChatSopEngine(kernel, { mode: "zengate" });
    const connected = await engine.connectZenGate(process.env.LLM_MODEL || undefined);
    console.log("ZenGate connected:", connected, "model:", engine.getLlmPublicConfig().model);

    if (!connected) {
      throw new Error("ZenGate not connected");
    }

    const room = kernel.createRoom({
      name: "真模型中枢实测群",
      goal: "验证真模型能否直接回答真实 SOP 中枢的节点与避坑记忆",
    });

    const res = await engine.sendMessage(
      room.id,
      "查一下我们 SOP 中枢里现在挂载了哪些主要 SOP 节点？顺便帮我看看 trails 里有哪些 [x] 硬抑制红线？请简洁列出 3-5 条。",
    );

    console.log("Engine mode:", res.engineMode);
    console.log("Tool calls:", JSON.stringify(res.toolAudit));
    console.log("--- Assistant Reply ---");
    console.log(res.assistantMessage.content);
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("LIVE VERIFY FAILED:", err);
  process.exit(1);
});
