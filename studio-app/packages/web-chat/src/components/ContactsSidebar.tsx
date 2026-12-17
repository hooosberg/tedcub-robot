import { createPortal } from "react-dom";
import React, { useEffect, useMemo, useState } from "react";
import { Check, CheckSquare, ChevronDown, ChevronUp, Plus, Search, Trash2, Users, X } from "lucide-react";
import { createRandomPixelAvatar, type Persona, type VirtualRoom } from "../api";
import { isAutoConjuredHostPersona } from "../plugins/squad-board";
import { useAppPreferences } from "../preferences";
import { handleFramelessTopbarMouseDown } from "../shell-bridge";
import type { SelectedContactRef } from "../workspace-state";
import { GroupAvatarGrid, PersonaAvatar } from "./PersonaAvatar";

interface ContactsSidebarProps {
  personas: Persona[];
  rooms: VirtualRoom[];
  selectedContact: SelectedContactRef | null;
  width?: number;
  hideRightBorder?: boolean;
  onSelectContact: (ref: SelectedContactRef) => void;
  onCreatePersona: (payload: { name: string; bio: string; avatar: string }) => Promise<void>;
  onRequestBatchCleanContacts?: (
    payload: { rooms: VirtualRoom[]; personas: Persona[] },
    onDone?: () => void,
  ) => void;
}

const DEFAULT_VISIBLE_GROUPS = 5;
const CONTACTS_PAGE_SIZE = 50;

const ContactPersonaRow = React.memo(function ContactPersonaRow({
  persona,
  active,
  multiSelectMode = false,
  selected = false,
  onSelect,
  onToggleSelect,
  onContextMenu,
}: {
  persona: Persona;
  active: boolean;
  multiSelectMode?: boolean;
  selected?: boolean;
  onSelect: () => void;
  onToggleSelect?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      data-contact-persona-id={persona.id}
      onClick={() => {
        if (multiSelectMode) onToggleSelect?.();
        else onSelect();
      }}
      onContextMenu={onContextMenu}
      className={`flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition ${
        multiSelectMode && selected
          ? "bg-slate-900/[0.06] text-slate-900"
          : !multiSelectMode && active
            ? "tedcub-sidebar-item-active text-slate-900"
            : "text-slate-700 hover:bg-black/[0.04]"
      }`}
    >
      {multiSelectMode && (
        <span
          aria-checked={selected}
          role="checkbox"
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition ${
            selected
              ? "border-slate-900 bg-slate-900 text-white"
              : "border-slate-300 bg-white text-transparent"
          }`}
        >
          <Check className="h-2.5 w-2.5 stroke-[3]" />
        </span>
      )}
      <PersonaAvatar
        avatar={persona.avatar}
        name={persona.name}
        className="h-8 w-8 shrink-0 rounded-[9px]"
        emojiClassName="text-base"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-slate-900">{persona.name}</div>
        {persona.bio && (
          <div className="truncate text-[11px] text-slate-500">{persona.bio}</div>
        )}
      </div>
    </button>
  );
});

/**
 * WeChat-aligned middle column Contacts Directory (Layer 2: Character Management).
 * Lists all followed AI partners and group chats on a frosted translucent surface.
 */
export const ContactsSidebar = React.memo(function ContactsSidebar({
  personas,
  rooms,
  selectedContact,
  width,
  hideRightBorder = false,
  onSelectContact,
  onCreatePersona,
  onRequestBatchCleanContacts,
}: ContactsSidebarProps) {
  const { language, t } = useAppPreferences();
  const [filterText, setFilterText] = useState("");
  const [groupsExpanded, setGroupsExpanded] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(CONTACTS_PAGE_SIZE);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newBio, setNewBio] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createNotice, setCreateNotice] = useState<string | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedGroupIds, setSelectedGroupIds] = useState<Set<string>>(() => new Set());
  const [selectedPersonaIds, setSelectedPersonaIds] = useState<Set<string>>(() => new Set());
  const [contextMenu, setContextMenu] = useState<
    | { x: number; y: number; kind: "room"; room: VirtualRoom }
    | { x: number; y: number; kind: "persona"; persona: Persona }
    | null
  >(null);

  const exitMultiSelect = () => {
    setMultiSelectMode(false);
    setSelectedGroupIds(new Set());
    setSelectedPersonaIds(new Set());
  };

  const toggleGroupId = (id: string) => {
    setSelectedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const togglePersonaId = (id: string) => {
    setSelectedPersonaIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openContextMenu = (
    e: React.MouseEvent,
    target: { kind: "room"; room: VirtualRoom } | { kind: "persona"; persona: Persona },
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 160;
    const menuH = 96;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
    setContextMenu({ ...target, x: Math.max(8, x), y: Math.max(8, y) });
  };

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!multiSelectMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMultiSelectMode(false);
        setSelectedGroupIds(new Set());
        setSelectedPersonaIds(new Set());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [multiSelectMode]);

  useEffect(() => {
    if (!multiSelectMode) return;
    const aliveRooms = new Set(rooms.filter((r) => !r.archived).map((r) => r.id));
    const alivePersonas = new Set(personas.filter((p) => p.inContacts === true).map((p) => p.id));
    setSelectedGroupIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (aliveRooms.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    setSelectedPersonaIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (alivePersonas.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [rooms, personas, multiSelectMode]);

  useEffect(() => {
    setVisibleLimit(CONTACTS_PAGE_SIZE);
  }, [filterText]);

  const q = filterText.trim().toLowerCase();

  // Pure manual Contact Registration: Contacts strictly lists partners explicitly added by the user
  // (`inContacts === true`). Temporary 1v1 chats and group delegates stay out until starred.
  const visiblePersonas = useMemo(() => {
    const regular: Persona[] = [];
    for (const p of personas) {
      if (p.profileInitialized === false) continue;
      if (p.inContacts !== true) continue;
      if (isAutoConjuredHostPersona(p)) continue;
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !(p.role || "").toLowerCase().includes(q) &&
        !(p.bio || "").toLowerCase().includes(q)
      ) {
        continue;
      }
      regular.push(p);
    }
    regular.sort((a, b) => a.name.localeCompare(b.name));
    return regular;
  }, [personas, q]);

  const renderedPersonas = useMemo(
    () => visiblePersonas.slice(0, visibleLimit),
    [visiblePersonas, visibleLimit],
  );
  const remainingPersonasCount = Math.max(0, visiblePersonas.length - renderedPersonas.length);

  const groupRooms = useMemo(() => {
    return rooms
      .filter((r) => r.kind === "group" && !r.archived)
      .filter(
        (r) =>
          !q ||
          r.name.toLowerCase().includes(q) ||
          r.personas.some(
            (p) =>
              p.name.toLowerCase().includes(q) || (p.role || "").toLowerCase().includes(q),
          ),
      );
  }, [rooms, q]);

  const renderedGroupRooms = useMemo(() => {
    if (q || groupsExpanded) return groupRooms;
    return groupRooms.slice(0, DEFAULT_VISIBLE_GROUPS);
  }, [groupRooms, q, groupsExpanded]);
  const hiddenGroupsCount = Math.max(0, groupRooms.length - renderedGroupRooms.length);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim();
    if (!cleanName || submitting) return;
    setSubmitting(true);
    setCreateNotice(null);
    try {
      await onCreatePersona({
        name: cleanName,
        bio: newBio.trim(),
        avatar: createRandomPixelAvatar(cleanName),
      });
      setNewName("");
      setNewBio("");
      setCreateNotice(null);
      setCreating(false);
    } catch (err) {
      setCreateNotice((err as Error).message || "创建失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <aside
      style={width ? { width: `${width}px` } : undefined}
      className={`tedcub-card-sidebar flex h-full shrink-0 flex-col ${
        width ? "" : "w-[256px]"
      } ${hideRightBorder ? "" : "border-r border-slate-900/[0.06]"}`}
    >
      {/* Top 52px Bar: Search + Create Partner `+` (No collapse button) */}
      <div
        onMouseDown={handleFramelessTopbarMouseDown}
        className="flex h-[52px] shrink-0 select-none items-center gap-2 px-3"
      >
        <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-white px-2.5 text-xs ring-1 ring-slate-900/[0.07] focus-within:ring-slate-400">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t("contacts.searchPlaceholder")}
            className="w-full bg-transparent text-slate-700 outline-none placeholder:text-slate-400"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText("")}
              aria-label={language === "en" ? "Clear search" : "清空搜索"}
              className="shrink-0 rounded p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            setCreateNotice(null);
            setCreating((v) => !v);
          }}
          title={t("contacts.newPartner")}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
            creating
              ? "bg-slate-900 text-white shadow-xs"
              : "bg-white text-slate-600 ring-1 ring-slate-900/[0.07] hover:bg-slate-900 hover:text-white"
          }`}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Inline Quick Create Partner Form */}
      {creating && (
        <form
          onSubmit={(e) => void handleCreateSubmit(e)}
          className="mx-3 mb-2 space-y-2 rounded-xl border border-slate-200/90 bg-white p-2.5 shadow-2xs"
        >
          <div className="text-[11px] font-semibold text-slate-700">
            {t("contacts.createTitle")}
          </div>
          <input
            type="text"
            value={newName}
            onChange={(e) => {
              setNewName(e.target.value);
              if (createNotice) setCreateNotice(null);
            }}
            placeholder={t("contacts.createNamePlaceholder")}
            autoFocus
            className="w-full rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-slate-400"
          />
          <input
            type="text"
            value={newBio}
            onChange={(e) => {
              setNewBio(e.target.value);
              if (createNotice) setCreateNotice(null);
            }}
            placeholder={t("contacts.createBioPlaceholder")}
            className="w-full rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-slate-400"
          />
          {createNotice && (
            <p role="status" className="text-[11px] leading-relaxed text-slate-500">
              {createNotice}
            </p>
          )}
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                setCreateNotice(null);
                setCreating(false);
              }}
              className="rounded-lg px-2.5 py-1 text-[11px] text-slate-500 hover:bg-slate-100"
            >
              {t("contacts.cancel")}
            </button>
            <button
              type="submit"
              disabled={!newName.trim() || submitting}
              className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-40"
            >
              {t("contacts.createSubmit")}
            </button>
          </div>
        </form>
      )}

      {/* Scrollable Contacts List */}
      <div className="flex-1 overflow-y-auto px-2.5 pb-4 pt-0.5">
        <div className="min-h-[calc(100%+1px)] space-y-4">
        {/* Group Chats Section */}
        {groupRooms.length > 0 && (
          <section>
            <div className="mb-1 flex items-center gap-1.5 px-2 text-[10.5px] font-medium uppercase tracking-wider text-slate-400">
              <Users className="h-3 w-3" />
              <span>
                {t("contacts.section.groups")} ({groupRooms.length})
              </span>
            </div>
            <div className="space-y-0.5">
              {renderedGroupRooms.map((room) => {
                const active =
                  selectedContact?.kind === "room" && selectedContact.id === room.id;
                const selected = selectedGroupIds.has(room.id);
                return (
                  <button
                    key={room.id}
                    type="button"
                    data-contact-group-id={room.id}
                    onClick={() => {
                      if (multiSelectMode) toggleGroupId(room.id);
                      else onSelectContact({ kind: "room", id: room.id });
                    }}
                    onContextMenu={(e) => openContextMenu(e, { kind: "room", room })}
                    className={`flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition ${
                      multiSelectMode && selected
                        ? "bg-slate-900/[0.06] text-slate-900"
                        : !multiSelectMode && active
                          ? "tedcub-sidebar-item-active text-slate-900"
                          : "text-slate-700 hover:bg-black/[0.04]"
                    }`}
                  >
                    {multiSelectMode && (
                      <span
                        aria-checked={selected}
                        role="checkbox"
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition ${
                          selected
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-300 bg-white text-transparent"
                        }`}
                      >
                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                      </span>
                    )}
                    <GroupAvatarGrid
                      personas={room.personas}
                      fallbackIcon={room.icon}
                      className="h-8 w-8 shrink-0 rounded-[9px]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-slate-900">
                        {room.name}
                      </div>
                      <div className="truncate text-[11px] text-slate-500">
                        {room.personas.length} ·{" "}
                        {room.personas.map((p) => p.name.split(" · ")[0]).join(", ")}
                      </div>
                    </div>
                  </button>
                );
              })}
              {!q && groupRooms.length > DEFAULT_VISIBLE_GROUPS && (
                <button
                  type="button"
                  onClick={() => setGroupsExpanded((prev) => !prev)}
                  className="mt-1 flex w-full items-center justify-center gap-1 rounded-lg border border-slate-200/70 bg-white/60 py-1.5 text-[11.5px] font-medium text-slate-500 transition hover:bg-white hover:text-slate-800"
                >
                  {groupsExpanded ? (
                    <>
                      <ChevronUp className="h-3.5 w-3.5" />
                      <span>{language === "en" ? "Show fewer groups" : "收起群聊"}</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="h-3.5 w-3.5" />
                      <span>
                        {language === "en"
                          ? `Show more groups (+${hiddenGroupsCount})`
                          : `显示更多群聊（还有 ${hiddenGroupsCount} 个）`}
                      </span>
                    </>
                  )}
                </button>
              )}
            </div>
          </section>
        )}

        {/* AI Partners Section */}
        <section>
          <div className="mb-1 px-2 text-[10.5px] font-medium uppercase tracking-wider text-slate-400">
            {t("contacts.section.partners")} ({visiblePersonas.length})
          </div>
          <div className="space-y-0.5">
            {renderedPersonas.map((persona) => (
              <ContactPersonaRow
                key={persona.id}
                persona={persona}
                active={selectedContact?.kind === "persona" && selectedContact.id === persona.id}
                multiSelectMode={multiSelectMode}
                selected={selectedPersonaIds.has(persona.id)}
                onSelect={() => onSelectContact({ kind: "persona", id: persona.id })}
                onToggleSelect={() => togglePersonaId(persona.id)}
                onContextMenu={(e) => openContextMenu(e, { kind: "persona", persona })}
              />
            ))}
            {remainingPersonasCount > 0 && (
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + CONTACTS_PAGE_SIZE)}
                className="mt-1.5 w-full rounded-lg border border-slate-200/70 bg-white/60 py-1.5 text-[11.5px] font-medium text-slate-500 transition hover:bg-white hover:text-slate-800"
              >
                {t("sidebar.showMore")} (+{Math.min(CONTACTS_PAGE_SIZE, remainingPersonasCount)})
              </button>
            )}
            {visiblePersonas.length === 0 && (
              <div className="px-3 py-8 text-center text-[11.5px] leading-relaxed text-slate-400">
                {q
                  ? language === "en"
                    ? "No matching contacts found"
                    : "未找到匹配的常驻搭档"
                  : language === "en"
                    ? "Contacts is strictly manual: toggle “Add to Contacts” in Chat Info or a partner’s profile, or press + above."
                    : "通讯录仅收录手动收藏的常驻搭档：可在聊天详情或搭档名片开启「添加到通讯录」，或点右上角 + 新建。"}
              </div>
            )}
          </div>
        </section>
        </div>
      </div>

      {/* Docked Multi-Select Action Bar */}
      {multiSelectMode && (
        <div
          data-contacts-multiselect-bar="true"
          className="shrink-0 border-t border-slate-200/80 bg-white/95 px-3 py-2.5"
        >
          {(() => {
            const totalSelected = selectedGroupIds.size + selectedPersonaIds.size;
            const totalVisible = groupRooms.length + visiblePersonas.length;
            const allChecked =
              totalVisible > 0 &&
              groupRooms.every((r) => selectedGroupIds.has(r.id)) &&
              visiblePersonas.every((p) => selectedPersonaIds.has(p.id));
            return (
              <>
                <div className="mb-2 flex items-center justify-between text-[11.5px]">
                  <span className="font-medium text-slate-700">
                    {language === "en" ? `${totalSelected} selected` : `已选 ${totalSelected} 项`}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (allChecked) {
                          setSelectedGroupIds(new Set());
                          setSelectedPersonaIds(new Set());
                        } else {
                          setSelectedGroupIds(new Set(groupRooms.map((r) => r.id)));
                          setSelectedPersonaIds(new Set(visiblePersonas.map((p) => p.id)));
                        }
                      }}
                      className="text-slate-600 transition hover:text-slate-900"
                    >
                      {allChecked
                        ? language === "en"
                          ? "Deselect all"
                          : "取消全选"
                        : language === "en"
                          ? "Select all"
                          : "全选"}
                    </button>
                    <span className="text-slate-300">·</span>
                    <button
                      type="button"
                      onClick={exitMultiSelect}
                      className="text-slate-500 transition hover:text-slate-800"
                    >
                      {language === "en" ? "Cancel" : "取消"}
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={totalSelected === 0}
                  onClick={() => {
                    const targetRooms = groupRooms.filter((r) => selectedGroupIds.has(r.id));
                    const targetPersonas = visiblePersonas.filter((p) =>
                      selectedPersonaIds.has(p.id),
                    );
                    if (targetRooms.length === 0 && targetPersonas.length === 0) return;
                    onRequestBatchCleanContacts?.(
                      { rooms: targetRooms, personas: targetPersonas },
                      exitMultiSelect,
                    );
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>
                    {language === "en"
                      ? `Clean up (${totalSelected})`
                      : `批量清理 (${totalSelected})`}
                  </span>
                </button>
              </>
            );
          })()}
        </div>
      )}

      {/* Right-Click Context Menu */}
      {contextMenu && (
        createPortal(
        <div
          role="menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-40 rounded-xl border border-slate-200/90 bg-white/95 p-1 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu;
              setContextMenu(null);
              setMultiSelectMode(true);
              if (target.kind === "room") {
                setSelectedGroupIds((prev) => {
                  const next = new Set(prev);
                  next.add(target.room.id);
                  return next;
                });
              } else {
                setSelectedPersonaIds((prev) => {
                  const next = new Set(prev);
                  next.add(target.persona.id);
                  return next;
                });
              }
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 transition hover:bg-slate-100"
          >
            <CheckSquare className="h-3.5 w-3.5 text-slate-500" />
            <span>{language === "en" ? "Select multiple" : "多选"}</span>
          </button>
          <div className="my-1 h-px bg-slate-100" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu;
              setContextMenu(null);
              if (target.kind === "room") {
                onRequestBatchCleanContacts?.({ rooms: [target.room], personas: [] });
              } else {
                onRequestBatchCleanContacts?.({ rooms: [], personas: [target.persona] });
              }
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-600 transition hover:bg-rose-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>
              {contextMenu.kind === "room"
                ? language === "en"
                  ? "Delete group"
                  : "删除群聊"
                : language === "en"
                  ? "Remove contact"
                  : "移出通讯录"}
            </span>
          </button>
        </div>,
        document.body,
      )
      )}
    </aside>
  );
});
