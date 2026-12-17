import fs from "node:fs";
import path from "node:path";

const BASE = process.env.TEDCUB_URL || "http://127.0.0.1:3789";
const TEST_DIR = "/tmp/tedcub-e2e-test";

async function jfetch<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, {
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${url}: ${JSON.stringify(data)}`);
  return data as T;
}

interface SseSummary {
  roomId: string;
  replyText: string;
  steps: Array<{ kind: string; title: string; detail?: string; state: string; durationMs?: number }>;
  ttftMs: number | null;
  totalMs: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
}

async function sendTurnSse(roomId: string, text: string): Promise<SseSummary> {
  const t0 = Date.now();
  let ttftMs: number | null = null;
  let replyText = "";
  const stepsMap = new Map<string, any>();
  let donePayload: any = null;
  let errText: string | undefined;

  const res = await fetch(`${BASE}/api/rooms/${roomId}/messages/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`SSE HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let curEvent = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let dataLines: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) curEvent = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      let payload: any;
      try {
        payload = JSON.parse(dataLines.join("\n"));
      } catch {
        continue;
      }
      if (curEvent === "delta" && payload.text) {
        if (ttftMs === null) ttftMs = Date.now() - t0;
        replyText += payload.text;
      } else if (curEvent === "step" && payload.step) {
        stepsMap.set(payload.step.id, payload.step);
      } else if (curEvent === "done") {
        donePayload = payload;
      } else if (curEvent === "error") {
        errText = payload.error || "SSE error";
      }
    }
  }

  return {
    roomId,
    replyText: donePayload?.assistantMessage?.content || replyText,
    steps: Array.from(stepsMap.values()),
    ttftMs: donePayload?.trace?.timings?.ttftMs ?? ttftMs,
    totalMs: Date.now() - t0,
    inputTokens: donePayload?.trace?.contextStats?.inputTokens ?? 0,
    outputTokens: donePayload?.trace?.contextStats?.outputTokens ?? 0,
    error: errText,
  };
}

async function run() {
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
  fs.mkdirSync(TEST_DIR, { recursive: true });

  const initialHealth = await jfetch("/api/health");
  const initialLlm = initialHealth.llm;
  const createdRoomIds: string[] = [];

  try {
    console.log("=== 1. Pi Capabilities API Check ===");
    const capRes = await jfetch("/api/pi/capabilities");
    console.log(
      JSON.stringify(
        {
          engineMode: capRes.engineMode,
          model: capRes.model,
          counts: capRes.capabilities.counts,
          mcpNames: capRes.capabilities.mcpServers.map((s: any) => s.name),
          sampleTools: capRes.capabilities.tools.slice(0, 6).map((t: any) => t.name),
        },
        null,
        2,
      ),
    );

    console.log("\n=== 2. Upload API Check ===");
    const sampleContent = "# Upload Check\nHello Tedcub attachment test!\n";
    const uploadRes = await jfetch("/api/uploads", {
      method: "POST",
      body: JSON.stringify({
        name: "e2e-note.md",
        mimeType: "text/markdown",
        base64Data: Buffer.from(sampleContent, "utf8").toString("base64"),
      }),
    });
    const attMeta = await jfetch(
      `/api/artifacts/meta?path=${encodeURIComponent(uploadRes.attachment.url)}`,
    );
    console.log(
      JSON.stringify(
        {
          uploadedId: uploadRes.attachment.id,
          previewKind: attMeta.artifact.previewKind,
          bytes: attMeta.artifact.size,
        },
        null,
        2,
      ),
    );

    console.log("\n=== 3. Path A: Model API (zengate + harness-pi) File Create & Edit Test ===");
    await jfetch("/api/config/llm", {
      method: "POST",
      body: JSON.stringify({ mode: "zengate", model: "mimo-v2.6-flash-free" }),
    });
    const piRoomRes = await jfetch("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ name: "__e2e_pi_test__", goal: "测试 Pi 本地文件新建与编辑" }),
    });
    const piRoomId = piRoomRes.room.id;
    createdRoomIds.push(piRoomId);

    const piFileMd = path.join(TEST_DIR, "pi-demo.md");
    const piFileHtml = path.join(TEST_DIR, "pi-card.html");
    const piTurn1 = await sendTurnSse(
      piRoomId,
      `请立刻调用 write_file 工具新建两个文件：1) ${piFileMd}，内容包含标题「# Tedcub Pi 测试」和一行「状态：v1 初始版」；2) ${piFileHtml}，内容为一个极简 HTML 卡片显示「Tedcub Preview OK」。完成后直接回复两个文件路径。`,
    );
    const piTurn2 = await sendTurnSse(
      piRoomId,
      `请调用 edit_file 工具把 ${piFileMd} 中的「状态：v1 初始版」改为「状态：v2 已编辑验证」，然后回复确认。`,
    );
    const piDiskContent = fs.existsSync(piFileMd) ? fs.readFileSync(piFileMd, "utf8") : null;
    const piHtmlExists = fs.existsSync(piFileHtml);
    const piMetaMd = fs.existsSync(piFileMd)
      ? await jfetch(`/api/artifacts/meta?path=${encodeURIComponent(piFileMd)}`)
      : null;
    const piMetaHtml = piHtmlExists
      ? await jfetch(`/api/artifacts/meta?path=${encodeURIComponent(piFileHtml)}`)
      : null;

    console.log(
      JSON.stringify(
        {
          path: "zengate + harness-pi",
          turn1: {
            totalMs: piTurn1.totalMs,
            ttftMs: piTurn1.ttftMs,
            inputTokens: piTurn1.inputTokens,
            outputTokens: piTurn1.outputTokens,
            tools: piTurn1.steps.filter((s) => s.kind === "tool").map((s) => `${s.title} (${s.state})`),
            error: piTurn1.error,
          },
          turn2: {
            totalMs: piTurn2.totalMs,
            ttftMs: piTurn2.ttftMs,
            tools: piTurn2.steps.filter((s) => s.kind === "tool").map((s) => `${s.title} (${s.state})`),
            error: piTurn2.error,
          },
          diskVerified: Boolean(piDiskContent?.includes("v2 已编辑验证")),
          htmlCreated: piHtmlExists,
          artifactPreviewKinds: {
            md: piMetaMd?.artifact?.previewKind || null,
            html: piMetaHtml?.artifact?.previewKind || null,
          },
        },
        null,
        2,
      ),
    );

    console.log("\n=== 4. Path B: External CLI (gemini-cli / agy acp) File Create & Edit Test ===");
    await jfetch("/api/config/llm", {
      method: "POST",
      body: JSON.stringify({
        mode: "gemini-cli",
        model: initialLlm.mode === "gemini-cli" ? initialLlm.model : "gemini-4-hydrogen-high",
      }),
    });
    const cliRoomRes = await jfetch("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ name: "__e2e_cli_test__", goal: "测试 gemini-cli 本地文件新建与编辑" }),
    });
    const cliRoomId = cliRoomRes.room.id;
    createdRoomIds.push(cliRoomId);

    const cliFileMd = path.join(TEST_DIR, "cli-demo.md");
    const cliTurn1 = await sendTurnSse(
      cliRoomId,
      `请直接用你的文件工具新建文件 ${cliFileMd}，写入「# Tedcub CLI 测试\\n状态：v1 初始版」，完成后简洁回复文件路径。不要修改任何其他文件。`,
    );
    const cliTurn2 = await sendTurnSse(
      cliRoomId,
      `请直接编辑文件 ${cliFileMd}，把「状态：v1 初始版」替换为「状态：v2 已编辑验证」，完成后回复确认。`,
    );
    const cliDiskContent = fs.existsSync(cliFileMd) ? fs.readFileSync(cliFileMd, "utf8") : null;
    const cliMetaMd = fs.existsSync(cliFileMd)
      ? await jfetch(`/api/artifacts/meta?path=${encodeURIComponent(cliFileMd)}`)
      : null;

    console.log(
      JSON.stringify(
        {
          path: "gemini-cli (agy acp)",
          turn1: {
            totalMs: cliTurn1.totalMs,
            ttftMs: cliTurn1.ttftMs,
            inputTokens: cliTurn1.inputTokens,
            outputTokens: cliTurn1.outputTokens,
            tools: cliTurn1.steps.filter((s) => s.kind === "tool").map((s) => `${s.title} (${s.state})`),
            error: cliTurn1.error,
          },
          turn2: {
            totalMs: cliTurn2.totalMs,
            ttftMs: cliTurn2.ttftMs,
            tools: cliTurn2.steps.filter((s) => s.kind === "tool").map((s) => `${s.title} (${s.state})`),
            error: cliTurn2.error,
          },
          diskVerified: Boolean(cliDiskContent?.includes("v2 已编辑验证")),
          artifactPreviewKind: cliMetaMd?.artifact?.previewKind || null,
        },
        null,
        2,
      ),
    );

    const auditPolicy = await jfetch("/api/auth/policy");
    console.log("\n=== 5. Recent Harness Auth Audit Entries (Top 8) ===");
    console.log(
      JSON.stringify(
        auditPolicy.audit.slice(0, 8).map((a: any) => ({
          source: a.source,
          tool: a.title,
          allowed: a.allowed,
          reason: a.reason,
        })),
        null,
        2,
      ),
    );
  } finally {
    // Always restore original LLM config & purge temporary rooms & temp dir
    try {
      await jfetch("/api/config/llm", {
        method: "POST",
        body: JSON.stringify({
          mode: initialLlm.mode,
          model: initialLlm.model,
        }),
      });
    } catch (e) {
      console.error("Failed to restore LLM config:", e);
    }
    for (const rid of createdRoomIds) {
      try {
        await jfetch(`/api/rooms/${rid}`, { method: "DELETE" });
        await jfetch(`/api/archive/rooms/${rid}`, { method: "DELETE" });
      } catch {
        // ignore
      }
    }
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
    console.log("\n[CLEANUP] Restored original LLM config, purged temp rooms, deleted /tmp/tedcub-e2e-test.");
  }
}

run().catch((err) => {
  console.error("E2E TEST FAILED:", err);
  process.exit(1);
});
