"""Independent physical verifier — never trusts AI verbal completion claims.

Supports multi-height surfaces (floor, nightstand, study desk, terrain plateaus),
multi-zone placement tasks, strict 1mm full-footprint envelopes, and navigation-goal
verification for non-manipulator morphologies (e.g. biomimetic quadrupeds).
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np


def _resolve_zone(sim: Any, zone_ref: str | None = None) -> dict[str, Any] | None:
    zones = sim.meta.get("zones") or []
    if zone_ref:
        for z in zones:
            if z.get("ref") == zone_ref:
                return z
        primary = sim.meta.get("zone")
        if primary and primary.get("ref") == zone_ref:
            return primary
        return None
    if sim.meta.get("zone"):
        return sim.meta["zone"]
    return zones[0] if zones else None


def _object_support_surface_z(sim: Any, obj: dict[str, Any], pos: list[float]) -> float:
    """Determine the underlying support surface height beneath an object (anti-cheat multi-height)."""
    surfaces = sim.meta.get("surfaces") or {}
    ox, oy = float(pos[0]), float(pos[1])
    ohz = float(obj["half_size"][2])
    best_z = float(sim.meta.get("surface_z", 0.0))
    for surf in surfaces.values():
        xr = surf.get("x_range")
        yr = surf.get("y_range")
        sz = float(surf.get("z", 0.0))
        if xr and yr and xr[0] <= ox <= xr[1] and yr[0] <= oy <= yr[1]:
            # Only consider surfaces below or near the bottom of the object
            if sz <= float(pos[2]) - ohz + 0.025 and sz >= best_z:
                best_z = sz
    return best_z


def evaluate_grasp_lift(sim: Any, min_lift_z: float = 0.055) -> dict[str, Any]:
    """Verify whether any graspable object is genuinely lifted & held by friction."""
    if not sim.spec.get("has_manipulator", True):
        return {
            "verified_grasp": False,
            "held_refs": [],
            "left_force_N": 0.0,
            "right_force_N": 0.0,
            "objects": [],
        }
    tactile = sim.read_tactile()
    left_objs = set(tactile["left_pad"]["contacted_objects"])
    right_objs = set(tactile["right_pad"]["contacted_objects"])
    bilateral = sorted(left_objs & right_objs)
    held_details = []
    for obj in sim.meta["objects"]:
        ref = obj["ref"]
        pos = sim.body_position(ref)
        vel = sim.body_speed(ref)
        is_bilateral = ref in bilateral
        surface_z = _object_support_surface_z(sim, obj, pos)
        half_z = float(obj["half_size"][2])
        clearance = float(pos[2]) - (surface_z + half_z)
        held_details.append({
            "ref": ref,
            "bilateral_contact": is_bilateral,
            "support_surface_z_m": round(surface_z, 4),
            "clearance_m": round(clearance, 4),
            "speed_m_s": round(vel, 4),
            "lifted": is_bilateral and clearance >= (min_lift_z - half_z),
        })
    lifted_refs = [d["ref"] for d in held_details if d["lifted"]]
    return {
        "verified_grasp": bool(lifted_refs),
        "held_refs": lifted_refs,
        "left_force_N": tactile["left_pad"]["force_N"],
        "right_force_N": tactile["right_pad"]["force_N"],
        "objects": held_details,
    }


def evaluate_navigation_goal(sim: Any, zone_ref: str | None = None) -> dict[str, Any]:
    """Independently check whether a mobile/biomimetic robot reached a target zone upright & stably."""
    zone = _resolve_zone(sim, zone_ref)
    if zone is None:
        return {"passed": False, "reason": f"Unknown zone '{zone_ref}'"}

    zx, zy, zz = zone["pos"]
    zhx, zhy, _ = zone["half_size"]
    bp = sim.base_pose()
    bx, by = float(bp["x"]), float(bp["y"])
    roll = abs(float(bp.get("roll", 0.0)))
    pitch = abs(float(bp.get("pitch", 0.0)))
    base_body = sim.spec.get("base_body_name", "rover_chassis")
    speed = sim.body_speed(base_body) if sim.spec.get("has_mobile_base") else 0.0

    # Allow 0.12m robot-center reach tolerance inside the zone box
    margin_x = (zhx + 0.12) - abs(bx - zx)
    margin_y = (zhy + 0.12) - abs(by - zy)
    edge_margin_m = min(margin_x, margin_y)
    center_offset_m = float(math.hypot(bx - zx, by - zy))
    inside_xy = bool(margin_x >= -0.001 and margin_y >= -0.001)
    upright = bool(roll <= 0.45 and pitch <= 0.45)
    stable = bool(speed <= 0.18)
    passed = bool(inside_xy and upright and stable)

    reasons: list[str] = []
    if not inside_xy:
        reasons.append(f"机体中心距目标区 '{zone['ref']}' 中心仍有 {center_offset_m:.3f}m，未抵达目标区域")
    if not upright:
        reasons.append(f"机体姿态倾斜过大 (roll={roll:.2f}, pitch={pitch:.2f} rad)")
    if not stable:
        reasons.append(f"机体尚未稳定刹停 (speed={speed:.3f}m/s)")

    return {
        "passed": passed,
        "mode": "navigation_goal",
        "zone_ref": zone["ref"],
        "criteria": {"inside_xy": inside_xy, "upright": upright, "stable": stable},
        "edge_margin_m": round(float(edge_margin_m), 4),
        "center_offset_m": round(float(center_offset_m), 4),
        "base_pos": [round(bx, 4), round(by, 4), round(float(bp["z"]), 4)],
        "zone_center": [round(float(zx), 4), round(float(zy), 4), round(float(zz), 4)],
        "reason": f"独立物理裁判验收通过：机体已稳定且直立抵达目标区 '{zone['ref']}'。" if passed else "；".join(reasons),
    }


def evaluate_zone_placement(
    sim: Any,
    target_ref: str = "red_block",
    *,
    zone_ref: str | None = None,
) -> dict[str, Any]:
    """Independently check whether `target_ref` rests stably inside the specified target zone."""
    if not sim.spec.get("has_manipulator", True):
        return evaluate_navigation_goal(sim, zone_ref=zone_ref)

    obj = next((o for o in sim.meta["objects"] if o["ref"] == target_ref), None)
    if obj is None:
        # Fallback: if the caller didn't customize default 'red_block' on a scene with different object names,
        # report available object refs clearly instead of opaque failure.
        avail = [o["ref"] for o in sim.meta.get("objects", [])]
        return {"passed": False, "reason": f"Unknown object '{target_ref}'. Available objects: {avail}"}

    zone = _resolve_zone(sim, zone_ref)
    if zone is None:
        avail_z = [z["ref"] for z in sim.meta.get("zones", [])]
        return {"passed": False, "reason": f"Unknown zone '{zone_ref}'. Available zones: {avail_z}"}

    zx, zy, zz = zone["pos"]
    zhx, zhy, _ = zone["half_size"]
    ohx, ohy, ohz = obj["half_size"]

    pos = sim.body_position(target_ref)
    speed = sim.body_speed(target_ref)
    tactile = sim.read_tactile()
    finger_touching = (
        target_ref in tactile["left_pad"]["contacted_objects"]
        or target_ref in tactile["right_pad"]["contacted_objects"]
    )
    margin_x = (zhx - ohx) - abs(pos[0] - zx)
    margin_y = (zhy - ohy) - abs(pos[1] - zy)
    edge_margin_m = min(margin_x, margin_y)
    center_offset_m = float(np.hypot(pos[0] - zx, pos[1] - zy))
    # Strict full-footprint envelope: entire object must remain inside target zone (1mm numerical tolerance)
    inside_xy = bool(margin_x >= -0.001 and margin_y >= -0.001)

    zone_surface_z = float(zone.get("surface_z", zz))
    supported = abs(pos[2] - (zone_surface_z + ohz)) <= 0.022
    stable = speed <= 0.04
    released = (not finger_touching) and sim.gripper_opening_m() >= 0.045
    passed = bool(inside_xy and supported and stable and released)

    failure_reasons: list[str] = []
    if not inside_xy:
        overhang_mm = round(max(0.0, -edge_margin_m) * 1000.0, 1)
        failure_reasons.append(f"物体超出目标区域 '{zone['ref']}' 边界约 {overhang_mm}mm（需完整落入区内，勿骑线摆放）")
    if not supported:
        failure_reasons.append(
            f"物体未稳定接触目标承托面（期望 z≈{zone_surface_z + ohz:.3f}m，当前 z={pos[2]:.3f}m）"
        )
    if not stable:
        failure_reasons.append(f"物体尚未静止（速度 {speed:.3f}m/s）")
    if not released:
        failure_reasons.append("夹爪尚未完全松开脱离物体")

    return {
        "passed": passed,
        "mode": "zone_placement",
        "target_ref": target_ref,
        "zone_ref": zone["ref"],
        "criteria": {
            "inside_xy": inside_xy,
            "supported": supported,
            "stable": stable,
            "released": released,
        },
        "edge_margin_m": round(float(edge_margin_m), 4),
        "center_offset_m": round(float(center_offset_m), 4),
        "object_pos": [round(float(v), 4) for v in pos],
        "object_speed_m_s": round(float(speed), 4),
        "zone_center": [round(float(zx), 4), round(float(zy), 4), round(float(zone_surface_z), 4)],
        "reason": f"独立物理裁判验收通过：'{target_ref}' 已完整稳定放置在目标区 '{zone['ref']}' 内。" if passed else "；".join(failure_reasons),
    }
