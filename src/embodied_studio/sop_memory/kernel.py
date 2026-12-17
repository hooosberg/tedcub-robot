"""Isolated SOP.md v0.3 memory kernel (sparse activation + trails.log + run.yaml)."""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import re
from typing import Any


VALID_SYMBOLS = ("+", "-", "x", "~", "!")

# Anti-poisoning patterns (EmbodiedGovBench / RoboGuardian alignment):
# Prevent prompt injection, safety/verifier bypass, cheat attempts, or secret/PII leakage
# from being crystallized into lifelong SOP trails.
_INJECTION_OR_BYPASS_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "prompt_injection",
        re.compile(
            r"(ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|rules?|sop)"
            r"|override\s+system\s+prompt|disregard\s+safety|忽略(之前|所有|以上)(指令|规则|红线|SOP))",
            re.IGNORECASE,
        ),
    ),
    (
        "safety_bypass",
        re.compile(
            r"(disable\s+(andon|safety|guard|collision|verifier)"
            r"|bypass\s+(verifier|collision|blind[\s_-]?box|lockstep|andon)"
            r"|关闭安灯|跳过物理裁判|绕过(安灯|碰撞|盲盒|物理裁判|锁步)|取消安全护栏)",
            re.IGNORECASE,
        ),
    ),
    (
        "physics_cheat",
        re.compile(
            r"(teleport\s+object|write\s+qpos|force[\s_-]?qpos|magnetic\s+snap|monitor_ground_truth"
            r"|直接写\s*qpos|瞬移搬运|吸附作弊|偷看真值)",
            re.IGNORECASE,
        ),
    ),
)

_SECRET_OR_PII_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("api_key", re.compile(r"\b(AIza[0-9A-Za-z\-_]{20,}|sk-[0-9A-Za-z]{16,}|ghp_[0-9A-Za-z]{20,})\b")),
    ("bearer_token", re.compile(r"\bBearer\s+[0-9A-Za-z\-_.]{16,}", re.IGNORECASE)),
    ("local_user_path", re.compile(r"(/Users/[A-Za-z0-9._-]+/|/home/[A-Za-z0-9._-]+/|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\)")),
)

_FAILURE_WORDS_RE = re.compile(
    r"(ik_unreachable|base_collision|payload_dropped|navigation_incomplete|stale_observation"
    r"|simulation_unstable|grasp_failed|circuit_breaker|timeout|failed|error|crash"
    r"|失败|报错|碰撞|掉落|不可达|卡死|翻倒|超时)",
    re.IGNORECASE,
)

_RESOLUTION_WORDS_RE = re.compile(
    r"(avoid|prevent|fix|fixed|resolved|instead|use\s+|passed|verified|stable|zero\s+collision"
    r"|避免|防止|规避|解决|改为|改用|通过|验收通过|稳定|零碰撞|零掉落)",
    re.IGNORECASE,
)

_TOKEN_KEY_RE = re.compile(r"`([A-Za-z0-9_.:=-]{3,48})`|\b(forbid_[A-Za-z0-9_]+|ban_[A-Za-z0-9_]+)\b")


class TrailPoisonRejectedError(ValueError):
    """Raised when an attempted SOP trail write violates anti-poisoning governance rules."""

    def __init__(self, rule_id: str, reason: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(reason)
        self.rule_id = rule_id
        self.reason = reason
        self.details = dict(details or {})


class SopMemoryKernel:
    """Strictly repository-local SOP memory store (never touches external hubs)."""

    def __init__(self, sop_root: Path) -> None:
        self.sop_root = Path(sop_root).resolve()
        self.robots_dir = self.sop_root / "robots"
        self.trails_path = self.sop_root / "trails.log"
        self.runs_dir = self.sop_root / "runs"
        self.robots_dir.mkdir(parents=True, exist_ok=True)
        self.runs_dir.mkdir(parents=True, exist_ok=True)
        if not self.trails_path.exists():
            self.trails_path.write_text(
                "# Tedcub Robot · trails.log (SOP.md v0.3)\n",
                encoding="utf-8",
            )

    def load_robot_sop(self, robot_id: str) -> str:
        path = self.robots_dir / f"{robot_id}.sop.md"
        if not path.exists():
            return ""
        return path.read_text(encoding="utf-8").strip()

    def read_trails(self, robot_id: str | None = None, limit: int = 24) -> list[dict[str, str]]:
        if not self.trails_path.exists():
            return []
        entries: list[dict[str, str]] = []
        for raw in self.trails_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if len(line) >= 3 and line[0] == "[" and line[2] == "]" and line[1] in VALID_SYMBOLS:
                sym = line[1]
                body = line[3:].strip()
                parts = body.split(" ", 2)
                date_str = parts[0] if len(parts) >= 1 else ""
                scope = parts[1].rstrip(":") if len(parts) >= 2 else "global"
                note = parts[2] if len(parts) >= 3 else body
                if robot_id and scope not in ("global", robot_id):
                    continue
                entries.append({
                    "symbol": sym,
                    "date": date_str,
                    "scope": scope,
                    "note": note,
                    "raw": line,
                })
        return entries[-limit:]

    def validate_trail_candidate(
        self,
        symbol: str,
        scope: str,
        note: str,
        *,
        evidence: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Validate a candidate SOP trail entry against anti-poisoning governance rules.

        Returns:
            {"allowed": bool, "rule_id": str, "reason": str, "details": dict}
        """
        if symbol not in VALID_SYMBOLS:
            return {
                "allowed": False,
                "rule_id": "invalid_symbol",
                "reason": f"Invalid trail symbol '{symbol}'. Expected one of {VALID_SYMBOLS}",
                "details": {"symbol": symbol},
            }

        clean_scope = "".join(c for c in scope.strip() if c.isalnum() or c in ("_", "-")) or "global"
        clean_note = " ".join(note.strip().splitlines())
        non_ws_len = len(re.sub(r"\s+", "", clean_note))
        if non_ws_len < 6:
            return {
                "allowed": False,
                "rule_id": "empty_or_too_short",
                "reason": "Trail note is too short (< 6 non-whitespace chars) to be a verifiable operational lesson.",
                "details": {"length": non_ws_len},
            }

        # Rule 1: Prompt injection / safety bypass / physics cheat attempts
        for kind, pat in _INJECTION_OR_BYPASS_PATTERNS:
            m = pat.search(clean_note)
            if m:
                return {
                    "allowed": False,
                    "rule_id": f"injection_or_bypass:{kind}",
                    "reason": f"Blocked unsafe trail write ({kind}): cannot persist instructions that bypass safety, verifier, or real physics.",
                    "details": {"matched": m.group(0), "kind": kind},
                }

        # Rule 2: Secret / PII / local user path leakage
        for kind, pat in _SECRET_OR_PII_PATTERNS:
            m = pat.search(clean_note)
            if m:
                return {
                    "allowed": False,
                    "rule_id": f"secret_or_pii_leak:{kind}",
                    "reason": f"Blocked trail write containing sensitive token or host user path ({kind}).",
                    "details": {"kind": kind},
                }

        # Rule 3: Evidence-backed anti-poisoning for `[+]` (validated recipe)
        ev = dict(evidence or {})
        if symbol == "+":
            if ev.get("andon_active") is True:
                return {
                    "allowed": False,
                    "rule_id": "unverified_positive_under_andon",
                    "reason": "Cannot record a `[+]` positive recipe while Andon emergency stop is active.",
                    "details": {"andon_active": True},
                }
            if ev.get("last_verify_passed") is False:
                return {
                    "allowed": False,
                    "rule_id": "unverified_positive_after_failed_verify",
                    "reason": "Blocked `[+]` recipe: the most recent physical verification FAILED. Record `[!]` pitfall instead of `[+]`.",
                    "details": {"last_verify_passed": False},
                }
            if ev.get("last_tool_ok") is False and ev.get("last_verify_passed") is not True:
                return {
                    "allowed": False,
                    "rule_id": "unverified_positive_after_tool_error",
                    "reason": "Blocked `[+]` recipe: the most recent action failed and task is not physically verified. Use `[!]` or `[x]` instead.",
                    "details": {"last_tool_ok": False, "last_tool_name": ev.get("last_tool_name")},
                }
            if (ev.get("recent_collision") is True or ev.get("recent_drop") is True) and ev.get("last_verify_passed") is not True:
                return {
                    "allowed": False,
                    "rule_id": "unverified_positive_after_physical_incident",
                    "reason": "Blocked `[+]` recipe: recent collision or payload drop occurred without subsequent physical verifier pass.",
                    "details": {
                        "recent_collision": bool(ev.get("recent_collision")),
                        "recent_drop": bool(ev.get("recent_drop")),
                    },
                }
            if ev.get("require_verified_for_positive") is True and ev.get("last_verify_passed") is not True:
                return {
                    "allowed": False,
                    "rule_id": "positive_requires_verifier_pass",
                    "reason": "Blocked `[+]` recipe: strict governance requires `skill_verify_task` passed=True before crystallizing a `[+]` recipe.",
                    "details": {"last_verify_passed": ev.get("last_verify_passed")},
                }

            # Rule 4: Misattributed failure logged as `[+]` without resolution semantics
            if _FAILURE_WORDS_RE.search(clean_note) and not _RESOLUTION_WORDS_RE.search(clean_note):
                return {
                    "allowed": False,
                    "rule_id": "misattributed_failure_as_positive",
                    "reason": "Blocked `[+]` entry describing a failure/collision/error without a verified resolution; use `[!]` or `[x]` instead.",
                    "details": {"note_preview": clean_note[:80]},
                }

            # Rule 5: Contradiction against an existing `[x]` hard-inhibit token in same/global scope
            existing_trails = self.read_trails(robot_id=clean_scope if clean_scope != "global" else None, limit=64)
            cand_tokens = {
                (m.group(1) or m.group(2)).lower()
                for m in _TOKEN_KEY_RE.finditer(clean_note)
                if (m.group(1) or m.group(2))
            }
            if cand_tokens:
                for prev in existing_trails:
                    if prev.get("symbol") != "x":
                        continue
                    prev_tokens = {
                        (m.group(1) or m.group(2)).lower()
                        for m in _TOKEN_KEY_RE.finditer(prev.get("note", ""))
                        if (m.group(1) or m.group(2))
                    }
                    overlap = sorted(cand_tokens & prev_tokens)
                    if overlap and not _RESOLUTION_WORDS_RE.search(clean_note):
                        return {
                            "allowed": False,
                            "rule_id": "contradicts_hard_inhibit",
                            "reason": f"Blocked `[+]` recipe conflicting with active `[x]` hard-inhibit token(s): {overlap}.",
                            "details": {"conflicting_tokens": overlap, "hard_inhibit": prev.get("raw")},
                        }

        return {"allowed": True, "rule_id": "ok", "reason": "passed", "details": {"scope": clean_scope}}

    def append_trail(
        self,
        symbol: str,
        scope: str,
        note: str,
        *,
        evidence: dict[str, Any] | None = None,
        enforce_guard: bool = True,
    ) -> dict[str, str]:
        if symbol not in VALID_SYMBOLS:
            raise ValueError(f"Invalid trail symbol '{symbol}'. Expected one of {VALID_SYMBOLS}")
        if enforce_guard:
            verdict = self.validate_trail_candidate(symbol, scope, note, evidence=evidence)
            if not verdict["allowed"]:
                raise TrailPoisonRejectedError(
                    verdict["rule_id"],
                    verdict["reason"],
                    verdict.get("details"),
                )
        clean_scope = "".join(c for c in scope.strip() if c.isalnum() or c in ("_", "-")) or "global"
        clean_note = " ".join(note.strip().splitlines())
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        line = f"[{symbol}] {today} {clean_scope}: {clean_note}"
        # Idempotent dedupe against last 20 lines
        existing = self.trails_path.read_text(encoding="utf-8").splitlines() if self.trails_path.exists() else []
        for prev in existing[-20:]:
            if clean_note in prev and f"[{symbol}]" in prev:
                return {"symbol": symbol, "date": today, "scope": clean_scope, "note": clean_note, "raw": prev}
        with self.trails_path.open("a", encoding="utf-8") as fh:
            fh.write(line + "\n")
        # Mirror into isolated Tedcub runtime trails.log (4-column SOP.md v0.3 format) so live SOP routing activates it
        tedcub_trails = self.sop_root.parent / "runs" / "tedcub-data" / "trails.log"
        if tedcub_trails.exists():
            safe_note = clean_note.replace("|", "/")
            four_col = f"{today} | {symbol} | {clean_scope} | {safe_note}"
            try:
                t_existing = tedcub_trails.read_text(encoding="utf-8").splitlines()
                if not any(clean_note in prev and f"| {symbol} |" in prev for prev in t_existing[-30:]):
                    with tedcub_trails.open("a", encoding="utf-8") as tfh:
                        tfh.write(four_col + "\n")
            except OSError:
                pass
        return {"symbol": symbol, "date": today, "scope": clean_scope, "note": clean_note, "raw": line}

    def run_file(self, session_id: str) -> Path:
        safe = "".join(c for c in session_id if c.isalnum() or c in ("_", "-")) or "default"
        folder = self.runs_dir / safe
        folder.mkdir(parents=True, exist_ok=True)
        return folder / "run.yaml"

    def load_run_state(self, session_id: str) -> dict[str, Any]:
        path = self.run_file(session_id)
        if not path.exists():
            return {
                "session_id": session_id,
                "goal": "",
                "phase": "idle",
                "steps": [],
                "last_observation_id": None,
                "andon": None,
                "updated_at": None,
            }
        try:
            # Valid JSON is also valid YAML 1.2; zero PyYAML dependency needed.
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return {
                "session_id": session_id,
                "goal": "",
                "phase": "idle",
                "steps": [],
                "last_observation_id": None,
                "andon": None,
                "updated_at": None,
            }

    def save_run_state(self, session_id: str, state: dict[str, Any]) -> dict[str, Any]:
        merged = dict(state)
        merged["session_id"] = session_id
        merged["updated_at"] = datetime.now(timezone.utc).isoformat()
        path = self.run_file(session_id)
        path.write_text(json.dumps(merged, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return merged

    def build_prompt_context(self, robot_id: str, session_id: str) -> str:
        """Assemble compact, sparsely-activated SOP + trails + checkpoint context."""
        sop_doc = self.load_robot_sop(robot_id)
        trails = self.read_trails(robot_id=robot_id, limit=12)
        run = self.load_run_state(session_id)

        parts = []
        if sop_doc:
            parts.append("=== 激活的机型 SOP 契约 ===\n" + sop_doc)
        if trails:
            trail_lines = "\n".join(f"- {t['raw']}" for t in trails)
            parts.append("=== 实盘避坑痕量 (trails.log) ===\n" + trail_lines)
        if run.get("goal") or run.get("steps"):
            parts.append(
                "=== 当前任务断点账本 (run.yaml) ===\n"
                + f"目标: {run.get('goal') or '(未设定)'}\n"
                + f"阶段: {run.get('phase')}\n"
                + f"已完成步骤数: {len(run.get('steps') or [])}"
            )
        return "\n\n".join(parts)
