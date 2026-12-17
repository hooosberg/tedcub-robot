import React, { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, X } from "lucide-react";
import type { Persona } from "../api";
import { PersonaAvatar } from "./PersonaAvatar";

export function CreateGroupDialog({
  open,
  onOpenChange,
  personas,
  initialPersonaId,
  onCreateGroup,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  personas: Persona[];
  initialPersonaId?: string;
  onCreateGroup: (payload: { name?: string; goal?: string; personaIds: string[] }) => Promise<void>;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupName, setGroupName] = useState("");
  const [goal, setGoal] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      if (initialPersonaId && personas.some((p) => p.id === initialPersonaId)) {
        const second = personas.find((p) => p.id !== initialPersonaId);
        setSelectedIds(second ? [initialPersonaId, second.id] : [initialPersonaId]);
      } else {
        setSelectedIds(personas.slice(0, 2).map((p) => p.id));
      }
      setGroupName("");
      setGoal("");
    }
    // Reset only on dialog open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialPersonaId]);

  const toggle = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) return;
    setSubmitting(true);
    try {
      await onCreateGroup({
        name: groupName.trim() || undefined,
        goal: goal.trim() || undefined,
        personaIds: selectedIds,
      });
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="tedcub-dialog-overlay fixed inset-0 z-40 bg-slate-900/28" />
        <Dialog.Content className="tedcub-dialog-content fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="text-base font-semibold text-slate-900">
              拉人建群
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>
          <p className="mb-4 text-xs text-slate-500">
            语义打包群：勾选搭档即可收纳进同一个群（平时零广播原位续聊，关键节点随时发起「📢 群会审」并行交叉审核）。
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
              {personas.map((p) => {
                const checked = selectedIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggle(p.id)}
                    className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left transition ${
                      checked
                        ? "border-slate-900 bg-slate-50"
                        : "border-slate-200/80 bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PersonaAvatar
                        avatar={p.avatar}
                        name={p.name}
                        unknown={p.profileInitialized === false}
                        className="h-8 w-8 rounded-lg"
                        emojiClassName="text-base"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-slate-900">
                          {p.name}
                        </div>
                        <div className="truncate text-[11px] text-slate-500">
                          {(p.bio && !p.bio.startsWith("由首轮对话初始化") ? p.bio : "") || p.role}
                        </div>
                      </div>
                    </div>
                    <div
                      className={`flex h-5 w-5 items-center justify-center rounded-full border ${
                        checked
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-white"
                      }`}
                    >
                      {checked && <Check className="h-3 w-3" />}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="space-y-2">
              <input
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="群名称（留空则自动用成员名拼接）"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-blue-500"
              />
              <input
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="协作目标（可选）"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-blue-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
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
                disabled={submitting || selectedIds.length === 0}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
              >
                {submitting ? "创建中…" : `建立群聊 (${selectedIds.length}人)`}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
