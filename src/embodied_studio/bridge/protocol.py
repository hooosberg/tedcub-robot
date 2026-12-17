"""Sim-to-Real RobotAdapter contract, Two-Part Fault Attribution, and Physical Lease."""
from __future__ import annotations

import time
from typing import Any, Protocol


class RobotAdapter(Protocol):
    """Hardware-neutral contract implemented by MuJoCo PhysicsSim or future real hardware."""

    robot_id: str
    scene_id: str
    unstable: bool
    spec: dict[str, Any]
    meta: dict[str, Any]

    @property
    def observation_id(self) -> str: ...
    def observe(self, *, include_ground_truth: bool = False) -> dict[str, Any]: ...
    def move_ee_cartesian(self, x: float, y: float, z: float, *, duration_s: float = 0.8, keep_vertical: bool = True, on_frame: Any = None) -> dict[str, Any]: ...
    def move_joints(self, joint_targets: dict[str, float], duration_s: float = 0.7, on_frame: Any = None) -> dict[str, Any]: ...
    def set_gripper(self, open_gripper: bool, on_frame: Any = None) -> dict[str, Any]: ...
    def drive_wheels(self, linear_m_s: float, angular_rad_s: float, duration_s: float = 0.8, on_frame: Any = None) -> dict[str, Any]: ...
    def reset_robot_pose(self) -> None: ...
    def reset_scene(self, seed: int | None = None) -> None: ...
    def render_png_bytes(self, camera: str = "robot", **kwargs: Any) -> bytes: ...


VALID_FAULT_LAYERS = ("control_software", "edge_runtime", "robot_hardware", "world_scene")

FAULT_LAYER_LABELS: dict[str, str] = {
    "control_software": "控制软件层（工具协议/参数/控制台）",
    "edge_runtime": "机载执行插件层（锁步/小脑规划/租约）",
    "robot_hardware": "机器人本体与传感器层（碰撞/堵转/电量/硬件限位）",
    "world_scene": "外部物理世界舞台层（仿真求解器/场景物理）",
}


def infer_fault_layer(code: str, domain: str) -> str:
    if domain == "simulation":
        return "world_scene"
    if code in ("unknown_tool", "invalid_arguments", "same_error_breaker", "action_budget"):
        return "control_software"
    if code in ("stale_observation", "lease_busy", "ik_unreachable", "obstacle_path", "lidar_obstacle_guard", "navigation_incomplete", "too_close_for_arm", "reset_blocked_while_carrying", "stopped"):
        return "edge_runtime"
    if code in ("chassis_blocked", "chassis_collision", "payload_dropped", "motor_limit", "speed_limit", "workspace_limit", "unsupported_capability", "low_battery", "grasp_failed"):
        return "robot_hardware"
    return "edge_runtime"


def make_fault(
    code: str,
    domain: str,
    message: str,
    diagnosis: str,
    suggestion: str,
    extra: dict[str, Any] | None = None,
    *,
    fault_layer: str | None = None,
) -> dict[str, Any]:
    """Two-Part Fault Attribution (`bridge` vs `simulation`) + 4-Layer Modular Diagnosis."""
    if domain not in ("bridge", "simulation"):
        raise ValueError(f"Invalid error_domain: {domain}")
    layer = fault_layer or infer_fault_layer(code, domain)
    if layer not in VALID_FAULT_LAYERS:
        layer = "world_scene" if domain == "simulation" else "edge_runtime"
    payload: dict[str, Any] = {
        "ok": False,
        "error": code,
        "error_domain": domain,
        "fault_layer": layer,
        "fault_layer_label": FAULT_LAYER_LABELS[layer],
        "category": "上位机控制与安全协议问题" if domain == "bridge" else "底层物理仿真/硬件动力学异常",
        "message": message,
        "diagnosis": diagnosis,
        "suggestion": suggestion,
        "requires_andon_halt": domain == "simulation",
    }
    if extra:
        payload.update(extra)
    return payload


class PhysicalControlLease:
    """AgentLimb-style exclusive physical write lease preventing multi-session collisions."""

    def __init__(self, ttl_s: float = 45.0) -> None:
        self.ttl_s = ttl_s
        self.holder_id: str | None = None
        self.expires_at: float = 0.0

    def acquire(self, owner_id: str) -> dict[str, Any]:
        now = time.monotonic()
        if self.holder_id is None or self.holder_id == owner_id or now >= self.expires_at:
            self.holder_id = owner_id
            self.expires_at = now + self.ttl_s
            return {"ok": True, "holder_id": owner_id, "ttl_s": self.ttl_s}
        return {
            "ok": False,
            "holder_id": self.holder_id,
            "remaining_s": round(max(0.0, self.expires_at - now), 1),
        }

    def release(self, owner_id: str) -> None:
        if self.holder_id == owner_id:
            self.holder_id = None
            self.expires_at = 0.0

    def force_release(self) -> None:
        self.holder_id = None
        self.expires_at = 0.0

    def status(self) -> dict[str, Any]:
        now = time.monotonic()
        active = self.holder_id is not None and now < self.expires_at
        return {
            "locked": active,
            "holder_id": self.holder_id if active else None,
            "remaining_s": round(max(0.0, self.expires_at - now), 1) if active else 0.0,
        }
