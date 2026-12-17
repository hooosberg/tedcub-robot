import React, { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Lock, Pin, Plus, Sparkles, Ungroup, UserMinus, UserPlus, X } from "lucide-react";
import {
  createRandomPixelAvatar,
  GROUP_ICON_PRESETS,
  isPixelAvatar,
  type Persona,
  type VirtualRoom,
} from "../api";
import { PersonaAvatar, PixelAvatarEditor } from "./PersonaAvatar";

export function ChatSettingsDialog({
  open,
  onOpenChange,
  room,
  allPersonas,
  onSaveDirectPersona,
  onSaveGroup,
  onAddExistingMember,
  onRemoveMember,
  onCreateAndAddMember,
  onDissolveGroup,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  room: VirtualRoom | null;
  allPersonas: Persona[];
  onSaveDirectPersona: (payload: {
    personaId: string;
    name: string;
    avatar: string;
    role: string;
    bio: string;
    systemPrompt: string;
    pinned: boolean;
  }) => Promise<void>;
  onSaveGroup: (payload: {
    roomId: string;
    name: string;
    icon: string;
    goal: string;
    sharedBrief: string;
    pinned: boolean;
  }) => Promise<void>;
  onAddExistingMember: (roomId: string, personaId: string) => Promise<void>;
  onRemoveMember: (roomId: string, personaId: string) => Promise<void>;
  onCreateAndAddMember: (
    roomId: string,
    payload: { name: string; role: string; avatar: string; systemPrompt: string },
  ) => Promise<void>;
  onDissolveGroup?: (group: VirtualRoom) => Promise<void>;
}) {
  const isGroup = Boolean(room && (room.kind === "group" || room.personas.length > 1));
  const primaryPersona = room?.personas[0] || null;
  const isUnknownPersona = !isGroup && primaryPersona?.profileInitialized === false;

  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("");
  const [role, setRole] = useState("");
  const [bio, setBio] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [goal, setGoal] = useState("");
  const [sharedBrief, setSharedBrief] = useState("");
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);

  // Quick-add new persona in group
  const [showNewMember, setShowNewMember] = useState(false);
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("");
  const [newAvatar, setNewAvatar] = useState(() => createRandomPixelAvatar("member"));
  const [newPrompt, setNewPrompt] = useState("");

  const roomId = room?.id;
  useEffect(() => {
    if (!room || !open) return;
    setPinned(Boolean(room.pinned));
    setShowNewMember(false);
    if (isGroup) {
      setName(room.name);
      setAvatar(room.icon || "👥");
      setGoal(room.runState.goal || "");
      setSharedBrief(room.sharedBrief || "");
    } else if (primaryPersona) {
      setName(primaryPersona.name);
      setAvatar(
        primaryPersona.profileInitialized === false || !primaryPersona.avatar
          ? createRandomPixelAvatar(primaryPersona.name)
          : primaryPersona.avatar,
      );
      setRole(primaryPersona.role || "");
      setBio(primaryPersona.bio || "");
      setSystemPrompt(primaryPersona.systemPrompt || "");
    }
    // Intentionally reset form only when dialog opens or switches room
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, roomId]);

  if (!room) return null;

  const availableToAdd = allPersonas.filter(
    (p) => !room.personas.some((member) => member.id === p.id),
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      if (isGroup) {
        await onSaveGroup({
          roomId: room.id,
          name: name.trim(),
          icon: avatar.trim() || "👥",
          goal: goal.trim(),
          sharedBrief: sharedBrief.trim(),
          pinned,
        });
      } else if (primaryPersona) {
        await onSaveDirectPersona({
          personaId: primaryPersona.id,
          name: name.trim(),
          avatar: avatar.trim() || "✨",
          role: role.trim(),
          bio: bio.trim(),
          systemPrompt: systemPrompt.trim(),
          pinned,
        });
      }
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-40 bg-slate-900/28" />
        <Dialog.Content className="tedcub-dialog-content fixed left-1/2 top-1/2 z-50 max-h-[88vh] w-[92vw] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Dialog.Title className="text-base font-semibold text-slate-900">
                {isGroup ? "群设置与成员收纳" : "人物资料与头像"}
              </Dialog.Title>
              {!isGroup && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                    isUnknownPersona
                      ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80"
                      : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80"
                  }`}
                >
                  {isUnknownPersona ? (
                    <>
                      <Sparkles className="h-3 w-3" />
                      待实质对话定型
                    </>
                  ) : (
                    <>
                      <Lock className="h-3 w-3" />
                      已锁定
                    </>
                  )}
                </span>
              )}
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Avatar & Name Row */}
            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-600">
                {isGroup ? "群名称与图标" : "人物名称与像素头像"}
              </label>

              {isGroup ? (
                <>
                  <div className="flex gap-2">
                    <input
                      value={avatar}
                      onChange={(e) => setAvatar(e.target.value)}
                      className="w-14 rounded-xl border border-slate-200 px-2 py-2 text-center text-lg outline-none focus:border-blue-500"
                    />
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="输入群聊名称"
                      required
                      className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-2">
                    <div className="flex flex-wrap gap-1.5">
                      {GROUP_ICON_PRESETS.map((em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => setAvatar(em)}
                          className={`flex h-7 w-7 items-center justify-center rounded-lg text-sm transition ${
                            avatar === em
                              ? "bg-slate-900 ring-2 ring-slate-900"
                              : "bg-white hover:bg-slate-200/80"
                          }`}
                        >
                          {em}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <PixelAvatarEditor
                    value={isPixelAvatar(avatar) ? avatar : createRandomPixelAvatar(name || "px")}
                    seedHint={name || "px"}
                    onChange={setAvatar}
                  />
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="人名 · 岗位（如：沈知微 · 命名助理）"
                    required
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
                  />
                </>
              )}
            </div>

            {/* Pin Toggle */}
            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5">
              <span className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <Pin className="h-3.5 w-3.5 text-amber-500" />
                置顶在左侧列表顶部
              </span>
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
                className="h-4 w-4 accent-slate-900"
              />
            </label>

            {!isGroup ? (
              <>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    角色定位
                  </label>
                  <input
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    placeholder="由 AI 按具体任务自由拟定，也可自定义"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    人物简介（Bio）
                  </label>
                  <input
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="一句话描述 TA 的专长与风格（保存后永久锁定，AI 不再自动篡改）"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    人设指令（System Prompt）
                  </label>
                  <textarea
                    rows={3}
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    placeholder="定义 TA 的思考方式、沟通风格和专长边界…"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm leading-relaxed outline-none focus:border-blue-500"
                  />
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    群共享 SOP 目标（轻量同步给全员，不转发对话全文）
                  </label>
                  <input
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    placeholder="一句话说明这个群在共同推进什么目标"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    群共享关键决策 / 锚点摘要（可选，几十到几百字）
                  </label>
                  <textarea
                    rows={2}
                    value={sharedBrief}
                    onChange={(e) => setSharedBrief(e.target.value)}
                    placeholder="例如：本周五提审 v1.2；严禁改动支付逻辑；统一使用极简视觉…"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs leading-relaxed outline-none focus:border-blue-500"
                  />
                </div>

                {/* Group Members List */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-600">
                      已收纳成员（{room.personas.length}，移出后单聊记录无损回外层）
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowNewMember((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-blue-600 hover:bg-blue-50"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      <span>新建角色进群</span>
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {room.personas.map((member) => (
                      <div
                        key={member.id}
                        className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <PersonaAvatar
                            avatar={member.avatar}
                            name={member.name}
                            unknown={member.profileInitialized === false}
                            className="h-8 w-8 rounded-lg"
                            emojiClassName="text-base"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-slate-900">
                              {member.name}
                            </div>
                            <div className="truncate text-[11px] text-slate-500">
                              {member.role}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={room.personas.length <= 1}
                          onClick={() => onRemoveMember(room.id, member.id)}
                          title="移出群聊（单聊记录无损放回外层）"
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-rose-600 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                          <span>移出</span>
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Add existing personas */}
                  {availableToAdd.length > 0 && (
                    <div className="pt-1">
                      <div className="mb-1.5 text-[11px] text-slate-500">
                        点击收纳已有角色进群（也可从左侧拖拽或右键归入）：
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {availableToAdd.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => onAddExistingMember(room.id, p.id)}
                            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
                          >
                            <Plus className="h-3 w-3" />
                            <PersonaAvatar
                              avatar={p.avatar}
                              name={p.name}
                              unknown={p.profileInitialized === false}
                              className="h-4 w-4 rounded-sm"
                              emojiClassName="text-[10px]"
                            />
                            <span>{p.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Inline quick-create new persona */}
                  {showNewMember && (
                    <div className="space-y-2 rounded-xl border border-blue-200/80 bg-blue-50/40 p-3">
                      <div className="text-xs font-medium text-slate-800">新建角色并收纳进本群</div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setNewAvatar(createRandomPixelAvatar(newName || "member"))}
                          title="点击随机换一张像素脸"
                          className="h-9 w-9 shrink-0 rounded-lg transition hover:scale-[1.04]"
                        >
                          <PersonaAvatar
                            avatar={newAvatar}
                            className="h-9 w-9 rounded-lg"
                            emojiClassName="text-base"
                          />
                        </button>
                        <input
                          value={newName}
                          onChange={(e) => setNewName(e.target.value)}
                          placeholder="人名 · 角色（如：周牧野 · 增长策略师）"
                          className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none"
                        />
                      </div>
                      <input
                        value={newRole}
                        onChange={(e) => setNewRole(e.target.value)}
                        placeholder="职责定位"
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none"
                      />
                      <input
                        value={newPrompt}
                        onChange={(e) => setNewPrompt(e.target.value)}
                        placeholder="人设指令（可选）"
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowNewMember(false)}
                          className="rounded-lg px-2.5 py-1 text-xs text-slate-500 hover:bg-white"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={!newName.trim()}
                          onClick={async () => {
                            await onCreateAndAddMember(room.id, {
                              name: newName.trim(),
                              role: newRole.trim() || "群成员",
                              avatar: newAvatar.trim() || "🧑‍💻",
                              systemPrompt: newPrompt.trim() || `你是${newName.trim()}，协助本群协作。`,
                            });
                            setNewName("");
                            setNewRole("");
                            setNewPrompt("");
                            setShowNewMember(false);
                          }}
                          className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                        >
                          加入群聊
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {onDissolveGroup && (
                  <div className="rounded-xl border border-amber-200/80 bg-amber-50/50 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="text-[11.5px] text-amber-800">
                        解散群聊会将所有成员的个人单聊记录无损放回左侧外层列表。
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await onDissolveGroup(room);
                          onOpenChange(false);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50"
                      >
                        <Ungroup className="h-3.5 w-3.5" />
                        解散群聊
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  取消
                </button>
              </Dialog.Close>
              <button
                type="submit"
                disabled={saving || !name.trim()}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {saving ? "保存中…" : "保存"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
