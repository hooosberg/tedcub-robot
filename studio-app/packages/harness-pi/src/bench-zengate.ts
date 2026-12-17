import { ensureZenGateRunning } from "./zengate.js";

async function probeModel(baseUrl: string, apiKey: string, modelId: string) {
  const start = Date.now();
  try {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 48,
        messages: [{ role: "user", content: "只回复两个字：正常" }],
      }),
      signal: AbortSignal.timeout(12000),
    });
    const elapsed = Date.now() - start;
    if (!res.ok) {
      const txt = await res.text();
      return { modelId, ok: false, elapsedMs: elapsed, detail: `HTTP ${res.status} ${txt.slice(0, 80)}` };
    }
    const json = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
    const reply = (json.content || [])
      .filter((c) => c.type === "text")
      .map((c) => c.text || "")
      .join("")
      .trim();
    return { modelId, ok: true, elapsedMs: elapsed, detail: reply.slice(0, 40) };
  } catch (err) {
    return { modelId, ok: false, elapsedMs: Date.now() - start, detail: (err as Error).message };
  }
}

async function main() {
  const zg = await ensureZenGateRunning();
  console.log("ZenGate models count:", zg.models.length);
  const candidates = zg.models.slice(0, 8).map((m) => m.id);
  const results = await Promise.all(
    candidates.map((id) => probeModel(zg.baseUrl, zg.apiKey, id)),
  );
  results.sort((a, b) => (a.ok === b.ok ? a.elapsedMs - b.elapsedMs : a.ok ? -1 : 1));
  console.table(results);
}

main().catch(console.error);
