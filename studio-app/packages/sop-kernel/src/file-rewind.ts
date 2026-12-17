import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ChatMessage,
  FileMutationAction,
  FileMutationRecord,
  FileMutationSource,
  RewindFileActionResult,
  RewindFilePreviewItem,
} from "./types.js";

export const MAX_REWIND_BACKUP_BYTES = 5 * 1024 * 1024;

const DIRECT_FILE_WRITE_TOOL_RE =
  /^(?:write_file|write_to_file|edit_file|edit|write|replace_file_content|multi_replace_file_content|file_change|create_file|delete_file|remove_file|rename_file|move_file|patch_file|apply_patch|multi_edit|multiedit|notebook_edit|notebookedit|save_file)$/i;

const COMMAND_MUTATION_TOOL_RE = /^(?:run_command|bash|shell|command_execution|terminal)$/i;

export function isDirectFileWriteToolName(toolName: string): boolean {
  return DIRECT_FILE_WRITE_TOOL_RE.test(toolName.trim());
}

export function isMutatingToolName(toolName: string): boolean {
  const clean = toolName.trim();
  return DIRECT_FILE_WRITE_TOOL_RE.test(clean) || COMMAND_MUTATION_TOOL_RE.test(clean);
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_") || "room";
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function computeFileHashIfSmall(absPath: string): string | undefined {
  try {
    const st = fs.lstatSync(absPath);
    if (!st.isFile() || st.size > MAX_REWIND_BACKUP_BYTES) return undefined;
    return sha256Buffer(fs.readFileSync(absPath));
  } catch {
    return undefined;
  }
}

export function shouldSkipRewindTracking(absPath: string, dataDir: string): boolean {
  const norm = path.resolve(absPath).replace(/\\/g, "/");
  const normData = path.resolve(dataDir).replace(/\\/g, "/");
  if (
    norm.startsWith(`${normData}/rewind-backups/`) ||
    norm === `${normData}/rewind-backups` ||
    norm.startsWith(`${normData}/rewind-trash/`) ||
    norm === `${normData}/rewind-trash` ||
    norm === `${normData}/chat.db` ||
    norm.startsWith(`${normData}/chat.db-`)
  ) {
    return true;
  }
  return (
    norm.includes("/.tedcub/") ||
    norm.includes("/.gemini/antigravity/brain/") ||
    norm.includes("/node_modules/") ||
    norm.includes("/.git/")
  );
}

/**
 * Captures a lightweight pre-write snapshot (or marks as `created` if absent) before a file mutation.
 * Never throws: returns `null` only for internal/ignored paths or directories.
 */
export function captureFilePreImage(
  dataDir: string,
  roomId: string,
  rawPath: string,
  source: FileMutationSource,
  toolName?: string,
): FileMutationRecord | null {
  const absPath = path.resolve(rawPath);
  if (shouldSkipRewindTracking(absPath, dataDir)) {
    return null;
  }

  try {
    if (!fs.existsSync(absPath)) {
      return {
        path: absPath,
        action: "created",
        source,
        toolName,
      };
    }

    const st = fs.lstatSync(absPath);
    if (!st.isFile()) {
      return null;
    }

    if (st.size > MAX_REWIND_BACKUP_BYTES) {
      return {
        path: absPath,
        action: "touched",
        source,
        toolName,
      };
    }

    const buf = fs.readFileSync(absPath);
    const preHash = sha256Buffer(buf);
    const backupDir = path.join(dataDir, "rewind-backups", sanitizeId(roomId));
    fs.mkdirSync(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, `${preHash}.bak`);
    if (!fs.existsSync(backupPath)) {
      fs.writeFileSync(backupPath, buf);
    }

    return {
      path: absPath,
      action: "modified",
      backupPath,
      preHash,
      source,
      toolName,
    };
  } catch {
    return {
      path: absPath,
      action: "touched",
      source,
      toolName,
    };
  }
}

/**
 * Deduplicates turn file mutations (preserving earliest pre-edit state per path)
 * and records final end-of-turn hashes for later conflict detection.
 */
export function finalizeTurnFileMutations(
  mutations: FileMutationRecord[],
): FileMutationRecord[] {
  const byPath = new Map<string, FileMutationRecord>();
  for (const mut of mutations) {
    if (!mut?.path) continue;
    const absPath = path.resolve(mut.path);
    if (!byPath.has(absPath)) {
      byPath.set(absPath, {
        ...mut,
        path: absPath,
      });
    }
  }
  const finalized: FileMutationRecord[] = [];
  for (const rec of byPath.values()) {
    const postHash = rec.postHash || computeFileHashIfSmall(rec.path);
    finalized.push({
      ...rec,
      ...(postHash ? { postHash } : {}),
    });
  }
  return finalized;
}

interface CollapsedMutation {
  path: string;
  action: FileMutationAction;
  backupPath?: string;
  preHash?: string;
  latestPostHash?: string;
  source: FileMutationSource;
  toolName?: string;
}

export interface CollapsedFileRewindPlan {
  previewItems: RewindFilePreviewItem[];
  entriesByPath: Map<string, CollapsedMutation>;
}

/**
 * Collapses chronological `fileMutations` across messages about to be withdrawn into
 * the net rollback action per file path (earliest pre-image + latest post-turn hash).
 */
export function collapseFileMutationsForMessages(
  messages: ChatMessage[],
): CollapsedFileRewindPlan {
  const entriesByPath = new Map<string, CollapsedMutation>();

  for (const msg of messages) {
    const list = msg.meta?.fileMutations;
    if (!Array.isArray(list) || list.length === 0) continue;
    for (const raw of list) {
      if (!raw?.path) continue;
      const absPath = path.resolve(raw.path);
      const existing = entriesByPath.get(absPath);
      if (!existing) {
        entriesByPath.set(absPath, {
          path: absPath,
          action: raw.action,
          backupPath: raw.backupPath,
          preHash: raw.preHash,
          latestPostHash: raw.postHash,
          source: raw.source,
          toolName: raw.toolName,
        });
      } else {
        if (raw.postHash) {
          existing.latestPostHash = raw.postHash;
        }
        if (raw.toolName) {
          existing.toolName = raw.toolName;
        }
      }
    }
  }

  const previewItems: RewindFilePreviewItem[] = [];
  for (const entry of entriesByPath.values()) {
    const existsNow = fs.existsSync(entry.path);
    let conflict = false;
    let conflictKind: "modified" | "deleted" | undefined;

    if (entry.latestPostHash) {
      if (!existsNow) {
        conflict = true;
        conflictKind = "deleted";
      } else {
        const diskHash = computeFileHashIfSmall(entry.path);
        if (diskHash && diskHash !== entry.latestPostHash) {
          conflict = true;
          conflictKind = "modified";
        }
      }
    }

    const reversible =
      entry.action === "created"
        ? existsNow
        : entry.action === "modified"
          ? Boolean(entry.backupPath && fs.existsSync(entry.backupPath))
          : false;

    previewItems.push({
      path: entry.path,
      action: entry.action,
      reversible,
      ...(conflict ? { conflict: true, conflictKind } : {}),
      source: entry.source,
      ...(entry.toolName ? { toolName: entry.toolName } : {}),
      existsNow,
    });
  }

  return { previewItems, entriesByPath };
}

function moveFileToSafeTrash(
  dataDir: string,
  roomId: string,
  absPath: string,
  customTrashDir?: string,
): string {
  const uniqueName = `${Date.now()}_${crypto.randomBytes(3).toString("hex")}_${path.basename(absPath)}`;
  const candidates: string[] = [];
  if (customTrashDir) {
    candidates.push(path.join(customTrashDir, uniqueName));
  } else {
    const normAbs = path.resolve(absPath);
    const normTmp = path.resolve(os.tmpdir());
    const isTmpPath =
      normAbs.startsWith(`${normTmp}${path.sep}`) ||
      normAbs.startsWith("/tmp/") ||
      normAbs.startsWith("/private/tmp/");
    if (process.platform === "darwin" && !isTmpPath) {
      candidates.push(path.join(os.homedir(), ".Trash", uniqueName));
    }
    candidates.push(path.join(dataDir, "rewind-trash", sanitizeId(roomId), uniqueName));
  }

  let lastErr: unknown;
  for (const destPath of candidates) {
    try {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      try {
        fs.renameSync(absPath, destPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "EXDEV") {
          fs.copyFileSync(absPath, destPath);
          fs.unlinkSync(absPath);
        } else {
          throw err;
        }
      }
      return destPath;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Failed to move file to trash");
}

export function applyFileRewind(
  dataDir: string,
  roomId: string,
  plan: CollapsedFileRewindPlan,
  revertPaths: string[],
  options?: { trashDir?: string },
): {
  revertedCount: number;
  trashedCount: number;
  restoredCount: number;
  skippedCount: number;
  results: RewindFileActionResult[];
} {
  const wanted = new Set(revertPaths.map((p) => path.resolve(p)));
  const previewByPath = new Map(plan.previewItems.map((item) => [item.path, item]));

  let trashedCount = 0;
  let restoredCount = 0;
  let skippedCount = 0;
  const results: RewindFileActionResult[] = [];

  for (const targetPath of wanted) {
    const entry = plan.entriesByPath.get(targetPath);
    const preview = previewByPath.get(targetPath);
    if (!entry || !preview || !preview.reversible) {
      skippedCount += 1;
      results.push({
        path: targetPath,
        status: "skipped",
        reason: preview ? "No reversible pre-image available" : "File not in rewind scope",
      });
      continue;
    }

    try {
      if (entry.action === "created") {
        if (!fs.existsSync(targetPath)) {
          skippedCount += 1;
          results.push({ path: targetPath, status: "skipped", reason: "File already absent" });
          continue;
        }
        const dest = moveFileToSafeTrash(dataDir, roomId, targetPath, options?.trashDir);
        trashedCount += 1;
        results.push({ path: targetPath, status: "trashed", reason: dest });
      } else if (entry.action === "modified" && entry.backupPath && fs.existsSync(entry.backupPath)) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.copyFileSync(entry.backupPath, targetPath);
        restoredCount += 1;
        results.push({ path: targetPath, status: "restored" });
      } else {
        skippedCount += 1;
        results.push({ path: targetPath, status: "skipped", reason: "Backup missing" });
      }
    } catch (err) {
      results.push({
        path: targetPath,
        status: "error",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    revertedCount: trashedCount + restoredCount,
    trashedCount,
    restoredCount,
    skippedCount,
    results,
  };
}
