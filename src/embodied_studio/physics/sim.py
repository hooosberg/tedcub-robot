"""MuJoCo real-physics simulation wrapper with tactile sensing, IK, wheel/gait locomotion, noise & visual anchors."""
from __future__ import annotations

import io
import math
import random
import uuid
from typing import Any

import mujoco
import numpy as np
from PIL import Image, ImageDraw

from .ik import solve_arm_ik
from .models import QUAD_LEGS, get_robot_spec
from .noise import get_noise_profile
from .scenes import build_scene_xml, get_scene_spec
from .sensors import SensorSuite


def _quat_to_rpy(quat: np.ndarray) -> tuple[float, float, float]:
    w, x, y, z = [float(v) for v in quat]
    sinr_cosp = 2.0 * (w * x + y * z)
    cosr_cosp = 1.0 - 2.0 * (x * x + y * y)
    roll = math.atan2(sinr_cosp, cosr_cosp)

    sinp = max(-1.0, min(1.0, 2.0 * (w * y - z * x)))
    pitch = math.asin(sinp)

    siny_cosp = 2.0 * (w * z + x * y)
    cosy_cosp = 1.0 - 2.0 * (y * y + z * z)
    yaw = math.atan2(siny_cosp, cosy_cosp)
    return roll, pitch, yaw


class PhysicsSim:
    """Self-contained MuJoCo physics sandbox supporting 4 morphologies & controllable NoiseProfile.

    NOTE (macOS OpenGL): Offscreen `mujoco.Renderer` calls MUST execute on the
    process main thread. The HTTP/chat layer communicates via a main-thread queue.
    """

    def __init__(
        self,
        robot_id: str = "so101_arm",
        scene_id: str | None = None,
        seed: int = 0,
        noise_profile: str = "clean",
        render_width: int = 640,
        render_height: int = 420,
    ) -> None:
        self.spec = get_robot_spec(robot_id)
        self.robot_id = robot_id
        self.scene_id = scene_id or self.spec["default_scene"]
        self.scene_spec = get_scene_spec(self.scene_id)
        self.seed = int(seed)
        self.noise = get_noise_profile(noise_profile)
        self.noise_profile = self.noise.id
        self._noise_rng = random.Random(self.seed * 7919 + 17)
        self.render_width = render_width
        self.render_height = render_height

        self.xml, self.meta = build_scene_xml(
            self.robot_id,
            self.scene_id,
            self.seed,
            noise_profile=self.noise_profile,
        )
        self.model = mujoco.MjModel.from_xml_string(self.xml)
        self.data = mujoco.MjData(self.model)

        self.episode = uuid.uuid4().hex[:10]
        self.revision = 0
        self.unstable = False
        self.unstable_reason: str | None = None
        self._renderer: mujoco.Renderer | None = None

        self._rebuild_body_maps()
        self.sensors = SensorSuite(self)
        self.reset_scene(seed=self.seed, noise_profile=self.noise_profile)

    def _rebuild_body_maps(self) -> None:
        """Build geom/body lookup tables and assign robot geoms to group 2 for zero self-occlusion raycasts."""
        self._geom_to_ref: dict[int, str] = {}
        for obj in self.meta["objects"]:
            gid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_GEOM, obj["geom"])
            if gid >= 0:
                self._geom_to_ref[gid] = obj["ref"]
        self._obstacle_gids: dict[int, str] = {}
        for obs in self.meta["obstacles"]:
            gid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_GEOM, obs["ref"])
            if gid >= 0:
                self._obstacle_gids[gid] = obs["ref"]

        self._left_pad_gid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_GEOM, "left_finger_pad")
        self._right_pad_gid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_GEOM, "right_finger_pad")
        self._left_pad_gids = {
            gid
            for name in ("left_finger_pad", "left_finger_pad_r")
            if (gid := mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_GEOM, name)) >= 0
        }
        self._right_pad_gids = {
            gid
            for name in ("right_finger_pad", "right_finger_pad_r")
            if (gid := mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_GEOM, name)) >= 0
        }
        self._palm_gid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_GEOM, "gripper_palm")
        self._ee_site_id = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_SITE, "ee_site")
        self._ee_ray_site_id = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_SITE, "ee_ray_site")

        self._arm_body_ids: set[int] = set()
        for bname in (
            "arm_base",
            "shoulder_turret",
            "upper_arm",
            "forearm",
            "wrist_pitch_body",
            "wrist_roll_body",
            "left_finger_body",
            "right_finger_body",
        ):
            bid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_BODY, bname)
            if bid >= 0:
                self._arm_body_ids.add(bid)

        self._chassis_body_ids: set[int] = set()
        for bname in self.spec.get("chassis_body_names", []):
            bid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_BODY, bname)
            if bid >= 0:
                self._chassis_body_ids.add(bid)

        self._robot_body_ids: set[int] = self._arm_body_ids | self._chassis_body_ids
        # Assign all geoms belonging to the robot hierarchy to geomgroup 2 (rendered normally, excluded from LiDAR/rangefinder rays)
        for gid in range(int(self.model.ngeom)):
            bid = int(self.model.geom_bodyid[gid])
            if bid in self._robot_body_ids:
                self.model.geom_group[gid] = 2

    @property
    def observation_id(self) -> str:
        return f"{self.episode}:{self.revision}"

    def _bump_revision(self) -> None:
        self.revision += 1

    def _set_joint_qpos_and_ctrl(self, joint_name: str, value: float) -> None:
        jid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_JOINT, joint_name)
        if jid >= 0:
            adr = int(self.model.jnt_qposadr[jid])
            self.data.qpos[adr] = float(value)
        act_name = f"act_{joint_name}"
        aid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_ACTUATOR, act_name)
        if aid >= 0:
            self.data.ctrl[aid] = float(value)

    def _set_actuator_ctrl(self, joint_name: str, value: float) -> None:
        aid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_ACTUATOR, f"act_{joint_name}")
        if aid >= 0:
            self.data.ctrl[aid] = float(value)

    def _zero_wheels(self) -> None:
        for wj in self.spec.get("wheel_joints", []):
            self._set_actuator_ctrl(wj, 0.0)

    def _get_joint_qpos(self, joint_name: str) -> float:
        jid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_JOINT, joint_name)
        return float(self.data.qpos[int(self.model.jnt_qposadr[jid])])

    def _get_joint_qvel(self, joint_name: str) -> float:
        jid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_JOINT, joint_name)
        return float(self.data.qvel[int(self.model.jnt_dofadr[jid])])

    def reset_scene(self, seed: int | None = None, noise_profile: str | None = None) -> None:
        need_rebuild = False
        if seed is not None and int(seed) != self.seed:
            self.seed = int(seed)
            need_rebuild = True
        if noise_profile is not None:
            new_prof = get_noise_profile(noise_profile)
            if new_prof.id != self.noise_profile:
                self.noise = new_prof
                self.noise_profile = new_prof.id
                need_rebuild = True
        self._noise_rng = random.Random(self.seed * 7919 + 17)

        if need_rebuild:
            self.xml, self.meta = build_scene_xml(
                self.robot_id,
                self.scene_id,
                self.seed,
                noise_profile=self.noise_profile,
            )
            self.model = mujoco.MjModel.from_xml_string(self.xml)
            self.data = mujoco.MjData(self.model)
            self._close_renderer()
            self._rebuild_body_maps()
        else:
            mujoco.mj_resetData(self.model, self.data)

        self.episode = uuid.uuid4().hex[:10]
        self.revision = 0
        self.unstable = False
        self.unstable_reason = None
        self._egocentric_slam_grid: dict[tuple[int, int], float] = {}
        self.sensors.reset()

        # Set home arm pose and open gripper (for manipulators)
        if self.spec.get("has_manipulator", True):
            for jname, qval in zip(self.spec["arm_joints"], self.spec["home_arm_qpos"]):
                self._set_joint_qpos_and_ctrl(jname, qval)
            for gj in self.spec.get("gripper_joints", []):
                self._set_joint_qpos_and_ctrl(gj, 0.032)

        # Set nominal standing leg pose (for biomimetic quadruped)
        for jname, qval in (self.spec.get("nominal_leg_qpos") or {}).items():
            self._set_joint_qpos_and_ctrl(jname, qval)

        self._zero_wheels()

        mujoco.mj_forward(self.model, self.data)
        settle_dur = 0.45 if self.spec.get("locomotion_mode") == "quadruped_gait" else 0.35
        self.step_sim(settle_dur)
        self._bump_revision()

    def reset_robot_pose(self) -> None:
        """Smoothly return robot arm/legs to nominal pose without resetting world objects."""
        self._zero_wheels()
        if self.spec.get("has_manipulator", True):
            targets = dict(zip(self.spec["arm_joints"], self.spec["home_arm_qpos"]))
            for gj in self.spec.get("gripper_joints", []):
                targets[gj] = 0.032
            self.move_joints(targets, duration_s=0.8)
        elif self.spec.get("nominal_leg_qpos"):
            self.move_joints(dict(self.spec["nominal_leg_qpos"]), duration_s=0.6)

    def tuck_arm_preserve_gripper(
        self,
        *,
        duration_s: float | None = None,
        on_frame: Any = None,
    ) -> dict[str, Any]:
        """Smoothly raise/tuck arm to safe transit posture WITHOUT opening the gripper."""
        self._zero_wheels()
        if not self.spec.get("has_manipulator", True):
            return {
                "ok": True,
                "tucked": True,
                "carrying_before": None,
                "carrying_after": None,
                "payload_dropped": False,
                "dropped_object": None,
            }
        tac_before = self.read_tactile()
        carrying_before = tac_before.get("bilateral_held")
        dur = float(duration_s) if duration_s is not None else (1.45 if carrying_before else 0.65)
        targets = dict(zip(self.spec["arm_joints"], self.spec["home_arm_qpos"]))
        if carrying_before is not None:
            # Keep fingers continuously clamped at ctrl=0.0 (NEVER re-interpolate from qpos, which would unload force to 0N!)
            self._set_actuator_ctrl("finger_left", 0.0)
            self._set_actuator_ctrl("finger_right", 0.0)
            cur_q = {j: self._get_joint_qpos(j) for j in self.spec["arm_joints"]}
            cur_ee_z = float(self.ee_position()[2])
            if self.spec.get("has_torso_lift") and (
                cur_q.get("torso_lift", 0.0) > 0.08 or cur_ee_z > 0.44
            ):
                # Stage 1 (lift-arm over table/nightstand): ensure tucked-arm height stays strictly above
                # the current grasp elevation (`home_ee_z ≈ 0.31 + torso_lift`) while retracting horizontally
                # so the held cup clears the 0.52m nightstand / 0.72m desk lip without scraping!
                lift_lo, lift_hi = self.spec["joint_limits"]["torso_lift"]
                needed_lift = max(cur_q.get("torso_lift", 0.0), cur_ee_z - 0.30, 0.24)
                safe_lift = min(lift_hi, max(lift_lo, needed_lift))
                if safe_lift > cur_q.get("torso_lift", 0.0) + 0.03:
                    # Pure vertical lift first to guarantee clearance above tabletop before elbow folds inward
                    self.move_joints({"torso_lift": safe_lift}, duration_s=0.45, on_frame=on_frame)
                stage1 = dict(targets)
                stage1["torso_lift"] = safe_lift
                self.move_joints(stage1, duration_s=0.80, on_frame=on_frame)
                # Stage 2: now retracted over chassis footprint, smoothly lower torso_lift to cruise height
                dur = 0.85
            elif "shoulder_lift" in targets:
                # Two-stage gentle lift first to avoid jerking a held block horizontally out of the pads
                mid = dict(cur_q)
                mid["shoulder_lift"] = max(cur_q["shoulder_lift"] - 0.35, float(targets["shoulder_lift"]))
                self.move_joints(mid, duration_s=0.45, on_frame=on_frame)
                dur = max(0.85, dur - 0.35)
        res = self.move_joints(targets, duration_s=dur, on_frame=on_frame)
        if carrying_before is not None:
            # Brief settle + firm clamp verification to eliminate transient unloading false drops
            self._set_actuator_ctrl("finger_left", 0.0)
            self._set_actuator_ctrl("finger_right", 0.0)
            self.step_sim(0.06)
        tac_after = self.read_tactile()
        carrying_after = tac_after.get("bilateral_held")
        payload_dropped = bool(carrying_before is not None and carrying_after is None)
        res["tucked"] = True
        res["carrying_before"] = carrying_before
        res["carrying_after"] = carrying_after
        res["payload_dropped"] = payload_dropped
        res["dropped_object"] = carrying_before if payload_dropped else None
        return res

    def _check_stability(self) -> bool:
        if not (np.all(np.isfinite(self.data.qpos)) and np.all(np.isfinite(self.data.qvel))):
            self.unstable = True
            self.unstable_reason = "non_finite_state"
            return False
        if float(np.max(np.abs(self.data.qvel))) > 80.0:
            self.unstable = True
            self.unstable_reason = "excessive_velocity_divergence"
            return False
        return True

    def step_sim(self, duration_s: float, on_frame: Any = None, frame_stride: int = 25) -> int:
        dt = float(self.model.opt.timestep)
        steps = max(1, int(round(duration_s / dt)))
        sensor_stride = 5
        for i in range(steps):
            mujoco.mj_step(self.model, self.data)
            if not self._check_stability():
                return i + 1
            if (i + 1) % sensor_stride == 0 or i == steps - 1:
                self.sensors.on_physics_step(dt * sensor_stride)
            if on_frame is not None and (i + 1) % frame_stride == 0:
                on_frame(self)
        return steps

    def inject_disturbance(
        self,
        body_name: str,
        force_xyz: tuple[float, float, float],
        *,
        duration_s: float = 0.12,
    ) -> dict[str, Any]:
        """Apply a real physical external force impulse (for chaos & mid-task disturbance testing)."""
        bid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_BODY, body_name)
        if bid < 0:
            raise ValueError(f"Unknown body '{body_name}'")
        fx, fy, fz = float(force_xyz[0]), float(force_xyz[1]), float(force_xyz[2])
        self.data.xfrc_applied[bid, :3] = [fx, fy, fz]
        try:
            self.step_sim(max(0.02, float(duration_s)))
        finally:
            self.data.xfrc_applied[bid, :] = 0.0
        self.step_sim(0.10)
        self._bump_revision()
        return {
            "ok": not self.unstable,
            "body": body_name,
            "force_xyz": [fx, fy, fz],
            "duration_s": round(float(duration_s), 3),
            "body_pos": [round(v, 4) for v in self.body_position(body_name)],
        }

    def ee_position(self) -> list[float]:
        if self._ee_site_id < 0:
            bp = self.base_pose()
            return [bp["x"], bp["y"], bp["z"]]
        p = self.data.site_xpos[self._ee_site_id]
        return [float(p[0]), float(p[1]), float(p[2])]

    def base_pose(self) -> dict[str, float]:
        if not self.spec["has_mobile_base"]:
            mx, my, mz = self.meta["mount_pos"]
            return {"x": round(mx, 4), "y": round(my, 4), "z": round(mz, 4), "roll": 0.0, "pitch": 0.0, "yaw": 0.0}
        bname = self.spec.get("base_body_name", "rover_chassis")
        bid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_BODY, bname)
        pos = self.data.xpos[bid]
        quat = self.data.xquat[bid]
        roll, pitch, yaw = _quat_to_rpy(quat)
        return {
            "x": round(float(pos[0]), 4),
            "y": round(float(pos[1]), 4),
            "z": round(float(pos[2]), 4),
            "roll": round(roll, 4),
            "pitch": round(pitch, 4),
            "yaw": round(yaw, 4),
        }

    def body_position(self, body_name: str) -> list[float]:
        bid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_BODY, body_name)
        p = self.data.xpos[bid]
        return [float(p[0]), float(p[1]), float(p[2])]

    def body_speed(self, body_name: str) -> float:
        bid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_BODY, body_name)
        cvel = np.zeros(6, dtype=float)
        mujoco.mj_objectVelocity(self.model, self.data, mujoco.mjtObj.mjOBJ_BODY, bid, cvel, 0)
        return float(np.linalg.norm(cvel[3:6]))

    def gripper_opening_m(self) -> float:
        if not self.spec.get("has_manipulator", True):
            return 0.0
        fl = self._get_joint_qpos("finger_left")
        fr = self._get_joint_qpos("finger_right")
        return round(0.008 + fl + fr, 4)

    def read_tactile(self) -> dict[str, Any]:
        pads = {
            "left_pad": {"gids": self._left_pad_gids, "force": 0.0, "objs": set()},
            "right_pad": {"gids": self._right_pad_gids, "force": 0.0, "objs": set()},
            "palm": {"gids": ({self._palm_gid} if self._palm_gid >= 0 else set()), "force": 0.0, "objs": set()},
        }
        obstacle_contacts: list[str] = []
        chassis_contacts: list[str] = []
        arm_obstacle_contacts: list[str] = []
        chassis_impact_n = 0.0
        wrench = np.zeros(6, dtype=float)

        traversable_tokens = ("floor", "rug", "ramp", "plateau", "mud", "terrain_base")
        solid_tokens = ("wall", "shelf", "bed_", "desk", "wardrobe", "chair", "boulder", "nightstand", "clutter")
        for i in range(int(self.data.ncon)):
            con = self.data.contact[i]
            g1, g2 = int(con.geom1), int(con.geom2)
            mujoco.mj_contactForce(self.model, self.data, i, wrench)
            normal_f = abs(float(wrench[0]))

            for info in pads.values():
                if info["gids"] and (g1 in info["gids"] or g2 in info["gids"]):
                    other = g2 if g1 in info["gids"] else g1
                    info["force"] += normal_f
                    other_name = self._geom_to_ref.get(other) or mujoco.mj_id2name(self.model, mujoco.mjtObj.mjOBJ_GEOM, other) or f"geom_{other}"
                    info["objs"].add(other_name)

            b1 = int(self.model.geom_bodyid[g1])
            b2 = int(self.model.geom_bodyid[g2])
            g1_name = mujoco.mj_id2name(self.model, mujoco.mjtObj.mjOBJ_GEOM, g1) or ""
            g2_name = mujoco.mj_id2name(self.model, mujoco.mjtObj.mjOBJ_GEOM, g2) or ""
            # Quadruped feet stepping on low threshold/cobbles is valid traversal, not chassis collision
            if ("foot" in g1_name or "foot" in g2_name) and ("threshold" in g1_name or "threshold" in g2_name or "cobble" in g1_name or "cobble" in g2_name):
                continue

            is_ground_1 = any(tok in g1_name for tok in traversable_tokens)
            is_ground_2 = any(tok in g2_name for tok in traversable_tokens)
            is_solid_1 = (not is_ground_1) and ((g1 in self._obstacle_gids) or any(tok in g1_name for tok in solid_tokens))
            is_solid_2 = (not is_ground_2) and ((g2 in self._obstacle_gids) or any(tok in g2_name for tok in solid_tokens))

            if (is_solid_1 and b2 in self._arm_body_ids) or (is_solid_2 and b1 in self._arm_body_ids):
                obs_ref = self._obstacle_gids.get(g1) or self._obstacle_gids.get(g2) or (g1_name if is_solid_1 else g2_name) or "obstacle"
                if normal_f > 0.5:
                    if obs_ref not in arm_obstacle_contacts:
                        arm_obstacle_contacts.append(obs_ref)
                    if obs_ref not in obstacle_contacts:
                        obstacle_contacts.append(obs_ref)

            if (is_solid_1 and b2 in self._chassis_body_ids) or (is_solid_2 and b1 in self._chassis_body_ids):
                obs_ref = self._obstacle_gids.get(g1) or self._obstacle_gids.get(g2) or (g1_name if is_solid_1 else g2_name) or "obstacle"
                # Ignore wheels rolling over tiny low cobbles/threshold steps (<2cm) unless torso/bumper collides
                if obs_ref == "threshold_step" and ("wheel" in g1_name or "wheel" in g2_name or "foot" in g1_name or "foot" in g2_name):
                    continue
                if normal_f > 1.0:
                    chassis_impact_n = max(chassis_impact_n, normal_f)
                    if obs_ref not in chassis_contacts:
                        chassis_contacts.append(obs_ref)
                    if obs_ref not in obstacle_contacts:
                        obstacle_contacts.append(obs_ref)

        out: dict[str, Any] = {}
        max_f = 0.0
        for key, info in pads.items():
            f_val = round(info["force"], 3)
            max_f = max(max_f, f_val)
            out[key] = {
                "touched": f_val > 0.05,
                "force_N": f_val,
                "contacted_objects": sorted(info["objs"]),
            }
        left_set = set(out["left_pad"]["contacted_objects"])
        right_set = set(out["right_pad"]["contacted_objects"])
        graspable_refs = {o["ref"] for o in self.meta["objects"]}
        bilateral_objs = sorted((left_set & right_set) & graspable_refs)
        out["any_contact"] = max_f > 0.05
        out["max_force_N"] = round(max_f, 3)
        out["bilateral_held"] = bilateral_objs[0] if bilateral_objs else None
        out["obstacle_contacts"] = obstacle_contacts
        out["arm_obstacle_contacts"] = arm_obstacle_contacts
        out["chassis_contacts"] = chassis_contacts
        out["chassis_impact_N"] = round(chassis_impact_n, 2)
        return out

    def raycast_down_from_ee(self) -> dict[str, Any]:
        """Real wrist/belly downward laser rangefinder (excludes all robot geoms in group 2)."""
        if self._ee_site_id < 0:
            return {"distance_m": None, "surface_type": "none", "hit_geom": None}
        direction = np.array([0.0, 0.0, -1.0], dtype=float)
        geomgroup = np.array([1, 1, 0, 0, 0, 0], dtype=np.uint8)
        geomid = np.array([-1], dtype=np.int32)
        ee_p = self.data.site_xpos[self._ee_site_id].copy()
        start = np.array([ee_p[0], ee_p[1], ee_p[2] - 0.008], dtype=float)
        dist = float(mujoco.mj_ray(self.model, self.data, start, direction, geomgroup, 1, -1, geomid))
        hit_gid = int(geomid[0])
        if dist < 0 or hit_gid < 0:
            return {"distance_m": None, "surface_type": "none", "hit_geom": None}
        gname = mujoco.mj_id2name(self.model, mujoco.mjtObj.mjOBJ_GEOM, hit_gid) or ""
        if hit_gid in self._geom_to_ref:
            stype = "graspable_object"
            label = self._geom_to_ref[hit_gid]
        elif hit_gid in self._obstacle_gids:
            stype = "obstacle"
            label = self._obstacle_gids[hit_gid]
        elif any(k in gname for k in ("table", "desk", "nightstand")):
            stype = "table_surface"
            label = gname
        elif any(k in gname for k in ("floor", "rug", "terrain", "plateau", "ramp")):
            stype = "floor"
            label = gname
        else:
            stype = "structure"
            label = gname
        return {
            "distance_m": round(dist + 0.008, 4),
            "surface_type": stype,
            "hit_geom": label,
            "surface_z_est_m": round(float(ee_p[2]) - (dist + 0.008), 4),
        }

    def _chassis_edge_distance(self, bearing_deg: float) -> float:
        """Exact ray distance from chassis center to the rectangular chassis+tire footprint edge."""
        loco = str(self.spec.get("locomotion_mode") or "fixed")
        if loco == "skid_4w_lift":
            half_x, half_y = 0.205, 0.228
        elif loco == "diff_2w":
            half_x, half_y = 0.230, 0.235
        else:
            half_x, half_y = 0.16, 0.20
        rad = math.radians(bearing_deg)
        sx = abs(math.sin(rad))
        cy = abs(math.cos(rad))
        rx = half_x / max(sx, 1e-4)
        ry = half_y / max(cy, 1e-4)
        return min(0.29, rx, ry)

    def _lidar_planes_and_held(self) -> tuple[list[tuple[np.ndarray, float, float | None]], str | None]:
        """Build multi-plane raycast origins (chassis-centered for wheeled bases so side/rear wheels have zero blind spots)."""
        bp = self.base_pose()
        yaw = bp["yaw"]
        fwd_x = -math.sin(yaw)
        fwd_y = math.cos(yaw)
        is_quad = self.spec.get("locomotion_mode") == "quadruped_gait"
        is_wheeled = bool(self.spec.get("has_mobile_base") and not is_quad)
        scan_z = bp["z"] + (-0.10 if is_quad else 0.04)

        held_ref: str | None = None
        if self.spec.get("has_manipulator", True):
            held_ref = self.read_tactile().get("bilateral_held")

        if is_wheeled:
            # All robot chassis & wheel geoms live in geomgroup 2 (excluded from mj_ray), so center-mounted
            # multi-plane LiDAR has zero self-occlusion and sees clutter right next to front/rear wheels.
            cx, cy = bp["x"], bp["y"]
            planes: list[tuple[np.ndarray, float, float | None]] = [
                (np.array([cx, cy, max(0.14, scan_z)], dtype=float), -0.015, None),
                (np.array([cx, cy, 0.032], dtype=float), 0.0, None),
            ]
            if self.spec.get("has_torso_lift"):
                # Mid-body / tucked-arm envelope plane (z=0.43m): detects chair seats & furniture ledges
                planes.append((np.array([cx, cy, 0.43], dtype=float), 0.0, None))
                # Upper mast plane (z=0.70m): subtract real mast forward envelope (0.08m) so robot docks smoothly to desks
                planes.append((np.array([cx, cy, 0.70], dtype=float), 0.0, 0.08))
        else:
            origin_offset = 0.22 if self.spec["has_mobile_base"] else 0.06
            ox = bp["x"] + fwd_x * origin_offset
            oy = bp["y"] + fwd_y * origin_offset
            planes = [
                (np.array([ox, oy, max(0.14, scan_z)], dtype=float), -0.02, 0.0),
            ]
        return planes, held_ref

    def _cast_lidar_bearing(
        self,
        deg: float,
        yaw: float,
        planes: list[tuple[np.ndarray, float, float | None]],
        held_ref: str | None,
    ) -> tuple[float, str, str] | None:
        geomgroup = np.array([1, 1, 0, 0, 0, 0], dtype=np.uint8)
        traversable_tokens = ("floor", "rug", "ramp", "plateau", "mud", "terrain_base")
        solid_tokens = ("shelf", "bed_", "desk", "wardrobe", "chair", "boulder", "nightstand", "clutter")
        ang = yaw + math.radians(deg)
        edge_bias = self._chassis_edge_distance(deg)
        best_hit: tuple[float, str, str] | None = None
        for origin, dz, fixed_bias in planes:
            dvec = np.array([-math.sin(ang), math.cos(ang), dz], dtype=float)
            dvec = dvec / np.linalg.norm(dvec)
            ray_orig = origin.copy()
            accum_dist = 0.0
            hit_gid = -1
            # Step past any self-held payload inside the gripper self-filter box (up to 2 hops)
            for _ in range(2):
                geomid = np.array([-1], dtype=np.int32)
                step_d = float(mujoco.mj_ray(self.model, self.data, ray_orig, dvec, geomgroup, 1, -1, geomid))
                gid = int(geomid[0])
                if step_d < 0 or gid < 0:
                    hit_gid = -1
                    break
                accum_dist += step_d
                gname_tmp = self._geom_to_ref.get(gid)
                if held_ref is not None and gname_tmp == held_ref and accum_dist < 0.45:
                    ray_orig = ray_orig + dvec * (step_d + 0.03)
                    accum_dist += 0.03
                    continue
                hit_gid = gid
                break
            if hit_gid < 0:
                continue
            bias = edge_bias if fixed_bias is None else float(fixed_bias)
            dist = max(0.02, accum_dist - bias) if bias > 0.0 else accum_dist
            gname = (
                self._geom_to_ref.get(hit_gid)
                or self._obstacle_gids.get(hit_gid)
                or mujoco.mj_id2name(self.model, mujoco.mjtObj.mjOBJ_GEOM, hit_gid)
                or "surface"
            )
            is_ground = any(t in gname for t in traversable_tokens)
            stype = (
                "object"
                if hit_gid in self._geom_to_ref
                else (
                    "surface"
                    if is_ground
                    else (
                        "obstacle"
                        if (hit_gid in self._obstacle_gids or any(t in gname for t in solid_tokens))
                        else ("wall" if "wall" in gname else "surface")
                    )
                )
            )
            if best_hit is None:
                best_hit = (dist, stype, gname)
            elif best_hit[1] == "surface" and stype != "surface":
                best_hit = (dist, stype, gname)
            elif (stype != "surface" or best_hit[1] == "surface") and dist < best_hit[0]:
                best_hit = (dist, stype, gname)
        return best_hit

    def rear_clearance_m(self) -> float:
        """Minimum real obstacle clearance across the rear-bumper corridor (-150..180..+150 deg) for safe reversing."""
        if not self.spec.get("has_mobile_base"):
            return 0.0
        bp = self.base_pose()
        planes, held_ref = self._lidar_planes_and_held()
        min_d = 3.5
        for deg in (-150.0, -165.0, 180.0, 165.0, 150.0):
            hit = self._cast_lidar_bearing(deg, bp["yaw"], planes, held_ref)
            if hit is not None and hit[1] != "surface":
                min_d = min(min_d, hit[0])
        return round(min_d, 3)

    def onboard_lidar_fan(self) -> list[dict[str, Any]]:
        """17-beam 240-deg multi-plane LiDAR fan (-120..+120 deg, zero self-occlusion + NoiseProfile).

        Wheeled bases cast from chassis center across low bumper (z=0.032m), main chassis (z>=0.14m),
        mid-arm (z=0.43m) and mast (z=0.70m) planes, subtracting the true directional chassis footprint
        so side/rear wheels never have blind spots against slippers, books, or chair legs.
        """
        bp = self.base_pose()
        yaw = bp["yaw"]
        planes, held_ref = self._lidar_planes_and_held()
        sectors = []
        for deg in (-120, -105, -90, -75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75, 90, 105, 120):
            if self.noise.lidar_dropout_prob > 0.0 and self._noise_rng.random() < self.noise.lidar_dropout_prob:
                sectors.append({"bearing_deg": deg, "distance_m": None, "type": "dropout", "hit": None})
                continue
            best_hit = self._cast_lidar_bearing(float(deg), yaw, planes, held_ref)
            if best_hit is None:
                sectors.append({"bearing_deg": deg, "distance_m": None, "type": "clear", "hit": None})
            else:
                dist, stype, gname = best_hit
                if self.noise.lidar_sigma_m > 0.0:
                    dist = max(0.02, dist + self._noise_rng.gauss(0.0, self.noise.lidar_sigma_m))
                sectors.append({"bearing_deg": deg, "distance_m": round(dist, 3), "type": stype, "hit": gname})
        return sectors

    def move_joints(self, joint_targets: dict[str, float], duration_s: float = 0.7, on_frame: Any = None) -> dict[str, Any]:
        """Interpolate arm/gripper/leg joint targets smoothly with real physics integration."""
        start_vals = {}
        clamped = {}
        limits = self.spec["joint_limits"]
        for jname, target in joint_targets.items():
            if jname not in limits:
                raise ValueError(f"Unknown joint '{jname}'")
            lo, hi = limits[jname]
            val = float(target)
            if val < lo - 1e-4 or val > hi + 1e-4:
                raise ValueError(f"Joint '{jname}' target {val} outside limits [{lo}, {hi}]")
            if jname in ("finger_left", "finger_right") and val <= 0.001:
                # Never jump finger ctrl UP to displaced qpos when already clamping an object!
                aid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_ACTUATOR, f"act_{jname}")
                cur_ctrl = float(self.data.ctrl[aid]) if aid >= 0 else self._get_joint_qpos(jname)
                start_vals[jname] = min(cur_ctrl, self._get_joint_qpos(jname))
            else:
                start_vals[jname] = self._get_joint_qpos(jname)
            clamped[jname] = max(lo, min(hi, val))

        dt = float(self.model.opt.timestep)
        steps = max(10, int(round(max(0.12, float(duration_s)) / dt)))
        settle_steps = 45
        for i in range(steps):
            alpha = 0.5 - 0.5 * math.cos(math.pi * (i + 1) / steps)
            for jname, target in clamped.items():
                interp = start_vals[jname] + alpha * (target - start_vals[jname])
                self._set_actuator_ctrl(jname, interp)
            mujoco.mj_step(self.model, self.data)
            if not self._check_stability():
                self._bump_revision()
                return {"ok": False, "unstable": True, "reason": self.unstable_reason}
            if on_frame is not None and (i + 1) % 30 == 0:
                on_frame(self)

        for _ in range(settle_steps):
            mujoco.mj_step(self.model, self.data)
            if not self._check_stability():
                self._bump_revision()
                return {"ok": False, "unstable": True, "reason": self.unstable_reason}

        self._bump_revision()
        if on_frame is not None:
            on_frame(self)
        return {
            "ok": True,
            "ee_position": [round(v, 4) for v in self.ee_position()],
            "joints": {j: round(self._get_joint_qpos(j), 4) for j in clamped},
        }

    def move_ee_cartesian(
        self,
        x: float,
        y: float,
        z: float,
        *,
        duration_s: float = 0.8,
        keep_vertical: bool = True,
        on_frame: Any = None,
    ) -> dict[str, Any]:
        """Solve real articulated DLS IK (including torso_lift when present) under MuJoCo physics."""
        if not self.spec.get("has_manipulator", True):
            return {"ok": False, "ik_failed": True, "reason": f"Robot '{self.robot_id}' has no manipulator arm."}
        self._zero_wheels()

        overrides = None
        if self.spec.get("has_torso_lift"):
            lo_t, hi_t = self.spec["joint_limits"]["torso_lift"]
            # Smart torso seed so both floor (z=0.02m) and desk (z=0.75m) converge cleanly
            seeded_lift = max(lo_t, min(hi_t, float(z) - 0.16))
            overrides = {"torso_lift": seeded_lift}

        ik = solve_arm_ik(
            self.model,
            self.data,
            self.spec["arm_joints"],
            (float(x), float(y), float(z)),
            target_tool_z=(0.0, 0.0, -1.0) if keep_vertical else None,
            joint_limits=self.spec.get("joint_limits"),
            initial_qpos_overrides=overrides,
        )
        if not ik["ok"] and overrides is not None:
            # Retry from current torso position as fallback
            ik = solve_arm_ik(
                self.model,
                self.data,
                self.spec["arm_joints"],
                (float(x), float(y), float(z)),
                target_tool_z=(0.0, 0.0, -1.0) if keep_vertical else None,
                joint_limits=self.spec.get("joint_limits"),
            )
        if not ik["ok"]:
            return {
                "ok": False,
                "ik_failed": True,
                "position_error_m": ik["position_error_m"],
                "achieved_pos": ik["achieved_pos"],
            }
        # Clamp IK outputs strictly inside joint_limits to prevent sub-milliradian float overshoot errors
        jlimits = self.spec.get("joint_limits") or {}
        clamped_targets: dict[str, float] = {}
        for jname, val in ik["joint_targets"].items():
            fval = float(val)
            if jname in jlimits:
                lo, hi = jlimits[jname]
                fval = max(float(lo), min(float(hi), fval))
            clamped_targets[jname] = fval
        res = self.move_joints(clamped_targets, duration_s=duration_s, on_frame=on_frame)
        res["ik_error_m"] = ik["position_error_m"]
        res["achieved_ee"] = [round(v, 4) for v in self.ee_position()]
        res["target_ee"] = [round(float(x), 4), round(float(y), 4), round(float(z), 4)]
        return res

    def set_gripper(self, open_gripper: bool, on_frame: Any = None) -> dict[str, Any]:
        if not self.spec.get("has_manipulator", True):
            return {"ok": False, "reason": f"Robot '{self.robot_id}' has no gripper."}
        target = 0.034 if open_gripper else 0.0
        dur = 0.45 if open_gripper else 0.55
        res = self.move_joints({"finger_left": target, "finger_right": target}, duration_s=dur, on_frame=on_frame)
        res["gripper_open"] = bool(open_gripper)
        res["opening_m"] = self.gripper_opening_m()
        res["tactile"] = self.read_tactile()
        return res

    def _drive_quadruped_gait(
        self,
        linear_m_s: float,
        angular_rad_s: float,
        duration_s: float = 0.8,
        on_frame: Any = None,
        *,
        stop_on_impact: bool = True,
    ) -> dict[str, Any]:
        """Real 12-DOF CPG diagonal trot gait under MuJoCo gravity, friction & IMU posture feedback."""
        lin = max(-0.45, min(0.45, float(linear_m_s)))
        ang = max(-1.1, min(1.1, float(angular_rad_s)))
        dur = max(0.25, float(duration_s))

        start_pose = self.base_pose()
        self.sensors.consume_window_shock()
        dt = float(self.model.opt.timestep)
        total_steps = max(40, int(round(dur / dt)))
        freq_hz = 2.4
        nom_thigh = 0.65
        nom_calf = -1.30

        # Map commanded body velocity into per-side stride amplitude (real frictional propulsion!)
        # Keep stride moderate and swing lift generous so 12-DOF feet clear thresholds & rubble cleanly.
        base_stride = max(-0.18, min(0.18, lin * 0.48))
        turn_diff = max(-0.16, min(0.16, ang * 0.20))
        left_stride = max(-0.20, min(0.20, base_stride - turn_diff))
        right_stride = max(-0.20, min(0.20, base_stride + turn_diff))
        swing_lift = 0.46 if (abs(lin) > 0.03 or abs(ang) > 0.05) else 0.0

        impact_stopped = False
        tipped_over = False
        impact_targets: list[str] = []
        max_impact_n = 0.0
        sensor_stride = 5

        for step_idx in range(total_steps):
            t_loc = step_idx * dt
            # Smooth envelope at start/end so gait starts & stops gently without stumbling
            ramp = min(1.0, t_loc / 0.14, max(0.0, (dur - t_loc) / 0.14))
            phase = 2.0 * math.pi * freq_hz * t_loc
            bp = self.base_pose()
            tilt_mag = max(abs(bp["roll"]), abs(bp["pitch"]))
            # Automatic posture-protective slowdown on steep slopes / rubble bumps
            tilt_scale = 0.25 if tilt_mag > 0.28 else (0.65 if tilt_mag > 0.16 else 1.0)
            roll_corr = max(-0.20, min(0.20, -0.45 * bp["roll"]))
            pitch_corr = max(-0.16, min(0.16, -0.35 * bp["pitch"]))
            calf_roll_comp = max(-0.18, min(0.18, 0.45 * bp["roll"]))
            calf_pitch_comp = max(-0.18, min(0.18, -0.45 * bp["pitch"]))

            for leg, hx, hy in QUAD_LEGS:
                is_pair_a = leg in ("fl", "rr")
                ph = phase if is_pair_a else (phase + math.pi)
                s = math.sin(ph)
                c = math.cos(ph)
                stride = (left_stride if hx < 0 else right_stride) * ramp * tilt_scale
                if self.noise.gait_disturbance_scale > 0.0:
                    stride *= 1.0 + self._noise_rng.uniform(-self.noise.gait_disturbance_scale, self.noise.gait_disturbance_scale)

                # axis="-1 0 0": +thigh swings foot toward -Y (backward), -thigh swings toward +Y (forward).
                # Stance (s <= 0, cos: -1 -> +1): foot sweeps +Y -> -Y to push trunk forward (+Y).
                # Swing  (s > 0,  cos: +1 -> -1): foot lifts (calf flexes negative) & swings -Y -> +Y.
                lift = swing_lift * ramp * max(0.0, s)
                stance_roll = calf_roll_comp if hx > 0 else -calf_roll_comp
                stance_pitch = calf_pitch_comp if hy > 0 else -calf_pitch_comp
                thigh_cmd = nom_thigh + stride * c + (pitch_corr if hy > 0 else -pitch_corr) - 0.12 * lift
                calf_cmd = nom_calf - 1.45 * lift + (stance_roll + stance_pitch) * (1.0 if s <= 0 else 0.25)
                hip_cmd = roll_corr * (1.0 if hx < 0 else -1.0)
                if abs(ang) > 0.15:
                    # Slight front/rear hip yaw assist during in-place turns (+ang = CCW)
                    yaw_hip = max(-0.14, min(0.14, -ang * 0.12 * ramp * c))
                    hip_cmd += yaw_hip if hy > 0 else -yaw_hip

                self._set_actuator_ctrl(f"{leg}_hip", max(-0.42, min(0.42, hip_cmd)))
                self._set_actuator_ctrl(f"{leg}_thigh", max(-1.1, min(1.7, thigh_cmd)))
                self._set_actuator_ctrl(f"{leg}_calf", max(-2.15, min(-0.45, calf_cmd)))

            mujoco.mj_step(self.model, self.data)
            if not self._check_stability():
                break
            if (step_idx + 1) % sensor_stride == 0:
                self.sensors.on_physics_step(dt * sensor_stride)
            if (step_idx + 1) % 40 == 0:
                bp_chk = self.base_pose()
                if abs(bp_chk["roll"]) > 0.85 or abs(bp_chk["pitch"]) > 0.85:
                    tipped_over = True
                    break
                tac = self.read_tactile()
                if tac["chassis_contacts"]:
                    for t in tac["chassis_contacts"]:
                        if t not in impact_targets:
                            impact_targets.append(t)
                    max_impact_n = max(max_impact_n, float(tac["chassis_impact_N"]))
                    if stop_on_impact and abs(lin) >= 0.05 and max_impact_n >= 12.0:
                        impact_stopped = True
                        break
            if on_frame is not None and (step_idx + 1) % 35 == 0:
                on_frame(self)

        # Return smoothly to nominal 4-foot stance
        for jname, qval in (self.spec.get("nominal_leg_qpos") or {}).items():
            self._set_actuator_ctrl(jname, qval)
        self.step_sim(0.28, on_frame=on_frame, frame_stride=40)
        self._bump_revision()

        end_pose = self.base_pose()
        dist_moved = math.hypot(end_pose["x"] - start_pose["x"], end_pose["y"] - start_pose["y"])
        shock_info = self.sensors.consume_window_shock()
        chassis_blocked = bool(impact_stopped or tipped_over)
        return {
            "ok": (not self.unstable) and (not chassis_blocked),
            "unstable": self.unstable,
            "locomotion_mode": "quadruped_gait",
            "tipped_over": tipped_over,
            "chassis_blocked": chassis_blocked,
            "stalled": False,
            "impact_stopped": impact_stopped,
            "impact_targets": impact_targets,
            "chassis_impact_N": round(max_impact_n, 2),
            "imu_shock": shock_info,
            "carrying_before": None,
            "carrying_after": None,
            "payload_dropped": False,
            "dropped_object": None,
            "start_pose": start_pose,
            "end_pose": end_pose,
            "distance_moved_m": round(dist_moved, 4),
            "yaw_delta_rad": round(end_pose["yaw"] - start_pose["yaw"], 4),
            "gait_cmd": {"linear_m_s": round(lin, 3), "angular_rad_s": round(ang, 3)},
        }

    def drive_wheels(
        self,
        linear_m_s: float,
        angular_rad_s: float,
        duration_s: float = 0.8,
        on_frame: Any = None,
        *,
        stop_on_impact: bool = True,
        stop_on_drop: bool = True,
    ) -> dict[str, Any]:
        """Drive mobile base (2WD diff, 4WD skid-steer, or 12-DOF quadruped gait) with closed-loop safety."""
        if not self.spec["has_mobile_base"]:
            raise ValueError(f"Robot '{self.robot_id}' has no mobile base.")

        mode = self.spec.get("locomotion_mode", "diff_2w")
        if mode == "quadruped_gait":
            return self._drive_quadruped_gait(
                linear_m_s,
                angular_rad_s,
                duration_s=duration_s,
                on_frame=on_frame,
                stop_on_impact=stop_on_impact,
            )

        r = float(self.spec["wheel_radius_m"])
        track = float(self.spec["wheel_track_m"]) * float(self.spec.get("skid_turn_gain", 1.0))
        lin = float(linear_m_s) * float(self.noise.wheel_slip_scale)
        ang = float(angular_rad_s)
        if self.noise.yaw_drift_rad_s > 0.0 and abs(lin) > 0.02:
            ang += self._noise_rng.gauss(0.0, self.noise.yaw_drift_rad_s)
        dur = max(0.1, float(duration_s))

        v_left = lin - 0.5 * track * ang
        v_right = lin + 0.5 * track * ang
        w_left = max(-8.0, min(8.0, v_left / r))
        w_right = max(-8.0, min(8.0, v_right / r))

        start_pose = self.base_pose()
        tac_start = self.read_tactile()
        carrying_before = tac_start.get("bilateral_held")
        initial_contacts = set(tac_start.get("chassis_contacts") or [])
        self.sensors.consume_window_shock()

        def _apply_wheel_scale(scale: float) -> None:
            for wj in self.spec.get("wheel_left_joints", ["wheel_left"]):
                self._set_actuator_ctrl(wj, w_left * scale)
            for wj in self.spec.get("wheel_right_joints", ["wheel_right"]):
                self._set_actuator_ctrl(wj, w_right * scale)

        # Real-physics trapezoidal velocity ramp when carrying a payload: eliminates step-jerk & abrupt-stop
        # inertial slip during 4WD skid-steer turns (especially for horizontal cylinders picked up off the floor).
        use_carry_ramp = bool(carrying_before is not None)
        ramp_s = min(0.16, dur * 0.35) if use_carry_ramp else 0.0
        if not use_carry_ramp:
            _apply_wheel_scale(1.0)

        elapsed = 0.0
        slice_s = 0.04 if use_carry_ramp else 0.08
        impact_stopped = False
        tipped_over = False
        payload_dropped = False
        dropped_object: str | None = None
        drop_miss_streak = 0
        rot_impact_streak = 0
        impact_targets: list[str] = []
        max_impact_n = 0.0

        while elapsed < dur and not self.unstable:
            chunk = min(slice_s, dur - elapsed)
            if use_carry_ramp:
                t_mid = elapsed + 0.5 * chunk
                if ramp_s > 1e-6 and t_mid < ramp_s:
                    scale = max(0.25, t_mid / ramp_s)
                elif ramp_s > 1e-6 and (dur - t_mid) < ramp_s:
                    scale = max(0.15, (dur - t_mid) / ramp_s)
                else:
                    scale = 1.0
                _apply_wheel_scale(scale)
            if carrying_before is not None and self.spec.get("has_manipulator", True):
                self._set_actuator_ctrl("finger_left", 0.0)
                self._set_actuator_ctrl("finger_right", 0.0)
            self.step_sim(chunk, on_frame=on_frame, frame_stride=30)
            elapsed += chunk
            bp_mid = self.base_pose()
            tilt_mid = max(abs(bp_mid["roll"]), abs(bp_mid["pitch"]))
            if tilt_mid > 0.85:
                tipped_over = True
                break
            tac = self.read_tactile()
            if tac["chassis_contacts"]:
                cur_targets = set(tac["chassis_contacts"])
                new_targets = cur_targets - initial_contacts
                for t in tac["chassis_contacts"]:
                    if t not in impact_targets:
                        impact_targets.append(t)
                cur_impact_n = float(tac["chassis_impact_N"])
                max_impact_n = max(max_impact_n, cur_impact_n)
                # Static-contact peel-off grace: if a tire was ALREADY resting gently against an obstacle
                # at t=0, allow up to 0.16s (<450N) for the wheel to roll AWAY from that same obstacle
                # without deadlocking; any NEW obstacle contact or sustained push still stops immediately.
                peeling_initial = (not new_targets) and (elapsed <= 0.16) and (cur_impact_n < 450.0)
                if stop_on_impact and not peeling_initial and abs(lin) >= 0.05 and cur_impact_n >= 10.0:
                    impact_stopped = True
                    break
                if stop_on_impact and not peeling_initial and abs(lin) < 0.05 and abs(ang) >= 0.15:
                    # Guard against grinding the chassis against tight furniture/clutter during in-place turns
                    if cur_impact_n >= 80.0:
                        impact_stopped = True
                        break
                    if cur_impact_n >= 22.0:
                        rot_impact_streak += 1
                        if rot_impact_streak >= 2:
                            impact_stopped = True
                            break
            else:
                initial_contacts.clear()
                rot_impact_streak = 0
            if tilt_mid > 0.22:
                # Real IMU anti-tip reflex (active during forward, reverse, and in-place skid turns!)
                impact_stopped = True
                if "tilt_guard" not in impact_targets:
                    impact_targets.append("tilt_guard")
                break
            if stop_on_drop and carrying_before is not None:
                if tac.get("bilateral_held") is None:
                    drop_miss_streak += 1
                    drop_limit = 5 if (mode == "skid_4w_lift" and use_carry_ramp) else (3 if mode == "skid_4w_lift" else 2)
                    if drop_miss_streak >= drop_limit:
                        payload_dropped = True
                        dropped_object = str(carrying_before)
                        break
                else:
                    drop_miss_streak = 0

        self._zero_wheels()
        self.step_sim(0.22, on_frame=on_frame, frame_stride=40)
        self._bump_revision()

        end_pose = self.base_pose()
        if max(abs(end_pose["roll"]), abs(end_pose["pitch"])) > 0.85:
            tipped_over = True
        carrying_after = self.read_tactile().get("bilateral_held")
        if (
            stop_on_drop
            and carrying_before is not None
            and carrying_after is None
            and self.spec.get("has_manipulator", True)
            and self.gripper_opening_m() > 0.014
        ):
            # Anti-bounce tactile verification: if jaws are still held open by the object (>14mm),
            # settle 80ms under firm clamp before declaring a drop (eliminates single-frame shock false positives).
            self._set_actuator_ctrl("finger_left", 0.0)
            self._set_actuator_ctrl("finger_right", 0.0)
            self.step_sim(0.08, on_frame=on_frame, frame_stride=40)
            carrying_after = self.read_tactile().get("bilateral_held")
        if stop_on_drop and carrying_before is not None:
            if carrying_after is not None:
                payload_dropped = False
                dropped_object = None
            else:
                payload_dropped = True
                dropped_object = str(carrying_before)

        dx = end_pose["x"] - start_pose["x"]
        dy = end_pose["y"] - start_pose["y"]
        dist_moved = math.hypot(dx, dy)
        expected_dist = abs(lin) * dur * 0.45
        stalled = bool(abs(lin) >= 0.10 and expected_dist >= 0.04 and dist_moved < min(0.015, expected_dist * 0.15))
        shock_info = self.sensors.consume_window_shock()
        chassis_blocked = bool(impact_stopped or tipped_over or (stalled and (impact_targets or shock_info["shock_detected"])))

        return {
            "ok": (not self.unstable) and (not chassis_blocked) and (not payload_dropped),
            "unstable": self.unstable,
            "locomotion_mode": mode,
            "tipped_over": tipped_over,
            "chassis_blocked": chassis_blocked,
            "stalled": stalled,
            "impact_stopped": impact_stopped,
            "impact_targets": impact_targets,
            "chassis_impact_N": round(max_impact_n, 2),
            "imu_shock": shock_info,
            "carrying_before": carrying_before,
            "carrying_after": carrying_after,
            "payload_dropped": payload_dropped,
            "dropped_object": dropped_object,
            "start_pose": start_pose,
            "end_pose": end_pose,
            "distance_moved_m": round(dist_moved, 4),
            "yaw_delta_rad": round(end_pose["yaw"] - start_pose["yaw"], 4),
            "wheel_cmd_rad_s": {"left": round(w_left, 3), "right": round(w_right, 3)},
        }

    def project_world_point(
        self,
        camera_name: str,
        point_xyz: list[float],
        width: int,
        height: int,
        *,
        target_ref: str | None = None,
        check_occlusion: bool = True,
    ) -> dict[str, Any] | None:
        """Project a 3D world point into camera pixel coordinates and back-project egocentric RGB-D estimate."""
        cam_key = "robot" if camera_name == "front" else camera_name
        cid = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_CAMERA, cam_key)
        if cid < 0:
            return None
        cam_pos = self.data.cam_xpos[cid]
        cam_mat = self.data.cam_xmat[cid].reshape(3, 3)
        pt = np.asarray(point_xyz, dtype=float)
        diff = pt - cam_pos
        p_cam = cam_mat.T @ diff
        depth = float(-p_cam[2])
        if depth <= 0.04:
            return None
        fovy = float(self.model.cam_fovy[cid])
        f = (height / 2.0) / math.tan(math.radians(fovy) / 2.0)
        u = (width / 2.0) + f * (float(p_cam[0]) / depth)
        v = (height / 2.0) - f * (float(p_cam[1]) / depth)
        if not (0 <= u < width and 0 <= v < height):
            return None

        if check_occlusion:
            ray_len = float(np.linalg.norm(diff))
            if ray_len > 0.08:
                dvec = diff / ray_len
                geomgroup = np.array([1, 1, 0, 0, 0, 0], dtype=np.uint8)
                geomid = np.array([-1], dtype=np.int32)
                hit_dist = float(mujoco.mj_ray(self.model, self.data, cam_pos, dvec, geomgroup, 1, -1, geomid))
                hit_gid = int(geomid[0])
                if hit_dist > 0 and hit_gid >= 0:
                    hit_ref = self._geom_to_ref.get(hit_gid)
                    if hit_ref != target_ref and hit_dist < ray_len - 0.08:
                        return None

        u_q = round(float(u), 1)
        v_q = round(float(v), 1)
        d_q = round(float(depth), 3)
        x_cam = ((u_q - width / 2.0) / f) * d_q
        y_cam = ((height / 2.0 - v_q) / f) * d_q
        p_est = cam_pos + cam_mat @ np.array([x_cam, y_cam, -d_q], dtype=float)

        if self.noise.rgbd_xy_sigma_m > 0.0:
            p_est[0] += self._noise_rng.gauss(0.0, self.noise.rgbd_xy_sigma_m)
            p_est[1] += self._noise_rng.gauss(0.0, self.noise.rgbd_xy_sigma_m)

        bp = self.base_pose()
        dx = float(p_est[0]) - float(bp["x"])
        dy = float(p_est[1]) - float(bp["y"])
        bearing_rad = (math.atan2(-dx, dy) - float(bp["yaw"]) + math.pi) % (2.0 * math.pi) - math.pi

        return {
            "u": u_q,
            "v": v_q,
            "depth": d_q,
            "est_world_xy": [round(float(p_est[0]), 3), round(float(p_est[1]), 3)],
            "est_world_z": round(float(p_est[2]), 3),
            "planar_dist_m": round(math.hypot(dx, dy), 3),
            "bearing_deg": round(math.degrees(bearing_rad), 1),
        }

    def compute_visual_anchors(self, camera_name: str = "robot") -> list[dict[str, Any]]:
        """AgentLimb-style visual spatial anchors (pixel boxes + RGB-D planar XY & height) visible from onboard camera."""
        cam_key = "robot" if camera_name == "front" else camera_name
        anchors: list[dict[str, Any]] = []
        w, h = self.render_width, self.render_height
        for idx, obj in enumerate(self.meta["objects"], start=1):
            pos = self.body_position(obj["ref"])
            proj = self.project_world_point(cam_key, pos, w, h, target_ref=obj["ref"])
            if proj is not None:
                anchors.append({
                    "anchor_id": f"obj_{idx}",
                    "label": obj["label"],
                    "ref_hint": obj["ref"],
                    "pixel_uv": [proj["u"], proj["v"]],
                    "norm_uv": [round(proj["u"] / w, 3), round(proj["v"] / h, 3)],
                    "gemini_point_yx": [
                        max(0, min(1000, int(round(proj["v"] / h * 1000)))),
                        max(0, min(1000, int(round(proj["u"] / w * 1000)))),
                    ],
                    "est_depth_m": proj["depth"],
                    "est_world_xy": proj["est_world_xy"],
                    "est_world_z": proj["est_world_z"],
                    "planar_dist_m": proj["planar_dist_m"],
                    "bearing_deg": proj["bearing_deg"],
                })
        zones = self.meta.get("zones") or [self.meta["zone"]]
        for z_idx, zone in enumerate(zones):
            zpos = zone["pos"]
            zproj = self.project_world_point(cam_key, zpos, w, h, target_ref=zone["ref"])
            if zproj is not None:
                anchors.append({
                    "anchor_id": f"zone_{chr(65 + z_idx)}",
                    "label": zone["label"],
                    "ref_hint": zone["ref"],
                    "pixel_uv": [zproj["u"], zproj["v"]],
                    "norm_uv": [round(zproj["u"] / w, 3), round(zproj["v"] / h, 3)],
                    "gemini_point_yx": [
                        max(0, min(1000, int(round(zproj["v"] / h * 1000)))),
                        max(0, min(1000, int(round(zproj["u"] / w * 1000)))),
                    ],
                    "est_depth_m": zproj["depth"],
                    "est_world_xy": zproj["est_world_xy"],
                    "est_world_z": zproj["est_world_z"],
                    "planar_dist_m": zproj["planar_dist_m"],
                    "bearing_deg": zproj["bearing_deg"],
                })
        return anchors

    def _get_renderer(self) -> mujoco.Renderer:
        if self._renderer is None:
            self._renderer = mujoco.Renderer(self.model, height=self.render_height, width=self.render_width)
        return self._renderer

    def _close_renderer(self) -> None:
        if self._renderer is not None:
            try:
                self._renderer.close()
            except Exception:
                pass
            self._renderer = None

    def render_rgb(
        self,
        camera: str = "robot",
        *,
        azimuth: float | None = None,
        elevation: float | None = None,
        distance: float | None = None,
        annotate: bool = False,
    ) -> np.ndarray:
        """Render RGB frame on the main thread; optionally overlay visual spatial anchors."""
        renderer = self._get_renderer()
        if camera == "overview":
            cam = mujoco.MjvCamera()
            ov = self.meta["overview_default"]
            cam.lookat[:] = ov["lookat"]
            cam.azimuth = float(ov["azimuth"] if azimuth is None else azimuth)
            cam.elevation = float(ov["elevation"] if elevation is None else elevation)
            cam.distance = float(ov["distance"] if distance is None else distance)
            renderer.update_scene(self.data, camera=cam)
        else:
            cam_req = "robot" if camera == "front" else camera
            cam_name = cam_req if cam_req in ("robot", "wrist") else "robot"
            renderer.update_scene(self.data, camera=cam_name)

        rgb = renderer.render().copy()
        cam_tag = "robot" if camera == "front" else camera
        if annotate and cam_tag in ("robot", "wrist"):
            img = Image.fromarray(rgb)
            draw = ImageDraw.Draw(img)
            w, h = img.size
            for gx in (w // 3, (2 * w) // 3):
                draw.line([(gx, 0), (gx, h)], fill=(255, 255, 255), width=1)
            for gy in (h // 3, (2 * h) // 3):
                draw.line([(0, gy), (w, gy)], fill=(255, 255, 255), width=1)
            for a in self.compute_visual_anchors(camera):
                u, v = a["pixel_uv"]
                color = (28, 210, 140) if a["anchor_id"].startswith("zone") else (255, 196, 36)
                r = 16
                draw.rectangle([u - r, v - r, u + r, v + r], outline=color, width=2)
                tag = f"{a['anchor_id']} ({a['est_depth_m']}m)"
                draw.rectangle([u - r, max(0, v - r - 16), u + r + 58, max(16, v - r)], fill=(18, 22, 28))
                draw.text((u - r + 3, max(1, v - r - 14)), tag, fill=color)
            draw.rectangle([0, 0, w, 22], fill=(15, 19, 25))
            ee = self.ee_position()
            hud = f"CAM:{camera.upper()} | OBS:{self.observation_id} | {self.robot_id} | t={self.data.time:.2f}s"
            draw.text((8, 5), hud, fill=(230, 238, 245))
            rgb = np.asarray(img)
        return rgb

    def render_png_bytes(self, camera: str = "robot", **kwargs: Any) -> bytes:
        rgb = self.render_rgb(camera=camera, **kwargs)
        buf = io.BytesIO()
        Image.fromarray(rgb).save(buf, format="PNG")
        return buf.getvalue()

    def observe(self, *, include_ground_truth: bool = False) -> dict[str, Any]:
        """Return proprioceptive observation. Ground truth is HIDDEN from AI by default."""
        joints = {}
        all_joints = (
            self.spec["arm_joints"]
            + self.spec["gripper_joints"]
            + self.spec["wheel_joints"]
            + self.spec.get("leg_joints", [])
        )
        for j in all_joints:
            joints[j] = {
                "pos": round(self._get_joint_qpos(j), 4),
                "vel": round(self._get_joint_qvel(j), 4),
            }
        obs: dict[str, Any] = {
            "observation_id": self.observation_id,
            "robot_id": self.robot_id,
            "scene_id": self.scene_id,
            "noise_profile": self.noise_profile,
            "locomotion_mode": self.spec.get("locomotion_mode", "fixed"),
            "sensor_mode": "egocentric_blackbox",
            "sim_time_s": round(float(self.data.time), 4),
            "stable": not self.unstable,
            "unstable_reason": self.unstable_reason,
            "base_pose": self.base_pose(),
            "ee_position_m": [round(v, 4) for v in self.ee_position()],
            "gripper_opening_m": self.gripper_opening_m(),
            "joints": joints,
            "tactile": self.read_tactile(),
            "sensors": self.sensors.read_all(),
            "wrist_rangefinder": self.raycast_down_from_ee(),
            "onboard_lidar": self.onboard_lidar_fan(),
            "visual_anchors_robot_cam": self.compute_visual_anchors("robot"),
            "visual_anchors_wrist_cam": self.compute_visual_anchors("wrist"),
        }
        if include_ground_truth:
            obs["monitor_ground_truth"] = {
                "objects": [
                    {
                        "ref": o["ref"],
                        "label": o["label"],
                        "pos": [round(v, 4) for v in self.body_position(o["ref"])],
                        "speed_m_s": round(self.body_speed(o["ref"]), 4),
                    }
                    for o in self.meta["objects"]
                ],
                "zone": self.meta["zone"],
                "zones": self.meta.get("zones", [self.meta["zone"]]),
                "surfaces": self.meta.get("surfaces", {}),
                "obstacles": self.meta["obstacles"],
            }
        return obs
