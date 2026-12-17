import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPresetPolicy } from "@chat-sop/harness-auth";
import {
  ChatSopEngine,
  canRead,
  canWake,
  DEFAULT_DISPATCH_DAILY_BUDGET,
  grantRoomRead,
  handleTedcubMcpRequestAsync,
  hasDispatchDailyOverrideToday,
  isManagerPersona,
  READ_DENIED_HINT,
  squadDispatchContextPlugin,
  supervisorHandoffContextPlugin,
  tierOf,
  updateRoomAuthState,
  type WorkspaceHost,
} from "@chat-sop/harness-pi";
import { SopKernel, type Persona, type VirtualRoom } from "@chat-sop/sop-kernel";
import { ActiveTurnHub } from "./active-turns.js";
import { SchedulerRunner } from "./scheduler-runner.js";
import { SquadPipelineRunner } from "./squad-runner.js";
import { createWorkspaceHost } from "./workspace-host.js";

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

async function waitFor(fn: () => boolean, timeoutMs = 6000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("Timed out waiting for condition");
}

interface Ctx {
  kernel: SopKernel;
  engine: ChatSopEngine;
}

function makeKernel(dir: string): SopKernel {
  return new SopKernel({ dataDir: dir, rolloverSoftTokenLimit: 60000, rolloverWindowTurns: 6 });
}

function addDirect(kernel: SopKernel, name: string): { persona: Persona; room: VirtualRoom } {
  const persona = kernel.createPersona({ name, role: "测试", systemPrompt: "简洁。", profileInitialized: true });
  const room = kernel.createRoom({ kind: "direct", name, personas: [persona] });
  return { persona, room: kernel.getRoom(room.id)! };
}

function promote(ctx: Ctx, roomId: string, level: "allow" | "ask" | "deny" | null = "allow") {
  return updateRoomAuthState(ctx.kernel, ctx.engine.authManager, roomId, {
    capabilities: { orchestrate: level },
  });
}

async function mcpCall(
  kernel: SopKernel,
  name: string,
  args: Record<string, unknown>,
  roomId: string | undefined,
  host?: WorkspaceHost | null,
): Promise<{ isError: boolean; text: string; raw: any }> {
  const res = await handleTedcubMcpRequestAsync(
    kernel,
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    { defaultRoomId: roomId, workspaceHost: host ?? null },
  );
  const result = (res.body as any)?.result;
  if (!result) {
    return { isError: true, text: JSON.stringify((res.body as any)?.error || res.body), raw: res.body };
  }
  return { isError: Boolean(result.isError), text: String(result.content?.[0]?.text ?? ""), raw: result };
}

async function mcpTools(kernel: SopKernel, roomId: string | undefined, host?: WorkspaceHost | null): Promise<string[]> {
  const res = await handleTedcubMcpRequestAsync(
    kernel,
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { defaultRoomId: roomId, workspaceHost: host ?? null },
  );
  return ((res.body as any).result.tools as Array<{ name: string }>).map((t) => t.name);
}

function fakeHost(opts?: { budget?: number }): WorkspaceHost & {
  dispatched: Array<{ targetRoomId: string; text: string; meta: Record<string, unknown> }>;
  busy: Set<string>;
  settleLast: (ok?: boolean, preview?: string) => void;
  mutations: Array<{ roomId: string; kind: string }>;
  engineApproval?: ChatSopEngine;
} {
  const dispatched: Array<{ targetRoomId: string; text: string; meta: Record<string, unknown>; onSettled: any }> = [];
  const busy = new Set<string>();
  const mutations: Array<{ roomId: string; kind: string }> = [];
  const host: any = {
    dispatched,
    busy,
    mutations,
    dispatch(req: any) {
      dispatched.push({ targetRoomId: req.targetRoomId, text: req.text, meta: req.meta, onSettled: req.onSettled });
    },
    isRoomBusy: (id: string) => busy.has(id),
    requestApproval: async (input: any) => {
      const eng: ChatSopEngine = host.engineApproval;
      const res = await eng.authManager.requestOneShotApproval({
        roomId: input.roomId,
        toolName: input.toolName,
        title: input.title,
        detail: input.detail,
        reason: input.reason,
      });
      return { allowed: res.allowed };
    },
    afterRoomMutation: (roomId: string, kind: string) => mutations.push({ roomId, kind }),
    dailyBudget: () => opts?.budget ?? 8,
    settleLast: (ok = true, preview = "做完了") => dispatched[dispatched.length - 1].onSettled({ ok, preview }),
  };
  return host;
}

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-orch-verify-"));
  console.log("test:orchestrate");
  try {
    const kernel = makeKernel(tmp);
    const engine = new ChatSopEngine(kernel, { mode: "demo", model: "demo" });
    const ctx: Ctx = { kernel, engine };

    const S = addDirect(kernel, "章明远 · 公司总盘CEO");
    const S2 = addDirect(kernel, "第二主管");
    const U1 = addDirect(kernel, "林书瑶 · 文案策划");
    const U2 = addDirect(kernel, "周牧野 · 视频导演");
    const U3 = addDirect(kernel, "齐衡 · 产品演示");
    promote(ctx, S.room.id);
    promote(ctx, S2.room.id);

    // ---------------------------------------------------------------- WP1
    console.log("WP1 授权项");
    await check("T1 三个预设的 orchestrate 都是 deny（含 full-auto）", () => {
      for (const preset of ["readonly", "workspace", "full-auto"] as const) {
        assert.equal(createPresetPolicy(preset).capabilities.orchestrate, "deny", preset);
      }
    });
    await check("T2 群聊不能被任命为主管；单聊可以；降职后恢复员工", () => {
      const G = kernel.createRoom({ kind: "group", name: "测试群", personas: [U1.persona, U2.persona] });
      assert.throws(() => promote(ctx, G.id), /单聊/);
      assert.equal(tierOf(kernel, S.room.id), "sudo");
      promote(ctx, S2.room.id, null);
      assert.equal(tierOf(kernel, S2.room.id), "user");
      promote(ctx, S2.room.id, "allow");
      assert.equal(tierOf(kernel, S2.room.id), "sudo");
    });
    await check("T2b 改预设 / 重置授权不会把主管降级为员工", () => {
      updateRoomAuthState(kernel, engine.authManager, S.room.id, { preset: "readonly" });
      assert.equal(tierOf(kernel, S.room.id), "sudo");
      updateRoomAuthState(kernel, engine.authManager, S.room.id, { reset: true });
      assert.equal(tierOf(kernel, S.room.id), "sudo");
    });
    await check("T3 不可记住的审批：allow_always 被降级为 allow_once，不写任何持久授权", async () => {
      const before = JSON.stringify(kernel.getRoom(U1.room.id)!.authState ?? null);
      const p = engine.authManager.requestOneShotApproval({
        roomId: U1.room.id,
        toolName: "tedcub_workspace.delete",
        title: "t",
        reason: "t",
      });
      const pending = engine.authManager.listPending(U1.room.id);
      assert.equal(pending.length, 1);
      assert.equal(pending[0].rememberable, false);
      engine.authManager.resolveRequest(pending[0].requestId, "allow_always");
      const res = await p;
      assert.equal(res.allowed, true);
      assert.equal(res.decision, "allow_once");
      assert.equal(JSON.stringify(kernel.getRoom(U1.room.id)!.authState ?? null), before);
    });

    // ---------------------------------------------------------------- WP2
    console.log("WP2 唯一闸门");
    await check("T4 层级判定：sudo / user / guest；ask 仍是主管；deny 变员工", () => {
      assert.equal(tierOf(kernel, S.room.id), "sudo");
      assert.equal(tierOf(kernel, U1.room.id), "user");
      assert.equal(tierOf(kernel, undefined), "guest");
      promote(ctx, S2.room.id, "ask");
      assert.equal(tierOf(kernel, S2.room.id), "sudo");
      promote(ctx, S2.room.id, "deny");
      assert.equal(tierOf(kernel, S2.room.id), "user");
      promote(ctx, S2.room.id, "allow");
    });
    await check("T5 总管权不继承：子房即使父群有授权也是员工", () => {
      const G = kernel.createRoom({ kind: "group", name: "继承群", personas: [U1.persona] });
      kernel.updateRoom(G.id, {
        authState: { preset: "workspace", capabilities: { orchestrate: "allow" }, updatedAt: new Date().toISOString() },
      });
      assert.equal(tierOf(kernel, G.id), "user", "群房即使被写入 orchestrate 也不算主管");
      const sub = kernel.createRoom({ kind: "direct", name: "子房", personas: [U1.persona] });
      kernel.updateRoom(sub.id, { parentGroupId: G.id } as never);
      assert.equal(tierOf(kernel, sub.id), "user");
    });
    await check("T6 唤醒规则：主管→员工 ok；自己 ok；员工→员工 拒；主管→主管 拒", () => {
      assert.equal(canWake(kernel, S.room.id, U1.room.id).ok, true);
      assert.equal(canWake(kernel, S.room.id, S.room.id).ok, true);
      assert.equal(canWake(kernel, U1.room.id, U2.room.id).ok, false);
      assert.equal(canWake(kernel, S.room.id, S2.room.id).ok, false);
      assert.equal(canWake(kernel, undefined, U1.room.id).ok, false);
    });
    await check("T7 读授权：员工默认不能读别房 → 授权后能读 → 撤销后不能", () => {
      assert.equal(canRead(kernel, U1.room.id, U2.room.id), false);
      assert.equal(grantRoomRead(kernel, U1.room.id, U2.room.id), true);
      assert.equal(grantRoomRead(kernel, U1.room.id, U2.room.id), false, "幂等");
      assert.equal(canRead(kernel, U1.room.id, U2.room.id), true);
      assert.equal(canWake(kernel, U1.room.id, U2.room.id).ok, false, "读授权不带指挥权");
      updateRoomAuthState(kernel, engine.authManager, U1.room.id, { removeSessionGrant: `room_read:${U2.room.id}` });
      assert.equal(canRead(kernel, U1.room.id, U2.room.id), false);
      assert.equal(canRead(kernel, S.room.id, U2.room.id), true, "主管读全部");
    });

    // ---------------------------------------------------------------- WP3
    console.log("WP3 封堵存量漏洞");
    const sched = (actor: string | undefined, a: Record<string, unknown>) =>
      mcpCall(kernel, "tedcub_schedule", a, actor);
    await check("T8 F2：员工不能给别房设定时；给自己可以", async () => {
      const before = kernel.listScheduledTasks().length;
      const bad = await sched(U1.room.id, {
        action: "create",
        prompt: "x",
        roomId: U2.room.id,
        mode: "execute",
        delaySeconds: 60,
      });
      assert.equal(bad.isError, true);
      assert.equal(kernel.listScheduledTasks().length, before);
      const good = await sched(U1.room.id, { action: "create", prompt: "x", mode: "execute", delaySeconds: 60 });
      assert.equal(good.isError, false, good.text);
      assert.equal(kernel.listScheduledTasks().length, before + 1);
      const mgr = await sched(S.room.id, {
        action: "create",
        prompt: "主管给员工设定时",
        roomId: U2.room.id,
        mode: "notify",
        delaySeconds: 60,
      });
      assert.equal(mgr.isError, false, mgr.text);
    });
    await check("T9 F11：员工不能暂停/删除/转移别人的定时", async () => {
      const t = kernel.listScheduledTasks({ roomId: U2.room.id })[0];
      assert.ok(t);
      for (const action of ["pause", "delete"]) {
        const r = await sched(U1.room.id, { action, taskId: t.id });
        assert.equal(r.isError, true, action);
      }
      const own = kernel.listScheduledTasks({ roomId: U1.room.id })[0];
      const mv = await sched(U1.room.id, { action: "update", taskId: own.id, roomId: U2.room.id });
      assert.equal(mv.isError, true);
      assert.ok(kernel.getScheduledTask(t.id), "任务仍在");
      const listAll = await sched(U1.room.id, { action: "list", allRooms: true });
      assert.ok(!listAll.text.includes(U2.room.id), "员工 allRooms 只看到本房");
    });
    kernel.recordRoomMessage(U2.room.id, { role: "user", content: "密钥口令是：蓝色鲸鱼42" });
    await check("T10 F9：员工读别房原话被拒、全库检索不含别房；主管可读", async () => {
      const denied = await mcpCall(kernel, "tedcub_query_chat_dataset", { query: "蓝色鲸鱼", roomId: U2.room.id }, U1.room.id);
      assert.equal(denied.isError, true);
      assert.ok(denied.text.includes("@"), denied.text);
      const scan = await mcpCall(kernel, "tedcub_query_chat_dataset", { query: "蓝色鲸鱼" }, U1.room.id);
      assert.ok(!scan.text.includes("蓝色鲸鱼42"), "全库检索不得泄漏未授权房间");
      const boss = await mcpCall(kernel, "tedcub_query_chat_dataset", { query: "蓝色鲸鱼" }, S.room.id);
      assert.ok(boss.text.includes("蓝色鲸鱼42"));
      grantRoomRead(kernel, U1.room.id, U2.room.id);
      const ok = await mcpCall(kernel, "tedcub_query_chat_dataset", { query: "蓝色鲸鱼", roomId: U2.room.id }, U1.room.id);
      assert.equal(ok.isError, false);
      assert.ok(ok.text.includes("蓝色鲸鱼42"));
      updateRoomAuthState(kernel, engine.authManager, U1.room.id, { removeSessionGrant: `room_read:${U2.room.id}` });
    });
    await check("T11 F9：MCP search_chat_history 跨房被拒", async () => {
      const r = await mcpCall(kernel, "tedcub_search_chat_history", { query: "蓝色鲸鱼", roomId: U2.room.id }, U1.room.id);
      assert.equal(r.isError, true);
      assert.ok(r.text.includes(READ_DENIED_HINT.slice(0, 10)) || r.text.includes("@"));
    });
    await check("T12 F10：任何人都不能写别房 SOP 状态/资产（含主管）", async () => {
      const before = kernel.getRoom(U2.room.id)!.runState.goal;
      for (const actor of [U1.room.id, S.room.id]) {
        const r = await mcpCall(kernel, "tedcub_update_sop_state", { roomId: U2.room.id, goal: "被篡改" }, actor);
        assert.equal(r.isError, true);
        const a = await mcpCall(kernel, "tedcub_register_asset", { roomId: U2.room.id, location: "/tmp/x" }, actor);
        assert.equal(a.isError, true);
      }
      assert.equal(kernel.getRoom(U2.room.id)!.runState.goal, before);
      const self = await mcpCall(kernel, "tedcub_update_sop_state", { goal: "自己的目标" }, U1.room.id);
      assert.equal(self.isError, false, self.text);
    });
    await check("T13 F12：无房间头不再落到第一个房；Guest 仍可读", async () => {
      const w = await mcpCall(kernel, "tedcub_update_sop_state", { goal: "无头写入" }, undefined);
      assert.equal(w.isError, true);
      const s = await mcpCall(kernel, "tedcub_schedule", { action: "create", prompt: "x", delaySeconds: 60 }, undefined);
      assert.equal(s.isError, true);
      const roomsBefore = kernel.listRooms().map((r) => r.runState.goal).join("|");
      assert.ok(!roomsBefore.includes("无头写入"));
      const g = await mcpCall(kernel, "tedcub_query_chat_dataset", { query: "蓝色鲸鱼" }, undefined);
      assert.ok(g.text.includes("蓝色鲸鱼42"), "Guest 兼容读取");
    });

    // ---------------------------------------------------------------- WP4
    console.log("WP4 @ 即授权");
    const rooms = (id: string) => kernel.getRoom(id)!;
    await check("T14 老板亲手 @（origin=user）→ 授权可读；撤销后失效", async () => {
      assert.equal(canRead(kernel, U1.room.id, U3.room.id), false);
      let sawInTurnReadGrant = false;
      await engine.sendMessage(
        U1.room.id,
        "@齐衡 你看下他最近的演示进展",
        (ev) => {
          if (ev.type === "status" && !sawInTurnReadGrant) {
            sawInTurnReadGrant = canRead(kernel, U1.room.id, U3.room.id);
          }
        },
        { origin: "user" },
      );
      assert.equal(sawInTurnReadGrant, true, "@ 授权必须在本回合进行中立即生效，不能拖到回合结束");
      assert.equal(canRead(kernel, U1.room.id, U3.room.id), true);
      assert.ok(rooms(U1.room.id).authState?.sessionGrants?.includes(`room_read:${U3.room.id}`));
      assert.equal(canWake(kernel, U1.room.id, U3.room.id).ok, false, "@ 不给指挥权");
    });
    await check("T15 非人类来源（无 origin）的 @ 不产生授权", async () => {
      assert.equal(canRead(kernel, U2.room.id, U3.room.id), false);
      await engine.sendMessage(U2.room.id, "@齐衡 来自定时/派单的文本", undefined, {});
      assert.equal(canRead(kernel, U2.room.id, U3.room.id), false);
    });
    await check("T16 群聊里 @ 群成员不授权；@ 群外的人授权记在群房上，成员子房继承读取", async () => {
      const M1 = addDirect(kernel, "群成员甲 · 测试");
      const M2 = addDirect(kernel, "群成员乙 · 测试");
      const G = kernel.createRoom({ kind: "group", name: "项目群", personas: [M1.persona, M2.persona] });
      kernel.updateRoom(M1.room.id, { parentGroupId: G.id } as never);
      kernel.updateRoom(M2.room.id, { parentGroupId: G.id } as never);
      const hasGrant = (id: string) =>
        rooms(id).authState?.sessionGrants?.some((g) => g.startsWith("room_read:")) ?? false;
      await engine.sendMessage(G.id, "@群成员甲 你先说", undefined, { origin: "user" });
      assert.equal(hasGrant(G.id) || hasGrant(M1.room.id) || hasGrant(M2.room.id), false, "@ 群成员不授权");
      await engine.sendMessage(G.id, "@齐衡 也请你看下", undefined, { origin: "user" });
      assert.equal(canRead(kernel, G.id, U3.room.id), true, "授权记在群房上");
      assert.equal(canRead(kernel, M1.room.id, U3.room.id), true, "成员子房继承群授权");
      assert.equal(canWake(kernel, G.id, U3.room.id).ok, false);
    });
    await check("T17 @所有人 不授权；主管房里 @ 不写授权条目", async () => {
      await engine.sendMessage(U2.room.id, "@所有人 看这里", undefined, { origin: "user" });
      assert.equal(rooms(U2.room.id).authState?.sessionGrants?.some((g) => g.startsWith("room_read:")) ?? false, false);
      await engine.sendMessage(S.room.id, "@林书瑶 你好", undefined, { origin: "user" });
      assert.equal(rooms(S.room.id).authState?.sessionGrants?.some((g) => g.startsWith("room_read:")) ?? false, false);
    });

    // ---------------------------------------------------------------- WP5
    console.log("WP5 总管工具与派单");
    const host = fakeHost();
    host.engineApproval = engine;
    const ws = (actor: string | undefined, a: Record<string, unknown>, h: WorkspaceHost | null = host) =>
      mcpCall(kernel, "tedcub_workspace", a, actor, h);

    await check("T18 员工看不到 tedcub_workspace，强行调用被拒；主管看得到", async () => {
      assert.ok(!(await mcpTools(kernel, U1.room.id, host)).includes("tedcub_workspace"));
      assert.ok(!(await mcpTools(kernel, undefined, host)).includes("tedcub_workspace"));
      assert.ok((await mcpTools(kernel, S.room.id, host)).includes("tedcub_workspace"));
      const r = await ws(U1.room.id, { action: "list" });
      assert.equal(r.isError, true);
    });
    await check("T19 dispatch：立即受理；目标带派单 meta；目标获得读总管房授权；总管房留 dispatch_out 记录", async () => {
      const r = await ws(S.room.id, { action: "dispatch", target: "周牧野", instruction: "写一句今天的日期", reason: "测试" });
      assert.equal(r.isError, false, r.text);
      assert.equal(host.dispatched.length, 1);
      assert.equal(host.dispatched[0].targetRoomId, U2.room.id);
      assert.equal(host.dispatched[0].meta.source, "dispatch");
      assert.equal(host.dispatched[0].meta.fromRoomId, S.room.id);
      assert.ok(host.dispatched[0].text.includes("单向派单"));
      assert.equal(canRead(kernel, U2.room.id, S.room.id), true);
      const win = kernel.getRoomMessagesWindow(S.room.id, { limit: 50 }).messages;
      assert.ok(win.some((m) => m.meta?.workspaceEvent === "dispatch_out"));
    });
    await check("T20 完工回执：总管房只多一条回执，且没有唤醒任何回合", async () => {
      const before = kernel.getRoomMessagesWindow(S.room.id, { limit: 100 }).messages.length;
      host.settleLast(true, "今天是 2026-12-12");
      const msgs = kernel.getRoomMessagesWindow(S.room.id, { limit: 100 }).messages;
      assert.equal(msgs.length, before + 1);
      const last = msgs[msgs.length - 1];
      assert.equal(last.meta?.workspaceEvent, "dispatch_receipt");
      assert.ok(last.content.includes("已完成"));
      assert.equal(last.role, "assistant");
      assert.ok(!msgs.slice(before).some((m) => m.role === "user"), "不得出现新的 user 回合消息");
    });
    await check("T21 拓扑锁：不能派给主管/自己/不存在的目标", async () => {
      for (const target of [S2.room.id, S.room.id, "不存在的人"]) {
        const n = host.dispatched.length;
        const r = await ws(S.room.id, { action: "dispatch", target, instruction: "x" });
        assert.equal(r.isError, true, target);
        assert.equal(host.dispatched.length, n);
      }
    });
    await check("T22 忙锁：目标运行中返回 busy，不派单", async () => {
      host.busy.add(U1.room.id);
      const n = host.dispatched.length;
      const r = await ws(S.room.id, { action: "dispatch", target: U1.room.id, instruction: "x" });
      assert.equal(r.isError, true);
      assert.ok(r.text.includes("busy"));
      assert.equal(host.dispatched.length, n);
      host.busy.clear();
    });
    await check("T23 日预算软门槛：默认 30 单；预算 2 → 前 2 单免审，第 3 单弹确认卡（拒则不派、批则放行且今日后续免审），次日自动恢复；预算 0 关闭", async () => {
      assert.equal(DEFAULT_DISPATCH_DAILY_BUDGET, 30, "默认每日免审上限应为 30");
      const k2 = makeKernel(fs.mkdtempSync(path.join(os.tmpdir(), "tedcub-orch-b-")));
      const e2 = new ChatSopEngine(k2, { mode: "demo", model: "demo" });
      const c2: Ctx = { kernel: k2, engine: e2 };
      const boss = addDirect(k2, "总管B");
      const w1 = addDirect(k2, "员工甲");
      promote(c2, boss.room.id);
      const h = fakeHost({ budget: 2 });
      h.engineApproval = e2;
      const call = () => mcpCall(k2, "tedcub_workspace", { action: "dispatch", target: w1.room.id, instruction: "x" }, boss.room.id, h);
      assert.equal((await call()).isError, false);
      assert.equal((await call()).isError, false);
      assert.equal(h.dispatched.length, 2, "预算内前 2 单直接免审派出");

      // 第 3 单（超额）：自动弹确认卡，拒绝则不派
      const thirdDeny = await call();
      assert.equal(thirdDeny.isError, false, thirdDeny.text);
      assert.ok(thirdDeny.text.includes("确认卡"), thirdDeny.text);
      assert.equal(h.dispatched.length, 2, "超额派单在老板批准前不得派出");
      const p1 = e2.authManager.listPending(boss.room.id);
      assert.equal(p1.length, 1, "超额应弹出 1 张确认卡");
      assert.ok(p1[0].title.includes("超额派单"), p1[0].title);
      e2.authManager.resolveRequest(p1[0].requestId, "deny");
      await waitFor(() =>
        k2
          .getRoomMessagesWindow(boss.room.id, { limit: 20 })
          .messages.some((m) => m.content.includes("未批准超额派单")),
      );
      assert.equal(h.dispatched.length, 2, "拒绝后不得派出");

      // 再次发起第 3 单并批准：立即派出且当日获得免审授权
      const thirdAllow = await call();
      assert.equal(thirdAllow.isError, false, thirdAllow.text);
      const p2 = e2.authManager.listPending(boss.room.id);
      assert.equal(p2.length, 1);
      e2.authManager.resolveRequest(p2[0].requestId, "allow_once");
      await waitFor(() => h.dispatched.length === 3);
      assert.equal(hasDispatchDailyOverrideToday(k2, boss.room.id), true, "批准后当日应标记免审");

      // 第 4 单：当天已授权免审，直接派出不再弹卡
      const fourth = await call();
      assert.equal(fourth.isError, false, fourth.text);
      assert.equal(h.dispatched.length, 4, "当日已授权后第 4 单应直接免审派出");
      assert.equal(e2.authManager.listPending(boss.room.id).length, 0, "当日免审期间不应再弹确认卡");

      // 次日 00:00 后自动恢复 30 单（或设定预算）限额
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      assert.equal(hasDispatchDailyOverrideToday(k2, boss.room.id, tomorrow), false, "次日应自动失效恢复限额");

      // 预算 0 依然彻底关闭
      const zero = fakeHost({ budget: 0 });
      zero.engineApproval = e2;
      const z = await mcpCall(k2, "tedcub_workspace", { action: "dispatch", target: w1.room.id, instruction: "x" }, boss.room.id, zero);
      assert.equal(z.isError, true);
      k2.dispose();
    });
    await check("T24 名字解析：简称可用；重名/找不到不乱派", async () => {
      const dup = addDirect(kernel, "周牧野 · 另一个");
      const n = host.dispatched.length;
      const amb = await ws(S.room.id, { action: "dispatch", target: "周牧野", instruction: "x" });
      assert.equal(amb.isError, true);
      assert.ok(amb.text.includes("id="), amb.text);
      assert.equal(host.dispatched.length, n);
      const byId = await ws(S.room.id, { action: "dispatch", target: dup.room.id, instruction: "x" });
      assert.equal(byId.isError, false, byId.text);
      kernel.deleteRoom(dup.room.id);
    });
    await check("T25 create：新人一律是员工，即便参数要求更高", async () => {
      const r = await ws(S.room.id, {
        action: "create",
        name: "新员工小王 · 测试",
        role: "测试",
        bio: "负责测试",
        orchestrate: "allow",
      } as never);
      assert.equal(r.isError, false, r.text);
      const created = kernel.listRooms().find((x) => x.name.includes("新员工小王"));
      assert.ok(created);
      assert.equal(tierOf(kernel, created!.id), "user");
      assert.equal(created!.authState?.capabilities?.orchestrate, undefined);
    });
    await check("T26 organize：下线 hide/unhide，仅保留 pin/unpin/rename；不能动主管", async () => {
      const legacyHide = await ws(S.room.id, { action: "organize", target: U3.room.id, op: "hide" });
      assert.equal(legacyHide.isError, true, "已下线 organize(hide) 必须拒绝");
      assert.ok(legacyHide.text.includes("trash"), legacyHide.text);
      const legacyUnhide = await ws(S.room.id, { action: "organize", target: U3.room.id, op: "unhide" });
      assert.equal(legacyUnhide.isError, true, "已下线 organize(unhide) 必须拒绝");

      const pinRes = await ws(S.room.id, { action: "organize", target: U3.room.id, op: "pin" });
      assert.equal(pinRes.isError, false, pinRes.text);
      assert.equal(kernel.getRoom(U3.room.id)!.pinned, true);
      await ws(S.room.id, { action: "organize", target: U3.room.id, op: "unpin" });
      assert.equal(kernel.getRoom(U3.room.id)!.pinned, false);

      const rn = await ws(S.room.id, { action: "organize", target: U3.room.id, op: "rename", value: "齐衡 · 产品演示" });
      assert.equal(rn.isError, false);
      const bad = await ws(S.room.id, { action: "organize", target: S2.room.id, op: "pin" });
      assert.equal(bad.isError, true);
      assert.equal(kernel.getRoom(S2.room.id)!.pinned ?? false, false);
    });
    await check("T27 trash/restore：allow 档批量直进回收站并可恢复；ask 档仅弹 1 张汇总卡；兼容历史 hidden 房", async () => {
      // 1. 历史纯 hidden=1 房间应出现在回收站且可恢复
      const legacyGhost = addDirect(kernel, "历史隐藏孤儿房");
      kernel.updateRoom(legacyGhost.room.id, { archived: true });
      const trashWithGhost = kernel.listRecoverableTrashPaged({ limit: 50 });
      const ghostItem = trashWithGhost.deletedRooms.find((x) => x.id === legacyGhost.room.id);
      assert.ok(ghostItem, "历史纯 hidden=1 房间必须出现在回收站中");
      assert.equal(ghostItem!.trashReason, "hidden");
      const restoreGhost = await ws(S.room.id, { action: "restore", target: legacyGhost.room.id });
      assert.equal(restoreGhost.isError, false, restoreGhost.text);
      assert.equal(kernel.getRoom(legacyGhost.room.id)!.archived, false, "可通过 tedcub_workspace.restore 恢复历史隐藏房");

      // 2. allow 档：批量移入回收站直接完成（0 审批卡），并可批量恢复
      const v1 = addDirect(kernel, "待清理员工甲");
      const v2 = addDirect(kernel, "待清理员工乙");
      const batchAllow = await ws(S.room.id, {
        action: "trash",
        targets: [v1.room.id, v2.room.id],
        reason: "任务完结批量清理",
      });
      assert.equal(batchAllow.isError, false, batchAllow.text);
      assert.equal(engine.authManager.listPending(S.room.id).length, 0, "allow 档移入回收站不弹审批卡");
      assert.equal(kernel.getRoom(v1.room.id), null, "v1 已软删进回收站");
      assert.equal(kernel.getRoom(v2.room.id), null, "v2 已软删进回收站");
      const trashAfterAllow = kernel.listRecoverableTrashPaged({ limit: 50 }).deletedRooms;
      assert.ok(trashAfterAllow.some((x) => x.id === v1.room.id), "v1 在回收站可见");
      assert.ok(trashAfterAllow.some((x) => x.id === v2.room.id), "v2 在回收站可见");

      const batchRestore = await ws(S.room.id, { action: "restore", targets: [v1.room.id, v2.room.id] });
      assert.equal(batchRestore.isError, false, batchRestore.text);
      assert.ok(kernel.getRoom(v1.room.id), "v1 已从回收站恢复");
      assert.ok(kernel.getRoom(v2.room.id), "v2 已从回收站恢复");

      // 3. ask 档：批量移入回收站只弹 1 张汇总确认卡；拒绝全不动，批准整批移入
      promote(ctx, S.room.id, "ask");
      const k1 = addDirect(kernel, "审批清理甲");
      const k2 = addDirect(kernel, "审批清理乙");
      const askDenyRes = await ws(S.room.id, { action: "trash", targets: [k1.room.id, k2.room.id], reason: "测试拒绝" });
      assert.equal(askDenyRes.isError, false, askDenyRes.text);
      const pDeny = engine.authManager.listPending(S.room.id);
      assert.equal(pDeny.length, 1, "ask 档批量清理 2 个房间只弹 1 张汇总审批卡");
      assert.equal(pDeny[0].rememberable, false);
      assert.ok(kernel.getRoom(k1.room.id) && kernel.getRoom(k2.room.id), "批准前房间原样");
      engine.authManager.resolveRequest(pDeny[0].requestId, "deny");
      await waitFor(() =>
        kernel
          .getRoomMessagesWindow(S.room.id, { limit: 50 })
          .messages.some((m) => m.content.includes("未批准将 2 个房间移入回收站")),
      );
      assert.ok(kernel.getRoom(k1.room.id) && kernel.getRoom(k2.room.id), "拒绝后房间原样保留");

      const askAllowRes = await ws(S.room.id, { action: "trash", targets: [k1.room.id, k2.room.id], reason: "测试通过" });
      assert.equal(askAllowRes.isError, false, askAllowRes.text);
      const pAllow = engine.authManager.listPending(S.room.id);
      assert.equal(pAllow.length, 1, "再次提交仍只弹 1 张汇总审批卡");
      engine.authManager.resolveRequest(pAllow[0].requestId, "allow_once");
      await waitFor(() => kernel.getRoom(k1.room.id) === null && kernel.getRoom(k2.room.id) === null);
      promote(ctx, S.room.id, "allow");

      // 4. 红线不变：不能动自己和主管
      const self = await ws(S.room.id, { action: "trash", target: S.room.id });
      assert.equal(self.isError, true, "不能清理自己");
      const other = await ws(S.room.id, { action: "trash", target: S2.room.id });
      assert.equal(other.isError, true, "不能清理主管");
    });
    await check("T27b ask 档：派单也要老板点头；拒绝则不派", async () => {
      promote(ctx, S.room.id, "ask");
      const n = host.dispatched.length;
      const r = await ws(S.room.id, { action: "dispatch", target: U1.room.id, instruction: "ask 档派单" });
      assert.equal(r.isError, false, r.text);
      assert.equal(host.dispatched.length, n, "批准前不得派出");
      const p = engine.authManager.listPending(S.room.id);
      assert.equal(p.length, 1);
      engine.authManager.resolveRequest(p[0].requestId, "allow_once");
      await waitFor(() => host.dispatched.length === n + 1);
      promote(ctx, S.room.id, "allow");
    });

    await check("T28 权限管理治理配置：每日额度动态读取 + applyPreset 保留 governance + 主管新建员工默认权限", async () => {
      // 1. Update governance in HarnessAuthManager and verify applyPreset preserves it
      engine.authManager.updatePolicy({
        governance: {
          dispatchDailyBudget: 120,
          defaultManagerMode: "ask",
          createdEmployeeDefaultPreset: "readonly",
        },
      });
      const afterPreset = engine.authManager.applyPreset("full-auto");
      assert.equal(afterPreset.preset, "full-auto");
      assert.equal(afterPreset.governance?.dispatchDailyBudget, 120, "切默认权限档位不得冲掉每日限额");
      assert.equal(afterPreset.governance?.defaultManagerMode, "ask");
      assert.equal(afterPreset.governance?.createdEmployeeDefaultPreset, "readonly");

      // 2. Real workspace host reads configured dailyBudget & createdEmployeeDefaultPreset
      const realHost = createWorkspaceHost({
        kernel,
        engine,
        activeTurnHub: new ActiveTurnHub(),
        terminateRoomBackgroundWork: () => undefined,
        emitRoomUpdated: () => undefined,
      });
      assert.equal(realHost.dailyBudget(), 120);
      assert.equal(realHost.createdEmployeeDefaultPreset?.(), "readonly");

      // 3. Manager creating a new employee applies locked preset ("readonly"), never grants orchestrate
      const createdRes = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "create", name: "治理测试新人 · 只读", role: "审计助理", bio: "测试权限锁定" },
        S.room.id,
        realHost,
      );
      assert.equal(createdRes.isError, false, createdRes.text);
      const createdRoom = kernel.listRooms().find((r) => r.name.includes("治理测试新人 · 只读"));
      assert.ok(createdRoom, "应创建新员工房");
      assert.equal(createdRoom.authState?.preset, "readonly", "新员工应套用治理配置的只读档位");
      assert.equal(createdRoom.authState?.capabilities?.orchestrate, undefined, "新员工绝不获得主管权限");

      // 4. Switching back to "inherit" leaves new employee room authState unset (inherits global)
      engine.authManager.updatePolicy({
        governance: {
          dispatchDailyBudget: 30,
          defaultManagerMode: "allow",
          createdEmployeeDefaultPreset: "inherit",
        },
      });
      const inheritRes = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "create", name: "治理测试新人 · 继承", role: "通用助理" },
        S.room.id,
        realHost,
      );
      assert.equal(inheritRes.isError, false, inheritRes.text);
      const inheritRoom = kernel.listRooms().find((r) => r.name.includes("治理测试新人 · 继承"));
      assert.ok(inheritRoom, "应创建继承权限的新员工房");
      assert.equal(inheritRoom.authState, undefined, "inherit 模式下新员工不写死 room authState");
      assert.equal(realHost.dailyBudget(), 30);
    });

    // ---------------------------------------------------------------- 真实执行链路（demo 引擎）
    console.log("E2E 真实派单链路（demo 引擎）");
    await check("E1 真实 workspace host：派单 → 员工回合真跑 → 总管房回执，无回音，且实时推送 room_messages_updated", async () => {
      const hub = new ActiveTurnHub();
      const messageEvents: Array<{ roomId: string; hasRoom: boolean }> = [];
      const real = createWorkspaceHost({
        kernel,
        engine,
        activeTurnHub: hub,
        terminateRoomBackgroundWork: () => undefined,
        emitRoomUpdated: () => undefined,
        emitRoomMessagesUpdated: (roomId, room) => {
          messageEvents.push({ roomId, hasRoom: Boolean(room) });
        },
      });
      const worker = addDirect(kernel, "跑腿员工 · E2E");
      const r = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "dispatch", target: worker.room.id, instruction: "回一句收到", reason: "e2e" },
        S.room.id,
        real,
      );
      assert.equal(r.isError, false, r.text);
      await waitFor(() =>
        kernel
          .getRoomMessagesWindow(S.room.id, { limit: 100 })
          .messages.some((m) => m.meta?.workspaceEvent === "dispatch_receipt" && m.meta?.targetRoomId === worker.room.id),
      );
      const wmsgs = kernel.getRoomMessagesWindow(worker.room.id, { limit: 50 }).messages;
      const userMsg = wmsgs.find((m) => m.role === "user");
      assert.equal(userMsg?.meta?.source, "dispatch");
      assert.equal(userMsg?.meta?.fromRoomId, S.room.id);
      assert.ok(wmsgs.some((m) => m.role === "assistant"), "员工真的跑了一轮");
      await new Promise((res) => setTimeout(res, 300));
      assert.equal(hub.listActiveTurnStatuses().some((x) => x.roomId === S.room.id), false, "总管房没有被唤醒");
      const sMsgs = kernel.getRoomMessagesWindow(S.room.id, { limit: 200 }).messages;
      assert.equal(
        sMsgs.filter((m) => m.meta?.workspaceEvent === "dispatch_receipt" && m.meta?.targetRoomId === worker.room.id).length,
        1,
        "只有一条回执",
      );
      const supervisorMsgEvents = messageEvents.filter((e) => e.roomId === S.room.id && e.hasRoom);
      assert.ok(
        supervisorMsgEvents.length >= 2,
        `派单发出与完工回执必须各自触发 emitRoomMessagesUpdated，实际=${supervisorMsgEvents.length}`,
      );
    });

    await check("E2 真实 workspace host：trash/restore/cleared 正确触发 emitRoomDeleted 与 emitRoomUpdated", async () => {
      const updatedEvents: Array<{ id: string; archived?: boolean }> = [];
      const deletedIds: string[] = [];
      const hub = new ActiveTurnHub();
      const real = createWorkspaceHost({
        kernel,
        engine,
        activeTurnHub: hub,
        terminateRoomBackgroundWork: () => undefined,
        emitRoomUpdated: (room) => updatedEvents.push({ id: room.id, archived: room.archived }),
        emitRoomDeleted: (roomId) => deletedIds.push(roomId),
      });
      const tempWorker = addDirect(kernel, "临时同步验证员工");
      const trashRes = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "trash", target: tempWorker.room.id, reason: "e2e-sync" },
        S.room.id,
        real,
      );
      assert.equal(trashRes.isError, false, trashRes.text);
      assert.deepEqual(deletedIds, [tempWorker.room.id], "非通讯录房移入回收站必须触发 emitRoomDeleted");

      const restoreRes = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "restore", target: tempWorker.room.id, reason: "e2e-restore" },
        S.room.id,
        real,
      );
      assert.equal(restoreRes.isError, false, restoreRes.text);
      assert.ok(
        updatedEvents.some((e) => e.id === tempWorker.room.id && !e.archived),
        "恢复房间必须触发 emitRoomUpdated 且 archived=false",
      );

      // inContacts 房间走 clearRoomChat，应触发 emitRoomUpdated(archived=true)
      kernel.updatePersona(tempWorker.persona.id, { inContacts: true });
      updatedEvents.length = 0;
      deletedIds.length = 0;
      const clearRes = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "trash", target: tempWorker.room.id, reason: "e2e-clear-contact" },
        S.room.id,
        real,
      );
      assert.equal(clearRes.isError, false, clearRes.text);
      assert.equal(deletedIds.length, 0);
      assert.ok(
        updatedEvents.some((e) => e.id === tempWorker.room.id && e.archived === true),
        "通讯录房移入回收站必须触发 emitRoomUpdated 且 archived=true",
      );
    });

    await check("E3 建群权限收口与双主管平等群隔离（G1-G3）", async () => {
      const hub = new ActiveTurnHub();
      const runner = new SquadPipelineRunner({ kernel, engine, activeTurnHub: hub });

      // G1: 普通员工在 1v1 里不注入 squad-dispatch，且后端 executeDispatch 硬拒
      const empCollect = squadDispatchContextPlugin.collect({
        kernel,
        summaryService: { getLightweightRoomSummary: () => null } as any,
        roomId: U1.room.id,
        room: kernel.getRoom(U1.room.id)!,
        activePersona: U1.persona,
        userText: "帮我拉群安排几个角色推进",
        locale: "zh-CN",
      });
      assert.equal(empCollect, null, "普通员工不得激活建群/派单上下文协议");
      await assert.rejects(
        () =>
          runner.executeDispatch({
            recordKey: "g1_emp_reject",
            sourceRoomId: U1.room.id,
            plan: {
              projectTitle: "越权建群测试",
              mainBrief: "员工尝试建群",
              delegates: [{ name: "临时助手 · 文案", role: "文案", task: "写文案" }],
            },
            selectedDelegates: [{ name: "临时助手 · 文案", role: "文案", task: "写文案" }],
            locale: "zh-CN",
          }),
        /只有「主管」才能发起建群派单/,
      );

      // G2: 主管发起任务流时，禁止把另一位主管拉入 delegates 当小兵派单（且不克隆假人）
      const personaCountBefore = kernel.listPersonas().length;
      await assert.rejects(
        () =>
          runner.executeDispatch({
            recordKey: "g2_mgr_delegate_reject",
            sourceRoomId: S.room.id,
            plan: {
              projectTitle: "跨主管派单拦截",
              mainBrief: "尝试把另一个主管当流水线节点",
              delegates: [{ name: S2.persona.name, role: "副手", task: "替我跑腿" }],
            },
            selectedDelegates: [{ name: S2.persona.name, role: "副手", task: "替我跑腿" }],
            locale: "zh-CN",
          }),
        /不能将另一位「主管」/,
      );
      assert.equal(kernel.listPersonas().length, personaCountBefore, "拦截主管 delegate 时绝不能克隆重名假人");
      assert.equal(isManagerPersona(kernel, S2.persona.id), true);

      // G3: 主管被拉进普通平等群/观察打开/成员变动时，主管直聊房永远不被写入 parentGroupId
      const peerGroup = kernel.createGroupFromPersonas({
        name: "双主管平等会商群",
        personaIds: [S.persona.id, S2.persona.id, U1.persona.id],
      });
      assert.equal(kernel.getRoom(S.room.id)?.parentGroupId, undefined, "主管 S 单聊房绝不能被群吞掉");
      assert.equal(kernel.getRoom(S2.room.id)?.parentGroupId, undefined, "主管 S2 单聊房绝不能被群吞掉");
      assert.equal(kernel.getRoom(U1.room.id)?.parentGroupId, peerGroup.id, "普通员工按原规则打包进群");

      kernel.openDirectChatForPersona(S2.persona.id, {
        observeOnly: true,
        groupRoomId: peerGroup.id,
      });
      assert.equal(kernel.getRoom(S2.room.id)?.parentGroupId, undefined, "observeOnly 打开主管也不写 parentGroupId");

      kernel.removePersonaFromGroup(peerGroup.id, U1.persona.id);
      assert.equal(kernel.getRoom(S.room.id)?.parentGroupId, undefined);
      assert.equal(kernel.getRoom(S2.room.id)?.parentGroupId, undefined);
    });

    // ---------------------------------------------------------------- Handoff & Dynamic Receipt Routing
    console.log("WP9 主管交接与在途/跨轮回执动态流转");
    await check("H1 派单指针机制：create 无指针，派单即指向最后一次派单主管，新主管派单自动改指针", async () => {
      const h = fakeHost({ budget: 30 });
      const created = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "create", name: "陈屿 · 渲染专员", role: "视频渲染" },
        S.room.id,
        h,
      );
      assert.equal(created.isError, false, created.text);
      const worker = kernel.listRooms().find((r) => r.name.includes("陈屿"))!;
      assert.equal(worker.supervisorRoomId, undefined, "未派单前不得绑定主管指针");

      const listBefore = await mcpCall(kernel, "tedcub_workspace", { action: "list" }, S.room.id, h);
      const workerLineBefore = listBefore.text.split("\n").find((l) => l.includes("陈屿"));
      assert.ok(workerLineBefore && !workerLineBefore.includes("直属:"), listBefore.text);

      // S2 首次派单后，指针指向 S2
      const d1 = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "dispatch", target: worker.id, instruction: "预检素材" },
        S2.room.id,
        h,
      );
      assert.equal(d1.isError, false, d1.text);
      h.settleLast(true, "预检完成");
      assert.equal(kernel.getRoom(worker.id)?.supervisorRoomId, S2.room.id, "派单后指针应指向最后派单主管 S2");

      // 空闲后换 S 派单，指针自动改向 S
      const d2 = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "dispatch", target: worker.id, instruction: "交由总管接手" },
        S.room.id,
        h,
      );
      assert.equal(d2.isError, false, d2.text);
      h.settleLast(true, "已接收");
      assert.equal(kernel.getRoom(worker.id)?.supervisorRoomId, S.room.id, "新主管派单后指针应自动覆盖为 S");

      const listed = await mcpCall(kernel, "tedcub_workspace", { action: "list" }, S.room.id, h);
      assert.ok(listed.text.includes("陈屿") && listed.text.includes("直属:"), listed.text);
    });

    await check("H2 零阻塞 handoff：员工忙碌中也可秒交接；在途 onSettled 回执自动改投新主管且老主管 0 打扰", async () => {
      const h = fakeHost({ budget: 30 });
      const worker = kernel.listRooms().find((r) => r.name.includes("陈屿"))!;

      // S 派出一单后，员工进入 busy 忙碌状态
      const dRes = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "dispatch", target: worker.id, instruction: "渲染中文竖屏母版", reason: "初版派单" },
        S.room.id,
        h,
      );
      assert.equal(dRes.isError, false, dRes.text);
      h.busy.add(worker.id);

      const oldMgrCountBefore = kernel.getRoomMessagesWindow(S.room.id, { limit: 200 }).messages.length;

      // 未升职员工不能作为 toManager
      const rejectNonMgr = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "handoff", targets: [worker.id], toManager: U3.room.id },
        S.room.id,
        h,
      );
      assert.equal(rejectNonMgr.isError, true);
      assert.ok(rejectNonMgr.text.includes("尚未被老板升为主管"), rejectNonMgr.text);

      // S2 在员工 busy 时直接接管（不传 toManager 默认归 S2 自己）
      const handoffRes = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "handoff", targets: [worker.id], reason: "视频板块独立归口新主管" },
        S2.room.id,
        h,
      );
      assert.equal(handoffRes.isError, false, handoffRes.text);

      const updatedWorker = kernel.getRoom(worker.id)!;
      assert.equal(updatedWorker.supervisorRoomId, S2.room.id, "supervisorRoomId 必须立刻切为新主管");
      assert.equal(updatedWorker.pendingDispatchReport?.requestedByRoomId, S.room.id);
      assert.ok(updatedWorker.pendingHandoffNotice?.toRoomId === S2.room.id);
      assert.equal(canRead(kernel, worker.id, S2.room.id), true, "交接时必须补齐新主管房读取权");

      // 老主管 S 在交接瞬间零消息增长（不亮红点）
      assert.equal(
        kernel.getRoomMessagesWindow(S.room.id, { limit: 200 }).messages.length,
        oldMgrCountBefore,
        "接管瞬间不得往老主管房间发噪音消息",
      );

      // 此时老主管最初派出的在途单 settle：回执必须自动改投 S2，老主管 S 依然 0 新增！
      h.settleLast(true, "已启动后台竖屏渲染");
      assert.equal(
        kernel.getRoomMessagesWindow(S.room.id, { limit: 200 }).messages.length,
        oldMgrCountBefore,
        "交接后在途 onSettled 绝不能再发回老主管房间",
      );
      const s2Msgs = kernel.getRoomMessagesWindow(S2.room.id, { limit: 50 }).messages;
      const receipt = s2Msgs[s2Msgs.length - 1];
      assert.equal(receipt.meta?.workspaceEvent, "dispatch_receipt");
      assert.ok(receipt.content.includes("已随交接转入"), receipt.content);
      assert.ok(receipt.content.includes("已启动后台竖屏渲染"), receipt.content);
      h.busy.delete(worker.id);
    });

    await check("H3 supervisor-handoff 上下文插件：常态 0 token，交接后首轮注入并自动消费清理", async () => {
      const worker = kernel.listRooms().find((r) => r.name.includes("陈屿"))!;
      const freshRoom = addDirect(kernel, "普通闲聊员工");
      const idleCollect = supervisorHandoffContextPlugin.collect({
        kernel,
        summaryService: { getLightweightRoomSummary: () => null } as any,
        roomId: freshRoom.room.id,
        room: freshRoom.room,
        activePersona: freshRoom.persona,
        userText: "今天天气怎么样",
        locale: "zh-CN",
      });
      assert.equal(idleCollect, null, "无归属与交接状态时不得注入额外 token");

      const noticeCollect = supervisorHandoffContextPlugin.collect({
        kernel,
        summaryService: { getLightweightRoomSummary: () => null } as any,
        roomId: worker.id,
        room: kernel.getRoom(worker.id)!,
        activePersona: kernel.getRoom(worker.id)!.personas[0],
        userText: "[后台任务自动复查 #1/12]",
        locale: "zh-CN",
      });
      assert.ok(noticeCollect?.promptBlock.includes("组织汇报线交接生效"));
      assert.ok(noticeCollect?.promptBlock.includes("第二主管"));

      // 跑一轮真实 demo sendMessage 后，一次性交接通知应自动清理
      await engine.sendMessage(worker.id, "[后台任务自动复查 #1/12] 检查进展");
      assert.equal(kernel.getRoom(worker.id)?.pendingHandoffNotice, undefined, "首轮投递后应清除一次性交接提示");
    });

    await check("H4 跨轮 self_check 后台任务最终完工后，自动补发回执给最新直属主管并清状态", async () => {
      const h = fakeHost({ budget: 30 });
      const worker = addDirect(kernel, "程砚 · 后台长任务导演");
      // S 先派单 -> 员工在本轮挂上 self_check -> 派单轮结束
      const dRes = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "dispatch", target: worker.room.id, instruction: "跑长耗时渲染", reason: "测试跨轮回执" },
        S.room.id,
        h,
      );
      assert.equal(dRes.isError, false, dRes.text);

      kernel.createScheduledTask({
        title: "长渲染跟踪",
        mode: "execute",
        purpose: "self_check",
        selfCheckMeta: { pid: 999999, logPath: "/tmp/nonexistent-demo.log", attempt: 1, maxAttempts: 12 },
        roomId: worker.room.id,
        prompt: "检查渲染进程是否完成",
        kind: "once",
        delaySeconds: 120,
      });

      const oldMgrBefore = kernel.getRoomMessagesWindow(S.room.id, { limit: 200 }).messages.length;
      h.settleLast(true, "已脱离启动后台渲染并挂 self_check");
      assert.equal(kernel.getRoom(worker.room.id)?.pendingDispatchReport?.awaitingSelfCheck, true);
      const sFirstReceipt = kernel.getRoomMessagesWindow(S.room.id, { limit: 50 }).messages.at(-1);
      assert.ok(sFirstReceipt?.content.includes("已接收并启动后台推进"));

      // 等待后台期间发生 handoff 移交至 S2
      const handoff = await mcpCall(
        kernel,
        "tedcub_workspace",
        { action: "handoff", targets: [worker.room.id], reason: "后台渲染期间主管交接" },
        S2.room.id,
        h,
      );
      assert.equal(handoff.isError, false, handoff.text);

      const oldMgrAfterHandoff = kernel.getRoomMessagesWindow(S.room.id, { limit: 200 }).messages.length;
      assert.equal(oldMgrAfterHandoff, oldMgrBefore + 1);

      // SchedulerRunner 唤醒执行最后一次 self_check（demo 模式下不再续约即代表完工结单）
      const hub = new ActiveTurnHub();
      const runner = new SchedulerRunner({ kernel, engine, activeTurnHub: hub });
      const activeTask = kernel.listScheduledTasks({ roomId: worker.room.id, status: "active" })[0];
      assert.ok(activeTask, "应存在活跃 self_check 任务");

      const runRes = await runner.runTaskNow(activeTask.id);
      assert.equal(runRes.started, true);
      await waitFor(() => kernel.getRoom(worker.room.id)?.pendingDispatchReport === undefined, 6000);
      runner.stop();

      // 老主管 S 0 新增；新主管 S2 收到「后台任务已完工」回执
      assert.equal(
        kernel.getRoomMessagesWindow(S.room.id, { limit: 200 }).messages.length,
        oldMgrAfterHandoff,
        "self_check 最终完工回执不得再发往老主管",
      );
      const s2Last = kernel.getRoomMessagesWindow(S2.room.id, { limit: 50 }).messages.at(-1);
      assert.equal(s2Last?.meta?.workspaceEvent, "dispatch_receipt");
      assert.ok(s2Last?.content.includes("后台任务已完工"), s2Last?.content);
      assert.ok(s2Last?.content.includes("已随交接转入"), s2Last?.content);
    });

    console.log(`\ntest:orchestrate OK — ${passed} checks passed`);
    kernel.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
