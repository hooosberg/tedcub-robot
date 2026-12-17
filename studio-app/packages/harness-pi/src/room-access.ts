import type { SopKernel, VirtualRoom } from "@chat-sop/sop-kernel";

/**
 * Cross-room access gate (Layer 2C) — the ONE place that decides who may read / wake / organize whose room.
 * Shared by the MCP bridge (agy) and the native tool channel (model-api) so swapping engines never leaks.
 *
 * Tiers (UI names in parentheses):
 *   sudo  (主管)  direct room whose `orchestrate` capability is allow|ask — set only by the human boss.
 *   user  (员工)  everything else (default for every newly created partner).
 *   guest         caller without a room identity header (legacy external MCP clients).
 * Root (老板) is the human at the UI; it is intentionally never encoded here.
 */
export type RoomTier = "sudo" | "user" | "guest";

export const ROOM_READ_GRANT_PREFIX = "room_read:";

export function tierOfRoom(room: VirtualRoom | null | undefined): RoomTier {
  if (!room || room.deletedAt) return "guest";
  // Only the room's OWN authState counts — manager rank is never inherited from a parent group.
  const o = room.authState?.capabilities?.orchestrate;
  return room.kind === "direct" && (o === "allow" || o === "ask") ? "sudo" : "user";
}

export function tierOf(kernel: SopKernel, roomId?: string | null): RoomTier {
  if (!roomId) return "guest";
  return tierOfRoom(kernel.getRoom(roomId));
}

export function isManagerRoom(room: VirtualRoom | null | undefined): boolean {
  return tierOfRoom(room) === "sudo";
}

export function isManagerPersona(
  kernel: Pick<SopKernel, "listRooms"> | null | undefined,
  personaId?: string | null,
): boolean {
  if (!kernel || !personaId || typeof kernel.listRooms !== "function") return false;
  const direct = kernel.listRooms().find(
    (r) =>
      r.kind === "direct" &&
      !r.deletedAt &&
      (r.primaryPersonaId === personaId || r.personas[0]?.id === personaId),
  );
  return tierOfRoom(direct) === "sudo";
}

/** Remembered read grants of a room (mirrors resolveEffectiveRoomAuth: sub-rooms inherit the parent group's). */
export function readGrantsOf(kernel: SopKernel, roomId: string): Set<string> {
  const room = kernel.getRoom(roomId);
  const out = new Set<string>();
  if (!room) return out;
  const parent = room.parentGroupId ? kernel.getRoom(room.parentGroupId) : null;
  const state = room.authState ?? parent?.authState;
  for (const g of state?.sessionGrants || []) {
    if (g.startsWith(ROOM_READ_GRANT_PREFIX)) out.add(g.slice(ROOM_READ_GRANT_PREFIX.length));
  }
  return out;
}

export function canRead(kernel: SopKernel, actorRoomId: string | undefined | null, targetRoomId: string): boolean {
  if (!targetRoomId || targetRoomId === actorRoomId) return true;
  const t = tierOf(kernel, actorRoomId);
  if (t === "sudo" || t === "guest") return true;
  return readGrantsOf(kernel, actorRoomId as string).has(targetRoomId);
}

export function canWake(
  kernel: SopKernel,
  actorRoomId: string | undefined | null,
  targetRoomId: string,
): { ok: boolean; reason?: string } {
  if (actorRoomId && targetRoomId === actorRoomId) return { ok: true };
  if (tierOf(kernel, actorRoomId) !== "sudo") {
    return { ok: false, reason: "只有「主管」才能唤醒其他房间；普通员工只能给自己设定时。" };
  }
  const target = kernel.getRoom(targetRoomId);
  if (!target || target.deletedAt) return { ok: false, reason: "目标房间不存在或已删除。" };
  if (tierOfRoom(target) !== "user") {
    return { ok: false, reason: "目标是主管房间，禁止互相派单（防回音循环）。" };
  }
  return { ok: true };
}

export function canOrganize(kernel: SopKernel, actorRoomId: string | undefined | null, targetRoomId: string): boolean {
  if (actorRoomId && targetRoomId === actorRoomId) return true;
  if (tierOf(kernel, actorRoomId) !== "sudo") return false;
  return tierOfRoom(kernel.getRoom(targetRoomId)) === "user";
}

/** Which room physically stores the grants for `roomId` (squad sub-rooms without own authState use their parent group). */
export function grantHolderRoomId(kernel: SopKernel, roomId: string): string {
  const room = kernel.getRoom(roomId);
  const parent = room?.parentGroupId ? kernel.getRoom(room.parentGroupId) : null;
  return room && !room.authState && parent && !room.userInitiatedDirect ? parent.id : roomId;
}

/** Writes a persistent `room_read:<target>` grant onto `roomId` (idempotent). Returns true when newly added. */
export function grantRoomRead(kernel: SopKernel, roomId: string, targetRoomId: string): boolean {
  if (!roomId || !targetRoomId || roomId === targetRoomId) return false;
  const room = kernel.getRoom(roomId);
  if (!room) return false;
  const key = `${ROOM_READ_GRANT_PREFIX}${targetRoomId}`;
  const prev = room.authState;
  if (prev?.sessionGrants?.includes(key)) return false;
  const now = new Date().toISOString();
  kernel.updateRoom(roomId, {
    authState: {
      preset: prev?.preset || "workspace",
      ...(prev?.capabilities ? { capabilities: { ...prev.capabilities } } : {}),
      ...(prev?.allowedDirectories ? { allowedDirectories: [...prev.allowedDirectories] } : {}),
      sessionGrants: [...(prev?.sessionGrants || []), key],
      autoBindFocusDir: prev?.autoBindFocusDir !== false,
      updatedAt: now,
    },
  });
  return true;
}

export const READ_DENIED_HINT =
  "该房间的原始聊天需要老板授权：请让老板在当前聊天里 @ 对方一下，之后就能查看（项目目录、已拍板决策等公共信息不受影响）。";
