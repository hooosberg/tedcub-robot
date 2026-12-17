#!/usr/bin/env python3
"""Static Release & Privacy Hygiene Auditor for Tedcub Robot.

Verifies locally (no network/remote calls) that the repository meets open-source
release hygiene standards:
  1. Zero real API keys / tokens across code, docs, SOPs, and scripts.
  2. Zero hardcoded personal host paths (`/Users/<name>/`, `/home/<name>/`) in deliverable code & docs.
  3. Zero runtime coupling to external repositories (`chat-sop-os`, `_SOP中枢`).
  4. Zero blind-box cheating references (`monitor_ground_truth`) in agent-facing modules.
"""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import json
from pathlib import Path
import re
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent

SECRET_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("google_api_key", re.compile(r"\bAIza[0-9A-Za-z\-_]{25,}\b")),
    ("openai_key", re.compile(r"\bsk-[0-9A-Za-z]{20,}\b")),
    ("github_pat", re.compile(r"\bghp_[0-9A-Za-z]{20,}\b")),
    ("private_key_pem", re.compile(r"-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----")),
]

USER_PATH_RE = re.compile(r"(/Users/[A-Za-z0-9._-]+/|/home/[A-Za-z0-9._-]+/|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\)")
SAFE_DEMO_USERS = {
    "/Users/demo/",
    "/Users/exampleuser/",
    "/Users/alice/",
    "/Users/bob/",
    "/Users/tester/",
    "/home/demo/",
    "/home/user/",
}
EXTERNAL_REPO_RE = re.compile(r"(chat-sop-os|_SOP中枢)")
LEGACY_BRAND_RE = re.compile(r"(q5146242431|NeedleVox|LeanTake|needlevox\.hooosberg|leantake\.hooosberg|ios-simulator|ios_simulator)", re.IGNORECASE)
TOKEN_COMPARE_RE = re.compile(
    r"(TokenOptimizationStage|TOKEN_BENCHMARK_PROFILES|/api/token-optimization/|vs OpenCode|vs Gemini CLI|vs Codex/Claude|167K compact|270K compact|700K compact|aggregateTokenOptimizationSummary|openTokenCalibrator|getTokenOptimizationSummary)",
)
CHEAT_GT_RE = re.compile(r"\bmonitor_ground_truth\b")

TEXT_SUFFIXES = {".py", ".ts", ".tsx", ".js", ".mjs", ".md", ".json", ".toml", ".sh", ".html", ".css", ".yaml", ".yml"}
SKIP_DIRS = {".git", ".venv", "node_modules", "dist", "__pycache__", ".pytest_cache", "runs"}
SKIP_FILES = {"sop/hot-context.yaml"}


@dataclass
class AuditFinding:
    severity: str  # "FAIL" | "WARN"
    rule: str
    file: str
    line: int
    snippet: str


def _iter_files(root: Path, include_paths: list[str]) -> list[Path]:
    files: list[Path] = []
    for rel in include_paths:
        target = root / rel
        if not target.exists():
            continue
        if target.is_file():
            files.append(target)
        else:
            for p in sorted(target.rglob("*")):
                if not p.is_file():
                    continue
                if any(part in SKIP_DIRS for part in p.parts):
                    continue
                if str(p.relative_to(root)) in SKIP_FILES:
                    continue
                if p.suffix.lower() not in TEXT_SUFFIXES:
                    continue
                files.append(p)
    return files


def run_audit(repo_root: Path = REPO_ROOT) -> dict[str, Any]:
    findings: list[AuditFinding] = []
    deliverable_targets = [
        "src",
        "scripts",
        "sop",
        "tests",
        "studio-app/package.json",
        "studio-app/packages",
        "studio-app/scripts",
        "README.md",
        "README.zh-CN.md",
        "CONTRIBUTING.md",
        "SECURITY.md",
        "THIRD_PARTY_NOTICES.md",
        "LICENSE",
        "CITATION.cff",
        ".github",
        "launch_workbench.command",
        "pyproject.toml",
        "setup.sh",
        "docs/ARCHITECTURE.md",
        "docs/TECHNICAL_REPORT.md",
        "docs/PROJECT_CHARTER.md",
        "docs/RELEASE_KIT.md",
    ]
    files = _iter_files(repo_root, deliverable_targets)

    for path in files:
        rel = str(path.relative_to(repo_root))
        try:
            lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except OSError:
            continue
        is_test_or_audit = (
            rel.startswith("tests/")
            or "/verify-" in rel
            or rel.endswith(".test.ts")
            or rel == "scripts/audit_release_hygiene.py"
            or rel == "scripts/benchmark_tedcub_robot.py"
        )
        for idx, line in enumerate(lines, start=1):
            # 1. Secret check (always active; only allow explicit Dummy/TEST_ tokens inside test/bench files)
            for sname, pat in SECRET_PATTERNS:
                m = pat.search(line)
                if m:
                    tok = m.group(0)
                    if is_test_or_audit and any(w in tok.lower() for w in ("dummy", "test", "mock", "fake", "example", "neverleak")):
                        continue
                    findings.append(AuditFinding("FAIL", f"secret:{sname}", rel, idx, line.strip()[:120]))

            # 2. Personal absolute path check (skip tests using explicit demo paths & this auditor's regex itself)
            if rel != "src/embodied_studio/sop_memory/kernel.py" and rel != "scripts/audit_release_hygiene.py":
                m_user = USER_PATH_RE.search(line)
                if m_user:
                    if is_test_or_audit and m_user.group(0) in SAFE_DEMO_USERS:
                        pass
                    else:
                        findings.append(AuditFinding("FAIL", "personal_abs_path", rel, idx, line.strip()[:120]))

            # 3. External repo coupling check inside executable code (src/, scripts/, studio-app/)
            if (rel.startswith("src/") or rel.startswith("scripts/") or rel.startswith("studio-app/")) and rel != "scripts/audit_release_hygiene.py":
                if EXTERNAL_REPO_RE.search(line) and not line.lstrip().startswith(("#", "//", "*")):
                    findings.append(AuditFinding("FAIL", "external_repo_coupling", rel, idx, line.strip()[:120]))

            # 4. Stripped legacy chat-app / contributor / iOS-simulator leakage check
            if rel != "scripts/audit_release_hygiene.py":
                if LEGACY_BRAND_RE.search(line):
                    findings.append(AuditFinding("FAIL", "legacy_unstripped_reference", rel, idx, line.strip()[:120]))
                if TOKEN_COMPARE_RE.search(line):
                    findings.append(AuditFinding("FAIL", "competitor_token_comparison_leak", rel, idx, line.strip()[:120]))

            # 5. Blind-box cheating check inside agent-facing chat / prompt modules
            if rel.startswith("src/embodied_studio/chat/") and CHEAT_GT_RE.search(line):
                findings.append(AuditFinding("FAIL", "blind_box_ground_truth_leak", rel, idx, line.strip()[:120]))

    fails = [f for f in findings if f.severity == "FAIL"]
    return {
        "ok": len(fails) == 0,
        "files_scanned": len(files),
        "fail_count": len(fails),
        "warn_count": len(findings) - len(fails),
        "findings": [asdict(f) for f in findings],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit Tedcub Robot repository release & privacy hygiene.")
    parser.add_argument("--json", action="store_true", help="Output JSON report")
    args = parser.parse_args()

    res = run_audit(REPO_ROOT)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        status = "PASS" if res["ok"] else "FAIL"
        print(f"[Tedcub Robot Hygiene Audit] {status} | files={res['files_scanned']} | fails={res['fail_count']} | warns={res['warn_count']}")
        for f in res["findings"]:
            print(f"  [{f['severity']}] {f['rule']} -> {f['file']}:{f['line']} :: {f['snippet']}")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
