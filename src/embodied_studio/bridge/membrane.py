"""MembraneFilter — Bionic sensory dehydration for high-SNR robot observations."""
from __future__ import annotations

from typing import Any


class MembraneFilter:
    """Compress verbose raw robot telemetry into compact, delta-highlighted capsules."""

    def __init__(self) -> None:
        self._last_ee: list[float] | None = None
        self._last_base: dict[str, float] | None = None

    def reset(self) -> None:
        self._last_ee = None
        self._last_base = None

    def dehydrate(self, raw_obs: dict[str, Any]) -> dict[str, Any]:
        ee = raw_obs.get("ee_position_m", [0.0, 0.0, 0.0])
        base = raw_obs.get("base_pose", {})
        tactile = raw_obs.get("tactile", {})
        rf = raw_obs.get("wrist_rangefinder", {})
        lidar = raw_obs.get("onboard_lidar", [])

        ee_delta = None
        if self._last_ee is not None:
            ee_delta = [round(ee[i] - self._last_ee[i], 4) for i in range(3)]
        self._last_ee = list(ee)

        base_delta = None
        if self._last_base is not None and base:
            base_delta = {
                "dx": round(base.get("x", 0.0) - self._last_base.get("x", 0.0), 3),
                "dy": round(base.get("y", 0.0) - self._last_base.get("y", 0.0), 3),
                "dyaw": round(base.get("yaw", 0.0) - self._last_base.get("yaw", 0.0), 3),
            }
        self._last_base = dict(base)

        # Compact multi-sector radar summary (Left / Front / Right clearance)
        def _sector_min(bearings: tuple[int, ...]) -> float | None:
            ds = [
                s["distance_m"]
                for s in lidar
                if s.get("bearing_deg") in bearings
                and s.get("type") in ("obstacle", "wall", "surface")
                and s.get("distance_m") is not None
            ]
            return round(min(ds), 3) if ds else None

        side_left = _sector_min((75, 90, 105))
        min_left = _sector_min((30, 45, 60))
        min_front = _sector_min((-15, 0, 15))
        min_front_wide = _sector_min((-30, -15, 0, 15, 30))
        min_right = _sector_min((-60, -45, -30))
        side_right = _sector_min((-105, -90, -75))

        sensors = raw_obs.get("sensors") or {}
        imu = sensors.get("imu_shock") or {}
        bat = sensors.get("battery") or {}
        thermal = sensors.get("thermal") or {}
        olfactory = sensors.get("olfactory") or {}
        locomotion_mode = str(raw_obs.get("locomotion_mode") or "fixed")
        noise_profile = str(raw_obs.get("noise_profile") or "clean")
        joints = raw_obs.get("joints") or {}
        torso_lift_m = joints["torso_lift"]["pos"] if "torso_lift" in joints else None
        has_manip = "finger_left" in joints or "shoulder_pan" in joints

        anchors = raw_obs.get("visual_anchors_robot_cam") or []
        wrist_anchors = raw_obs.get("visual_anchors_wrist_cam") or []
        def _fmt_anchor(a: dict[str, Any]) -> str:
            xy = a.get("est_world_xy")
            ez = a.get("est_world_z")
            if xy and ez is not None and float(ez) > 0.08:
                xy_tag = f"~xyz=[{xy[0]},{xy[1]},{ez}],"
            elif xy:
                xy_tag = f"~xy=[{xy[0]},{xy[1]}],"
            else:
                xy_tag = ""
            return f"{a['anchor_id']}:{a['label']}@{a['est_depth_m']}m({xy_tag}uv={a['norm_uv'][0]},{a['norm_uv'][1]})"

        anchor_tags = [_fmt_anchor(a) for a in anchors]
        wrist_tags = [_fmt_anchor(a) for a in wrist_anchors]

        summary_bits = [
            f"obs={raw_obs['observation_id']}",
            f"robot={raw_obs['robot_id']}({locomotion_mode})",
        ]
        if noise_profile != "clean":
            summary_bits.append(f"noise={noise_profile}")
        if has_manip:
            summary_bits.append(f"EE=({ee[0]:+.3f},{ee[1]:+.3f},{ee[2]:+.3f})m")
            if torso_lift_m is not None:
                summary_bits.append(f"lift={torso_lift_m:.3f}m")
            summary_bits.append(f"jaw={raw_obs.get('gripper_opening_m')}m")
            summary_bits.append(
                f"tactile(L={tactile.get('left_pad', {}).get('force_N', 0)}N,R={tactile.get('right_pad', {}).get('force_N', 0)}N,held={tactile.get('bilateral_held')})"
            )
            summary_bits.append(f"down_ray={rf.get('distance_m')}m({rf.get('surface_type')}:{rf.get('hit_geom')})")
        else:
            summary_bits.append(
                f"base=({base.get('x', 0):+.3f},{base.get('y', 0):+.3f},{base.get('z', 0):+.3f},r={base.get('roll', 0):+.2f},p={base.get('pitch', 0):+.2f},yaw={base.get('yaw', 0):+.2f})"
            )
        if min_front is not None or min_left is not None or min_right is not None:
            summary_bits.append(f"lidar(SL={side_left}m,L={min_left}m,F={min_front}m,R={min_right}m,SR={side_right}m)")
        if bat:
            summary_bits.append(f"bat={bat.get('percent', 100)}%")
        if imu.get("shock_detected"):
            summary_bits.append(f"IMU_SHOCK={imu.get('peak_g')}g(hits={imu.get('chassis_hit_count', 0)})")
        if tactile.get("chassis_contacts"):
            summary_bits.append(f"CHASSIS_HIT={tactile['chassis_contacts']}({tactile.get('chassis_impact_N', 0)}N)")
        elif tactile.get("obstacle_contacts"):
            summary_bits.append(f"OBSTACLE_HIT={tactile['obstacle_contacts']}")
        if thermal.get("overheat_alert"):
            summary_bits.append(f"TEMP_ALERT={thermal.get('probe_c')}C")
        if olfactory.get("gas_alert"):
            summary_bits.append(f"GAS_ALERT={olfactory.get('detected_odors')}")
        if anchor_tags:
            summary_bits.append("anchors=[" + ", ".join(anchor_tags) + "]")
        if wrist_tags:
            summary_bits.append("wrist_anchors=[" + ", ".join(wrist_tags) + "]")

        return {
            "observation_id": raw_obs["observation_id"],
            "robot_id": raw_obs["robot_id"],
            "scene_id": raw_obs["scene_id"],
            "noise_profile": noise_profile,
            "locomotion_mode": locomotion_mode,
            "sensor_mode": raw_obs.get("sensor_mode", "egocentric_blackbox"),
            "stable": raw_obs.get("stable", True),
            "capsule": " | ".join(summary_bits),
            "ee_position_m": ee,
            "ee_delta_m": ee_delta,
            "torso_lift_m": torso_lift_m,
            "base_pose": base,
            "base_delta": base_delta,
            "gripper_opening_m": raw_obs.get("gripper_opening_m"),
            "tactile_brief": {
                "left_N": tactile.get("left_pad", {}).get("force_N", 0.0),
                "right_N": tactile.get("right_pad", {}).get("force_N", 0.0),
                "bilateral_held": tactile.get("bilateral_held"),
                "obstacle_contacts": tactile.get("obstacle_contacts", []),
                "chassis_contacts": tactile.get("chassis_contacts", []),
                "chassis_impact_N": tactile.get("chassis_impact_N", 0.0),
            },
            "sensors_brief": {
                "battery_pct": bat.get("percent"),
                "power_draw_w": bat.get("power_draw_w"),
                "shock_detected": imu.get("shock_detected", False),
                "shock_g": imu.get("peak_g", 0.0),
                "chassis_hit_count": imu.get("chassis_hit_count", 0),
                "temp_c": thermal.get("probe_c"),
                "voc_ppm": olfactory.get("voc_ppm"),
            },
            "wrist_rangefinder": rf,
            "front_clearance_m": min_front,
            "lidar_clearance": {
                "side_left_m": side_left,
                "left_m": min_left,
                "front_m": min_front,
                "front_wide_m": min_front_wide,
                "right_m": min_right,
                "side_right_m": side_right,
            },
            "visual_anchors": anchors,
            "visual_anchors_wrist": wrist_anchors,
        }


IMAGE_EVICT_MARK = "[Tedcub 历史帧瘦身]"


def _is_image_part(part: Any) -> bool:
    if not isinstance(part, dict):
        return False
    ptype = part.get("type")
    if ptype in ("image", "image_url", "input_image"):
        return True
    if "inline_data" in part and isinstance(part["inline_data"], dict):
        mime = str(part["inline_data"].get("mime_type") or "")
        if mime.startswith("image/"):
            return True
    return False


def _extract_capsule_summary(text: str, tool_name: str = "") -> str | None:
    import json as _json

    s = text.strip()
    if not s.startswith("{"):
        return None
    try:
        parsed = _json.loads(s)
    except Exception:
        return None
    if not isinstance(parsed, dict):
        return None
    obs = parsed.get("observation") if isinstance(parsed.get("observation"), dict) else parsed
    capsule = str(obs.get("capsule") or "").strip()
    obs_id = str(obs.get("observation_id") or "").strip()
    cams = parsed.get("cameras") if isinstance(parsed.get("cameras"), dict) else None
    cam_bits: list[str] = []
    if cams:
        for k, v in cams.items():
            if isinstance(v, dict):
                kb = f"{round(int(v['image_bytes']) / 1024)}KB" if isinstance(v.get("image_bytes"), (int, float)) else ""
                cam_bits.append(f"{k}({kb})" if kb else str(k))
    elif isinstance(parsed.get("camera"), str):
        cam_bits.append(str(parsed["camera"]))
    if not capsule and not obs_id and not cam_bits:
        return None
    head = capsule or f"obs={obs_id or 'unknown'}"
    cam_part = f" | frames_evicted=[{', '.join(cam_bits)}]" if cam_bits else ""
    return f"{IMAGE_EVICT_MARK} {tool_name or 'observe'} 历史视觉帧已折叠为 Membrane 胶囊：{head}{cam_part}"


def evict_stale_image_frames(
    messages: list[dict[str, Any]],
    *,
    keep_recent_frames: int = 2,
    fold_stale_observe_payloads: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Collapse older camera images / verbose robot_observe JSON payloads into MembraneFilter capsules.

    Keeps the latest `keep_recent_frames` (clamped to 1..4) visual messages intact, never mutates
    the caller's list in place, and stays monotonic/idempotent for KV / Context Caching stability.
    """
    keep_n = max(1, min(4, int(keep_recent_frames)))
    stats = {
        "evicted_images": 0,
        "evicted_observe_payloads": 0,
        "kept_frames": 0,
        "saved_chars": 0,
    }
    if not messages:
        return [], stats

    def _msg_has_image(msg: dict[str, Any]) -> bool:
        content = msg.get("content")
        return isinstance(content, list) and any(_is_image_part(p) for p in content)

    def _msg_text(msg: dict[str, Any]) -> str:
        content = msg.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            return "\n".join(
                str(p.get("text") or "")
                for p in content
                if isinstance(p, dict) and p.get("type") == "text" and p.get("text")
            )
        return ""

    def _msg_is_foldable_obs(msg: dict[str, Any]) -> bool:
        if not fold_stale_observe_payloads:
            return False
        role = str(msg.get("role") or "")
        if role not in ("tool", "toolResult"):
            return False
        txt = _msg_text(msg)
        if not txt or IMAGE_EVICT_MARK in txt:
            return False
        name = str(msg.get("name") or msg.get("toolName") or "")
        if name in ("tedcub_robot_observe", "robot_observe", "robot_camera") and len(txt) >= 360:
            return True
        return len(txt) >= 520 and '"observation"' in txt and '"capsule"' in txt

    frame_indices = [
        i for i, m in enumerate(messages) if _msg_has_image(m) or _msg_is_foldable_obs(m)
    ]
    if len(frame_indices) <= keep_n:
        stats["kept_frames"] = len(frame_indices)
        return list(messages), stats

    stats["kept_frames"] = keep_n
    evict_set = set(frame_indices[:-keep_n])
    out = list(messages)

    import json as _json

    for idx in evict_set:
        msg = out[idx]
        before_len = len(_json.dumps(msg.get("content", ""), ensure_ascii=False))
        tool_name = str(msg.get("name") or msg.get("toolName") or "")
        if _msg_has_image(msg):
            parts = msg.get("content") or []
            img_cnt = sum(1 for p in parts if _is_image_part(p))
            raw_text = _msg_text(msg).strip()
            capsule_line = _extract_capsule_summary(raw_text, tool_name) or (
                f"{IMAGE_EVICT_MARK} 已折叠 {img_cnt} 帧较早相机原图（仅保留最近 {keep_n} 帧原图）"
                + (f"；附带摘要：{' '.join(raw_text.split())[:220]}" if raw_text else "")
            )
            new_msg = dict(msg)
            new_msg["content"] = [{"type": "text", "text": capsule_line}]
            out[idx] = new_msg
            stats["evicted_images"] += img_cnt
            after_len = len(_json.dumps(new_msg["content"], ensure_ascii=False))
            stats["saved_chars"] += max(0, before_len - after_len)
        elif _msg_is_foldable_obs(msg):
            raw_text = _msg_text(msg)
            capsule_line = _extract_capsule_summary(raw_text, tool_name) or (
                f"{IMAGE_EVICT_MARK} {tool_name or 'observe'} 较早观测载荷（{len(raw_text)} 字符）已折叠为胶囊。"
            )
            new_msg = dict(msg)
            new_msg["content"] = capsule_line if isinstance(msg.get("content"), str) else [{"type": "text", "text": capsule_line}]
            out[idx] = new_msg
            stats["evicted_observe_payloads"] += 1
            after_len = len(_json.dumps(new_msg["content"], ensure_ascii=False))
            stats["saved_chars"] += max(0, before_len - after_len)

    return out, stats
