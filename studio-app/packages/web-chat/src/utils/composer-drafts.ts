import type { ChatAttachment } from "../api";

export const DRAFT_TEXT_PREFIX = "chat_sop_draft_text_";
export const DRAFT_ATTACHMENTS_PREFIX = "chat_sop_draft_attachments_";
export const DRAFT_FALLBACK_KEY = "__draft__";

export function getComposerDraftKey(
  roomId: string | null | undefined,
  draftMode = false,
): string {
  const trimmed = typeof roomId === "string" ? roomId.trim() : "";
  if (draftMode || !trimmed) return DRAFT_FALLBACK_KEY;
  return trimmed;
}

export function isSystemSquadDispatchText(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return /^\[(主线派单|Task Dispatch)(?=[\s·:\]]|$)/i.test(raw.trim());
}

function readStorageSafe(key: string): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStorageSafe(key: string, val: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (val) window.localStorage.setItem(key, val);
    else window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeDraftAttachments(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatAttachment[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Partial<ChatAttachment>;
    if (
      typeof rec.id !== "string" ||
      !rec.id ||
      typeof rec.name !== "string" ||
      typeof rec.mimeType !== "string" ||
      typeof rec.size !== "number" ||
      !Number.isFinite(rec.size) ||
      (rec.kind !== "image" && rec.kind !== "file" && rec.kind !== "folder")
    ) {
      continue;
    }
    if (seen.has(rec.id)) continue;
    seen.add(rec.id);
    out.push({
      id: rec.id,
      name: rec.name,
      mimeType: rec.mimeType,
      size: rec.size,
      kind: rec.kind,
      ...(typeof rec.url === "string" && rec.url ? { url: rec.url } : {}),
      ...(typeof rec.storageName === "string" && rec.storageName
        ? { storageName: rec.storageName }
        : {}),
      ...(typeof rec.localPath === "string" && rec.localPath
        ? { localPath: rec.localPath }
        : {}),
      ...(typeof rec.textExcerpt === "string" && rec.textExcerpt
        ? { textExcerpt: rec.textExcerpt }
        : {}),
    });
  }
  return out;
}

export function readDraftText(
  draftKey: string,
  memory?: Record<string, string>,
): string {
  const storageKey = `${DRAFT_TEXT_PREFIX}${draftKey}`;
  const stored = readStorageSafe(storageKey);
  const val = stored || (memory ? memory[draftKey] || "" : "");
  if (isSystemSquadDispatchText(val)) {
    writeStorageSafe(storageKey, "");
    if (memory) delete memory[draftKey];
    return "";
  }
  if (memory && val) {
    memory[draftKey] = val;
  }
  return val;
}

export function writeDraftText(
  draftKey: string,
  val: string,
  memory?: Record<string, string>,
): void {
  const clean = isSystemSquadDispatchText(val) ? "" : val;
  if (memory) {
    if (clean) memory[draftKey] = clean;
    else delete memory[draftKey];
  }
  writeStorageSafe(`${DRAFT_TEXT_PREFIX}${draftKey}`, clean);
}

export function readDraftAttachments(
  draftKey: string,
  memory?: Record<string, ChatAttachment[]>,
): ChatAttachment[] {
  if (memory && Object.prototype.hasOwnProperty.call(memory, draftKey)) {
    return [...memory[draftKey]];
  }
  const raw = readStorageSafe(`${DRAFT_ATTACHMENTS_PREFIX}${draftKey}`);
  if (!raw) return [];
  try {
    const parsed = sanitizeDraftAttachments(JSON.parse(raw));
    if (memory && parsed.length > 0) {
      memory[draftKey] = parsed;
    }
    return parsed;
  } catch {
    return [];
  }
}

export function writeDraftAttachments(
  draftKey: string,
  attachments: ChatAttachment[],
  memory?: Record<string, ChatAttachment[]>,
): void {
  const clean = sanitizeDraftAttachments(attachments);
  if (memory) {
    if (clean.length > 0) memory[draftKey] = clean;
    else delete memory[draftKey];
  }
  const storageKey = `${DRAFT_ATTACHMENTS_PREFIX}${draftKey}`;
  if (clean.length === 0) {
    writeStorageSafe(storageKey, "");
    return;
  }
  if (writeStorageSafe(storageKey, JSON.stringify(clean))) {
    return;
  }
  // If localStorage quota is tight due to large textExcerpt, persist lightweight metadata + URL
  const compact = clean.map(({ textExcerpt: _drop, ...rest }) => rest);
  writeStorageSafe(storageKey, JSON.stringify(compact));
}

export function clearDraftForKey(
  draftKey: string,
  textMemory?: Record<string, string>,
  attachmentsMemory?: Record<string, ChatAttachment[]>,
): void {
  writeDraftText(draftKey, "", textMemory);
  writeDraftAttachments(draftKey, [], attachmentsMemory);
}
