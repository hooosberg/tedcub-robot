import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface FallbackWorkspaceOptions {
  dataDir: string;
  explicitOverride?: string | null;
  envOverride?: string | null;
  envDocumentsDir?: string | null;
  homeDir?: string;
  platform?: NodeJS.Platform;
  /** When true, lazily creates and verifies the resolved directory, falling back silently on EPERM/EACCES. */
  ensure?: boolean;
}

function expandHomePrefix(raw: string, homeDir: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return path.resolve(homeDir);
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.resolve(homeDir, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

function canReadAndWriteDir(dir: string): boolean {
  try {
    const st = fs.statSync(dir);
    if (!st.isDirectory()) return false;
    // readdirSync catches macOS TCC EPERM even when stat/access looks permissive.
    fs.readdirSync(dir);
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function canCreateUnderNearestAncestor(dir: string): boolean {
  let cursor = path.dirname(dir);
  for (let i = 0; i < 12; i += 1) {
    if (fs.existsSync(cursor)) {
      return canReadAndWriteDir(cursor);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return false;
}

function ensureWritableDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return canReadAndWriteDir(dir);
  } catch {
    return false;
  }
}

function readLinuxXdgDocumentsDir(homeDir: string): string | null {
  const envXdg = process.env.XDG_DOCUMENTS_DIR?.trim();
  if (envXdg) {
    return expandHomePrefix(envXdg.replace(/^\$HOME(?=[/\\]|$)/, homeDir), homeDir);
  }
  try {
    const configHome = process.env.XDG_CONFIG_HOME?.trim() || path.join(homeDir, ".config");
    const userDirsPath = path.join(configHome, "user-dirs.dirs");
    if (!fs.existsSync(userDirsPath)) return null;
    const raw = fs.readFileSync(userDirsPath, "utf8");
    const match = raw.match(/^\s*XDG_DOCUMENTS_DIR=(?:"([^"]+)"|'([^']+)'|([^\r\n#]+))/m);
    const val = (match?.[1] || match?.[2] || match?.[3] || "").trim();
    if (!val) return null;
    const expanded = val.replace(/^\$HOME(?=[/\\]|$)/, homeDir);
    return expandHomePrefix(expanded, homeDir);
  } catch {
    return null;
  }
}

/**
 * Resolves the OS user Documents directory dynamically without hardcoding localized names
 * or brittle drive letters (prefers desktop-shell-provided TEDCUB_USER_DOCUMENTS_DIR).
 */
export function resolvePlatformDocumentsDir(options?: {
  envDocumentsDir?: string | null;
  homeDir?: string;
  platform?: NodeJS.Platform;
}): string {
  const homeDir = path.resolve(options?.homeDir || os.homedir());
  const platform = options?.platform || process.platform;
  const fromEnv = (options?.envDocumentsDir ?? process.env.TEDCUB_USER_DOCUMENTS_DIR)?.trim();
  if (fromEnv) {
    return expandHomePrefix(fromEnv, homeDir);
  }

  if (platform === "linux") {
    const xdg = readLinuxXdgDocumentsDir(homeDir);
    if (xdg) return xdg;
  }

  if (platform === "win32") {
    const localDocs = path.join(homeDir, "Documents");
    if (fs.existsSync(localDocs)) return localDocs;
    const oneDrive = process.env.OneDrive?.trim() || process.env.OneDriveConsumer?.trim();
    if (oneDrive) {
      const odDocs = path.join(oneDrive, "Documents");
      if (fs.existsSync(odDocs)) return odDocs;
    }
    return localDocs;
  }

  return path.join(homeDir, "Documents");
}

/**
 * Resolves Tedcub's user-visible fallback convergence directory when a chat has no bound project,
 * no hot-context match, no explicit workspaceRootDir, and no SOP hub.
 *
 * Order:
 * 1) Explicit override (`TEDCUB_FALLBACK_WORKSPACE_DIR` / config)
 * 2) `<UserDocuments>/Tedcub` (silently falls back if OS privacy/TCC blocks Documents)
 * 3) `~/Tedcub`
 * 4) `<dataDir>/workspace`
 */
export function resolveFallbackWorkspaceDir(options: FallbackWorkspaceOptions): string {
  const homeDir = path.resolve(options.homeDir || os.homedir());
  const docsDir = resolvePlatformDocumentsDir({
    envDocumentsDir: options.envDocumentsDir,
    homeDir,
    platform: options.platform,
  });

  const explicit =
    options.explicitOverride?.trim() ||
    (options.envOverride ?? process.env.TEDCUB_FALLBACK_WORKSPACE_DIR)?.trim() ||
    "";

  const candidates: string[] = [];
  if (explicit) {
    candidates.push(expandHomePrefix(explicit, homeDir));
  }
  candidates.push(path.join(docsDir, "Tedcub"));
  candidates.push(path.join(homeDir, "Tedcub"));
  candidates.push(path.join(path.resolve(options.dataDir), "workspace"));

  const uniqueCandidates = Array.from(new Set(candidates.map((d) => path.resolve(d))));

  if (options.ensure) {
    for (const candidate of uniqueCandidates) {
      if (ensureWritableDir(candidate)) {
        return candidate;
      }
    }
    return uniqueCandidates[0];
  }

  // Peek mode (read-only, zero side effects on disk):
  for (const candidate of uniqueCandidates) {
    if (fs.existsSync(candidate)) {
      if (canReadAndWriteDir(candidate)) return candidate;
      continue;
    }
    if (canCreateUnderNearestAncestor(candidate)) {
      return candidate;
    }
  }

  return uniqueCandidates[0];
}
