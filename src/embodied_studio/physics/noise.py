"""Controllable physical & sensing noise profiles for realistic simulation stress-testing.

Strictly deterministic for a given `(profile_name, seed)` so benchmarks remain reproducible.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class NoiseProfile:
    """Reality-gap & disturbance configuration applied inside PhysicsSim."""

    id: str
    title: str
    description: str
    lidar_sigma_m: float = 0.0
    lidar_dropout_prob: float = 0.0
    rgbd_xy_sigma_m: float = 0.0
    wheel_slip_scale: float = 1.0
    yaw_drift_rad_s: float = 0.0
    floor_friction_scale: float = 1.0
    gait_disturbance_scale: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


NOISE_PROFILES: dict[str, NoiseProfile] = {
    "clean": NoiseProfile(
        id="clean",
        title="纯净基准 (Clean)",
        description="零人工传感噪声与零额外打滑，用于确定性功能回归与基线评测。",
        lidar_sigma_m=0.0,
        lidar_dropout_prob=0.0,
        rgbd_xy_sigma_m=0.0,
        wheel_slip_scale=1.0,
        yaw_drift_rad_s=0.0,
        floor_friction_scale=1.0,
        gait_disturbance_scale=0.0,
    ),
    "noisy_home": NoiseProfile(
        id="noisy_home",
        title="真实家庭噪声 (Noisy Home)",
        description="模拟家庭激光雷达测距抖动(σ=1.5cm)+3%丢点、RGB-D 8mm误差、地毯/木地板轻微打滑与航向漂移。",
        lidar_sigma_m=0.015,
        lidar_dropout_prob=0.03,
        rgbd_xy_sigma_m=0.008,
        wheel_slip_scale=0.92,
        yaw_drift_rad_s=0.025,
        floor_friction_scale=0.88,
        gait_disturbance_scale=0.04,
    ),
    "rough_outdoor": NoiseProfile(
        id="rough_outdoor",
        title="野外高噪扰动 (Rough Outdoor)",
        description="模拟室外复杂地形雷达高噪(σ=2.5cm)+6%丢点、低附着打滑与步态/转向微扰。",
        lidar_sigma_m=0.025,
        lidar_dropout_prob=0.06,
        rgbd_xy_sigma_m=0.014,
        wheel_slip_scale=0.82,
        yaw_drift_rad_s=0.045,
        floor_friction_scale=0.76,
        gait_disturbance_scale=0.08,
    ),
}


def get_noise_profile(profile_id: str | None = None) -> NoiseProfile:
    key = str(profile_id or "clean").strip().lower()
    if key not in NOISE_PROFILES:
        raise ValueError(f"Unknown noise_profile '{profile_id}'. Available: {list(NOISE_PROFILES)}")
    return NOISE_PROFILES[key]


def list_noise_profiles() -> list[dict[str, Any]]:
    return [p.to_dict() for p in NOISE_PROFILES.values()]
