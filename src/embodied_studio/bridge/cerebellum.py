"""Cerebellum deterministic reflex skills — compress 30+ micro-steps into 3-5 macro skills."""
from __future__ import annotations

import heapq
import math
import time
from typing import Any

from ..physics.verifier import evaluate_grasp_lift


def skill_scan_workspace(
    sim: Any,
    center_x: float | None = None,
    center_y: float | None = None,
    *,
    radius_m: float = 0.08,
    grid_n: int = 3,
    scan_z: float | None = None,
    on_frame: Any = None,
) -> dict[str, Any]:
    """Sweep the wrist downward rangefinder over a local grid to locate graspable objects."""
    if not sim.spec.get("has_manipulator", True):
        return {
            "ok": False,
            "error": "unsupported_capability",
            "message": f"当前机器人 ({sim.robot_id}) 未装配机械臂与腕部测距仪，不支持工作台网格扫描。",
        }
    ee_init = sim.ee_position()
    if center_x is None or center_y is None:
        center_x = float(ee_init[0]) if center_x is None else float(center_x)
        center_y = float(ee_init[1]) if center_y is None else float(center_y)
    else:
        center_x, center_y = float(center_x), float(center_y)
    grid_n = max(2, min(5, int(grid_n)))
    radius_m = max(0.02, min(0.16, float(radius_m)))
    max_scan_z = 1.02 if sim.spec.get("has_torso_lift") else 0.36
    if scan_z is None:
        # Preserve elevated clearance when scanning above tall furniture (nightstand 0.52m / desk 0.72m)
        scan_z = max(0.24, float(ee_init[2]) + 0.05) if (sim.spec.get("has_torso_lift") and float(ee_init[2]) > 0.30) else 0.24
    scan_z = max(0.16, min(max_scan_z, float(scan_z)))

    hits: list[dict[str, Any]] = []
    samples = 0
    for ix in range(grid_n):
        tx = center_x - radius_m + (2.0 * radius_m * ix / (grid_n - 1))
        for iy in range(grid_n):
            ty = center_y - radius_m + (2.0 * radius_m * iy / (grid_n - 1))
            res = sim.move_ee_cartesian(tx, ty, scan_z, duration_s=0.35, on_frame=on_frame)
            if not res.get("ok"):
                continue
            samples += 1
            rf = sim.raycast_down_from_ee()
            if rf.get("surface_type") == "graspable_object":
                ee = sim.ee_position()
                hits.append({
                    "x": round(ee[0], 4),
                    "y": round(ee[1], 4),
                    "surface_z_m": rf.get("surface_z_est_m"),
                    "hit_geom": rf.get("hit_geom"),
                })

    if not hits:
        return {
            "ok": True,
            "found": False,
            "samples": samples,
            "hits": [],
            "message": "扫描区域内未探测到可抓取物体，请调整扫描中心或先通过机载相机视觉锚点确认大致区域。",
        }

    # Group by hit object and compute centroid
    by_obj: dict[str, list[dict[str, Any]]] = {}
    for h in hits:
        by_obj.setdefault(str(h["hit_geom"]), []).append(h)

    candidates = []
    for ref, group in by_obj.items():
        cx = sum(g["x"] for g in group) / len(group)
        cy = sum(g["y"] for g in group) / len(group)
        top_z = max(float(g["surface_z_m"] or 0.04) for g in group)
        candidates.append({
            "object_hint": ref,
            "est_center_xy": [round(cx, 4), round(cy, 4)],
            "est_top_z_m": round(top_z, 4),
            "hit_count": len(group),
        })
    candidates.sort(key=lambda c: c["hit_count"], reverse=True)
    return {
        "ok": True,
        "found": True,
        "samples": samples,
        "candidates": candidates,
        "recommended_grasp_xyz": [
            candidates[0]["est_center_xy"][0],
            candidates[0]["est_center_xy"][1],
            max(0.028, round(candidates[0]["est_top_z_m"] - 0.030, 4)),
        ],
    }


def _mobile_approach_hint(sim: Any, target_x: float, target_y: float) -> dict[str, Any] | None:
    """Compute rover-frame turn/drive recommendation when a target is awkward or out of arm reach."""
    if not sim.spec.get("has_mobile_base"):
        return None
    bp = sim.base_pose()
    dx = float(target_x) - float(bp["x"])
    dy = float(target_y) - float(bp["y"])
    desired_yaw = math.atan2(-dx, dy)
    yaw_err_deg = round(math.degrees(_normalize_angle(desired_yaw - float(bp["yaw"]))), 1)
    planar_dist = math.hypot(dx, dy)
    # Ideal arm grasp stand-off from chassis center
    standoff = 0.40 if sim.spec.get("has_torso_lift") else 0.33
    drive_m = round(planar_dist - standoff, 3)
    return {
        "base_to_target_m": round(planar_dist, 3),
        "recommended_turn_deg": yaw_err_deg,
        "recommended_drive_m": drive_m,
    }


def _elevate_torso_clearing_overhang(
    sim: Any,
    target_z: float,
    trace: list[dict[str, Any]],
    *,
    on_frame: Any = None,
    stop_on_drop: bool = False,
) -> dict[str, Any]:
    """Safely raise a lifting-torso manipulator above overhanging tabletops using real +Z raycasts."""
    cur = sim.ee_position()
    stepped_back_m = 0.0
    if sim.spec.get("has_mobile_base"):
        import mujoco
        import numpy as np

        overhang_hit = False
        geomgroup = np.array([1, 1, 0, 0, 0, 0], dtype=np.uint8)
        up_vec = np.array([0.0, 0.0, 1.0], dtype=float)
        bp_chk = sim.base_pose()
        fwd_x, fwd_y = -math.sin(bp_chk["yaw"]), math.cos(bp_chk["yaw"])
        for fwd_off in (0.0, 0.06, 0.14, -0.05):
            orig = np.array([cur[0] + fwd_x * fwd_off, cur[1] + fwd_y * fwd_off, cur[2] + 0.04], dtype=float)
            gid = np.array([-1], dtype=np.int32)
            d_up = float(mujoco.mj_ray(sim.model, sim.data, orig, up_vec, geomgroup, 1, -1, gid))
            if 0.0 < d_up < (target_z - cur[2]) + 0.16 and int(gid[0]) >= 0:
                gname = mujoco.mj_id2name(sim.model, mujoco.mjtObj.mjOBJ_GEOM, int(gid[0])) or ""
                if not any(tok in gname for tok in ("arm", "wrist", "finger", "gripper", "torso", "lift_mast", "upper", "forearm", "shoulder")):
                    overhang_hit = True
                    break
        if overhang_hit:
            r_b = sim.drive_wheels(-0.22, 0.0, duration_s=0.95, on_frame=on_frame, stop_on_impact=True, stop_on_drop=stop_on_drop)
            stepped_back_m = float(r_b.get("distance_moved_m") or 0.0)
            trace.append({"step": "clear_desk_overhang_back", "moved_m": round(stepped_back_m, 4)})
            if stop_on_drop and r_b.get("payload_dropped"):
                return {"ok": False, "payload_dropped": True, "dropped_object": r_b.get("dropped_object"), "stage": "clear_desk_overhang_back"}
    lo_t, hi_t = sim.spec["joint_limits"]["torso_lift"]
    cur_lift = sim._get_joint_qpos("torso_lift")
    target_lift = max(lo_t, min(hi_t, cur_lift + (target_z - cur[2]) + 0.06))
    r_up = sim.move_joints({"torso_lift": target_lift}, duration_s=0.65, on_frame=on_frame)
    trace.append({"step": "lift_torso_to_transit", "ok": r_up.get("ok", False), "torso_lift": round(target_lift, 3)})
    if r_up.get("ok") and stepped_back_m >= 0.04:
        fwd_dur = min(1.05, max(0.25, stepped_back_m / (0.22 * 0.88)))
        r_in = sim.drive_wheels(0.22, 0.0, duration_s=fwd_dur, on_frame=on_frame, stop_on_impact=True, stop_on_drop=stop_on_drop)
        trace.append({"step": "clear_desk_overhang_forward", "moved_m": round(float(r_in.get("distance_moved_m") or 0.0), 4)})
        if stop_on_drop and r_in.get("payload_dropped"):
            return {"ok": False, "payload_dropped": True, "dropped_object": r_in.get("dropped_object"), "stage": "clear_desk_overhang_forward"}
    return r_up


def skill_approach_and_grasp(
    sim: Any,
    x: float,
    y: float,
    grasp_z: float = 0.030,
    *,
    hover_z: float = 0.165,
    lift_z: float = 0.175,
    force_reopen: bool = False,
    on_frame: Any = None,
) -> dict[str, Any]:
    """Deterministic closed-loop grasp: hold-guard -> open -> hover -> descend -> close -> lift -> verify."""
    if not sim.spec.get("has_manipulator", True):
        return {
            "ok": False,
            "error": "unsupported_capability",
            "message": f"当前机器人 ({sim.robot_id}) 为非操作臂形态，不支持抓取技能。",
        }
    x, y = float(x), float(y)
    max_ws_z = float((sim.spec.get("workspace_bounds") or {}).get("z", [0.02, 0.42])[1])
    max_grasp_z = min(0.95, max_ws_z - 0.12) if sim.spec.get("has_torso_lift") else 0.25
    grasp_z = max(0.024, min(max_grasp_z, float(grasp_z)))
    hover_z = min(max_ws_z - 0.02, max(grasp_z + 0.09, float(hover_z)))
    floor_clear_z = 0.16 if (sim.spec.get("has_torso_lift") and grasp_z <= 0.08) else 0.0
    lift_z = min(max_ws_z - 0.02, max(hover_z, grasp_z + 0.10, floor_clear_z, float(lift_z)))

    tac_now = sim.read_tactile()
    held_now = tac_now.get("bilateral_held")
    if held_now is not None and not force_reopen:
        return {
            "ok": True,
            "already_holding": True,
            "verified_grasp": True,
            "held_refs": [held_now],
            "left_force_N": tac_now["left_pad"]["force_N"],
            "right_force_N": tac_now["right_pad"]["force_N"],
            "ee_position_m": [round(v, 4) for v in sim.ee_position()],
            "trace": [{"step": "hold_guard", "already_holding": held_now}],
            "message": f"当前双指已稳固夹持 {held_now} (L={tac_now['left_pad']['force_N']}N, R={tac_now['right_pad']['force_N']}N)，无需张爪重抓。",
        }

    trace: list[dict[str, Any]] = []
    # 1. Open gripper
    g_open = sim.set_gripper(True, on_frame=on_frame)
    trace.append({"step": "open_gripper", "ok": g_open.get("ok", False)})
    if not g_open.get("ok"):
        return {"ok": False, "stage": "open_gripper", "trace": trace}

    # 2. Lift safely first if currently low, or pre-lower torso when descending to floor targets
    cur_ee = sim.ee_position()
    if sim.spec.get("has_torso_lift") and grasp_z <= 0.15 and sim._get_joint_qpos("torso_lift") > 0.22:
        r_lo = sim.move_joints({"torso_lift": 0.06}, duration_s=0.50, on_frame=on_frame)
        trace.append({"step": "pre_lower_torso_floor", "ok": r_lo.get("ok", False)})
        cur_ee = sim.ee_position()
    if cur_ee[2] < hover_z - 0.01:
        if sim.spec.get("has_torso_lift") and hover_z >= 0.55 and (hover_z - cur_ee[2]) > 0.15:
            _elevate_torso_clearing_overhang(sim, hover_z, trace, on_frame=on_frame, stop_on_drop=False)
        else:
            r_up = sim.move_ee_cartesian(cur_ee[0], cur_ee[1], hover_z, duration_s=0.55, on_frame=on_frame)
            trace.append({"step": "pre_lift", "ok": r_up.get("ok", False)})

    # 3. Hover above target
    r_hover = sim.move_ee_cartesian(x, y, hover_z, duration_s=0.75, on_frame=on_frame)
    trace.append({"step": "hover", "ok": r_hover.get("ok", False), "ik_err": r_hover.get("ik_error_m")})
    if not r_hover.get("ok"):
        hint = _mobile_approach_hint(sim, x, y)
        rec_stop = 0.40 if grasp_z < 0.15 else 0.48
        if hint and sim.spec.get("has_torso_lift"):
            hint_msg = (
                f"目标超出当前臂展（距底盘 {hint['base_to_target_m']}m），"
                f"建议直接调用 skill_navigate_to(target_x={x:.3f}, target_y={y:.3f}, stop_distance_m={rec_stop:.2f}) 自动避障重排位后再抓。"
            )
        elif hint:
            hint_msg = (
                f"目标超出当前臂展（距底盘 {hint['base_to_target_m']}m），建议先 skill_drive_heading(turn_deg={hint['recommended_turn_deg']}, distance_m={hint['recommended_drive_m']}) 靠近后再抓。"
            )
        else:
            hint_msg = f"目标 ({x:.3f}, {y:.3f}) 逆运动学不可达。"
        return {"ok": False, "stage": "hover", "error": "ik_unreachable", "recommended_drive": hint, "message": hint_msg, "trace": trace}

    # 3b. Pure first-person wrist ToF fine-centering & height sync (eliminates noisy-anchor rim pinches & stale grasp_z)
    rf_hov = sim.raycast_down_from_ee()
    if rf_hov.get("surface_type") != "graspable_object":
        probe_hits: list[tuple[float, float, float]] = []
        for dx_p, dy_p in ((-0.026, 0.0), (0.026, 0.0), (0.0, -0.026), (0.0, 0.026)):
            rp = sim.move_ee_cartesian(x + dx_p, y + dy_p, hover_z, duration_s=0.22, on_frame=on_frame)
            if not rp.get("ok"):
                continue
            rfp = sim.raycast_down_from_ee()
            if rfp.get("surface_type") == "graspable_object":
                ee_p = sim.ee_position()
                probe_hits.append((float(ee_p[0]), float(ee_p[1]), float(rfp.get("surface_z_est_m") or grasp_z + 0.03)))
        if probe_hits:
            x = sum(p[0] for p in probe_hits) / len(probe_hits)
            y = sum(p[1] for p in probe_hits) / len(probe_hits)
            sim.move_ee_cartesian(x, y, hover_z, duration_s=0.24, on_frame=on_frame)
            rf_hov = sim.raycast_down_from_ee()
            trace.append({"step": "hover_tof_recenter", "xy": [round(x, 4), round(y, 4)], "hits": len(probe_hits)})
        else:
            sim.move_ee_cartesian(x, y, hover_z, duration_s=0.22, on_frame=on_frame)

    if rf_hov.get("surface_type") == "graspable_object" and rf_hov.get("surface_z_est_m") is not None:
        inferred_z = max(0.028, min(max_grasp_z, float(rf_hov["surface_z_est_m"]) - 0.030))
        if abs(inferred_z - grasp_z) >= 0.08:
            old_z = grasp_z
            grasp_z = inferred_z
            floor_clear_z = 0.16 if (sim.spec.get("has_torso_lift") and grasp_z <= 0.08) else 0.0
            lift_z = min(max_ws_z - 0.02, max(grasp_z + 0.10, floor_clear_z))
            trace.append({"step": "hover_tof_sync_z", "old_z": round(old_z, 3), "new_z": round(grasp_z, 3)})
            if hover_z - grasp_z > 0.25:
                mid_hover = min(max_ws_z - 0.02, max(grasp_z + 0.14, 0.165))
                if sim.spec.get("has_torso_lift") and grasp_z <= 0.15 and sim._get_joint_qpos("torso_lift") > 0.20:
                    sim.move_joints({"torso_lift": 0.06}, duration_s=0.45, on_frame=on_frame)
                sim.move_ee_cartesian(x, y, mid_hover, duration_s=0.55, on_frame=on_frame)

    # 4. Descend slowly onto target
    r_down = sim.move_ee_cartesian(x, y, grasp_z, duration_s=0.65, on_frame=on_frame)
    trace.append({"step": "descend", "ok": r_down.get("ok", False), "ee": r_down.get("achieved_ee")})
    if not r_down.get("ok"):
        hint = _mobile_approach_hint(sim, x, y)
        rec_stop = 0.40 if grasp_z < 0.15 else 0.48
        rf_fail = sim.raycast_down_from_ee()
        z_tip = ""
        if rf_fail.get("surface_type") == "graspable_object" and rf_fail.get("surface_z_est_m") is not None:
            est_gz = max(0.028, float(rf_fail["surface_z_est_m"]) - 0.030)
            z_tip = f"（腕部测距检测到物体顶部 z≈{float(rf_fail['surface_z_est_m']):.3f}m，建议 grasp_z≈{est_gz:.3f}m）"
        if hint and sim.spec.get("has_torso_lift"):
            hint_msg = (
                f"下降阶段末端不可达（距底盘 {hint['base_to_target_m']}m，目标高度 grasp_z={grasp_z:.3f}m）{z_tip}，"
                f"请直接调用 skill_navigate_to(target_x={x:.3f}, target_y={y:.3f}, stop_distance_m={rec_stop:.2f}) 避障重排位后再抓。"
            )
        elif hint:
            hint_msg = (
                f"下降阶段末端不可达（距底盘 {hint['base_to_target_m']}m），建议先 skill_drive_heading(turn_deg={hint['recommended_turn_deg']}, distance_m={hint['recommended_drive_m']}) 微调底盘位置。"
            )
        else:
            hint_msg = f"下降阶段 ({x:.3f}, {y:.3f}, {grasp_z:.3f}) 逆运动学不可达。"
        return {"ok": False, "stage": "descend", "error": "ik_unreachable", "recommended_drive": hint, "message": hint_msg, "trace": trace}

    # 5. Close gripper via friction
    g_close = sim.set_gripper(False, on_frame=on_frame)
    trace.append({
        "step": "close_gripper",
        "ok": g_close.get("ok", False),
        "tactile_held": g_close.get("tactile", {}).get("bilateral_held"),
    })

    # 6. Lift and run independent physical verification (never trust table-level contact alone!)
    r_lift = sim.move_ee_cartesian(x, y, lift_z, duration_s=0.75, on_frame=on_frame)
    trace.append({"step": "lift", "ok": r_lift.get("ok", False), "ee": r_lift.get("achieved_ee")})

    verdict = evaluate_grasp_lift(sim, min_lift_z=0.06)
    if verdict["verified_grasp"] and min(float(verdict["left_force_N"]), float(verdict["right_force_N"])) < 3.6:
        # Marginal corner/edge pinch: re-clamp closed fingers once and re-verify before transit
        g_reclamp = sim.set_gripper(False, on_frame=on_frame)
        trace.append({"step": "reclamp_firm", "ok": g_reclamp.get("ok", False)})
        verdict = evaluate_grasp_lift(sim, min_lift_z=0.06)
    if verdict["verified_grasp"] and min(float(verdict["left_force_N"]), float(verdict["right_force_N"])) < 2.2:
        # Still a fragile rim pinch (<2.2N) that will slip during nav_tuck_arm: safely place back on surface instead of dropping off furniture!
        weak_l, weak_r = verdict["left_force_N"], verdict["right_force_N"]
        sim.move_ee_cartesian(x, y, grasp_z + 0.015, duration_s=0.45, on_frame=on_frame)
        sim.set_gripper(True, on_frame=on_frame)
        sim.move_ee_cartesian(x, y, lift_z, duration_s=0.45, on_frame=on_frame)
        trace.append({"step": "abort_marginal_rim_pinch", "left_N": weak_l, "right_N": weak_r})
        return {
            "ok": False,
            "verified_grasp": False,
            "error": "marginal_grasp",
            "held_refs": [],
            "left_force_N": weak_l,
            "right_force_N": weak_r,
            "ee_position_m": [round(v, 4) for v in sim.ee_position()],
            "wrist_rangefinder": sim.raycast_down_from_ee(),
            "trace": trace,
            "message": f"检测到边缘虚夹（L={weak_l}N, R={weak_r}N < 2.2N，收臂易滑脱），已原地轻放回原处以防跌落。请切腕部视角或微调抓点坐标后重抓。",
        }
    rf = sim.raycast_down_from_ee()
    hint = None if verdict["verified_grasp"] else _mobile_approach_hint(sim, x, y)
    extra_hint = ""
    if not verdict["verified_grasp"] and rf.get("surface_type") == "graspable_object" and rf.get("surface_z_est_m") is not None:
        est_gz = max(0.028, float(rf["surface_z_est_m"]) - 0.030)
        extra_hint += f" 腕部测距检测到目标表面高度 z≈{float(rf['surface_z_est_m']):.3f}m（建议 grasp_z={est_gz:.3f}m）。"
    if hint and abs(hint["recommended_drive_m"]) >= 0.06:
        rec_stop = 0.40 if grasp_z < 0.15 else 0.48
        if sim.spec.get("has_torso_lift"):
            extra_hint += f" 若底盘偏远/偏近（距目标 {hint['base_to_target_m']}m），建议调用 skill_navigate_to(target_x={x:.3f}, target_y={y:.3f}, stop_distance_m={rec_stop:.2f}) 避障重排位。"
        else:
            extra_hint += f" 若底盘偏远/偏近（距目标 {hint['base_to_target_m']}m），可微调底盘 distance_m={hint['recommended_drive_m']}。"
    return {
        "ok": bool(verdict["verified_grasp"]),
        "verified_grasp": verdict["verified_grasp"],
        "held_refs": verdict["held_refs"],
        "left_force_N": verdict["left_force_N"],
        "right_force_N": verdict["right_force_N"],
        "ee_position_m": [round(v, 4) for v in sim.ee_position()],
        "wrist_rangefinder": rf,
        "recommended_drive": hint,
        "trace": trace,
        "message": (
            f"物理抓取验货通过：双指摩擦稳定夹持 {verdict['held_refs']} (L={verdict['left_force_N']}N, R={verdict['right_force_N']}N)。"
            if verdict["verified_grasp"]
            else f"未检测到物体被双指稳定抬离桌面（L={verdict['left_force_N']}N, R={verdict['right_force_N']}N, 下视测距={rf.get('hit_geom')}@{rf.get('distance_m')}m），建议切腕部视角或先执行 skill_scan_workspace 微调坐标。{extra_hint}"
        ),
    }


def skill_safe_transfer(
    sim: Any,
    target_x: float,
    target_y: float,
    release_z: float = 0.055,
    *,
    transit_z: float = 0.185,
    release: bool = True,
    on_frame: Any = None,
) -> dict[str, Any]:
    """Arch-shaped obstacle-clearing transfer: lift -> traverse high -> descend -> release -> retreat."""
    if not sim.spec.get("has_manipulator", True):
        return {
            "ok": False,
            "error": "unsupported_capability",
            "message": f"当前机器人 ({sim.robot_id}) 为非操作臂形态，不支持机械臂转移投放技能。",
        }
    tx, ty = float(target_x), float(target_y)
    max_ws_z = float((sim.spec.get("workspace_bounds") or {}).get("z", [0.02, 0.42])[1])
    max_rel_z = min(0.95, max_ws_z - 0.10) if sim.spec.get("has_torso_lift") else 0.30
    release_z = max(0.032, min(max_rel_z, float(release_z)))
    cur = sim.ee_position()
    extra_clearance = 0.05 if (sim.spec.get("has_torso_lift") and release_z >= 0.45) else 0.09
    transit_z = min(max_ws_z - 0.02, max(0.175, cur[2], release_z + extra_clearance, float(transit_z)))
    trace: list[dict[str, Any]] = []

    if cur[2] < transit_z - 0.01:
        if sim.spec.get("has_torso_lift") and transit_z >= 0.55 and (transit_z - cur[2]) > 0.15:
            r_up = _elevate_torso_clearing_overhang(sim, transit_z, trace, on_frame=on_frame, stop_on_drop=True)
            if r_up.get("payload_dropped"):
                return _payload_drop_response(sim, str(r_up.get("dropped_object") or "payload"), str(r_up.get("stage") or "lift_to_transit"), trace)
        else:
            r_up = sim.move_ee_cartesian(cur[0], cur[1], transit_z, duration_s=0.55, on_frame=on_frame)
            trace.append({"step": "lift_to_transit", "ok": r_up.get("ok", False)})
        if not r_up.get("ok"):
            return {"ok": False, "stage": "lift_to_transit", "trace": trace}

    r_move = sim.move_ee_cartesian(tx, ty, transit_z, duration_s=0.85, on_frame=on_frame)
    trace.append({"step": "high_traverse", "ok": r_move.get("ok", False)})
    if not r_move.get("ok"):
        extra: dict[str, Any] = {}
        if sim.spec.get("has_mobile_base"):
            bp = sim.base_pose()
            dist_xy = math.hypot(tx - bp["x"], ty - bp["y"])
            desired_yaw = math.atan2(-(tx - bp["x"]), ty - bp["y"])
            turn_deg = round(math.degrees(_normalize_angle(desired_yaw - bp["yaw"])), 1)
            need_m = round(max(0.0, dist_xy - 0.42), 3)
            extra = {
                "distance_to_target_m": round(dist_xy, 3),
                "message": (
                    f"投放高空移臂不可达（距底盘 {dist_xy:.3f}m，高度 {transit_z:.2f}m），"
                    + (
                        f"建议直接调用 skill_navigate_to(target_x={tx:.3f}, target_y={ty:.3f}, stop_distance_m=0.48) 自动避障靠边后再调用 skill_safe_transfer（勿直线 skill_drive_heading 顶家具）。"
                        if sim.spec.get("has_torso_lift")
                        else f"建议先 skill_drive_heading(turn_deg={turn_deg}, distance_m={need_m}) 靠拢后再调用 skill_safe_transfer。"
                    )
                ),
            }
        return {"ok": False, "stage": "high_traverse", "error": "ik_unreachable", "trace": trace, **extra}

    r_down = sim.move_ee_cartesian(tx, ty, release_z, duration_s=0.65, on_frame=on_frame)
    if not r_down.get("ok") and sim.spec.get("has_torso_lift"):
        # Retry with relaxed wrist orientation if right at the outer kinematic sphere
        r_down = sim.move_ee_cartesian(tx, ty, release_z, duration_s=0.65, keep_vertical=False, on_frame=on_frame)
    trace.append({"step": "descend_to_release", "ok": r_down.get("ok", False)})
    if not r_down.get("ok"):
        extra_d: dict[str, Any] = {}
        if sim.spec.get("has_mobile_base"):
            bp = sim.base_pose()
            dist_xy = math.hypot(tx - bp["x"], ty - bp["y"])
            desired_yaw = math.atan2(-(tx - bp["x"]), ty - bp["y"])
            turn_deg = round(math.degrees(_normalize_angle(desired_yaw - bp["yaw"])), 1)
            need_m = round(max(0.0, dist_xy - 0.45), 3)
            extra_d = {
                "distance_to_target_m": round(dist_xy, 3),
                "message": (
                    f"投放下降阶段末端不可达（距底盘 {dist_xy:.3f}m，高度 {release_z:.2f}m），"
                    + (
                        f"建议直接调用 skill_navigate_to(target_x={tx:.3f}, target_y={ty:.3f}, stop_distance_m=0.48) 自动避障靠边后再调用 skill_safe_transfer。"
                        if sim.spec.get("has_torso_lift")
                        else f"建议先 skill_drive_heading(turn_deg={turn_deg}, distance_m={need_m}) 靠拢后再调用 skill_safe_transfer。"
                    )
                ),
            }
        return {"ok": False, "stage": "descend_to_release", "error": "ik_unreachable", "trace": trace, **extra_d}

    if release:
        g_open = sim.set_gripper(True, on_frame=on_frame)
        trace.append({"step": "release_gripper", "ok": g_open.get("ok", False)})
        cur_rel = sim.ee_position()
        retreat_target_z = min(max_ws_z - 0.01, max(transit_z, cur_rel[2] + 0.11))
        retreat_ok = False
        if sim.spec.get("has_torso_lift"):
            lo_t, hi_t = sim.spec["joint_limits"]["torso_lift"]
            cur_lift = sim._get_joint_qpos("torso_lift")
            # Pure vertical spine lift first — zero lateral drag on released object and immune to IK boundary failure
            if hi_t - cur_lift >= 0.08:
                retreat_lift = min(hi_t, cur_lift + 0.12)
                r_retreat = sim.move_joints({"torso_lift": retreat_lift}, duration_s=0.50, on_frame=on_frame)
                retreat_ok = bool(r_retreat.get("ok", False))
                trace.append({"step": "retreat_up_torso", "ok": retreat_ok, "torso_lift": round(retreat_lift, 3)})
        if not retreat_ok:
            r_retreat = sim.move_ee_cartesian(cur_rel[0], cur_rel[1], retreat_target_z, duration_s=0.55, on_frame=on_frame)
            if not r_retreat.get("ok"):
                r_retreat = sim.move_ee_cartesian(cur_rel[0], cur_rel[1], retreat_target_z, duration_s=0.55, keep_vertical=False, on_frame=on_frame)
            retreat_ok = bool(r_retreat.get("ok", False))
            trace.append({"step": "retreat_up", "ok": retreat_ok})
        if not retreat_ok and sim.spec.get("has_manipulator", True):
            # Final safe kinematic pull-back so open V-groove pads never remain touching the released object
            cur_sh = sim._get_joint_qpos("shoulder_lift")
            lo_s, hi_s = sim.spec["joint_limits"]["shoulder_lift"]
            pull_targets: dict[str, float] = {"shoulder_lift": max(float(lo_s), min(float(hi_s), cur_sh - 0.25))}
            if sim.spec.get("has_torso_lift"):
                _, hi_t = sim.spec["joint_limits"]["torso_lift"]
                pull_targets["torso_lift"] = float(hi_t)
            r_pull = sim.move_joints(pull_targets, duration_s=0.45, on_frame=on_frame)
            trace.append({"step": "retreat_pullback", "ok": bool(r_pull.get("ok", False))})
        # Let released object settle naturally under real gravity & desk friction before verification
        sim.step_sim(0.40, on_frame=on_frame)

    return {
        "ok": True,
        "released": bool(release),
        "ee_position_m": [round(v, 4) for v in sim.ee_position()],
        "trace": trace,
    }


def _lidar_sector_clearances(lidar: list[dict[str, Any]]) -> dict[str, float]:
    """Compute minimum obstacle/wall clearance (m) in left, front, and right LiDAR fans."""
    def _min_for(bearings: tuple[int, ...]) -> float:
        vals = [
            float(s["distance_m"])
            for s in lidar
            if s.get("bearing_deg") in bearings
            and s.get("type") in ("obstacle", "wall")
            and s.get("distance_m") is not None
        ]
        return round(min(vals), 3) if vals else 4.0

    return {
        "side_left_m": _min_for((75, 90, 105)),
        "left_m": _min_for((30, 45, 60)),
        "front_m": _min_for((-15, 0, 15)),
        "front_wide_m": _min_for((-30, -15, 0, 15, 30)),
        "right_m": _min_for((-60, -45, -30)),
        "side_right_m": _min_for((-105, -90, -75)),
    }


def _normalize_angle(rad: float) -> float:
    return (rad + math.pi) % (2.0 * math.pi) - math.pi


def _payload_drop_response(
    sim: Any,
    dropped_object: str,
    stage: str,
    trace: list[dict[str, Any]],
    total_moved: float = 0.0,
) -> dict[str, Any]:
    return {
        "ok": False,
        "error": "payload_dropped",
        "stage": stage,
        "dropped_object": dropped_object,
        "payload_dropped": True,
        "total_moved_m": round(total_moved, 4),
        "base_pose": sim.base_pose(),
        "lidar_clearance": _lidar_sector_clearances(sim.onboard_lidar_fan()),
        "trace": trace,
        "message": (
            f"脊髓持物反射急停：在 {stage} 阶段检测到手中物体 ({dropped_object}) 触觉归零滑落，"
            "已立即刹停！请就地查看前视/腕部画面重新定位并抓取，切勿空手继续赶路。"
        ),
    }


def skill_drive_heading(
    sim: Any,
    distance_m: float = 0.0,
    turn_deg: float = 0.0,
    *,
    on_frame: Any = None,
) -> dict[str, Any]:
    """Safe closed-loop differential drive: preserve-gripper tuck -> turn -> segmented LiDAR/impact/drop guarded drive."""
    if not sim.spec.get("has_mobile_base"):
        return {"ok": False, "error": "no_mobile_base", "message": "当前机械臂为固定底座，不支持底盘行驶。"}

    carrying_before = sim.read_tactile().get("bilateral_held")
    loco_mode = str(sim.spec.get("locomotion_mode") or "diff_2w")
    trace: list[dict[str, Any]] = []

    # 1. Tuck arm safely if manipulator exists and EE is low, STRICTLY preserving gripper closure!
    if sim.spec.get("has_manipulator", True):
        ee = sim.ee_position()
        if ee[2] < 0.22:
            r_tuck = sim.tuck_arm_preserve_gripper(on_frame=on_frame)
            trace.append({"step": "tuck_arm_preserve_gripper", "ok": r_tuck.get("ok", True), "carrying": r_tuck.get("carrying_after")})
            if r_tuck.get("payload_dropped"):
                return _payload_drop_response(sim, str(r_tuck.get("dropped_object") or carrying_before), "tuck_arm", trace)

    # Smooth cargo velocity profile when holding an object; tune turn calibration for quadruped gait
    is_quad = loco_mode == "quadruped_gait"
    turn_rate = 0.80 if is_quad else (0.72 if carrying_before else 0.90)
    turn_gain = 1.45 if is_quad else 0.80
    lin_rate = 0.35 if is_quad else (0.28 if carrying_before else 0.36)

    # 2. Turn in place if requested
    if abs(float(turn_deg)) >= 2.0:
        rad = math.radians(float(turn_deg))
        ang_speed = turn_rate if rad > 0 else -turn_rate
        dur = min(2.4, max(0.22, abs(rad) / (turn_rate * turn_gain)))
        r_turn = sim.drive_wheels(0.0, ang_speed, duration_s=dur, on_frame=on_frame, stop_on_drop=True)
        trace.append({"step": "turn", "yaw_delta_rad": r_turn.get("yaw_delta_rad"), "carrying": r_turn.get("carrying_after")})
        if r_turn.get("payload_dropped"):
            return _payload_drop_response(sim, str(r_turn.get("dropped_object") or carrying_before), "turn", trace)

    # 3. Forward/backward drive with segmented LiDAR + chassis impact + payload drop guard
    dist = float(distance_m)
    total_moved = 0.0
    if abs(dist) >= 0.02:
        direction = 1.0 if dist > 0 else -1.0
        remaining = abs(dist)
        step_chunk_m = 0.26
        while remaining > 0.02:
            lidar = sim.onboard_lidar_fan()
            clearances = _lidar_sector_clearances(lidar)
            guard_thresh = min(0.34, max(0.14, remaining + 0.14))
            if direction > 0 and clearances["front_m"] < guard_thresh:
                rec_turn = 45.0 if clearances["left_m"] >= clearances["right_m"] else -45.0
                return {
                    "ok": False,
                    "error": "lidar_obstacle_guard",
                    "front_clearance_m": clearances["front_m"],
                    "lidar_clearance": clearances,
                    "recommended_turn_deg": rec_turn,
                    "total_moved_m": round(total_moved, 4),
                    "base_pose": sim.base_pose(),
                    "trace": trace,
                    "message": (
                        f"前向雷达检测到近距障碍 ({clearances['front_m']:.2f}m < {guard_thresh:.2f}m)，"
                        f"左净空={clearances['left_m']:.2f}m / 右净空={clearances['right_m']:.2f}m，"
                        f"小脑安全刹停，建议转向 {rec_turn:+.0f}° 绕行或直接调用 skill_navigate_to。"
                    ),
                }

            in_corridor = (
                clearances["left_m"] < 0.28
                or clearances["right_m"] < 0.28
                or clearances["side_left_m"] < 0.24
                or clearances["side_right_m"] < 0.24
            )
            seg_step_m = 0.18 if in_corridor else step_chunk_m
            chunk_dist = min(seg_step_m, remaining)
            seg_lin = min(lin_rate, 0.22) if in_corridor else lin_rate
            lin_speed = seg_lin * direction
            # Gentle centering nudge inside tight corridors so rover/quadruped doesn't clip furniture/crates
            ang_nudge = 0.0
            left_eff = min(clearances["left_m"], clearances["side_left_m"])
            right_eff = min(clearances["right_m"], clearances["side_right_m"])
            if direction > 0 and in_corridor:
                if left_eff < 0.21 and right_eff > left_eff + 0.04:
                    ang_nudge = -0.22
                elif right_eff < 0.21 and left_eff > right_eff + 0.04:
                    ang_nudge = 0.22
            lin_gain = 0.72 if is_quad else 0.48
            dur = min(1.6, max(0.24, chunk_dist / max(0.12, seg_lin * lin_gain)))
            r_drive = sim.drive_wheels(
                lin_speed,
                ang_nudge,
                duration_s=dur,
                on_frame=on_frame,
                stop_on_impact=True,
                stop_on_drop=True,
            )
            moved = float(r_drive.get("distance_moved_m") or 0.0)
            total_moved += moved
            trace.append({
                "step": "drive_segment",
                "distance_moved_m": round(moved, 4),
                "chassis_blocked": r_drive.get("chassis_blocked", False),
                "payload_dropped": r_drive.get("payload_dropped", False),
            })
            if r_drive.get("payload_dropped"):
                return _payload_drop_response(
                    sim,
                    str(r_drive.get("dropped_object") or carrying_before),
                    "drive_segment",
                    trace,
                    total_moved=total_moved,
                )
            if r_drive.get("chassis_blocked") or r_drive.get("stalled"):
                post_clear = _lidar_sector_clearances(sim.onboard_lidar_fan())
                rec_turn = 50.0 if post_clear["left_m"] >= post_clear["right_m"] else -50.0
                imp_targets = r_drive.get("impact_targets") or []
                imp_n = float(r_drive.get("chassis_impact_N") or 0.0)
                imu_shock = r_drive.get("imu_shock") or {}
                shock_g = float(imu_shock.get("peak_shock_g") or imu_shock.get("peak_g") or 0.0)
                block_desc = (
                    f"底盘触碰障碍 ({imp_targets}) 触发震动急停 ({imp_n}N)"
                    if imp_targets or imp_n > 0.0
                    else f"底盘受阻触发震动急停 (IMU峰值 {shock_g:.2f}g)"
                )
                return {
                    "ok": False,
                    "error": "chassis_blocked",
                    "impact_targets": imp_targets,
                    "chassis_impact_N": imp_n,
                    "imu_shock": r_drive.get("imu_shock"),
                    "lidar_clearance": post_clear,
                    "recommended_turn_deg": rec_turn,
                    "total_moved_m": round(total_moved, 4),
                    "base_pose": sim.base_pose(),
                    "trace": trace,
                    "message": f"{block_desc}，建议倒车并转向 {rec_turn:+.0f}° 绕行。",
                }
            remaining -= max(moved, chunk_dist * 0.7)

    return {
        "ok": True,
        "total_moved_m": round(total_moved, 4),
        "carrying_after": sim.read_tactile().get("bilateral_held"),
        "base_pose": sim.base_pose(),
        "lidar_clearance": _lidar_sector_clearances(sim.onboard_lidar_fan()),
        "trace": trace,
    }


_SLAM_RES = 0.12  # 12cm egocentric online occupancy grid


def _xy_to_cell(x: float, y: float) -> tuple[int, int]:
    return (int(math.floor(x / _SLAM_RES)), int(math.floor(y / _SLAM_RES)))


def _cell_to_xy(gx: int, gy: int) -> tuple[float, float]:
    return ((gx + 0.5) * _SLAM_RES, (gy + 0.5) * _SLAM_RES)


def _update_egocentric_slam(
    sim: Any,
    bp: dict[str, float],
    lidar_sectors: list[dict[str, Any]],
    *,
    avoid_objects: bool = True,
) -> dict[tuple[int, int], float]:
    """Update pure first-person online LiDAR occupancy map (zero ground truth, reset per episode)."""
    grid: dict[tuple[int, int], float] = getattr(sim, "_egocentric_slam_grid", None)
    if grid is None:
        grid = {}
        sim._egocentric_slam_grid = grid

    bx, by, yaw = float(bp["x"]), float(bp["y"]), float(bp["yaw"])
    blocking_types = ("obstacle", "wall", "object") if avoid_objects else ("obstacle", "wall")
    edge_fn = getattr(sim, "_chassis_edge_distance", None)

    for sec in lidar_sectors:
        stype = sec.get("type")
        d = sec.get("distance_m")
        if stype == "dropout":
            continue
        deg = float(sec["bearing_deg"])
        ang = yaw + math.radians(deg)
        dir_x = -math.sin(ang)
        dir_y = math.cos(ang)
        edge_r = float(edge_fn(deg)) if callable(edge_fn) else 0.22

        # Gently carve free space well short of the hit (prevents noisy beam flicker from oscillating A* paths)
        clear_end = (edge_r + float(d) - 0.22) if (d is not None and stype in blocking_types) else min(2.2, edge_r + 1.6)
        r = edge_r + 0.08
        while r < clear_end:
            c = _xy_to_cell(bx + dir_x * r, by + dir_y * r)
            if c in grid:
                grid[c] -= 0.12
                if grid[c] <= 0.0:
                    del grid[c]
            r += _SLAM_RES * 0.90

        if d is not None and stype in blocking_types and float(d) < 3.0:
            hit_r = edge_r + float(d)
            hc = _xy_to_cell(bx + dir_x * hit_r, by + dir_y * hit_r)
            grid[hc] = min(4.0, grid.get(hc, 0.0) + 1.0)
    return grid


def _mark_slam_collision(sim: Any, bp: dict[str, float]) -> None:
    """Record a real physical bumper impact directly ahead of the chassis into the egocentric costmap."""
    grid: dict[tuple[int, int], float] = getattr(sim, "_egocentric_slam_grid", None)
    if grid is None:
        return
    bx, by, yaw = float(bp["x"]), float(bp["y"]), float(bp["yaw"])
    fwd_x, fwd_y = -math.sin(yaw), math.cos(yaw)
    hc = _xy_to_cell(bx + fwd_x * 0.26, by + fwd_y * 0.26)
    grid[hc] = max(grid.get(hc, 0.0), 3.5)


def _plan_astar_waypoint(
    slam_grid: dict[tuple[int, int], float],
    bx: float,
    by: float,
    tx: float,
    ty: float,
    stop_dist: float,
    *,
    lookahead_m: float = 0.56,
    visited_cells: dict[tuple[int, int], int] | None = None,
    wide_chassis: bool = False,
) -> tuple[float, float] | None:
    """Plan shortest collision-free path on the egocentric online costmap via 8-connected A*.

    Uses a hard footprint core (`hard_d2=2`, ~0.21m radius) plus two concentric soft repulsion rings
    so the robot naturally centers itself in wide hallways while avoiding dead-end gaps narrower than
    the chassis (e.g. 0.41m bed-to-slipper cracks for a 0.40m chassis).
    """
    occ = [cell for cell, conf in slam_grid.items() if conf >= 1.0]
    if not occ:
        return (tx, ty)

    start = _xy_to_cell(bx, by)
    goal_radius = max(stop_dist, 0.32)

    def _run_search(hard_d2: int, tight_pen: float = 0.0) -> list[tuple[int, int]] | None:
        hard: set[tuple[int, int]] = set()
        soft: dict[tuple[int, int], float] = {}
        for ox, oy in occ:
            for dx in range(-3, 4):
                for dy in range(-3, 4):
                    d2 = dx * dx + dy * dy
                    c = (ox + dx, oy + dy)
                    if d2 <= hard_d2:
                        hard.add(c)
                    elif d2 <= 2 and tight_pen > 0.0:
                        soft[c] = max(soft.get(c, 0.0), tight_pen)
                    elif d2 <= 5:
                        soft[c] = max(soft.get(c, 0.0), 4.2)
                    elif d2 <= 10:
                        soft[c] = max(soft.get(c, 0.0), 1.1)

        pq: list[tuple[float, float, tuple[int, int]]] = []
        h0 = math.hypot(tx - bx, ty - by) / _SLAM_RES
        heapq.heappush(pq, (h0, 0.0, start))
        g_score: dict[tuple[int, int], float] = {start: 0.0}
        parent: dict[tuple[int, int], tuple[int, int]] = {}
        neighbors = (
            (1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0),
            (1, 1, 1.414), (1, -1, 1.414), (-1, 1, 1.414), (-1, -1, 1.414),
        )
        goal_cell: tuple[int, int] | None = None
        expansions = 0

        while pq and expansions < 2800:
            _, g, cur = heapq.heappop(pq)
            if g > g_score.get(cur, 1e9) + 1e-6:
                continue
            expansions += 1
            cx, cy = _cell_to_xy(cur[0], cur[1])
            if math.hypot(cx - tx, cy - ty) <= goal_radius and cur not in hard:
                goal_cell = cur
                break
            for dx, dy, step_cost in neighbors:
                nxt = (cur[0] + dx, cur[1] + dy)
                if abs(nxt[0]) > 28 or abs(nxt[1]) > 28:
                    continue
                extra = 0.0
                if nxt in hard:
                    if abs(nxt[0] - start[0]) <= 2 and abs(nxt[1] - start[1]) <= 2:
                        extra = 8.0
                    else:
                        continue
                else:
                    extra = soft.get(nxt, 0.0)
                if visited_cells:
                    nx, ny = _cell_to_xy(nxt[0], nxt[1])
                    vc = (int(math.floor(nx / 0.35)), int(math.floor(ny / 0.35)))
                    visits = visited_cells.get(vc, 0)
                    if visits >= 3:
                        extra += min(12.0, (visits - 2) * 3.5)
                ng = g + step_cost + extra
                if ng < g_score.get(nxt, 1e9):
                    g_score[nxt] = ng
                    parent[nxt] = cur
                    nx, ny = _cell_to_xy(nxt[0], nxt[1])
                    h = math.hypot(tx - nx, ty - ny) / _SLAM_RES
                    heapq.heappush(pq, (ng + h, ng, nxt))

        if goal_cell is None:
            return None
        path = [goal_cell]
        cur = goal_cell
        while cur in parent:
            cur = parent[cur]
            path.append(cur)
        path.reverse()
        return path

    # Primary: 8-neighbor hard core (~0.21m); fallback: 4-neighbor tight aisle (~0.17m) with heavy wall-hug penalty
    path = _run_search(2)
    if path is None:
        path = _run_search(1, tight_pen=14.0 if wide_chassis else 6.0)
    if not path or len(path) < 2:
        return None

    for cell in path[1:]:
        wx, wy = _cell_to_xy(cell[0], cell[1])
        if math.hypot(wx - bx, wy - by) >= lookahead_m:
            return (wx, wy)
    return _cell_to_xy(path[-1][0], path[-1][1])


def _pick_vfh_heading(
    lidar_sectors: list[dict[str, Any]],
    goal_bearing_deg: float,
    *,
    min_clearance_m: float,
    preferred_bias: int = 0,
    avoid_objects: bool = False,
    base_pose: dict[str, float] | None = None,
    visited_cells: dict[tuple[int, int], int] | None = None,
) -> tuple[float | None, float]:
    """Vector Field Histogram (VFH) egocentric gap selector using ONLY 240-deg onboard LiDAR + odometry trail.

    Two-tier clearance check: first prefers wide unobstructed openings (`>= min_clearance_m`),
    then falls back to tight-aisle navigation (for real 0.70m bedroom aisles where a 0.40m chassis
    has ~0.15-0.25m lateral margin). Applies mild odometry-based visited-cell repulsion to break
    U-shaped furniture pockets (e.g. desk-side alcoves) without any global map.
    """
    blocking_types = ("obstacle", "wall", "object") if avoid_objects else ("obstacle", "wall")
    beam_dist: dict[int, float] = {}
    for sec in lidar_sectors:
        deg = int(sec["bearing_deg"])
        stype = sec.get("type")
        d = sec.get("distance_m")
        if stype in blocking_types and d is not None:
            beam_dist[deg] = float(d)
        elif stype == "dropout":
            # Interpolate conservatively on dropped noisy beam
            beam_dist[deg] = 0.75
        else:
            beam_dist[deg] = 3.5

    if not beam_dist:
        return max(-120.0, min(120.0, goal_bearing_deg)), 3.5

    def _search(min_c: float, shoulder_scale: float, min_shoulder: float) -> tuple[float | None, float]:
        b_deg: float | None = None
        b_score = -1e9
        b_clear = 0.0
        for cand in range(-105, 106, 15):
            center_0 = beam_dist.get(cand, 3.5)
            adj_c = min(beam_dist.get(cand + off, 3.5) for off in (-15, 0, 15))
            shoulder_c = min(beam_dist.get(cand + off, 3.5) for off in (-30, 30))
            if shoulder_c < min_shoulder:
                continue
            eff_clear = min(center_0, adj_c * 1.05, shoulder_c * shoulder_scale)
            if eff_clear < min_c:
                continue
            ang_diff = abs(((cand - goal_bearing_deg + 180.0) % 360.0) - 180.0)
            bias_bonus = 10.0 if (preferred_bias != 0 and (cand * preferred_bias > 0)) else 0.0
            clear_bonus = min(1.3, eff_clear) * 24.0
            revisit_pen = 0.0
            if base_pose is not None and visited_cells:
                cur_c = (int(math.floor(base_pose["x"] / 0.35)), int(math.floor(base_pose["y"] / 0.35)))
                proj_ang = base_pose["yaw"] + math.radians(cand)
                probe_d = min(0.50, max(0.36, eff_clear * 0.6))
                px = base_pose["x"] - math.sin(proj_ang) * probe_d
                py = base_pose["y"] + math.cos(proj_ang) * probe_d
                cell = (int(math.floor(px / 0.35)), int(math.floor(py / 0.35)))
                visits = visited_cells.get(cell, 0) if cell != cur_c else 0
                if visits >= 2:
                    revisit_pen = min(4, visits - 1) * 24.0
            score = -ang_diff + clear_bonus + bias_bonus - revisit_pen
            if score > b_score:
                b_score = score
                b_deg = float(cand)
                b_clear = min(center_0, adj_c)
        return b_deg, b_clear

    # Tier 1: comfortable wide opening
    best_deg, best_clear = _search(min_clearance_m, shoulder_scale=1.22, min_shoulder=0.18)
    if best_deg is not None:
        ang_err = abs(((best_deg - goal_bearing_deg + 180.0) % 360.0) - 180.0)
        if ang_err <= 75.0:
            return best_deg, best_clear

    # Tier 2: realistic tight-aisle pass (0.70m aisle for 0.40m chassis) if Tier 1 had no good forward corridor
    tight_deg, tight_clear = _search(max(0.24, min_clearance_m * 0.72), shoulder_scale=1.55, min_shoulder=0.11)
    if tight_deg is not None:
        if best_deg is None:
            return tight_deg, tight_clear
        tight_err = abs(((tight_deg - goal_bearing_deg + 180.0) % 360.0) - 180.0)
        wide_err = abs(((best_deg - goal_bearing_deg + 180.0) % 360.0) - 180.0)
        if tight_err + 25.0 < wide_err:
            return tight_deg, tight_clear
    return best_deg, best_clear


def skill_navigate_to(
    sim: Any,
    target_x: float,
    target_y: float,
    *,
    stop_distance_m: float = 0.36,
    max_segments: int = 32,
    max_wall_s: float = 30.0,
    on_frame: Any = None,
) -> dict[str, Any]:
    """Egocentric closed-loop obstacle-avoidance navigation using ONLY odometry, LiDAR, tactile & IMU shock."""
    if not sim.spec.get("has_mobile_base"):
        return {"ok": False, "error": "no_mobile_base", "message": "当前机械臂为固定底座，不支持底盘导航。"}

    nav_wall_t0 = time.monotonic()
    wall_budget_s = max(5.0, float(max_wall_s))
    tx, ty = float(target_x), float(target_y)
    stop_dist = max(0.18, min(0.85, float(stop_distance_m)))
    max_segs = max(2, min(40, int(max_segments)))

    carrying_before = sim.read_tactile().get("bilateral_held")
    loco_mode = str(sim.spec.get("locomotion_mode") or "diff_2w")
    is_quad = loco_mode == "quadruped_gait"
    trace: list[dict[str, Any]] = []

    # Tuck arm safely WITHOUT opening gripper (only for manipulator morphologies):
    # trigger when arm is low (<0.22m), torso spine is elevated (>0.16m), or arm is extended far (>0.36m).
    if sim.spec.get("has_manipulator", True):
        bp_now = sim.base_pose()
        ee_now = sim.ee_position()
        ee_horiz = math.hypot(ee_now[0] - bp_now["x"], ee_now[1] - bp_now["y"])
        lift_q = sim._get_joint_qpos("torso_lift") if sim.spec.get("has_torso_lift") else 0.0
        if ee_now[2] < 0.22 or lift_q > 0.16 or ee_horiz > 0.36:
            r_tuck = sim.tuck_arm_preserve_gripper(on_frame=on_frame)
            trace.append({"seg": -1, "action": "tuck_arm_preserve_gripper", "carrying": r_tuck.get("carrying_after")})
            if r_tuck.get("payload_dropped"):
                return _payload_drop_response(sim, str(r_tuck.get("dropped_object") or carrying_before), "nav_tuck_arm", trace)

    turn_rate = 0.72 if is_quad else (0.54 if (carrying_before and loco_mode == "skid_4w_lift") else (0.62 if carrying_before else 0.90))
    turn_gain = 1.35 if is_quad else (0.76 if loco_mode == "skid_4w_lift" else 0.80)
    lin_rate = 0.30 if is_quad else (0.34 if (carrying_before and loco_mode == "skid_4w_lift") else (0.28 if carrying_before else 0.38))
    lin_gain = 0.68 if is_quad else (0.88 if loco_mode == "skid_4w_lift" else 0.48)
    max_turn_deg = 55.0 if is_quad else (95.0 if carrying_before else 105.0)
    rev_speed = -0.13 if carrying_before else (-0.16 if is_quad else -0.24)
    rev_dur = 0.55 if is_quad else (0.68 if carrying_before else 0.72)

    def _safe_rear_clearance() -> float:
        return float(sim.rear_clearance_m()) if hasattr(sim, "rear_clearance_m") else 0.50

    def _closed_loop_align_to_target(seg_idx: int) -> dict[str, Any] | None:
        """Align heading toward (tx, ty) in up to 5 closed-loop yaw corrections with corner-snag unwedge."""
        for _ in range(5):
            cur = sim.base_pose()
            dyaw = _normalize_angle(math.atan2(-(tx - cur["x"]), ty - cur["y"]) - cur["yaw"])
            if abs(dyaw) <= math.radians(8.0):
                return None
            turn_dur = min(2.2, max(0.20, abs(dyaw) / max(0.25, turn_rate * turn_gain)))
            r_align = sim.drive_wheels(
                0.0,
                turn_rate if dyaw > 0 else -turn_rate,
                duration_s=turn_dur,
                on_frame=on_frame,
                stop_on_impact=True,
                stop_on_drop=True,
            )
            trace.append({
                "seg": seg_idx,
                "action": "final_align",
                "yaw_err_deg": round(math.degrees(dyaw), 1),
                "blocked": r_align.get("chassis_blocked", False),
            })
            if r_align.get("payload_dropped"):
                return _payload_drop_response(sim, str(r_align.get("dropped_object") or carrying_before), "final_align", trace)
            if r_align.get("tipped_over"):
                return {
                    "ok": False,
                    "arrived": False,
                    "error": "robot_tipped_over",
                    "base_pose": sim.base_pose(),
                    "trace": trace,
                    "message": "导航急停：最终对准时检测到机体倾覆（roll/pitch 超限），请复位姿态。",
                }
            post = sim.base_pose()
            turned_rad = abs(_normalize_angle(float(post["yaw"]) - float(cur["yaw"])))
            rem_yaw = abs(_normalize_angle(math.atan2(-(tx - post["x"]), ty - post["y"]) - post["yaw"]))
            if (r_align.get("chassis_blocked") or turned_rad < math.radians(6.0)) and rem_yaw > math.radians(18.0):
                # Corner snagged on furniture/clutter during final alignment: curve-back away from the snagged side
                # (or pull forward into open corridor) to free the rotation circle without wedging a tire.
                raw_al = sim.onboard_lidar_fan()
                c_now = _lidar_sector_clearances(raw_al)
                rear_c = _safe_rear_clearance()
                # If turning + (CCW) snagged front-left, rev + negative ang (-0.34) peels front-left cleanly away
                peel_ang = -0.34 if dyaw > 0 else 0.34
                candidates = (
                    (rev_speed, peel_ang, 0.85),
                    (rev_speed, -peel_ang, 0.85),
                    (min(0.18, lin_rate), peel_ang, 0.72),
                ) if rear_c >= 0.08 else (
                    (min(0.18, lin_rate), peel_ang, 0.72),
                    (rev_speed, peel_ang, 0.72),
                )
                for nudge_v, nudge_ang, nudge_dur in candidates:
                    r_nudge = sim.drive_wheels(
                        nudge_v,
                        nudge_ang,
                        duration_s=nudge_dur,
                        on_frame=on_frame,
                        stop_on_impact=True,
                        stop_on_drop=True,
                    )
                    trace.append({"seg": seg_idx, "action": "align_unwedge", "moved_m": r_nudge.get("distance_moved_m"), "dir": "fwd" if nudge_v > 0 else "rev"})
                    if r_nudge.get("payload_dropped"):
                        return _payload_drop_response(sim, str(r_nudge.get("dropped_object") or carrying_before), "align_unwedge", trace)
                    if float(r_nudge.get("distance_moved_m") or 0.0) >= 0.04 or abs(float(r_nudge.get("yaw_delta_rad") or 0.0)) >= math.radians(6.0):
                        break
        return None

    def _unstuck_maneuver(seg_idx: int, goal_b_deg: float, streak: int, cur_bias: int) -> tuple[dict[str, Any] | None, int]:
        """Real-physics recovery when a wheel snags a chair leg, low clutter, or tight furniture pocket."""
        rear_c = _safe_rear_clearance()
        rev_moved = 0.0
        if rear_c >= 0.16:
            # Back out generously when backing out of a narrow dead-end, but stay gentle while carrying payload
            # to avoid high-G reverse shocks that can shake a friction-grasped cup loose.
            max_back_cap = 1.15 if carrying_before else 1.85
            back_target = min(0.28 if carrying_before else 0.42, rear_c * 0.60)
            back_dur = min(max_back_cap, max(rev_dur, back_target / max(0.09, abs(rev_speed) * lin_gain))) if (rear_c >= 0.35 and streak >= 2) else min(max_back_cap, rev_dur)
            r_rev = sim.drive_wheels(rev_speed, 0.0, duration_s=back_dur, on_frame=on_frame, stop_on_impact=True, stop_on_drop=True)
            if r_rev.get("payload_dropped"):
                return _payload_drop_response(sim, str(r_rev.get("dropped_object") or carrying_before), "impact_reverse", trace), cur_bias
            rev_moved = float(r_rev.get("distance_moved_m") or 0.0)

        post_lidar = sim.onboard_lidar_fan()
        post_clear = _lidar_sector_clearances(post_lidar)
        left_score = post_clear["left_m"] + post_clear["side_left_m"]
        right_score = post_clear["right_m"] + post_clear["side_right_m"]
        open_side = 1 if left_score >= right_score else -1

        # If backing up stalled (e.g. rear wheel caught on nightstand/parcel or front corner pinched),
        # systematically probe curved reverse/forward unhook primitives (never spin dead in place forever!).
        if rev_moved < 0.04 or streak >= 2:
            if streak <= 1 or cur_bias == 0:
                arc_side = open_side
            elif streak % 4 == 0:
                arc_side = -cur_bias
            else:
                arc_side = cur_bias
            if arc_side == 0:
                arc_side = 1
            ang_mag = 0.28 if carrying_before else 0.65
            arc_rev_v = -0.10 if carrying_before else -0.15
            arc_fwd_v = 0.11 if carrying_before else 0.14
            # Steer away from tighter front shoulder first when peeling backward out of a furniture corner
            peel_sign = -1 if post_clear["left_m"] < post_clear["right_m"] else 1
            quad_idx = (streak - 1) % 4
            escape_table = (
                (arc_rev_v, ang_mag * peel_sign, 0.95),
                (arc_rev_v, -ang_mag * peel_sign, 0.95),
                (arc_fwd_v, ang_mag * open_side, 0.90),
                (0.0, ang_mag * arc_side, 1.15),
            )
            # Rotate starting candidate by streak so repeated stalls immediately try a fresh escape arc
            ordered_escapes = escape_table[quad_idx:] + escape_table[:quad_idx]
            best_r = None
            chosen_side = arc_side
            for cand_lin, cand_ang, cand_dur in ordered_escapes:
                r_arc = sim.drive_wheels(
                    cand_lin,
                    cand_ang,
                    duration_s=cand_dur,
                    on_frame=on_frame,
                    stop_on_impact=bool(carrying_before is not None),
                    stop_on_drop=True,
                )
                best_r = r_arc
                chosen_side = 1 if cand_ang > 0 else -1
                if r_arc.get("payload_dropped"):
                    return _payload_drop_response(sim, str(r_arc.get("dropped_object") or carrying_before), "arc_unstuck", trace), chosen_side
                if r_arc.get("tipped_over"):
                    return {
                        "ok": False, "arrived": False, "error": "robot_tipped_over",
                        "base_pose": sim.base_pose(), "trace": trace,
                        "message": "导航急停：弧线脱困时检测到机体倾覆（roll/pitch 超限），请复位姿态。",
                    }, chosen_side
                if float(r_arc.get("distance_moved_m") or 0.0) >= 0.04 or abs(float(r_arc.get("yaw_delta_rad") or 0.0)) >= math.radians(7.0):
                    break
            trace.append({
                "seg": seg_idx, "action": "arc_unstuck",
                "rear_clear_m": rear_c, "rev_moved_m": round(rev_moved, 3),
                "arc_side": chosen_side, "arc_moved_m": best_r.get("distance_moved_m") if best_r else 0.0, "stall_streak": streak,
            })
            return None, chosen_side

        esc_best, _ = _pick_vfh_heading(
            post_lidar,
            goal_b_deg,
            min_clearance_m=0.30,
            preferred_bias=cur_bias,
            avoid_objects=True,
        )
        if esc_best is not None and abs(esc_best) >= 20.0:
            rec_deg = esc_best
            new_bias = 1 if rec_deg > 0 else -1
        else:
            new_bias = open_side if cur_bias == 0 else cur_bias
            if new_bias == 1 and post_clear["left_m"] < 0.22 and right_score > left_score + 0.15:
                new_bias = -1
            elif new_bias == -1 and post_clear["right_m"] < 0.22 and left_score > right_score + 0.15:
                new_bias = 1
            rec_deg = 55.0 * new_bias

        rec_dur = min(2.4, max(0.35, abs(math.radians(rec_deg)) / max(0.25, turn_rate * turn_gain)))
        r_rec = sim.drive_wheels(0.0, turn_rate if rec_deg > 0 else -turn_rate, duration_s=rec_dur, on_frame=on_frame, stop_on_drop=True)
        if r_rec.get("payload_dropped"):
            return _payload_drop_response(sim, str(r_rec.get("dropped_object") or carrying_before), "impact_recover_turn", trace), new_bias
        trace.append({"seg": seg_idx, "action": "impact_recover", "rec_deg": round(rec_deg, 1), "stall_streak": streak})
        return None, new_bias

    avoid_bias = 0  # +1 left, -1 right to avoid oscillation around obstacles
    detour_cooldown = 0  # prevent immediate snap-back into the same obstacle
    stall_streak = 0
    backed_out_once = False
    # Preserve visited-cell anti-loop memory across consecutive calls to the SAME target
    # so a resumed skill_navigate_to does not suffer amnesia and re-enter the same furniture pocket.
    sim_t_now = float(getattr(getattr(sim, "data", None), "time", 0.0))
    nav_cache = getattr(sim, "_nav_visited_cache", None)
    if (
        isinstance(nav_cache, dict)
        and sim_t_now >= float(nav_cache.get("sim_time", -1.0)) - 1e-6
        and math.hypot(tx - float(nav_cache.get("tx", 1e9)), ty - float(nav_cache.get("ty", 1e9))) <= 0.25
        and isinstance(nav_cache.get("cells"), dict)
    ):
        visited_cells: dict[tuple[int, int], int] = nav_cache["cells"]
        avoid_bias = int(nav_cache.get("avoid_bias", 0))
    else:
        visited_cells = {}
        sim._nav_visited_cache = {"tx": tx, "ty": ty, "sim_time": sim_t_now, "cells": visited_cells, "avoid_bias": 0}

    best_dist = float("inf")
    no_progress_segs = 0
    abort_reason: str | None = None

    for seg in range(max_segs):
        bp = sim.base_pose()
        cur_cell = (int(math.floor(bp["x"] / 0.35)), int(math.floor(bp["y"] / 0.35)))
        visited_cells[cur_cell] = visited_cells.get(cur_cell, 0) + 1
        dx = tx - bp["x"]
        dy = ty - bp["y"]
        dist = math.hypot(dx, dy)
        if dist < best_dist - 0.08:
            best_dist = dist
            no_progress_segs = 0
        else:
            no_progress_segs += 1
        if seg >= 6 and (time.monotonic() - nav_wall_t0) >= wall_budget_s:
            abort_reason = "wall_timeout"
            trace.append({"seg": seg, "action": "early_abort", "reason": abort_reason, "dist_m": round(dist, 3)})
            break
        if seg >= 14 and no_progress_segs >= 14 and visited_cells.get(cur_cell, 0) >= 3:
            abort_reason = "unreachable_or_looping"
            trace.append({"seg": seg, "action": "early_abort", "reason": abort_reason, "dist_m": round(dist, 3)})
            break
        if dist <= stop_dist:
            align_err = _closed_loop_align_to_target(seg)
            if align_err is not None:
                return align_err
            # Stand-off guard for manipulators: if parked too close (inner arm dead-zone, e.g. dropped cup
            # right under nose <0.32m for scout_lift_arm), back out straight or via curved arc before
            # declaring arrival; NEVER lie and return ok=True inside the unreachable inner dead-zone.
            bp_chk = sim.base_pose()
            dist_chk = math.hypot(tx - bp_chk["x"], ty - bp_chk["y"])
            min_standoff = 0.32 if sim.spec.get("has_torso_lift") else 0.24
            standoff_active = bool(sim.spec.get("has_manipulator", True) and stop_dist >= min_standoff + 0.04)
            if standoff_active and dist_chk < min_standoff:
                target_so = min(stop_dist * 0.90, min_standoff + 0.07)
                rear_c = _safe_rear_clearance()
                need_back = min(max(0.08, target_so - dist_chk), max(0.0, rear_c - 0.08))
                if need_back >= 0.05:
                    b_dur = min(1.8, max(0.35, need_back / max(0.09, abs(rev_speed) * lin_gain)))
                    r_so = sim.drive_wheels(rev_speed, 0.0, duration_s=b_dur, on_frame=on_frame, stop_on_impact=True, stop_on_drop=True)
                    trace.append({"seg": seg, "action": "standoff_backoff", "moved_m": r_so.get("distance_moved_m")})
                    if r_so.get("payload_dropped"):
                        return _payload_drop_response(sim, str(r_so.get("dropped_object") or carrying_before), "standoff_backoff", trace)
                # If straight backing was blocked or insufficient, try gentle curved peel-back to widen standoff
                bp_mid = sim.base_pose()
                if math.hypot(tx - bp_mid["x"], ty - bp_mid["y"]) < min_standoff:
                    c_so = _lidar_sector_clearances(sim.onboard_lidar_fan())
                    peel = 1.0 if c_so["left_m"] >= c_so["right_m"] else -1.0
                    for cand_ang in (0.35 * peel, -0.35 * peel):
                        r_arc_so = sim.drive_wheels(rev_speed, cand_ang, duration_s=0.95, on_frame=on_frame, stop_on_impact=True, stop_on_drop=True)
                        trace.append({"seg": seg, "action": "standoff_arc_backoff", "moved_m": r_arc_so.get("distance_moved_m")})
                        if r_arc_so.get("payload_dropped"):
                            return _payload_drop_response(sim, str(r_arc_so.get("dropped_object") or carrying_before), "standoff_arc_backoff", trace)
                        bp_mid = sim.base_pose()
                        if math.hypot(tx - bp_mid["x"], ty - bp_mid["y"]) >= min_standoff:
                            break
                align_err2 = _closed_loop_align_to_target(seg)
                if align_err2 is not None:
                    return align_err2
                bp_chk2 = sim.base_pose()
                dist_chk2 = math.hypot(tx - bp_chk2["x"], ty - bp_chk2["y"])
                if dist_chk2 < min_standoff - 0.02:
                    return {
                        "ok": False,
                        "arrived": False,
                        "error": "too_close_for_arm",
                        "distance_to_target_m": round(dist_chk2, 4),
                        "carrying_after": sim.read_tactile().get("bilateral_held"),
                        "base_pose": bp_chk2,
                        "lidar_clearance": _lidar_sector_clearances(sim.onboard_lidar_fan()),
                        "trace": trace,
                        "message": (
                            f"底盘距目标过近（{dist_chk2:.2f}m < 机械臂内圈盲区 {min_standoff:.2f}m），且后方受阻无法直接退至作业位；"
                            "请先调用 skill_drive_heading 转向空旷方向驶离 0.45m 后再重新导航靠近。"
                        ),
                    }
            bp_final = sim.base_pose()
            dist_final = math.hypot(tx - bp_final["x"], ty - bp_final["y"])
            if dist_final > stop_dist + 0.04:
                # align_unwedge backed out slightly to free rotation circle; now that heading is aligned,
                # close the short straight-ahead gap cleanly without triggering a VFH detour loop.
                gap = min(0.26, dist_final - stop_dist + 0.03)
                reclose_dur = min(1.4, max(0.25, gap / max(0.12, min(0.20, lin_rate) * lin_gain)))
                r_re = sim.drive_wheels(
                    min(0.20, lin_rate),
                    0.0,
                    duration_s=reclose_dur,
                    on_frame=on_frame,
                    stop_on_impact=True,
                    stop_on_drop=True,
                )
                trace.append({"seg": seg, "action": "align_reclose", "moved_m": r_re.get("distance_moved_m")})
                if r_re.get("payload_dropped"):
                    return _payload_drop_response(sim, str(r_re.get("dropped_object") or carrying_before), "align_reclose", trace)
                bp_final = sim.base_pose()
                dist_final = math.hypot(tx - bp_final["x"], ty - bp_final["y"])
                if dist_final > stop_dist + 0.14 and seg + 1 < max_segs:
                    continue
            return {
                "ok": True,
                "arrived": True,
                "distance_to_target_m": round(dist_final, 4),
                "carrying_after": sim.read_tactile().get("bilateral_held"),
                "base_pose": bp_final,
                "lidar_clearance": _lidar_sector_clearances(sim.onboard_lidar_fan()),
                "trace": trace,
                "message": f"小脑避障导航已到达目标作业位（距目标 {dist_final:.2f}m）。",
            }

        desired_yaw = math.atan2(-dx, dy)
        yaw_err = _normalize_angle(desired_yaw - bp["yaw"])
        goal_b_deg = math.degrees(yaw_err)
        near_goal = dist < max(0.68, stop_dist + 0.34)

        raw_lidar = sim.onboard_lidar_fan()
        clearances = _lidar_sector_clearances(raw_lidar)
        near_goal = dist < max(0.68, stop_dist + 0.34)
        slam_grid = _update_egocentric_slam(sim, bp, raw_lidar, avoid_objects=not near_goal)

        # If already parked nose-close to the supporting furniture edge of our goal (e.g. nightstand/desk),
        # finish cleanly with closed-loop alignment instead of orbiting forever.
        if (
            dist <= min(0.58, stop_dist + 0.04)
            and abs(yaw_err) <= math.radians(32.0)
            and clearances["front_m"] < 0.22
        ):
            align_err = _closed_loop_align_to_target(seg)
            if align_err is not None:
                return align_err
            bp_final = sim.base_pose()
            dist_final = math.hypot(tx - bp_final["x"], ty - bp_final["y"])
            return {
                "ok": True,
                "arrived": True,
                "distance_to_target_m": round(dist_final, 4),
                "carrying_after": sim.read_tactile().get("bilateral_held"),
                "base_pose": bp_final,
                "lidar_clearance": _lidar_sector_clearances(sim.onboard_lidar_fan()),
                "trace": trace,
                "message": f"小脑避障导航已贴靠目标承托家具边缘并对准（距目标 {dist_final:.2f}m）。",
            }

        # Plan global dead-end-free lookahead waypoint on pure egocentric online LiDAR SLAM map
        is_wide = loco_mode == "skid_4w_lift"
        wp = (
            None
            if (is_quad or near_goal)
            else _plan_astar_waypoint(
                slam_grid,
                bp["x"],
                bp["y"],
                tx,
                ty,
                stop_dist,
                visited_cells=visited_cells,
                wide_chassis=is_wide,
            )
        )
        if wp is not None:
            wx, wy = wp
            guide_yaw = math.atan2(-(wx - bp["x"]), wy - bp["y"])
            guide_b_deg = math.degrees(_normalize_angle(guide_yaw - bp["yaw"]))
        else:
            guide_b_deg = goal_b_deg

        # Step 1: If A* lookahead waypoint (or goal) is behind our 240-deg LiDAR FOV, safely turn around first
        if detour_cooldown == 0 and abs(guide_b_deg) > 105.0:
            tight_pocket = (
                clearances["front_m"] < 0.28
                or clearances["front_wide_m"] < 0.22
                or min(clearances["left_m"], clearances["right_m"]) < 0.28
            )
            if not is_quad and not backed_out_once and tight_pocket:
                rear_c = _safe_rear_clearance()
                if rear_c >= 0.20:
                    backed_out_once = True
                    # Back cleanly out of tight parking pockets (e.g. between bed and nightstand) before turning 180 deg
                    back_target = min(0.45, rear_c * 0.65)
                    back_dur = min(2.05, max(rev_dur * 0.90, back_target / max(0.12, abs(rev_speed) * lin_gain)))
                    r_back = sim.drive_wheels(
                        rev_speed, 0.0, duration_s=back_dur,
                        on_frame=on_frame, stop_on_impact=True, stop_on_drop=True,
                    )
                    trace.append({"seg": seg, "action": "back_out_from_furniture", "moved_m": r_back.get("distance_moved_m"), "rear_clear_m": rear_c})
                    if r_back.get("payload_dropped"):
                        return _payload_drop_response(sim, str(r_back.get("dropped_object") or carrying_before), "back_out_from_furniture", trace)
                    raw_lidar = sim.onboard_lidar_fan()
                    clearances = _lidar_sector_clearances(raw_lidar)
            # Pick turnaround side with wider lateral clearance so rear wheels clear nearby furniture
            turn_sign = 1.0 if guide_b_deg > 0 else -1.0
            if clearances["left_m"] + clearances["side_left_m"] < 0.45 and clearances["right_m"] + clearances["side_right_m"] > 0.70:
                turn_sign = -1.0
            elif clearances["right_m"] + clearances["side_right_m"] < 0.45 and clearances["left_m"] + clearances["side_left_m"] > 0.70:
                turn_sign = 1.0
            yaw_before_ta = float(bp["yaw"])
            turn_rad = math.radians(min(max_turn_deg, abs(guide_b_deg))) * turn_sign
            max_turn_dur = 1.15 if is_quad else 3.8
            turn_dur = min(max_turn_dur, max(0.24, abs(turn_rad) / max(0.25, turn_rate * turn_gain)))
            r_turn = sim.drive_wheels(
                0.0,
                turn_rate if turn_rad > 0 else -turn_rate,
                duration_s=turn_dur,
                on_frame=on_frame,
                stop_on_impact=True,
                stop_on_drop=True,
            )
            trace.append({"seg": seg, "action": "turn_around", "deg": round(math.degrees(turn_rad), 1), "blocked": r_turn.get("chassis_blocked", False)})
            if r_turn.get("payload_dropped"):
                return _payload_drop_response(sim, str(r_turn.get("dropped_object") or carrying_before), "turn_around", trace)
            if r_turn.get("tipped_over"):
                return {"ok": False, "arrived": False, "error": "robot_tipped_over", "base_pose": sim.base_pose(), "trace": trace, "message": "导航急停：掉头阶段检测到机体倾覆（roll/pitch 超限），请复位姿态。"}
            actual_ta = abs(_normalize_angle(float(sim.base_pose()["yaw"]) - yaw_before_ta))
            if r_turn.get("chassis_blocked") or (abs(turn_rad) >= math.radians(40.0) and actual_ta < abs(turn_rad) * 0.25):
                # Wedged between two obstacles during in-place turn: pull slightly toward open front/rear corridor to free rotation circle
                post_c = _lidar_sector_clearances(sim.onboard_lidar_fan())
                rear_c_now = _safe_rear_clearance()
                if rear_c_now >= 0.22:
                    r_free = sim.drive_wheels(rev_speed, (0.28 if post_c["left_m"] >= post_c["right_m"] else -0.28), duration_s=1.05, on_frame=on_frame, stop_on_impact=True, stop_on_drop=True)
                elif post_c["front_m"] >= 0.24:
                    r_free = sim.drive_wheels(min(0.20, lin_rate), 0.0, duration_s=0.85, on_frame=on_frame, stop_on_impact=True, stop_on_drop=True)
                else:
                    r_free = sim.drive_wheels(
                        -0.10,
                        -turn_sign * 0.32,
                        duration_s=0.95,
                        on_frame=on_frame,
                        stop_on_impact=bool(carrying_before is not None),
                        stop_on_drop=True,
                    )
                trace.append({"seg": seg, "action": "unwedge_turn", "moved_m": r_free.get("distance_moved_m")})
                if r_free.get("payload_dropped"):
                    return _payload_drop_response(sim, str(r_free.get("dropped_object") or carrying_before), "unwedge_turn", trace)
                detour_cooldown = 1
            continue

        # Step 2: A*-guided VFH heading decision (global SLAM lookahead + local LiDAR safety guard)
        in_cooldown = detour_cooldown > 0
        if in_cooldown:
            detour_cooldown -= 1

        docking_clear = bool(near_goal and abs(goal_b_deg) <= 26.0 and clearances["front_m"] >= 0.16)
        if docking_clear:
            chosen_deg: float | None = goal_b_deg if abs(goal_b_deg) > 12.0 else 0.0
            chosen_clear = clearances["front_m"]
            action_tag = "dock_advance"
        elif in_cooldown and clearances["front_m"] >= 0.28 and clearances["front_wide_m"] >= 0.16:
            chosen_deg = 0.0
            chosen_clear = clearances["front_m"]
            action_tag = "tangent_skirt"
        else:
            vfh_min_c = 0.24 if near_goal else 0.34
            chosen_deg, chosen_clear = _pick_vfh_heading(
                raw_lidar,
                guide_b_deg,
                min_clearance_m=vfh_min_c,
                preferred_bias=0 if wp is not None else avoid_bias,
                avoid_objects=not near_goal,
                base_pose=None if wp is not None else bp,
                visited_cells=None if wp is not None else visited_cells,
            )
            action_tag = "astar_advance" if (chosen_deg is not None and abs(chosen_deg - guide_b_deg) <= 24.0) else "vfh_detour"

        if chosen_deg is None:
            # Boxed into a tight corner: execute rear-aware unstuck maneuver
            stall_streak += 1
            err_resp, avoid_bias = _unstuck_maneuver(seg, guide_b_deg, stall_streak, avoid_bias)
            if err_resp is not None:
                return err_resp
            detour_cooldown = 1
            continue

        # Turn once accurately to the verified clear VFH heading (never cap turn_dur too short on slow skid-steer)
        if abs(chosen_deg) >= 12.0:
            if action_tag == "vfh_detour":
                avoid_bias = 1 if chosen_deg > 0 else -1
            yaw_before_t = float(bp["yaw"])
            target_turn_rad = math.radians(max(-max_turn_deg, min(max_turn_deg, chosen_deg)))
            turn_dur = min(3.8, max(0.20, abs(target_turn_rad) / max(0.25, turn_rate * turn_gain)))
            r_dt = sim.drive_wheels(
                0.0,
                turn_rate if target_turn_rad > 0 else -turn_rate,
                duration_s=turn_dur,
                on_frame=on_frame,
                stop_on_impact=True,
                stop_on_drop=True,
            )
            if r_dt.get("payload_dropped"):
                return _payload_drop_response(sim, str(r_dt.get("dropped_object") or carrying_before), "vfh_turn", trace)
            if r_dt.get("tipped_over"):
                return {"ok": False, "arrived": False, "error": "robot_tipped_over", "base_pose": sim.base_pose(), "trace": trace, "message": "导航急停：转向阶段检测到机体倾覆（roll/pitch 超限），请复位姿态。"}
            # Post-turn sanity check: ensure we actually faced a clear corridor before accelerating
            post_t_c = _lidar_sector_clearances(sim.onboard_lidar_fan())
            actual_d = abs(_normalize_angle(float(sim.base_pose()["yaw"]) - yaw_before_t))
            if r_dt.get("chassis_blocked") or (not docking_clear and post_t_c["front_m"] < 0.16):
                stall_streak += 1
                err_resp, avoid_bias = _unstuck_maneuver(seg, guide_b_deg, stall_streak, avoid_bias)
                if err_resp is not None:
                    return err_resp
                detour_cooldown = 1
                continue
            if abs(target_turn_rad) >= math.radians(40.0) and actual_d < abs(target_turn_rad) * 0.55:
                # Skid-steer under-turned significantly on noisy rug/floor; re-plan on fresh yaw next seg instead of driving crooked
                continue

        # Advance smoothly into the verified corridor
        if docking_clear:
            step_dist = min(0.45, max(0.10, dist - stop_dist + 0.04))
        elif action_tag == "vfh_detour":
            step_dist = min(0.55 if not is_quad else 0.42, max(0.24, chosen_clear * 0.58))
        else:
            step_dist = min(0.56 if not is_quad else 0.44, max(0.14, min(dist - stop_dist * 0.85, chosen_clear * 0.65)))
        drive_dur = min(1.65, max(0.28, step_dist / max(0.12, lin_rate * lin_gain)))
        r_fwd = sim.drive_wheels(lin_rate, 0.0, duration_s=drive_dur, on_frame=on_frame, stop_on_impact=True, stop_on_drop=True)
        moved_m = float(r_fwd.get("distance_moved_m") or 0.0)
        trace.append({
            "seg": seg,
            "action": action_tag,
            "turn_deg": round(chosen_deg, 1),
            "clear_m": round(chosen_clear, 3),
            "moved_m": moved_m,
            "blocked": r_fwd.get("chassis_blocked", False),
        })
        if r_fwd.get("payload_dropped"):
            return _payload_drop_response(sim, str(r_fwd.get("dropped_object") or carrying_before), action_tag, trace)
        if r_fwd.get("tipped_over"):
            return {"ok": False, "arrived": False, "error": "robot_tipped_over", "base_pose": sim.base_pose(), "trace": trace, "message": "导航急停：越障途中检测到机体倾覆（roll/pitch 超限），已停止驱动，请复位姿态并选择缓坡绕行。"}

        if r_fwd.get("chassis_blocked") or r_fwd.get("stalled") or moved_m < 0.04:
            if r_fwd.get("chassis_blocked"):
                _mark_slam_collision(sim, sim.base_pose())
            stall_streak += 1
            err_resp, avoid_bias = _unstuck_maneuver(seg, guide_b_deg, stall_streak, avoid_bias)
            if err_resp is not None:
                return err_resp
            detour_cooldown = 0 if wp is not None else (1 if near_goal else 2)
        else:
            stall_streak = 0
            backed_out_once = False
            if action_tag == "vfh_detour" and wp is None:
                detour_cooldown = 1
            elif not in_cooldown:
                avoid_bias = 0

    bp_end = sim.base_pose()
    final_dist = math.hypot(tx - bp_end["x"], ty - bp_end["y"])
    arrived = final_dist <= stop_dist + 0.08
    if isinstance(getattr(sim, "_nav_visited_cache", None), dict):
        sim._nav_visited_cache["sim_time"] = float(getattr(getattr(sim, "data", None), "time", sim_t_now))
        sim._nav_visited_cache["avoid_bias"] = avoid_bias
    return {
        "ok": arrived,
        "arrived": arrived,
        "error": None if arrived else "navigation_incomplete",
        "distance_to_target_m": round(final_dist, 4),
        "carrying_after": sim.read_tactile().get("bilateral_held"),
        "base_pose": bp_end,
        "lidar_clearance": _lidar_sector_clearances(sim.onboard_lidar_fan()),
        "trace": trace,
        "message": (
            f"小脑避障导航已到达目标附近（距目标 {final_dist:.2f}m）。"
            if arrived
            else (
                f"小脑导航触发早停保护（{abort_reason}，当前距目标仍有 {final_dist:.2f}m）："
                "目标可能位于墙外、被封闭障碍完全阻断或处于重复绕圈区，请核对目标坐标或先转向可见路径点。"
                if abort_reason
                else f"本轮导航步数上限已达，当前距目标仍有 {final_dist:.2f}m，可再次调用 skill_navigate_to 继续逼近。"
            )
        ),
    }
