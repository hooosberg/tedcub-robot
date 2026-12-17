import React, { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, MessageCircle, Pencil, UserMinus, UserPlus, X } from "lucide-react";
import {
  createRandomPixelAvatar,
  isPixelAvatar,
  type Persona,
} from "../api";
import { isEphemeralSquadPersona } from "../plugins/squad-board";
import { useAppPreferences } from "../preferences";
import { PersonaAvatar, PixelAvatarEditor } from "./PersonaAvatar";
import {
  MANAGER_PRIVILEGE_LINE,
  requestOpenRoom,
  useIsManagerName,
  useSupervisorForPersona,
} from "../utils/manager-registry";

function cleanBio(persona: Persona): string {
  const raw = (persona.bio || "").trim();
  if (raw && !raw.startsWith("由首轮对话初始化")) return raw;
  if (persona.profileInitialized === false) {
    return "默认 AI 搭档 · 随对话推进自然沉淀身份与简介";
  }
  return persona.role || "你的专属 AI 搭档";
}

function displayRole(persona: Persona): string {
  if (persona.profileInitialized === false) return "AI 搭档";
  return persona.role || "AI 搭档";
}

export function PersonaProfileModal({
  open,
  persona,
  onOpenChange,
  onSendMessage,
  onSaveProfile,
  onToggleContacts,
}: {
  open: boolean;
  persona: Persona | null;
  onOpenChange: (open: boolean) => void;
  onSendMessage: (persona: Persona) => void | Promise<void>;
  onSaveProfile: (
    personaId: string,
    payload: { name: string; avatar: string; bio: string; role?: string },
  ) => Promise<void>;
  onToggleContacts?: (persona: Persona, nextInContacts: boolean) => Promise<void>;
}) {
  const { language } = useAppPreferences();
  const isEn = language === "en";
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("");
  const [bio, setBio] = useState("");
  const isManagerPersona = useIsManagerName(persona?.name);
  const supervisor = useSupervisorForPersona(persona?.id);
  const [saving, setSaving] = useState(false);
  const [togglingContacts, setTogglingContacts] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!persona || !open) return;
    setEditing(false);
    setInlineNotice(null);
    setName(persona.name);
    setAvatar(
      persona.profileInitialized === false || !persona.avatar
        ? createRandomPixelAvatar(persona.name)
        : persona.avatar,
    );
    setBio(
      persona.bio && !persona.bio.startsWith("由首轮对话初始化")
        ? persona.bio
        : persona.role || "",
    );
  }, [persona, open]);

  if (!persona) return null;

  const isUnknown = persona.profileInitialized === false;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setInlineNotice(null);
    try {
      const nextAvatar = avatar.trim() || createRandomPixelAvatar(name.trim());
      await onSaveProfile(persona.id, {
        name: name.trim(),
        avatar: nextAvatar,
        bio: bio.trim(),
        role: persona.role || (bio.trim() ? bio.trim().slice(0, 18) : "AI 搭档"),
      });
      setEditing(false);
    } catch (err) {
      setInlineNotice((err as Error).message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-50 bg-slate-900/32" />
        <Dialog.Content className="tedcub-dialog-content fixed left-1/2 top-1/2 z-50 w-[90vw] max-w-[340px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xl">
          {/* Top Right Controls */}
          <div className="flex items-center justify-end gap-1 px-3 pt-3">
            {!editing && (
              <button
                type="button"
                onClick={() => setEditing(true)}
                title="编辑名片"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            )}
            <Dialog.Close asChild>
              <button
                type="button"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          {!editing ? (
            <div className="px-6 pb-6 pt-1">
              {/* WeChat-style Identity Header */}
              <div className="flex items-center gap-3.5">
                <PersonaAvatar
                  avatar={persona.avatar}
                  name={persona.name}
                  unknown={isUnknown}
                  className="h-14 w-14 rounded-2xl"
                  emojiClassName="text-2xl"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <Dialog.Title className="truncate text-[16px] font-semibold text-slate-900">
                      {persona.name}
                    </Dialog.Title>
                    {persona.inContacts !== true && !isUnknown && (
                      <span className="shrink-0 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                        {isEphemeralSquadPersona(persona)
                          ? isEn
                            ? "Temp Member"
                            : "临时群成员"
                          : isEn
                            ? "Not in Contacts"
                            : "未入通讯录"}
                      </span>
                    )}
                  </div>
                  {(!persona.name.includes(displayRole(persona)) || isUnknown) && (
                    <div className="mt-0.5 truncate text-xs text-slate-500">
                      {displayRole(persona)}
                    </div>
                  )}
                  {!isManagerPersona && supervisor && (
                    <div className="mt-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          requestOpenRoom(supervisor.roomId);
                          onOpenChange(false);
                        }}
                        title={isEn ? "Open supervisor chat" : "点击打开该主管对话"}
                        className="inline-flex max-w-full items-center rounded-md bg-rose-50 px-2 py-0.5 text-[10.5px] font-medium text-rose-700 ring-1 ring-rose-200/80 transition hover:bg-rose-100"
                      >
                        <span className="truncate">
                          {isEn ? `Supervisor · ${supervisor.name}` : `主管 · ${supervisor.name}`}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Concise Bio / Conversation Summary */}
              <div className="mt-5 rounded-xl bg-slate-50/90 px-3.5 py-3">
                <div className="mb-1 text-[11px] font-medium text-slate-400">简介</div>
                <p className="text-[13px] leading-relaxed text-slate-700">{cleanBio(persona)}</p>
              </div>

              {/* Primary WeChat Actions: Send Direct Message + Add/Remove Contacts */}
              <div className="mt-5 space-y-2">
                <button
                  type="button"
                  onClick={async () => {
                    setInlineNotice(null);
                    try {
                      await onSendMessage(persona);
                      onOpenChange(false);
                    } catch (err) {
                      setInlineNotice((err as Error).message || "打开私聊失败");
                    }
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>{isEn ? "Send Message" : "发消息"}</span>
                </button>
                {onToggleContacts && !isUnknown && !persona.id.startsWith("persona_host_") && (
                  <button
                    type="button"
                    disabled={togglingContacts}
                    onClick={async () => {
                      const nextVal = persona.inContacts !== true;
                      setTogglingContacts(true);
                      setInlineNotice(null);
                      try {
                        await onToggleContacts(persona, nextVal);
                        setInlineNotice(
                          nextVal
                            ? isEn
                              ? "Added to Contacts"
                              : "已添加到通讯录"
                            : isEn
                              ? "Removed from Contacts"
                              : "已移出通讯录",
                        );
                      } catch (err) {
                        setInlineNotice((err as Error).message || "操作失败");
                      } finally {
                        setTogglingContacts(false);
                      }
                    }}
                    className={`flex w-full items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition disabled:opacity-50 ${
                      persona.inContacts !== true
                        ? "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100/80"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    }`}
                  >
                    {persona.inContacts !== true ? (
                      <>
                        <UserPlus className="h-3.5 w-3.5" />
                        <span>{isEn ? "Add to Contacts" : "添加到通讯录"}</span>
                      </>
                    ) : (
                      <>
                        <UserMinus className="h-3.5 w-3.5" />
                        <span>{isEn ? "Remove from Contacts" : "移出通讯录"}</span>
                      </>
                    )}
                  </button>
                )}
                {inlineNotice && (
                  <p role="status" className="mt-2.5 text-center text-[11.5px] leading-relaxed text-slate-500">
                    {inlineNotice}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <form onSubmit={handleSave} className="space-y-3.5 px-5 pb-5 pt-1">
              <Dialog.Title className="text-sm font-semibold text-slate-900">
                修改身份与简介
              </Dialog.Title>

              <PixelAvatarEditor
                value={isPixelAvatar(avatar) ? avatar : createRandomPixelAvatar(name || persona.name)}
                seedHint={name || persona.name}
                onChange={setAvatar}
              />

              <div>
                <label className="mb-1 block text-xs text-slate-500">称呼（人名 · 角色）</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：沈知微 · 命名助理"
                  required
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-400"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-500">简介</label>
                <textarea
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="一句话说明 TA 的角色定位或当前协作摘要…"
                  className="w-full resize-none rounded-xl border border-slate-200 px-3 py-2 text-xs leading-relaxed text-slate-800 outline-none focus:border-slate-400"
                />
              </div>

              {persona && isManagerPersona && (
                <div className="rounded-xl border border-rose-200/80 bg-rose-50/70 px-3 py-2 text-[11.5px] leading-relaxed text-rose-700">
                  <span className="font-semibold">主管特权</span>
                  <span className="ml-1.5">{MANAGER_PRIVILEGE_LINE}</span>
                </div>
              )}

              {inlineNotice && (
                <p role="status" className="text-[11.5px] leading-relaxed text-slate-500">
                  {inlineNotice}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setInlineNotice(null);
                    setEditing(false);
                  }}
                  className="rounded-xl border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving || !name.trim()}
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{saving ? "保存中…" : "保存"}</span>
                </button>
              </div>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
