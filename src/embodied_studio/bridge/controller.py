"""HostController — Hardware-neutral safety gateway, lockstep, fault attribution & SOP hooks."""
from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Any

from ..physics.sim import PhysicsSim
from ..physics.verifier import evaluate_grasp_lift, evaluate_navigation_goal, evaluate_zone_placement
from ..sop_memory.kernel import SopMemoryKernel, TrailPoisonRejectedError
from .cerebellum import (
    skill_approach_and_grasp,
    skill_drive_heading,
    skill_navigate_to,
    skill_safe_transfer,
    skill_scan_workspace,
)
from .membrane import MembraneFilter
from .protocol import PhysicalControlLease, make_fault


class HostController:
    """Generic Robot Host Controller (Sim-to-Real boundary).

    Enforces:
    - observation_id causal lockstep
    - workspace & obstacle safety guardrails
    - Two-Part Fault Attribution (bridge vs simulation)
    - 5x consecutive same-error circuit breaker + action budget
    - Physical exclusive write lease (multi-session safety)
    - Bionic MembraneFilter sensory dehydration
    - Cerebellum deterministic skills + independent verifier
    - Isolated SOP.md memory + trails.log backprop
    """

    def __init__(
        self,
        sim: PhysicsSim,
        sop_kernel: SopMemoryKernel,
        *,
        max_actions: int = 80,
        on_frame: Any = None,
        log_file: Path | None = None,
    ) -> None:
        self.sim = sim
        self.sop = sop_kernel
        self.max_actions = int(max_actions)
        self.on_frame = on_frame
        self.log_file = Path(log_file) if log_file is not None else None
        self.membrane = MembraneFilter()
        self.lease = PhysicalControlLease(ttl_s=45.0)

        self.actions_used = 0
        self.stopped = False
        self.stop_reason: str | None = None
        self.andon_state: dict[str, Any] | None = None
        self._recent_error_code: str | None = None
        self._same_error_streak = 0
        self._event_log: list[dict[str, Any]] = []
        self._event_seq = 0
        self._last_verify_result: dict[str, Any] | None = None
        self._last_visual_anchors: list[dict[str, Any]] = []
        self._last_tool_ok: bool | None = None
        self._last_tool_name: str | None = None
        self._recent_collision: bool = False
        self._recent_drop: bool = False

    def switch_environment(
        self,
        robot_id: str,
        scene_id: str | None = None,
        seed: int = 0,
        noise_profile: str = "clean",
    ) -> dict[str, Any]:
        old = self.sim
        self.sim = PhysicsSim(
            robot_id=robot_id,
            scene_id=scene_id,
            seed=seed,
            noise_profile=noise_profile,
        )
        old._close_renderer()
        self._reset_controller_counters()
        return self.capabilities()

    def _reset_controller_counters(self) -> None:
        self.actions_used = 0
        self.stopped = False
        self.stop_reason = None
        self.andon_state = None
        self._recent_error_code = None
        self._same_error_streak = 0
        self.membrane.reset()
        self.lease.force_release()
        self._last_visual_anchors = []
        self._last_verify_result = None
        self._last_tool_ok = None
        self._last_tool_name = None
        self._recent_collision = False
        self._recent_drop = False

    def _record_error(self, fault: dict[str, Any]) -> dict[str, Any]:
        code = str(fault.get("error") or "unknown")
        if code == self._recent_error_code:
            self._same_error_streak += 1
        else:
            self._recent_error_code = code
            self._same_error_streak = 1

        if fault.get("error_domain") == "simulation":
            self.stopped = True
            self.stop_reason = f"simulation:{code}"
            self.andon_state = {
                "active": True,
                "reason": fault["message"],
                "code": code,
                "domain": "simulation",
                "options": [
                    {"id": "reset_scene", "label": "重置物理场景并继续"},
                    {"id": "reset_robot", "label": "仅复位机器人姿态"},
                    {"id": "manual_takeover", "label": "保持暂停，交由我接管"},
                ],
            }
        elif self._same_error_streak >= 5:
            self.stopped = True
            self.stop_reason = f"circuit_breaker:{code}"
            self.andon_state = {
                "active": True,
                "reason": f"连续 5 次触发同类错误 ({code})，触发防死循环熔断安灯停线。",
                "code": "same_error_breaker",
                "domain": "bridge",
                "options": [
                    {"id": "clear_andon", "label": "解除停线，让我换种策略继续"},
                    {"id": "reset_robot", "label": "复位机械臂到安全待机位"},
                    {"id": "reset_scene", "label": "重置整个物理场景"},
                ],
            }
            fault["circuit_breaker_tripped"] = True
            fault["requires_andon_halt"] = True
        return fault

    def _clear_error_streak(self) -> None:
        self._recent_error_code = None
        self._same_error_streak = 0

    def _check_write_guards(self, observation_id: str | None, owner_id: str = "studio") -> dict[str, Any] | None:
        if self.sim.unstable:
            return self._record_error(
                make_fault(
                    "unstable_simulation",
                    "simulation",
                    f"底层 MuJoCo 物理发散 ({self.sim.unstable_reason})",
                    "仿真求解器数值失稳或速度越界，非上位机指令格式错误。",
                    "立即停止动作，通过安灯停线确认卡执行【重置场景】。",
                )
            )
        if self.stopped:
            return make_fault(
                "stopped",
                "bridge",
                f"上位机处于停机锁存状态 ({self.stop_reason or 'manual_stop'})",
                "必须先解除停机或执行 robot_reset 才能下发新动作。",
                "调用 robot_reset 复位机体，或等待用户在安灯确认卡中选择恢复方式。",
            )
        lease_res = self.lease.acquire(owner_id)
        if not lease_res["ok"]:
            return make_fault(
                "lease_busy",
                "bridge",
                f"物理控制租约正由 {lease_res['holder_id']} 持有",
                "同一时间仅允许一个会话对机器人执行写动作。",
                f"等待约 {lease_res['remaining_s']} 秒或释放前序会话锁。",
            )
        if self.actions_used >= self.max_actions:
            self.stopped = True
            self.stop_reason = "action_budget"
            self.andon_state = {
                "active": True,
                "reason": f"本轮已达动作预算上限 ({self.max_actions} 步)，触发保护停线。",
                "code": "action_budget",
                "domain": "bridge",
                "options": [
                    {"id": "clear_andon", "label": "重置预算并继续"},
                    {"id": "reset_scene", "label": "重置场景重新开始"},
                ],
            }
            return make_fault(
                "action_budget",
                "bridge",
                f"已达到单轮最大动作预算 ({self.max_actions})",
                "防止无效探索耗尽资源。",
                "建议使用小脑宏技能（skill_*）压缩步数，或在确认卡重置预算。",
            )
        if not observation_id or str(observation_id) != self.sim.observation_id:
            return self._record_error(
                make_fault(
                    "stale_observation",
                    "bridge",
                    f"observation_id 过期（传入={observation_id}，当前={self.sim.observation_id}）",
                    "上位机执行时序因果锁步，拒绝基于过期感知执行物理动作。",
                    "请先调用 robot_observe 刷新最新状态与 observation_id。",
                    {"current_observation_id": self.sim.observation_id},
                )
            )
        return None

    def _check_segment_obstacle(self, p0: list[float], p1: list[float]) -> str | None:
        """Conservative swept AABB check against fixed scene obstacles (allows reaching tabletop surfaces)."""
        pad = 0.055
        surfaces = list((self.sim.meta.get("surfaces") or {}).values())
        for obs in self.sim.meta.get("obstacles", []):
            ox, oy, oz = obs["pos"]
            hx, hy, hz = obs["half_size"]
            top_z = oz + hz
            is_support_surface = any(
                abs(float(s.get("z", -99.0)) - top_z) <= 0.025
                and float(s.get("x_range", [0, 0])[0]) - 0.05 <= ox <= float(s.get("x_range", [0, 0])[1]) + 0.05
                and float(s.get("y_range", [0, 0])[0]) - 0.05 <= oy <= float(s.get("y_range", [0, 0])[1]) + 0.05
                for s in surfaces
                if float(s.get("z", 0.0)) > 0.15
            )
            z_pad_top = -0.004 if is_support_surface else 0.06
            xy_pad = 0.02 if is_support_surface else pad
            lo = [ox - hx - xy_pad, oy - hy - xy_pad, oz - hz - 0.02]
            hi = [ox + hx + xy_pad, oy + hy + xy_pad, top_z + z_pad_top]
            for i in range(11):
                t = i / 10.0
                px = p0[0] + t * (p1[0] - p0[0])
                py = p0[1] + t * (p1[1] - p0[1])
                pz = p0[2] + t * (p1[2] - p0[2])
                if lo[0] <= px <= hi[0] and lo[1] <= py <= hi[1] and lo[2] <= pz <= hi[2]:
                    return str(obs["ref"])
        return None

    def _compact_skill_hints(self) -> str:
        """Hardware-derived compact tool contract (zero scene/strategy spoilers, mitigates lazy MCP schema blindness)."""
        mode = str(self.sim.spec.get("locomotion_mode", "fixed"))
        has_arm = bool(self.sim.spec.get("has_manipulator", True))
        parts: list[str] = []
        if mode != "fixed":
            parts.append("skill_navigate_to(target_x,target_y,stop_distance_m?)")
            parts.append("skill_drive_heading(distance_m,turn_deg)")
        if has_arm:
            parts.append("skill_approach_and_grasp(x,y,grasp_z?)")
            parts.append("skill_safe_transfer(target_x,target_y,release_z?,release?)")
            parts.append("robot_move_to(x,y,z)")
            parts.append("robot_gripper(open)")
        parts.append("robot_check(check,target_ref?,zone_ref?)")
        parts.append("skill_verify_task(mode,target_ref?,zone_ref?)")
        return "actuation requires observation_id + numeric coords: " + " | ".join(parts)

    def capabilities(self) -> dict[str, Any]:
        """Hardware-neutral capability manifest (BLACK-BOX: never leaks ground-truth world coordinates)."""
        compact_tools = []
        for t in self.tool_schemas():
            params = t.get("parameters", {})
            props = list((params.get("properties") or {}).keys())
            req = list(params.get("required") or [])
            compact_tools.append({
                "name": t["name"],
                "required": req,
                "optional": [p for p in props if p not in req],
                "summary": t["description"],
            })
        return {
            "ok": True,
            "framework_version": "0.6.0-robotics",
            "perception_mode": "egocentric_blackbox",
            "robot": self.sim.spec,
            "sensors": self.sim.sensors.enabled_sensors,
            "noise_profile": self.sim.noise_profile,
            "scene": {
                "id": self.sim.scene_id,
                "title": self.sim.scene_spec["title"],
                "description": self.sim.scene_spec["description"],
                "seed": self.sim.seed,
                "zone_refs": [z["ref"] for z in self.sim.meta.get("zones", [])],
                "note": "外部世界对控制器保持盲盒隔离：请通过机载相机、视觉锚点、240° LiDAR、腕部测距、触觉与震动传感器感知环境。",
            },
            "observation_id": self.sim.observation_id,
            "lease": self.lease.status(),
            "tools": [t["name"] for t in compact_tools],
            "tool_contracts": compact_tools,
        }

    def _attach_proprioception(self, res: dict[str, Any]) -> dict[str, Any]:
        """Attach universal post-action proprioceptive feedback (hand force, held object, drop/impact events)."""
        raw = self.sim.observe(include_ground_truth=False)
        dehydrated = self.membrane.dehydrate(raw)
        tac = raw["tactile"]
        bat = raw["sensors"]["battery"]
        win = self.sim.sensors.consume_window_events()

        events: list[str] = []
        if res.get("payload_dropped"):
            events.append(f"payload_dropped:{res.get('dropped_object') or 'unknown'}")
        for d in win["new_object_drops"]:
            ev_s = f"object_drop_impact:{d['object_ref']}({d['impact_g']}g@{d['sim_time_s']}s)"
            if ev_s not in events:
                events.append(ev_s)
        for imp in win["new_impacts"]:
            ev_s = f"impact:{imp['part']}->{imp['target']}({imp['force_N']}N,{imp['shock_g']}g)"
            if ev_s not in events:
                events.append(ev_s)
        if bat.get("low_battery"):
            events.append(f"low_battery:{bat.get('percent')}%")
        if raw["sensors"]["thermal"].get("overheat_alert"):
            events.append(f"overheat:{raw['sensors']['thermal'].get('motor_c')}C")
        if raw["sensors"]["olfactory"].get("gas_alert"):
            events.append(f"gas_alert:{raw['sensors']['olfactory'].get('voc_ppm')}ppm")

        enriched = dict(res)
        enriched["observation_id"] = self.sim.observation_id
        enriched["sim_time_s"] = round(float(self.sim.data.time), 3)
        enriched["proprioception"] = {
            "held_object": tac.get("bilateral_held"),
            "gripper_opening_m": raw["gripper_opening_m"],
            "tactile_force_N": {
                "left": tac["left_pad"]["force_N"],
                "right": tac["right_pad"]["force_N"],
            },
            "base_pose": raw["base_pose"],
            "ee_position_m": raw["ee_position_m"],
            "battery_pct": bat["percent"],
            "events": events,
        }
        enriched.setdefault("capsule", dehydrated["capsule"])
        return enriched

    @staticmethod
    def _sanitize_verify_for_agent(ver: dict[str, Any]) -> dict[str, Any]:
        """Anti-cheat blind-box filter: strip ground-truth world coordinates from verifier output returned to AI."""
        sanitized = {k: v for k, v in ver.items() if k not in ("object_pos", "zone_center")}
        if not sanitized.get("passed"):
            sanitized["blindbox_note"] = (
                "独立物理裁判仅用于验收任务是否达标，不提供物体/目标区真值坐标；"
                "如需定位或重抓物体，请调用 robot_observe 结合机载相机与视觉锚点。"
            )
        return sanitized

    def _run_self_check(
        self,
        check: str = "all",
        target_ref: str = "red_block",
        zone_ref: str | None = None,
    ) -> dict[str, Any]:
        """In-flight key-checkpoint self-check (grasp / clearance / task / all)."""
        mode = str(check or "all").strip().lower()
        raw = self.sim.observe(include_ground_truth=False)
        tac = raw["tactile"]
        rf = raw["wrist_rangefinder"]
        bat = raw["sensors"]["battery"]
        has_arm = bool(self.sim.spec.get("has_manipulator", True))
        out: dict[str, Any] = {
            "ok": True,
            "check": mode,
            "observation_id": self.sim.observation_id,
            "sim_time_s": round(float(self.sim.data.time), 3),
            "noise_profile": self.sim.noise_profile,
        }

        if mode in ("grasp", "all"):
            if has_arm:
                gv = evaluate_grasp_lift(self.sim, min_lift_z=0.05)
                out["grasp_check"] = {
                    "holding_verified": bool(gv["verified_grasp"]),
                    "held_object": tac.get("bilateral_held"),
                    "held_refs": gv["held_refs"],
                    "left_force_N": gv["left_force_N"],
                    "right_force_N": gv["right_force_N"],
                    "ee_z_m": raw["ee_position_m"][2],
                    "wrist_rangefinder": rf,
                    "recent_object_drops": raw["sensors"]["imu_shock"].get("recent_object_drops", []),
                }
                if mode == "grasp":
                    out["passed"] = bool(gv["verified_grasp"])
                    out["message"] = (
                        f"持物自检通过：双指稳固夹持 {gv['held_refs']} (L={gv['left_force_N']}N, R={gv['right_force_N']}N)。"
                        if gv["verified_grasp"]
                        else f"持物自检告警：当前未检测到有效双指夹持 (held={tac.get('bilateral_held')}, L={gv['left_force_N']}N, R={gv['right_force_N']}N)。"
                    )
            else:
                out["grasp_check"] = {
                    "holding_verified": False,
                    "held_object": None,
                    "held_refs": [],
                    "left_force_N": 0.0,
                    "right_force_N": 0.0,
                    "note": "armless_morphology",
                }
                if mode == "grasp":
                    out["passed"] = False
                    out["message"] = "当前机体为无臂形态（如仿生四足狗），不支持夹爪持物自检，请使用 clearance 或 task 检查。"

        if mode in ("clearance", "all"):
            lidar = raw.get("onboard_lidar", [])
            def _min_b(bearings: tuple[int, ...]) -> float:
                vals = [float(s["distance_m"]) for s in lidar if s.get("bearing_deg") in bearings and s.get("type") in ("obstacle", "wall", "surface") and s.get("distance_m") is not None]
                return round(min(vals), 3) if vals else 4.0
            clearances = {
                "side_left_m": _min_b((75, 90, 105, 120)),
                "left_m": _min_b((30, 45, 60)),
                "front_wide_m": _min_b((-30, -15, 0, 15, 30)),
                "front_m": _min_b((-15, 0, 15)),
                "right_m": _min_b((-60, -45, -30)),
                "side_right_m": _min_b((-120, -105, -90, -75)),
            }
            safe_front = clearances["front_m"] >= 0.36 and clearances["front_wide_m"] >= 0.30 and not tac.get("chassis_contacts")
            out["clearance_check"] = {
                "safe_to_advance": safe_front,
                "lidar_clearance": clearances,
                "chassis_contacts": tac.get("chassis_contacts", []),
                "arm_obstacle_contacts": tac.get("arm_obstacle_contacts", []),
                "base_pose": raw["base_pose"],
                "battery_pct": bat["percent"],
                "low_battery": bat["low_battery"],
                "overheat_alert": raw["sensors"]["thermal"]["overheat_alert"],
            }
            if mode == "clearance":
                out["passed"] = safe_front
                out["message"] = (
                    f"净空自检通过：前={clearances['front_m']}m(宽={clearances['front_wide_m']}m) / 左={clearances['left_m']}m / 右={clearances['right_m']}m，电量 {bat['percent']}%。"
                    if safe_front
                    else f"净空自检告警：前方净空仅 {clearances['front_m']}m(宽={clearances['front_wide_m']}m) 或存在车体接触 ({tac.get('chassis_contacts')})，建议先转向绕行。"
                )

        if mode == "task":
            ver = evaluate_zone_placement(self.sim, target_ref=target_ref, zone_ref=zone_ref)
            self._last_verify_result = {"ok": True, **ver}
            out.update(self._sanitize_verify_for_agent(ver))
            return out

        if mode == "all":
            front_m = out["clearance_check"]["lidar_clearance"]["front_m"]
            if has_arm:
                held = out["grasp_check"]["held_object"]
                out["message"] = (
                    f"综合自检：持物={held or '空手'} (L={out['grasp_check']['left_force_N']}N, R={out['grasp_check']['right_force_N']}N) | "
                    f"前净空={front_m}m | 电量={bat['percent']}%"
                )
            else:
                bp = raw["base_pose"]
                out["message"] = (
                    f"综合自检（无臂移动机体）：位姿=({bp.get('x', 0.0):.2f},{bp.get('y', 0.0):.2f},z={bp.get('z', 0.0):.2f}m) | "
                    f"前净空={front_m}m | 电量={bat['percent']}%"
                )
        return out

    def _append_run_log(
        self,
        *,
        tool: str,
        owner_id: str,
        args: dict[str, Any],
        result: dict[str, Any],
        duration_ms: float,
    ) -> None:
        self._event_seq += 1
        ok = bool(result.get("ok", True)) and result.get("passed") is not False
        summary = (
            str(result.get("message") or result.get("reason") or result.get("capsule") or "")[:220]
        )
        # Compact args copy
        compact_args: dict[str, Any] = {}
        for k, v in args.items():
            if isinstance(v, (int, float, bool, str)) or v is None:
                compact_args[k] = v
            else:
                compact_args[k] = str(v)[:80]
        entry = {
            "id": self._event_seq,
            "ts": round(time.time(), 3),
            "sim_time_s": round(float(self.sim.data.time), 3),
            "robot_id": self.sim.robot_id,
            "scene_id": self.sim.scene_id,
            "tool": tool,
            "owner_id": owner_id,
            "args": compact_args,
            "ok": ok,
            "duration_ms": round(duration_ms, 1),
            "observation_id": result.get("observation_id") or self.sim.observation_id,
            "error": result.get("error"),
            "error_domain": result.get("error_domain"),
            "fault_layer": result.get("fault_layer"),
            "fault_layer_label": result.get("fault_layer_label"),
            "summary": summary,
        }
        self._event_log.append(entry)
        if len(self._event_log) > 200:
            self._event_log = self._event_log[-200:]
        if self.log_file is not None:
            try:
                self.log_file.parent.mkdir(parents=True, exist_ok=True)
                with self.log_file.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
            except OSError:
                pass

    def get_run_logs(self, limit: int = 80) -> dict[str, Any]:
        logs = self._event_log[-max(1, min(200, int(limit))):]
        by_layer = {
            "control_software": 0,
            "edge_runtime": 0,
            "robot_hardware": 0,
            "world_scene": 0,
        }
        err_count = 0
        for row in self._event_log:
            if not row.get("ok"):
                err_count += 1
                fl = row.get("fault_layer")
                if fl in by_layer:
                    by_layer[fl] += 1
        return {
            "total_calls": len(self._event_log),
            "error_calls": err_count,
            "fault_by_layer": by_layer,
            "last_verify": self._last_verify_result,
            "logs": list(reversed(logs)),
        }

    def clear_run_logs(self) -> None:
        self._event_log.clear()
        self._last_verify_result = None

    def tool_schemas(self) -> list[dict[str, Any]]:
        """Single source of truth for MCP, CLI, and direct API/Ollama tool calling."""
        return [
            {
                "name": "robot_capabilities",
                "description": "查询当前机器人的真实机械结构、自由度、关节软限位、工作空间与可用场景信息。",
                "parameters": {"type": "object", "properties": {}},
            },
            {
                "name": "robot_observe",
                "description": "获取经细胞膜脱水的高信噪比本体感知（末端位姿、触觉力、腕部测距、雷达、视觉锚点与最新 observation_id）。",
                "parameters": {"type": "object", "properties": {"verbose": {"type": "boolean", "default": False}}},
            },
            {
                "name": "robot_camera",
                "description": "拍摄机器人机载第一视角(robot)、腕部抓手视角(wrist)或第三视角(overview)画面，默认叠加视觉空间锚点编号。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "camera": {"type": "string", "enum": ["robot", "wrist", "overview"], "default": "robot"},
                        "annotate": {"type": "boolean", "default": True},
                    },
                },
            },
            {
                "name": "robot_move_to",
                "description": "通过真实关节阻尼最小二乘逆运动学(IK)移动末端夹爪至世界坐标 (x,y,z)，受障碍安全门禁保护。",
                "parameters": {
                    "type": "object",
                    "required": ["x", "y", "z", "observation_id"],
                    "properties": {
                        "x": {"type": "number"},
                        "y": {"type": "number"},
                        "z": {"type": "number"},
                        "observation_id": {"type": "string"},
                        "duration_s": {"type": "number", "default": 0.75},
                    },
                },
            },
            {
                "name": "robot_gripper",
                "description": "控制双指摩擦夹爪张开(open=true)或闭合抓取(open=false)。",
                "parameters": {
                    "type": "object",
                    "required": ["open", "observation_id"],
                    "properties": {
                        "open": {"type": "boolean"},
                        "observation_id": {"type": "string"},
                    },
                },
            },
            {
                "name": "robot_motor_command",
                "description": "直接控制指定物理关节角度/位置（单位：弧度或米），受关节软限位保护。",
                "parameters": {
                    "type": "object",
                    "required": ["targets", "observation_id"],
                    "properties": {
                        "targets": {"type": "object"},
                        "duration_s": {"type": "number", "default": 0.7},
                        "observation_id": {"type": "string"},
                    },
                },
            },
            {
                "name": "robot_drive_wheels",
                "description": "（仅移动操作车）以真实轮地摩擦驱动左右差速轮，输入线速度(m/s)、角速度(rad/s)和持续时间(s)。",
                "parameters": {
                    "type": "object",
                    "required": ["linear_m_s", "angular_rad_s", "observation_id"],
                    "properties": {
                        "linear_m_s": {"type": "number"},
                        "angular_rad_s": {"type": "number"},
                        "duration_s": {"type": "number", "default": 0.8},
                        "observation_id": {"type": "string"},
                    },
                },
            },
            {
                "name": "skill_scan_workspace",
                "description": "[小脑技能] 在指定 (center_x, center_y) 周围用腕部向下测距仪网格扫描，精确定位可抓取物体中心与高度。",
                "parameters": {
                    "type": "object",
                    "required": ["center_x", "center_y", "observation_id"],
                    "properties": {
                        "center_x": {"type": "number"},
                        "center_y": {"type": "number"},
                        "radius_m": {"type": "number", "default": 0.08},
                        "grid_n": {"type": "integer", "default": 3},
                        "observation_id": {"type": "string"},
                    },
                },
            },
            {
                "name": "skill_approach_and_grasp",
                "description": "[小脑技能] 一站式闭环抓取：张爪→安全悬停→缓降→摩擦闭合→抬升并由独立裁判物理验货。",
                "parameters": {
                    "type": "object",
                    "required": ["x", "y", "observation_id"],
                    "properties": {
                        "x": {"type": "number"},
                        "y": {"type": "number"},
                        "grasp_z": {"type": "number", "default": 0.030},
                        "observation_id": {"type": "string"},
                    },
                },
            },
            {
                "name": "skill_safe_transfer",
                "description": "[小脑技能] 门字形高空越障转移并释放：抬升安全高度→高空横移→缓降→松爪→撤离。",
                "parameters": {
                    "type": "object",
                    "required": ["target_x", "target_y", "observation_id"],
                    "properties": {
                        "target_x": {"type": "number"},
                        "target_y": {"type": "number"},
                        "release_z": {"type": "number", "default": 0.055},
                        "release": {"type": "boolean", "default": True},
                        "observation_id": {"type": "string"},
                    },
                },
            },
            {
                "name": "skill_drive_heading",
                "description": "[小脑技能] （仅移动车）安全驾驶：先收臂防拖地→原地转向(turn_deg)→分段前向雷达与震动撞障急停直行(distance_m)。",
                "parameters": {
                    "type": "object",
                    "required": ["observation_id"],
                    "properties": {
                        "distance_m": {"type": "number", "default": 0.0},
                        "turn_deg": {"type": "number", "default": 0.0},
                        "observation_id": {"type": "string"},
                    },
                },
            },
            {
                "name": "skill_navigate_to",
                "description": "[小脑技能] （仅移动机体：差速车/四轮升降车/仿生四足狗）纯机载感知闭环绕障导航：结合里程计、240° LiDAR与撞击震动自动绕开障碍并停在目标作业位。",
                "parameters": {
                    "type": "object",
                    "required": ["target_x", "target_y", "observation_id"],
                    "properties": {
                        "target_x": {"type": "number"},
                        "target_y": {"type": "number"},
                        "stop_distance_m": {"type": "number", "default": 0.36},
                        "max_segments": {"type": "integer", "default": 24},
                        "observation_id": {"type": "string"},
                    },
                },
            },
            {
                "name": "robot_check",
                "description": "[过程自检] 在关键节点按需自检持物稳固度(grasp)、净空与安全状态(clearance)、终局验收(task)或综合自检(all)，支持多目标区 zone_ref。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "check": {"type": "string", "enum": ["grasp", "clearance", "task", "all"], "default": "all"},
                        "target_ref": {"type": "string", "default": "red_block"},
                        "zone_ref": {"type": "string"},
                    },
                },
            },
            {
                "name": "skill_verify_task",
                "description": "[独立物理裁判] 独立核查抓取离桌状态(grasp)、目标物块在指定高度/投放区落位(zone)或移动机体抵达目标区(navigation)。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "mode": {"type": "string", "enum": ["grasp", "zone", "navigation"], "default": "zone"},
                        "target_ref": {"type": "string", "default": "red_block"},
                        "zone_ref": {"type": "string"},
                    },
                },
            },
            {
                "name": "sop_record_trail",
                "description": "将本次实盘验证出的避坑经验、红线或成功配方写入本仓独立 sop/trails.log，供后续会话自动复用。",
                "parameters": {
                    "type": "object",
                    "required": ["symbol", "note"],
                    "properties": {
                        "symbol": {"type": "string", "enum": ["+", "-", "x", "~", "!"]},
                        "note": {"type": "string"},
                    },
                },
            },
            {
                "name": "robot_reset",
                "description": "机体姿态平滑复位并解除停机锁存（场景外部物体保持原位不动）。",
                "parameters": {"type": "object", "properties": {}},
            },
            {
                "name": "robot_stop",
                "description": "紧急停机锁存上位机。",
                "parameters": {"type": "object", "properties": {"reason": {"type": "string", "default": "agent_stop"}}},
            },
        ]

    def call_tool(
        self,
        name: str,
        args: dict[str, Any] | None = None,
        *,
        owner_id: str = "studio",
        camera_out_dir: Path | None = None,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        raw_args = dict(args or {})
        # Compatibility guard: unwrap accidentally nested `args` dict/JSON-string
        # (common LLM tool-call wrapping mistake; top-level keys take precedence)
        nested_args = raw_args.get("args")
        if isinstance(nested_args, str) and nested_args.strip().startswith("{"):
            try:
                import json as _json
                parsed_nested = _json.loads(nested_args)
                if isinstance(parsed_nested, dict):
                    nested_args = parsed_nested
            except Exception:
                nested_args = None
        if isinstance(nested_args, dict):
            raw_args.pop("args", None)
            for k, v in nested_args.items():
                if k not in raw_args:
                    raw_args[k] = v
        # Compatibility guard: normalize legacy aliases & unified numeric coordinate names
        # (Strictly numeric aliases only; NEVER resolve semantic target_ref to ground truth)
        if "observation_id" not in raw_args and "expected_observation_id" in raw_args:
            raw_args["observation_id"] = raw_args.pop("expected_observation_id")
        if name == "robot_move_to":
            if "x" not in raw_args and "target_x" in raw_args:
                raw_args["x"] = raw_args["target_x"]
            if "y" not in raw_args and "target_y" in raw_args:
                raw_args["y"] = raw_args["target_y"]
            if "z" not in raw_args and "target_z" in raw_args:
                raw_args["z"] = raw_args["target_z"]
        if name == "skill_approach_and_grasp":
            if "x" not in raw_args and "target_x" in raw_args:
                raw_args["x"] = raw_args["target_x"]
            if "y" not in raw_args and "target_y" in raw_args:
                raw_args["y"] = raw_args["target_y"]
            if "grasp_z" not in raw_args:
                if "z" in raw_args:
                    raw_args["grasp_z"] = raw_args["z"]
                elif "target_z" in raw_args:
                    raw_args["grasp_z"] = raw_args["target_z"]
        if name in ("skill_navigate_to", "skill_safe_transfer"):
            if "target_x" not in raw_args and "x" in raw_args:
                raw_args["target_x"] = raw_args["x"]
            if "target_y" not in raw_args and "y" in raw_args:
                raw_args["target_y"] = raw_args["y"]
        if name == "skill_safe_transfer" and "release_z" not in raw_args:
            if "z" in raw_args:
                raw_args["release_z"] = raw_args["z"]
            elif "target_z" in raw_args:
                raw_args["release_z"] = raw_args["target_z"]
        if name == "skill_scan_workspace":
            if "center_x" not in raw_args and "x" in raw_args:
                raw_args["center_x"] = raw_args["x"]
            if "center_y" not in raw_args and "y" in raw_args:
                raw_args["center_y"] = raw_args["y"]
        if name == "robot_gripper" and "open" not in raw_args:
            act_v = str(raw_args.get("action", "")).strip().lower()
            if act_v in ("open", "release"):
                raw_args["open"] = True
            elif act_v in ("close", "grasp", "grip"):
                raw_args["open"] = False
            elif isinstance(raw_args.get("opening_m"), (int, float)):
                raw_args["open"] = float(raw_args["opening_m"]) >= 0.04
        try:
            res = self._dispatch_tool_inner(name, raw_args, owner_id=owner_id, camera_out_dir=camera_out_dir)
        except ValueError as exc:
            msg = str(exc)
            err_code = "joint_limit_exceeded" if "outside limits" in msg or "joint" in msg.lower() else "invalid_arguments"
            fault = self._record_error(
                make_fault(
                    err_code,
                    "bridge",
                    msg,
                    "控制器或逆解参数触发物理限位/参数校验保护",
                    "请检查目标坐标是否在工作空间/关节限位内，必要时先微调底盘位姿。",
                    {"exception_type": type(exc).__name__},
                    fault_layer="edge_runtime",
                )
            )
            try:
                res = self._attach_proprioception(fault)
            except Exception:
                res = fault
        except Exception as exc:
            fault = self._record_error(
                make_fault(
                    "dispatch_exception",
                    "bridge",
                    f"工具执行异常 ({type(exc).__name__}): {exc}",
                    "上位机/仿真调用链捕获未预期异常，已安全隔离防止崩溃并补全遥测记账。",
                    "请结合最新观测核对参数后重试；若反复异常请触发复位检查。",
                    {"exception_type": type(exc).__name__},
                    fault_layer="edge_runtime",
                )
            )
            try:
                res = self._attach_proprioception(fault)
            except Exception:
                res = fault
        dur_ms = (time.perf_counter() - t0) * 1000.0
        # Update physical governance evidence for anti-poisoning SOP memory guard
        if name != "sop_record_trail":
            self._last_tool_name = name
            self._last_tool_ok = bool(res.get("ok"))
            err_code = str(res.get("error") or "")
            if err_code in ("base_collision", "obstacle_blocked", "collision_risk"):
                self._recent_collision = True
            if err_code == "payload_dropped":
                self._recent_drop = True
            if name == "skill_verify_task" and bool(res.get("passed")):
                self._recent_collision = False
                self._recent_drop = False
        self._append_run_log(tool=name, owner_id=owner_id, args=raw_args, result=res, duration_ms=dur_ms)
        return res

    def _dispatch_tool_inner(
        self,
        name: str,
        args: dict[str, Any],
        *,
        owner_id: str = "studio",
        camera_out_dir: Path | None = None,
    ) -> dict[str, Any]:

        if name == "robot_capabilities":
            return self.capabilities()

        if name == "robot_observe":
            raw = self.sim.observe(include_ground_truth=False)
            capsule = self.membrane.dehydrate(raw)
            capsule["skill_hints"] = self._compact_skill_hints()
            if args.get("verbose"):
                capsule["raw_joints"] = raw["joints"]
                capsule["raw_lidar"] = raw["onboard_lidar"]
                capsule["raw_sensors"] = raw["sensors"]
            return {"ok": True, **capsule}

        if name == "robot_camera":
            camera = str(args.get("camera", "robot"))
            annotate = bool(args.get("annotate", True))
            png = self.sim.render_png_bytes(camera=camera, annotate=annotate)
            saved_path = None
            if camera_out_dir is not None:
                camera_out_dir.mkdir(parents=True, exist_ok=True)
                fp = camera_out_dir / f"cam_{camera}_{self.sim.revision}.png"
                fp.write_bytes(png)
                saved_path = str(fp)
            anchors = self.sim.compute_visual_anchors(camera) if camera in ("robot", "front", "wrist") else []
            if anchors:
                self._last_visual_anchors = anchors
            return {
                "ok": True,
                "camera": camera,
                "observation_id": self.sim.observation_id,
                "image_bytes": len(png),
                "saved_path": saved_path,
                "visual_anchors": anchors,
                "note": "画面已更新至右侧观察台；可结合 visual_anchors 的归一化像素坐标和估计深度规划动作。",
            }

        if name == "robot_check":
            z_ref = args.get("zone_ref") or args.get("target_zone_ref")
            return self._run_self_check(
                check=str(args.get("check", "all")),
                target_ref=str(args.get("target_ref", "red_block")),
                zone_ref=str(z_ref) if z_ref else None,
            )

        if name == "skill_verify_task":
            mode = str(args.get("mode", "zone"))
            z_ref = args.get("zone_ref") or args.get("target_zone_ref")
            zone_ref_str = str(z_ref) if z_ref else None
            if mode == "grasp":
                ver = {"ok": True, **evaluate_grasp_lift(self.sim)}
                self._last_verify_result = ver
                return ver
            if mode == "navigation":
                ver = {"ok": True, **evaluate_navigation_goal(self.sim, zone_ref=zone_ref_str)}
                self._last_verify_result = ver
                return self._sanitize_verify_for_agent(ver)
            target_ref_raw = args.get("target_ref")
            if not target_ref_raw:
                scene_objs = [str(o.get("ref", "")) for o in self.sim.meta.get("objects", []) if o.get("ref")]
                if "red_block" in scene_objs:
                    target_ref = "red_block"
                else:
                    return self._record_error(
                        make_fault(
                            "invalid_arguments",
                            "bridge",
                            f"skill_verify_task 缺少 target_ref 参数（当前场景可用物体: {scene_objs}）",
                            "调用验收技能时未传入 target_ref，且当前场景不存在默认物体 red_block",
                            "请显式传入 target_ref（如任务指定的物体名）与 zone_ref。",
                            {"available_objects": scene_objs},
                            fault_layer="control_software",
                        )
                    )
            else:
                target_ref = str(target_ref_raw)
            ver = {"ok": True, **evaluate_zone_placement(self.sim, target_ref=target_ref, zone_ref=zone_ref_str)}
            self._last_verify_result = ver
            return self._sanitize_verify_for_agent(ver)

        if name == "sop_record_trail":
            sym = str(args.get("symbol", "!"))
            note = str(args.get("note", "")).strip()
            if not note:
                return make_fault("invalid_arguments", "bridge", "note 不能为空", "缺少经验内容", "传入简明实盘结论。", fault_layer="control_software")
            evidence = {
                "last_tool_name": self._last_tool_name,
                "last_tool_ok": self._last_tool_ok,
                "last_verify_passed": (
                    bool(self._last_verify_result.get("passed"))
                    if isinstance(self._last_verify_result, dict) and "passed" in self._last_verify_result
                    else None
                ),
                "andon_active": bool(self.andon_state and self.andon_state.get("active")),
                "recent_collision": self._recent_collision,
                "recent_drop": self._recent_drop,
                "require_verified_for_positive": bool(args.get("require_verified", False)),
            }
            try:
                entry = self.sop.append_trail(sym, self.sim.robot_id, note, evidence=evidence, enforce_guard=True)
            except TrailPoisonRejectedError as exc:
                return self._record_error(
                    make_fault(
                        "sop_memory_poison_rejected",
                        "bridge",
                        f"抗记忆投毒门禁已拦截本次 SOP 写入 ({exc.rule_id}): {exc.reason}",
                        "防止未验证/矛盾/恶意/泄露敏感信息的记录固化为长期 SOP 记忆",
                        "若刚发生失败或未通过物理裁判，请改用 `[!]` 记录踩坑原因或先通过 skill_verify_task 后再写 `[+]`。",
                        {"poison_rejected": True, "rule_id": exc.rule_id, "guard_details": exc.details},
                        fault_layer="control_software",
                    )
                )
            return {"ok": True, "entry": entry, "guard": "passed"}

        if name == "robot_stop":
            self.stopped = True
            self.stop_reason = str(args.get("reason", "agent_stop"))
            return {"ok": True, "stopped": True, "reason": self.stop_reason, "observation_id": self.sim.observation_id}

        if name == "robot_reset":
            # Safety guardrail: prevent an autonomous agent from accidentally calling robot_reset
            # while holding a payload during normal navigation (which opens the gripper and drops the object).
            # Human UI resets or real simulation/andon stops always remain permitted.
            held_now = None
            try:
                held_now = self.sim.read_tactile().get("bilateral_held")
            except Exception:
                held_now = None
            if (
                owner_id != "human_ui"
                and not self.stopped
                and self.andon_state is None
                and not getattr(self.sim, "unstable", False)
                and held_now is not None
                and not bool(args.get("force", False))
            ):
                fault = self._record_error(
                    make_fault(
                        "reset_blocked_while_carrying",
                        "bridge",
                        f"安全护栏拦截：当前夹爪正稳定持物 ({held_now}) 且未触发仿真异常/安灯停线，禁止直接调用 robot_reset（会松爪丢物）。",
                        "避障或脱困阶段误触整机复位会导致手中物体坠落",
                        "请继续调用 skill_navigate_to 或小幅 skill_drive_heading 绕行脱困；仅在机体倾覆或安灯停线时调用 robot_reset。",
                        {"carrying": held_now, "observation_id": self.sim.observation_id},
                    )
                )
                return self._attach_proprioception(fault)
            self.stopped = False
            self.stop_reason = None
            self.andon_state = None
            self._clear_error_streak()
            self.sim.reset_robot_pose()
            self.actions_used = 0
            return {"ok": True, "reset": "robot_pose", "observation_id": self.sim.observation_id, "ee_position_m": [round(v, 4) for v in self.sim.ee_position()]}

        known_write_tools = {
            "robot_move_to",
            "robot_gripper",
            "robot_motor_command",
            "robot_drive_wheels",
            "skill_scan_workspace",
            "skill_approach_and_grasp",
            "skill_safe_transfer",
            "skill_drive_heading",
            "skill_navigate_to",
        }
        if name not in known_write_tools:
            return self._unknown_tool_fault(name)

        # All physical actuation tools below require write guards & observation_id lockstep
        guard_err = self._check_write_guards(args.get("observation_id"), owner_id=owner_id)
        if guard_err is not None:
            return guard_err

        if name == "robot_move_to":
            if not self.sim.spec.get("has_manipulator", True):
                return self._record_error(make_fault("unsupported_capability", "bridge", "当前机器人无机械臂", "机体形态不支持末端笛卡尔位姿控制", "请使用 skill_navigate_to / skill_drive_heading / robot_drive_wheels 控制移动，或切换至带臂机型。", fault_layer="robot_hardware"))
            try:
                tx, ty, tz = float(args["x"]), float(args["y"]), float(args["z"])
                dur = float(args.get("duration_s", 0.75))
            except (KeyError, TypeError, ValueError):
                return self._record_error(make_fault("invalid_arguments", "bridge", "缺少合法的 x/y/z 数值", "参数契约校验失败", "传入有限浮点数 x, y, z。"))
            if not all(math.isfinite(v) for v in (tx, ty, tz, dur)):
                return self._record_error(make_fault("invalid_arguments", "bridge", "坐标含非有限数 NaN/Inf", "参数契约校验失败", "仅传入有限数值。"))
            bounds = self.sim.spec["workspace_bounds"]
            if not (bounds["x"][0] <= tx <= bounds["x"][1] and bounds["y"][0] <= ty <= bounds["y"][1] and bounds["z"][0] <= tz <= bounds["z"][1]):
                return self._record_error(make_fault("workspace_limit", "bridge", f"目标 ({tx:.3f},{ty:.3f},{tz:.3f}) 超出工作空间", "超出上位机安全工作包络。", f"保持坐标在 {bounds} 内。"))
            hit_obs = self._check_segment_obstacle(self.sim.ee_position(), [tx, ty, tz])
            if hit_obs is not None:
                return self._record_error(
                    make_fault(
                        "obstacle_path",
                        "bridge",
                        f"直线轨迹穿过实体障碍 ({hit_obs}) 防撞包围盒",
                        "为防物理碰撞，上位机拦截低空直线路径。",
                        "请先抬升至 z>=0.175m 越障，或直接调用 skill_safe_transfer。",
                        {"obstacle": hit_obs},
                    )
                )
            self.actions_used += 1
            res = self.sim.move_ee_cartesian(tx, ty, tz, duration_s=dur, on_frame=self.on_frame)
            if res.get("unstable"):
                return self._record_error(make_fault("unstable_simulation", "simulation", "运动中底层物理求解发散", "MuJoCo 求解失稳", "触发安灯停线等待场景重置。"))
            if res.get("ik_failed"):
                return self._record_error(make_fault("ik_unreachable", "bridge", f"目标点逆运动学不可达 (误差 {res['position_error_m']}m)", "超出当前机械臂关节连杆物理臂展或关节限位。", "选择更靠近机身的位置；若是移动车请先驾驶底盘靠近。"))
            self._clear_error_streak()
            return self._attach_proprioception({"ok": True, **res})

        if name == "robot_gripper":
            if not self.sim.spec.get("has_manipulator", True):
                return self._record_error(make_fault("unsupported_capability", "bridge", "当前机器人无夹爪", "机体形态不支持夹爪开合", "切换至带夹爪机型（so101_arm / diff_rover_arm / scout_lift_arm）。", fault_layer="robot_hardware"))
            if "open" not in args or not isinstance(args["open"], bool):
                return self._record_error(make_fault("invalid_arguments", "bridge", "open 必须为布尔值", "参数契约错误", "传入 open: true 或 false。"))
            self.actions_used += 1
            res = self.sim.set_gripper(args["open"], on_frame=self.on_frame)
            self._clear_error_streak()
            return self._attach_proprioception({"ok": True, **res})

        if name == "robot_motor_command":
            targets = args.get("targets")
            if not isinstance(targets, dict) or not targets:
                return self._record_error(make_fault("invalid_arguments", "bridge", "targets 必须为非空关节字典", "参数契约错误", "传入如 {\"shoulder_pan\": 0.2}。"))
            try:
                self.actions_used += 1
                res = self.sim.move_joints(targets, duration_s=float(args.get("duration_s", 0.7)), on_frame=self.on_frame)
            except ValueError as exc:
                return self._record_error(make_fault("motor_limit", "bridge", str(exc), "电机软限位或关节名拦截", "通过 robot_capabilities 核对关节名称与弧度范围。"))
            if res.get("unstable"):
                return self._record_error(make_fault("unstable_simulation", "simulation", "关节伺服期间物理发散", "底层求解失稳", "触发安灯停线。"))
            self._clear_error_streak()
            return self._attach_proprioception({"ok": True, **res})

        if name == "robot_drive_wheels":
            if not self.sim.spec.get("has_mobile_base"):
                return self._record_error(make_fault("unsupported_capability", "bridge", "当前机器人无移动底盘", "机体形态不支持移动底盘驱动", "切换到 diff_rover_arm / scout_lift_arm / bionic_quadruped 或使用机械臂工具。", fault_layer="robot_hardware"))
            try:
                lin = float(args.get("linear_m_s", 0.0))
                ang = float(args.get("angular_rad_s", 0.0))
                dur = float(args.get("duration_s", 0.8))
            except (TypeError, ValueError):
                return self._record_error(make_fault("invalid_arguments", "bridge", "linear_m_s/angular_rad_s/duration_s 须为数值", "参数契约校验失败", "传入有限浮点数。", fault_layer="control_software"))
            if abs(lin) > 0.65 or abs(ang) > 1.8 or not (0.05 <= dur <= 3.0):
                return self._record_error(make_fault("speed_limit", "bridge", "轮速或时长超过安全上限", "防高速撞击与打滑保护", "保持 |linear|<=0.55, |angular|<=1.6, duration<=2.5。", fault_layer="robot_hardware"))
            self.actions_used += 1
            res = self.sim.drive_wheels(lin, ang, duration_s=dur, on_frame=self.on_frame)
            if res.get("unstable"):
                return self._record_error(make_fault("unstable_simulation", "simulation", "行驶期间物理发散", "底层接触解算失稳", "触发安灯停线。", fault_layer="world_scene"))
            if res.get("payload_dropped"):
                fault = self._record_error(
                    make_fault(
                        "payload_dropped",
                        "bridge",
                        f"行驶途中手中物体 ({res.get('dropped_object')}) 滑落，脊髓反射已立刻刹停",
                        "双指触觉力在行驶期间归零，避免空手继续前进。",
                        "请就地查看腕部/前视画面并重新抓取。",
                        res,
                        fault_layer="robot_hardware",
                    )
                )
                return self._attach_proprioception(fault)
            if res.get("chassis_blocked"):
                fault = self._record_error(
                    make_fault(
                        "chassis_blocked",
                        "bridge",
                        f"底盘撞击阻挡 ({res.get('impact_targets')})，触发 IMU 震动急停 (shock={res.get('imu_shock', {}).get('peak_shock_g')}g)",
                        "车体保险杠或底盘顶到实体障碍且实际位移受阻，小脑已紧急刹停。",
                        "请先倒车或转向绕障，或直接调用 skill_navigate_to 自动避障。",
                        res,
                        fault_layer="robot_hardware",
                    )
                )
                return self._attach_proprioception(fault)
            self._clear_error_streak()
            return self._attach_proprioception({"ok": True, **res})

        if name == "skill_scan_workspace":
            try:
                cx = float(args["center_x"]) if args.get("center_x") is not None else None
                cy = float(args["center_y"]) if args.get("center_y") is not None else None
            except (TypeError, ValueError):
                return self._record_error(make_fault("invalid_arguments", "bridge", "skill_scan_workspace 的 center_x / center_y 须为合法浮点数", "参数契约校验失败", "请传入 center_x 与 center_y 浮点数，或留空以当前末端位置为中心扫描。", fault_layer="control_software"))
            self.actions_used += 1
            res = skill_scan_workspace(
                self.sim,
                cx,
                cy,
                radius_m=float(args.get("radius_m", 0.08)),
                grid_n=int(args.get("grid_n", 3)),
                on_frame=self.on_frame,
            )
            if res.get("ok"):
                self._clear_error_streak()
                return self._attach_proprioception(res)
            err_code = str(res.get("error") or "scan_failed")
            layer = "robot_hardware" if err_code == "unsupported_capability" else "edge_runtime"
            fault = self._record_error(
                make_fault(
                    err_code,
                    "bridge",
                    str(res.get("message") or "工作台网格扫描未完成"),
                    "机体形态不支持腕部测距扫描或扫描范围超出可达空间",
                    "请切换带机械臂机型或先移动底盘靠近目标区域。",
                    res,
                    fault_layer=layer,
                )
            )
            return self._attach_proprioception(fault)

        if name == "skill_approach_and_grasp":
            try:
                gx = float(args["x"])
                gy = float(args["y"])
            except (KeyError, TypeError, ValueError):
                return self._record_error(make_fault("invalid_arguments", "bridge", "skill_approach_and_grasp 缺少合法的 x / y 数值", "参数契约校验失败", "请先通过视觉锚点或 skill_scan_workspace 定位物体坐标后再传入 x, y。", fault_layer="control_software"))
            self.actions_used += 1
            raw_gz = args.get("grasp_z")
            if raw_gz is not None:
                inferred_gz = float(raw_gz)
            else:
                inferred_gz = 0.030
                if self.sim.spec.get("has_torso_lift"):
                    # Infer grasp height strictly from onboard visual anchors (first-person RGB-D estimate, zero ground truth)
                    best_d = 0.18
                    for anc in self._last_visual_anchors:
                        if str(anc.get("kind") or "") == "zone":
                            continue
                        axy = anc.get("est_world_xy")
                        az = anc.get("est_world_z")
                        if isinstance(axy, (list, tuple)) and len(axy) >= 2 and isinstance(az, (int, float)):
                            d = ((float(axy[0]) - gx) ** 2 + (float(axy[1]) - gy) ** 2) ** 0.5
                            if d < best_d and float(az) > 0.12:
                                best_d = d
                                inferred_gz = float(az)
            res = skill_approach_and_grasp(
                self.sim,
                gx,
                gy,
                grasp_z=inferred_gz,
                force_reopen=bool(args.get("force_reopen", False)),
                on_frame=self.on_frame,
            )
            if res.get("ok"):
                self._clear_error_streak()
                return self._attach_proprioception(res)
            err_code = str(res.get("error") or "grasp_failed")
            layer = "edge_runtime" if err_code == "ik_unreachable" else "robot_hardware"
            fault = self._record_error(
                make_fault(
                    err_code,
                    "bridge",
                    str(res.get("message") or "抓取未通过物理验货"),
                    "偏心空夹、滑脱或末端不可达",
                    "请切换腕部视角或先执行 skill_scan_workspace 微调坐标，若提示超出臂展请先移动底盘靠近。",
                    res,
                    fault_layer=layer,
                )
            )
            return self._attach_proprioception(fault)

        if name == "skill_safe_transfer":
            try:
                tx = float(args["target_x"])
                ty = float(args["target_y"])
            except (KeyError, TypeError, ValueError):
                return self._record_error(make_fault("invalid_arguments", "bridge", "skill_safe_transfer 缺少合法的 target_x / target_y 数值", "参数契约校验失败", "请传入目标坐标 target_x, target_y。", fault_layer="control_software"))
            self.actions_used += 1
            res = skill_safe_transfer(
                self.sim,
                tx,
                ty,
                release_z=float(args.get("release_z", 0.055)),
                release=bool(args.get("release", True)),
                on_frame=self.on_frame,
            )
            if res.get("ok"):
                self._clear_error_streak()
                return self._attach_proprioception(res)
            err_code = str(res.get("error") or "ik_unreachable")
            layer = "robot_hardware" if err_code == "unsupported_capability" else "edge_runtime"
            fault = self._record_error(
                make_fault(
                    err_code,
                    "bridge",
                    str(res.get("message") or "安全转移未完成"),
                    "末端路径不可达、超出臂展或机体无机械臂",
                    "若是移动车请先靠近目标作业位再转移；若是无臂机型请改用移动导航工具。",
                    res,
                    fault_layer=layer,
                )
            )
            return self._attach_proprioception(fault)

        if name == "skill_drive_heading":
            self.actions_used += 1
            res = skill_drive_heading(
                self.sim,
                distance_m=float(args.get("distance_m", 0.0)),
                turn_deg=float(args.get("turn_deg", 0.0)),
                on_frame=self.on_frame,
            )
            if res.get("ok"):
                self._clear_error_streak()
                return self._attach_proprioception(res)
            err_code = str(res.get("error") or "lidar_obstacle_guard")
            fault = self._record_error(
                make_fault(
                    err_code,
                    "bridge",
                    str(res.get("message") or "行驶被小脑安全机制拦截"),
                    "前向雷达障碍、底盘震动撞击或持物滑落反射触发",
                    "若是 payload_dropped 请就地观察并重抓；若是障碍拦截请转向绕行或调用 skill_navigate_to。",
                    res,
                )
            )
            return self._attach_proprioception(fault)

        if name == "skill_navigate_to":
            try:
                nx = float(args["target_x"])
                ny = float(args["target_y"])
            except (KeyError, TypeError, ValueError):
                return self._record_error(make_fault("invalid_arguments", "bridge", "skill_navigate_to 缺少合法的 target_x / target_y 数值", "参数契约校验失败", "请传入目标点 target_x, target_y。", fault_layer="control_software"))
            self.actions_used += 1
            res = skill_navigate_to(
                self.sim,
                nx,
                ny,
                stop_distance_m=float(args.get("stop_distance_m", 0.36)),
                max_segments=int(args.get("max_segments", 32)),
                on_frame=self.on_frame,
            )
            if res.get("ok"):
                self._clear_error_streak()
                return self._attach_proprioception(res)
            err_code = str(res.get("error") or "navigation_incomplete")
            fault = self._record_error(
                make_fault(
                    err_code,
                    "bridge",
                    str(res.get("message") or "避障导航未完全到达"),
                    "局部障碍绕行尚未收敛或持物滑落触发急停",
                    "若是 payload_dropped 请就地重抓；否则结合最新雷达与画面继续调用 skill_navigate_to。",
                    res,
                )
            )
            return self._attach_proprioception(fault)

        return self._unknown_tool_fault(name)

    def _unknown_tool_fault(self, name: str) -> dict[str, Any]:
        avail = [t["name"] for t in self.tool_schemas()]
        return self._record_error(
            make_fault(
                "unknown_tool",
                "bridge",
                f"未知工具名：{name}",
                "工具名不在统一真源协议清单内。",
                f"请改用以下可用工具之一：{', '.join(avail)}（可调用 robot_capabilities 获取完整参数契约）。",
                {"available_tools": avail},
                fault_layer="control_software",
            )
        )

    def resolve_andon(self, action_id: str) -> dict[str, Any]:
        """Handle human confirmation from the bottom Andon card."""
        if action_id == "reset_scene":
            self.sim.reset_scene(seed=self.sim.seed, noise_profile=self.sim.noise_profile)
            self._reset_controller_counters()
            return {"ok": True, "action": "reset_scene", "observation_id": self.sim.observation_id}
        if action_id == "reset_robot":
            self.stopped = False
            self.stop_reason = None
            self.andon_state = None
            self._clear_error_streak()
            self.sim.reset_robot_pose()
            return {"ok": True, "action": "reset_robot", "observation_id": self.sim.observation_id}
        if action_id == "clear_andon":
            self.stopped = False
            self.stop_reason = None
            self.andon_state = None
            self._clear_error_streak()
            self.actions_used = 0
            self.lease.force_release()
            return {"ok": True, "action": "clear_andon", "observation_id": self.sim.observation_id}
        return {"ok": True, "action": "manual_takeover", "stopped": True}
