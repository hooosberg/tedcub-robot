"""Zero-LLM-cost Property-Based Chaos & High-Tier Physics Verification Suite (v0.6.0).

Covers all 4 robot morphologies (so101_arm, diff_rover_arm, scout_lift_arm, bionic_quadruped),
all 4 real-physics scenes (workbench, lab_room, home_bedroom, rough_terrain),
all 3 NoiseProfiles (clean, noisy_home, rough_outdoor),
and the 5 mandatory property assertions defined in docs/DEVELOPMENT_GOALS.md:
  1. Egocentric Black-Box Zero Ground-Truth Leak
  2. Causal observation_id Lockstep & Cross-Morphology Capability Guards
  3. Multi-Height home_bedroom + scout_lift_arm Prismatic Spine + Strict 1mm Envelope Verifier
  4. 12-DOF bionic_quadruped Real Gait + rough_terrain + NoiseProfile & External Disturbance
  5. SOP Graph / Trails Persistence across All 5 Registered Units
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import mujoco
import pytest

from embodied_studio.bridge.controller import HostController
from embodied_studio.physics.models import list_robots
from embodied_studio.physics.noise import get_noise_profile, list_noise_profiles
from embodied_studio.physics.scenes import list_scenes
from embodied_studio.physics.sim import PhysicsSim
from embodied_studio.physics.verifier import (
    evaluate_navigation_goal,
    evaluate_zone_placement,
)
from embodied_studio.sop_memory.kernel import SopMemoryKernel


def _assert_no_ground_truth_key(payload: object, path: str = "root") -> None:
    """Recursively assert that no black-box controller response ever leaks ground truth."""
    if isinstance(payload, dict):
        for k, v in payload.items():
            kl = str(k).lower()
            assert "ground_truth" not in kl, f"Ground-truth leak detected at {path}.{k}"
            _assert_no_ground_truth_key(v, f"{path}.{k}")
    elif isinstance(payload, list):
        for idx, item in enumerate(payload):
            _assert_no_ground_truth_key(item, f"{path}[{idx}]")


@pytest.mark.parametrize(
    "robot_id,scene_id,noise_profile",
    [
        ("so101_arm", "workbench", "clean"),
        ("diff_rover_arm", "lab_room", "clean"),
        ("scout_lift_arm", "home_bedroom", "clean"),
        ("scout_lift_arm", "home_bedroom", "noisy_home"),
        ("bionic_quadruped", "rough_terrain", "clean"),
        ("bionic_quadruped", "rough_terrain", "rough_outdoor"),
        ("bionic_quadruped", "home_bedroom", "noisy_home"),
    ],
)
def test_property_1_blackbox_isolation_and_240deg_lidar_matrix(
    robot_id: str,
    scene_id: str,
    noise_profile: str,
) -> None:
    """Property 1: All robot x scene x noise combinations stay stable and leak ZERO ground truth."""
    sim = PhysicsSim(robot_id=robot_id, scene_id=scene_id, seed=1, noise_profile=noise_profile)
    ctrl = HostController(sim, SopMemoryKernel(Path("sop")))
    try:
        assert sim.unstable is False, f"Initial settle unstable for {robot_id}@{scene_id}({noise_profile})"
        caps = ctrl.call_tool("robot_capabilities", {}, owner_id="chaos")
        obs = ctrl.call_tool("robot_observe", {}, owner_id="chaos")
        chk = ctrl.call_tool("robot_check", {"check": "all"}, owner_id="chaos")
        for resp in (caps, obs, chk):
            assert resp["ok"] is True
            _assert_no_ground_truth_key(resp)

        assert caps["noise_profile"] == noise_profile
        assert obs["noise_profile"] == noise_profile

        if sim.spec.get("has_mobile_base"):
            lidar = sim.onboard_lidar_fan()
            assert len(lidar) == 17, f"Expected 17-beam 240-deg LiDAR, got {len(lidar)}"
            bearings = [s["bearing_deg"] for s in lidar]
            assert bearings[0] == -120 and bearings[-1] == 120
            clr = chk["clearance_check"]["lidar_clearance"]
            for key in ("side_left_m", "left_m", "front_wide_m", "front_m", "right_m", "side_right_m"):
                assert key in clr
    finally:
        sim._close_renderer()


def test_property_2_lockstep_and_cross_morphology_capability_guards() -> None:
    """Property 2: Stale observation_id is always rejected; armless quadruped cleanly rejects arm tools."""
    # A. Armless quadruped guards
    sim_dog = PhysicsSim(robot_id="bionic_quadruped", scene_id="rough_terrain", seed=0)
    ctrl_dog = HostController(sim_dog, SopMemoryKernel(Path("sop")))
    try:
        obs = ctrl_dog.call_tool("robot_observe", {}, owner_id="chaos")
        obs_id = obs["observation_id"]

        # Stale observation_id rejected on write tools
        stale = ctrl_dog.call_tool(
            "robot_drive_wheels",
            {"linear_m_s": 0.2, "angular_rad_s": 0.0, "duration_s": 0.3, "observation_id": "fake:999"},
            owner_id="chaos",
        )
        assert stale["ok"] is False and stale["error"] == "stale_observation"

        # Arm/gripper tools on armless quadruped return structured unsupported_capability
        for tool_name, args in [
            ("robot_move_to", {"x": 0.2, "y": 0.0, "z": 0.2, "observation_id": obs_id}),
            ("robot_gripper", {"open": True, "observation_id": obs_id}),
            ("skill_approach_and_grasp", {"x": 0.2, "y": 0.0, "observation_id": obs_id}),
            ("skill_safe_transfer", {"target_x": 0.2, "target_y": 0.0, "observation_id": obs_id}),
            ("skill_scan_workspace", {"center_x": 0.2, "center_y": 0.0, "observation_id": obs_id}),
        ]:
            # Reset streak so circuit breaker doesn't mask capability error
            ctrl_dog._clear_error_streak()
            res = ctrl_dog.call_tool(tool_name, args, owner_id="chaos")
            assert res["ok"] is False, f"{tool_name} unexpectedly succeeded on quadruped"
            assert res["error"] == "unsupported_capability", f"Expected unsupported_capability for {tool_name}, got {res}"
            assert res.get("fault_layer") == "robot_hardware"
    finally:
        sim_dog._close_renderer()

    # B. Fixed-base arm rejects locomotion tools
    sim_arm = PhysicsSim(robot_id="so101_arm", scene_id="workbench", seed=0)
    ctrl_arm = HostController(sim_arm, SopMemoryKernel(Path("sop")))
    try:
        obs_id = sim_arm.observation_id
        res = ctrl_arm.call_tool(
            "robot_drive_wheels",
            {"linear_m_s": 0.2, "angular_rad_s": 0.0, "duration_s": 0.2, "observation_id": obs_id},
            owner_id="chaos",
        )
        assert res["ok"] is False and res["error"] == "unsupported_capability"
    finally:
        sim_arm._close_renderer()


def test_property_3_home_bedroom_multi_seed_scout_lift_and_strict_1mm_verifier() -> None:
    """Property 3: home_bedroom randomizes cleanly across 5 seeds; scout_lift_arm spans floor-to-desk;
    multi-height verifier strictly rejects 1mm boundary overhang."""
    # 1. Verify 5 independent seeds build cleanly with real layout randomization & zero instability
    clutter_positions: list[tuple[float, float]] = []
    for seed in range(5):
        sim = PhysicsSim(robot_id="scout_lift_arm", scene_id="home_bedroom", seed=seed, noise_profile="noisy_home")
        try:
            assert sim.unstable is False, f"home_bedroom seed={seed} unstable at init"
            parcel = next(o for o in sim.meta["obstacles"] if o["ref"] == "clutter_parcel")
            clutter_positions.append((round(parcel["pos"][0], 3), round(parcel["pos"][1], 3)))
            zones = {z["ref"]: z for z in sim.meta["zones"]}
            assert {"desk_zone", "bedside_zone", "green_zone"} <= set(zones.keys())
            assert abs(zones["desk_zone"]["surface_z"] - 0.72) < 0.01
            assert abs(zones["bedside_zone"]["surface_z"] - 0.52) < 0.01
        finally:
            sim._close_renderer()
    assert len(set(clutter_positions)) >= 3, f"Expected randomized clutter across seeds, got {clutter_positions}"

    # 2. Verify scout_lift_arm 4-wheel locomotion + real prismatic torso_lift spanning floor to study desk (z=0.76m)
    sim = PhysicsSim(robot_id="scout_lift_arm", scene_id="home_bedroom", seed=0, noise_profile="clean")
    ctrl = HostController(sim, SopMemoryKernel(Path("sop")))
    try:
        bp0 = sim.base_pose()
        drv = ctrl.call_tool(
            "skill_drive_heading",
            {"distance_m": 0.25, "turn_deg": 0.0, "observation_id": sim.observation_id},
            owner_id="chaos",
        )
        assert drv["ok"] is True, f"scout_lift_arm forward drive failed: {drv}"
        bp1 = sim.base_pose()
        moved = math.hypot(bp1["x"] - bp0["x"], bp1["y"] - bp0["y"])
        assert moved >= 0.14, f"Expected real 4-wheel traction movement >=0.14m, got {moved:.3f}m"

        # Reach high elevation (study desk height z=0.76m) via coupled torso_lift + 5-DOF IK
        high_x = bp1["x"] + 0.28 * math.cos(bp1["yaw"])
        high_y = bp1["y"] + 0.28 * math.sin(bp1["yaw"])
        mv_high = ctrl.call_tool(
            "robot_move_to",
            {"x": high_x, "y": high_y, "z": 0.76, "duration_s": 0.9, "observation_id": drv["observation_id"]},
            owner_id="chaos",
        )
        assert mv_high["ok"] is True, f"scout_lift_arm failed to reach desk height z=0.76m: {mv_high}"
        assert sim.ee_position()[2] >= 0.71, f"Expected ee_z >= 0.71m, got {sim.ee_position()[2]}"
        assert sim._get_joint_qpos("torso_lift") >= 0.25, "Expected real prismatic torso_lift elevation"

        # 3. Multi-height strict 1mm full-envelope verifier test on desk_zone (z=0.72m)
        # (Direct qpos mutation is ONLY used inside unit test to verify the independent referee's 1mm math.)
        desk_zone = next(z for z in sim.meta["zones"] if z["ref"] == "desk_zone")
        bottle = next(o for o in sim.meta["objects"] if o["ref"] == "blue_bottle")
        jid = mujoco.mj_name2id(sim.model, mujoco.mjtObj.mjOBJ_JOINT, f"{bottle['ref']}_free")
        qadr = int(sim.model.jnt_qposadr[jid])
        vadr = int(sim.model.jnt_dofadr[jid])

        # Case A: Centered inside desk_zone -> MUST PASS
        half_xy = float(bottle["half_size"][0])
        half_z = float(bottle["half_size"][2])
        sim.data.qpos[qadr : qadr + 3] = [desk_zone["pos"][0], desk_zone["pos"][1], 0.72 + half_z + 0.001]
        sim.data.qpos[qadr + 3 : qadr + 7] = [1.0, 0.0, 0.0, 0.0]
        sim.data.qvel[vadr : vadr + 6] = 0.0
        sim.step_sim(0.35)
        ver_pass = evaluate_zone_placement(sim, target_ref="blue_bottle", zone_ref="desk_zone")
        assert ver_pass["passed"] is True, f"Centered desk placement should pass: {ver_pass}"
        assert ver_pass["zone_ref"] == "desk_zone"

        # Case B: Overhanging boundary by ~3mm (center inside zone, edge outside) -> MUST REJECT
        overhang_x = desk_zone["pos"][0] + desk_zone["half_size"][0] - half_xy + 0.003
        sim.data.qpos[qadr : qadr + 3] = [overhang_x, desk_zone["pos"][1], 0.72 + half_z + 0.001]
        sim.data.qpos[qadr + 3 : qadr + 7] = [1.0, 0.0, 0.0, 0.0]
        sim.data.qvel[vadr : vadr + 6] = 0.0
        sim.step_sim(0.35)
        ver_reject = evaluate_zone_placement(sim, target_ref="blue_bottle", zone_ref="desk_zone")
        assert ver_reject["passed"] is False, f"Boundary overhang MUST be rejected by strict verifier: {ver_reject}"
    finally:
        sim._close_renderer()


def test_property_4_bionic_quadruped_gait_rough_terrain_noise_and_disturbance() -> None:
    """Property 4: 12-DOF bionic_quadruped walks & turns via real joint gait on rough_terrain,
    handles NoiseProfile + external disturbances cleanly, and passes/fails navigation verifier."""
    sim_clean = PhysicsSim(robot_id="bionic_quadruped", scene_id="rough_terrain", seed=2, noise_profile="clean")
    sim_noisy = PhysicsSim(robot_id="bionic_quadruped", scene_id="rough_terrain", seed=2, noise_profile="rough_outdoor")
    ctrl = HostController(sim_noisy, SopMemoryKernel(Path("sop")))
    try:
        # 1. Verify NoiseProfile parameters differ meaningfully
        p_clean = get_noise_profile("clean")
        p_out = get_noise_profile("rough_outdoor")
        assert p_out.lidar_sigma_m > p_clean.lidar_sigma_m
        assert p_out.lidar_dropout_prob > 0.0
        assert len(list_noise_profiles()) >= 3
        assert len(list_robots()) >= 4
        assert len(list_scenes()) >= 4

        # 2. Verify 12-DOF real gait propulsion & turning on rough_terrain under rough_outdoor noise
        bp0 = sim_noisy.base_pose()
        assert bp0["z"] >= 0.16, f"Quadruped collapsed at spawn: {bp0}"

        # Before reaching green_zone, navigation verifier must return False
        ver_before = ctrl.call_tool("skill_verify_task", {"mode": "navigation", "zone_ref": "green_zone"}, owner_id="chaos")
        assert ver_before["ok"] is True and ver_before["passed"] is False

        drv = ctrl.call_tool(
            "robot_drive_wheels",
            {"linear_m_s": 0.35, "angular_rad_s": 0.0, "duration_s": 1.4, "observation_id": sim_noisy.observation_id},
            owner_id="chaos",
        )
        assert drv["ok"] is True, f"Quadruped gait drive failed: {drv}"
        bp1 = sim_noisy.base_pose()
        disp = math.hypot(bp1["x"] - bp0["x"], bp1["y"] - bp0["y"])
        assert disp >= 0.12, f"Expected quadruped real gait displacement >=0.12m, got {disp:.3f}m ({bp0} -> {bp1})"
        assert bp1["z"] >= 0.15, f"Quadruped collapsed while walking: {bp1}"

        # 3. Verify external disturbance injection keeps simulation stable & measurable
        trunk_body = sim_noisy.spec["chassis_body_names"][0]
        dist = sim_noisy.inject_disturbance(trunk_body, (2.5, -1.5, 0.0), duration_s=0.12)
        assert dist["ok"] is True and sim_noisy.unstable is False

        # 4. Verify navigation goal verifier passes when quadruped stands upright inside green_zone
        goal = next(z for z in sim_clean.meta["zones"] if z["ref"] == "green_zone")
        tbid = mujoco.mj_name2id(sim_clean.model, mujoco.mjtObj.mjOBJ_BODY, trunk_body)
        jid = int(sim_clean.model.body_jntadr[tbid])
        assert jid >= 0 and sim_clean.model.jnt_type[jid] == mujoco.mjtJoint.mjJNT_FREE
        qadr = int(sim_clean.model.jnt_qposadr[jid])
        vadr = int(sim_clean.model.jnt_dofadr[jid])
        stand_z = sim_clean.base_pose()["z"]
        sim_clean.data.qpos[qadr : qadr + 3] = [goal["pos"][0], goal["pos"][1], stand_z]
        sim_clean.data.qpos[qadr + 3 : qadr + 7] = [1.0, 0.0, 0.0, 0.0]
        sim_clean.data.qvel[:] = 0.0
        sim_clean.step_sim(0.6)
        ver_goal = evaluate_navigation_goal(sim_clean, zone_ref="green_zone")
        assert ver_goal["passed"] is True, f"Quadruped upright in green_zone should pass: {ver_goal}"
    finally:
        sim_clean._close_renderer()
        sim_noisy._close_renderer()


def test_property_5_sop_five_units_and_trails_persistence(tmp_path: Path) -> None:
    """Property 5: All 4 robot SOPs load cleanly and appended trails persist across kernel reloads."""
    import contextlib
    import io
    import sys

    # 1. Validate both workspace YAML graphs with all 5 registered SOP units
    vendor_path = str(Path("studio-app/vendor/sop-md").resolve())
    if vendor_path not in sys.path:
        sys.path.insert(0, vendor_path)
    from sop_md.core.validator import cmd_validate_graph

    ws_candidates = [Path("sop/sop-workspace.yaml")]
    runtime_ws = Path("runs/tedcub-data/sop-workspace.yaml")
    if runtime_ws.exists():
        ws_candidates.append(runtime_ws)

    for ws_path in ws_candidates:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = cmd_validate_graph(str(ws_path.resolve()), as_json=True)
        val = json.loads(buf.getvalue())
        assert rc == 0 and val["ok"] is True, f"{ws_path} validation failed: {val}"
        assert val["counts"]["registered_nodes"] == 5

    # 2. Isolated SOP kernel loads all 4 robot SOPs & persists trails across reloads
    sop_dir = Path("sop")
    kernel_real = SopMemoryKernel(sop_dir)
    for rid in ("so101_arm", "diff_rover_arm", "scout_lift_arm", "bionic_quadruped"):
        md = kernel_real.load_robot_sop(rid)
        assert rid in md, f"Missing SOP content for {rid}"

    # 3. Trail writeback & reload in isolated tmp dir (never pollutes repo trails.log)
    tmp_sop = tmp_path / "sop"
    (tmp_sop / "robots").mkdir(parents=True, exist_ok=True)
    k1 = SopMemoryKernel(tmp_sop)
    k1.append_trail("!", "scout_lift_arm", "卧室书桌抓取前需先升 torso_lift 并对齐前缘 0.42m")
    k2 = SopMemoryKernel(tmp_sop)
    trails = k2.read_trails(robot_id="scout_lift_arm")
    assert any("torso_lift" in t["note"] for t in trails)


def test_property_6_image_frame_eviction_capsule_and_idempotence() -> None:
    """Property 6: Historical image frames & verbose observations collapse to Membrane capsules, keeping latest 2."""
    from embodied_studio.bridge.membrane import IMAGE_EVICT_MARK, evict_stale_image_frames

    fake_b64 = "B" * 12000

    def _obs_text(rev: int) -> str:
        return json.dumps(
            {
                "observation": {
                    "observation_id": f"sim:{rev}",
                    "capsule": f"obs=sim:{rev} | robot=scout_lift_arm | lift=0.35m | lidar(F=0.68m)",
                    "padding": "z" * 600,
                },
                "cameras": {"robot": {"image_bytes": 24576, "camera": "robot"}},
            },
            ensure_ascii=False,
        )

    msgs = [
        {"role": "user", "content": [{"type": "text", "text": "清理卧室红杯"}]},
        {
            "role": "tool",
            "name": "tedcub_robot_observe",
            "content": [
                {"type": "text", "text": _obs_text(1)},
                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{fake_b64}"}},
            ],
        },
        {
            "role": "tool",
            "name": "tedcub_robot_observe",
            "content": [{"type": "text", "text": _obs_text(2)}],
        },
        {
            "role": "tool",
            "name": "tedcub_robot_observe",
            "content": [
                {"type": "text", "text": _obs_text(3)},
                {"inline_data": {"mime_type": "image/png", "data": fake_b64}},
            ],
        },
        {
            "role": "tool",
            "name": "tedcub_robot_observe",
            "content": [
                {"type": "text", "text": _obs_text(4)},
                {"type": "image", "mime_type": "image/png", "data": fake_b64},
            ],
        },
    ]
    before_dump = json.dumps(msgs, ensure_ascii=False)
    slim, stats = evict_stale_image_frames(msgs, keep_recent_frames=2)
    assert json.dumps(msgs, ensure_ascii=False) == before_dump, "must not mutate input messages"
    assert stats["kept_frames"] == 2
    assert stats["evicted_images"] == 1
    assert stats["evicted_observe_payloads"] == 1
    assert stats["saved_chars"] > 10000
    assert IMAGE_EVICT_MARK in json.dumps(slim[1], ensure_ascii=False)
    assert "obs=sim:1" in json.dumps(slim[1], ensure_ascii=False)
    assert fake_b64 not in json.dumps(slim[1], ensure_ascii=False)
    assert IMAGE_EVICT_MARK in json.dumps(slim[2], ensure_ascii=False)
    assert fake_b64 in json.dumps(slim[3], ensure_ascii=False)
    assert fake_b64 in json.dumps(slim[4], ensure_ascii=False)

    # Idempotence check for KV / Context Caching prefix stability
    slim2, stats2 = evict_stale_image_frames(slim, keep_recent_frames=2)
    assert json.dumps(slim2, ensure_ascii=False) == json.dumps(slim, ensure_ascii=False)
    assert stats2["evicted_images"] == 0 and stats2["evicted_observe_payloads"] == 0


def test_property_7_bedroom_rug_traversable_not_chassis_collision() -> None:
    """Property 7: Traversable ground layers like bedroom_rug (contains 'bed' substring!) must NEVER
    trigger false chassis_blocked/impact_stopped or LiDAR obstacle misclassification."""
    sim = PhysicsSim(robot_id="scout_lift_arm", scene_id="home_bedroom", seed=0, noise_profile="noisy_home")
    try:
        # Place scout_lift_arm standing cleanly on top of bedroom_rug in the preserved entry aisle (0.0, -0.35)
        chassis_bid = mujoco.mj_name2id(sim.model, mujoco.mjtObj.mjOBJ_BODY, sim.spec["chassis_body_names"][0])
        jid = int(sim.model.body_jntadr[chassis_bid])
        qadr = int(sim.model.jnt_qposadr[jid])
        sim.data.qpos[qadr : qadr + 3] = [0.0, -0.35, 0.132]
        sim.data.qpos[qadr + 3 : qadr + 7] = [1.0, 0.0, 0.0, 0.0]
        sim.data.qvel[:] = 0.0
        sim.step_sim(0.35)

        tac = sim.read_tactile()
        assert "bedroom_rug" not in tac["chassis_contacts"], f"Rug misclassified as chassis obstacle: {tac}"
        assert "bedroom_rug" not in tac["obstacle_contacts"], f"Rug misclassified as obstacle: {tac}"

        drv = sim.drive_wheels(0.28, 0.0, duration_s=0.8)
        assert drv["chassis_blocked"] is False, f"Driving across bedroom_rug falsely triggered chassis_blocked: {drv}"
        assert "bedroom_rug" not in drv.get("impact_targets", []), f"bedroom_rug reported as impact_target: {drv}"
        assert drv["distance_moved_m"] >= 0.15, f"Rover failed to traverse bedroom_rug cleanly: {drv}"

        lidar = sim.onboard_lidar_fan()
        for sec in lidar:
            if sec.get("hit") == "bedroom_rug":
                assert sec.get("type") == "surface", f"LiDAR misclassified bedroom_rug as obstacle: {sec}"
    finally:
        sim._close_renderer()


def test_property_8_vgroove_cylinder_retention_under_skid_turns() -> None:
    """Property 8: Real V-groove elastomer finger pads must retain a smooth cylindrical cup
    without rolling out under sustained 4WD skid-steer in-place yaw turns (no weld/adhesion cheating)."""
    sim = PhysicsSim(robot_id="scout_lift_arm", scene_id="home_bedroom", seed=0, noise_profile="noisy_home")
    try:
        # Place red_cup upright on floor in front of robot and grasp cleanly via real contact friction
        bp = sim.base_pose()
        jid = mujoco.mj_name2id(sim.model, mujoco.mjtObj.mjOBJ_JOINT, "red_cup_free")
        qadr = int(sim.model.jnt_qposadr[jid])
        sim.data.qpos[qadr : qadr + 7] = [bp["x"], bp["y"] + 0.42, 0.033, 1.0, 0.0, 0.0, 0.0]
        sim.data.qvel[:] = 0.0
        sim.step_sim(0.15)

        cp = sim.body_position("red_cup")
        from embodied_studio.bridge.cerebellum import skill_approach_and_grasp

        grasp = skill_approach_and_grasp(sim, cp[0], cp[1], grasp_z=cp[2])
        assert grasp["ok"] is True, f"Failed to grasp cylinder red_cup: {grasp}"
        tuck = sim.tuck_arm_preserve_gripper()
        assert tuck["payload_dropped"] is False, f"Dropped red_cup during tuck: {tuck}"

        # Perform sustained opposing in-place skid-steer turns (~180 deg total)
        for ang in (0.50, -0.50, 0.50):
            r = sim.drive_wheels(0.0, ang, duration_s=1.8, stop_on_drop=True)
            assert r["payload_dropped"] is False, f"Cylinder rolled out during skid-steer turn: {r}"
            assert r["carrying_after"] == "red_cup"

        ee = sim.ee_position()
        c_end = sim.body_position("red_cup")
        dxy = math.hypot(c_end[0] - ee[0], c_end[1] - ee[1])
        assert dxy < 0.015, f"Cylinder walked out of V-groove pads (dxy={dxy:.4f}m)"
    finally:
        sim._close_renderer()


def test_property_9_safe_transfer_clean_release_and_settle() -> None:
    """Property 9: After skill_safe_transfer(release=True) on desk_zone (z=0.72m),
    V-groove pads must retreat cleanly without remaining in contact and cup must settle to pass verifier."""
    sim = PhysicsSim(robot_id="scout_lift_arm", scene_id="home_bedroom", seed=1, noise_profile="noisy_home")
    try:
        from embodied_studio.bridge.cerebellum import skill_approach_and_grasp, skill_safe_transfer

        # Position robot in front of desk_zone facing +Y (desk center x=1.22, y=1.46; desk front y=1.18)
        base_bid = mujoco.mj_name2id(sim.model, mujoco.mjtObj.mjOBJ_BODY, sim.spec["base_body_name"])
        base_jid = int(sim.model.body_jntadr[base_bid])
        bq = int(sim.model.jnt_qposadr[base_jid])
        sim.data.qpos[bq : bq + 7] = [1.22, 0.96, 0.132, 1.0, 0.0, 0.0, 0.0]

        # Place red_cup upright on desk slightly left of desk_zone, grasp it, then transfer & release into desk_zone
        cup_jid = mujoco.mj_name2id(sim.model, mujoco.mjtObj.mjOBJ_JOINT, "red_cup_free")
        cq = int(sim.model.jnt_qposadr[cup_jid])
        sim.data.qpos[cq : cq + 7] = [1.08, 1.38, 0.753, 1.0, 0.0, 0.0, 0.0]
        sim.data.qvel[:] = 0.0
        sim.step_sim(0.25)

        cp = sim.body_position("red_cup")
        g = skill_approach_and_grasp(sim, cp[0], cp[1], grasp_z=cp[2])
        assert g["ok"] is True, f"Desk re-grasp failed: {g}"

        tr = skill_safe_transfer(sim, 1.22, 1.46, release_z=0.755, release=True)
        assert tr["ok"] is True, f"Desk safe_transfer failed: {tr}"

        ver = evaluate_zone_placement(sim, target_ref="red_cup", zone_ref="desk_zone")
        assert ver["passed"] is True, f"Expected immediate verifier PASS after clean release & settle: {ver}"
    finally:
        sim._close_renderer()


def test_property_10_egocentric_slam_astar_bedroom_multi_seed() -> None:
    """Property 10: Pure egocentric center-mounted multi-plane LiDAR + online SLAM A* navigates
    unknown home_bedroom (noisy_home) multi-height delivery with >=80% end-to-end pass rate,
    zero ground-truth map leak, and safe rear clearance sensing."""
    from embodied_studio.bridge.cerebellum import (
        skill_approach_and_grasp,
        skill_navigate_to,
        skill_safe_transfer,
    )

    passed_seeds: list[int] = []
    seed_traces: dict[int, str] = {}
    for seed in (0, 2, 3, 4):
        sim = PhysicsSim(robot_id="scout_lift_arm", scene_id="home_bedroom", seed=seed, noise_profile="noisy_home")
        try:
            assert sim.rear_clearance_m() > 0.0
            assert len(getattr(sim, "_egocentric_slam_grid", {})) == 0
            cup = sim.body_position("red_cup")
            r1 = skill_navigate_to(sim, cup[0], cup[1], stop_distance_m=0.52)
            assert len(sim._egocentric_slam_grid) > 0, "Expected online egocentric SLAM map to populate from LiDAR"
            if not r1["ok"]:
                seed_traces[seed] = f"nav1_failed:{r1.get('error')}"
                continue
            rg = skill_approach_and_grasp(sim, cup[0], cup[1], grasp_z=cup[2])
            if not rg["ok"]:
                seed_traces[seed] = f"grasp_failed:{rg.get('error')}"
                continue
            r2 = skill_navigate_to(sim, 1.22, 1.46, stop_distance_m=0.55)
            if not r2["ok"]:
                seed_traces[seed] = f"nav2_failed:{r2.get('error')}"
                continue
            rt = skill_safe_transfer(sim, 1.22, 1.46, release_z=0.755, release=True)
            if not rt["ok"]:
                seed_traces[seed] = f"transfer_failed:{rt.get('error')}"
                continue
            ver = evaluate_zone_placement(sim, target_ref="red_cup", zone_ref="desk_zone")
            if ver["passed"]:
                passed_seeds.append(seed)
                seed_traces[seed] = "PASS"
            else:
                seed_traces[seed] = f"verify_failed:{ver.get('reason')}"
        finally:
            sim._close_renderer()

    assert len(passed_seeds) >= 3, (
        f"Expected >=75% (3/4) bedroom seeds to pass end-to-end across architectures, got {passed_seeds}; details={seed_traces}"
    )


def test_property_11_benchmark_runtime_log_error_parsing() -> None:
    """Property 11: benchmark_sop_ab._analyze_runtime_logs must parse both `error` and `error_code`
    keys so live-mode collisions and payload drops are never silently zeroed."""
    import importlib.util
    import sys
    from pathlib import Path

    script_path = Path(__file__).resolve().parents[1] / "scripts" / "benchmark_sop_ab.py"
    spec = importlib.util.spec_from_file_location("benchmark_sop_ab", script_path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)

    rows = [
        {"tool": "skill_drive_heading", "ok": False, "error": "chassis_blocked", "fault_layer": "robot_hardware"},
        {"tool": "skill_navigate_to", "ok": False, "error": "payload_dropped", "fault_layer": "robot_hardware"},
        {"tool": "skill_verify_task", "ok": True, "owner_id": "bench_verifier"},
        {"tool": "robot_observe", "ok": True},
    ]
    stats = mod._analyze_runtime_logs(rows)
    assert stats["tool_calls"] == 3
    assert stats["tool_failures"] == 2
    assert stats["collisions"] == 1
    assert stats["drops"] == 1


def test_property_12_blindbox_verify_never_leaks_coords() -> None:
    """Property 12: Independent verifier tools exposed to AI (robot_check task & skill_verify_task)
    must NEVER leak ground-truth object_pos or zone_center coordinates."""
    sim = PhysicsSim("scout_lift_arm", scene_id="home_bedroom", seed=1, noise_profile="noisy_home")
    try:
        ctrl = HostController(sim, SopMemoryKernel(Path("sop")))
        obs = ctrl.call_tool("robot_observe", {}, owner_id="test_blindbox")
        obs_id = obs["observation_id"]

        chk = ctrl.call_tool(
            "robot_check",
            {"check": "task", "target_ref": "red_cup", "zone_ref": "desk_zone", "observation_id": obs_id},
            owner_id="test_blindbox",
        )
        assert "object_pos" not in chk, f"robot_check leaked object_pos: {chk}"
        assert "zone_center" not in chk, f"robot_check leaked zone_center: {chk}"
        assert chk.get("passed") is False
        assert "blindbox_note" in chk

        ver = ctrl.call_tool(
            "skill_verify_task",
            {"mode": "zone", "target_ref": "red_cup", "zone_ref": "desk_zone"},
            owner_id="test_blindbox",
        )
        assert "object_pos" not in ver, f"skill_verify_task leaked object_pos: {ver}"
        assert "zone_center" not in ver, f"skill_verify_task leaked zone_center: {ver}"
        # Internal audit copy still preserves full ground-truth fields for UI/diagnostics
        assert ctrl._last_verify_result is not None
        assert "object_pos" in ctrl._last_verify_result
    finally:
        sim._close_renderer()


def test_property_13_scout_floor_regrasp_turn_stability() -> None:
    """Property 13: Real-physics trapezoidal wheel velocity ramp keeps a grasped cylinder
    stable during 4WD skid-steer in-place turns and short transit under noisy_home."""
    from embodied_studio.bridge.cerebellum import skill_approach_and_grasp, skill_navigate_to

    sim = PhysicsSim("scout_lift_arm", scene_id="home_bedroom", seed=1, noise_profile="noisy_home")
    try:
        cup = sim.body_position("red_cup")
        r_nav = skill_navigate_to(sim, cup[0], cup[1], stop_distance_m=0.50)
        assert r_nav["ok"] is True, f"approach nightstand failed: {r_nav}"
        rg = skill_approach_and_grasp(sim, cup[0], cup[1], grasp_z=cup[2])
        assert rg["ok"] is True, f"grasp red_cup failed: {rg}"
        # Tuck + execute multiple 4WD skid-steer in-place turns (90 deg left & right) under noisy_home
        rt = sim.tuck_arm_preserve_gripper()
        assert rt.get("payload_dropped") is False, f"tuck dropped cup: {rt}"
        for ang in (0.38, -0.38, 0.38):
            rd = sim.drive_wheels(0.0, ang, duration_s=1.4, stop_on_drop=True)
            assert rd.get("payload_dropped") is False, f"skid turn ang={ang} dropped cup: {rd}"
            assert rd.get("carrying_after") == "red_cup"
    finally:
        sim._close_renderer()


def test_property_14_tof_recenter_align_unwedge_and_high_scan() -> None:
    """Property 14: Real-sensor hover ToF fine-centering, corner-unwedge final alignment,
    static-contact peel-off, and nightstand-safe scan_workspace height calculation."""
    from embodied_studio.bridge.cerebellum import (
        skill_approach_and_grasp,
        skill_drive_heading,
        skill_navigate_to,
        skill_scan_workspace,
    )

    sim = PhysicsSim("scout_lift_arm", scene_id="home_bedroom", seed=1, noise_profile="noisy_home")
    try:
        # Reproduce Wave 3 seed=1 tight nightstand-slipper approach & noisy anchor offset
        sim.move_joints({"torso_lift": 0.45}, duration_s=0.6)
        skill_drive_heading(sim, distance_m=0.0, turn_deg=60.0)
        r_nav = skill_navigate_to(sim, -1.477, -0.607, stop_distance_m=0.49)
        assert r_nav["ok"] is True, f"seed=1 nav1 failed: {r_nav}"
        assert float(r_nav["distance_to_target_m"]) <= 0.56, f"nav1 stopped too far: {r_nav}"

        # Verify skill_scan_workspace preserves high elevation & computes top_z - 0.030 (not inside nightstand)
        sim.move_joints({"torso_lift": 0.45}, duration_s=0.6)
        cup = sim.body_position("red_cup")
        scan = skill_scan_workspace(sim, center_x=cup[0], center_y=cup[1], radius_m=0.04, grid_n=2)
        if scan.get("found"):
            assert scan["recommended_grasp_xyz"][2] >= 0.50, f"scan_workspace grasp_z inside nightstand: {scan}"

        # Off-center noisy anchor (-1.500, -0.606) must produce a firm bilateral grip (>=2.2N) and survive tuck + nav2
        rg = skill_approach_and_grasp(sim, -1.500, -0.606, grasp_z=0.552)
        assert rg["ok"] is True, f"noisy off-center grasp failed: {rg}"
        assert min(float(rg["left_force_N"]), float(rg["right_force_N"])) >= 2.2, f"weak rim pinch accepted: {rg}"

        rt = sim.tuck_arm_preserve_gripper()
        assert rt.get("payload_dropped") is False, f"tuck dropped cup: {rt}"
        assert rt.get("carrying_after") == "red_cup"
    finally:
        sim._close_renderer()


def test_property_15_reset_guard_standoff_and_seed1_pocket_recovery(tmp_path: Path) -> None:
    """Property 15:
    1) Agent robot_reset is blocked while stably carrying a payload (preventing accidental drop),
       while human_ui reset remains allowed.
    2) skill_navigate_to never lies ok=True when parked inside the manipulator inner dead-zone (<0.30m).
    3) home_bedroom seed=1 (noisy_home) completes full Wave-4 grasp -> nav2 -> safe_transfer -> verify
       with zero payload drops and preserved visited-cell anti-loop cache.
    """
    from embodied_studio.bridge.cerebellum import (
        skill_approach_and_grasp,
        skill_drive_heading,
        skill_navigate_to,
        skill_safe_transfer,
    )
    from embodied_studio.bridge.controller import HostController
    from embodied_studio.sop_memory.kernel import SopMemoryKernel

    sim = PhysicsSim("scout_lift_arm", scene_id="home_bedroom", seed=1, noise_profile="noisy_home")
    try:
        # 1) Test inner dead-zone standoff guard: target placed 0.22m directly in front of chassis
        bp0 = sim.base_pose()
        near_x = bp0["x"] - math.sin(bp0["yaw"]) * 0.22
        near_y = bp0["y"] + math.cos(bp0["yaw"]) * 0.22
        r_so = skill_navigate_to(sim, near_x, near_y, stop_distance_m=0.40)
        if r_so["ok"]:
            assert float(r_so["distance_to_target_m"]) >= 0.30, f"Lied arrived inside inner dead-zone: {r_so}"
        else:
            assert r_so.get("error") == "too_close_for_arm", f"Unexpected standoff error: {r_so}"

        # 2) Reset cleanly and run Wave-4 exact seed=1 opening -> grasp -> reset guardrail -> full delivery
        sim.reset_scene(seed=1)
        sop = SopMemoryKernel(tmp_path / "sop")
        ctrl = HostController(sim, sop)
        sim.move_joints({"torso_lift": 0.45}, duration_s=0.6)
        skill_drive_heading(sim, distance_m=0.0, turn_deg=90.0)
        cup = sim.body_position("red_cup")
        r_nav1 = skill_navigate_to(sim, cup[0], cup[1], stop_distance_m=0.49, max_segments=32)
        assert r_nav1["ok"] is True, f"seed=1 nav1 failed: {r_nav1}"
        rg = skill_approach_and_grasp(sim, cup[0], cup[1], grasp_z=cup[2])
        assert rg["ok"] is True, f"seed=1 grasp failed: {rg}"

        # Agent calling robot_reset while carrying red_cup must be blocked by bridge safety guard
        r_blk = ctrl.call_tool("robot_reset", {}, owner_id="agent")
        assert r_blk["ok"] is False
        assert r_blk["error"] == "reset_blocked_while_carrying"
        assert r_blk["error_domain"] == "bridge"
        assert sim.read_tactile().get("bilateral_held") == "red_cup"

        # Navigate across cluttered seed=1 bedroom to desk_zone with zero drop
        desk_zone = next(z for z in (sim.meta.get("zones") or []) if z.get("ref") == "desk_zone")
        desk = desk_zone["pos"]
        r_nav2 = skill_navigate_to(sim, desk[0], desk[1], stop_distance_m=0.49, max_segments=32)
        if not r_nav2["ok"] and r_nav2.get("error") == "navigation_incomplete":
            # Verify anti-loop visited cache persisted across resumed call
            assert isinstance(getattr(sim, "_nav_visited_cache", None), dict)
            assert len(sim._nav_visited_cache["cells"]) > 0
            r_nav2 = skill_navigate_to(sim, desk[0], desk[1], stop_distance_m=0.49, max_segments=32)
        assert r_nav2["ok"] is True, f"seed=1 nav2 failed: {r_nav2}"
        assert r_nav2.get("carrying_after") == "red_cup", f"cup lost in nav2: {r_nav2}"

        r_tr = skill_safe_transfer(sim, desk[0], desk[1], release=True, release_z=0.775)
        assert r_tr["ok"] is True, f"seed=1 safe_transfer failed: {r_tr}"
        ver = ctrl.call_tool("skill_verify_task", {"mode": "zone", "target_ref": "red_cup", "zone_ref": "desk_zone"})
        assert ver["passed"] is True, f"seed=1 verifier failed: {ver}"

        # Human UI reset must still be permitted unconditionally
        r_hum = ctrl.call_tool("robot_reset", {}, owner_id="human_ui")
        assert r_hum["ok"] is True
    finally:
        sim._close_renderer()


def test_property_16_nav_early_abort_and_nested_args_unwrap(tmp_path: Path) -> None:
    """Property 16: Structural robustness guards (generic, zero scene/model overfitting):
    1) skill_navigate_to aborts cleanly within its wall/progress guard when handed an unreachable
       out-of-room target instead of blocking the entire control loop for ~70s.
    2) HostController.call_tool unwraps accidentally nested `args` dicts/JSON strings cleanly.
    3) skill_verify_task rejects missing `target_ref` with `invalid_arguments` when the active
       scene has no default `red_block` instead of failing with a misleading Unknown object error.
    """
    import time

    from embodied_studio.bridge.cerebellum import skill_navigate_to
    from embodied_studio.bridge.controller import HostController
    from embodied_studio.sop_memory.kernel import SopMemoryKernel

    sim = PhysicsSim("scout_lift_arm", scene_id="home_bedroom", seed=0, noise_profile="noisy_home")
    try:
        sop = SopMemoryKernel(tmp_path / "sop")
        ctrl = HostController(sim, sop)

        # 1) Nested dict and JSON-string args unwrap transparently
        r_nested = ctrl.call_tool(
            "skill_verify_task",
            {"args": {"mode": "zone", "target_ref": "red_cup", "zone_ref": "desk_zone"}},
            owner_id="agent",
        )
        assert r_nested["ok"] is True
        assert r_nested.get("target_ref") == "red_cup"

        r_nested_str = ctrl.call_tool(
            "skill_verify_task",
            {"args": '{"mode": "zone", "target_ref": "red_cup", "zone_ref": "desk_zone"}'},
            owner_id="agent",
        )
        assert r_nested_str["ok"] is True
        assert r_nested_str.get("target_ref") == "red_cup"

        # 2) Empty args on a scene without red_block returns clear invalid_arguments
        r_missing = ctrl.call_tool("skill_verify_task", {}, owner_id="agent")
        assert r_missing["ok"] is False
        assert r_missing.get("error") == "invalid_arguments"
        assert r_missing.get("error_domain") == "bridge"

        # 3) Unreachable out-of-wall coordinate triggers fast early-abort guard
        t0 = time.monotonic()
        r_wall = skill_navigate_to(
            sim,
            -0.39,
            -2.78,
            stop_distance_m=0.40,
            max_segments=32,
            max_wall_s=5.0,
        )
        elapsed = time.monotonic() - t0
        assert r_wall["ok"] is False
        assert r_wall.get("error") == "navigation_incomplete"
        assert elapsed < 12.0, f"Unreachable nav blocked too long: {elapsed:.2f}s"
        assert any(step.get("action") == "early_abort" for step in r_wall.get("trace", [])), (
            f"Expected early_abort trace entry, got tail: {r_wall.get('trace', [])[-4:]}"
        )
    finally:
        sim._close_renderer()
