"""Real-physics MuJoCo MJCF builders for 4 heterogeneous & biomimetic robots.

Four genuine mechanical morphologies under one hardware-agnostic Host Controller contract:
1. ``so101_arm``: 6-DOF articulated tabletop manipulator (SO-101 style).
2. ``diff_rover_arm``: 2-wheel differential-drive mobile manipulator + 5-DOF arm.
3. ``scout_lift_arm``: 4-wheel skid-steer mobile manipulator + vertical prismatic
   ``torso_lift`` spine + 5-DOF arm (Fetch / Stretch / AgileX class, reaches floor
   0.02m through 0.78m study desks).
4. ``bionic_quadruped``: 12-DOF biomimetic quadruped robot dog (Unitree Go2 / Spot
   class: 4 legs × 3 real hinge joints + rubber foot contact friction + CPG trot gait).
"""
from __future__ import annotations

from copy import deepcopy
from typing import Any

QUAD_LEGS: tuple[tuple[str, float, float], ...] = (
    ("fl", -0.115, 0.185),
    ("fr", 0.115, 0.185),
    ("rl", -0.115, -0.185),
    ("rr", 0.115, -0.185),
)

QUAD_LEG_JOINTS: list[str] = [
    f"{leg}_{part}"
    for leg, _, _ in QUAD_LEGS
    for part in ("hip", "thigh", "calf")
]

QUAD_NOMINAL_POSE: dict[str, float] = {
    f"{leg}_{part}": (0.0 if part == "hip" else (0.65 if part == "thigh" else -1.30))
    for leg, _, _ in QUAD_LEGS
    for part in ("hip", "thigh", "calf")
}

ROBOT_SPECS: dict[str, dict[str, Any]] = {
    "so101_arm": {
        "id": "so101_arm",
        "title": "SO-101 6轴铰接机械臂",
        "subtitle": "真实6自由度桌台机械臂 + 腕部/前置双相机 + 摩擦双指夹爪",
        "kind": "fixed_manipulator",
        "locomotion_mode": "fixed",
        "default_scene": "workbench",
        "has_mobile_base": False,
        "has_manipulator": True,
        "has_torso_lift": False,
        "base_body_name": "arm_base",
        "chassis_body_names": [],
        "arm_joints": [
            "shoulder_pan",
            "shoulder_lift",
            "elbow_flex",
            "wrist_flex",
            "wrist_roll",
        ],
        "gripper_joints": ["finger_left", "finger_right"],
        "wheel_joints": [],
        "wheel_left_joints": [],
        "wheel_right_joints": [],
        "leg_joints": [],
        "home_arm_qpos": [0.0, 0.32, 1.38, 1.44, 0.0],
        "workspace_bounds": {
            "x": [-0.30, 0.30],
            "y": [-0.14, 0.28],
            "z": [0.022, 0.42],
        },
        "base_mount_pos": [0.0, -0.26, 0.0],
        "joint_limits": {
            "shoulder_pan": [-2.6, 2.6],
            "shoulder_lift": [-1.45, 1.45],
            "elbow_flex": [-2.35, 2.35],
            "wrist_flex": [-2.2, 2.2],
            "wrist_roll": [-3.14, 3.14],
            "finger_left": [0.0, 0.036],
            "finger_right": [0.0, 0.036],
        },
        "max_joint_speed_rad_s": 1.6,
        "cameras": ["robot", "wrist", "overview"],
        "physics_notes": (
            "Real 6-DOF articulated hinge chain with gravity, joint damping, torque limits, "
            "link-to-world collisions, and friction-only parallel jaw grasping."
        ),
    },
    "diff_rover_arm": {
        "id": "diff_rover_arm",
        "title": "差速轮移动操作车 + 5轴臂",
        "subtitle": "真实轮地摩擦双驱动轮 + 车体碰撞 + 车载5轴铰接机械臂",
        "kind": "mobile_manipulator",
        "locomotion_mode": "diff_2w",
        "default_scene": "lab_room",
        "has_mobile_base": True,
        "has_manipulator": True,
        "has_torso_lift": False,
        "base_body_name": "rover_chassis",
        "chassis_body_names": ["rover_chassis", "wheel_left_body", "wheel_right_body"],
        "arm_joints": [
            "shoulder_pan",
            "shoulder_lift",
            "elbow_flex",
            "wrist_flex",
            "wrist_roll",
        ],
        "gripper_joints": ["finger_left", "finger_right"],
        "wheel_joints": ["wheel_left", "wheel_right"],
        "wheel_left_joints": ["wheel_left"],
        "wheel_right_joints": ["wheel_right"],
        "leg_joints": [],
        "wheel_radius_m": 0.08,
        "wheel_track_m": 0.40,
        "home_arm_qpos": [0.0, 0.40, 1.32, 1.42, 0.0],
        "workspace_bounds": {
            "x": [-2.8, 2.8],
            "y": [-2.8, 2.8],
            "z": [0.025, 0.65],
        },
        "arm_local_reach_m": 0.56,
        "base_spawn_pos": [0.0, -0.78, 0.12],
        "joint_limits": {
            "shoulder_pan": [-2.6, 2.6],
            "shoulder_lift": [-1.45, 1.45],
            "elbow_flex": [-2.35, 2.35],
            "wrist_flex": [-2.2, 2.2],
            "wrist_roll": [-3.14, 3.14],
            "finger_left": [0.0, 0.036],
            "finger_right": [0.0, 0.036],
            "wheel_left": [-8.0, 8.0],
            "wheel_right": [-8.0, 8.0],
        },
        "max_joint_speed_rad_s": 1.5,
        "max_linear_speed_m_s": 0.55,
        "max_angular_speed_rad_s": 1.6,
        "cameras": ["robot", "wrist", "overview"],
        "physics_notes": (
            "Real freejoint chassis under gravity driven by two rubber wheels with ground "
            "friction and front/rear low-friction casters; chassis collides with obstacles; "
            "deck-mounted 5-DOF articulated arm with contact gripper."
        ),
    },
    "scout_lift_arm": {
        "id": "scout_lift_arm",
        "title": "四轮升降移动操作车 (Fetch/Stretch级)",
        "subtitle": "真4WD滑移转向底盘 + 垂直升降脊柱(0~0.48m) + 5轴臂，全覆盖地面到书桌",
        "kind": "mobile_lift_manipulator",
        "locomotion_mode": "skid_4w_lift",
        "default_scene": "home_bedroom",
        "has_mobile_base": True,
        "has_manipulator": True,
        "has_torso_lift": True,
        "base_body_name": "rover_chassis",
        "chassis_body_names": [
            "rover_chassis",
            "wheel_fl_body",
            "wheel_fr_body",
            "wheel_rl_body",
            "wheel_rr_body",
            "torso_carriage",
        ],
        "arm_joints": [
            "torso_lift",
            "shoulder_pan",
            "shoulder_lift",
            "elbow_flex",
            "wrist_flex",
            "wrist_roll",
        ],
        "gripper_joints": ["finger_left", "finger_right"],
        "wheel_joints": ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"],
        "wheel_left_joints": ["wheel_fl", "wheel_rl"],
        "wheel_right_joints": ["wheel_fr", "wheel_rr"],
        "leg_joints": [],
        "wheel_radius_m": 0.085,
        "wheel_track_m": 0.35,
        "skid_turn_gain": 1.45,
        "home_arm_qpos": [0.06, 0.0, -0.25, 2.05, 1.35, 0.0],
        "workspace_bounds": {
            "x": [-2.8, 2.8],
            "y": [-2.8, 2.8],
            "z": [0.025, 1.12],
        },
        "arm_local_reach_m": 0.58,
        "base_spawn_pos": [0.0, -1.25, 0.125],
        "joint_limits": {
            "torso_lift": [0.0, 0.62],
            "shoulder_pan": [-2.6, 2.6],
            "shoulder_lift": [-1.45, 1.45],
            "elbow_flex": [-2.35, 2.35],
            "wrist_flex": [-2.2, 2.2],
            "wrist_roll": [-3.14, 3.14],
            "finger_left": [0.0, 0.036],
            "finger_right": [0.0, 0.036],
            "wheel_fl": [-8.0, 8.0],
            "wheel_fr": [-8.0, 8.0],
            "wheel_rl": [-8.0, 8.0],
            "wheel_rr": [-8.0, 8.0],
        },
        "battery_capacity_wh": 72.0,
        "max_joint_speed_rad_s": 1.5,
        "max_linear_speed_m_s": 0.55,
        "max_angular_speed_rad_s": 1.5,
        "cameras": ["robot", "wrist", "overview"],
        "physics_notes": (
            "True 4-wheel motorized rubber skid-steer chassis with a real vertical prismatic "
            "torso_lift spine (0-0.48m) and 5-DOF articulated arm. Reaches both floor clutter "
            "(z=0.02m), nightstands (z=0.52m), and standard desks (z=0.72m)."
        ),
    },
    "bionic_quadruped": {
        "id": "bionic_quadruped",
        "title": "仿生12轴四足机器狗 (Go2/Spot级)",
        "subtitle": "真实4腿12关节铰链 + 足底摩擦对角步态小脑 + 240°雷达与起伏越障",
        "kind": "biomimetic_quadruped",
        "locomotion_mode": "quadruped_gait",
        "default_scene": "rough_terrain",
        "has_mobile_base": True,
        "has_manipulator": False,
        "has_torso_lift": False,
        "base_body_name": "quad_trunk",
        "chassis_body_names": [
            "quad_trunk",
            "fl_hip_body", "fl_thigh_body", "fl_calf_body",
            "fr_hip_body", "fr_thigh_body", "fr_calf_body",
            "rl_hip_body", "rl_thigh_body", "rl_calf_body",
            "rr_hip_body", "rr_thigh_body", "rr_calf_body",
        ],
        "arm_joints": [],
        "gripper_joints": [],
        "wheel_joints": [],
        "wheel_left_joints": [],
        "wheel_right_joints": [],
        "leg_joints": list(QUAD_LEG_JOINTS),
        "home_arm_qpos": [],
        "nominal_leg_qpos": dict(QUAD_NOMINAL_POSE),
        "workspace_bounds": {
            "x": [-2.8, 2.8],
            "y": [-2.8, 2.8],
            "z": [0.0, 0.80],
        },
        "base_spawn_pos": [-1.25, -1.25, 0.35],
        "joint_limits": {
            j: ([-0.45, 0.45] if j.endswith("_hip") else ([-1.2, 1.8] if j.endswith("_thigh") else [-2.2, -0.4]))
            for j in QUAD_LEG_JOINTS
        },
        "battery_capacity_wh": 64.0,
        "max_joint_speed_rad_s": 4.5,
        "max_linear_speed_m_s": 0.45,
        "max_angular_speed_rad_s": 1.1,
        "cameras": ["robot", "wrist", "overview"],
        "physics_notes": (
            "12-DOF biomimetic quadruped (4 legs x hip/thigh/calf hinges) with spherical "
            "rubber foot pads under gravity, real ground friction, IMU posture feedback, "
            "and deterministic CPG diagonal trot gait cerebellum."
        ),
    },
}


def list_robots() -> list[dict[str, Any]]:
    return [deepcopy(spec) for spec in ROBOT_SPECS.values()]


def get_robot_spec(robot_id: str) -> dict[str, Any]:
    if robot_id not in ROBOT_SPECS:
        raise ValueError(f"Unknown robot_id '{robot_id}'. Available: {list(ROBOT_SPECS)}")
    return deepcopy(ROBOT_SPECS[robot_id])


def _arm_body_xml(mount_pos: str, *, include_base_cam: bool = True) -> str:
    """Real 5-DOF articulated arm + parallel 2-finger contact gripper XML snippet."""
    base_cam_xml = (
        """
        <geom name="cam_mast" type="cylinder" pos="-0.16 -0.04 0.17" size="0.012 0.17" rgba="0.18 0.21 0.25 1" mass="0.15"/>
        <geom name="cam_housing" type="box" pos="-0.16 -0.02 0.35" size="0.026 0.022 0.018" rgba="0.12 0.14 0.17 1" mass="0.08"/>
        <camera name="robot" pos="-0.16 0.01 0.35" xyaxes="0.96 -0.28 0 0.14 0.48 0.87" fovy="68"/>
        """
        if include_base_cam
        else ""
    )
    return f"""
      <body name="arm_base" pos="{mount_pos}">
        <geom name="arm_pedestal" type="cylinder" pos="0 0 0.03" size="0.062 0.03" rgba="0.16 0.19 0.23 1" mass="1.2"/>
        <geom name="arm_ring" type="cylinder" pos="0 0 0.062" size="0.052 0.008" rgba="0.88 0.45 0.14 1" mass="0.12"/>
        {base_cam_xml}
        <body name="shoulder_turret" pos="0 0 0.07">
          <joint name="shoulder_pan" type="hinge" axis="0 0 1" range="-2.6 2.6" damping="1.8" armature="0.03"/>
          <geom name="turret_housing" type="cylinder" pos="0 0 0.028" size="0.044 0.028" rgba="0.22 0.25 0.30 1" mass="0.45"/>
          <geom name="shoulder_servo" type="box" pos="0 0.012 0.055" size="0.032 0.026 0.028" rgba="0.14 0.16 0.20 1" mass="0.30"/>

          <body name="upper_arm" pos="0 0.015 0.062">
            <joint name="shoulder_lift" type="hinge" axis="-1 0 0" range="-1.45 1.45" damping="2.2" armature="0.03"/>
            <geom name="upper_arm_link" type="capsule" fromto="0 0 0.015 0 0 0.225" size="0.021" rgba="0.93 0.95 0.97 1" mass="0.42"/>
            <geom name="upper_arm_accent" type="box" pos="0 -0.020 0.12" size="0.014 0.006 0.07" rgba="0.88 0.45 0.14 1" mass="0.04"/>

            <body name="forearm" pos="0 0 0.24">
              <joint name="elbow_flex" type="hinge" axis="-1 0 0" range="-2.35 2.35" damping="1.6" armature="0.025"/>
              <geom name="elbow_joint_cap" type="cylinder" pos="0 0 0" size="0.026 0.028" euler="0 1.5708 0" rgba="0.18 0.21 0.26 1" mass="0.22"/>
              <geom name="forearm_link" type="capsule" fromto="0 0 0.015 0 0 0.205" size="0.017" rgba="0.91 0.93 0.96 1" mass="0.30"/>

              <body name="wrist_pitch_body" pos="0 0 0.22">
                <joint name="wrist_flex" type="hinge" axis="-1 0 0" range="-2.2 2.2" damping="1.0" armature="0.015"/>
                <geom name="wrist_joint_cap" type="cylinder" pos="0 0 0" size="0.020 0.024" euler="0 1.5708 0" rgba="0.18 0.21 0.26 1" mass="0.14"/>
                <geom name="wrist_neck" type="cylinder" pos="0 0 0.036" size="0.015 0.030" rgba="0.24 0.28 0.34 1" mass="0.10"/>

                <body name="wrist_roll_body" pos="0 0 0.072">
                  <joint name="wrist_roll" type="hinge" axis="0 0 1" range="-3.14 3.14" damping="0.6" armature="0.01"/>
                  <geom name="gripper_palm" type="box" pos="0 0 0.016" size="0.046 0.018 0.014" rgba="0.15 0.18 0.22 1" mass="0.14"/>
                  <geom name="wrist_cam_pod" type="box" pos="0 -0.024 0.014" size="0.014 0.008 0.010" rgba="0.08 0.56 0.72 1" mass="0.03"/>
                  <!-- Wrist camera points along +Z (toward fingertips and grasp target) -->
                  <camera name="wrist" pos="0 -0.030 0.022" xyaxes="1 0 0 0 -1 0" fovy="72"/>
                  <site name="ee_site" pos="0 0 0.078" size="0.006" rgba="0.12 0.85 0.55 0.85"/>
                  <site name="ee_ray_site" pos="0 0 0.032" size="0.003" rgba="0.12 0.85 0.55 0.3"/>

                  <!-- Symmetrical parallel contact fingers: 0.0 = closed (gap ~0.008m), 0.036 = open (gap ~0.080m) -->
                  <body name="left_finger_body" pos="-0.008 0 0.032">
                    <joint name="finger_left" type="slide" axis="-1 0 0" range="0.0 0.036" damping="0.5" armature="0.005"/>
                    <geom name="left_finger_stem" type="box" pos="-0.008 0 0.025" size="0.005 0.011 0.026" rgba="0.22 0.26 0.32 1" mass="0.045"/>
                    <geom name="left_finger_pad" type="box" pos="0.0016 0.0068 0.040" size="0.0032 0.0072 0.022" euler="0 0 -0.30" rgba="0.94 0.42 0.14 1" mass="0.012" friction="2.6 0.06 0.008" condim="6" priority="1" solref="0.006 1" solimp="0.97 0.995 0.001"/>
                    <geom name="left_finger_pad_r" type="box" pos="0.0016 -0.0068 0.040" size="0.0032 0.0072 0.022" euler="0 0 0.30" rgba="0.94 0.42 0.14 1" mass="0.012" friction="2.6 0.06 0.008" condim="6" priority="1" solref="0.006 1" solimp="0.97 0.995 0.001"/>
                  </body>

                  <body name="right_finger_body" pos="0.008 0 0.032">
                    <joint name="finger_right" type="slide" axis="1 0 0" range="0.0 0.036" damping="0.5" armature="0.005"/>
                    <geom name="right_finger_stem" type="box" pos="0.008 0 0.025" size="0.005 0.011 0.026" rgba="0.22 0.26 0.32 1" mass="0.045"/>
                    <geom name="right_finger_pad" type="box" pos="-0.0016 0.0068 0.040" size="0.0032 0.0072 0.022" euler="0 0 0.30" rgba="0.94 0.42 0.14 1" mass="0.012" friction="2.6 0.06 0.008" condim="6" priority="1" solref="0.006 1" solimp="0.97 0.995 0.001"/>
                    <geom name="right_finger_pad_r" type="box" pos="-0.0016 -0.0068 0.040" size="0.0032 0.0072 0.022" euler="0 0 -0.30" rgba="0.94 0.42 0.14 1" mass="0.012" friction="2.6 0.06 0.008" condim="6" priority="1" solref="0.006 1" solimp="0.97 0.995 0.001"/>
                  </body>
                </body>
              </body>
            </body>
          </body>
        </body>
      </body>
"""


def _arm_actuators_xml() -> str:
    return """
    <position name="act_shoulder_pan" joint="shoulder_pan" kp="90" kv="14" forcerange="-28 28"/>
    <position name="act_shoulder_lift" joint="shoulder_lift" kp="130" kv="20" forcerange="-38 38"/>
    <position name="act_elbow_flex" joint="elbow_flex" kp="110" kv="16" forcerange="-32 32"/>
    <position name="act_wrist_flex" joint="wrist_flex" kp="65" kv="10" forcerange="-18 18"/>
    <position name="act_wrist_roll" joint="wrist_roll" kp="35" kv="6" forcerange="-12 12"/>
    <position name="act_finger_left" joint="finger_left" kp="480" kv="10" forcerange="-24 24"/>
    <position name="act_finger_right" joint="finger_right" kp="480" kv="10" forcerange="-24 24"/>
"""


def _arm_contact_excludes_xml() -> str:
    return """
    <exclude body1="arm_base" body2="shoulder_turret"/>
    <exclude body1="shoulder_turret" body2="upper_arm"/>
    <exclude body1="upper_arm" body2="forearm"/>
    <exclude body1="forearm" body2="wrist_pitch_body"/>
    <exclude body1="wrist_pitch_body" body2="wrist_roll_body"/>
    <exclude body1="wrist_roll_body" body2="left_finger_body"/>
    <exclude body1="wrist_roll_body" body2="right_finger_body"/>
    <exclude body1="left_finger_body" body2="right_finger_body"/>
"""


def _quadruped_xml_fragment(mx: float, my: float, mz: float) -> dict[str, str]:
    """Build a 12-DOF biomimetic quadruped dog (4 legs x hip/thigh/calf + rubber feet)."""
    cz = mz + 0.352
    leg_bodies: list[str] = []
    leg_acts: list[str] = []
    leg_excludes: list[str] = []

    for leg, hx, hy in QUAD_LEGS:
        side_sign = -1.0 if hx < 0 else 1.0
        leg_bodies.append(f"""
        <body name="{leg}_hip_body" pos="{hx:.3f} {hy:.3f} -0.010">
          <joint name="{leg}_hip" type="hinge" axis="0 1 0" range="-0.45 0.45" damping="2.2" armature="0.02"/>
          <geom name="{leg}_hip_housing" type="cylinder" pos="0 0 0" size="0.028 0.032" euler="1.5708 0 0" rgba="0.16 0.19 0.24 1" mass="0.32"/>
          <body name="{leg}_thigh_body" pos="{side_sign * 0.034:.3f} 0 0">
            <joint name="{leg}_thigh" type="hinge" axis="-1 0 0" range="-1.2 1.8" damping="2.4" armature="0.025"/>
            <geom name="{leg}_thigh_link" type="capsule" fromto="0 0 0 0 0 -0.20" size="0.019" rgba="0.90 0.92 0.95 1" mass="0.42"/>
            <geom name="{leg}_thigh_stripe" type="box" pos="{side_sign * 0.016:.3f} 0 -0.09" size="0.005 0.012 0.055" rgba="0.92 0.48 0.14 1" mass="0.02" contype="0" conaffinity="0"/>
            <body name="{leg}_calf_body" pos="0 0 -0.20">
              <joint name="{leg}_calf" type="hinge" axis="-1 0 0" range="-2.2 -0.4" damping="1.8" armature="0.018"/>
              <geom name="{leg}_knee_cap" type="sphere" pos="0 0 0" size="0.022" rgba="0.18 0.21 0.26 1" mass="0.08"/>
              <geom name="{leg}_calf_link" type="capsule" fromto="0 0 0 0 0 -0.20" size="0.015" rgba="0.22 0.26 0.32 1" mass="0.26"/>
              <geom name="{leg}_foot" type="sphere" pos="0 0 -0.20" size="0.022" rgba="0.08 0.09 0.11 1" mass="0.08" friction="1.9 0.03 0.005" condim="4" solref="0.006 1" solimp="0.94 0.99 0.001"/>
            </body>
          </body>
        </body>""")
        leg_acts.append(f"""
    <position name="act_{leg}_hip" joint="{leg}_hip" kp="180" kv="14" forcerange="-42 42"/>
    <position name="act_{leg}_thigh" joint="{leg}_thigh" kp="220" kv="18" forcerange="-55 55"/>
    <position name="act_{leg}_calf" joint="{leg}_calf" kp="200" kv="16" forcerange="-50 50"/>""")
        leg_excludes.append(f"""
    <exclude body1="quad_trunk" body2="{leg}_hip_body"/>
    <exclude body1="quad_trunk" body2="{leg}_thigh_body"/>
    <exclude body1="{leg}_hip_body" body2="{leg}_thigh_body"/>
    <exclude body1="{leg}_thigh_body" body2="{leg}_calf_body"/>""")

    bodies = f"""
      <body name="quad_trunk" pos="{mx:.4f} {my:.4f} {cz:.4f}">
        <freejoint name="chassis_free"/>
        <!-- Biomimetic quadruped torso -->
        <geom name="quad_core" type="box" pos="0 0 0" size="0.105 0.215 0.048" rgba="0.18 0.21 0.26 1" mass="7.4" friction="0.6 0.01 0.002"/>
        <geom name="quad_shell_top" type="box" pos="0 0 0.050" size="0.098 0.195 0.009" rgba="0.93 0.95 0.97 1" mass="0.45"/>
        <geom name="quad_head_pod" type="box" pos="0 0.228 0.012" size="0.064 0.032 0.034" rgba="0.12 0.15 0.19 1" mass="0.35"/>
        <geom name="quad_visor" type="box" pos="0 0.261 0.016" size="0.050 0.004 0.016" rgba="0.10 0.76 0.84 1" mass="0.04" contype="0" conaffinity="0"/>
        <geom name="quad_lidar_dome" type="cylinder" pos="0 0.135 0.078" size="0.036 0.022" rgba="0.14 0.17 0.22 1" mass="0.22"/>
        <!-- Front wide-angle camera + downward terrain camera (aliased 'wrist' for dual-cam UI) -->
        <camera name="robot" pos="0 0.268 0.026" xyaxes="1 0 0 0 0.44 0.90" fovy="80"/>
        <camera name="wrist" pos="0 0.18 -0.056" xyaxes="1 0 0 0 -1 0" fovy="76"/>
        <site name="rover_front_site" pos="0 0.27 0.01" size="0.008" rgba="0.12 0.85 0.90 0.9"/>
        <site name="ee_site" pos="0 0.27 0.01" size="0.006" rgba="0.12 0.85 0.55 0.7"/>
        <site name="ee_ray_site" pos="0 0.18 -0.055" size="0.003" rgba="0.12 0.85 0.55 0.3"/>
        {''.join(leg_bodies)}
      </body>
"""
    return {
        "bodies": bodies,
        "actuators": "".join(leg_acts),
        "contacts": "".join(leg_excludes),
    }


def build_robot_xml_fragment(robot_id: str, mount_pos: tuple[float, float, float]) -> dict[str, str]:
    """Return XML fragments (`bodies`, `actuators`, `contacts`) for the requested robot."""
    mx, my, mz = mount_pos
    if robot_id == "so101_arm":
        return {
            "bodies": _arm_body_xml(f"{mx:.4f} {my:.4f} {mz:.4f}", include_base_cam=True),
            "actuators": _arm_actuators_xml(),
            "contacts": _arm_contact_excludes_xml(),
        }

    if robot_id == "diff_rover_arm":
        cz = mz + 0.12
        arm_xml = _arm_body_xml("0 0.08 0.06", include_base_cam=False)
        bodies = f"""
      <body name="rover_chassis" pos="{mx:.4f} {my:.4f} {cz:.4f}">
        <freejoint name="chassis_free"/>
        <!-- Main structural chassis (real collisions enabled!) -->
        <geom name="chassis_core" type="box" pos="0 0 0" size="0.165 0.215 0.055" rgba="0.18 0.21 0.26 1" mass="14.0" friction="0.6 0.01 0.002"/>
        <geom name="chassis_deck" type="box" pos="0 -0.01 0.058" size="0.175 0.220 0.010" rgba="0.92 0.94 0.97 1" mass="1.8"/>
        <geom name="chassis_bumper_front" type="box" pos="0 0.222 -0.01" size="0.155 0.012 0.025" rgba="0.12 0.72 0.78 1" mass="0.4"/>
        <geom name="chassis_lidar" type="cylinder" pos="0 -0.14 0.095" size="0.042 0.028" rgba="0.14 0.17 0.21 1" mass="0.35"/>

        <!-- Onboard front wide-angle camera mast -->
        <geom name="rover_cam_post" type="cylinder" pos="0 -0.16 0.25" size="0.014 0.18" rgba="0.20 0.24 0.29 1" mass="0.22"/>
        <geom name="rover_cam_head" type="box" pos="0 -0.14 0.44" size="0.036 0.024 0.022" rgba="0.12 0.15 0.19 1" mass="0.12"/>
        <camera name="robot" pos="0 -0.11 0.44" xyaxes="1 0 0 0 0.47 0.88" fovy="76"/>
        <site name="rover_front_site" pos="0 0.23 0.04" size="0.008" rgba="0.12 0.85 0.90 0.9"/>

        <!-- Low-friction front & rear support casters -->
        <geom name="caster_front" type="sphere" pos="0 0.165 -0.0785" size="0.040" rgba="0.35 0.39 0.44 1" mass="0.3" friction="0.01 0.001 0.0001"/>
        <geom name="caster_rear" type="sphere" pos="0 -0.165 -0.0785" size="0.040" rgba="0.35 0.39 0.44 1" mass="0.3" friction="0.01 0.001 0.0001"/>

        <!-- Real motorized left & right rubber drive wheels -->
        <body name="wheel_left_body" pos="-0.20 0.0 -0.04">
          <joint name="wheel_left" type="hinge" axis="-1 0 0" damping="0.35" armature="0.04"/>
          <geom name="wheel_left_tire" type="cylinder" size="0.08 0.026" euler="0 1.5708 0" rgba="0.09 0.10 0.12 1" mass="0.9" friction="2.0 0.02 0.005" condim="4"/>
          <geom name="wheel_left_hub" type="cylinder" pos="-0.027 0 0" size="0.042 0.005" euler="0 1.5708 0" rgba="0.88 0.45 0.14 1" mass="0.05" contype="0" conaffinity="0"/>
        </body>

        <body name="wheel_right_body" pos="0.20 0.0 -0.04">
          <joint name="wheel_right" type="hinge" axis="-1 0 0" damping="0.35" armature="0.04"/>
          <geom name="wheel_right_tire" type="cylinder" size="0.08 0.026" euler="0 1.5708 0" rgba="0.09 0.10 0.12 1" mass="0.9" friction="2.0 0.02 0.005" condim="4"/>
          <geom name="wheel_right_hub" type="cylinder" pos="0.027 0 0" size="0.042 0.005" euler="0 1.5708 0" rgba="0.88 0.45 0.14 1" mass="0.05" contype="0" conaffinity="0"/>
        </body>

        {arm_xml}
      </body>
"""
        actuators = _arm_actuators_xml() + """
    <velocity name="act_wheel_left" joint="wheel_left" kv="45" forcerange="-60 60"/>
    <velocity name="act_wheel_right" joint="wheel_right" kv="45" forcerange="-60 60"/>
"""
        contacts = _arm_contact_excludes_xml() + """
    <exclude body1="rover_chassis" body2="arm_base"/>
    <exclude body1="rover_chassis" body2="shoulder_turret"/>
    <exclude body1="rover_chassis" body2="wheel_left_body"/>
    <exclude body1="rover_chassis" body2="wheel_right_body"/>
"""
        return {"bodies": bodies, "actuators": actuators, "contacts": contacts}

    if robot_id == "scout_lift_arm":
        # Compact 4WD skid-steer mobile manipulator with real vertical prismatic spine
        cz = mz + 0.125
        arm_xml = _arm_body_xml("0 0.10 0.00", include_base_cam=False)
        wheel_defs = [
            ("wheel_fl", -0.175, 0.135, -0.025),
            ("wheel_fr", 0.175, 0.135, 0.025),
            ("wheel_rl", -0.175, -0.135, -0.025),
            ("wheel_rr", 0.175, -0.135, 0.025),
        ]
        wheel_bodies = ""
        wheel_acts = ""
        wheel_excludes = ""
        for wname, wx, wy, hub_x in wheel_defs:
            wheel_bodies += f"""
        <body name="{wname}_body" pos="{wx:.3f} {wy:.3f} -0.04">
          <joint name="{wname}" type="hinge" axis="-1 0 0" damping="0.35" armature="0.04"/>
          <geom name="{wname}_tire" type="cylinder" size="0.085 0.024" euler="0 1.5708 0" rgba="0.09 0.10 0.12 1" mass="0.85" friction="2.1 0.02 0.005" condim="4"/>
          <geom name="{wname}_hub" type="cylinder" pos="{hub_x:.3f} 0 0" size="0.044 0.005" euler="0 1.5708 0" rgba="0.14 0.72 0.82 1" mass="0.04" contype="0" conaffinity="0"/>
        </body>"""
            wheel_acts += f"""
    <velocity name="act_{wname}" joint="{wname}" kv="48" forcerange="-65 65"/>"""
            wheel_excludes += f"""
    <exclude body1="rover_chassis" body2="{wname}_body"/>"""

        bodies = f"""
      <body name="rover_chassis" pos="{mx:.4f} {my:.4f} {cz:.4f}">
        <freejoint name="chassis_free"/>
        <!-- Compact 4WD industrial chassis (width ~0.398m with tires, navigates 0.65m aisles) -->
        <geom name="chassis_core" type="box" pos="0 0 0" size="0.145 0.205 0.050" rgba="0.15 0.18 0.23 1" mass="18.0" friction="0.6 0.01 0.002"/>
        <geom name="chassis_deck" type="box" pos="0 0 0.055" size="0.150 0.210 0.009" rgba="0.90 0.93 0.96 1" mass="1.8"/>
        <geom name="chassis_bumper_front" type="box" pos="0 0.212 -0.005" size="0.135 0.010 0.024" rgba="0.10 0.74 0.82 1" mass="0.35"/>
        <geom name="chassis_lidar" type="cylinder" pos="0 0.165 0.082" size="0.038 0.022" rgba="0.12 0.15 0.20 1" mass="0.30"/>
        <!-- Fixed vertical lift rail column -->
        <geom name="lift_mast_rail" type="box" pos="0 -0.105 0.38" size="0.032 0.030 0.33" rgba="0.22 0.25 0.30 1" mass="1.8"/>
        <site name="rover_front_site" pos="0 0.225 0.04" size="0.008" rgba="0.12 0.85 0.90 0.9"/>

        {wheel_bodies}

        <!-- Real prismatic vertical lift carriage carrying arm + head camera -->
        <body name="torso_carriage" pos="0 -0.02 0.045">
          <joint name="torso_lift" type="slide" axis="0 0 1" range="0.0 0.62" damping="12.0" armature="0.06"/>
          <geom name="torso_plate" type="box" pos="0 0.02 0" size="0.075 0.095 0.016" rgba="0.25 0.29 0.36 1" mass="1.4"/>
          <geom name="torso_cam_post" type="cylinder" pos="0 -0.06 0.22" size="0.012 0.16" rgba="0.18 0.21 0.26 1" mass="0.16"/>
          <geom name="torso_cam_head" type="box" pos="0 -0.04 0.39" size="0.036 0.024 0.020" rgba="0.10 0.13 0.18 1" mass="0.10"/>
          <camera name="robot" pos="0 -0.01 0.39" xyaxes="1 0 0 0 0.45 0.89" fovy="78"/>
          {arm_xml}
        </body>
      </body>
"""
        actuators = _arm_actuators_xml() + """
    <position name="act_torso_lift" joint="torso_lift" kp="3600" kv="220" forcerange="-280 280"/>
""" + wheel_acts
        contacts = _arm_contact_excludes_xml() + """
    <exclude body1="rover_chassis" body2="torso_carriage"/>
    <exclude body1="torso_carriage" body2="arm_base"/>
    <exclude body1="torso_carriage" body2="shoulder_turret"/>
    <exclude body1="rover_chassis" body2="arm_base"/>
    <exclude body1="rover_chassis" body2="shoulder_turret"/>
""" + wheel_excludes
        return {"bodies": bodies, "actuators": actuators, "contacts": contacts}

    if robot_id == "bionic_quadruped":
        return _quadruped_xml_fragment(mx, my, mz)

    raise ValueError(f"Unsupported robot_id '{robot_id}'")
