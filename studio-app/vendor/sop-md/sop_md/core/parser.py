"""Zero-dependency YAML subset, frontmatter, Field Notes, and unit-binding parser."""

from __future__ import annotations

import re
from typing import Dict, List, Optional, Tuple

from .constants import FIELD_NOTES_HEADING_RE


def strip_yaml_inline_comment(val: str) -> str:
    """Strip unquoted `# ...` inline comments while preserving `#` inside single or double quotes."""
    in_quote: Optional[str] = None
    escaped = False
    for idx, ch in enumerate(val):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_quote == '"':
            escaped = True
            continue
        if ch in ('"', "'"):
            if in_quote is None:
                in_quote = ch
            elif in_quote == ch:
                in_quote = None
            continue
        if ch == "#" and in_quote is None and (idx == 0 or val[idx - 1].isspace()):
            return val[:idx].rstrip()
    return val.rstrip()


def unquote_yaml_scalar(val: str) -> str:
    cleaned = strip_yaml_inline_comment(val).strip()
    if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in ('"', "'"):
        inner = cleaned[1:-1]
        if cleaned[0] == '"':
            inner = inner.replace('\\"', '"').replace("\\\\", "\\")
        else:
            inner = inner.replace("''", "'")
        return inner
    return cleaned


def split_yaml_key_value(line: str) -> Optional[Tuple[str, str]]:
    """Split on the first unquoted `:` followed by whitespace or end-of-line (preserves `sop://` and quoted `:` keys)."""
    in_quote: Optional[str] = None
    escaped = False
    n = len(line)
    for idx, ch in enumerate(line):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_quote == '"':
            escaped = True
            continue
        if ch in ('"', "'"):
            if in_quote is None:
                in_quote = ch
            elif in_quote == ch:
                in_quote = None
            continue
        if ch == ":" and in_quote is None and (idx + 1 == n or line[idx + 1].isspace()):
            return line[:idx], line[idx + 1 :]
    return None


def split_flow_items(inner: str, sep: str = ",") -> List[str]:
    """Split flow sequence/map items on unquoted separators."""
    items: List[str] = []
    buf: List[str] = []
    in_quote: Optional[str] = None
    escaped = False
    for ch in inner:
        if escaped:
            buf.append(ch)
            escaped = False
            continue
        if ch == "\\" and in_quote == '"':
            buf.append(ch)
            escaped = True
            continue
        if ch in ('"', "'"):
            if in_quote is None:
                in_quote = ch
            elif in_quote == ch:
                in_quote = None
            buf.append(ch)
            continue
        if ch == sep and in_quote is None:
            piece = "".join(buf).strip()
            if piece:
                items.append(piece)
            buf = []
            continue
        buf.append(ch)
    tail = "".join(buf).strip()
    if tail:
        items.append(tail)
    return items


def parse_yaml_block(text: str) -> Dict[str, object]:
    """Pure-stdlib YAML subset parser supporting flat maps/lists, flow collections, `units` lists with `use:`/`bind:`, and nested `run.yaml` unit maps."""
    data: Dict[str, object] = {}
    section: Optional[str] = None
    in_bind = False
    current_unit: Optional[Dict[str, object]] = None
    current_run_unit: Optional[str] = None
    multiline_key: Optional[str] = None
    multiline_style: str = ">"
    multiline_indent: Optional[int] = None
    multiline_buf: List[str] = []

    def flush_multiline() -> None:
        nonlocal multiline_key, multiline_buf, multiline_indent
        if multiline_key is not None:
            if multiline_style.startswith("|"):
                data[multiline_key] = "\n".join(multiline_buf).strip("\n")
            else:
                data[multiline_key] = " ".join(s.strip() for s in multiline_buf if s.strip())
            multiline_key = None
            multiline_indent = None
            multiline_buf = []

    cleaned_text = text.lstrip("\ufeff")
    for raw in cleaned_text.splitlines():
        expanded = raw.expandtabs(2)
        stripped = expanded.strip()
        indent = len(expanded) - len(expanded.lstrip(" "))

        if multiline_key is not None:
            if not stripped:
                multiline_buf.append("")
                continue
            if indent >= 2:
                if multiline_indent is None:
                    multiline_indent = indent
                strip_n = min(multiline_indent, indent)
                multiline_buf.append(expanded[strip_n:] if multiline_style.startswith("|") else stripped)
                continue
            flush_multiline()

        if not stripped or stripped.startswith("#"):
            continue

        top_kv = split_yaml_key_value(stripped) if (indent == 0 and not stripped.startswith("- ")) else None
        if top_kv is not None:
            section = None
            in_bind = False
            current_unit = None
            current_run_unit = None
            key_raw, rest_raw = top_kv
            key = unquote_yaml_scalar(key_raw)
            rest = strip_yaml_inline_comment(rest_raw).strip()
            if rest in (">", ">-", "|", "|-"):
                multiline_key = key
                multiline_style = rest
                multiline_indent = None
                multiline_buf = []
            elif rest == "":
                section = key
                data[key] = (
                    []
                    if key in ("masters", "units", "blockers", "triggers", "inputs", "outputs", "extends", "targets", "also_touches")
                    else {}
                )
            elif rest.startswith("[") and rest.endswith("]"):
                inner = rest[1:-1].strip()
                data[key] = [unquote_yaml_scalar(x) for x in split_flow_items(inner)] if inner else []
            elif rest == "{}":
                data[key] = {}
            else:
                data[key] = unquote_yaml_scalar(rest_raw)
            continue

        if section == "units":
            if indent >= 2 and (stripped == "-" or stripped.startswith("- ")):
                current_run_unit = None
                units_val = data.get("units")
                if not isinstance(units_val, list):
                    units_val = []
                    data["units"] = units_val
                in_bind = False
                item_body = stripped[1:].strip()
                if not item_body:
                    continue
                use_kv = split_yaml_key_value(item_body)
                if use_kv is not None and unquote_yaml_scalar(use_kv[0]) == "use":
                    ref = unquote_yaml_scalar(use_kv[1])
                    current_unit = {"use": ref, "bind": {}}
                    units_val.append(current_unit)
                else:
                    ref = unquote_yaml_scalar(item_body)
                    current_unit = {"use": ref, "bind": {}}
                    units_val.append(current_unit)
                continue
            if indent >= 4 and stripped.startswith("bind:") and current_unit is not None:
                rest = strip_yaml_inline_comment(stripped.split(":", 1)[1]).strip()
                if rest.startswith("{") and rest.endswith("}"):
                    for pair in split_flow_items(rest[1:-1]):
                        pkv = split_yaml_key_value(pair)
                        if pkv is not None:
                            bk, bv = pkv
                            current_unit["bind"][unquote_yaml_scalar(bk)] = unquote_yaml_scalar(bv)  # type: ignore[index]
                    in_bind = False
                else:
                    in_bind = True
                continue
            if indent >= 6 and in_bind and current_unit is not None:
                bkv = split_yaml_key_value(stripped)
                if bkv is not None:
                    bk, bv = bkv
                    current_unit["bind"][unquote_yaml_scalar(bk)] = unquote_yaml_scalar(bv)  # type: ignore[index]
                    continue
            # Support nested mapping `units: { <unit_id>: { status: ..., gate: ..., notes: ... } }` used by `run.yaml`
            if current_unit is None:
                rkv = split_yaml_key_value(stripped)
                if rkv is not None:
                    k_raw, v_raw = rkv
                    k_clean = unquote_yaml_scalar(k_raw)
                    v_clean = strip_yaml_inline_comment(v_raw).strip()
                    if indent == 2 and v_clean == "" and k_clean:
                        units_map = data.get("units")
                        if not isinstance(units_map, dict):
                            units_map = {}
                            data["units"] = units_map
                        units_map[k_clean] = {}
                        current_run_unit = k_clean
                        continue
                    if indent >= 4 and current_run_unit is not None and isinstance(data.get("units"), dict) and k_clean:
                        unit_entry = data["units"].get(current_run_unit)  # type: ignore[union-attr]
                        if isinstance(unit_entry, dict):
                            unit_entry[k_clean] = unquote_yaml_scalar(v_raw)
                        continue

        if section and indent >= 2:
            if stripped == "-" or stripped.startswith("- "):
                item_val = unquote_yaml_scalar(stripped[1:])
                lst = data.get(section)
                if not isinstance(lst, list):
                    lst = []
                    data[section] = lst
                if item_val:
                    lst.append(item_val)
            else:
                mkv = split_yaml_key_value(stripped)
                if mkv is not None:
                    mp = data.get(section)
                    if not isinstance(mp, dict):
                        mp = {}
                        data[section] = mp
                    mk, mv = mkv
                    mk_clean = unquote_yaml_scalar(mk)
                    mv_clean = unquote_yaml_scalar(mv)
                    if mk_clean:
                        mp[mk_clean] = mv_clean

    flush_multiline()
    return data


def parse_frontmatter(text: str) -> Tuple[Optional[Dict[str, object]], str]:
    cleaned = text.lstrip("\ufeff")
    lines = cleaned.splitlines()
    if not lines or lines[0].strip() != "---":
        return None, cleaned
    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() in ("---", "..."):
            end_idx = idx
            break
    if end_idx is None:
        return None, cleaned
    return parse_yaml_block("\n".join(lines[1:end_idx])), "\n".join(lines[end_idx + 1 :])


def extract_field_notes(body: str) -> List[str]:
    notes: List[str] = []
    in_sec = False
    for line in body.splitlines():
        if FIELD_NOTES_HEADING_RE.match(line):
            in_sec = True
            continue
        if in_sec and line.startswith("## "):
            break
        if in_sec and line.strip().startswith("- "):
            notes.append(line.strip())
    return notes


def normalize_unit_entry(item: object) -> Tuple[str, Dict[str, str]]:
    if isinstance(item, dict):
        return str(item.get("use", "")), dict(item.get("bind", {}))  # type: ignore[arg-type]
    return str(item), {}

