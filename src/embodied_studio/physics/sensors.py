"""Modular pluggable physical sensor suite for heterogeneous robots.

Supports realistic black-box physical feedback across morphologies (arms, rovers,
humanoids, UAVs):
- IMU shock & collision vibration sensing (wall impact, crate bump, object drop shock)
- Battery state-of-charge & power draw model (idle + actuator mechanical work)
- Environmental field sensors (thermal temperature & olfactory gas concentration)
"""
from __future__ import annotations

import math
from typing import Any

import mujoco
import numpy as np


DEFAULT_SENSOR_PROFILES: dict[str, list[str]] = {
    "so101_arm": ["vision", "tactile", "rangefinder", "imu_shock", "battery", "thermal", "olfactory"],
    "diff_rover_arm": ["vision", "tactile", "rangefinder", "lidar", "imu_shock", "battery", "thermal", "olfactory"],
    "scout_lift_arm": ["vision", "tactile", "rangefinder", "lidar", "imu_shock", "battery", "thermal", "olfactory"],
    "bionic_quadruped": ["vision", "lidar", "imu_shock", "battery", "thermal", "olfactory"],
}


class SensorSuite:
    """Tracks physical sensor state derived strictly from MuJoCo dynamics & env fields."""

    def __init__(self, sim: Any) -> None:
        self.sim = sim
        self.enabled_sensors: list[str] = list(
            sim.spec.get("sensors") or DEFAULT_SENSOR_PROFILES.get(sim.robot_id, ["vision", "tactile", "imu_shock", "battery"])
        )
        # Battery parameters (Wh & nominal voltage)
        self.battery_capacity_wh: float = float(sim.spec.get("battery_capacity_wh", 48.0 if sim.spec.get("has_mobile_base") else 24.0))
        self.nominal_voltage_v: float = float(sim.spec.get("nominal_voltage_v", 12.6))
        self.reset()

    def reset(self) -> None:
        self.battery_wh: float = self.battery_capacity_wh
        self.last_power_w: float = 4.5
        self.peak_shock_g: float = 0.0
        self.last_shock_g: float = 0.0
        self.shock_events: list[dict[str, Any]] = []
        self.chassis_hit_count: int = 0
        self.object_drop_events: list[dict[str, Any]] = []
        self._prev_obj_vz: dict[str, float] = {}
        self._last_shock_step_t: float = -1.0
        self._seen_shock_total: int = 0
        self._seen_drop_total: int = 0
        self._total_shock_events: int = 0
        self._total_drop_events: int = 0

    def _compute_contact_shock(self) -> tuple[float, list[dict[str, Any]]]:
        """Measure instantaneous collision impulses on chassis/arm and object floor impacts."""
        sim = self.sim
        wrench = np.zeros(6, dtype=float)
        max_chassis_f = 0.0
        max_arm_obs_f = 0.0
        hit_details: list[dict[str, Any]] = []

        for i in range(int(sim.data.ncon)):
            con = sim.data.contact[i]
            g1, g2 = int(con.geom1), int(con.geom2)
            b1 = int(sim.model.geom_bodyid[g1])
            b2 = int(sim.model.geom_bodyid[g2])
            mujoco.mj_contactForce(sim.model, sim.data, i, wrench)
            normal_f = abs(float(wrench[0]))
            if normal_f < 1.0:
                continue

            # Ignore normal tire/caster/foot contact with ground, rugs, ramps, or plateaus
            g1_name = mujoco.mj_id2name(sim.model, mujoco.mjtObj.mjOBJ_GEOM, g1) or ""
            g2_name = mujoco.mj_id2name(sim.model, mujoco.mjtObj.mjOBJ_GEOM, g2) or ""
            is_ground_1 = any(k in g1_name for k in ("floor", "rug", "ramp", "plateau", "mud", "terrain_base"))
            is_ground_2 = any(k in g2_name for k in ("floor", "rug", "ramp", "plateau", "mud", "terrain_base"))
            is_traction_1 = any(k in g1_name for k in ("wheel", "caster", "foot"))
            is_traction_2 = any(k in g2_name for k in ("wheel", "caster", "foot"))
            if (is_ground_1 and is_traction_2) or (is_ground_2 and is_traction_1):
                continue

            # Chassis or bumper hitting obstacle, furniture, boulder, or wall (never traversable ground/rug)
            is_chassis_1 = b1 in sim._chassis_body_ids
            is_chassis_2 = b2 in sim._chassis_body_ids
            solid_tokens = ("wall", "shelf", "bed_", "desk", "wardrobe", "chair", "boulder", "nightstand", "clutter")
            is_obs_or_wall_1 = (not is_ground_1) and ((g1 in sim._obstacle_gids) or any(k in g1_name for k in solid_tokens))
            is_obs_or_wall_2 = (not is_ground_2) and ((g2 in sim._obstacle_gids) or any(k in g2_name for k in solid_tokens))
            if (is_chassis_1 and is_obs_or_wall_2) or (is_chassis_2 and is_obs_or_wall_1):
                if normal_f > max_chassis_f:
                    max_chassis_f = normal_f
                if normal_f > 8.0:
                    target_name = sim._obstacle_gids.get(g2 if is_chassis_1 else g1) or (g2_name if is_chassis_1 else g1_name)
                    hit_details.append({"part": "chassis_bumper", "target": target_name, "force_N": round(normal_f, 2)})

            # Arm link hitting obstacle or wall
            is_arm_1 = b1 in sim._arm_body_ids
            is_arm_2 = b2 in sim._arm_body_ids
            if (is_arm_1 and is_obs_or_wall_2) or (is_arm_2 and is_obs_or_wall_1):
                if normal_f > max_arm_obs_f:
                    max_arm_obs_f = normal_f
                if normal_f > 4.0:
                    target_name = sim._obstacle_gids.get(g2 if is_arm_1 else g1) or (g2_name if is_arm_1 else g1_name)
                    hit_details.append({"part": "arm_link", "target": target_name, "force_N": round(normal_f, 2)})

        # Convert contact force on ~16kg rover or ~3kg arm to estimated IMU vibration g
        rover_mass = 16.5 if sim.spec.get("has_mobile_base") else 3.2
        shock_g = max(max_chassis_f / (rover_mass * 9.81), max_arm_obs_f / (3.2 * 9.81))
        return shock_g, hit_details

    def on_physics_step(self, dt: float) -> None:
        """Called every physics step (or strided) to integrate battery & catch impact impulses."""
        sim = self.sim
        # 1. Battery consumption: idle electronics + mechanical actuator power
        idle_w = 6.5 if sim.spec.get("has_mobile_base") else 3.5
        mech_w = 0.0
        if sim.model.nu > 0:
            # Approximate mechanical + resistive power from actuator forces & joint velocities
            act_f = np.asarray(sim.data.actuator_force, dtype=float)
            act_v = np.asarray(sim.data.actuator_velocity, dtype=float)
            mech_w = float(np.sum(np.abs(act_f * act_v)) + 0.08 * np.sum(np.abs(act_f)))
        total_w = idle_w + min(180.0, mech_w)
        self.last_power_w = total_w
        self.battery_wh = max(0.0, self.battery_wh - (total_w * dt / 3600.0))

        # 2. IMU shock / impact vibration detection
        shock_g, hits = self._compute_contact_shock()
        self.last_shock_g = shock_g
        if shock_g > self.peak_shock_g:
            self.peak_shock_g = shock_g

        t_now = float(sim.data.time)
        if shock_g >= 0.35 and hits and (t_now - self._last_shock_step_t) >= 0.15:
            self._last_shock_step_t = t_now
            if any(h["part"] == "chassis_bumper" for h in hits):
                self.chassis_hit_count += 1
            ev = {
                "sim_time_s": round(t_now, 3),
                "shock_g": round(shock_g, 3),
                "part": hits[0]["part"],
                "target": hits[0]["target"],
                "force_N": hits[0]["force_N"],
            }
            self.shock_events.append(ev)
            self._total_shock_events += 1
            if len(self.shock_events) > 20:
                self.shock_events = self.shock_events[-20:]

        # 3. Object floor/table drop impact detection (ground vibration feedback)
        for obj in sim.meta.get("objects", []):
            ref = obj["ref"]
            bid = mujoco.mj_name2id(sim.model, mujoco.mjtObj.mjOBJ_BODY, ref)
            if bid < 0:
                continue
            cvel = np.zeros(6, dtype=float)
            mujoco.mj_objectVelocity(sim.model, sim.data, mujoco.mjtObj.mjOBJ_BODY, bid, cvel, 0)
            vz = float(cvel[5])
            prev_vz = self._prev_obj_vz.get(ref, 0.0)
            self._prev_obj_vz[ref] = vz
            # Sudden deceleration from downward fall => impact with table/floor
            if prev_vz < -0.45 and vz > -0.10:
                drop_g = min(8.0, abs(vz - prev_vz) / max(dt * 9.81, 0.02) * 0.08)
                self.object_drop_events.append({
                    "sim_time_s": round(t_now, 3),
                    "object_ref": ref,
                    "impact_g": round(drop_g, 2),
                })
                self._total_drop_events += 1
                if len(self.object_drop_events) > 12:
                    self.object_drop_events = self.object_drop_events[-12:]

    def consume_window_shock(self) -> dict[str, Any]:
        """Read and reset peak shock accumulated during the latest action window."""
        peak = round(self.peak_shock_g, 3)
        self.peak_shock_g = self.last_shock_g
        return {
            "peak_shock_g": peak,
            "shock_detected": peak >= 0.35,
            "recent_impacts": self.shock_events[-3:],
        }

    def consume_window_events(self) -> dict[str, list[dict[str, Any]]]:
        """Return new shock/drop events recorded since the last check."""
        new_shocks_n = max(0, self._total_shock_events - self._seen_shock_total)
        new_drops_n = max(0, self._total_drop_events - self._seen_drop_total)
        self._seen_shock_total = self._total_shock_events
        self._seen_drop_total = self._total_drop_events
        return {
            "new_impacts": self.shock_events[-new_shocks_n:] if new_shocks_n > 0 else [],
            "new_object_drops": self.object_drop_events[-new_drops_n:] if new_drops_n > 0 else [],
        }

    def read_thermal(self) -> dict[str, Any]:
        """Read onboard ambient + actuator temperature and optional scene heat sources."""
        sim = self.sim
        ambient_c = float(sim.meta.get("ambient_temp_c", 22.5))
        ee = sim.ee_position()
        # Actuator thermal rise proportional to power draw
        motor_temp_c = ambient_c + 4.0 + min(35.0, self.last_power_w * 0.14)
        # Optional scene heat sources (e.g. stove / kettle / outdoor fire)
        probe_c = ambient_c
        for src in sim.meta.get("heat_sources", []):
            sx, sy, sz = src["pos"]
            d = math.dist(ee, [sx, sy, sz])
            delta = float(src.get("peak_delta_c", 45.0)) / (1.0 + (d / 0.25) ** 2)
            probe_c += delta
        return {
            "ambient_c": round(ambient_c, 1),
            "probe_c": round(probe_c, 1),
            "motor_c": round(motor_temp_c, 1),
            "overheat_alert": motor_temp_c >= 65.0 or probe_c >= 55.0,
        }

    def read_olfactory(self) -> dict[str, Any]:
        """Read olfactory/gas concentration (ppm) for kitchen smoke / gas leak / field tasks."""
        sim = self.sim
        base_pos = sim.base_pose()
        p = [base_pos["x"], base_pos["y"], base_pos["z"] + 0.15]
        ambient_ppm = float(sim.meta.get("ambient_gas_ppm", 12.0))
        readings: dict[str, float] = {"voc_ppm": ambient_ppm}
        peak_ppm = ambient_ppm
        detected_labels: list[str] = []
        for src in sim.meta.get("odor_sources", []):
            sx, sy, sz = src["pos"]
            d = math.dist(p, [sx, sy, sz])
            conc = float(src.get("peak_ppm", 320.0)) / (1.0 + (d / 0.65) ** 2)
            kind = str(src.get("kind", "voc"))
            readings[f"{kind}_ppm"] = round(readings.get(f"{kind}_ppm", 0.0) + conc, 1)
            if conc > 35.0:
                detected_labels.append(kind)
            peak_ppm = max(peak_ppm, conc)
        return {
            "voc_ppm": round(readings["voc_ppm"], 1),
            "channels": readings,
            "detected_odors": sorted(set(detected_labels)),
            "gas_alert": peak_ppm >= 120.0,
        }

    def read_battery(self) -> dict[str, Any]:
        pct = (self.battery_wh / max(0.01, self.battery_capacity_wh)) * 100.0
        voltage = self.nominal_voltage_v * (0.84 + 0.16 * (pct / 100.0))
        return {
            "percent": round(pct, 2),
            "remaining_wh": round(self.battery_wh, 3),
            "capacity_wh": round(self.battery_capacity_wh, 2),
            "voltage_v": round(voltage, 2),
            "power_draw_w": round(self.last_power_w, 1),
            "low_battery": pct <= 20.0,
        }

    def read_all(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "enabled": list(self.enabled_sensors),
            "imu_shock": {
                "current_g": round(self.last_shock_g, 3),
                "peak_g": round(self.peak_shock_g, 3),
                "shock_detected": self.peak_shock_g >= 0.35 or self.last_shock_g >= 0.35,
                "chassis_hit_count": self.chassis_hit_count,
                "recent_impacts": self.shock_events[-5:],
                "recent_object_drops": self.object_drop_events[-3:],
            },
            "battery": self.read_battery(),
            "thermal": self.read_thermal(),
            "olfactory": self.read_olfactory(),
        }
        return out
