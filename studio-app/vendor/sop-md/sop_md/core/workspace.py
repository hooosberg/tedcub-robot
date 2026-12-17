"""Workspace discovery, fallback precedence, extends: inheritance graph loading, and unit resolution."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

from .constants import safe_read_text
from .parser import parse_frontmatter, parse_yaml_block

_FALLBACK_ROOTS: List[Path] = []


def get_fallback_roots() -> List[Path]:
    return list(_FALLBACK_ROOTS)


def set_fallback_roots(roots: List[Path], replace: bool = True) -> None:
    if replace:
        _FALLBACK_ROOTS[:] = list(roots)
    else:
        for cand in roots:
            if cand not in _FALLBACK_ROOTS:
                _FALLBACK_ROOTS.append(cand)


def clear_fallback_roots() -> None:
    _FALLBACK_ROOTS.clear()


def find_nearest_workspace(start_path: Path) -> Optional[Path]:
    cur = start_path.resolve() if start_path.exists() else start_path
    if cur.is_file():
        cur = cur.parent
    while True:
        cand = cur / "sop-workspace.yaml"
        if cand.is_file():
            return cand
        if cur.parent == cur:
            break
        cur = cur.parent
    return None


def _find_nearest_standalone_sop(start_path: Path) -> Optional[Path]:
    """Level-0 fallback: discover a standalone `SOP.md` upward when no `sop-workspace.yaml` exists."""
    cur = start_path.resolve() if start_path.exists() else start_path
    if cur.is_file():
        cur = cur.parent
    while True:
        cand = cur / "SOP.md"
        if cand.is_file():
            return cand
        if cur.parent == cur:
            break
        cur = cur.parent
    return None


def _find_sop_in_candidate(cand: Path) -> Optional[Path]:
    if not cand.exists():
        return None
    if cand.is_file():
        return cand
    found_ws = find_nearest_workspace(cand)
    if found_ws:
        return found_ws
    return _find_nearest_standalone_sop(cand)


def resolve_workspace_with_source(
    ws_arg: Optional[str],
    fallback_roots: Optional[List[Path]] = None,
    fallback_source: str = "mcp_roots",
) -> Tuple[Optional[Path], Optional[str], Optional[str]]:
    """Resolve `sop-workspace.yaml` or Level-0 `SOP.md` and return `(path, source, error)`.

    Precedence when `ws_arg` is omitted or `.`:
      1. `cwd`: upward discovery from the current working directory.
      2. `mcp_roots`: client-declared MCP roots (`roots/list` or `initialize`).
      3. `env:SOP_WORKSPACE`: global hub fallback when no local workspace exists.
    """
    is_default = ws_arg is None or str(ws_arg).strip() in ("", ".")
    if not is_default:
        p = Path(str(ws_arg).strip()).expanduser().resolve()
        if not p.exists():
            return None, None, f"Workspace path not found: {p}"
        found = _find_sop_in_candidate(p)
        if found is not None:
            return found, "explicit", None
        return (
            None,
            None,
            f"No `sop-workspace.yaml` (or standalone `SOP.md`) found in `{p}` or any parent directory. "
            "Pass the active project's absolute directory path in `workspace` (or set `SOP_WORKSPACE`).",
        )

    cwd_p = Path.cwd().resolve()
    found_cwd = _find_sop_in_candidate(cwd_p)
    if found_cwd is not None:
        return found_cwd, "cwd", None

    active_roots = list(fallback_roots) if fallback_roots is not None else list(_FALLBACK_ROOTS)
    for root_p in active_roots:
        found_root = _find_sop_in_candidate(root_p)
        if found_root is not None:
            return found_root, fallback_source, None

    env_ws = os.environ.get("SOP_WORKSPACE", "").strip()
    if env_ws:
        env_p = Path(env_ws).expanduser().resolve()
        found_env = _find_sop_in_candidate(env_p)
        if found_env is not None:
            return found_env, "env:SOP_WORKSPACE", None

    return (
        None,
        None,
        f"No `sop-workspace.yaml` (or standalone `SOP.md`) found in `{cwd_p}` or any parent directory. "
        "Pass the active project's absolute directory path in `workspace` (or set `SOP_WORKSPACE`).",
    )


def resolve_workspace_arg(ws_arg: Optional[str]) -> Tuple[Optional[Path], Optional[str]]:
    """Resolve `sop-workspace.yaml` or Level-0 `SOP.md` via explicit path, CWD, MCP roots, or `SOP_WORKSPACE`."""
    ws_path, _, ws_err = resolve_workspace_with_source(ws_arg)
    return ws_path, ws_err


def load_workspace(ws_file: Path, _seen: Optional[Set[Path]] = None, _stack: Optional[Set[Path]] = None) -> Dict[str, object]:
    ws_resolved = ws_file.expanduser().resolve()
    # Level-0 Standalone `SOP.md` (or direct `*.sop.md`) zero-ceremony synthesis
    if ws_resolved.is_file() and (ws_resolved.name == "SOP.md" or ws_resolved.name.endswith(".sop.md")):
        l0_dir = ws_resolved.parent
        l0_trails = (l0_dir / "trails.log").resolve()
        l0_runs = (l0_dir / "runs").resolve()
        return {
            "ws_dir": l0_dir,
            "env": {},
            "mounts": {},
            "registry": {},
            "masters": [ws_resolved],
            "runs_dir": l0_runs,
            "runs_dirs": [l0_runs],
            "trails_file": l0_trails,
            "write_trails_file": l0_trails,
            "trails_files": [l0_trails],
            "extends_cycles": [],
            "load_errors": [],
        }
    seen = _seen if _seen is not None else set()
    stack = set(_stack) if _stack is not None else set()
    empty_ctx: Dict[str, object] = {
        "ws_dir": ws_resolved.parent,
        "env": {},
        "mounts": {},
        "registry": {},
        "masters": [],
        "runs_dir": ws_resolved.parent / "runs",
        "runs_dirs": [],
        "trails_file": ws_resolved.parent / "trails.log",
        "write_trails_file": ws_resolved.parent / "trails.log",
        "trails_files": [],
        "extends_cycles": [],
        "load_errors": [],
    }
    if ws_resolved in stack:
        cyc = dict(empty_ctx)
        cyc["extends_cycles"] = [f"Circular workspace extends detected at `{ws_resolved.name}`"]
        return cyc
    if ws_resolved in seen:
        return dict(empty_ctx)
    seen.add(ws_resolved)
    stack.add(ws_resolved)

    ws_dir = ws_resolved.parent
    raw_txt, read_err = safe_read_text(ws_resolved)
    if raw_txt is None:
        err_ctx = dict(empty_ctx)
        err_ctx["load_errors"] = [read_err or f"Unreadable workspace file: {ws_resolved}"]
        return err_ctx
    ws = parse_yaml_block(raw_txt)

    env: Dict[str, str] = {}
    mounts: Dict[str, Path] = {}
    registry: Dict[str, Path] = {}
    masters: List[Path] = []
    runs_dirs: List[Path] = []
    trails_files: List[Path] = []
    extends_cycles: List[str] = []
    load_errors: List[str] = []

    ext_val = ws.get("extends")
    if isinstance(ext_val, list):
        raw_extends = [str(x) for x in ext_val if str(x).strip()]
    elif isinstance(ext_val, str) and ext_val.strip():
        raw_extends = [ext_val.strip()]
    else:
        raw_extends = []

    for ext in raw_extends:
        cand_parent = (ws_dir / ext).resolve()
        if cand_parent.is_dir():
            cand_parent = (cand_parent / "sop-workspace.yaml").resolve()
        if cand_parent.is_file():
            pctx = load_workspace(cand_parent, seen, stack)
            env.update(pctx["env"])  # type: ignore[arg-type]
            mounts.update(pctx["mounts"])  # type: ignore[arg-type]
            registry.update(pctx["registry"])  # type: ignore[arg-type]
            for pm in pctx["masters"]:  # type: ignore[union-attr]
                if pm not in masters:
                    masters.append(pm)
            extends_cycles.extend(pctx.get("extends_cycles", []))  # type: ignore[arg-type]
            load_errors.extend(pctx.get("load_errors", []))  # type: ignore[arg-type]
            for tf in pctx["trails_files"]:  # type: ignore[union-attr]
                if tf not in trails_files:
                    trails_files.append(tf)
            for rd in pctx.get("runs_dirs", []):  # type: ignore[union-attr]
                if rd not in runs_dirs:
                    runs_dirs.append(rd)
        else:
            load_errors.append(f"Workspace `{ws_resolved.name}` extends missing target: {cand_parent}")

    raw_mounts = ws.get("mounts") if isinstance(ws.get("mounts"), dict) else {}
    raw_reg = ws.get("registry") if isinstance(ws.get("registry"), dict) else {}
    raw_masters = ws.get("masters") if isinstance(ws.get("masters"), list) else []
    raw_env = ws.get("env") if isinstance(ws.get("env"), dict) else {}

    env.update({str(k): str(v) for k, v in raw_env.items()})
    mounts.update({str(k): (ws_dir / str(v)).resolve() for k, v in raw_mounts.items()})
    registry.update({
        (str(k) if str(k).startswith("sop://") else f"sop://{k}"): (ws_dir / str(v)).resolve()
        for k, v in raw_reg.items()
    })
    for m in raw_masters:
        mp = (ws_dir / str(m)).resolve()
        if mp not in masters:
            masters.append(mp)

    runs_dir = (ws_dir / str(ws.get("runs_dir", "runs"))).resolve()
    if runs_dir not in runs_dirs:
        runs_dirs.append(runs_dir)

    raw_extra_runs = ws.get("extra_runs_dirs")
    if isinstance(raw_extra_runs, list):
        extra_runs_list = [str(x).strip() for x in raw_extra_runs if str(x).strip()]
    elif isinstance(raw_extra_runs, str) and raw_extra_runs.strip():
        extra_runs_list = [raw_extra_runs.strip()]
    else:
        extra_runs_list = []
    for er in extra_runs_list:
        er_path = (ws_dir / er).resolve()
        if er_path not in runs_dirs:
            runs_dirs.append(er_path)

    declared_local_trails = "trails_file" in ws
    local_trails = (ws_dir / str(ws.get("trails_file", "trails.log"))).resolve()
    inherited_existing_trails = [tf for tf in trails_files if tf.is_file()]
    if local_trails not in trails_files:
        trails_files.append(local_trails)

    # Thin Anchor workspaces without an explicit trails_file or local trails.log write back to the inherited hub log
    if declared_local_trails or local_trails.is_file() or not inherited_existing_trails:
        write_trails_file = local_trails
    else:
        write_trails_file = inherited_existing_trails[-1]

    return {
        "ws_dir": ws_dir,
        "env": env,
        "mounts": mounts,
        "registry": registry,
        "masters": masters,
        "runs_dir": runs_dir,
        "runs_dirs": runs_dirs,
        "trails_file": local_trails,
        "write_trails_file": write_trails_file,
        "trails_files": trails_files,
        "extends_cycles": extends_cycles,
        "load_errors": load_errors,
    }



def resolve_unit_ref(ref: str, parent_sop: Path, registry: Dict[str, Path]) -> Optional[Path]:
    if ref.startswith("sop://"):
        return registry.get(ref)
    return (parent_sop.parent / ref).resolve()

