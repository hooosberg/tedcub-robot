import { useSyncExternalStore } from "react";
import type { VirtualRoom } from "../api";

/**
 * 员工 / 主管 外观与升降职入口（Layer 1，零业务逻辑）。
 * 主管 = 单聊房 `authState.capabilities.orchestrate` 为 allow|ask（由老板手动任命，后端 room-access 为准）。
 * 头像红圈按「名字」登记（PersonaAvatar 只有 name），避免给 32 处调用点层层传 prop。
 */
export const MANAGER_RING_COLOR = "#ef4444";
export const MANAGER_PRIVILEGE_LINE =
  "可查看全部聊天 · 可给员工派活 · 可新建、隐藏、改名房间 · 删除/清空需老板确认";
export const MANAGER_PROMOTE_HINT =
  "升为主管后，TA 可以查看全部聊天、给员工派活、整理房间；删除和清空聊天仍需你亲自点头。TA 的头像会带一圈红框。";

export function isManagerRoom(room: VirtualRoom | null | undefined): boolean {
  if (!room || room.deletedAt || (room.kind || "direct") !== "direct") return false;
  const o = room.authState?.capabilities?.orchestrate;
  return o === "allow" || o === "ask";
}

export function primaryPersonaOf(room: VirtualRoom) {
  return room.personas.find((p) => p.id === room.primaryPersonaId) || room.personas[0];
}

export function findDirectRoomForPersona(rooms: VirtualRoom[], personaId: string): VirtualRoom | undefined {
  return rooms.find(
    (r) =>
      (r.kind || "direct") === "direct" &&
      !r.deletedAt &&
      (r.primaryPersonaId === personaId || r.personas[0]?.id === personaId),
  );
}

export interface SupervisorPointerInfo {
  roomId: string;
  name: string;
}

export function resolveSupervisorForRoom(
  room: VirtualRoom | null | undefined,
  rooms: VirtualRoom[],
): SupervisorPointerInfo | null {
  if (!room || room.deletedAt || (room.kind || "direct") !== "direct") return null;
  if (isManagerRoom(room) || !room.supervisorRoomId) return null;
  const sup = rooms.find((r) => r.id === room.supervisorRoomId);
  if (!sup || !isManagerRoom(sup)) return null;
  return {
    roomId: sup.id,
    name: primaryPersonaOf(sup)?.name || sup.name,
  };
}

// ---- tiny external store: which names currently wear the red ring + supervisor pointers ----
let managerNames = new Set<string>();
let supervisorByPersonaId = new Map<string, SupervisorPointerInfo>();
let version = 0;
const listeners = new Set<() => void>();

export function syncManagerNames(rooms: VirtualRoom[]): void {
  const nextNames = new Set<string>();
  for (const r of rooms) {
    if (!isManagerRoom(r)) continue;
    const p = primaryPersonaOf(r);
    if (p?.name) nextNames.add(p.name);
    if (r.name) nextNames.add(r.name);
  }

  const nextSupervisors = new Map<string, SupervisorPointerInfo>();
  for (const r of rooms) {
    const sup = resolveSupervisorForRoom(r, rooms);
    if (!sup) continue;
    const pid = primaryPersonaOf(r)?.id;
    if (pid) nextSupervisors.set(pid, sup);
  }

  const namesSame =
    nextNames.size === managerNames.size && Array.from(nextNames).every((n) => managerNames.has(n));
  const supsSame =
    nextSupervisors.size === supervisorByPersonaId.size &&
    Array.from(nextSupervisors.entries()).every(([k, v]) => {
      const prev = supervisorByPersonaId.get(k);
      return prev?.roomId === v.roomId && prev?.name === v.name;
    });
  if (namesSame && supsSame) return;

  managerNames = nextNames;
  supervisorByPersonaId = nextSupervisors;
  version += 1;
  for (const fn of Array.from(listeners)) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useIsManagerName(name?: string): boolean {
  useSyncExternalStore(subscribe, () => version);
  return Boolean(name && managerNames.has(name));
}

export function useSupervisorForPersona(personaId?: string): SupervisorPointerInfo | null {
  useSyncExternalStore(subscribe, () => version);
  return personaId ? supervisorByPersonaId.get(personaId) ?? null : null;
}

// ---- promote / demote request channel (App owns the confirm dialog + API call) ----
let toggleHandler: ((room: VirtualRoom) => void) | null = null;

export function registerManagerToggle(fn: ((room: VirtualRoom) => void) | null): void {
  toggleHandler = fn;
}

export function requestToggleManager(room: VirtualRoom): void {
  toggleHandler?.(room);
}

/** Cross-component "open this room" bridge used by dispatch capsules (no prop drilling). */
export const OPEN_ROOM_EVENT = "tedcub:open-room";

export function requestOpenRoom(roomId: string): void {
  if (typeof window === "undefined" || !roomId) return;
  window.dispatchEvent(new CustomEvent(OPEN_ROOM_EVENT, { detail: { roomId } }));
}
