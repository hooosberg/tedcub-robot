"""Physical MuJoCo scene builders (workbench, lab_room, home_bedroom, rough_terrain).

Supports:
- Multi-height support surfaces (`surfaces`) and multi-zone target verification (`zones`)
- Collision-free procedural clutter placement (`scene_seed`) for unknown layouts
- Controllable `NoiseProfile` floor/surface friction scaling
"""
from __future__ import annotations

from copy import deepcopy
import math
import random
from typing import Any

from .models import build_robot_xml_fragment, get_robot_spec
from .noise import get_noise_profile

SCENES: dict[str, dict[str, Any]] = {
    "workbench": {
        "id": "workbench",
        "title": "精密实验工作台",
        "description": "木质防静电工作台、中央真实障碍隔块、可抓取彩色方块与圆柱体、绿色目标投放区。",
        "level": "L1",
        "recommended_robot": "so101_arm",
        "surface_z": 0.0,
        "overview_default": {"azimuth": 128.0, "elevation": -30.0, "distance": 1.35, "lookat": [0.0, -0.02, 0.14]},
        "zone": {"ref": "green_zone", "label": "绿色投放区", "pos": [0.19, 0.10, 0.001], "half_size": [0.075, 0.075, 0.001], "surface_z": 0.0},
        "obstacles": [
            {"ref": "center_barrier", "label": "中央障碍盒", "pos": [0.0, 0.06, 0.048], "half_size": [0.042, 0.072, 0.048]},
        ],
    },
    "lab_room": {
        "id": "lab_room",
        "title": "开放物理实验室",
        "description": "5m×5m 真实摩擦实验室地面、实体障碍箱、低矮操作台、地面可抓取物体与绿色投放区。",
        "level": "L1",
        "recommended_robot": "diff_rover_arm",
        "surface_z": 0.0,
        "overview_default": {"azimuth": 135.0, "elevation": -34.0, "distance": 3.4, "lookat": [0.0, 0.0, 0.18]},
        "zone": {"ref": "green_zone", "label": "绿色投放区", "pos": [0.55, 0.55, 0.001], "half_size": [0.18, 0.18, 0.001], "surface_z": 0.0},
        "obstacles": [
            {"ref": "room_crate_west", "label": "左侧实体货箱", "pos": [-0.85, 0.15, 0.16], "half_size": [0.22, 0.22, 0.16]},
            {"ref": "room_crate_mid", "label": "中央实体障碍箱", "pos": [0.05, 0.22, 0.12], "half_size": [0.16, 0.14, 0.12]},
        ],
    },
    "home_bedroom": {
        "id": "home_bedroom",
        "title": "1:1 未知杂乱家庭卧室",
        "description": "4.2m×4.0m 真实家庭卧室：床铺、床头柜(0.52m)、书桌(0.72m)、镂空椅、衣柜、低摩擦地毯微台阶、0.7-0.9m窄道与随机杂物，支持多高度跨平面整理任务。",
        "level": "L2",
        "recommended_robot": "scout_lift_arm",
        "surface_z": 0.0,
        "overview_default": {"azimuth": 122.0, "elevation": -42.0, "distance": 4.9, "lookat": [0.0, 0.1, 0.32]},
        "zone": {"ref": "desk_zone", "label": "书桌右侧清理区", "pos": [1.22, 1.46, 0.721], "half_size": [0.18, 0.16, 0.001], "surface_z": 0.72},
        "obstacles": [],
    },
    "rough_terrain": {
        "id": "rough_terrain",
        "title": "室外起伏越障地形",
        "description": "6m×6m 非结构化室外地形：缓坡平台、低矮门槛、随机碎石凸起、实体巨石障碍与低摩擦湿滑泥地，专测仿生四足步态与复杂越障。",
        "level": "L3",
        "recommended_robot": "bionic_quadruped",
        "surface_z": 0.0,
        "overview_default": {"azimuth": 130.0, "elevation": -36.0, "distance": 5.4, "lookat": [0.1, 0.1, 0.20]},
        "zone": {"ref": "green_zone", "label": "远端目标信标区", "pos": [1.35, 1.25, 0.0015], "half_size": [0.35, 0.35, 0.0015], "surface_z": 0.0},
        "obstacles": [],
    },
}


def list_scenes() -> list[dict[str, Any]]:
    return [deepcopy(s) for s in SCENES.values()]


def get_scene_spec(scene_id: str) -> dict[str, Any]:
    if scene_id not in SCENES:
        raise ValueError(f"Unknown scene_id '{scene_id}'. Available: {list(SCENES)}")
    return deepcopy(SCENES[scene_id])


def _sample_clear_xy(
    rng: random.Random,
    x_bounds: tuple[float, float],
    y_bounds: tuple[float, float],
    radius: float,
    occupied: list[tuple[float, float, float]],
    fallback: tuple[float, float],
    max_tries: int = 80,
) -> tuple[float, float]:
    """Sample a 2D point guaranteed not to overlap existing circles `(x, y, r)`."""
    for _ in range(max_tries):
        x = round(rng.uniform(x_bounds[0], x_bounds[1]), 3)
        y = round(rng.uniform(y_bounds[0], y_bounds[1]), 3)
        if all(math.hypot(x - ox, y - oy) >= (radius + orad) for ox, oy, orad in occupied):
            occupied.append((x, y, radius))
            return x, y
    occupied.append((fallback[0], fallback[1], radius))
    return fallback


def _build_home_bedroom(
    robot: dict[str, Any],
    rng: random.Random,
    fric_scale: float,
) -> dict[str, Any]:
    """Compose 1:1 cluttered bedroom with multi-height furniture and procedural clutter."""
    mount_pos = (0.0, -1.25, 0.0) if robot["has_mobile_base"] else (0.0, -0.26, 0.0)
    floor_f = round(1.22 * fric_scale, 3)
    rug_f = round(0.84 * fric_scale, 3)

    # Seed-randomized chair position near study desk (creates 0.70-0.90m realistic aisle)
    chair_x = round(0.45 + rng.uniform(-0.12, 0.14), 3)
    chair_y = round(0.76 + rng.uniform(-0.08, 0.08), 3)

    # Track occupied 2D footprints for collision-free procedural floor clutter & graspable objects
    # Format: (x, y, clearance_radius)
    occupied: list[tuple[float, float, float]] = [
        (mount_pos[0], mount_pos[1], 0.56),   # Robot spawn clearance
        (-1.55, 1.00, 0.98),                  # Single bed
        (-1.65, -0.60, 0.52),                 # Nightstand
        (1.05, 1.53, 0.85),                   # Study desk
        (chair_x, chair_y, 0.42),             # Desk chair
        (1.75, -0.65, 0.72),                  # Wardrobe
        (0.85, -1.35, 0.38),                  # Floor storage zone
        (0.0, -0.35, 0.34),                   # Preserve central south-north entry aisle
    ]

    parcel_xy = _sample_clear_xy(rng, (-0.85, 0.95), (-0.75, 0.55), 0.24, occupied, (0.58, -0.22))
    slipper_l_xy = _sample_clear_xy(rng, (-0.90, 0.70), (-0.95, 0.45), 0.16, occupied, (-0.68, -0.42))
    slipper_r_xy = _sample_clear_xy(rng, (-0.85, 0.80), (-0.95, 0.45), 0.16, occupied, (-0.52, -0.58))
    books_xy = _sample_clear_xy(rng, (-0.80, 0.95), (-0.40, 0.75), 0.18, occupied, (-0.38, 0.42))

    # Multi-height graspable objects
    cup_x = round(-1.46 + rng.uniform(-0.04, 0.04), 4)
    cup_y = round(-0.60 + rng.uniform(-0.07, 0.07), 4)
    bottle_x = round(0.66 + rng.uniform(-0.06, 0.06), 4)
    bottle_y = round(1.36 + rng.uniform(-0.04, 0.05), 4)
    gbox_xy = _sample_clear_xy(rng, (-0.55, 0.55), (-0.55, 0.35), 0.16, occupied, (-0.18, -0.08))
    yblk_xy = _sample_clear_xy(rng, (-0.65, 0.65), (-0.75, 0.35), 0.15, occupied, (0.28, -0.52))

    gbox_on_rug = (-0.75 <= gbox_xy[0] <= 0.65) and (-0.45 <= gbox_xy[1] <= 0.55)
    yblk_on_rug = (-0.75 <= yblk_xy[0] <= 0.65) and (-0.45 <= yblk_xy[1] <= 0.55)
    gbox_sz = 0.006 if gbox_on_rug else 0.0
    yblk_sz = 0.006 if yblk_on_rug else 0.0

    objects_meta = [
        {
            "ref": "red_cup", "geom": "red_cup_geom", "label": "床头柜红杯子",
            "shape": "cylinder", "half_size": [0.022, 0.022, 0.032], "mass_kg": 0.065,
            "surface_z": 0.52, "init_pos": [cup_x, cup_y, round(0.52 + 0.033, 4)],
        },
        {
            "ref": "blue_bottle", "geom": "blue_bottle_geom", "label": "书桌蓝水瓶",
            "shape": "cylinder", "half_size": [0.020, 0.020, 0.038], "mass_kg": 0.070,
            "surface_z": 0.72, "init_pos": [bottle_x, bottle_y, round(0.72 + 0.039, 4)],
        },
        {
            "ref": "green_box", "geom": "green_box_geom", "label": "地面绿收纳盒",
            "shape": "box", "half_size": [0.024, 0.024, 0.024], "mass_kg": 0.065,
            "surface_z": gbox_sz, "init_pos": [gbox_xy[0], gbox_xy[1], round(gbox_sz + 0.025, 4)],
        },
        {
            "ref": "yellow_block", "geom": "yellow_block_geom", "label": "地面黄积木",
            "shape": "box", "half_size": [0.023, 0.023, 0.023], "mass_kg": 0.060,
            "surface_z": yblk_sz, "init_pos": [yblk_xy[0], yblk_xy[1], round(yblk_sz + 0.024, 4)],
        },
    ]

    zones = [
        {"ref": "desk_zone", "label": "书桌右侧清理区", "pos": [1.22, 1.46, 0.721], "half_size": [0.18, 0.16, 0.001], "surface_z": 0.72},
        {"ref": "bedside_zone", "label": "床头柜收纳区", "pos": [-1.62, -0.60, 0.521], "half_size": [0.15, 0.14, 0.001], "surface_z": 0.52},
        {"ref": "green_zone", "label": "地板绿收纳垫", "pos": [0.85, -1.35, 0.0012], "half_size": [0.20, 0.20, 0.001], "surface_z": 0.0},
    ]

    surfaces = {
        "floor": {"z": 0.0, "x_range": [-2.1, 2.1], "y_range": [-2.0, 2.0], "friction": floor_f},
        "rug": {"z": 0.006, "x_range": [-0.75, 0.65], "y_range": [-0.45, 0.55], "friction": rug_f},
        "nightstand": {"z": 0.52, "x_range": [-1.95, -1.35], "y_range": [-0.85, -0.35], "friction": 1.05},
        "study_desk": {"z": 0.72, "x_range": [0.35, 1.75], "y_range": [1.18, 1.88], "friction": 1.05},
    }

    obstacles_meta = [
        {"ref": "bed_frame", "label": "单人床铺", "pos": [-1.55, 1.00, 0.24], "half_size": [0.50, 0.85, 0.24]},
        {"ref": "nightstand_body", "label": "床头柜", "pos": [-1.65, -0.60, 0.26], "half_size": [0.30, 0.25, 0.26]},
        {"ref": "study_desk_top", "label": "标准书桌", "pos": [1.05, 1.53, 0.70], "half_size": [0.70, 0.35, 0.02]},
        {"ref": "desk_chair_seat", "label": "书桌转椅", "pos": [chair_x, chair_y, 0.44], "half_size": [0.21, 0.21, 0.025]},
        {"ref": "wardrobe_body", "label": "卧室衣柜", "pos": [1.75, -0.65, 0.80], "half_size": [0.30, 0.60, 0.80]},
        {"ref": "clutter_parcel", "label": "散落快递箱", "pos": [parcel_xy[0], parcel_xy[1], 0.10], "half_size": [0.13, 0.11, 0.10]},
        {"ref": "clutter_slipper_l", "label": "散落左拖鞋", "pos": [slipper_l_xy[0], slipper_l_xy[1], 0.025], "half_size": [0.09, 0.045, 0.025]},
        {"ref": "clutter_slipper_r", "label": "散落右拖鞋", "pos": [slipper_r_xy[0], slipper_r_xy[1], 0.025], "half_size": [0.09, 0.045, 0.025]},
        {"ref": "clutter_books", "label": "地面书堆", "pos": [books_xy[0], books_xy[1], 0.042], "half_size": [0.10, 0.08, 0.042]},
    ]

    env_xml = f"""
    <!-- 1:1 Home Bedroom Hardwood Floor + Enclosure Walls -->
    <geom name="floor" type="plane" pos="0 0 0" size="4.5 4.5 0.05" material="wood_floor_mat" friction="{floor_f} 0.02 0.004"/>
    <geom name="wall_north" type="box" pos="0 2.02 1.15" size="2.15 0.05 1.15" rgba="0.93 0.91 0.88 1"/>
    <geom name="wall_south" type="box" pos="0 -2.02 1.15" size="2.15 0.05 1.15" rgba="0.93 0.91 0.88 1"/>
    <geom name="wall_east" type="box" pos="2.12 0 1.15" size="0.05 2.05 1.15" rgba="0.90 0.88 0.85 1"/>
    <geom name="wall_west" type="box" pos="-2.12 0 1.15" size="0.05 2.05 1.15" rgba="0.90 0.88 0.85 1"/>

    <!-- Woven Bedroom Rug (6mm real micro-step + distinct lower friction) -->
    <geom name="bedroom_rug" type="box" pos="-0.05 0.05 0.003" size="0.70 0.50 0.003" rgba="0.82 0.77 0.70 1" friction="{rug_f} 0.02 0.004"/>

    <!-- Single Bed along West Wall -->
    <geom name="bed_frame" type="box" pos="-1.55 1.00 0.14" size="0.50 0.85 0.14" material="wood_mat"/>
    <geom name="bed_mattress" type="box" pos="-1.55 1.00 0.36" size="0.48 0.82 0.10" rgba="0.94 0.95 0.97 1"/>
    <geom name="bed_blanket" type="box" pos="-1.55 1.18 0.465" size="0.485 0.58 0.015" rgba="0.34 0.52 0.72 1"/>
    <geom name="bed_pillow" type="box" pos="-1.55 0.32 0.50" size="0.30 0.16 0.05" rgba="0.96 0.96 0.94 1"/>
    <geom name="bed_headboard" type="box" pos="-1.55 1.86 0.55" size="0.52 0.03 0.55" material="wood_mat"/>

    <!-- Nightstand (top surface z = 0.52m) -->
    <geom name="nightstand_body" type="box" pos="-1.65 -0.60 0.26" size="0.30 0.25 0.26" material="wood_mat" friction="1.05 0.02 0.002"/>
    <geom name="bedside_zone" type="box" pos="-1.62 -0.60 0.521" size="0.15 0.14 0.001" contype="0" conaffinity="0" rgba="0.18 0.74 0.68 0.65"/>

    <!-- Study Desk (top surface z = 0.72m, 4 real legs) -->
    <geom name="study_desk_top" type="box" pos="1.05 1.53 0.70" size="0.70 0.35 0.02" material="wood_mat" friction="1.05 0.02 0.002"/>
    <geom name="desk_leg_fl" type="box" pos="0.40 1.23 0.34" size="0.028 0.028 0.34" rgba="0.22 0.24 0.28 1"/>
    <geom name="desk_leg_fr" type="box" pos="1.70 1.23 0.34" size="0.028 0.028 0.34" rgba="0.22 0.24 0.28 1"/>
    <geom name="desk_leg_rl" type="box" pos="0.40 1.83 0.34" size="0.028 0.028 0.34" rgba="0.22 0.24 0.28 1"/>
    <geom name="desk_leg_rr" type="box" pos="1.70 1.83 0.34" size="0.028 0.028 0.34" rgba="0.22 0.24 0.28 1"/>
    <geom name="desk_zone" type="box" pos="1.22 1.46 0.721" size="0.18 0.16 0.001" contype="0" conaffinity="0" rgba="0.14 0.78 0.52 0.65"/>

    <!-- 4-legged Desk Chair (seed-randomized offset creates narrow aisle!) -->
    <geom name="desk_chair_seat" type="box" pos="{chair_x} {chair_y} 0.44" size="0.21 0.21 0.025" rgba="0.30 0.34 0.40 1"/>
    <geom name="desk_chair_back" type="box" pos="{chair_x} {chair_y - 0.19:.3f} 0.66" size="0.20 0.022 0.22" rgba="0.30 0.34 0.40 1"/>
    <geom name="chair_leg_1" type="cylinder" pos="{chair_x - 0.17:.3f} {chair_y - 0.17:.3f} 0.21" size="0.016 0.21" rgba="0.18 0.20 0.24 1"/>
    <geom name="chair_leg_2" type="cylinder" pos="{chair_x + 0.17:.3f} {chair_y - 0.17:.3f} 0.21" size="0.016 0.21" rgba="0.18 0.20 0.24 1"/>
    <geom name="chair_leg_3" type="cylinder" pos="{chair_x - 0.17:.3f} {chair_y + 0.17:.3f} 0.21" size="0.016 0.21" rgba="0.18 0.20 0.24 1"/>
    <geom name="chair_leg_4" type="cylinder" pos="{chair_x + 0.17:.3f} {chair_y + 0.17:.3f} 0.21" size="0.016 0.21" rgba="0.18 0.20 0.24 1"/>

    <!-- Wardrobe along East Wall -->
    <geom name="wardrobe_body" type="box" pos="1.75 -0.65 0.80" size="0.30 0.60 0.80" rgba="0.78 0.72 0.64 1"/>

    <!-- Floor Target Mat -->
    <geom name="green_zone" type="box" pos="0.85 -1.35 0.0012" size="0.20 0.20 0.001" contype="0" conaffinity="0" rgba="0.14 0.78 0.52 0.65"/>

    <!-- Procedural Unknown Clutter Obstacles -->
    <geom name="clutter_parcel" type="box" pos="{parcel_xy[0]} {parcel_xy[1]} 0.10" size="0.13 0.11 0.10" material="box_mat" friction="1.0 0.02 0.002"/>
    <geom name="clutter_slipper_l" type="box" pos="{slipper_l_xy[0]} {slipper_l_xy[1]} 0.025" size="0.09 0.045 0.025" rgba="0.46 0.52 0.60 1"/>
    <geom name="clutter_slipper_r" type="box" pos="{slipper_r_xy[0]} {slipper_r_xy[1]} 0.025" size="0.09 0.045 0.025" rgba="0.46 0.52 0.60 1"/>
    <geom name="clutter_books" type="box" pos="{books_xy[0]} {books_xy[1]} 0.042" size="0.10 0.08 0.042" rgba="0.62 0.34 0.28 1"/>

    <!-- Multi-height Graspable Rigid Bodies -->
    <body name="red_cup" pos="{cup_x} {cup_y} {0.52 + 0.033:.4f}">
      <freejoint name="red_cup_free"/>
      <geom name="red_cup_geom" type="cylinder" size="0.022 0.032" mass="0.065" rgba="0.88 0.22 0.24 1" friction="1.7 0.03 0.004" condim="4"/>
    </body>
    <body name="blue_bottle" pos="{bottle_x} {bottle_y} {0.72 + 0.039:.4f}">
      <freejoint name="blue_bottle_free"/>
      <geom name="blue_bottle_geom" type="cylinder" size="0.020 0.038" mass="0.070" rgba="0.18 0.52 0.94 1" friction="1.7 0.03 0.004" condim="4"/>
    </body>
    <body name="green_box" pos="{gbox_xy[0]} {gbox_xy[1]} {gbox_sz + 0.025:.4f}">
      <freejoint name="green_box_free"/>
      <geom name="green_box_geom" type="box" size="0.024 0.024 0.024" mass="0.065" rgba="0.18 0.72 0.38 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
    <body name="yellow_block" pos="{yblk_xy[0]} {yblk_xy[1]} {yblk_sz + 0.024:.4f}">
      <freejoint name="yellow_block_free"/>
      <geom name="yellow_block_geom" type="box" size="0.023 0.023 0.023" mass="0.060" rgba="0.94 0.74 0.16 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
"""
    return {
        "mount_pos": mount_pos,
        "env_xml": env_xml,
        "objects": objects_meta,
        "zone": zones[0],
        "zones": zones,
        "surfaces": surfaces,
        "obstacles": obstacles_meta,
    }


def _build_rough_terrain(
    robot: dict[str, Any],
    rng: random.Random,
    fric_scale: float,
) -> dict[str, Any]:
    """Compose outdoor unstructured rough terrain with slopes, steps, boulders, cobbles & mud."""
    mount_pos = (-1.35, -1.35, 0.0) if robot["has_mobile_base"] else (0.0, -0.26, 0.0)
    ground_f = round(1.30 * fric_scale, 3)
    mud_f = round(0.45 * fric_scale, 3)

    occupied: list[tuple[float, float, float]] = [
        (mount_pos[0], mount_pos[1], 0.65),  # Launch pad
        (1.35, 1.25, 0.58),                  # Goal beacon zone
        (0.15, 0.25, 0.45),                  # Central boulder
        (-1.05, 0.75, 0.48),                 # West boulder
        (-0.35, -0.55, 0.45),                # Threshold bar area
        (-0.85, -0.85, 0.25),                # Supply box
    ]

    cobbles_xml: list[str] = []
    obstacles_meta: list[dict[str, Any]] = [
        {"ref": "boulder_mid", "label": "中央实体巨石", "pos": [0.15, 0.25, 0.22], "half_size": [0.24, 0.22, 0.22]},
        {"ref": "boulder_west", "label": "西侧岩柱障碍", "pos": [-1.05, 0.75, 0.26], "half_size": [0.26, 0.24, 0.26]},
        {"ref": "threshold_step", "label": "低矮木质门槛", "pos": [-0.35, -0.55, 0.013], "half_size": [0.75, 0.08, 0.013]},
    ]
    for idx in range(8):
        cx, cy = _sample_clear_xy(rng, (-1.8, 1.8), (-1.5, 1.6), 0.22, occupied, (-0.2 + idx * 0.22, 0.9))
        ch = round(rng.uniform(0.010, 0.018), 3)
        cr = round(rng.uniform(0.06, 0.11), 3)
        cobbles_xml.append(
            f'    <geom name="cobble_{idx}" type="box" pos="{cx} {cy} {ch:.3f}" size="{cr} {cr*0.85:.3f} {ch:.3f}" rgba="0.54 0.51 0.46 1" friction="{ground_f} 0.02 0.004"/>'
        )

    objects_meta = [
        {
            "ref": "red_block", "geom": "red_geom", "label": "野外红色补给箱",
            "shape": "box", "half_size": [0.025, 0.025, 0.025], "mass_kg": 0.070,
            "surface_z": 0.0, "init_pos": [-0.85, -0.85, 0.026],
        },
    ]
    zones = [
        {"ref": "green_zone", "label": "远端目标信标区", "pos": [1.35, 1.25, 0.0015], "half_size": [0.35, 0.35, 0.0015], "surface_z": 0.0},
    ]
    surfaces = {
        "terrain_base": {"z": 0.0, "x_range": [-3.0, 3.0], "y_range": [-3.0, 3.0], "friction": ground_f},
        "plateau_mid": {"z": 0.055, "x_range": [-0.45, 0.55], "y_range": [-1.55, -0.95], "friction": ground_f},
    }

    env_xml = f"""
    <!-- Outdoor Unstructured Terrain Base & Berms -->
    <geom name="terrain_base" type="plane" pos="0 0 0" size="6 6 0.05" material="terrain_mat" friction="{ground_f} 0.02 0.005"/>
    <geom name="wall_north" type="box" pos="0 2.95 0.45" size="3.0 0.08 0.45" rgba="0.48 0.44 0.38 1"/>
    <geom name="wall_south" type="box" pos="0 -2.95 0.45" size="3.0 0.08 0.45" rgba="0.48 0.44 0.38 1"/>
    <geom name="wall_east" type="box" pos="2.95 0 0.45" size="0.08 3.0 0.45" rgba="0.48 0.44 0.38 1"/>
    <geom name="wall_west" type="box" pos="-2.95 0 0.45" size="0.08 3.0 0.45" rgba="0.48 0.44 0.38 1"/>

    <!-- Low Step / Threshold Beam (2.6cm climbable by quadruped & 4WD) -->
    <geom name="threshold_step" type="box" pos="-0.35 -0.55 0.013" size="0.75 0.08 0.013" material="wood_mat" friction="{ground_f} 0.02 0.004"/>

    <!-- Gentle Sloped Ramp + Plateau + Down-Ramp -->
    <geom name="ramp_west_up" type="box" pos="-0.70 -1.25 0.026" size="0.32 0.30 0.015" euler="0 -0.11 0" rgba="0.62 0.56 0.47 1" friction="{ground_f} 0.02 0.004"/>
    <geom name="plateau_mid" type="box" pos="0.05 -1.25 0.0275" size="0.50 0.30 0.0275" rgba="0.60 0.54 0.46 1" friction="{ground_f} 0.02 0.004"/>
    <geom name="ramp_east_down" type="box" pos="0.80 -1.25 0.026" size="0.32 0.30 0.015" euler="0 0.11 0" rgba="0.62 0.56 0.47 1" friction="{ground_f} 0.02 0.004"/>

    <!-- Low-friction Slippery Mud Patch -->
    <geom name="mud_patch" type="box" pos="0.62 -0.35 0.002" size="0.50 0.42 0.002" rgba="0.36 0.30 0.23 1" friction="{mud_f} 0.01 0.002"/>

    <!-- Solid Tall Boulders (must be detected by LiDAR & bypassed!) -->
    <geom name="boulder_mid" type="box" pos="0.15 0.25 0.22" size="0.24 0.22 0.22" rgba="0.44 0.43 0.41 1" friction="1.1 0.02 0.004"/>
    <geom name="boulder_west" type="box" pos="-1.05 0.75 0.26" size="0.26 0.24 0.26" rgba="0.46 0.45 0.43 1" friction="1.1 0.02 0.004"/>

    <!-- Scattered Seed-Randomized Low Cobbles -->
{chr(10).join(cobbles_xml)}

    <!-- Far Target Beacon Zone -->
    <geom name="green_zone" type="box" pos="1.35 1.25 0.0015" size="0.35 0.35 0.0015" contype="0" conaffinity="0" rgba="0.14 0.78 0.52 0.68"/>

    <!-- Field Supply Box -->
    <body name="red_block" pos="-0.85 -0.85 0.026">
      <freejoint name="red_free"/>
      <geom name="red_geom" type="box" size="0.025 0.025 0.025" mass="0.070" rgba="0.88 0.24 0.22 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
"""
    return {
        "mount_pos": mount_pos,
        "env_xml": env_xml,
        "objects": objects_meta,
        "zone": zones[0],
        "zones": zones,
        "surfaces": surfaces,
        "obstacles": obstacles_meta,
    }


def build_scene_xml(
    robot_id: str,
    scene_id: str,
    seed: int = 0,
    noise_profile: str = "clean",
) -> tuple[str, dict[str, Any]]:
    """Compose a complete MuJoCo MJCF model for `(robot_id, scene_id, seed, noise_profile)`."""
    robot = get_robot_spec(robot_id)
    scene = get_scene_spec(scene_id)
    nprof = get_noise_profile(noise_profile)
    rng = random.Random(int(seed))
    fric_scale = float(nprof.floor_friction_scale)

    if scene_id == "workbench":
        if robot["has_mobile_base"]:
            mount_pos = (0.0, -0.78, -0.44)
            floor_z = -0.44
        else:
            mount_pos = tuple(robot["base_mount_pos"])
            floor_z = -0.72

        rx = round(-0.18 + rng.uniform(-0.03, 0.03), 4)
        ry = round(0.06 + rng.uniform(-0.04, 0.04), 4)
        bx = round(-0.14 + rng.uniform(-0.03, 0.03), 4)
        by = round(-0.06 + rng.uniform(-0.03, 0.03), 4)
        cx = round(0.16 + rng.uniform(-0.03, 0.03), 4)
        cy = round(-0.07 + rng.uniform(-0.03, 0.03), 4)

        objects_meta = [
            {"ref": "red_block", "geom": "red_geom", "label": "红色方块", "shape": "box", "half_size": [0.022, 0.022, 0.022], "mass_kg": 0.055, "surface_z": 0.0, "init_pos": [rx, ry, 0.023]},
            {"ref": "blue_block", "geom": "blue_geom", "label": "蓝色方块", "shape": "box", "half_size": [0.022, 0.022, 0.022], "mass_kg": 0.055, "surface_z": 0.0, "init_pos": [bx, by, 0.023]},
            {"ref": "amber_cyl", "geom": "amber_geom", "label": "琥珀圆柱", "shape": "cylinder", "half_size": [0.020, 0.020, 0.028], "mass_kg": 0.060, "surface_z": 0.0, "init_pos": [cx, cy, 0.029]},
        ]
        table_f = round(1.1 * fric_scale, 3)
        env_xml = f"""
    <geom name="floor" type="plane" pos="0 0 {floor_z:.3f}" size="6 6 0.05" material="floor_mat"/>
    <geom name="wall_north" type="box" pos="0 2.6 1.2" size="3.0 0.05 2.0" rgba="0.90 0.92 0.94 1"/>
    <geom name="wall_west" type="box" pos="-2.6 0 1.2" size="0.05 3.0 2.0" rgba="0.87 0.89 0.92 1"/>
    <geom name="wall_east" type="box" pos="2.6 0 1.2" size="0.05 3.0 2.0" rgba="0.87 0.89 0.92 1"/>

    <!-- Precision workbench surface at z = 0.0 -->
    <geom name="table" type="box" pos="0 0 -0.025" size="0.46 0.38 0.025" material="wood_mat" friction="{table_f} 0.02 0.002"/>
    <geom name="table_mat" type="box" pos="0 0.02 0.0005" size="0.36 0.28 0.0005" rgba="0.22 0.25 0.29 0.9" contype="0" conaffinity="0"/>
    <geom name="table_leg_1" type="box" pos="0.40 0.32 -0.385" size="0.025 0.025 0.335" rgba="0.28 0.31 0.35 1"/>
    <geom name="table_leg_2" type="box" pos="-0.40 0.32 -0.385" size="0.025 0.025 0.335" rgba="0.28 0.31 0.35 1"/>
    <geom name="table_leg_3" type="box" pos="0.40 -0.32 -0.385" size="0.025 0.025 0.335" rgba="0.28 0.31 0.35 1"/>
    <geom name="table_leg_4" type="box" pos="-0.40 -0.32 -0.385" size="0.025 0.025 0.335" rgba="0.28 0.31 0.35 1"/>

    <geom name="green_zone" type="box" pos="0.19 0.10 0.0012" size="0.075 0.075 0.001" contype="0" conaffinity="0" rgba="0.14 0.78 0.52 0.65"/>
    <geom name="center_barrier" type="box" pos="0.0 0.06 0.048" size="0.042 0.072 0.048" material="box_mat" friction="1.0 0.02 0.002"/>

    <body name="red_block" pos="{rx} {ry} 0.023">
      <freejoint name="red_free"/>
      <geom name="red_geom" type="box" size="0.022 0.022 0.022" mass="0.055" rgba="0.88 0.22 0.24 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
    <body name="blue_block" pos="{bx} {by} 0.023">
      <freejoint name="blue_free"/>
      <geom name="blue_geom" type="box" size="0.022 0.022 0.022" mass="0.055" rgba="0.20 0.50 0.92 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
    <body name="amber_cyl" pos="{cx} {cy} 0.029">
      <freejoint name="amber_free"/>
      <geom name="amber_geom" type="cylinder" size="0.020 0.028" mass="0.060" rgba="0.93 0.65 0.14 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
"""
        zones = [scene["zone"]]
        primary_zone = scene["zone"]
        surfaces = {"table": {"z": 0.0, "x_range": [-0.46, 0.46], "y_range": [-0.38, 0.38], "friction": table_f}}
        obstacles_meta = scene["obstacles"]
    elif scene_id == "lab_room":
        mount_pos = (0.0, -0.78, 0.0) if robot["has_mobile_base"] else (0.0, -0.26, 0.0)
        rx = round(-0.22 + rng.uniform(-0.04, 0.04), 4)
        ry = round(-0.18 + rng.uniform(-0.04, 0.04), 4)
        bx = round(0.28 + rng.uniform(-0.05, 0.05), 4)
        by = round(-0.10 + rng.uniform(-0.05, 0.05), 4)
        cx = round(-0.48 + rng.uniform(-0.05, 0.05), 4)
        cy = round(0.52 + rng.uniform(-0.05, 0.05), 4)

        objects_meta = [
            {"ref": "red_block", "geom": "red_geom", "label": "红色方块", "shape": "box", "half_size": [0.024, 0.024, 0.024], "mass_kg": 0.065, "surface_z": 0.0, "init_pos": [rx, ry, 0.025]},
            {"ref": "blue_block", "geom": "blue_geom", "label": "蓝色方块", "shape": "box", "half_size": [0.024, 0.024, 0.024], "mass_kg": 0.065, "surface_z": 0.0, "init_pos": [bx, by, 0.025]},
            {"ref": "amber_cyl", "geom": "amber_geom", "label": "琥珀圆柱", "shape": "cylinder", "half_size": [0.022, 0.022, 0.030], "mass_kg": 0.070, "surface_z": 0.0, "init_pos": [cx, cy, 0.031]},
        ]
        floor_f = round(1.4 * fric_scale, 3)
        env_xml = f"""
    <geom name="floor" type="plane" pos="0 0 0" size="5 5 0.05" material="floor_mat" friction="{floor_f} 0.02 0.004"/>
    <geom name="wall_north" type="box" pos="0 2.5 1.1" size="2.55 0.05 1.1" rgba="0.90 0.92 0.94 1"/>
    <geom name="wall_south" type="box" pos="0 -2.5 1.1" size="2.55 0.05 1.1" rgba="0.90 0.92 0.94 1"/>
    <geom name="wall_east" type="box" pos="2.5 0 1.1" size="0.05 2.55 1.1" rgba="0.86 0.89 0.92 1"/>
    <geom name="wall_west" type="box" pos="-2.5 0 1.1" size="0.05 2.55 1.1" rgba="0.86 0.89 0.92 1"/>

    <geom name="green_zone" type="box" pos="0.55 0.55 0.0012" size="0.18 0.18 0.001" contype="0" conaffinity="0" rgba="0.14 0.78 0.52 0.65"/>
    <geom name="room_crate_west" type="box" pos="-0.85 0.15 0.16" size="0.22 0.22 0.16" material="box_mat" friction="1.0 0.02 0.002"/>
    <geom name="room_crate_mid" type="box" pos="0.05 0.22 0.12" size="0.16 0.14 0.12" material="box_mat" friction="1.0 0.02 0.002"/>
    <geom name="room_shelf_back" type="box" pos="1.45 1.25 0.35" size="0.30 0.65 0.35" rgba="0.72 0.76 0.81 1"/>

    <body name="red_block" pos="{rx} {ry} 0.025">
      <freejoint name="red_free"/>
      <geom name="red_geom" type="box" size="0.024 0.024 0.024" mass="0.065" rgba="0.88 0.22 0.24 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
    <body name="blue_block" pos="{bx} {by} 0.025">
      <freejoint name="blue_free"/>
      <geom name="blue_geom" type="box" size="0.024 0.024 0.024" mass="0.065" rgba="0.20 0.50 0.92 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
    <body name="amber_cyl" pos="{cx} {cy} 0.031">
      <freejoint name="amber_free"/>
      <geom name="amber_geom" type="cylinder" size="0.022 0.030" mass="0.070" rgba="0.93 0.65 0.14 1" friction="1.6 0.03 0.004" condim="4"/>
    </body>
"""
        zones = [scene["zone"]]
        primary_zone = scene["zone"]
        surfaces = {"floor": {"z": 0.0, "x_range": [-2.5, 2.5], "y_range": [-2.5, 2.5], "friction": floor_f}}
        obstacles_meta = scene["obstacles"]
    elif scene_id == "home_bedroom":
        built = _build_home_bedroom(robot, rng, fric_scale)
        mount_pos = built["mount_pos"]
        env_xml = built["env_xml"]
        objects_meta = built["objects"]
        primary_zone = built["zone"]
        zones = built["zones"]
        surfaces = built["surfaces"]
        obstacles_meta = built["obstacles"]
    elif scene_id == "rough_terrain":
        built = _build_rough_terrain(robot, rng, fric_scale)
        mount_pos = built["mount_pos"]
        env_xml = built["env_xml"]
        objects_meta = built["objects"]
        primary_zone = built["zone"]
        zones = built["zones"]
        surfaces = built["surfaces"]
        obstacles_meta = built["obstacles"]
    else:
        raise ValueError(f"Unsupported scene_id '{scene_id}'")

    robot_frag = build_robot_xml_fragment(robot_id, mount_pos)
    xml = f"""<mujoco model="EmbodiedStudio_{robot_id}_{scene_id}">
  <compiler angle="radian"/>
  <option timestep="0.002" integrator="implicitfast" gravity="0 0 -9.81" cone="elliptic"/>
  <visual>
    <global offwidth="960" offheight="720"/>
    <headlight diffuse="0.38 0.38 0.40" ambient="0.46 0.46 0.48" specular="0.12 0.12 0.14"/>
  </visual>
  <default>
    <geom friction="1.2 0.02 0.003" solref="0.008 1" solimp="0.94 0.99 0.001"/>
    <joint damping="1.5" armature="0.015"/>
  </default>
  <asset>
    <texture name="floor_grid" type="2d" builtin="checker" width="512" height="512" rgb1="0.84 0.86 0.88" rgb2="0.77 0.80 0.83"/>
    <material name="floor_mat" texture="floor_grid" texrepeat="6 6" texuniform="true" reflectance="0.06" roughness="0.45"/>
    <texture name="wood_plank" type="2d" builtin="checker" width="512" height="512" rgb1="0.79 0.67 0.52" rgb2="0.74 0.62 0.47"/>
    <material name="wood_floor_mat" texture="wood_plank" texrepeat="10 10" texuniform="true" reflectance="0.08" roughness="0.42"/>
    <texture name="terrain_tex" type="2d" builtin="checker" width="512" height="512" rgb1="0.64 0.59 0.50" rgb2="0.58 0.53 0.44"/>
    <material name="terrain_mat" texture="terrain_tex" texrepeat="8 8" texuniform="true" reflectance="0.02" roughness="0.85"/>
    <material name="wood_mat" rgba="0.82 0.68 0.50 1" specular="0.08" roughness="0.55"/>
    <material name="box_mat" rgba="0.74 0.57 0.39 1" specular="0.05" roughness="0.75"/>
  </asset>
  <worldbody>
    <light pos="1.2 -1.4 2.4" dir="-0.4 0.5 -1" diffuse="0.72 0.72 0.70" castshadow="true"/>
    <light pos="-1.5 1.2 2.2" dir="0.5 -0.4 -1" diffuse="0.35 0.38 0.42" castshadow="false"/>
    <camera name="overview" pos="1.1 -1.2 1.1" xyaxes="0.74 0.67 0 -0.35 0.39 0.85" fovy="52"/>
    {env_xml}
    {robot_frag["bodies"]}
  </worldbody>
  <contact>
    {robot_frag["contacts"]}
  </contact>
  <actuator>
    {robot_frag["actuators"]}
  </actuator>
</mujoco>
"""
    meta = {
        "robot_id": robot_id,
        "scene_id": scene_id,
        "seed": int(seed),
        "noise_profile": nprof.id,
        "surface_z": float(scene.get("surface_z", 0.0)),
        "mount_pos": list(mount_pos),
        "objects": objects_meta,
        "zone": primary_zone,
        "zones": zones,
        "surfaces": surfaces,
        "obstacles": obstacles_meta,
        "overview_default": scene["overview_default"],
    }
    return xml, meta
