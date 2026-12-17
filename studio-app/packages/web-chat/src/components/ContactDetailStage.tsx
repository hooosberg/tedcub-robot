import {
  isManagerRoom,
  MANAGER_PRIVILEGE_LINE,
  requestOpenRoom,
  requestToggleManager,
  resolveSupervisorForRoom,
} from "../utils/manager-registry";
import React, { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  Check,
  Menu,
  MessageSquare,
  PanelLeft,
  PanelRight,
  Pencil,
  Shuffle,
  UserMinus,
  UserPlus,
  Users,
} from "lucide-react";
import { createRandomPixelAvatar, type Persona, type VirtualRoom } from "../api";
import { useAppPreferences } from "../preferences";
import { handleFramelessTopbarMouseDown } from "../shell-bridge";
import type { SelectedContactRef } from "../workspace-state";
import { GroupAvatarGrid, PersonaAvatar } from "./PersonaAvatar";

interface ContactDetailStageProps {
  selectedContact: SelectedContactRef | null;
  personas: Persona[];
  rooms: VirtualRoom[];
  onSelectContact: (ref: SelectedContactRef) => void;
  onMessagePersona: (persona: Persona) => Promise<void>;
  onOpenRoom: (room: VirtualRoom) => Promise<void>;
  onUnfollowPersona: (persona: Persona) => Promise<void>;
  onTogglePersonaContacts?: (persona: Persona, nextInContacts: boolean) => Promise<void>;
  onDeleteGroupRoom: (room: VirtualRoom) => void;
  onSavePersonaProfile: (
    personaId: string,
    payload: { name: string; avatar: string; bio: string; role?: string },
  ) => Promise<void>;
  leftSidebarCollapsed?: boolean;
  onExpandLeftSidebar?: () => void;
  onToggleMobileSidebar?: () => void;
  rightPaneOpen?: boolean;
  onToggleRightPane?: () => void;
}

/**
 * WeChat-aligned Contact & Group Detail Stage (Floating Card Interior).
 * Layer 2 Character Management: edit profile, start messaging (with fresh 0-context if chat was deleted),
 * or Unfollow to release the character cleanly into Settings -> Trash.
 */
export function ContactDetailStage({
  selectedContact,
  personas,
  rooms,
  onSelectContact,
  onMessagePersona,
  onOpenRoom,
  onUnfollowPersona,
  onTogglePersonaContacts,
  onDeleteGroupRoom,
  onSavePersonaProfile,
  leftSidebarCollapsed = false,
  onExpandLeftSidebar,
  onToggleMobileSidebar,
  rightPaneOpen = false,
  onToggleRightPane,
}: ContactDetailStageProps) {
  const { language, t } = useAppPreferences();
  const isEn = language === "en";
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [roleDraft, setRoleDraft] = useState("");
  const [bioDraft, setBioDraft] = useState("");
  const [avatarDraft, setAvatarDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmUnfollow, setConfirmUnfollow] = useState(false);
  const [unfollowing, setUnfollowing] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const selectedPersona =
    selectedContact?.kind === "persona"
      ? personas.find((p) => p.id === selectedContact.id) || null
      : null;

  const selectedRoom =
    selectedContact?.kind === "room"
      ? rooms.find((r) => r.id === selectedContact.id) || null
      : null;

  useEffect(() => {
    setEditing(false);
    setConfirmUnfollow(false);
    setActionNotice(null);
    if (selectedPersona) {
      setNameDraft(selectedPersona.name);
      setRoleDraft(selectedPersona.role || "");
      setBioDraft(selectedPersona.bio || "");
      setAvatarDraft(selectedPersona.avatar);
    }
  }, [selectedPersona?.id, selectedRoom?.id]);

  const topBar = (
    <header
      onMouseDown={handleFramelessTopbarMouseDown}
      className="flex h-[52px] shrink-0 select-none items-center justify-between gap-2 border-b border-slate-200/65 bg-white pl-5 pr-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        {onToggleMobileSidebar && (
          <button
            type="button"
            onClick={onToggleMobileSidebar}
            title={t("chat.openMobileSidebar")}
            aria-label={t("chat.openMobileSidebar")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 md:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>
        )}
        {leftSidebarCollapsed && onExpandLeftSidebar && (
          <button
            type="button"
            onClick={onExpandLeftSidebar}
            title={t("chat.openLeftSidebar")}
            aria-label={t("chat.openLeftSidebar")}
            className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 md:flex"
          >
            <PanelLeft className="h-[15px] w-[15px]" />
          </button>
        )}
        <span className="truncate text-[13.5px] font-medium text-slate-600">{t("contacts.title")}</span>
      </div>
      {!rightPaneOpen && onToggleRightPane && (
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onToggleRightPane}
            title={t("chat.openRightPane")}
            aria-label={t("chat.openRightPane")}
            aria-pressed={false}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <PanelRight className="h-[15px] w-[15px]" />
          </button>
        </div>
      )}
    </header>
  );

  // Empty overview state
  if (!selectedPersona && !selectedRoom) {
    return (
      <div className="flex h-full flex-1 flex-col bg-white">
        {topBar}
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
            <Users className="h-6 w-6" />
          </div>
          <h2 className="text-sm font-semibold text-slate-800">{t("contacts.emptyStageTitle")}</h2>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500">
            {t("contacts.emptyStageDesc")}
          </p>
        </div>
      </div>
    );
  }

  // Group Detail Card
  if (selectedRoom) {
    return (
      <div className="flex h-full flex-1 flex-col overflow-hidden bg-white">
        {topBar}
        <div className="flex-1 overflow-y-auto px-6 py-10">
          <div className="min-h-[calc(100%+1px)]">
          <div className="mx-auto max-w-lg rounded-2xl border border-slate-200/75 bg-slate-50/40 p-7">
            <div className="flex items-center gap-4 border-b border-slate-200/60 pb-6">
              <GroupAvatarGrid
                personas={selectedRoom.personas}
                fallbackIcon={selectedRoom.icon}
                className="h-16 w-16 shrink-0 rounded-2xl"
              />
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-lg font-semibold text-slate-900">
                  {selectedRoom.name}
                </h1>
                <p className="mt-1 text-xs text-slate-500">
                  {t("contacts.membersLabel")}: {selectedRoom.personas.length}
                </p>
              </div>
            </div>

            {(selectedRoom.sharedBrief || selectedRoom.runState.goal) && (
              <div className="mt-5 space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  {t("contacts.sharedBriefLabel")}
                </div>
                <p className="text-xs leading-relaxed text-slate-700">
                  {selectedRoom.sharedBrief || selectedRoom.runState.goal}
                </p>
              </div>
            )}

            <div className="mt-5 space-y-2">
              <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                {t("contacts.membersLabel")}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {selectedRoom.personas.map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() => onSelectContact({ kind: "persona", id: member.id })}
                    className="flex items-center gap-2 rounded-xl border border-slate-200/75 bg-white px-2.5 py-2 text-left transition hover:bg-slate-50"
                  >
                    <PersonaAvatar
                      avatar={member.avatar}
                      name={member.name}
                      className="h-7 w-7 shrink-0 rounded-lg"
                      emojiClassName="text-sm"
                    />
                    <span className="truncate text-xs font-medium text-slate-800">
                      {member.name}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Bottom WeChat-style Action Row */}
            <div className="mt-7 flex items-center justify-center gap-3 border-t border-slate-200/60 pt-6">
              <button
                type="button"
                onClick={async () => {
                  setActionNotice(null);
                  try {
                    await onOpenRoom(selectedRoom);
                  } catch (err) {
                    setActionNotice((err as Error).message || "打开会话失败");
                  }
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-medium text-white shadow-xs transition hover:bg-slate-800"
              >
                <MessageSquare className="h-4 w-4" />
                <span>{t("contacts.openGroup")}</span>
              </button>
              <button
                type="button"
                onClick={() => onDeleteGroupRoom(selectedRoom)}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
              >
                <UserMinus className="h-4 w-4" />
                <span>{t("sidebar.delete")}</span>
              </button>
            </div>
            {actionNotice && (
              <p role="status" className="mt-3 text-center text-[11.5px] leading-relaxed text-slate-500">
                {actionNotice}
              </p>
            )}
          </div>
          </div>
        </div>
      </div>
    );
  }

  // Persona Detail Card (WeChat Contacts Style)
  const persona = selectedPersona!;
  const directRoom =
    rooms.find(
      (r) =>
        r.kind !== "group" &&
        (r.primaryPersonaId === persona.id || r.personas[0]?.id === persona.id),
    ) || null;
  const directSupervisor = directRoom ? resolveSupervisorForRoom(directRoom, rooms) : null;
  const isChatCleared = Boolean(directRoom?.archived && directRoom?.clearedAt);
  const memberGroups = rooms.filter(
    (r) => r.kind === "group" && !r.archived && r.personas.some((p) => p.id === persona.id),
  );

  const handleSave = async () => {
    if (!nameDraft.trim() || saving) return;
    setSaving(true);
    setActionNotice(null);
    try {
      await onSavePersonaProfile(persona.id, {
        name: nameDraft.trim(),
        role: roleDraft.trim() || persona.role,
        bio: bioDraft.trim(),
        avatar: avatarDraft || persona.avatar,
      });
      setEditing(false);
    } catch (err) {
      setActionNotice((err as Error).message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmUnfollow = async () => {
    if (unfollowing) return;
    setUnfollowing(true);
    setActionNotice(null);
    try {
      await onUnfollowPersona(persona);
      setConfirmUnfollow(false);
    } catch (err) {
      setActionNotice((err as Error).message || "取消关注失败");
    } finally {
      setUnfollowing(false);
    }
  };

  return (
    <div className="flex h-full flex-1 flex-col overflow-hidden bg-white">
      {topBar}
      <div className="flex-1 overflow-y-auto px-6 py-10">
        <div className="min-h-[calc(100%+1px)]">
        <div className="mx-auto max-w-lg rounded-2xl border border-slate-200/75 bg-slate-50/35 p-7">
          {/* Header: Large Pixel Avatar + Name + Role */}
          <div className="flex items-start gap-4 border-b border-slate-200/60 pb-6">
            <div className="relative shrink-0">
              <PersonaAvatar
                avatar={editing ? avatarDraft : persona.avatar}
                name={persona.name}
                className="h-16 w-16 rounded-2xl ring-1 ring-slate-200/80"
                emojiClassName="text-3xl"
              />
              {editing && (
                <button
                  type="button"
                  onClick={() =>
                    setAvatarDraft(createRandomPixelAvatar(`${persona.id}_${Date.now()}`))
                  }
                  title="Randomize avatar"
                  className="absolute -bottom-1.5 -right-1.5 flex h-6 w-6 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 shadow-xs hover:bg-slate-50"
                >
                  <Shuffle className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="min-w-0 flex-1">
              {editing ? (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900 outline-none focus:border-slate-400"
                  />
                  <input
                    type="text"
                    value={roleDraft}
                    onChange={(e) => setRoleDraft(e.target.value)}
                    placeholder={t("contacts.roleLabel")}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 outline-none focus:border-slate-400"
                  />
                </div>
              ) : (
                <>
                  <h1 className="truncate text-lg font-semibold text-slate-900">{persona.name}</h1>
                  {persona.role && (
                    <p className="mt-1 text-xs text-slate-500">{persona.role}</p>
                  )}
                </>
              )}
            </div>
          </div>

          {isChatCleared && (
            <div className="mt-5 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs leading-relaxed text-slate-600">
              {t("contacts.chatClearedHint")}
            </div>
          )}

          {/* Profile Info Rows */}
          <div className="mt-5 space-y-4 text-xs">
            <div className="grid grid-cols-[84px_1fr] items-start gap-3">
              <span className="text-slate-400">{t("contacts.bioLabel")}</span>
              {editing ? (
                <textarea
                  value={bioDraft}
                  onChange={(e) => setBioDraft(e.target.value)}
                  rows={3}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-slate-400"
                />
              ) : (
                <p className="leading-relaxed text-slate-700">{persona.bio || "—"}</p>
              )}
            </div>

            {directRoom && (
              <div className="grid grid-cols-[84px_1fr] items-start gap-3">
                <span className="text-slate-400">身份</span>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium ${
                      isManagerRoom(directRoom)
                        ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {isManagerRoom(directRoom) ? "主管" : "员工"}
                  </span>
                  {directSupervisor && (
                    <button
                      type="button"
                      onClick={() => {
                        const supRoom = rooms.find((r) => r.id === directSupervisor.roomId);
                        const supPid = supRoom?.primaryPersonaId || supRoom?.personas[0]?.id;
                        if (supPid && personas.some((p) => p.id === supPid)) {
                          onSelectContact({ kind: "persona", id: supPid });
                        } else {
                          requestOpenRoom(directSupervisor.roomId);
                        }
                      }}
                      title={isEn ? "View supervisor" : "点击查看当前主管"}
                      className="inline-flex max-w-[200px] items-center rounded-md bg-rose-50 px-2 py-0.5 text-[11.5px] font-medium text-rose-700 ring-1 ring-rose-200/80 transition hover:bg-rose-100"
                    >
                      <span className="truncate">
                        {isEn ? `Supervisor · ${directSupervisor.name}` : `主管 · ${directSupervisor.name}`}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => requestToggleManager(directRoom)}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-[11.5px] text-slate-600 transition hover:bg-slate-50"
                  >
                    {isManagerRoom(directRoom) ? "降为员工" : "升为主管"}
                  </button>
                </div>
              </div>
            )}

            {directRoom && isManagerRoom(directRoom) && (
              <div className="grid grid-cols-[84px_1fr] items-start gap-3">
                <span className="text-slate-400">特权</span>
                <p className="leading-relaxed text-rose-700">{MANAGER_PRIVILEGE_LINE}</p>
              </div>
            )}

            {memberGroups.length > 0 && (
              <div className="grid grid-cols-[84px_1fr] items-start gap-3">
                <span className="text-slate-400">{t("contacts.groupsLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {memberGroups.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onSelectContact({ kind: "room", id: g.id })}
                      className="rounded-lg border border-slate-200/80 bg-white px-2 py-1 text-[11.5px] text-slate-700 transition hover:bg-slate-50"
                    >
                      {g.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {persona.systemPrompt && !editing && (
              <div className="grid grid-cols-[84px_1fr] items-start gap-3">
                <span className="text-slate-400">{t("contacts.promptLabel")}</span>
                <p className="line-clamp-3 leading-relaxed text-slate-500">
                  {persona.systemPrompt}
                </p>
              </div>
            )}
          </div>

          {/* Bottom Action Bar: Message | Edit Profile | Unfollow */}
          <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5 border-t border-slate-200/60 pt-6">
            {editing ? (
              <>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  {t("contacts.cancel")}
                </button>
                <button
                  type="button"
                  disabled={saving || !nameDraft.trim()}
                  onClick={() => void handleSave()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{t("contacts.save")}</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    setActionNotice(null);
                    try {
                      await onMessagePersona(persona);
                    } catch (err) {
                      setActionNotice((err as Error).message || "打开私聊失败");
                    }
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-medium text-white shadow-xs transition hover:bg-slate-800"
                >
                  <MessageSquare className="h-4 w-4" />
                  <span>{t("contacts.sendMessage")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActionNotice(null);
                    setEditing(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>{t("contacts.editProfile")}</span>
                </button>
                {persona.inContacts !== true && onTogglePersonaContacts ? (
                  <button
                    type="button"
                    onClick={async () => {
                      setActionNotice(null);
                      try {
                        await onTogglePersonaContacts(persona, true);
                        setActionNotice(isEn ? "Added to Contacts" : "已添加到通讯录");
                      } catch (err) {
                        setActionNotice((err as Error).message || "操作失败");
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-medium text-blue-700 transition hover:bg-blue-100/80"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    <span>{isEn ? "Add to Contacts" : "添加到通讯录"}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setActionNotice(null);
                      setConfirmUnfollow(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200/80 bg-white px-4 py-2.5 text-xs font-medium text-rose-600 transition hover:bg-rose-50"
                  >
                    <UserMinus className="h-3.5 w-3.5" />
                    <span>{t("contacts.unfollow")}</span>
                  </button>
                )}
              </>
            )}
          </div>
          {actionNotice && (
            <p role="status" className="mt-3 text-center text-[11.5px] leading-relaxed text-slate-500">
              {actionNotice}
            </p>
          )}
        </div>
        </div>
      </div>

      {/* Unfollow Confirmation Dialog */}
      <Dialog.Root open={confirmUnfollow} onOpenChange={setConfirmUnfollow}>
        <Dialog.Portal>
          <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-50 bg-slate-900/32" />
          <Dialog.Content className="tedcub-dialog-content fixed left-1/2 top-1/2 z-50 w-[90vw] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl outline-none">
            <div className="mb-3 flex items-center gap-2.5 text-rose-600">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-50">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <Dialog.Title className="text-base font-semibold text-slate-900">
                {t("contacts.unfollowTitle")}
              </Dialog.Title>
            </div>
            <p className="mb-5 text-xs leading-relaxed text-slate-600">
              {t("contacts.unfollowDesc")}
            </p>
            {actionNotice && (
              <p role="status" className="mb-4 text-[11.5px] leading-relaxed text-slate-500">
                {actionNotice}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  {t("contacts.cancel")}
                </button>
              </Dialog.Close>
              <button
                type="button"
                disabled={unfollowing}
                onClick={() => void handleConfirmUnfollow()}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {t("contacts.unfollowConfirm")}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
