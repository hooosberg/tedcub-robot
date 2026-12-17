"""Gemini Robotics-ER 2D spatial pointing parser & visual anchor grounding utilities.

Aligns Google Gemini Robotics-ER normalized `[y, x]` (0..1000) spatial point outputs
with EmbodiedLimb Studio's egocentric camera visual anchors (`visual_anchors`).
"""
from __future__ import annotations

import json
import math
import re
from typing import Any

_FENCED_JSON_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)
_INLINE_ARRAY_RE = re.compile(
    r'\[\s*\{[\s\S]*?"point"\s*:\s*\[\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\][\s\S]*?\}\s*\]'
)


def parse_gemini_2d_points(
    text: str,
    *,
    image_width: int = 640,
    image_height: int = 480,
) -> list[dict[str, Any]]:
    """Parse normalized `[y, x]` (0..1000) points from Gemini Robotics-ER output text."""
    if not text or "point" not in text:
        return []
    candidates: list[str] = []
    for m in _FENCED_JSON_RE.finditer(text):
        snippet = m.group(1).strip()
        if snippet:
            candidates.append(snippet)
    stripped = text.strip()
    if stripped.startswith("[") or stripped.startswith("{"):
        candidates.append(stripped)
    for m in _INLINE_ARRAY_RE.finditer(text):
        candidates.append(m.group(0))

    results: list[dict[str, Any]] = []
    seen: set[str] = set()

    def _push(item: Any) -> None:
        if not isinstance(item, dict):
            return
        pt = item.get("point")
        if not isinstance(pt, list) or len(pt) < 2:
            return
        try:
            y_val = max(0.0, min(1000.0, float(pt[0])))
            x_val = max(0.0, min(1000.0, float(pt[1])))
        except (TypeError, ValueError):
            return
        label = str(item.get("label") or "point").strip() or "point"
        key = f"{label}:{round(y_val)}:{round(x_val)}"
        if key in seen:
            return
        seen.add(key)
        norm_u = round(x_val / 1000.0, 4)
        norm_v = round(y_val / 1000.0, 4)
        results.append(
            {
                "label": label,
                "point_yx": [int(round(y_val)), int(round(x_val))],
                "norm_uv": [norm_u, norm_v],
                "pixel_uv": [int(round(norm_u * image_width)), int(round(norm_v * image_height))],
            }
        )

    for raw in candidates:
        try:
            parsed = json.loads(raw)
        except Exception:
            continue
        if isinstance(parsed, list):
            for entry in parsed:
                _push(entry)
        elif isinstance(parsed, dict):
            if isinstance(parsed.get("points"), list):
                for entry in parsed["points"]:
                    _push(entry)
            else:
                _push(parsed)
    return results


def ground_2d_points_to_anchors(
    points: list[dict[str, Any]],
    anchors: list[dict[str, Any]],
    *,
    max_norm_distance: float = 0.16,
    image_width: int = 640,
    image_height: int = 480,
) -> list[dict[str, Any]]:
    """Match Gemini 2D points onto the nearest MuJoCo visual anchor within normalized tolerance."""
    grounded: list[dict[str, Any]] = []
    for pt in points:
        nu, nv = pt["norm_uv"]
        best: dict[str, Any] | None = None
        best_dist = float("inf")
        for anchor in anchors:
            au = av = None
            g_yx = anchor.get("gemini_point_yx")
            norm_uv = anchor.get("norm_uv")
            pix_uv = anchor.get("pixel_uv")
            if isinstance(g_yx, list) and len(g_yx) >= 2:
                av = float(g_yx[0]) / 1000.0
                au = float(g_yx[1]) / 1000.0
            elif isinstance(norm_uv, list) and len(norm_uv) >= 2:
                au = float(norm_uv[0])
                av = float(norm_uv[1])
            elif isinstance(pix_uv, list) and len(pix_uv) >= 2:
                au = float(pix_uv[0]) / max(1, image_width)
                av = float(pix_uv[1]) / max(1, image_height)
            if au is None or av is None:
                continue
            dist = math.hypot(nu - au, nv - av)
            if dist < best_dist:
                best_dist = dist
                best = anchor
        matched = bool(best is not None and best_dist <= max_norm_distance)
        grounded.append(
            {
                "point": pt,
                "matched": matched,
                "anchor_id": best.get("anchor_id") if matched and best else None,
                "ref_hint": best.get("ref_hint") if matched and best else None,
                "anchor_label": best.get("label") if matched and best else None,
                "norm_distance": round(best_dist, 4) if math.isfinite(best_dist) else None,
                "est_world_xy": best.get("est_world_xy") if matched and best else None,
                "est_world_z": best.get("est_world_z") if matched and best else None,
            }
        )
    return grounded
