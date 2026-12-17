"""Static contract validation, workspace DAG verification, run.yaml checks, and leak sanitization."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Dict, List, Set, Tuple

from .constants import (
    EMAIL_PATTERN,
    FIELD_NOTES_HEADING_RE,
    ID_PATTERN,
    LOCAL_PATH_PATTERNS,
    MAX_SOP_TEXT_BYTES,
    RFC2119_PATTERN,
    RUNS_ARCHIVE_DIRNAME,
    SAFE_EMAIL_DOMAINS,
    SECRET_PATTERNS,
    SKIP_WALK_DIRS,
    VALID_GATES,
    VALID_RUN_STATUSES,
    VALID_RUN_UNIT_STATUSES,
    VALID_VERSIONS,
    _emit_json,
    safe_read_text,
)
from .parser import extract_field_notes, normalize_unit_entry, parse_frontmatter, parse_yaml_block
from .trails import lint_trails_file
from .workspace import find_nearest_workspace, load_workspace, resolve_unit_ref, resolve_workspace_with_source


def _iter_safe_files(target: Path) -> List[Path]:
    """Cycle-safe directory walker that skips heavy vendored/build folders and circular directory symlinks."""
    if target.is_file():
        return [target]
    results: List[Path] = []
    visited_dirs: Set[Tuple[int, int]] = set()
    for root_s, dirs, files in os.walk(str(target), followlinks=True):
        root_p = Path(root_s)
        try:
            st = root_p.stat()
            dir_key = (st.st_dev, st.st_ino)
        except OSError:
            dirs[:] = []
            continue
        if dir_key in visited_dirs:
            dirs[:] = []
            continue
        visited_dirs.add(dir_key)
        dirs[:] = sorted(d for d in dirs if d not in SKIP_WALK_DIRS)
        for fname in sorted(files):
            fp = root_p / fname
            if fp.is_file():
                results.append(fp)
    return results


def collect_sop_files(target: Path) -> List[Path]:
    if target.is_file():
        return [target]
    target_resolved = target.resolve()
    candidates: List[Path] = []
    for fp in _iter_safe_files(target_resolved):
        try:
            rel_parts = fp.resolve().relative_to(target_resolved).parts
        except ValueError:
            rel_parts = fp.parts
        if "templates" in rel_parts or ".git" in rel_parts:
            continue
        if fp.name == "SOP.md" or fp.name.endswith(".sop.md"):
            candidates.append(fp)
    return candidates


def cmd_validate(target_str: str, as_json: bool = False) -> int:
    target = Path(target_str).expanduser().resolve()
    if not target.exists():
        if as_json:
            _emit_json({"ok": False, "error": f"Path not found: {target}", "errors": [f"Path not found: {target}"], "warnings": []})
        else:
            print(f"[ERROR] Path not found: {target}")
        return 1

    sop_files = collect_sop_files(target)
    if not sop_files:
        if as_json:
            _emit_json({"ok": True, "target": str(target), "files_validated": 0, "errors": [], "warnings": [f"No SOP.md or *.sop.md files found under {target}"]})
        else:
            print(f"[WARN] No SOP.md or *.sop.md files found under {target}")
        return 0

    errors: List[str] = []
    warnings: List[str] = []
    ws_cache: Dict[Path, Dict[str, Path]] = {}

    for sop_path in sop_files:
        rel = sop_path.relative_to(target if target.is_dir() else target.parent)
        raw_txt, read_err = safe_read_text(sop_path)
        if raw_txt is None:
            errors.append(f"{rel}: {read_err}")
            continue
        fm, body = parse_frontmatter(raw_txt)

        if fm is None:
            errors.append(f"{rel}: Missing YAML frontmatter (`--- ... ---`).")
            continue

        for req in ("sop_version", "id", "kind", "title", "gate"):
            if not fm.get(req):
                errors.append(f"{rel}: Missing required contract field `{req}`.")

        ver = str(fm.get("sop_version", ""))
        if ver and ver not in VALID_VERSIONS:
            errors.append(f"{rel}: Unsupported `sop_version: {ver}` (expected one of {sorted(VALID_VERSIONS)}).")

        sop_id = str(fm.get("id", ""))
        if sop_id and not ID_PATTERN.match(sop_id):
            errors.append(f"{rel}: `id: {sop_id}` must be lowercase kebab-case (`a-z0-9-`).")

        gate = str(fm.get("gate", ""))
        if gate and gate not in VALID_GATES:
            errors.append(f"{rel}: Invalid `gate: {gate}` (expected one of {sorted(VALID_GATES)}).")

        kind = str(fm.get("kind", ""))
        if kind not in ("master", "sub"):
            errors.append(f"{rel}: Invalid `kind: {kind}` (expected `master` or `sub`).")
            continue

        if kind == "master":
            if "state_file" in fm and not str(fm.get("state_file", "")).strip():
                errors.append(f"{rel}: Master SOP `state_file` cannot be empty when declared.")
            if "units" not in fm:
                errors.append(f"{rel}: Master SOP missing required field `units`.")
            units = fm.get("units")
            if isinstance(units, list) and units:
                ws_file = find_nearest_workspace(sop_path)
                registry: Dict[str, Path] = {}
                if ws_file:
                    if ws_file not in ws_cache:
                        ws_cache[ws_file] = load_workspace(ws_file)["registry"]  # type: ignore[assignment]
                    registry = ws_cache[ws_file]
                for uitem in units:
                    uref, _ = normalize_unit_entry(uitem)
                    resolved = resolve_unit_ref(uref, sop_path, registry)
                    if not resolved or not resolved.is_file():
                        errors.append(f"{rel}: Broken Sub-SOP reference -> `{uref}`")
            else:
                errors.append(f"{rel}: `units` must be a non-empty YAML list.")

        elif kind == "sub":
            for s_opt in ("inputs", "outputs"):
                if s_opt in fm and not isinstance(fm.get(s_opt), list):
                    errors.append(f"{rel}: Sub-SOP `{s_opt}` must be a YAML list when declared.")
            if not RFC2119_PATTERN.search(body):
                warnings.append(f"{rel}: Sub-SOP body contains no RFC 2119 invariants (MUST / MUST NOT / SHOULD).")
            if "field notes" not in body.lower() and "备忘" not in body:
                warnings.append(f"{rel}: Sub-SOP should include a `Field Notes` operational lessons section.")
            notes = extract_field_notes(body)
            if len(notes) > 12:
                warnings.append(f"{rel}: `Field Notes` has {len(notes)} entries (>12 soft cap; consolidate recommended).")

    if as_json:
        _emit_json({
            "ok": not errors,
            "target": str(target),
            "files_validated": len(sop_files),
            "errors": errors,
            "warnings": warnings,
        })
        return 1 if errors else 0

    print(f"Validated {len(sop_files)} SOP contract file(s) in `{target.name}`:")
    for w in warnings:
        print(f"  [WARN]  {w}")
    for e in errors:
        print(f"  [ERROR] {e}")

    if errors:
        print(f"\nResult: FAILED ({len(errors)} error(s), {len(warnings)} warning(s)).")
        return 1
    print(f"\nResult: PASSED (0 errors, {len(warnings)} warning(s)).")
    return 0


def _has_non_url_hardcoded_env(body: str, ev: str) -> bool:
    """Return True if `ev` (>= 16 chars) appears in prose outside URLs and Field Notes historical links."""
    if len(ev) < 16 or ev not in body:
        return False
    main_body = re.split(FIELD_NOTES_HEADING_RE.pattern, body, maxsplit=1, flags=re.IGNORECASE | re.MULTILINE)[0]
    stripped_urls = re.sub(r"https?://[^\s)`\"'>]+", "", main_body)
    return ev in stripped_urls


def _validate_run_file(rf: Path) -> List[str]:
    """Validate an active run.yaml file against core schema/sop-run.schema.json invariants."""
    errs: List[str] = []
    raw_txt, read_err = safe_read_text(rf)
    if raw_txt is None:
        return [f"[RUN] {rf.name}: {read_err}"]
    rdata = parse_yaml_block(raw_txt)
    for req in ("sop_id", "run_id", "stage", "status"):
        if not str(rdata.get(req, "")).strip():
            errs.append(f"[RUN] {rf}: Missing required field `{req}`.")
    st = str(rdata.get("status", "")).strip()
    if st and st not in VALID_RUN_STATUSES:
        errs.append(f"[RUN] {rf}: Invalid `status: {st}` (expected one of {sorted(VALID_RUN_STATUSES)}).")
    units_val = rdata.get("units")
    if isinstance(units_val, dict):
        for uid, umeta in units_val.items():
            if not isinstance(umeta, dict):
                continue
            ust = str(umeta.get("status", "")).strip()
            if ust and ust not in VALID_RUN_UNIT_STATUSES:
                errs.append(f"[RUN] {rf}: Unit `{uid}` has invalid status `{ust}`.")
            ugate = str(umeta.get("gate", "")).strip()
            if ugate and ugate not in VALID_GATES:
                errs.append(f"[RUN] {rf}: Unit `{uid}` has invalid gate `{ugate}`.")
    return errs


def cmd_validate_graph(ws_file_str: str, as_json: bool = False) -> int:
    ws_path, ws_source, ws_err = resolve_workspace_with_source(ws_file_str)
    if ws_path is None:
        if as_json:
            _emit_json({"ok": False, "error": ws_err, "errors": [ws_err], "warnings": []})
        else:
            print(f"[ERROR] {ws_err}")
        return 1

    ctx = load_workspace(ws_path)
    env: Dict[str, str] = ctx["env"]  # type: ignore[assignment]
    mounts: Dict[str, Path] = ctx["mounts"]  # type: ignore[assignment]
    registry: Dict[str, Path] = ctx["registry"]  # type: ignore[assignment]
    masters: List[Path] = ctx["masters"]  # type: ignore[assignment]
    runs_dir: Path = ctx["runs_dir"]  # type: ignore[assignment]

    errors: List[str] = []
    warnings: List[str] = []
    adj: Dict[Path, List[Path]] = {}

    for cyc_msg in ctx.get("extends_cycles", []):  # type: ignore[union-attr]
        errors.append(f"[CYCLE] {cyc_msg}")
    for lerr in ctx.get("load_errors", []):  # type: ignore[union-attr]
        errors.append(lerr)

    for alias, mp in mounts.items():
        if not mp.exists():
            errors.append(f"Mount `@{alias}` points to missing directory: {mp}")

    for uri, up in registry.items():
        if not up.is_file():
            errors.append(f"Registry `{uri}` points to missing file: {up}")
            continue
        raw_txt, read_err = safe_read_text(up)
        if raw_txt is None:
            errors.append(f"{up.name}: {read_err}")
            continue
        ufm, ubody = parse_frontmatter(raw_txt)
        if not ufm:
            errors.append(f"{up.name}: Missing frontmatter.")
            continue
        notes = extract_field_notes(ubody)
        if len(notes) > 12:
            warnings.append(f"{uri}: Field Notes has {len(notes)} entries (>12 soft cap; consolidate recommended).")
        for ek, ev in env.items():
            if _has_non_url_hardcoded_env(ubody, ev):
                warnings.append(
                    f"[ENV-SSOT] {uri} hardcodes env value `{ev}`; reference `env.{ek}` symbolically instead."
                )

    for mpath in masters:
        if not mpath.is_file():
            errors.append(f"Master SOP not found: {mpath}")
            continue
        m_txt, m_err = safe_read_text(mpath)
        if m_txt is None:
            errors.append(f"{mpath.name}: {m_err}")
            continue
        fm, _ = parse_frontmatter(m_txt)
        if not fm:
            errors.append(f"{mpath.name}: Missing frontmatter.")
            continue

        available: Set[str] = set(str(x) for x in fm.get("inputs", [])) if isinstance(fm.get("inputs"), list) else set()
        units = fm.get("units", []) if isinstance(fm.get("units"), list) else []
        adj.setdefault(mpath, [])

        for uitem in units:
            uref, binds = normalize_unit_entry(uitem)
            upath = resolve_unit_ref(uref, mpath, registry)
            if not upath or not upath.is_file():
                errors.append(f"{mpath.name}: Unresolved unit reference `{uref}`")
                continue
            adj[mpath].append(upath)
            u_txt, u_err = safe_read_text(upath)
            if u_txt is None:
                errors.append(f"{upath.name}: {u_err}")
                continue
            ufm, _ = parse_frontmatter(u_txt)
            if not ufm:
                errors.append(f"{upath.name}: Missing frontmatter.")
                continue

            u_in = ufm.get("inputs", []) if isinstance(ufm.get("inputs"), list) else []
            u_out = ufm.get("outputs", []) if isinstance(ufm.get("outputs"), list) else []
            missing = []
            for slot in u_in:
                slot_s = str(slot)
                src_name = binds.get(slot_s, slot_s)
                if src_name not in available:
                    missing.append(f"{slot_s}<-{src_name}" if slot_s in binds else slot_s)
            if missing:
                errors.append(
                    f"[CONTRACT] {mpath.name} -> `{uref}` missing inputs {missing}; upstream provides {sorted(available)}"
                )
            available.update(str(o) for o in u_out)

            if ufm.get("kind") == "master":
                expand_stack: List[Path] = [upath]
                expanded: Set[Path] = set()
                while expand_stack:
                    cur_m = expand_stack.pop()
                    if cur_m in expanded or not cur_m.is_file():
                        continue
                    expanded.add(cur_m)
                    cm_txt, _ = safe_read_text(cur_m)
                    if cm_txt is None:
                        continue
                    cm_fm, _ = parse_frontmatter(cm_txt)
                    if not cm_fm or cm_fm.get("kind") != "master":
                        continue
                    adj.setdefault(cur_m, [])
                    for su in (cm_fm.get("units", []) if isinstance(cm_fm.get("units"), list) else []):
                        sref, _ = normalize_unit_entry(su)
                        spath = resolve_unit_ref(sref, cur_m, registry)
                        if spath and spath.is_file():
                            if spath not in adj[cur_m]:
                                adj[cur_m].append(spath)
                            if spath not in expanded:
                                expand_stack.append(spath)

        declared_out = fm.get("outputs", []) if isinstance(fm.get("outputs"), list) else []
        miss_out = [str(o) for o in declared_out if str(o) not in available]
        if miss_out:
            errors.append(f"[CONTRACT] {mpath.name} promises outputs {miss_out} never produced by its units.")

    visited: Set[Path] = set()

    def dfs_cycle(node: Path, stack: Set[Path]) -> None:
        stack.add(node)
        for nxt in adj.get(node, []):
            if nxt in stack:
                errors.append(f"[CYCLE] Circular dependency detected: `{node.name}` -> `{nxt.name}`")
            elif nxt not in visited:
                dfs_cycle(nxt, stack)
        stack.remove(node)
        visited.add(node)

    for node in list(adj.keys()):
        if node not in visited:
            dfs_cycle(node, set())

    # Validate hot run.yaml files across all declared runs_dirs (skipping runs/archive/)
    runs_checked = 0
    seen_run_files: Set[Path] = set()
    candidate_runs_dirs: List[Path] = list(ctx.get("runs_dirs", [runs_dir]))  # type: ignore[arg-type]
    if runs_dir not in candidate_runs_dirs:
        candidate_runs_dirs.append(runs_dir)
    for rdir in candidate_runs_dirs:
        if not rdir.is_dir():
            continue
        for rf in sorted(rdir.rglob("run.yaml")):
            if not rf.is_file():
                continue
            try:
                rf_resolved = rf.resolve()
                rel_parts = rf.relative_to(rdir).parts
            except (OSError, ValueError):
                continue
            if rf_resolved in seen_run_files or RUNS_ARCHIVE_DIRNAME in rel_parts:
                continue
            seen_run_files.add(rf_resolved)
            runs_checked += 1
            errors.extend(_validate_run_file(rf))

    for tf in ctx["trails_files"]:  # type: ignore[union-attr]
        for li in lint_trails_file(tf):
            warnings.append(f"[TRAIL-LINT] {li}")

    if as_json:
        _emit_json({
            "ok": not errors,
            "workspace": str(ws_path),
            "workspace_source": ws_source,
            "counts": {
                "masters": len(masters),
                "registered_nodes": len(registry),
                "mounts": len(mounts),
                "runs_checked": runs_checked,
            },
            "errors": errors,
            "warnings": warnings,
        })
        return 1 if errors else 0

    print(
        f"SOP.md Graph Validation for `{ws_path.name}` "
        f"({len(masters)} masters, {len(registry)} registered nodes, {len(mounts)} mounts):"
    )
    for w in warnings:
        print(f"  [WARN]  {w}")
    for e in errors:
        print(f"  [ERROR] {e}")
    if errors:
        print(f"\nResult: FAILED ({len(errors)} error(s), {len(warnings)} warning(s)).")
        return 1
    print(f"\nResult: PASSED (0 errors, {len(warnings)} warning(s)).")
    return 0



def cmd_sanitize(target_str: str, allow_domains: List[str], as_json: bool = False) -> int:
    target = Path(target_str).expanduser().resolve()
    if not target.exists():
        if as_json:
            _emit_json({"ok": False, "error": f"Path not found: {target}", "findings": []})
        else:
            print(f"[ERROR] Path not found: {target}")
        return 1

    allowed = set(SAFE_EMAIL_DOMAINS) | {d.lower() for d in allow_domains}
    text_exts = {".md", ".yaml", ".yml", ".json", ".cff", ".txt", ".py", ".sh", ".csv", ".log", ".toml", ".ini", ".cfg", ".env"}
    dotfile_names = {".env", ".gitignore", ".npmrc", ".pypirc", ".netrc"}
    self_constants = Path(__file__).resolve().with_name("constants.py")
    base_dir = target if target.is_dir() else target.parent
    files = _iter_safe_files(target)

    findings: List[str] = []
    skipped_non_utf8: List[str] = []
    scanned = 0

    for fp in files:
        if not fp.is_file():
            continue
        try:
            fp_resolved = fp.resolve()
        except OSError:
            continue
        if fp_resolved == self_constants:
            continue
        try:
            rel = fp_resolved.relative_to(base_dir)
        except ValueError:
            rel = Path(fp.name)
        if any(p in SKIP_WALK_DIRS for p in rel.parts):
            continue
        is_candidate_name = (
            fp.suffix.lower() in text_exts
            or fp.name.startswith("LICENSE")
            or fp.name.lower() in dotfile_names
            or fp.name.lower().startswith(".env.")
        )
        if not is_candidate_name:
            continue
        try:
            if fp.stat().st_size > MAX_SOP_TEXT_BYTES:
                continue
        except OSError:
            continue

        scanned += 1
        try:
            with fp.open("r", encoding="utf-8") as fh:
                for lineno, line in enumerate(fh, start=1):
                    for label, pat in LOCAL_PATH_PATTERNS:
                        m = pat.search(line)
                        if m:
                            findings.append(f"{rel}:{lineno} [{label}] -> `{m.group(0)}`")
                    for label, pat in SECRET_PATTERNS:
                        m = pat.search(line)
                        if m:
                            findings.append(f"{rel}:{lineno} [{label}] -> `{m.group(0)}`")
                    for em in EMAIL_PATTERN.finditer(line):
                        if em.group(1).lower() not in allowed:
                            findings.append(f"{rel}:{lineno} [Email `{em.group(0)}`] (use example.com or --allow-domain)")
        except UnicodeDecodeError:
            skipped_non_utf8.append(str(rel))
            continue
        except OSError:
            continue

    if as_json:
        _emit_json({
            "ok": not findings,
            "target": str(target),
            "files_scanned": scanned,
            "findings": findings,
            "skipped_non_utf8": skipped_non_utf8,
        })
        return 1 if findings else 0

    print(f"Sanitization scan completed across {scanned} file(s):")
    for sf in skipped_non_utf8:
        print(f"  [WARN] Skipped non-UTF-8 file (manual review recommended): {sf}")
    if findings:
        for item in findings:
            print(f"  [LEAK RISK] {item}")
        print(f"\nResult: BLOCKED ({len(findings)} item(s) flagged).")
        return 1
    print("\nResult: CLEAN (0 local paths, secrets, profile hashes, or private emails detected).")
    return 0

