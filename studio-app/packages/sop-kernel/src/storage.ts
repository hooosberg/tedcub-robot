import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isProgrammaticWaitTask } from "./scheduler.js";
import {
  buildMessageSearchSnippet,
  parseChatSearchQuery,
} from "./search.js";
import type {
  ChatArchiveStats,
  ChatAttachment,
  ChatDatasetRecord,
  ChatMessage,
  ChatRoomKind,
  ExecutionStep,
  GlobalMessageSearchHit,
  GlobalMessageSearchResult,
  GlobalMessageSearchRoomGroup,
  InflightTurnRecord,
  PagedDatasetResult,
  PagedTrashResult,
  Persona,
  ScheduledTask,
  ScheduledTaskStatus,
  SquadDispatchRunRecord,
  TaskPlanStep,
  TrailEntry,
  TrailSign,
  TrashCharacterItem,
  VirtualRoom,
} from "./types.js";

function sanitizeFilename(name: string): string {
  const base = path.basename(name || "file").replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
  return base.slice(0, 80) || "file";
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function formatMessagePreview(
  msg: {
    role?: string;
    content?: string;
    personaName?: string;
    attachments?: ChatAttachment[];
  },
  isGroup = false,
): string {
  const raw = String(msg.content || "");
  const cleaned = raw
    .replace(/```[a-zA-Z0-9_-]*\s*\n?/g, " ")
    .replace(/```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[图片]")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*[-*_]{3,}\s*$/gm, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/`+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  let body = cleaned;
  if (!body && msg.attachments && msg.attachments.length > 0) {
    const first = msg.attachments[0];
    if (first.kind === "image") {
      body = msg.attachments.length > 1 ? `[图片] ×${msg.attachments.length}` : "[图片]";
    } else if (first.kind === "folder") {
      body = `[文件夹] ${first.name}`;
    } else {
      body = `[文件] ${first.name}`;
    }
  }
  if (!body) return "";

  const clipped = body.length > 96 ? `${body.slice(0, 96).trimEnd()}…` : body;
  if (isGroup && msg.role === "assistant" && msg.personaName) {
    return `${msg.personaName}：${clipped}`;
  }
  return clipped;
}

export interface DatasetQueryOptions {
  query?: string;
  roomId?: string;
  since?: string;
  until?: string;
  beforeTs?: number;
  beforeId?: string;
  windowHours?: number;
  limit?: number;
  includeDeleted?: boolean;
}

export interface RoomMessagesWindowOptions {
  beforeTs?: number;
  beforeId?: string;
  limit?: number;
  windowHours?: number;
  minCreatedTsExclusive?: number | null;
}

export class LocalSopStorage {
  private readonly roomsDir: string;
  private readonly uploadsDir: string;
  private readonly trailsPath: string;
  private readonly personasPath: string;
  private readonly workspacePath: string;
  private readonly dbPath: string;
  private readonly db: DatabaseSync;

  constructor(private readonly dataDir: string) {
    this.roomsDir = path.join(dataDir, "rooms");
    this.uploadsDir = path.join(dataDir, "uploads");
    this.trailsPath = path.join(dataDir, "trails.log");
    this.personasPath = path.join(dataDir, "personas.json");
    this.workspacePath = path.join(dataDir, "sop-workspace.yaml");
    this.dbPath = path.join(dataDir, "chat.db");

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.uploadsDir, { recursive: true });

    this.db = new DatabaseSync(this.dbPath);
    // Single-file mode so users can migrate/backup by copying data/chat.db alone,
    // tuned with generous page cache + mmap so 100k+ message index queries stay sub-millisecond.
    this.db.exec("PRAGMA journal_mode = DELETE;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA cache_size = -16000;");
    this.db.exec("PRAGMA temp_store = MEMORY;");
    this.db.exec("PRAGMA mmap_size = 67108864;");
    this.db.exec("PRAGMA foreign_keys = OFF;");
    this.initSchema();
    this.migrateLegacyJsonIfNeeded();

    if (!fs.existsSync(this.trailsPath)) {
      const header = [
        "# Tedcub Trails Log (SOP.md v0.3 4-column format)",
        "# Format: YYYY-MM-DD | <+|-|x|~|!> | <target_id> | <note>",
        `${new Date().toISOString().slice(0, 10)} | x | legacy-spam-channel | 示例硬抑制目标：禁止自动触发，用于验证 Tool-Guard 拦截`,
        `${new Date().toISOString().slice(0, 10)} | + | sop-native-middleware | 进程内直调零 MCP 损耗，状态实时同步`,
      ].join("\n") + "\n";
      fs.writeFileSync(this.trailsPath, header, "utf8");
    }

    if (!fs.existsSync(this.workspacePath)) {
      const wsYaml = [
        'workspace_version: "0.3"',
        'name: "tedcub-robot-sandbox"',
        'trails_file: "trails.log"',
        'runs_dir: "runs"',
        "masters: []",
        "registry: {}",
        "mounts: {}",
      ].join("\n") + "\n";
      fs.writeFileSync(this.workspacePath, wsYaml, "utf8");
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS personas (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        avatar TEXT NOT NULL,
        role TEXT NOT NULL,
        bio TEXT NOT NULL DEFAULT '',
        system_prompt TEXT NOT NULL DEFAULT '',
        accent_color TEXT NOT NULL DEFAULT '#2563EB',
        profile_initialized INTEGER NOT NULL DEFAULT 1,
        in_contacts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );

      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'direct',
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        icon TEXT NOT NULL DEFAULT '✨',
        primary_persona_id TEXT,
        parent_group_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        pinned_at TEXT,
        hidden INTEGER NOT NULL DEFAULT 0,
        hidden_at TEXT,
        latest_topic_summary TEXT,
        shared_brief TEXT,
        active_persona_id TEXT NOT NULL,
        active_segment_id TEXT NOT NULL,
        room_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        cleared_at TEXT,
        cleared_ts INTEGER,
        last_message_preview TEXT
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        segment_id TEXT NOT NULL,
        role TEXT NOT NULL,
        persona_id TEXT,
        persona_name TEXT,
        persona_avatar TEXT,
        content TEXT NOT NULL,
        attachments_json TEXT,
        meta_json TEXT,
        estimated_tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        created_ts INTEGER NOT NULL,
        deleted_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_messages_room_seg
        ON messages(room_id, segment_id, created_ts);
      CREATE INDEX IF NOT EXISTS idx_messages_room_created
        ON messages(room_id, created_ts);
      CREATE INDEX IF NOT EXISTS idx_messages_created
        ON messages(created_ts);
      CREATE INDEX IF NOT EXISTS idx_messages_room_active_ts
        ON messages(room_id, deleted_at, created_ts DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_active_ts
        ON messages(deleted_at, created_ts DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_room_seg_active_ts
        ON messages(room_id, segment_id, deleted_at, created_ts DESC);
      CREATE INDEX IF NOT EXISTS idx_rooms_active
        ON rooms(deleted_at, pinned, updated_at);

      CREATE TABLE IF NOT EXISTS rewind_history (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        target_message_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        message_ids_json TEXT NOT NULL,
        prev_room_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        undone_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_rewind_room
        ON rewind_history(room_id, created_at);

      CREATE TABLE IF NOT EXISTS squad_runs (
        key TEXT PRIMARY KEY,
        source_room_id TEXT NOT NULL,
        group_room_id TEXT,
        phase TEXT NOT NULL,
        record_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_squad_runs_group
        ON squad_runs(group_room_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_squad_runs_updated
        ON squad_runs(updated_at DESC);

      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        status TEXT NOT NULL,
        next_run_ts INTEGER,
        task_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_due
        ON scheduled_tasks(status, next_run_ts);
      CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_room
        ON scheduled_tasks(room_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS inflight_turns (
        room_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        segment_id TEXT NOT NULL,
        user_text TEXT NOT NULL,
        partial_text TEXT NOT NULL DEFAULT '',
        steps_json TEXT,
        plan_json TEXT,
        persona_id TEXT,
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_inflight_turns_status
        ON inflight_turns(status, updated_at DESC);
    `);

    this.ensurePersonasColumns();
    this.ensureRoomsColumns();
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_rooms_trash
        ON rooms(deleted_at, cleared_at, updated_at DESC);
    `);
  }

  private ensurePersonasColumns(): void {
    const cols = this.db.prepare("PRAGMA table_info(personas)").all() as Array<{ name: string }>;
    const existing = new Set(cols.map((c) => String(c.name)));
    if (!existing.has("in_contacts")) {
      // Pure manual Contact Registration: existing personas start unregistered (0)
      // while all existing Messages sidebar chats remain intact; users manually star
      // their permanent partners into Contacts with one click.
      this.db.exec("ALTER TABLE personas ADD COLUMN in_contacts INTEGER NOT NULL DEFAULT 0;");
    }
  }

  private ensureRoomsColumns(): void {
    const cols = this.db.prepare("PRAGMA table_info(rooms)").all() as Array<{ name: string }>;
    const existing = new Set(cols.map((c) => String(c.name)));
    if (!existing.has("cleared_at")) {
      this.db.exec("ALTER TABLE rooms ADD COLUMN cleared_at TEXT;");
    }
    if (!existing.has("cleared_ts")) {
      this.db.exec("ALTER TABLE rooms ADD COLUMN cleared_ts INTEGER;");
    }
    if (!existing.has("last_message_preview")) {
      this.db.exec("ALTER TABLE rooms ADD COLUMN last_message_preview TEXT;");
    }
  }

  private migrateLegacyJsonIfNeeded(): void {
    const roomCountRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM rooms").get() as {
      cnt: number;
    };
    const personaCountRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM personas").get() as {
      cnt: number;
    };

    if (personaCountRow.cnt === 0 && fs.existsSync(this.personasPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.personasPath, "utf8"));
        if (Array.isArray(parsed)) {
          for (const raw of parsed as Persona[]) {
            if (raw?.id) this.upsertPersona(this.normalizePersona(raw));
          }
        }
      } catch {
        // ignore corrupt legacy personas.json
      }
    }

    if (roomCountRow.cnt === 0 && fs.existsSync(this.roomsDir)) {
      const entries = fs.readdirSync(this.roomsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const metaPath = path.join(this.roomsDir, entry.name, "room.json");
        if (!fs.existsSync(metaPath)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as VirtualRoom;
          if (!parsed?.id) continue;
          const room = this.normalizeRoom(parsed);
          this.saveRoom(room);

          // Import all segments/*.jsonl messages idempotently
          const segDir = path.join(this.roomsDir, entry.name, "segments");
          if (fs.existsSync(segDir)) {
            const segFiles = fs.readdirSync(segDir).filter((f) => f.endsWith(".jsonl"));
            for (const sf of segFiles) {
              const raw = fs.readFileSync(path.join(segDir, sf), "utf8").trim();
              if (!raw) continue;
              for (const line of raw.split("\n")) {
                if (!line.trim()) continue;
                try {
                  const msg = JSON.parse(line) as ChatMessage;
                  if (msg?.id) {
                    this.appendMessage(room.id, msg);
                  }
                } catch {
                  // skip corrupted line
                }
              }
            }
          }
        } catch {
          // ignore malformed legacy room
        }
      }
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore already closed
    }
  }

  getDataDir(): string {
    return this.dataDir;
  }

  getDbPath(): string {
    return this.dbPath;
  }

  getWorkspacePath(): string {
    return this.workspacePath;
  }

  private normalizePersona(p: Persona): Persona {
    if (typeof p.profileInitialized !== "boolean") {
      p.profileInitialized = true;
    }
    if (typeof p.inContacts !== "boolean") {
      p.inContacts = false;
    }
    return p;
  }

  private normalizeRoom(room: VirtualRoom): VirtualRoom {
    if (!room.kind) {
      room.kind = room.personas.length > 1 ? "group" : "direct";
    }
    if (room.kind === "direct" && !room.primaryPersonaId && room.personas[0]) {
      room.primaryPersonaId = room.personas[0].id;
    }
    if (typeof room.pinned !== "boolean") {
      room.pinned = false;
    }
    if (typeof room.archived !== "boolean") {
      room.archived = false;
    }
    if (typeof room.preventSleep !== "boolean") {
      room.preventSleep = false;
    }
    room.personas = room.personas.map((p) => this.normalizePersona(p));
    return room;
  }

  private rowToPersona(row: Record<string, any>): Persona {
    const systemPrompt = String(row.system_prompt || "");
    const id = String(row.id);
    const inContacts =
      row.in_contacts === undefined || row.in_contacts === null
        ? false
        : Boolean(row.in_contacts);
    return {
      id,
      name: String(row.name),
      avatar: String(row.avatar),
      role: String(row.role),
      bio: String(row.bio || ""),
      systemPrompt,
      accentColor: String(row.accent_color || "#2563EB"),
      profileInitialized: Boolean(row.profile_initialized),
      inContacts,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private upsertPersona(p: Persona, deletedAt: string | null = null): void {
    const normalized = this.normalizePersona({ ...p });
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO personas (
          id, name, avatar, role, bio, system_prompt, accent_color,
          profile_initialized, in_contacts, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          avatar = excluded.avatar,
          role = excluded.role,
          bio = excluded.bio,
          system_prompt = excluded.system_prompt,
          accent_color = excluded.accent_color,
          profile_initialized = excluded.profile_initialized,
          in_contacts = excluded.in_contacts,
          updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at`,
      )
      .run(
        normalized.id,
        normalized.name,
        normalized.avatar,
        normalized.role,
        normalized.bio || "",
        normalized.systemPrompt || "",
        normalized.accentColor || "#2563EB",
        normalized.profileInitialized ? 1 : 0,
        normalized.inContacts === true ? 1 : 0,
        normalized.createdAt || now,
        normalized.updatedAt || now,
        deletedAt,
      );
  }

  loadPersonas(includeDeleted = false): Persona[] {
    const sql = includeDeleted
      ? "SELECT * FROM personas ORDER BY created_at ASC"
      : "SELECT * FROM personas WHERE deleted_at IS NULL ORDER BY created_at ASC";
    const rows = this.db.prepare(sql).all() as Record<string, any>[];
    return rows.map((r) => this.rowToPersona(r));
  }

  savePersonas(personas: Persona[]): void {
    const now = new Date().toISOString();
    const keepIds = new Set(personas.map((p) => p.id));
    const existing = this.db
      .prepare("SELECT id FROM personas WHERE deleted_at IS NULL")
      .all() as Array<{ id: string }>;

    this.db.exec("BEGIN");
    try {
      for (const p of personas) {
        this.upsertPersona(p, null);
      }
      // Soft-delete personas removed from active list so archive recovery can still restore them
      const softDelStmt = this.db.prepare(
        "UPDATE personas SET deleted_at = ?, updated_at = ? WHERE id = ?",
      );
      for (const row of existing) {
        if (!keepIds.has(row.id)) {
          softDelStmt.run(now, now, row.id);
        }
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  softDeletePersona(personaId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE personas SET deleted_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, personaId);
  }

  restorePersona(personaId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE personas SET deleted_at = NULL, updated_at = ? WHERE id = ?")
      .run(now, personaId);
  }

  private rowToRoom(row: Record<string, any>): VirtualRoom | null {
    const parsed = safeParseJson<VirtualRoom | null>(row.room_json, null);
    if (!parsed) return null;
    parsed.pinned = Boolean(row.pinned);
    parsed.pinnedAt = row.pinned_at || undefined;
    parsed.archived = Boolean(row.hidden);
    parsed.archivedAt = row.hidden_at || undefined;
    parsed.clearedAt = row.cleared_at || undefined;
    parsed.clearedTs =
      row.cleared_ts !== null && row.cleared_ts !== undefined && Number.isFinite(Number(row.cleared_ts))
        ? Number(row.cleared_ts)
        : undefined;
    parsed.deletedAt = row.deleted_at || undefined;
    parsed.updatedAt = String(row.updated_at || parsed.updatedAt);
    if (typeof row.last_message_preview === "string") {
      parsed.lastMessagePreview = row.last_message_preview || undefined;
    }
    return this.normalizeRoom(parsed);
  }

  private computeLatestPreviewForRoom(room: VirtualRoom): string | undefined {
    const minTs = typeof room.clearedTs === "number" && Number.isFinite(room.clearedTs) ? room.clearedTs : null;
    const row = (
      minTs !== null
        ? this.db
            .prepare(
              `SELECT role, persona_name, content, attachments_json
               FROM messages
               WHERE room_id = ? AND deleted_at IS NULL AND created_ts > ? AND role IN ('user', 'assistant')
               ORDER BY created_ts DESC, rowid DESC
               LIMIT 1`,
            )
            .get(room.id, minTs)
        : this.db
            .prepare(
              `SELECT role, persona_name, content, attachments_json
               FROM messages
               WHERE room_id = ? AND deleted_at IS NULL AND role IN ('user', 'assistant')
               ORDER BY created_ts DESC, rowid DESC
               LIMIT 1`,
            )
            .get(room.id)
    ) as Record<string, any> | undefined;

    if (!row) return undefined;
    const attachments = safeParseJson<ChatAttachment[] | undefined>(
      row.attachments_json,
      undefined,
    );
    const isGroup = room.kind === "group" || room.personas.length > 1;
    const preview = formatMessagePreview(
      {
        role: String(row.role || ""),
        personaName: row.persona_name ? String(row.persona_name) : undefined,
        content: String(row.content || ""),
        attachments,
      },
      isGroup,
    );
    return preview || undefined;
  }

  private hydrateLastMessageForRoom(room: VirtualRoom, hasCachedColumn = false): VirtualRoom {
    if (hasCachedColumn) return room;
    const preview = this.computeLatestPreviewForRoom(room);
    room.lastMessagePreview = preview;
    try {
      this.db
        .prepare("UPDATE rooms SET last_message_preview = ? WHERE id = ?")
        .run(preview ?? "", room.id);
    } catch {
      // non-critical cache backfill
    }
    return room;
  }

  /**
   * O(1) cached preview hydration for room lists: avoids full-table ROW_NUMBER() scans
   * over 100k+ messages. Any legacy room lacking cached `last_message_preview` is backfilled
   * once via an indexed LIMIT 1 query on `idx_messages_room_active_ts`.
   */
  private hydrateLastMessagesBatch(rooms: VirtualRoom[], uncachedRoomIds: Set<string>): void {
    if (rooms.length === 0 || uncachedRoomIds.size === 0) return;
    const updateStmt = this.db.prepare("UPDATE rooms SET last_message_preview = ? WHERE id = ?");
    for (const room of rooms) {
      if (!uncachedRoomIds.has(room.id)) continue;
      const preview = this.computeLatestPreviewForRoom(room);
      room.lastMessagePreview = preview;
      try {
        updateStmt.run(preview ?? "", room.id);
      } catch {
        // non-critical cache backfill
      }
    }
  }

  /**
   * Keeps embedded `room.personas[i]` (and 1-on-1 `room.name` / `room.icon`) strictly synchronized
   * with the authoritative `personas` table so reloads never revert manual renames or contact flags.
   */
  private syncLiveInContacts(rooms: VirtualRoom[]): void {
    if (rooms.length === 0) return;
    const rows = this.db
      .prepare(
        "SELECT id, name, avatar, role, bio, profile_initialized, in_contacts FROM personas",
      )
      .all() as Array<{
      id: string;
      name: string | null;
      avatar: string | null;
      role: string | null;
      bio: string | null;
      profile_initialized: number | null;
      in_contacts: number | null;
    }>;
    if (rows.length === 0) return;
    const map = new Map<
      string,
      {
        name?: string;
        avatar?: string;
        role?: string;
        bio?: string;
        profileInitialized?: boolean;
        inContacts: boolean;
      }
    >();
    for (const r of rows) {
      map.set(String(r.id), {
        name: r.name?.trim() || undefined,
        avatar: r.avatar?.trim() || undefined,
        role: typeof r.role === "string" ? r.role : undefined,
        bio: typeof r.bio === "string" ? r.bio : undefined,
        profileInitialized:
          r.profile_initialized === null || r.profile_initialized === undefined
            ? undefined
            : Boolean(r.profile_initialized),
        inContacts: Boolean(r.in_contacts),
      });
    }
    for (const room of rooms) {
      for (const p of room.personas) {
        const live = map.get(p.id);
        if (!live) continue;
        p.inContacts = live.inContacts;
        if (live.name) p.name = live.name;
        if (live.avatar) p.avatar = live.avatar;
        if (live.role !== undefined) p.role = live.role;
        if (live.bio !== undefined) p.bio = live.bio;
        if (live.profileInitialized !== undefined) {
          p.profileInitialized = live.profileInitialized;
        }
      }
      if ((room.kind || "direct") === "direct") {
        const primaryId = room.primaryPersonaId || room.personas[0]?.id;
        const livePrimary = primaryId ? map.get(primaryId) : undefined;
        if (livePrimary?.name) {
          room.name = livePrimary.name;
        }
        if (livePrimary?.avatar) {
          room.icon = livePrimary.avatar;
        }
      }
    }
  }

  listRooms(options?: { includeDeleted?: boolean }): VirtualRoom[] {
    const sql = options?.includeDeleted
      ? "SELECT * FROM rooms"
      : "SELECT * FROM rooms WHERE deleted_at IS NULL";
    const rows = this.db.prepare(sql).all() as Record<string, any>[];
    const rooms: VirtualRoom[] = [];
    const uncached = new Set<string>();
    for (const row of rows) {
      const room = this.rowToRoom(row);
      if (room) {
        if (row.last_message_preview === null || row.last_message_preview === undefined) {
          uncached.add(room.id);
        }
        rooms.push(room);
      }
    }
    this.hydrateLastMessagesBatch(rooms, uncached);
    this.syncLiveInContacts(rooms);
    return rooms.sort((a, b) => {
      const aPin = a.pinned ? 1 : 0;
      const bPin = b.pinned ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      if (a.pinned && b.pinned) {
        const aTs = Math.max(Date.parse(a.updatedAt || "") || 0, Date.parse(a.pinnedAt || "") || 0);
        const bTs = Math.max(Date.parse(b.updatedAt || "") || 0, Date.parse(b.pinnedAt || "") || 0);
        if (bTs !== aTs) return bTs - aTs;
      }
      const aUpdated = Date.parse(a.updatedAt || "") || 0;
      const bUpdated = Date.parse(b.updatedAt || "") || 0;
      if (bUpdated !== aUpdated) return bUpdated - aUpdated;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  listDeletedRooms(): TrashCharacterItem[] {
    return this.listRecoverableTrashPaged({ limit: 50 }).deletedRooms;
  }

  /**
   * Returns true when a hidden direct room is strictly an internal untouched squad sub-room
   * (never directly opened by the user), which should stay silent rather than cluttering Trash.
   */
  private isUntouchedSquadSubRoom(room: VirtualRoom): boolean {
    if (room.kind !== "direct") return false;
    if (room.userInitiatedDirect) return false;
    if (room.parentGroupId) return true;
    const primary =
      room.personas.find((p) => p.id === room.primaryPersonaId) || room.personas[0];
    if (!primary) return false;
    return (
      primary.id.startsWith("persona_host_") ||
      (primary.systemPrompt || "").includes("<!-- tedcub:squad-delegate -->")
    );
  }

  /**
   * Keyset-paginated Trash list organized 1-to-1 by Character / Room.
   * Includes:
   * - Unfollowed / soft-deleted rooms (`deleted_at IS NOT NULL`)
   * - Rooms whose visible chat was hidden/cleared into Trash (`cleared_at IS NOT NULL`)
   * - Legacy standalone hidden rooms (`hidden = 1`, excluding untouched internal squad sub-rooms)
   *   so no user-visible chat ever becomes an unrecoverable ghost room.
   */
  listRecoverableTrashPaged(options?: { beforeTs?: number; limit?: number }): PagedTrashResult {
    const limit = Math.min(50, Math.max(1, options?.limit ?? 50));
    const beforeIso =
      typeof options?.beforeTs === "number" && Number.isFinite(options.beforeTs)
        ? new Date(options.beforeTs).toISOString()
        : null;

    const allCandidateRows = this.db
      .prepare(
        `SELECT r.*, COALESCE(r.deleted_at, r.cleared_at, r.hidden_at, r.updated_at) AS trash_sort_at
         FROM rooms r
         WHERE r.deleted_at IS NOT NULL
            OR r.cleared_at IS NOT NULL
            OR (r.hidden = 1 AND r.parent_group_id IS NULL)
         ORDER BY trash_sort_at DESC, r.rowid DESC`,
      )
      .all() as Record<string, any>[];

    const recoverableRows: Array<{
      row: Record<string, any>;
      room: VirtualRoom;
      trashReason: TrashCharacterItem["trashReason"];
      trashedAt: string;
    }> = [];

    for (const row of allCandidateRows) {
      const room = this.rowToRoom(row);
      if (!room) continue;
      const isLegacyHiddenOnly = !row.deleted_at && !row.cleared_at && Boolean(row.hidden);
      if (isLegacyHiddenOnly && this.isUntouchedSquadSubRoom(room)) {
        continue;
      }
      const trashReason: TrashCharacterItem["trashReason"] = row.deleted_at
        ? "unfollowed"
        : row.cleared_at
          ? "chat_cleared"
          : "hidden";
      const trashedAt = String(
        row.trash_sort_at || row.deleted_at || row.cleared_at || row.hidden_at || row.updated_at,
      );
      recoverableRows.push({ row, room, trashReason, trashedAt });
    }

    const totalCount = recoverableRows.length;
    const filtered = beforeIso
      ? recoverableRows.filter((item) => item.trashedAt < beforeIso)
      : recoverableRows;

    const hasMore = filtered.length > limit;
    const pageItems = hasMore ? filtered.slice(0, limit) : filtered;
    const countStmt = this.db.prepare(
      "SELECT COUNT(*) AS cnt FROM messages WHERE room_id = ? AND deleted_at IS NULL",
    );

    const deletedRooms: TrashCharacterItem[] = pageItems.map(({ room, trashReason, trashedAt }) => {
      const msgRow = countStmt.get(room.id) as { cnt: number } | undefined;
      return {
        ...room,
        messageCount: Number(msgRow?.cnt || 0),
        trashReason,
        trashedAt,
      };
    });

    const last = deletedRooms[deletedRooms.length - 1];
    const nextBeforeTs = hasMore && last ? Date.parse(last.trashedAt) || null : null;
    return {
      deletedRooms,
      hasMore,
      nextBeforeTs,
      totalCount,
    };
  }

  loadRoom(roomId: string, includeDeleted = false): VirtualRoom | null {
    const sql = includeDeleted
      ? "SELECT * FROM rooms WHERE id = ?"
      : "SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL";
    const row = this.db.prepare(sql).get(roomId) as Record<string, any> | undefined;
    if (!row) return null;
    const room = this.rowToRoom(row);
    if (!room) return null;
    this.syncLiveInContacts([room]);
    const hasCached = row.last_message_preview !== null && row.last_message_preview !== undefined;
    return this.hydrateLastMessageForRoom(room, hasCached);
  }

  saveRoom(room: VirtualRoom): void {
    const normalized = this.normalizeRoom({ ...room });
    const now = new Date().toISOString();
    const jsonStr = JSON.stringify(normalized);
    const previewToStore =
      normalized.lastMessagePreview !== undefined ? normalized.lastMessagePreview : "";
    this.db
      .prepare(
        `INSERT INTO rooms (
          id, kind, name, description, icon, primary_persona_id, parent_group_id,
          pinned, pinned_at, hidden, hidden_at, latest_topic_summary, shared_brief,
          active_persona_id, active_segment_id, room_json, created_at, updated_at,
          deleted_at, cleared_at, cleared_ts, last_message_preview
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          kind = excluded.kind,
          name = excluded.name,
          description = excluded.description,
          icon = excluded.icon,
          primary_persona_id = excluded.primary_persona_id,
          parent_group_id = excluded.parent_group_id,
          pinned = excluded.pinned,
          pinned_at = excluded.pinned_at,
          hidden = excluded.hidden,
          hidden_at = excluded.hidden_at,
          latest_topic_summary = excluded.latest_topic_summary,
          shared_brief = excluded.shared_brief,
          active_persona_id = excluded.active_persona_id,
          active_segment_id = excluded.active_segment_id,
          room_json = excluded.room_json,
          updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at,
          cleared_at = excluded.cleared_at,
          cleared_ts = excluded.cleared_ts,
          last_message_preview = excluded.last_message_preview`,
      )
      .run(
        normalized.id,
        normalized.kind || "direct",
        normalized.name,
        normalized.description || "",
        normalized.icon || "✨",
        normalized.primaryPersonaId || null,
        normalized.parentGroupId || null,
        normalized.pinned ? 1 : 0,
        normalized.pinnedAt || null,
        normalized.archived ? 1 : 0,
        normalized.archivedAt || null,
        normalized.latestTopicSummary || null,
        normalized.sharedBrief || null,
        normalized.activePersonaId,
        normalized.activeSegmentId,
        jsonStr,
        normalized.createdAt || now,
        normalized.updatedAt || now,
        normalized.deletedAt || null,
        normalized.clearedAt || null,
        normalized.clearedTs ?? null,
        previewToStore,
      );
  }

  /** Soft-deletes room so chat history remains recoverable inside chat.db archive. */
  deleteRoom(roomId: string): boolean {
    const existing = this.loadRoom(roomId, false);
    if (!existing) return false;
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE rooms SET deleted_at = ?, pinned = 0, pinned_at = NULL, updated_at = ? WHERE id = ?",
      )
      .run(now, now, roomId);
    return true;
  }

  restoreRoom(roomId: string): VirtualRoom | null {
    const existing = this.loadRoom(roomId, true);
    if (!existing) return null;
    const now = new Date().toISOString();
    existing.deletedAt = undefined;
    existing.archived = false;
    existing.archivedAt = undefined;
    existing.clearedAt = undefined;
    existing.clearedTs = undefined;
    if (existing.kind === "direct") {
      existing.userInitiatedDirect = true;
    }
    existing.updatedAt = now;

    // Also restore primary persona and room personas if they were soft-deleted (unfollowed)
    if (existing.primaryPersonaId) {
      this.restorePersona(existing.primaryPersonaId);
    }
    for (const p of existing.personas) {
      this.restorePersona(p.id);
    }

    // Recompute last message preview from full restored history
    existing.lastMessagePreview = this.computeLatestPreviewForRoom(existing);
    this.saveRoom(existing);
    return this.loadRoom(roomId, false);
  }

  purgeRoom(roomId: string): boolean {
    const existing = this.loadRoom(roomId, true);
    if (!existing) return false;
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM messages WHERE room_id = ?").run(roomId);
      this.db.prepare("DELETE FROM rooms WHERE id = ?").run(roomId);
      this.db.exec("COMMIT");
      return true;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  appendMessage(roomId: string, message: ChatMessage): void {
    const createdTs = Date.parse(message.createdAt) || Date.now();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO messages (
          id, room_id, segment_id, role, persona_id, persona_name, persona_avatar,
          content, attachments_json, meta_json, estimated_tokens, created_at, created_ts, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        message.id,
        roomId,
        message.segmentId,
        message.role,
        message.personaId || null,
        message.personaName || null,
        message.personaAvatar || null,
        message.content,
        message.attachments && message.attachments.length > 0
          ? JSON.stringify(message.attachments)
          : null,
        message.meta ? JSON.stringify(message.meta) : null,
        message.estimatedTokens || 0,
        message.createdAt,
        createdTs,
      );
  }

  private rowToMessage(row: Record<string, any>): ChatMessage {
    const attachments = safeParseJson<ChatAttachment[] | undefined>(
      row.attachments_json,
      undefined,
    );
    const meta = safeParseJson<ChatMessage["meta"] | undefined>(row.meta_json, undefined);
    const msg: ChatMessage = {
      id: String(row.id),
      segmentId: String(row.segment_id),
      role: row.role as ChatMessage["role"],
      content: String(row.content),
      createdAt: String(row.created_at),
      estimatedTokens: Number(row.estimated_tokens || 0),
    };
    if (row.persona_id) msg.personaId = String(row.persona_id);
    if (row.persona_name) msg.personaName = String(row.persona_name);
    if (row.persona_avatar) msg.personaAvatar = String(row.persona_avatar);
    if (attachments && attachments.length > 0) msg.attachments = attachments;
    if (meta) msg.meta = meta;
    return msg;
  }

  loadSegmentMessages(
    roomId: string,
    segmentId: string,
    minCreatedTsExclusive?: number | null,
  ): ChatMessage[] {
    const rows = (
      typeof minCreatedTsExclusive === "number" && Number.isFinite(minCreatedTsExclusive)
        ? this.db
            .prepare(
              `SELECT * FROM messages
               WHERE room_id = ? AND segment_id = ? AND deleted_at IS NULL AND created_ts > ?
               ORDER BY created_ts ASC, rowid ASC`,
            )
            .all(roomId, segmentId, minCreatedTsExclusive)
        : this.db
            .prepare(
              `SELECT * FROM messages
               WHERE room_id = ? AND segment_id = ? AND deleted_at IS NULL
               ORDER BY created_ts ASC, rowid ASC`,
            )
            .all(roomId, segmentId)
    ) as Record<string, any>[];
    return rows.map((r) => this.rowToMessage(r));
  }

  loadRoomMessages(
    roomId: string,
    limit = 50,
    minCreatedTsExclusive?: number | null,
  ): ChatMessage[] {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = (
      typeof minCreatedTsExclusive === "number" && Number.isFinite(minCreatedTsExclusive)
        ? this.db
            .prepare(
              `SELECT * FROM (
                 SELECT rowid AS _rowid, * FROM messages
                 WHERE room_id = ? AND deleted_at IS NULL AND created_ts > ?
                 ORDER BY created_ts DESC, rowid DESC
                 LIMIT ?
               ) ORDER BY created_ts ASC, _rowid ASC`,
            )
            .all(roomId, minCreatedTsExclusive, safeLimit)
        : this.db
            .prepare(
              `SELECT * FROM (
                 SELECT rowid AS _rowid, * FROM messages
                 WHERE room_id = ? AND deleted_at IS NULL
                 ORDER BY created_ts DESC, rowid DESC
                 LIMIT ?
               ) ORDER BY created_ts ASC, _rowid ASC`,
            )
            .all(roomId, safeLimit)
    ) as Record<string, any>[];
    return rows.map((r) => this.rowToMessage(r));
  }

  /**
   * 24-hour day-bucket + 50-item keyset cursor pagination for room message streams.
   * Guarantees O(log N) index range scans even when a single room exceeds 100,000+ messages.
   */
  queryRoomMessagesWindow(
    roomId: string,
    options: RoomMessagesWindowOptions = {},
  ): {
    messages: ChatMessage[];
    hasMoreOlder: boolean;
    nextBeforeTs: number | null;
    nextBeforeId: string | null;
    windowStartIso: string | null;
    windowEndIso: string | null;
  } {
    const limit = Math.min(100, Math.max(1, options.limit ?? 50));
    const hasExplicitWindow =
      typeof options.windowHours === "number" &&
      Number.isFinite(options.windowHours) &&
      options.windowHours > 0;
    const windowMs = hasExplicitWindow ? options.windowHours! * 3600 * 1000 : null;
    const minTs =
      typeof options.minCreatedTsExclusive === "number" &&
      Number.isFinite(options.minCreatedTsExclusive)
        ? options.minCreatedTsExclusive
        : null;

    let beforeRowId: number | null = null;
    const hasCursor =
      typeof options.beforeTs === "number" && Number.isFinite(options.beforeTs);
    if (hasCursor && options.beforeId) {
      const refRow = this.db
        .prepare("SELECT rowid AS _rowid FROM messages WHERE room_id = ? AND id = ?")
        .get(roomId, options.beforeId) as { _rowid?: number } | undefined;
      if (refRow && typeof refRow._rowid === "number") {
        beforeRowId = refRow._rowid;
      }
    }

    // Step 1: Locate the anchor timestamp (latest message strictly before cursor, or latest overall)
    const anchorClauses = ["room_id = ?", "deleted_at IS NULL"];
    const anchorParams: Array<string | number> = [roomId];
    if (minTs !== null) {
      anchorClauses.push("created_ts > ?");
      anchorParams.push(minTs);
    }
    if (hasCursor) {
      if (beforeRowId !== null) {
        anchorClauses.push("(created_ts < ? OR (created_ts = ? AND rowid < ?))");
        anchorParams.push(options.beforeTs!, options.beforeTs!, beforeRowId);
      } else {
        anchorClauses.push("created_ts < ?");
        anchorParams.push(options.beforeTs!);
      }
    }

    const anchorRow = this.db
      .prepare(
        `SELECT created_ts FROM messages
         WHERE ${anchorClauses.join(" AND ")}
         ORDER BY created_ts DESC, rowid DESC
         LIMIT 1`,
      )
      .get(...anchorParams) as { created_ts?: number } | undefined;

    if (!anchorRow || !Number.isFinite(Number(anchorRow.created_ts))) {
      return {
        messages: [],
        hasMoreOlder: false,
        nextBeforeTs: null,
        nextBeforeId: null,
        windowStartIso: null,
        windowEndIso: null,
      };
    }

    const anchorTs = Number(anchorRow.created_ts);
    const windowStartTs = windowMs !== null ? anchorTs - windowMs : null;

    // Step 2: Fetch up to `limit` messages strictly before cursor.
    // Default (no windowHours) uses seamless count-based pagination across days;
    // explicit windowHours > 0 keeps backward-compatible day-bucket windowing.
    const pageClauses =
      windowStartTs !== null ? [...anchorClauses, "created_ts >= ?"] : [...anchorClauses];
    const pageParams =
      windowStartTs !== null ? [...anchorParams, windowStartTs, limit] : [...anchorParams, limit];

    const descRows = this.db
      .prepare(
        `SELECT rowid AS _rowid, * FROM messages
         WHERE ${pageClauses.join(" AND ")}
         ORDER BY created_ts DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...pageParams) as Record<string, any>[];

    if (descRows.length === 0) {
      return {
        messages: [],
        hasMoreOlder: false,
        nextBeforeTs: null,
        nextBeforeId: null,
        windowStartIso: null,
        windowEndIso: null,
      };
    }

    // Oldest message in this returned batch is the last item of descRows
    const oldestRow = descRows[descRows.length - 1];
    const oldestTs = Number(oldestRow.created_ts);
    const oldestRowId = Number(oldestRow._rowid);
    const oldestId = String(oldestRow.id);

    // Step 3: O(log N) check whether any visible message exists strictly before oldestRow
    const olderCheckClauses = [
      "room_id = ?",
      "deleted_at IS NULL",
      "(created_ts < ? OR (created_ts = ? AND rowid < ?))",
    ];
    const olderCheckParams: Array<string | number> = [roomId, oldestTs, oldestTs, oldestRowId];
    if (minTs !== null) {
      olderCheckClauses.push("created_ts > ?");
      olderCheckParams.push(minTs);
    }
    const olderExists = this.db
      .prepare(
        `SELECT 1 AS has_older FROM messages
         WHERE ${olderCheckClauses.join(" AND ")}
         LIMIT 1`,
      )
      .get(...olderCheckParams);

    const hasMoreOlder = Boolean(olderExists);
    const messages = descRows.reverse().map((r) => this.rowToMessage(r));

    return {
      messages,
      hasMoreOlder,
      nextBeforeTs: hasMoreOlder ? oldestTs : null,
      nextBeforeId: hasMoreOlder ? oldestId : null,
      windowStartIso: new Date(
        Math.max(windowStartTs ?? oldestTs, minTs ?? 0),
      ).toISOString(),
      windowEndIso: new Date(anchorTs).toISOString(),
    };
  }

  /** Direct SQLite search within a room (supports multi-keyword AND + natural date parsing). */
  searchRoomMessages(
    roomId: string,
    query: string,
    limit = 50,
    minCreatedTsExclusive?: number | null,
    now?: Date,
  ): ChatMessage[] {
    const parsed = parseChatSearchQuery(query, now);
    if (parsed.keywords.length === 0 && parsed.sinceTs === null && parsed.untilTs === null) {
      return [];
    }
    const safeLimit = Math.min(50, Math.max(1, limit));
    const clauses = ["room_id = ?", "deleted_at IS NULL", "role IN ('user', 'assistant')"];
    const params: Array<string | number> = [roomId];
    if (typeof minCreatedTsExclusive === "number" && Number.isFinite(minCreatedTsExclusive)) {
      clauses.push("created_ts > ?");
      params.push(minCreatedTsExclusive);
    }
    if (parsed.sinceTs !== null) {
      clauses.push("created_ts >= ?");
      params.push(parsed.sinceTs);
    }
    if (parsed.untilTs !== null) {
      clauses.push("created_ts <= ?");
      params.push(parsed.untilTs);
    }
    for (const kw of parsed.keywords) {
      clauses.push("(LOWER(content) LIKE ? OR LOWER(COALESCE(persona_name, '')) LIKE ?)");
      const like = `%${kw.toLowerCase()}%`;
      params.push(like, like);
    }
    params.push(safeLimit);
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE ${clauses.join(" AND ")}
         ORDER BY created_ts DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params) as Record<string, any>[];
    return rows.map((r) => this.rowToMessage(r));
  }

  /**
   * WeChat-grade cross-room chat history search in SQLite.
   * Supports natural dates ("今天", "昨天", "12月9日", "2026-12-09", "最近7天")
   * combined with multi-keyword AND matching, grouped by room with centered snippets.
   */
  searchGlobalMessages(options: {
    query: string;
    roomId?: string;
    limitRooms?: number;
    maxHitsPerRoom?: number;
    excludedRoomIds?: Set<string>;
    clearedTsByRoom?: Map<string, number>;
    now?: Date;
  }): GlobalMessageSearchResult {
    const parsed = parseChatSearchQuery(options.query, options.now);
    if (parsed.keywords.length === 0 && parsed.sinceTs === null && parsed.untilTs === null) {
      return {
        query: parsed.raw,
        parsed,
        totalHits: 0,
        groups: [],
      };
    }

    const limitRooms = Math.min(40, Math.max(1, options.limitRooms ?? 20));
    const maxHitsPerRoom = Math.min(20, Math.max(1, options.maxHitsPerRoom ?? 8));
    const clauses: string[] = [
      "m.deleted_at IS NULL",
      "r.deleted_at IS NULL",
      "m.role IN ('user', 'assistant')",
    ];
    const params: Array<string | number> = [];

    if (options.roomId) {
      clauses.push("m.room_id = ?");
      params.push(options.roomId);
    }
    if (parsed.sinceTs !== null) {
      clauses.push("m.created_ts >= ?");
      params.push(parsed.sinceTs);
    }
    if (parsed.untilTs !== null) {
      clauses.push("m.created_ts <= ?");
      params.push(parsed.untilTs);
    }
    for (const kw of parsed.keywords) {
      clauses.push("(LOWER(m.content) LIKE ? OR LOWER(COALESCE(m.persona_name, '')) LIKE ?)");
      const like = `%${kw.toLowerCase()}%`;
      params.push(like, like);
    }

    const scanLimit = 450;
    const rows = this.db
      .prepare(
        `SELECT m.id, m.room_id, m.segment_id, m.role, m.persona_id, m.persona_name,
                m.content, m.created_at, m.created_ts,
                COALESCE(r.name, m.room_id) AS room_name,
                COALESCE(r.kind, 'direct') AS room_kind
         FROM messages m
         INNER JOIN rooms r ON r.id = m.room_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY m.created_ts DESC, m.rowid DESC
         LIMIT ?`,
      )
      .all(...params, scanLimit) as Record<string, any>[];

    const groupMap = new Map<string, GlobalMessageSearchRoomGroup>();
    let totalHits = 0;

    for (const row of rows) {
      const roomId = String(row.room_id);
      if (options.excludedRoomIds?.has(roomId)) continue;
      const createdTs = Number(row.created_ts || 0);
      const clearedTs = options.clearedTsByRoom?.get(roomId);
      if (typeof clearedTs === "number" && Number.isFinite(clearedTs) && createdTs <= clearedTs) {
        continue;
      }

      const content = String(row.content || "");
      const hit: GlobalMessageSearchHit = {
        messageId: String(row.id),
        roomId,
        roomName: String(row.room_name || roomId),
        roomKind: (row.room_kind === "group" ? "group" : "direct") as ChatRoomKind,
        segmentId: String(row.segment_id),
        role: row.role as GlobalMessageSearchHit["role"],
        personaId: row.persona_id ? String(row.persona_id) : undefined,
        personaName: row.persona_name ? String(row.persona_name) : undefined,
        snippet: buildMessageSearchSnippet(content, parsed.keywords, 120),
        createdAt: String(row.created_at),
        createdTs,
      };

      totalHits += 1;
      const existing = groupMap.get(roomId);
      if (!existing) {
        groupMap.set(roomId, {
          roomId,
          roomName: hit.roomName,
          roomKind: hit.roomKind,
          totalHits: 1,
          latestHit: hit,
          hits: [hit],
        });
      } else {
        existing.totalHits += 1;
        if (existing.hits.length < maxHitsPerRoom) {
          existing.hits.push(hit);
        }
      }
    }

    const groups = Array.from(groupMap.values())
      .sort((a, b) => b.latestHit.createdTs - a.latestHit.createdTs)
      .slice(0, limitRooms);

    return {
      query: parsed.raw,
      parsed,
      totalHits,
      groups,
    };
  }

  getActiveMessage(roomId: string, messageId: string): ChatMessage | null {
    const row = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE room_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .get(roomId, messageId) as Record<string, any> | undefined;
    return row ? this.rowToMessage(row) : null;
  }

  loadAllActiveMessages(roomId: string): ChatMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE room_id = ? AND deleted_at IS NULL
         ORDER BY created_ts ASC, rowid ASC`,
      )
      .all(roomId) as Record<string, any>[];
    return rows.map((r) => this.rowToMessage(r));
  }

  softDeleteMessageById(roomId: string, messageId: string): boolean {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE messages SET deleted_at = ?
         WHERE room_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .run(now, roomId, messageId) as { changes?: number };
    return Number(res?.changes || 0) > 0;
  }

  private selectRewindTargets(
    roomId: string,
    targetMessageId: string,
    mode: "after" | "before",
  ): { targetMessage: ChatMessage; messagesToRemove: ChatMessage[] } | null {
    const targetRow = this.db
      .prepare(
        `SELECT rowid AS _rowid, * FROM messages
         WHERE room_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .get(roomId, targetMessageId) as Record<string, any> | undefined;
    if (!targetRow) return null;

    const targetMessage = this.rowToMessage(targetRow);
    const targetTs = Number(targetRow.created_ts || 0);
    const targetRowId = Number(targetRow._rowid || 0);

    const comparator = mode === "before" ? ">=" : ">";
    const toRemoveRows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE room_id = ? AND deleted_at IS NULL
           AND (created_ts > ? OR (created_ts = ? AND rowid ${comparator} ?))
         ORDER BY created_ts ASC, rowid ASC`,
      )
      .all(roomId, targetTs, targetTs, targetRowId) as Record<string, any>[];

    return {
      targetMessage,
      messagesToRemove: toRemoveRows.map((r) => this.rowToMessage(r)),
    };
  }

  previewRewindMessages(
    roomId: string,
    targetMessageId: string,
    mode: "after" | "before",
  ): { targetMessage: ChatMessage; messagesToRemove: ChatMessage[] } | null {
    return this.selectRewindTargets(roomId, targetMessageId, mode);
  }

  rewindMessages(
    roomId: string,
    targetMessageId: string,
    mode: "after" | "before",
    prevRoomSnapshot: VirtualRoom,
  ): { rewindId: string; removedIds: string[]; targetMessage: ChatMessage } | null {
    const selected = this.selectRewindTargets(roomId, targetMessageId, mode);
    if (!selected) return null;

    const { targetMessage, messagesToRemove } = selected;
    const removedIds = messagesToRemove.map((m) => m.id);
    const rewindId = `rwd_${crypto.randomBytes(4).toString("hex")}`;
    const now = new Date().toISOString();

    this.db.exec("BEGIN");
    try {
      const delStmt = this.db.prepare(
        "UPDATE messages SET deleted_at = ? WHERE room_id = ? AND id = ? AND deleted_at IS NULL",
      );
      for (const id of removedIds) {
        delStmt.run(now, roomId, id);
      }

      if (removedIds.length > 0) {
        this.db
          .prepare(
            `INSERT INTO rewind_history (
               id, room_id, target_message_id, mode, message_ids_json, prev_room_json, created_at, undone_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
          )
          .run(
            rewindId,
            roomId,
            targetMessageId,
            mode,
            JSON.stringify(removedIds),
            JSON.stringify(prevRoomSnapshot),
            now,
          );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return { rewindId, removedIds, targetMessage };
  }

  undoRewind(
    roomId: string,
    rewindId?: string,
  ): { rewindId: string; restoredCount: number; prevRoom: VirtualRoom } | null {
    const row = rewindId
      ? (this.db
          .prepare(
            `SELECT * FROM rewind_history
             WHERE room_id = ? AND id = ? AND undone_at IS NULL`,
          )
          .get(roomId, rewindId) as Record<string, any> | undefined)
      : (this.db
          .prepare(
            `SELECT * FROM rewind_history
             WHERE room_id = ? AND undone_at IS NULL
             ORDER BY created_at DESC, rowid DESC
             LIMIT 1`,
          )
          .get(roomId) as Record<string, any> | undefined);

    if (!row) return null;

    const messageIds = safeParseJson<string[]>(row.message_ids_json, []);
    const prevRoom = safeParseJson<VirtualRoom | null>(row.prev_room_json, null);
    if (!prevRoom) return null;

    const now = new Date().toISOString();
    let restoredCount = 0;

    this.db.exec("BEGIN");
    try {
      const restoreStmt = this.db.prepare(
        "UPDATE messages SET deleted_at = NULL WHERE room_id = ? AND id = ?",
      );
      for (const id of messageIds) {
        const res = restoreStmt.run(roomId, id) as { changes?: number };
        if (Number(res?.changes || 0) > 0) restoredCount += 1;
      }
      this.db
        .prepare("UPDATE rewind_history SET undone_at = ? WHERE id = ?")
        .run(now, String(row.id));
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return {
      rewindId: String(row.id),
      restoredCount,
      prevRoom: this.normalizeRoom(prevRoom),
    };
  }

  /**
   * Cross-room timestamped chat dataset query with 24-hour day-window lazy loading
   * and 50-item keyset cursor pagination (ready for 100,000+ messages).
   */
  queryMessagesDatasetPaged(options: DatasetQueryOptions = {}): PagedDatasetResult {
    const limit = Math.min(50, Math.max(1, options.limit ?? 50));
    const includeDeleted = options.includeDeleted ?? true;
    const trimmedQuery = options.query?.trim() || "";
    const isSearchMode = Boolean(trimmedQuery);
    const windowMs = Math.max(1, options.windowHours ?? 24) * 3600 * 1000;

    const baseClauses: string[] = ["m.deleted_at IS NULL"];
    const baseParams: Array<string | number> = [];

    if (!includeDeleted) {
      baseClauses.push("r.deleted_at IS NULL");
    }
    if (options.roomId) {
      baseClauses.push("m.room_id = ?");
      baseParams.push(options.roomId);
    }
    if (trimmedQuery) {
      baseClauses.push("(LOWER(m.content) LIKE ? OR LOWER(COALESCE(r.name, '')) LIKE ? OR LOWER(COALESCE(m.persona_name, '')) LIKE ?)");
      const like = `%${trimmedQuery.toLowerCase()}%`;
      baseParams.push(like, like, like);
    }
    if (options.since) {
      const trimmed = options.since.trim();
      const ts = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? Date.parse(`${trimmed}T00:00:00.000Z`)
        : Date.parse(trimmed);
      if (Number.isFinite(ts)) {
        baseClauses.push("m.created_ts >= ?");
        baseParams.push(ts);
      }
    }
    if (options.until) {
      const trimmed = options.until.trim();
      const ts = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? Date.parse(`${trimmed}T23:59:59.999Z`)
        : Date.parse(trimmed);
      if (Number.isFinite(ts)) {
        baseClauses.push("m.created_ts <= ?");
        baseParams.push(ts);
      }
    }

    const hasCursor =
      typeof options.beforeTs === "number" && Number.isFinite(options.beforeTs);
    let beforeRowId: number | null = null;
    if (hasCursor && options.beforeId) {
      const refRow = this.db
        .prepare("SELECT rowid AS _rowid FROM messages WHERE id = ?")
        .get(options.beforeId) as { _rowid?: number } | undefined;
      if (refRow && typeof refRow._rowid === "number") {
        beforeRowId = refRow._rowid;
      }
    }

    const cursorClauses = [...baseClauses];
    const cursorParams = [...baseParams];
    if (hasCursor) {
      if (beforeRowId !== null) {
        cursorClauses.push("(m.created_ts < ? OR (m.created_ts = ? AND m.rowid < ?))");
        cursorParams.push(options.beforeTs!, options.beforeTs!, beforeRowId);
      } else {
        cursorClauses.push("m.created_ts < ?");
        cursorParams.push(options.beforeTs!);
      }
    }

    let windowStartIso: string | null = null;
    let windowEndIso: string | null = null;
    const queryClauses = [...cursorClauses];
    const queryParams = [...cursorParams];

    // In browse mode (no keyword & no explicit since/until), step cleanly in 24-hour day units!
    if (!isSearchMode && !options.since && !options.until) {
      const anchorRow = this.db
        .prepare(
          `SELECT m.created_ts
           FROM messages m
           LEFT JOIN rooms r ON r.id = m.room_id
           WHERE ${cursorClauses.join(" AND ")}
           ORDER BY m.created_ts DESC, m.rowid DESC
           LIMIT 1`,
        )
        .get(...cursorParams) as { created_ts?: number } | undefined;

      if (!anchorRow || !Number.isFinite(Number(anchorRow.created_ts))) {
        return {
          records: [],
          hasMore: false,
          nextBeforeTs: null,
          nextBeforeId: null,
          windowStartIso: null,
          windowEndIso: null,
          mode: "day_window",
        };
      }

      const anchorTs = Number(anchorRow.created_ts);
      const startTs = anchorTs - windowMs;
      windowStartIso = new Date(startTs).toISOString();
      windowEndIso = new Date(anchorTs).toISOString();
      queryClauses.push("m.created_ts >= ?");
      queryParams.push(startTs);
    }

    const rows = this.db
      .prepare(
        `SELECT m.rowid AS _rowid, m.*, COALESCE(r.name, m.room_id) AS room_name,
                COALESCE(r.kind, 'direct') AS room_kind, r.deleted_at AS room_deleted_at
         FROM messages m
         LEFT JOIN rooms r ON r.id = m.room_id
         WHERE ${queryClauses.join(" AND ")}
         ORDER BY m.created_ts DESC, m.rowid DESC
         LIMIT ?`,
      )
      .all(...queryParams, limit + 1) as Record<string, any>[];

    const overflowedPage = rows.length > limit;
    const pageRows = overflowedPage ? rows.slice(0, limit) : rows;
    const records: ChatDatasetRecord[] = pageRows.map((row) => ({
      id: String(row.id),
      roomId: String(row.room_id),
      roomName: String(row.room_name),
      roomKind: (row.room_kind === "group" ? "group" : "direct") as ChatRoomKind,
      segmentId: String(row.segment_id),
      role: row.role as ChatDatasetRecord["role"],
      personaId: row.persona_id ? String(row.persona_id) : undefined,
      personaName: row.persona_name ? String(row.persona_name) : undefined,
      content: String(row.content),
      attachments: safeParseJson<ChatAttachment[] | undefined>(row.attachments_json, undefined),
      createdAt: String(row.created_at),
      createdTs: Number(row.created_ts || 0),
      deletedAt: row.room_deleted_at ? String(row.room_deleted_at) : null,
    }));

    const lastRow = pageRows[pageRows.length - 1];
    let hasMore = overflowedPage;
    if (!hasMore && lastRow && !isSearchMode && !options.since && !options.until) {
      const lastTs = Number(lastRow.created_ts || 0);
      const lastRowId = Number(lastRow._rowid || 0);
      const earlierExists = this.db
        .prepare(
          `SELECT 1 AS has_more
           FROM messages m
           LEFT JOIN rooms r ON r.id = m.room_id
           WHERE ${baseClauses.join(" AND ")}
             AND (m.created_ts < ? OR (m.created_ts = ? AND m.rowid < ?))
           LIMIT 1`,
        )
        .get(...baseParams, lastTs, lastTs, lastRowId);
      hasMore = Boolean(earlierExists);
    }

    return {
      records,
      hasMore,
      nextBeforeTs: hasMore && lastRow ? Number(lastRow.created_ts || 0) : null,
      nextBeforeId: hasMore && lastRow ? String(lastRow.id) : null,
      windowStartIso,
      windowEndIso,
      mode: isSearchMode ? "search" : "day_window",
    };
  }

  /**
   * Backward-compatible flat dataset query wrapper.
   */
  queryMessagesDataset(options: DatasetQueryOptions = {}): ChatDatasetRecord[] {
    return this.queryMessagesDatasetPaged({
      ...options,
      includeDeleted: options.includeDeleted ?? false,
    }).records;
  }

  getArchiveStats(): ChatArchiveStats {
    const dbSizeBytes = fs.existsSync(this.dbPath) ? fs.statSync(this.dbPath).size : 0;
    const roomStats = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN deleted_at IS NULL AND hidden = 0 THEN 1 ELSE 0 END) AS active_rooms,
           SUM(CASE WHEN deleted_at IS NULL AND hidden = 1 THEN 1 ELSE 0 END) AS hidden_rooms,
           SUM(CASE WHEN deleted_at IS NOT NULL OR cleared_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted_rooms
         FROM rooms`,
      )
      .get() as Record<string, any>;
    const msgStats = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_messages,
           SUM(CASE WHEN r.deleted_at IS NULL THEN 1 ELSE 0 END) AS active_messages,
           MIN(m.created_at) AS oldest_at,
           MAX(m.created_at) AS newest_at
         FROM messages m
         LEFT JOIN rooms r ON r.id = m.room_id
         WHERE m.deleted_at IS NULL`,
      )
      .get() as Record<string, any>;
    const personaStats = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM personas WHERE deleted_at IS NULL")
      .get() as { cnt: number };

    return {
      dbFileName: path.basename(this.dbPath),
      dbSizeBytes,
      activeRooms: Number(roomStats?.active_rooms || 0),
      hiddenRooms: Number(roomStats?.hidden_rooms || 0),
      deletedRooms: Number(roomStats?.deleted_rooms || 0),
      totalMessages: Number(msgStats?.total_messages || 0),
      activeMessages: Number(msgStats?.active_messages || 0),
      totalPersonas: Number(personaStats?.cnt || 0),
      oldestMessageAt: msgStats?.oldest_at ? String(msgStats.oldest_at) : null,
      newestMessageAt: msgStats?.newest_at ? String(msgStats.newest_at) : null,
    };
  }

  private loadAllMessagesForExport(): ChatDatasetRecord[] {
    const rows = this.db
      .prepare(
        `SELECT m.*, COALESCE(r.name, m.room_id) AS room_name, COALESCE(r.kind, 'direct') AS room_kind,
                r.deleted_at AS room_deleted_at
         FROM messages m
         LEFT JOIN rooms r ON r.id = m.room_id
         WHERE m.deleted_at IS NULL
         ORDER BY m.created_ts ASC, m.rowid ASC`,
      )
      .all() as Record<string, any>[];

    return rows.map((row) => ({
      id: String(row.id),
      roomId: String(row.room_id),
      roomName: String(row.room_name),
      roomKind: (row.room_kind === "group" ? "group" : "direct") as ChatRoomKind,
      segmentId: String(row.segment_id),
      role: row.role as ChatDatasetRecord["role"],
      personaId: row.persona_id ? String(row.persona_id) : undefined,
      personaName: row.persona_name ? String(row.persona_name) : undefined,
      content: String(row.content),
      attachments: safeParseJson<ChatAttachment[] | undefined>(row.attachments_json, undefined),
      createdAt: String(row.created_at),
      createdTs: Number(row.created_ts || 0),
      deletedAt: row.room_deleted_at ? String(row.room_deleted_at) : null,
    }));
  }

  exportArchiveSnapshot() {
    return {
      schemaVersion: "chat-archive-v1",
      exportedAt: new Date().toISOString(),
      stats: this.getArchiveStats(),
      personas: this.loadPersonas(true),
      rooms: this.listRooms({ includeDeleted: true }),
      messages: this.loadAllMessagesForExport(),
    };
  }

  saveUpload(input: {
    name: string;
    mimeType: string;
    buffer: Buffer;
    kind: "image" | "file";
    textExcerpt?: string;
  }): ChatAttachment {
    const id = `att_${crypto.randomBytes(5).toString("hex")}`;
    const safeName = sanitizeFilename(input.name);
    const storageName = `${id}_${safeName}`;
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(this.uploadsDir, storageName), input.buffer);
    return {
      id,
      name: input.name || safeName,
      mimeType: input.mimeType || "application/octet-stream",
      size: input.buffer.length,
      kind: input.kind,
      storageName,
      url: `/api/uploads/${encodeURIComponent(storageName)}`,
      textExcerpt: input.textExcerpt,
    };
  }

  resolveUploadPath(storageName: string): string | null {
    const safe = path.basename(storageName || "");
    if (!safe || safe !== storageName || safe.includes("..")) return null;
    const full = path.join(this.uploadsDir, safe);
    if (!fs.existsSync(full)) return null;
    return full;
  }

  readTrails(): TrailEntry[] {
    if (!fs.existsSync(this.trailsPath)) return [];
    const lines = fs.readFileSync(this.trailsPath, "utf8").split("\n");
    const entries: TrailEntry[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const parts = trimmed.split("|").map((p) => p.trim());
      if (parts.length < 4) continue;
      let sign: TrailSign | "" = "";
      let target = "";
      let timestamp = "";
      let note = "";
      if (["+", "-", "x", "~", "!"].includes(parts[1])) {
        timestamp = parts[0];
        sign = parts[1] as TrailSign;
        target = parts[2];
        note = parts.slice(3).join(" | ");
      } else if (["+", "-", "x", "~", "!"].includes(parts[0])) {
        sign = parts[0] as TrailSign;
        target = parts[1];
        timestamp = parts[2];
        note = parts.slice(3).join(" | ");
      }
      if (!sign) continue;
      entries.push({ sign, target, timestamp, note, source: "local" });
    }
    return entries;
  }

  appendTrail(entry: TrailEntry): void {
    let suffix = "";
    if (entry.until && !entry.note.includes("until:")) {
      suffix += ` until:${entry.until}`;
    }
    if (entry.req && entry.req.length > 0) {
      for (const r of entry.req) {
        if (r && !entry.note.includes(`req:${r}`)) {
          suffix += ` req:${r}`;
        }
      }
    }
    const line = `${entry.timestamp} | ${entry.sign} | ${entry.target} | ${entry.note}${suffix}\n`;
    fs.appendFileSync(this.trailsPath, line, "utf8");
  }

  // ==================== Backend-Authoritative Squad Pipeline Runs ====================

  saveSquadRun(record: SquadDispatchRunRecord): void {
    const updatedAt = Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now();
    // Omit transient streaming liveText from SQLite row (kept in RAM on SquadPipelineRunner)
    const persisted: SquadDispatchRunRecord = {
      ...record,
      updatedAt,
      members: record.members.map((m) => ({
        ...m,
        liveText: undefined,
      })),
    };
    this.db
      .prepare(
        `INSERT INTO squad_runs (key, source_room_id, group_room_id, phase, record_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           source_room_id = excluded.source_room_id,
           group_room_id = excluded.group_room_id,
           phase = excluded.phase,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        persisted.key,
        persisted.sourceRoomId,
        persisted.groupRoomId || null,
        persisted.phase,
        JSON.stringify(persisted),
        updatedAt,
      );
  }

  loadSquadRun(key: string): SquadDispatchRunRecord | null {
    const row = this.db
      .prepare("SELECT record_json FROM squad_runs WHERE key = ? LIMIT 1")
      .get(key) as { record_json?: string } | undefined;
    return safeParseJson<SquadDispatchRunRecord | null>(row?.record_json, null);
  }

  listSquadRuns(limit = 50): SquadDispatchRunRecord[] {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = this.db
      .prepare("SELECT record_json FROM squad_runs ORDER BY updated_at DESC LIMIT ?")
      .all(safeLimit) as Array<{ record_json?: string }>;
    const out: SquadDispatchRunRecord[] = [];
    for (const row of rows) {
      const parsed = safeParseJson<SquadDispatchRunRecord | null>(row.record_json, null);
      if (parsed && typeof parsed.key === "string") {
        out.push(parsed);
      }
    }
    return out;
  }

  findLatestSquadRunForRoom(roomId: string): SquadDispatchRunRecord | null {
    if (!roomId) return null;
    const directRow = this.db
      .prepare(
        `SELECT record_json FROM squad_runs
         WHERE group_room_id = ? OR source_room_id = ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(roomId, roomId) as { record_json?: string } | undefined;
    const direct = safeParseJson<SquadDispatchRunRecord | null>(directRow?.record_json, null);
    if (direct) return direct;
    // Fallback scan for member sub-room match in recent runs
    const recent = this.listSquadRuns(40);
    return recent.find((r) => r.members.some((m) => m.subRoomId === roomId)) || null;
  }

  // ==================== Scheduled Tasks (Persistent Local Timers & Cron) ====================

  saveScheduledTask(task: ScheduledTask): void {
    const nextRunTs =
      task.nextRunAt && Number.isFinite(Date.parse(task.nextRunAt))
        ? Date.parse(task.nextRunAt)
        : null;
    this.db
      .prepare(
        `INSERT INTO scheduled_tasks (id, room_id, status, next_run_ts, task_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           room_id = excluded.room_id,
           status = excluded.status,
           next_run_ts = excluded.next_run_ts,
           task_json = excluded.task_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        task.id,
        task.roomId,
        task.status,
        nextRunTs,
        JSON.stringify(task),
        task.createdAt,
        task.updatedAt,
      );
  }

  private normalizeScheduledTask(raw: ScheduledTask | null): ScheduledTask | null {
    if (!raw || typeof raw.id !== "string") return null;
    return {
      ...raw,
      mode: raw.mode === "notify" ? "notify" : "execute",
    };
  }

  loadScheduledTask(id: string): ScheduledTask | null {
    const row = this.db
      .prepare("SELECT task_json FROM scheduled_tasks WHERE id = ? LIMIT 1")
      .get(id) as { task_json?: string } | undefined;
    return this.normalizeScheduledTask(safeParseJson<ScheduledTask | null>(row?.task_json, null));
  }

  listScheduledTasks(filter?: { roomId?: string; status?: ScheduledTaskStatus }): ScheduledTask[] {
    const clauses: string[] = [];
    const args: Array<string> = [];
    if (filter?.roomId) {
      clauses.push("room_id = ?");
      args.push(filter.roomId);
    }
    if (filter?.status) {
      clauses.push("status = ?");
      args.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT task_json FROM scheduled_tasks ${where} ORDER BY COALESCE(next_run_ts, 9999999999999) ASC, created_at ASC`,
      )
      .all(...args) as Array<{ task_json?: string }>;
    const out: ScheduledTask[] = [];
    for (const row of rows) {
      const parsed = this.normalizeScheduledTask(
        safeParseJson<ScheduledTask | null>(row.task_json, null),
      );
      if (parsed) {
        out.push(parsed);
      }
    }
    return out;
  }

  listDueScheduledTasks(nowMs = Date.now()): ScheduledTask[] {
    const rows = this.db
      .prepare(
        `SELECT task_json FROM scheduled_tasks
         WHERE status = 'active' AND next_run_ts IS NOT NULL AND next_run_ts <= ?
         ORDER BY next_run_ts ASC`,
      )
      .all(nowMs) as Array<{ task_json?: string }>;
    const out: ScheduledTask[] = [];
    for (const row of rows) {
      const parsed = this.normalizeScheduledTask(
        safeParseJson<ScheduledTask | null>(row.task_json, null),
      );
      if (parsed) {
        out.push(parsed);
      }
    }
    return out;
  }

  // ==================== In-flight 1v1 / Single-Turn Crash Recovery ====================

  upsertInflightTurn(record: InflightTurnRecord): void {
    this.db
      .prepare(
        `INSERT INTO inflight_turns (
           room_id, run_id, segment_id, user_text, partial_text,
           steps_json, plan_json, persona_id, status, started_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_id) DO UPDATE SET
           run_id = excluded.run_id,
           segment_id = excluded.segment_id,
           user_text = excluded.user_text,
           partial_text = excluded.partial_text,
           steps_json = excluded.steps_json,
           plan_json = excluded.plan_json,
           persona_id = excluded.persona_id,
           status = excluded.status,
           started_at = excluded.started_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.roomId,
        record.runId,
        record.segmentId,
        record.userText,
        record.partialText || "",
        record.steps ? JSON.stringify(record.steps) : null,
        record.plan ? JSON.stringify(record.plan) : null,
        record.personaId || null,
        record.status,
        record.startedAt,
        record.updatedAt,
      );
  }

  deleteInflightTurn(roomId: string): void {
    if (!roomId) return;
    this.db.prepare("DELETE FROM inflight_turns WHERE room_id = ?").run(roomId);
  }

  listInflightTurns(): InflightTurnRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM inflight_turns ORDER BY updated_at DESC")
      .all() as Array<{
      room_id: string;
      run_id: string;
      segment_id: string;
      user_text: string;
      partial_text: string;
      steps_json: string | null;
      plan_json: string | null;
      persona_id: string | null;
      status: string;
      started_at: number;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      roomId: r.room_id,
      runId: r.run_id,
      segmentId: r.segment_id,
      userText: r.user_text,
      partialText: r.partial_text || "",
      ...(r.steps_json ? { steps: safeParseJson<ExecutionStep[] | undefined>(r.steps_json, undefined) } : {}),
      ...(r.plan_json ? { plan: safeParseJson<TaskPlanStep[] | undefined>(r.plan_json, undefined) } : {}),
      ...(r.persona_id ? { personaId: r.persona_id } : {}),
      status: r.status === "interrupted" ? "interrupted" : "running",
      startedAt: r.started_at,
      updatedAt: r.updated_at,
    }));
  }

  deleteScheduledTask(id: string): boolean {
    const res = this.db.prepare("DELETE FROM scheduled_tasks WHERE id = ?").run(id) as {
      changes?: number;
    };
    return (res.changes ?? 0) > 0;
  }

  purgeCompletedScheduledTasks(): number {
    const completed = this.listScheduledTasks({ status: "completed" });
    let removed = 0;
    const delStmt = this.db.prepare("DELETE FROM scheduled_tasks WHERE id = ?");
    for (const task of completed) {
      if (isProgrammaticWaitTask(task)) {
        const res = delStmt.run(task.id) as { changes?: number };
        removed += res.changes ?? 0;
      }
    }
    return removed;
  }

  clearCompletedScheduledTasks(mode?: "notify" | "execute"): number {
    const completed = this.listScheduledTasks({ status: "completed" });
    let removed = 0;
    const delStmt = this.db.prepare("DELETE FROM scheduled_tasks WHERE id = ?");
    for (const task of completed) {
      if (mode && (task.mode === "notify" ? "notify" : "execute") !== mode) {
        continue;
      }
      const res = delStmt.run(task.id) as { changes?: number };
      removed += res.changes ?? 0;
    }
    return removed;
  }
}
