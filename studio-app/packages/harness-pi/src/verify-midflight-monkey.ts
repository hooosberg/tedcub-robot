import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { SopKernel } from "@chat-sop/sop-kernel";
import { ChatSopEngine, type StreamTurnEvent } from "./engine.js";

interface CapturedRequest {
  seq: number;
  messages: Array<{ role: string; content: string }>;
  aborted: boolean;
}

interface MockBehavior {
  preTokenDelayMs: number;
  chunks: string[];
  chunkIntervalMs: number;
  tailDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text || "");
        }
        return "";
      })
      .join("");
  }
  return "";
}

/**
 * Controllable local OpenAI-compatible SSE server so monkey tests deterministically hit
 * pre-token thinking, mid-stream partial chunks, rapid-fire aborts, and multi-turn merges.
 */
async function startSlowMockOpenAiServer(
  behaviorForRequest: (req: CapturedRequest) => MockBehavior,
): Promise<{
  baseUrl: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}> {
  const requests: CapturedRequest[] = [];
  let seqCounter = 0;

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const chunksBuf: Buffer[] = [];
    req.on("data", (chunk) => chunksBuf.push(Buffer.from(chunk)));
    req.on("end", async () => {
      let parsed: Record<string, any> = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunksBuf).toString("utf8"));
      } catch {
        // ignore
      }
      const messages = Array.isArray(parsed.messages)
        ? parsed.messages.map((m: any) => ({
            role: String(m.role || ""),
            content: extractTextContent(m.content),
          }))
        : [];
      const captured: CapturedRequest = {
        seq: ++seqCounter,
        messages,
        aborted: false,
      };
      requests.push(captured);

      let closed = false;
      const markClosed = () => {
        if (!closed) {
          closed = true;
          captured.aborted = true;
        }
      };
      res.on("close", () => {
        if (!res.writableEnded) markClosed();
      });

      const behavior = behaviorForRequest(captured);

      const waitInterruptible = async (ms: number): Promise<boolean> => {
        const deadline = Date.now() + ms;
        while (!closed && Date.now() < deadline) {
          await sleep(Math.min(15, Math.max(1, deadline - Date.now())));
        }
        return !closed;
      };

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });

      const sendChunk = (delta: Record<string, unknown>, finishReason: string | null = null) => {
        if (closed || res.writableEnded) return;
        const payload = {
          id: `chatcmpl-mock-${captured.seq}`,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "mock-monkey-model",
          choices: [
            {
              index: 0,
              delta,
              finish_reason: finishReason,
            },
          ],
        };
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      // Phase 1: pre-token thinking delay
      if (behavior.preTokenDelayMs > 0) {
        const ok = await waitInterruptible(behavior.preTokenDelayMs);
        if (!ok) {
          if (!res.writableEnded) res.end();
          return;
        }
      }

      // Phase 2: stream text chunks
      for (let i = 0; i < behavior.chunks.length; i += 1) {
        if (closed) {
          if (!res.writableEnded) res.end();
          return;
        }
        sendChunk(i === 0 ? { role: "assistant", content: behavior.chunks[i] } : { content: behavior.chunks[i] });
        if (behavior.chunkIntervalMs > 0) {
          const ok = await waitInterruptible(behavior.chunkIntervalMs);
          if (!ok) {
            if (!res.writableEnded) res.end();
            return;
          }
        }
      }

      if (behavior.tailDelayMs && behavior.tailDelayMs > 0) {
        const ok = await waitInterruptible(behavior.tailDelayMs);
        if (!ok) {
          if (!res.writableEnded) res.end();
          return;
        }
      }

      if (!closed && !res.writableEnded) {
        sendChunk({}, "stop");
        res.write("data: [DONE]\n\n");
        res.end();
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert(addr && typeof addr === "object", "Mock OpenAI server must bind an ephemeral port");

  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function assertRoomInvariants(kernel: SopKernel, roomId: string, label: string): void {
  const seg = kernel.getSegmentMessages(roomId);
  const ids = seg.messages.map((m) => m.id);
  const uniqueIds = new Set(ids);
  assert.equal(uniqueIds.size, ids.length, `[${label}] duplicate message IDs detected`);

  for (const m of seg.messages) {
    if (m.role === "assistant") {
      assert(
        m.content.trim().length > 0,
        `[${label}] persisted empty assistant message ${m.id}`,
      );
    }
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-monkey-test-"));
  let nextBehavior: ((req: CapturedRequest) => MockBehavior) = () => ({
    preTokenDelayMs: 60,
    chunks: ["默认回复"],
    chunkIntervalMs: 15,
  });

  const mockServer = await startSlowMockOpenAiServer((req) => nextBehavior(req));

  try {
    const kernel = new SopKernel({
      dataDir: tmpDir,
      rolloverSoftTokenLimit: 12000,
      rolloverWindowTurns: 6,
    });
    const engine = new ChatSopEngine(kernel, {
      mode: "openai-compatible",
      apiProtocol: "openai-completions",
      baseUrl: mockServer.baseUrl,
      apiKey: "mock-test-key",
      model: "mock-monkey-model",
    });

    // =========================================================================
    // TEST 1: 1v1 Solo · Pre-Token Manual Stop -> Rollback & Composer Restore
    // =========================================================================
    const soloPersona = kernel.createPersona({
      name: "阿哲·设计搭档",
      role: "视觉设计师",
      avatar: "🎨",
      systemPrompt: "你是阿哲，直率务实的视觉设计师。",
    });
    const soloRoom = kernel.ensureDirectRoomForPersona(soloPersona.id);

    nextBehavior = () => ({
      preTokenDelayMs: 700,
      chunks: ["不应该输出这段内容"],
      chunkIntervalMs: 30,
    });

    const t1Events: StreamTurnEvent[] = [];
    const t1Promise = engine.sendMessage(
      soloRoom.id,
      "帮我画一张东京雨夜海报",
      (ev) => t1Events.push(ev),
    );
    await sleep(160);
    assert.equal(engine.abortRoomTurn(soloRoom.id, "user_aborted"), true);
    const t1Res = await t1Promise;
    assert.equal(t1Res.aborted, true, "T1 should report aborted");
    const t1AbortEv = t1Events.find((e) => e.type === "aborted");
    assert(t1AbortEv && t1AbortEv.type === "aborted", "T1 should emit aborted event");
    assert.equal(t1AbortEv.partialSaved, false, "Pre-token manual Stop must not save partial");
    assert.equal(
      t1AbortEv.restoredUserText,
      "帮我画一张东京雨夜海报",
      "Pre-token manual Stop must restore text to composer",
    );
    assert.equal(
      kernel.getSegmentMessages(soloRoom.id).messages.length,
      0,
      "Pre-token manual Stop must cleanly roll back user message",
    );
    console.log("PASS 1: 1v1 Pre-Token Manual Stop rolled back & restored composer text");

    // =========================================================================
    // TEST 2: 1v1 Solo · Mid-Stream Append -> Pre-Token Manual Stop -> Re-Append!
    // ("进行当中添加任务 -> 添加任务后又终止 -> 再添加任务")
    // =========================================================================
    nextBehavior = (req) => {
      const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content || "";
      if (lastUser.includes("赛博朋克猫咪")) {
        return {
          preTokenDelayMs: 40,
          chunks: ["收到！第一阶段构图草案：", "雨夜街道+赛博霓虹，", "正在细化光影层次…"],
          chunkIntervalMs: 60,
          tailDelayMs: 600,
        };
      }
      if (lastUser.includes("改成复古胶片")) {
        return {
          preTokenDelayMs: 700,
          chunks: ["会被用户提前打断"],
          chunkIntervalMs: 40,
        };
      }
      return {
        preTokenDelayMs: 30,
        chunks: ["明白！已合并最初的猫咪构图草案，最终调整为白天樱花树下的橘猫与小狗。"],
        chunkIntervalMs: 20,
      };
    };

    const t2aDeltas: string[] = [];
    const t2aPromise = engine.sendMessage(
      soloRoom.id,
      "先画一张赛博朋克猫咪海报",
      (ev) => {
        if (ev.type === "delta") t2aDeltas.push(ev.text);
      },
    );
    // Wait until at least 2 chunks streamed, then mid-flight append!
    const waitStart = Date.now();
    while (t2aDeltas.join("").length < 10 && Date.now() - waitStart < 2000) {
      await sleep(15);
    }
    assert(t2aDeltas.join("").includes("第一阶段构图草案"), "T2a should have streamed partial text");

    assert.equal(
      engine.abortRoomTurn(soloRoom.id, "user_append_steer", { keepUserMessage: true }),
      true,
    );
    const t2aRes = await t2aPromise;
    assert.equal(t2aRes.aborted, true, "T2a should abort cleanly");
    assert(
      t2aRes.assistantMessage.content.includes("第一阶段构图草案"),
      "T2a partial streamed reply must be persisted",
    );

    // Turn 2b (Appended mid-flight) -> then user hits Manual Stop during thinking!
    const t2bEvents: StreamTurnEvent[] = [];
    const t2bPromise = engine.sendMessage(
      soloRoom.id,
      "不对，改成复古胶片风格",
      (ev) => t2bEvents.push(ev),
      { steerContinuation: true },
    );
    await sleep(160);
    assert.equal(
      engine.abortRoomTurn(soloRoom.id, "user_aborted", { keepUserMessage: false }),
      true,
    );
    const t2bRes = await t2bPromise;
    assert.equal(t2bRes.aborted, true, "T2b should abort via manual Stop");
    const t2bAbortEv = t2bEvents.find((e) => e.type === "aborted");
    assert(t2bAbortEv && t2bAbortEv.type === "aborted");
    assert.equal(
      t2bAbortEv.restoredUserText,
      "不对，改成复古胶片风格",
      "Manual Stop on Turn 2b must restore Turn 2b text cleanly",
    );

    // Turn 2c: User edits and sends final requirement
    const t2cRes = await engine.sendMessage(
      soloRoom.id,
      "还是改成白天樱花树下的橘猫，再加一个小狗搭档",
      undefined,
      { steerContinuation: true },
    );
    assert.equal(t2cRes.aborted, undefined, "T2c should finish cleanly");
    assertRoomInvariants(kernel, soloRoom.id, "T2");

    const t2Msgs = kernel.getSegmentMessages(soloRoom.id).messages;
    assert.equal(t2Msgs.length, 4, `Expected exactly 4 messages [U1, A1_partial, U3, A3], got ${t2Msgs.length}`);
    assert.equal(t2Msgs[0].role, "user");
    assert.equal(t2Msgs[0].content, "先画一张赛博朋克猫咪海报");
    assert.equal(t2Msgs[1].role, "assistant");
    assert.equal(t2Msgs[1].meta?.aborted, true);
    assert(t2Msgs[1].content.includes("第一阶段构图草案"));
    assert.equal(t2Msgs[2].role, "user");
    assert.equal(t2Msgs[2].content, "还是改成白天樱花树下的橘猫，再加一个小狗搭档");
    assert.equal(t2Msgs[3].role, "assistant");
    assert(!t2Msgs[3].meta?.aborted);

    // Verify Turn 2c's prompt saw U1, A1_partial, AND steer cue!
    const lastReqT2 = mockServer.requests[mockServer.requests.length - 1];
    const reqBlobT2 = lastReqT2.messages.map((m) => `${m.role}:${m.content}`).join("\n");
    assert(reqBlobT2.includes("先画一张赛博朋克猫咪海报"), "T2c must see original U1");
    assert(reqBlobT2.includes("第一阶段构图草案"), "T2c must see partial A1");
    assert(reqBlobT2.includes("运行中追加指令"), "T2c must see steer checkpoint cue");
    console.log("PASS 2: 1v1 Mid-Stream Append -> Manual Stop -> Re-Append exact history & context verified");

    // =========================================================================
    // TEST 3: 1v1 Solo · Chained 4-Step Rapid-Fire Monkey Burst (Ultra-Fast -> Pre-Token -> Mid-Stream -> Complete)
    // =========================================================================
    const burstRoom = kernel.ensureDirectRoomForPersona(
      kernel.createPersona({
        name: "极速搭档",
        role: "全栈开发",
        avatar: "⚡",
        systemPrompt: "你是全栈搭档。",
      }).id,
    );

    nextBehavior = (req) => {
      const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content || "";
      if (lastUser.includes("追加C")) {
        return {
          preTokenDelayMs: 30,
          chunks: ["收到C！正在合并A+B+C，", "深色模式配色初步如下…"],
          chunkIntervalMs: 50,
          tailDelayMs: 500,
        };
      }
      if (lastUser.includes("最终纠偏D")) {
        return {
          preTokenDelayMs: 25,
          chunks: ["完全收到！已将A番茄钟、B白噪音、C深色模式与D极简圆环合并成完整方案。"],
          chunkIntervalMs: 15,
        };
      }
      return {
        preTokenDelayMs: 600,
        chunks: ["慢速响应"],
        chunkIntervalMs: 50,
      };
    };

    // Burst A: ultra-fast interrupt (15ms — hits during SOP activation or early thinking!)
    const burstA = engine.sendMessage(burstRoom.id, "需求A：做一个番茄钟应用");
    await sleep(15);
    engine.abortRoomTurn(burstRoom.id, "user_append_steer", { keepUserMessage: true });
    await burstA;

    // Burst B: pre-token interrupt (120ms)
    const burstB = engine.sendMessage(burstRoom.id, "追加B：加上雨声白噪音", undefined, {
      steerContinuation: true,
    });
    await sleep(120);
    engine.abortRoomTurn(burstRoom.id, "user_append_steer", { keepUserMessage: true });
    await burstB;

    // Burst C: mid-stream partial interrupt
    const cChunks: string[] = [];
    const burstC = engine.sendMessage(
      burstRoom.id,
      "追加C：还要支持深色模式",
      (ev) => {
        if (ev.type === "delta") cChunks.push(ev.text);
      },
      { steerContinuation: true },
    );
    const cWait = Date.now();
    while (cChunks.join("").length < 8 && Date.now() - cWait < 2000) {
      await sleep(15);
    }
    engine.abortRoomTurn(burstRoom.id, "user_append_steer", { keepUserMessage: true });
    await burstC;

    // Burst D: final completion
    const burstD = await engine.sendMessage(
      burstRoom.id,
      "最终纠偏D：用极简圆环风格",
      undefined,
      { steerContinuation: true },
    );
    assert.equal(burstD.aborted, undefined, "Burst D must complete cleanly");
    assertRoomInvariants(kernel, burstRoom.id, "T3-Burst");

    const burstMsgs = kernel.getSegmentMessages(burstRoom.id).messages;
    const burstUserContents = burstMsgs.filter((m) => m.role === "user").map((m) => m.content);
    assert.deepEqual(
      burstUserContents,
      [
        "需求A：做一个番茄钟应用",
        "追加B：加上雨声白噪音",
        "追加C：还要支持深色模式",
        "最终纠偏D：用极简圆环风格",
      ],
      `All 4 chained steer prompts must be preserved in exact order! Got: ${JSON.stringify(burstUserContents)}`,
    );
    const lastBurstReq = mockServer.requests[mockServer.requests.length - 1];
    const lastBurstBlob = lastBurstReq.messages.map((m) => m.content).join("\n");
    assert(lastBurstBlob.includes("需求A：做一个番茄钟应用"), "Burst D must see A");
    assert(lastBurstBlob.includes("追加B：加上雨声白噪音"), "Burst D must see B");
    assert(lastBurstBlob.includes("追加C：还要支持深色模式"), "Burst D must see C");
    assert(lastBurstBlob.includes("收到C！正在合并A+B+C"), "Burst D must see partial C");
    assert(lastBurstBlob.includes("最终纠偏D：用极简圆环风格"), "Burst D must see D");
    console.log("PASS 3: 1v1 4-Step Rapid Chained Burst preserved A+B+C(partial)+D in exact order");

    // =========================================================================
    // TEST 4: Stale Steer Abort After Natural Completion Must NOT Poison Next Manual Stop
    // =========================================================================
    const staleRoom = kernel.ensureDirectRoomForPersona(
      kernel.createPersona({
        name: "稳定搭档",
        role: "测试工程师",
        avatar: "🧪",
        systemPrompt: "你是测试工程师。",
      }).id,
    );
    nextBehavior = () => ({
      preTokenDelayMs: 20,
      chunks: ["第一轮已完成。"],
      chunkIntervalMs: 10,
    });
    const staleT1 = await engine.sendMessage(staleRoom.id, "第一轮正常消息");
    assert.equal(staleT1.aborted, undefined);

    // Late/stale steer abort arrives AFTER Turn 1 already completed
    const lateAbortRes = engine.abortRoomTurn(staleRoom.id, "user_append_steer", {
      keepUserMessage: true,
    });
    assert.equal(lateAbortRes, false, "Late abort on idle room should return false");

    // Now Turn 2 starts and user clicks normal manual Stop before token
    nextBehavior = () => ({
      preTokenDelayMs: 700,
      chunks: ["不该输出"],
      chunkIntervalMs: 20,
    });
    const staleT2Events: StreamTurnEvent[] = [];
    const staleT2Promise = engine.sendMessage(staleRoom.id, "第二轮要被手动停止", (ev) =>
      staleT2Events.push(ev),
    );
    await sleep(140);
    assert.equal(engine.abortRoomTurn(staleRoom.id, "user_aborted"), true);
    await staleT2Promise;

    const staleAbortEv = staleT2Events.find((e) => e.type === "aborted");
    assert(staleAbortEv && staleAbortEv.type === "aborted");
    assert.equal(
      staleAbortEv.restoredUserText,
      "第二轮要被手动停止",
      "Stale abort options must NEVER leak into next turn's manual Stop",
    );
    assert.equal(
      kernel.getSegmentMessages(staleRoom.id).messages.length,
      2,
      "Only Turn 1 [U1, A1] should remain after Turn 2 manual Stop rollback",
    );
    console.log("PASS 4: Stale steer abort on idle room did NOT poison subsequent manual Stop");

    // =========================================================================
    // TEST 5: 1v1 Randomized Chaos / Monkey Fuzz Loop (16 adversarial actions)
    // =========================================================================
    const fuzzRoom = kernel.ensureDirectRoomForPersona(
      kernel.createPersona({
        name: "混沌测试搭档",
        role: "鲁棒性验证官",
        avatar: "🐒",
        systemPrompt: "你是鲁棒性验证官。",
      }).id,
    );

    const actions = [
      "SEND_COMPLETE",
      "APPEND_PRE_TOKEN",
      "APPEND_PRE_TOKEN",
      "MANUAL_STOP_PRE_TOKEN",
      "APPEND_MID_STREAM",
      "MANUAL_STOP_MID_STREAM",
      "APPEND_ULTRA_FAST",
      "APPEND_MID_STREAM",
      "SEND_COMPLETE",
      "MANUAL_STOP_PRE_TOKEN",
      "APPEND_ULTRA_FAST",
      "APPEND_PRE_TOKEN",
      "SEND_COMPLETE",
      "APPEND_MID_STREAM",
      "MANUAL_STOP_PRE_TOKEN",
      "SEND_COMPLETE",
    ] as const;

    const mustExistPrompts: string[] = [];
    const mustNotExistPrompts: string[] = [];

    for (let i = 0; i < actions.length; i += 1) {
      const action = actions[i];
      const prompt = `[MONKEY_${i}_${action}] 执行动作 ${i}`;

      if (action === "SEND_COMPLETE") {
        nextBehavior = () => ({
          preTokenDelayMs: 20,
          chunks: [`完成回应 #${i}`],
          chunkIntervalMs: 10,
        });
        const res = await engine.sendMessage(fuzzRoom.id, prompt, undefined, {
          steerContinuation: i > 0,
        });
        assert.equal(res.aborted, undefined, `Fuzz #${i} SEND_COMPLETE must succeed`);
        mustExistPrompts.push(prompt);
      } else if (action === "APPEND_ULTRA_FAST") {
        nextBehavior = () => ({
          preTokenDelayMs: 500,
          chunks: [`不应到账 #${i}`],
          chunkIntervalMs: 30,
        });
        const p = engine.sendMessage(fuzzRoom.id, prompt);
        await sleep(10);
        engine.abortRoomTurn(fuzzRoom.id, "user_append_steer", { keepUserMessage: true });
        await p;
        mustExistPrompts.push(prompt);
      } else if (action === "APPEND_PRE_TOKEN") {
        nextBehavior = () => ({
          preTokenDelayMs: 500,
          chunks: [`不应到账 #${i}`],
          chunkIntervalMs: 30,
        });
        const p = engine.sendMessage(fuzzRoom.id, prompt, undefined, { steerContinuation: true });
        await sleep(110);
        engine.abortRoomTurn(fuzzRoom.id, "user_append_steer", { keepUserMessage: true });
        await p;
        mustExistPrompts.push(prompt);
      } else if (action === "MANUAL_STOP_PRE_TOKEN") {
        nextBehavior = () => ({
          preTokenDelayMs: 600,
          chunks: [`手动停掉 #${i}`],
          chunkIntervalMs: 30,
        });
        const evs: StreamTurnEvent[] = [];
        const p = engine.sendMessage(fuzzRoom.id, prompt, (e) => evs.push(e));
        await sleep(110);
        engine.abortRoomTurn(fuzzRoom.id, "user_aborted", { keepUserMessage: false });
        await p;
        const ab = evs.find((e) => e.type === "aborted");
        assert(ab && ab.type === "aborted" && ab.restoredUserText === prompt);
        mustNotExistPrompts.push(prompt);
      } else if (action === "APPEND_MID_STREAM" || action === "MANUAL_STOP_MID_STREAM") {
        nextBehavior = () => ({
          preTokenDelayMs: 25,
          chunks: [`半截输出_${i}_第一段，`, `半截输出_${i}_第二段…`],
          chunkIntervalMs: 45,
          tailDelayMs: 500,
        });
        let gotChunk = false;
        const p = engine.sendMessage(fuzzRoom.id, prompt, (e) => {
          if (e.type === "delta" && e.text.length > 0) gotChunk = true;
        });
        const s0 = Date.now();
        while (!gotChunk && Date.now() - s0 < 2000) {
          await sleep(10);
        }
        assert(gotChunk, `Fuzz #${i} should have streamed partial chunk`);
        engine.abortRoomTurn(
          fuzzRoom.id,
          action === "APPEND_MID_STREAM" ? "user_append_steer" : "user_aborted",
          { keepUserMessage: action === "APPEND_MID_STREAM" },
        );
        const res = await p;
        assert.equal(res.aborted, true);
        assert(res.assistantMessage.content.includes(`半截输出_${i}`), `Fuzz #${i} partial must be saved`);
        mustExistPrompts.push(prompt);
      }

      assertRoomInvariants(kernel, fuzzRoom.id, `Fuzz#${i}:${action}`);
    }

    const finalFuzzMsgs = kernel.getSegmentMessages(fuzzRoom.id).messages;
    const fuzzUserTexts = new Set(
      finalFuzzMsgs.filter((m) => m.role === "user").map((m) => m.content),
    );
    for (const p of mustExistPrompts) {
      assert(fuzzUserTexts.has(p), `Missing expected preserved prompt in fuzz room: ${p}`);
    }
    for (const p of mustNotExistPrompts) {
      assert(!fuzzUserTexts.has(p), `Rolled-back manual Stop prompt leaked into fuzz room: ${p}`);
    }
    console.log(
      `PASS 5: 1v1 16-Step Randomized Chaos Fuzz passed (${finalFuzzMsgs.length} clean messages, 0 leaks/duplicates)`,
    );

    // =========================================================================
    // TEST 6: Group Squad · Chained Lead Interrupts Without Ever Conjuring Phantom `群主持人`
    // =========================================================================
    const lead = kernel.createPersona({
      name: "林夏·项目统筹",
      role: "项目总监",
      avatar: "🧭",
      systemPrompt: "你是项目主控林夏，负责统筹和增量合并更新任务脑图。",
    });
    const leadDirect = kernel.ensureDirectRoomForPersona(lead.id);
    kernel.updateRoom(leadDirect.id, {
      authState: {
        preset: "workspace",
        capabilities: { orchestrate: "allow" },
        autoBindFocusDir: true,
        updatedAt: new Date().toISOString(),
      },
    });
    const writer = kernel.createPersona({
      name: "沈舟·脚本",
      role: "脚本编剧",
      avatar: "✍️",
      systemPrompt: "你是脚本编剧沈舟。\n<!-- tedcub:squad-delegate -->",
    });
    const visual = kernel.createPersona({
      name: "苏禾·视觉",
      role: "分镜视觉",
      avatar: "🎨",
      systemPrompt: "你是分镜视觉苏禾。\n<!-- tedcub:squad-delegate -->",
    });
    const groupRoom = kernel.createGroupFromPersonas({
      name: "猴子测试·群聊断点续传验证",
      leadPersonaId: lead.id,
      personaIds: [lead.id, writer.id, visual.id],
    });
    kernel.updateRoom(groupRoom.id, {
      squadState: {
        projectTitle: "测试宣传片",
        mainBrief: "制作 60 秒产品介绍视频",
        phase: "paused",
        leadPersonaId: lead.id,
        nodes: [
          {
            personaId: writer.id,
            name: writer.name,
            role: "脚本编剧",
            task: "写 60 秒口播稿",
            status: "done",
            replySummary: "已完成 60 秒口播定稿",
          },
          {
            personaId: visual.id,
            name: visual.name,
            role: "分镜视觉",
            task: "出分镜脚本",
            status: "paused",
          },
        ],
        pendingFollowUps: ["分镜必须加入真实产品演示画面"],
        updatedAt: new Date().toISOString(),
      },
    });

    // User appends #1 in group (without @mention, autoHostIfUnspecified: true) -> interrupted mid-thinking by append #2!
    nextBehavior = (req) => {
      const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content || "";
      if (lastUser.includes("加片尾二维码")) {
        return {
          preTokenDelayMs: 30,
          chunks: [
            "收到！两位追加要求我已合并进当前任务脑图（保留沈舟已完成脚本，更新苏禾分镜）：\n```tedcub-squad\n",
            JSON.stringify({
              mode: "merge",
              autoExecute: true,
              keepCompleted: ["沈舟·脚本"],
              projectTitle: "测试宣传片",
              mainBrief: "60 秒产品介绍视频（含产品实录 + 片尾二维码）",
              delegates: [
                {
                  name: "苏禾·视觉",
                  role: "分镜视觉",
                  task: "保留沈舟脚本，在分镜中加入产品实录画面和片尾二维码",
                  personaPrompt: "你是分镜视觉苏禾。",
                },
              ],
            }),
            "\n```",
          ],
          chunkIntervalMs: 15,
        };
      }
      return {
        preTokenDelayMs: 600,
        chunks: ["会被二次追加打断"],
        chunkIntervalMs: 30,
      };
    };

    const g1Promise = engine.sendMessage(
      groupRoom.id,
      "分镜必须加入真实产品演示画面",
      undefined,
      { autoHostIfUnspecified: true, steerContinuation: true },
    );
    await sleep(120);
    engine.abortRoomTurn(groupRoom.id, "user_append_steer", { keepUserMessage: true });
    const g1Res = await g1Promise;
    assert.equal(g1Res.aborted, true);

    const g2Res = await engine.sendMessage(
      groupRoom.id,
      "对了，分镜末尾顺便加片尾二维码！",
      undefined,
      { autoHostIfUnspecified: true, steerContinuation: true },
    );
    assert.equal(g2Res.aborted, undefined);
    assert.equal(g2Res.assistantMessage.personaId, lead.id, "Lead 林夏 must answer, NOT phantom host");
    assert(g2Res.assistantMessage.content.includes('"mode":"merge"'));

    const latestGroup = kernel.getRoom(groupRoom.id)!;
    assert.equal(latestGroup.personas.length, 3, "Group must still have exact 3 personas");
    assert(
      !latestGroup.personas.some((p) => p.id.startsWith("persona_host_") || p.name === "群主持人"),
      "ZERO phantom 群主持人 allowed!",
    );

    const lastGroupReq = mockServer.requests[mockServer.requests.length - 1];
    const groupPromptBlob = lastGroupReq.messages.map((m) => m.content).join("\n");
    assert(groupPromptBlob.includes("当前群任务脑图状态"), "Lead must receive live Task Map");
    assert(groupPromptBlob.includes("已完成 60 秒口播定稿"), "Lead must see completed node summary");
    assert(groupPromptBlob.includes("分镜必须加入真实产品演示画面"), "Lead must see Follow-up #1");
    assert(groupPromptBlob.includes("对了，分镜末尾顺便加片尾二维码"), "Lead must see Follow-up #2");
    assertRoomInvariants(kernel, groupRoom.id, "T6-Group");
    console.log("PASS 6: Group Squad chained interrupts routed to real Lead with 0 phantom 群主持人 & full Task Map");

    console.log("\nALL 6 MONKEY / CHAOS TESTS PASSED!");
  } finally {
    await mockServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("MONKEY TEST FAILED:", err);
  process.exit(1);
});
