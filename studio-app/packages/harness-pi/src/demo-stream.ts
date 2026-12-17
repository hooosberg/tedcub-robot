import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type Model,
  type ToolResultMessage,
} from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import { inferSubstantivePersonaMeta, type WorkingContext } from "@chat-sop/sop-kernel";

function makeBaseAssistant(model: Model<any>): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 120,
      output: 80,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 200,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

/**
 * Offline Demo StreamFn that runs inside the REAL `pi-agent-core` Agent loop.
 * It exercises real tool calls, `beforeToolCall` SOP guards, and cross-segment
 * history lookup even when no external LLM API key is configured.
 */
export function createDemoStreamFn(workingContext: WorkingContext): StreamFn {
  return (model: Model<any>, context: Context, options?: { signal?: AbortSignal }) => {
    const stream = createAssistantMessageEventStream();

    queueMicrotask(() => {
      const lastMsg = context.messages[context.messages.length - 1];
      const msg = makeBaseAssistant(model);

      if (options?.signal?.aborted) {
        msg.stopReason = "aborted";
        msg.errorMessage = "Aborted";
        stream.push({ type: "error", reason: "aborted", error: msg });
        stream.end(msg);
        return;
      }

      // Step 2 after a tool call has already executed
      if (lastMsg && lastMsg.role === "toolResult") {
        const tr = lastMsg as ToolResultMessage;
        const resultText = tr.content
          .map((c) => (c.type === "text" ? c.text : ""))
          .join("\n")
          .trim();

        const prevUserMsg = [...context.messages]
          .reverse()
          .find((m) => m.role === "user");
        const prevUserText =
          prevUserMsg && typeof prevUserMsg.content === "string"
            ? prevUserMsg.content
            : prevUserMsg && Array.isArray(prevUserMsg.content)
              ? prevUserMsg.content
                  .map((c) => (c.type === "text" ? c.text : ""))
                  .join("")
              : "";
        const simulateEmptyAfterAsk =
          tr.toolName === "ask_user_question" && /测试空正文提问/.test(prevUserText);

        const reply = tr.isError
          ? `🛡️ **L2 SOP 原生门禁已当场拦截工具调用**（零 MCP 损耗，进程内 \`beforeToolCall\` 生效）：\n\n> ${resultText}\n\n已安全阻止该外部动作，不会触碰 \`[x]\` 硬抑制红线。`
          : simulateEmptyAfterAsk
            ? ""
            : tr.toolName === "ask_user_question"
              ? "推进前请先在输入框上方的交互面板点选你的偏好（也支持自定义填写或直接在聊天框回复），确认后我立刻按你的方案开工。"
              : `🔍 **进程内直调工具 \`${tr.toolName}\` 完成**（当前段 \`${workingContext.segmentId}\`）：\n\n${resultText}\n\n你可以看到：即使历史已跨段归档，我们无需压缩上下文，也能随时像微信“查聊天记录”一样无损翻出原话。`;

        msg.content = reply ? [{ type: "text", text: reply }] : [];
        msg.stopReason = "stop";
        stream.push({ type: "start", partial: msg });
        if (reply) {
          stream.push({ type: "text_start", contentIndex: 0, partial: msg });
          stream.push({ type: "text_delta", contentIndex: 0, delta: reply, partial: msg });
          stream.push({ type: "text_end", contentIndex: 0, content: reply, partial: msg });
        }
        stream.push({ type: "done", reason: "stop", message: msg });
        stream.end(msg);
        return;
      }

      // Extract user text
      const userText =
        lastMsg && lastMsg.role === "user"
          ? typeof lastMsg.content === "string"
            ? lastMsg.content
            : lastMsg.content
                .map((c) => (c.type === "text" ? c.text : ""))
                .join("")
          : "";

      // Demo trigger 1: test SOP hard-inhibit Tool-Guard
      if (/legacy-spam-channel|测试拦截|硬抑制|风控测试/i.test(userText)) {
        const blockedTarget = workingContext.hardInhibitedTargets[0] || "legacy-spam-channel";
        const call = {
          type: "toolCall" as const,
          id: `call_guard_${Date.now()}`,
          name: "run_channel_action",
          arguments: {
            target: blockedTarget,
            action: "尝试向受抑渠道发送消息",
          },
        };
        msg.content = [call];
        msg.stopReason = "toolUse";
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: msg });
        stream.push({ type: "done", reason: "toolUse", message: msg });
        stream.end(msg);
        return;
      }

      // Demo trigger 1.5: test interactive multi-step choice + multi-select + Yes/No confirmation drawer
      if (/测试选择题|测试交互确认|测试确认|只测确认|是否确认测试|ask_question|计划确认|测试空正文提问/i.test(userText)) {
        const isConfirmOnly = /是否确认|只测确认/.test(userText);
        const call = {
          type: "toolCall" as const,
          id: `call_ask_${Date.now()}`,
          name: "ask_user_question",
          arguments: isConfirmOnly
            ? {
                title: "执行前确认",
                questions: [
                  {
                    header: "确认执行",
                    question: "是否确认按当前极简方案直接修改本地文件？",
                    kind: "confirm",
                    options: [
                      { label: "是，立即按方案执行", recommended: true, confirmValue: "yes" },
                      { label: "否，先停下来调整方案", confirmValue: "no" },
                    ],
                  },
                ],
              }
            : {
                title: "开工前先确认 3 个关键选择",
                questions: [
                  {
                    header: "产品形态",
                    question: "这个新模块优先采用哪种交互承载方式？",
                    options: [
                      "(Recommended) 输入框上方无缝滑出抽屉（与步骤条统一视觉）",
                      "独立居中模态弹窗（强制打断确认）",
                      "嵌入聊天消息气泡内的卡片",
                      "右侧预览栏内的表单面板",
                    ],
                  },
                  {
                    header: "附加能力",
                    question: "交互面板需要同时启用哪些增强能力？（可多选）",
                    is_multi_select: true,
                    options: [
                      "(Recommended) 末尾自定义补充输入框",
                      "支持直接在聊天框自由输入并自动收起",
                      "多题顶部步骤胶囊跳转修改",
                    ],
                  },
                  {
                    header: "执行确认",
                    question: "方案确定后，是否立即自动跑完类型检查与本地打包验证？",
                    kind: "confirm",
                    options: [
                      { label: "是，确认并自动验收", recommended: true, confirmValue: "yes" },
                      { label: "否，我先看代码再决定", confirmValue: "no" },
                    ],
                  },
                ],
              },
        };
        msg.content = [call];
        msg.stopReason = "toolUse";
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: msg });
        stream.push({ type: "done", reason: "toolUse", message: msg });
        stream.end(msg);
        return;
      }

      // Demo trigger 2: test cross-segment lossless chat history search
      const searchMatch = userText.match(/(?:查一下|查找|翻查|搜索|历史)[：:\s]*(.+)/);
      if (searchMatch?.[1]) {
        const query = searchMatch[1].replace(/[吗？?。！!]/g, "").trim().slice(0, 24);
        const call = {
          type: "toolCall" as const,
          id: `call_search_${Date.now()}`,
          name: "tedcub_search_chat_history",
          arguments: { query: query || "SOP", limit: 6 },
        };
        msg.content = [call];
        msg.stopReason = "toolUse";
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: msg });
        stream.push({ type: "done", reason: "toolUse", message: msg });
        stream.end(msg);
        return;
      }

      // Group Parallel Review mode (📢 群会审)
      const { room, persona, segmentId, windowMessages, hardInhibitedTargets } = workingContext;
      if ((context.systemPrompt || "").includes("浅层分线协作班子拆解协议")) {
        const squadProposal = {
          projectTitle: `${room.name} · 多工种分线协作`,
          mainBrief: `围绕「${userText.replace(/\[规划分线班子\]/g, "").trim().slice(0, 56) || room.runState.goal || "核心任务"}」统一标准与交付节奏，各分线独立产出专项结论后汇总回主线拍板。`,
          delegates: [
            {
              name: "沈牧野 · 剪辑与结构师",
              role: "主结构裁剪与节奏编排",
              bio: "专注镜头/段落主干结构裁剪、节奏卡点与冗余剔除",
              task: "梳理粗剪段落切分标准与三段式核心节奏清单，输出可执行裁剪方案",
            },
            {
              name: "苏清和 · 声音与混音师",
              role: "对白降噪与声场平衡",
              bio: "专注人声底噪清理、响度一致性与环境音效衔接",
              task: "制定人声对白清晰度标准、降噪参数边界与背景音压限规则",
            },
            {
              name: "林知微 · 字幕编导",
              role: "台词精校与双语字幕轴",
              bio: "专注语音识别纠错、断句呼吸感与字幕视觉规范",
              task: "给出 ASR 识别纠错检查表、单行字数上限与时间轴对齐 SOP",
            },
          ],
        };
        const squadReply = [
          `好，作为当前主控搭档（**${persona.name}**），我不建议所有角色混在一个窗口自由闲聊，那样容易跑偏失控。`,
          "我已经把这项工作拆成 **3 条互不干扰的专业分线**，并提炼好了共享主线简报。你在下方卡片点击确认后，系统会自动拉好分线搭档、逐个派发小任务并把结论汇总回我们这条主线：",
          "",
          "```tedcub-squad",
          JSON.stringify(squadProposal, null, 2),
          "```",
        ].join("\n");

        msg.content = [{ type: "text", text: squadReply }];
        msg.stopReason = "stop";
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "text_start", contentIndex: 0, partial: msg });
        stream.push({ type: "text_delta", contentIndex: 0, delta: squadReply, partial: msg });
        stream.push({ type: "text_end", contentIndex: 0, content: squadReply, partial: msg });
        stream.push({ type: "done", reason: "stop", message: msg });
        stream.end(msg);
        return;
      }
      if (workingContext.systemPrompt.includes("群会审模式")) {
        const reviewReply = [
          `### ${persona.name} · 独立评审意见`,
          `- **视角定位**：${persona.role}`,
          `- **核心判断**：针对议题「${userText.slice(0, 60)}${userText.length > 60 ? "…" : ""}」，当前方案主方向可行，但需优先收口边界条件与回滚预案。`,
          `- **风险与盲区**：注意核查硬抑制红线（\`${hardInhibitedTargets.slice(0, 3).join(", ") || "无"}\`），避免在未验证前提下直接上线或扩大范围。`,
          `- **可执行建议**：先列出 3 项最小验收标准，并在本角色单聊中细化落地细节。`,
        ].join("\n");

        msg.content = [{ type: "text", text: reviewReply }];
        msg.stopReason = "stop";
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "text_start", contentIndex: 0, partial: msg });
        stream.push({ type: "text_delta", contentIndex: 0, delta: reviewReply, partial: msg });
        stream.push({ type: "text_end", contentIndex: 0, content: reviewReply, partial: msg });
        stream.push({ type: "done", reason: "stop", message: msg });
        stream.end(msg);
        return;
      }

      // Normal conversational demo reply showing live SOP kernel awareness
      let reply = [
        `收到！我是 **${persona.name}**（当前处于虚拟会话「${room.name}」的 \`${segmentId}\`，无需绑定任何物理文件夹）。`,
        "",
        `你刚才说：「${userText.slice(0, 120)}${userText.length > 120 ? "..." : ""}」`,
        "",
        "**当前 L2 SOP 内核已直接从内存注入的实时状态：**",
        `- 外置 SOP 节点：\`${room.runState.currentStep}\`（最近决策：${room.runState.lastDecision || "暂无"}）`,
        `- 滑窗承载原话：最近 **${windowMessages.length}** 条（不经有损压缩）；累计逻辑资产 **${room.assets.length}** 项`,
        `- 硬抑制防线：已布控 \`${hardInhibitedTargets.join(", ") || "无"}\``,
        "",
        "💡 *当前为离线 Demo 模式（已跑通真实 `pi-agent-core` 主循环）。你可以试试发「`测试拦截`」、「`查一下 SOP`」、「`决定：界面走极简 Telegram 风格`」，或在左下角切换真模型！*",
      ].join("\n");

      // Emit real hidden `<persona_init>` tag when persona emergence is requested, exercising the streaming stripper end-to-end
      if (workingContext.personaNeedsInit) {
        const inferred = inferSubstantivePersonaMeta(userText, 1);
        reply += `\n<persona_init>${JSON.stringify({
          name: inferred.name,
          role: inferred.role,
          bio: inferred.bio,
          avatar: inferred.avatar,
        })}</persona_init>`;
      }

      msg.content = [{ type: "text", text: reply }];
      msg.stopReason = "stop";
      stream.push({ type: "start", partial: msg });
      stream.push({ type: "text_start", contentIndex: 0, partial: msg });
      stream.push({ type: "text_delta", contentIndex: 0, delta: reply, partial: msg });
      stream.push({ type: "text_end", contentIndex: 0, content: reply, partial: msg });
      stream.push({ type: "done", reason: "stop", message: msg });
      stream.end(msg);
    });

    return stream;
  };
}
