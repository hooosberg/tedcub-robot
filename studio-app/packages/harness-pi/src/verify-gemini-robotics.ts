import assert from "node:assert/strict";
import type { Context, Model, Tool } from "@mariozechner/pi-ai";
import {
  buildGeminiFunctionDeclarations,
  buildGeminiThinkingConfig,
  convertContextToGeminiContents,
  createEmptyGeminiTurnTelemetry,
  createGeminiRoboticsStreamFn,
  DEFAULT_GEMINI_API_BASE,
  DEFAULT_GEMINI_ROBOTICS_MODEL,
  GeminiContextCacheManager,
  ground2DPointsToAnchors,
  parseGemini2DPoints,
  resolveGeminiApiKey,
  sanitizeGeminiSchema,
  selectDynamicThinkingLevel,
} from "./gemini-robotics.js";

function makeModel(id = DEFAULT_GEMINI_ROBOTICS_MODEL): Model<any> {
  return {
    id,
    name: id,
    api: "google-generative-ai",
    provider: "google",
    baseUrl: DEFAULT_GEMINI_API_BASE,
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1_000_000,
    maxTokens: 4096,
  };
}

function makeSseResponse(chunks: unknown[], status = 200): Response {
  const payload = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("");
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

async function runTests(): Promise<void> {
  // 1. Key resolution (strictly runtime config or env, never hardcoded)
  {
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevGoogle = process.env.GOOGLE_API_KEY;
    const prevGenAi = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    try {
      delete process.env.GEMINI_API_KEY;
      delete process.env.GOOGLE_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      assert.equal(resolveGeminiApiKey(""), "");
      assert.equal(resolveGeminiApiKey("  explicit-key  "), "explicit-key");
      process.env.GEMINI_API_KEY = "env-gemini-key";
      assert.equal(resolveGeminiApiKey(""), "env-gemini-key");
      assert.equal(resolveGeminiApiKey("override-key"), "override-key");
    } finally {
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
      if (prevGoogle === undefined) delete process.env.GOOGLE_API_KEY;
      else process.env.GOOGLE_API_KEY = prevGoogle;
      if (prevGenAi === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      else process.env.GOOGLE_GENERATIVE_AI_API_KEY = prevGenAi;
    }
  }

  // 2. 2D Spatial Pointing parser & visual anchor grounding ([y, x] 0..1000 -> normUv -> pixelUv)
  {
    const text = [
      "检测到红杯与目标托盘位置如下：",
      "```json",
      JSON.stringify([
        { point: [500, 250], label: "red mug" },
        { point: [750, 800], label: "goal tray" },
      ]),
      "```",
    ].join("\n");
    const points = parseGemini2DPoints(text, 640, 480);
    assert.equal(points.length, 2);
    assert.deepEqual(points[0].pointYx, [500, 250]);
    assert.deepEqual(points[0].normUv, [0.25, 0.5]);
    assert.deepEqual(points[0].pixelUv, [160, 240]);

    const anchors = [
      {
        anchor_id: "A1",
        label: "red_mug",
        ref_hint: "red_mug",
        gemini_point_yx: [510, 255] as [number, number],
        est_world_xy: [0.42, -0.18] as [number, number],
        est_world_z: 0.78,
      },
      {
        anchor_id: "A2",
        label: "goal_tray",
        ref_hint: "goal_tray",
        norm_uv: [0.81, 0.74] as [number, number],
        est_world_xy: [1.35, 0.92] as [number, number],
        est_world_z: 0.76,
      },
    ];
    const grounded = ground2DPointsToAnchors(points, anchors, 0.12);
    assert.equal(grounded[0].matched, true);
    assert.equal(grounded[0].anchorId, "A1");
    assert.equal(grounded[0].refHint, "red_mug");
    assert.equal(grounded[1].matched, true);
    assert.equal(grounded[1].anchorId, "A2");

    // Out-of-range point must not falsely match
    const farPoint = parseGemini2DPoints('[{"point": [50, 50], "label": "ceiling"}]');
    const farGrounded = ground2DPointsToAnchors(farPoint, anchors, 0.12);
    assert.equal(farGrounded[0].matched, false);
    assert.equal(farGrounded[0].anchorId, null);
  }

  // 3. Dynamic tiered thinking_level selection & mutually exclusive thinkingConfig
  {
    const baseCtx: Context = {
      systemPrompt: "sys",
      messages: [{ role: "user", content: "把红杯放到餐桌托盘里", timestamp: Date.now() }],
      tools: [],
    };
    assert.equal(selectDynamicThinkingLevel(baseCtx, 0).level, "high");

    // First visual observation -> high
    const firstObserveCtx: Context = {
      ...baseCtx,
      messages: [
        ...baseCtx.messages,
        {
          role: "toolResult",
          toolCallId: "tc1",
          toolName: "tedcub_robot_observe",
          content: [
            { type: "text", text: '{"ok":true,"observation_id":"obs_1"}' },
            { type: "image", mimeType: "image/png", data: "AAAA" },
          ],
          isError: false,
          timestamp: Date.now(),
        },
      ],
    };
    assert.equal(selectDynamicThinkingLevel(firstObserveCtx, 1).level, "high");

    // Second visual observation -> medium
    const secondObserveCtx: Context = {
      ...firstObserveCtx,
      messages: [
        ...firstObserveCtx.messages,
        {
          role: "toolResult",
          toolCallId: "tc2",
          toolName: "tedcub_robot_observe",
          content: [{ type: "text", text: '{"ok":true,"observation_id":"obs_2"}' }],
          isError: false,
          timestamp: Date.now(),
        },
      ],
    };
    assert.equal(selectDynamicThinkingLevel(secondObserveCtx, 2).level, "medium");

    // Routine cerebellum act ok -> low
    const routineActCtx: Context = {
      ...baseCtx,
      messages: [
        ...baseCtx.messages,
        {
          role: "toolResult",
          toolCallId: "tc3",
          toolName: "tedcub_robot_act",
          content: [{ type: "text", text: '{"ok":true,"skill":"skill_navigate_to"}' }],
          isError: false,
          timestamp: Date.now(),
        },
      ],
    };
    assert.equal(selectDynamicThinkingLevel(routineActCtx, 3).level, "low");

    // Payload drop / collision -> high recovery
    const errorRecoveryCtx: Context = {
      ...baseCtx,
      messages: [
        ...baseCtx.messages,
        {
          role: "toolResult",
          toolCallId: "tc4",
          toolName: "tedcub_robot_act",
          content: [{ type: "text", text: '{"ok":false,"error_code":"payload_dropped"}' }],
          isError: false,
          timestamp: Date.now(),
        },
      ],
    };
    assert.equal(selectDynamicThinkingLevel(errorRecoveryCtx, 4).level, "high");

    // Verify passed -> minimal
    const verifyPassedCtx: Context = {
      ...baseCtx,
      messages: [
        ...baseCtx.messages,
        {
          role: "toolResult",
          toolCallId: "tc5",
          toolName: "tedcub_robot_act",
          content: [{ type: "text", text: '{"ok":true,"passed":true}' }],
          isError: false,
          timestamp: Date.now(),
        },
      ],
    };
    assert.equal(selectDynamicThinkingLevel(verifyPassedCtx, 5).level, "minimal");

    // ThinkingConfig mutual exclusion check
    const er2Cfg = buildGeminiThinkingConfig("gemini-robotics-er-2-preview", "high");
    assert.equal(er2Cfg.thinkingLevel, "high");
    assert.equal("thinkingBudget" in er2Cfg, false);

    const legacyCfg = buildGeminiThinkingConfig("gemini-robotics-er-1.5-preview", "minimal");
    assert.equal(legacyCfg.thinkingBudget, 0);
    assert.equal("thinkingLevel" in legacyCfg, false);
    assert.equal("includeThoughts" in legacyCfg, false);
  }

  // 4. JSON Schema sanitization for Gemini v1beta
  {
    const tools: Tool[] = [
      {
        name: "tedcub_robot_act",
        description: "Execute a robot skill",
        parameters: {
          type: "object",
          additionalProperties: false,
          properties: {
            skill: {
              anyOf: [{ type: "string", enum: ["skill_navigate_to", "skill_verify_task"] }, { type: "null" }],
              description: "Skill name",
            },
            target_xy: {
              type: "array",
              items: { type: "number" },
            },
          },
          required: ["skill", "non_existent_key"],
        } as any,
      },
    ];
    const decls = buildGeminiFunctionDeclarations(tools);
    assert.equal(decls.length, 1);
    const params = decls[0].parameters as Record<string, any>;
    assert.equal(params.type, "OBJECT");
    assert.equal("additionalProperties" in params, false);
    assert.deepEqual(params.required, ["skill"]);
    assert.equal(params.properties.skill.type, "STRING");
    assert.deepEqual(params.properties.skill.enum, ["skill_navigate_to", "skill_verify_task"]);
    assert.equal(params.properties.target_xy.items.type, "NUMBER");
    assert.equal(sanitizeGeminiSchema(null).type, "OBJECT");
  }

  // 5. Context Caching manager: hit reuse + graceful disable on unsupported 400
  {
    let createCalls = 0;
    const cacheMgr = new GeminiContextCacheManager();
    const okFetch = (async () => {
      createCalls += 1;
      return new Response(
        JSON.stringify({ name: "cachedContents/abc123", expireTime: new Date(Date.now() + 600_000).toISOString() }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const commonOpts = {
      baseUrl: DEFAULT_GEMINI_API_BASE,
      apiKey: "test-key",
      modelId: DEFAULT_GEMINI_ROBOTICS_MODEL,
      systemPrompt: "X".repeat(200),
      functionDeclarations: [],
      minChars: 100,
      ttlSeconds: 600,
      fetchImpl: okFetch,
    };
    const first = await cacheMgr.maybeGetOrCreate(commonOpts);
    const second = await cacheMgr.maybeGetOrCreate(commonOpts);
    assert.equal(first, "cachedContents/abc123");
    assert.equal(second, "cachedContents/abc123");
    assert.equal(createCalls, 1, "Identical prefix must hit in-memory cache without re-POSTing");

    // Different prefix invalidates & creates new entry
    const third = await cacheMgr.maybeGetOrCreate({ ...commonOpts, systemPrompt: "Y".repeat(200) });
    assert.equal(third, "cachedContents/abc123");
    assert.equal(createCalls, 2);

    // Unsupported explicit cache -> gracefully disabled without throwing
    const failMgr = new GeminiContextCacheManager();
    let failCalls = 0;
    const failFetch = (async () => {
      failCalls += 1;
      return new Response("too small for cache", { status: 400 });
    }) as unknown as typeof fetch;
    const f1 = await failMgr.maybeGetOrCreate({ ...commonOpts, fetchImpl: failFetch });
    const f2 = await failMgr.maybeGetOrCreate({ ...commonOpts, fetchImpl: failFetch });
    assert.equal(f1, undefined);
    assert.equal(f2, undefined);
    assert.equal(failCalls, 1, "Model should be marked disabled for explicit cache after 400");
  }

  // 6. Full end-to-end Mock SSE stream: tool call + thoughtSignature + multimodal + usage + 2D points + key redaction
  {
    const capturedBodies: Array<Record<string, any>> = [];
    const capturedUrls: string[] = [];
    let callIdx = 0;

    const mockFetch = (async (url: string | URL, init?: RequestInit) => {
      capturedUrls.push(String(url));
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      capturedBodies.push(body);
      callIdx += 1;

      if (callIdx === 1) {
        // Step 0: returns thought + functionCall with thoughtSignature + 2D pointing JSON in text
        return makeSseResponse([
          {
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [
                    { text: "先俯瞰观察房间与红杯位置", thought: true },
                    { text: '定位候选点：[{"point": [420, 510], "label": "red_mug"}]' },
                    {
                      functionCall: {
                        id: "fc_obs_1",
                        name: "tedcub_robot_observe",
                        args: { view: "ego" },
                      },
                      thoughtSignature: "sig_step_0_xyz",
                    },
                  ],
                },
                finishReason: "STOP",
              },
            ],
            usageMetadata: {
              promptTokenCount: 12000,
              cachedContentTokenCount: 9500,
              candidatesTokenCount: 80,
              thoughtsTokenCount: 150,
              totalTokenCount: 12230,
            },
          },
        ]);
      }

      // Step 1: returns final text after receiving multimodal toolResult
      return makeSseResponse([
        {
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ text: "已完成红杯定位并确认安全。" }],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 13500,
            cachedContentTokenCount: 11800,
            candidatesTokenCount: 40,
            thoughtsTokenCount: 30,
            totalTokenCount: 13570,
          },
        },
      ]);
    }) as unknown as typeof fetch;

    const telemetry = createEmptyGeminiTurnTelemetry();
    const streamFn = createGeminiRoboticsStreamFn({
      apiKey: "AIzaSyFakeTestKeyForUnitTest1234567890",
      baseUrl: DEFAULT_GEMINI_API_BASE,
      thinkingMode: "auto",
      explicitCache: false,
      telemetry,
      fetchImpl: mockFetch,
    });

    const tools: Tool[] = [
      {
        name: "tedcub_robot_observe",
        description: "Observe ego camera",
        parameters: {
          type: "object",
          properties: { view: { type: "string" } },
        } as any,
      },
    ];

    const ctxStep0: Context = {
      systemPrompt: "你是具身机器人专家。",
      messages: [{ role: "user", content: "把红杯放到餐桌托盘里", timestamp: Date.now() }],
      tools,
    };

    const s0 = await streamFn(makeModel(), ctxStep0, {});
    const msg0 = await s0.result();
    assert.equal(msg0.stopReason, "toolUse");
    assert.equal(msg0.usage.cacheRead, 9500);
    assert.equal(msg0.usage.input, 2500);
    assert.equal(msg0.usage.output, 230);
    assert.equal(telemetry.thinkingLevels.high, 1);
    assert.equal(telemetry.spatialPointsCount, 1);
    assert.equal(capturedBodies[0].generationConfig.thinkingConfig.thinkingLevel, "high");
    assert.equal(capturedUrls[0].includes("streamGenerateContent?alt=sse"), true);

    // Step 1: feed assistant message + multimodal toolResult back; verify thoughtSignature preserved!
    const ctxStep1: Context = {
      ...ctxStep0,
      messages: [
        ...ctxStep0.messages,
        msg0,
        {
          role: "toolResult",
          toolCallId: "fc_obs_1",
          toolName: "tedcub_robot_observe",
          content: [
            { type: "text", text: '{"ok":true,"observation_id":"obs_1","passed":true}' },
            { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
          ],
          isError: false,
          timestamp: Date.now(),
        },
      ],
    };

    const s1 = await streamFn(makeModel(), ctxStep1, {});
    const msg1 = await s1.result();
    assert.equal(msg1.stopReason, "stop");
    assert.equal(telemetry.totalCacheReadTokens, 9500 + 11800);
    assert.equal(telemetry.thoughtsTokens, 150 + 30);

    // Verify step 1 request body preserved exact thoughtSignature & inlineData image
    const modelTurn = capturedBodies[1].contents.find((c: any) => c.role === "model");
    const fcPart = modelTurn.parts.find((p: any) => p.functionCall);
    assert.equal(fcPart.thoughtSignature, "sig_step_0_xyz");
    const lastUserTurn = capturedBodies[1].contents[capturedBodies[1].contents.length - 1];
    assert.equal(lastUserTurn.parts.some((p: any) => p.functionResponse?.name === "tedcub_robot_observe"), true);
    assert.equal(lastUserTurn.parts.some((p: any) => p.inlineData?.mimeType === "image/png"), true);

    // Verify context converter fallback sentinel when signature map is empty
    const convertedNoSig = convertContextToGeminiContents(ctxStep1, new Map());
    const fcNoSig = convertedNoSig.find((c) => c.role === "model")?.parts.find((p) => p.functionCall);
    assert.equal(fcNoSig?.thoughtSignature, "skip_thought_signature_validator");

    // Verify API key redaction in HTTP error messages
    const errStreamFn = createGeminiRoboticsStreamFn({
      apiKey: "AIzaSySecretKeyNeverLeak9876543210",
      fetchImpl: (async () => {
        throw new Error("Failed request with AIzaSySecretKeyNeverLeak9876543210");
      }) as unknown as typeof fetch,
    });
    const errStream = await errStreamFn(makeModel(), ctxStep0, {});
    const errMsg = await errStream.result();
    assert.equal(errMsg.stopReason, "error");
    assert.equal(errMsg.errorMessage?.includes("AIzaSySecretKey"), false);
    assert.equal(errMsg.errorMessage?.includes("[REDACTED]"), true);
  }

  // 7) Two-tier explicit Context Caching (system+tools on step 0, system+tools+SOP user0 on step 1+)
  {
    const cacheCalls: any[] = [];
    const genCalls: any[] = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body || "{}"));
      if (url.includes("/cachedContents")) {
        cacheCalls.push(parsedBody);
        const id = `cachedContents/mock_tier_${cacheCalls.length}`;
        return new Response(JSON.stringify({ name: id }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      genCalls.push(parsedBody);
      const sse =
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "Cached ok." }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 5200,
            cachedContentTokenCount: 4800,
            candidatesTokenCount: 12,
            totalTokenCount: 5212,
          },
        })}\n\n`;
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as unknown as typeof fetch;

    const telemetry = createEmptyGeminiTurnTelemetry();
    const streamFn = createGeminiRoboticsStreamFn({
      apiKey: "AIzaSyMockKeyCacheTest1234567890",
      explicitCache: true,
      explicitCacheMinChars: 50,
      telemetry,
      fetchImpl: mockFetch,
    });
    const tools: Tool[] = [
      {
        name: "tedcub_robot_act",
        description: "Act on robot",
        parameters: { type: "object", properties: { tool: { type: "string" } } } as any,
      },
    ];
    const sopUserMsg = { role: "user" as const, content: "=== Warm SOP === torso_lift=0.45 " + "x".repeat(80), timestamp: Date.now() };
    // Step 0: only user0 -> caches system + tools + toolConfig, sends full contents[0]
    const s0 = await streamFn(makeModel(), { systemPrompt: "Robot sys " + "s".repeat(80), messages: [sopUserMsg], tools }, {});
    const m0 = await s0.result();
    assert.equal(cacheCalls.length, 1);
    assert.equal(Boolean(cacheCalls[0].toolConfig), true);
    assert.equal(cacheCalls[0].contents, undefined);
    assert.equal(genCalls[0].cachedContent, "cachedContents/mock_tier_1");
    assert.equal(genCalls[0].contents.length, 1);

    // Step 1+: user0 + assistant + toolResult -> caches system + tools + contents[0], sends contents.slice(1)
    const ctx1: Context = {
      systemPrompt: "Robot sys " + "s".repeat(80),
      messages: [
        sopUserMsg,
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "c1", name: "tedcub_robot_act", arguments: { tool: "robot_check" } }],
          api: "gemini-native",
          provider: "gemini-robotics",
          model: DEFAULT_GEMINI_ROBOTICS_MODEL,
          usage: m0.usage,
          stopReason: "toolUse",
          timestamp: Date.now(),
        },
        {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "tedcub_robot_act",
          content: [{ type: "text", text: '{"ok":true}' }],
          isError: false,
          timestamp: Date.now(),
        },
      ],
      tools,
    };
    const s1 = await streamFn(makeModel(), ctx1, {});
    await s1.result();
    assert.equal(cacheCalls.length, 2);
    assert.equal(cacheCalls[1].contents?.length, 1);
    assert.equal(genCalls[1].cachedContent, "cachedContents/mock_tier_2");
    assert.equal(genCalls[1].contents.length, 2);
    assert.equal(telemetry.explicitCacheName, "cachedContents/mock_tier_2");
  }

  // 8) Tier-3 rolling checkpoint explicit Context Caching on long multi-step turns
  {
    const cacheCalls: any[] = [];
    const genCalls: any[] = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body || "{}"));
      if (url.includes("/cachedContents")) {
        cacheCalls.push(parsedBody);
        const id = `cachedContents/mock_ckpt_${cacheCalls.length}`;
        return new Response(JSON.stringify({ name: id }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      genCalls.push(parsedBody);
      const sse =
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "Checkpoint cached ok." }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 9000,
            cachedContentTokenCount: 7800,
            candidatesTokenCount: 15,
            totalTokenCount: 9015,
          },
        })}\n\n`;
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as unknown as typeof fetch;

    const telemetry = createEmptyGeminiTurnTelemetry();
    const streamFn = createGeminiRoboticsStreamFn({
      apiKey: "AIzaSyMockKeyCkptTest1234567890",
      explicitCache: true,
      explicitCacheMinChars: 50,
      checkpointMinDeltaChars: 300,
      telemetry,
      fetchImpl: mockFetch,
    });
    const tools: Tool[] = [
      {
        name: "tedcub_robot_act",
        description: "Act on robot",
        parameters: { type: "object", properties: { tool: { type: "string" } } } as any,
      },
    ];
    const msgs: Context["messages"] = [
      { role: "user", content: "=== Warm SOP === " + "u".repeat(80), timestamp: Date.now() },
    ];
    for (let i = 0; i < 5; i += 1) {
      msgs.push({
        role: "assistant",
        content: [{ type: "toolCall", id: `c_${i}`, name: "tedcub_robot_act", arguments: { tool: "skill_navigate_to", step: i } }],
        api: "gemini-native",
        provider: "gemini-robotics",
        model: DEFAULT_GEMINI_ROBOTICS_MODEL,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "toolUse",
        timestamp: Date.now(),
      });
      msgs.push({
        role: "toolResult",
        toolCallId: `c_${i}`,
        toolName: "tedcub_robot_act",
        content: [{ type: "text", text: JSON.stringify({ ok: true, step: i, payload: "p".repeat(120) }) }],
        isError: false,
        timestamp: Date.now(),
      });
    }
    // 11 turns total -> Tier-3 checkpoint should freeze contents[0..8] (9 turns) and send only trailing 2 turns
    const s = await streamFn(makeModel(), { systemPrompt: "Robot sys " + "s".repeat(80), messages: msgs, tools }, {});
    await s.result();
    assert.equal(cacheCalls.length, 1);
    assert.equal(cacheCalls[0].contents?.length, 9);
    assert.equal(genCalls[0].cachedContent, "cachedContents/mock_ckpt_1");
    assert.equal(genCalls[0].contents.length, 2);

    // Next step with 2 more turns (still < +6 above checkpoint) must reuse the exact same checkpoint cache without re-creating
    msgs.push(
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c_5", name: "tedcub_robot_act", arguments: { tool: "skill_verify_task" } }],
        api: "gemini-native",
        provider: "gemini-robotics",
        model: DEFAULT_GEMINI_ROBOTICS_MODEL,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "toolUse",
        timestamp: Date.now(),
      },
      {
        role: "toolResult",
        toolCallId: "c_5",
        toolName: "tedcub_robot_act",
        content: [{ type: "text", text: '{"ok":true,"passed":true}' }],
        isError: false,
        timestamp: Date.now(),
      },
    );
    const sNext = await streamFn(makeModel(), { systemPrompt: "Robot sys " + "s".repeat(80), messages: msgs, tools }, {});
    await sNext.result();
    assert.equal(cacheCalls.length, 1, "Expected Tier-3 checkpoint to be reused without unnecessary cache recreation");
    assert.equal(genCalls[1].cachedContent, "cachedContents/mock_ckpt_1");
    assert.equal(genCalls[1].contents.length, 4);
  }

  // 9) Tier-3 rolling checkpoint MUST freeze stable prefixes containing earlier inlineData camera frames
  {
    const cacheCalls: any[] = [];
    const genCalls: any[] = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body || "{}"));
      if (url.includes("/cachedContents")) {
        cacheCalls.push(parsedBody);
        return new Response(JSON.stringify({ name: `cachedContents/mock_img_ckpt_${cacheCalls.length}` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      genCalls.push(parsedBody);
      const sse =
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "Multimodal checkpoint ok." }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 16000,
            cachedContentTokenCount: 14000,
            candidatesTokenCount: 12,
            totalTokenCount: 16012,
          },
        })}\n\n`;
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as unknown as typeof fetch;

    const streamFn = createGeminiRoboticsStreamFn({
      apiKey: "AIzaSyMockKeyImgCkpt1234567890",
      explicitCache: true,
      explicitCacheMinChars: 50,
      checkpointMinDeltaChars: 4500,
      fetchImpl: mockFetch,
    });
    const tools: Tool[] = [
      {
        name: "tedcub_robot_observe",
        description: "Observe robot",
        parameters: { type: "object", properties: { camera: { type: "string" } } } as any,
      },
    ];
    const msgs: Context["messages"] = [
      { role: "user", content: "=== Warm SOP === " + "u".repeat(80), timestamp: Date.now() },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "obs_0", name: "tedcub_robot_observe", arguments: { camera: "robot" } }],
        api: "gemini-native",
        provider: "gemini-robotics",
        model: DEFAULT_GEMINI_ROBOTICS_MODEL,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "toolUse",
        timestamp: Date.now(),
      },
      {
        role: "toolResult",
        toolCallId: "obs_0",
        toolName: "tedcub_robot_observe",
        content: [
          { type: "text", text: '{"ok":true,"observation_id":"id:1"}' },
          { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" },
        ],
        isError: false,
        timestamp: Date.now(),
      },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "act_1", name: "tedcub_robot_observe", arguments: { camera: "robot" } }],
        api: "gemini-native",
        provider: "gemini-robotics",
        model: DEFAULT_GEMINI_ROBOTICS_MODEL,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "toolUse",
        timestamp: Date.now(),
      },
      {
        role: "toolResult",
        toolCallId: "act_1",
        toolName: "tedcub_robot_observe",
        content: [{ type: "text", text: '{"ok":true,"observation_id":"id:2"}' }],
        isError: false,
        timestamp: Date.now(),
      },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "act_2", name: "tedcub_robot_observe", arguments: { camera: "robot" } }],
        api: "gemini-native",
        provider: "gemini-robotics",
        model: DEFAULT_GEMINI_ROBOTICS_MODEL,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "toolUse",
        timestamp: Date.now(),
      },
      {
        role: "toolResult",
        toolCallId: "act_2",
        toolName: "tedcub_robot_observe",
        content: [{ type: "text", text: '{"ok":true,"observation_id":"id:3"}' }],
        isError: false,
        timestamp: Date.now(),
      },
    ];
    // 7 turns with inline image at contents[2] -> must freeze contents[0..4] (5 turns, odd, ends on user) and send trailing 2 turns
    const s = await streamFn(makeModel(), { systemPrompt: "Robot sys " + "s".repeat(80), messages: msgs, tools }, {});
    await s.result();
    assert.equal(cacheCalls.length, 1);
    assert.equal(cacheCalls[0].contents?.length, 5);
    assert.equal(cacheCalls[0].contents[4].role, "user");
    assert.equal(genCalls[0].contents.length, 2);
    assert.equal(genCalls[0].contents[0].role, "model");

    // navigation_incomplete without drop should stay at `low` thinking level
    const navIncLevel = selectDynamicThinkingLevel(
      {
        systemPrompt: "sys",
        messages: [
          { role: "user", content: "go", timestamp: 1 },
          {
            role: "toolResult",
            toolCallId: "nav_1",
            toolName: "tedcub_robot_act",
            content: [{ type: "text", text: '{"ok":false,"error":"navigation_incomplete","error_domain":"bridge"}' }],
            isError: false,
            timestamp: 2,
          },
        ],
      },
      3,
    );
    assert.equal(navIncLevel.level, "low");
  }

  console.log("PASS verify-gemini-robotics (all 9 suites passed)");
}

runTests().catch((err) => {
  console.error("FAIL verify-gemini-robotics:", err);
  process.exit(1);
});
