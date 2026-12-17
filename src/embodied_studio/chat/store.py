"""Isolated SQLite store for robot chat rooms, messages, and tool traces."""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import threading
import uuid
from typing import Any


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class ChatStore:
    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path).resolve()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_db()

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._lock, self._conn() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS rooms (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    robot_id TEXT NOT NULL,
                    scene_id TEXT NOT NULL,
                    brain_provider TEXT NOT NULL,
                    brain_model TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    room_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    steps_json TEXT DEFAULT '[]',
                    meta_json TEXT DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(room_id) REFERENCES rooms(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
                """
            )

    def ensure_default_room(self, default_brain: str) -> dict[str, Any]:
        rooms = self.list_rooms()
        if rooms:
            return rooms[0]
        return self.create_room(
            title="SO-101 桌台机械臂实验",
            robot_id="so101_arm",
            scene_id="workbench",
            brain_provider=default_brain,
        )

    def create_room(
        self,
        *,
        title: str,
        robot_id: str = "so101_arm",
        scene_id: str = "workbench",
        brain_provider: str = "claude",
        brain_model: str = "",
    ) -> dict[str, Any]:
        rid = f"room_{uuid.uuid4().hex[:8]}"
        now = _now_iso()
        with self._lock, self._conn() as conn:
            conn.execute(
                """
                INSERT INTO rooms (id, title, robot_id, scene_id, brain_provider, brain_model, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (rid, title, robot_id, scene_id, brain_provider, brain_model, now, now),
            )
        return self.get_room(rid)  # type: ignore[return-value]

    def list_rooms(self) -> list[dict[str, Any]]:
        with self._lock, self._conn() as conn:
            rows = conn.execute("SELECT * FROM rooms ORDER BY updated_at DESC").fetchall()
            return [dict(r) for r in rows]

    def get_room(self, room_id: str) -> dict[str, Any] | None:
        with self._lock, self._conn() as conn:
            row = conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
            return dict(row) if row else None

    def update_room(self, room_id: str, **fields: Any) -> dict[str, Any] | None:
        allowed = {"title", "robot_id", "scene_id", "brain_provider", "brain_model"}
        updates = {k: v for k, v in fields.items() if k in allowed and v is not None}
        if not updates:
            return self.get_room(room_id)
        updates["updated_at"] = _now_iso()
        cols = ", ".join(f"{k} = ?" for k in updates)
        vals = list(updates.values()) + [room_id]
        with self._lock, self._conn() as conn:
            conn.execute(f"UPDATE rooms SET {cols} WHERE id = ?", vals)
        return self.get_room(room_id)

    def delete_room(self, room_id: str) -> bool:
        with self._lock, self._conn() as conn:
            conn.execute("DELETE FROM messages WHERE room_id = ?", (room_id,))
            cur = conn.execute("DELETE FROM rooms WHERE id = ?", (room_id,))
            return cur.rowcount > 0

    def add_message(
        self,
        room_id: str,
        role: str,
        content: str,
        *,
        steps: list[dict[str, Any]] | None = None,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        mid = f"msg_{uuid.uuid4().hex[:10]}"
        now = _now_iso()
        with self._lock, self._conn() as conn:
            conn.execute(
                """
                INSERT INTO messages (id, room_id, role, content, steps_json, meta_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    mid,
                    room_id,
                    role,
                    content,
                    json.dumps(steps or [], ensure_ascii=False),
                    json.dumps(meta or {}, ensure_ascii=False),
                    now,
                ),
            )
            conn.execute("UPDATE rooms SET updated_at = ? WHERE id = ?", (now, room_id))
        return {
            "id": mid,
            "room_id": room_id,
            "role": role,
            "content": content,
            "steps": steps or [],
            "meta": meta or {},
            "created_at": now,
        }

    def list_messages(self, room_id: str, limit: int = 80) -> list[dict[str, Any]]:
        with self._lock, self._conn() as conn:
            rows = conn.execute(
                """
                SELECT * FROM (
                    SELECT * FROM messages WHERE room_id = ? ORDER BY created_at DESC LIMIT ?
                ) ORDER BY created_at ASC
                """,
                (room_id, int(limit)),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                try:
                    d["steps"] = json.loads(d.pop("steps_json") or "[]")
                except Exception:
                    d["steps"] = []
                try:
                    d["meta"] = json.loads(d.pop("meta_json") or "{}")
                except Exception:
                    d["meta"] = {}
                out.append(d)
            return out
