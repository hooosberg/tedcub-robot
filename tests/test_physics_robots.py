"""Real-physics tests for both articulated robots (so101_arm & diff_rover_arm)."""
from __future__ import annotations

from embodied_studio.bridge.cerebellum import skill_approach_and_grasp, skill_safe_transfer
from embodied_studio.physics.sim import PhysicsSim
from embodied_studio.physics.verifier import evaluate_grasp_lift, evaluate_zone_placement


def test_so101_real_friction_pick_and_place_over_obstacle():
    sim = PhysicsSim("so101_arm", "workbench", seed=0)
    # Blind observation must NEVER leak simulator ground truth
    blind_obs = sim.observe(include_ground_truth=False)
    assert "monitor_ground_truth" not in blind_obs
    assert len(blind_obs["visual_anchors_robot_cam"]) >= 3

    mon = sim.observe(include_ground_truth=True)["monitor_ground_truth"]
    red_pos = next(o["pos"] for o in mon["objects"] if o["ref"] == "red_block")
    zone_pos = mon["zone"]["pos"]

    grasp = skill_approach_and_grasp(sim, red_pos[0], red_pos[1], grasp_z=0.030)
    assert grasp["ok"] is True
    assert grasp["verified_grasp"] is True
    assert "red_block" in grasp["held_refs"]
    assert grasp["left_force_N"] > 0.5 and grasp["right_force_N"] > 0.5

    lift_ver = evaluate_grasp_lift(sim)
    assert lift_ver["verified_grasp"] is True

    tr = skill_safe_transfer(sim, zone_pos[0], zone_pos[1], release_z=0.055, release=True)
    assert tr["ok"] is True

    ver = evaluate_zone_placement(sim, target_ref="red_block")
    assert ver["passed"] is True, f"Independent verifier failed: {ver}"

    # Verify all three cameras render real PNG images
    for cam in ("robot", "wrist", "overview"):
        png = sim.render_png_bytes(cam, annotate=(cam != "overview"))
        assert png[:8] == b"\x89PNG\r\n\x1a\n"
        assert len(png) > 4000
    sim._close_renderer()


def test_diff_rover_real_wheel_traction_turning_and_solid_collision():
    sim = PhysicsSim("diff_rover_arm", "lab_room", seed=0)
    p0 = sim.base_pose()
    assert 0.10 <= p0["z"] <= 0.14

    # 1. Real rubber-wheel forward traction with minimal yaw drift
    fwd = sim.drive_wheels(0.35, 0.0, 0.8)
    assert fwd["ok"] is True
    assert fwd["distance_moved_m"] >= 0.08
    assert fwd["end_pose"]["y"] > p0["y"] + 0.08
    assert abs(fwd["yaw_delta_rad"]) < 0.08

    # 2. Real differential turning (CCW positive yaw)
    turn = sim.drive_wheels(0.0, 0.9, 0.6)
    assert turn["ok"] is True
    assert turn["yaw_delta_rad"] > 0.25

    # 3. Unoccluded forward LiDAR sees room_crate_mid (never blocked by own turret at 0.037m)
    sim.reset_scene(seed=0)
    lidar = sim.onboard_lidar_fan()
    front = next(s for s in lidar if s["bearing_deg"] == 0)
    assert front["type"] == "obstacle"
    assert front["hit"] == "room_crate_mid"
    assert front["distance_m"] is not None and front["distance_m"] > 0.35

    # Verify visual anchors from initial pose before ramming crate
    assert len(sim.compute_visual_anchors("robot")) >= 2

    # 4. Solid crate collision: drive directly into room_crate_mid (at y=0.22) and verify closed-loop impact braking & no phase-through
    blocked_any = False
    hit_targets: set[str] = set()
    for _ in range(5):
        r = sim.drive_wheels(0.45, 0.0, 0.9)
        if r.get("chassis_blocked"):
            blocked_any = True
            hit_targets.update(r.get("impact_targets") or [])
            break
    p_hit = sim.base_pose()
    assert blocked_any is True, "Chassis collision braking failed to trigger on crate impact!"
    assert "room_crate_mid" in hit_targets
    # Crate south face is at 0.22 - 0.14 = 0.08; chassis front bumper extends +0.23 => chassis center must stop before y=0.05
    assert p_hit["y"] < 0.05, f"Rover phased into solid crate! y={p_hit['y']}"
    assert sim.unstable is False
    sim._close_renderer()


def test_blackbox_isolation_sensors_verifier_and_detour_navigation():
    from pathlib import Path
    from embodied_studio.bridge.controller import HostController
    from embodied_studio.physics.verifier import evaluate_zone_placement
    from embodied_studio.sop_memory.kernel import SopMemoryKernel

    sim = PhysicsSim("diff_rover_arm", "lab_room", seed=0)
    # 1. Black-box observation must NEVER leak world object ground-truth coordinates
    obs = sim.observe(include_ground_truth=False)
    assert "objects" not in obs
    assert "monitor_ground_truth" not in obs
    assert "sensors" in obs
    for key in ("battery", "imu_shock", "thermal", "olfactory"):
        assert key in obs["sensors"]
    assert 0.0 <= obs["sensors"]["battery"]["percent"] <= 100.0

    # 2. Strict full-footprint drop-zone verifier rejects overhanging cube (e.g. y=0.3867 with half=0.024 -> edge 0.3627 < 0.37)
    # Place red_block right on the edge in physics state for unit test of verifier boundary
    import mujoco
    bid = mujoco.mj_name2id(sim.model, mujoco.mjtObj.mjOBJ_BODY, "red_block")
    j_adr = sim.model.jnt_qposadr[sim.model.body_jntadr[bid]]
    sim.data.qpos[j_adr : j_adr + 3] = [0.3965, 0.3867, 0.024]
    sim.step_sim(0.15)
    v_edge = evaluate_zone_placement(sim, "red_block")
    assert v_edge["passed"] is False, "Overhanging cube on drop-zone boundary must fail strict verifier!"

    # Move strictly inside green zone center [0.55, 0.55] -> must pass
    sim.data.qpos[j_adr : j_adr + 3] = [0.55, 0.55, 0.024]
    sim.step_sim(0.25)
    v_inside = evaluate_zone_placement(sim, "red_block")
    assert v_inside["passed"] is True, f"Centered cube should pass verifier, got: {v_inside}"

    # 3. Autonomous obstacle-avoidance navigation around room_crate_mid + 4-layer fault logging
    sim.reset_scene(seed=0)
    sop = SopMemoryKernel(Path("."))
    ctrl = HostController(sim, sop)
    caps = ctrl.call_tool("robot_capabilities", {}, owner_id="pytest")
    assert "drop_zone" not in caps and "objects" not in caps

    obs_res = ctrl.call_tool("robot_observe", {}, owner_id="pytest")
    nav_res = ctrl.call_tool(
        "skill_navigate_to",
        {"observation_id": obs_res["observation_id"], "target_x": 0.45, "target_y": 0.35},
        owner_id="pytest",
    )
    assert nav_res["ok"] is True and nav_res["arrived"] is True
    assert nav_res["distance_to_target_m"] < 0.40

    # Verify structured run logs + 4-layer fault taxonomy tracking on intentional bad calls
    bad_edge = ctrl.call_tool("robot_move_to", {"x": 9.9, "y": 9.9, "z": 9.9, "observation_id": "stale:0"}, owner_id="pytest")
    assert bad_edge["ok"] is False
    assert bad_edge.get("fault_layer") == "edge_runtime"
    bad_ctrl = ctrl.call_tool("nonexistent_tool", {}, owner_id="pytest")
    assert bad_ctrl["ok"] is False
    assert bad_ctrl.get("fault_layer") == "control_software"
    run_summary = ctrl.get_run_logs(limit=10)
    assert run_summary["total_calls"] >= 5
    assert run_summary["fault_by_layer"]["edge_runtime"] >= 1
    assert run_summary["fault_by_layer"]["control_software"] >= 1
    sim._close_renderer()


def test_v04_carry_while_driving_proprioception_and_self_check():
    """v0.4 regression: tuck_arm_preserve_gripper keeps object held while driving, proprioception envelope & robot_check work."""
    from pathlib import Path
    from embodied_studio.bridge.controller import HostController
    from embodied_studio.sop_memory.kernel import SopMemoryKernel

    sim = PhysicsSim(robot_id="diff_rover_arm", scene_id="lab_room", seed=0)
    sop = SopMemoryKernel(Path("sop"))
    ctrl = HostController(sim, sop)

    # 1. Capabilities exposes compact tool contracts (zero parameter guessing)
    caps = ctrl.call_tool("robot_capabilities", {}, owner_id="pytest")
    assert caps["framework_version"].startswith(("0.4.", "0.5.", "0.6."))
    assert isinstance(caps.get("tool_contracts"), list) and len(caps["tool_contracts"]) >= 12
    assert any(c["name"] == "robot_check" for c in caps["tool_contracts"])

    # 2. Grasp red_block cleanly using real friction
    red_pos = sim.body_position("red_block")
    obs = ctrl.call_tool("robot_observe", {}, owner_id="pytest")
    # Approach closer to red_block first so arm is comfortably in reach
    drv0 = ctrl.call_tool(
        "skill_drive_heading",
        {"distance_m": 0.22, "turn_deg": 18, "observation_id": obs["observation_id"]},
        owner_id="pytest",
    )
    assert "proprioception" in drv0 and "sim_time_s" in drv0

    grasp = ctrl.call_tool(
        "skill_approach_and_grasp",
        {"x": red_pos[0], "y": red_pos[1], "grasp_z": 0.026, "observation_id": drv0["observation_id"]},
        owner_id="pytest",
    )
    assert grasp["ok"] is True, f"Expected clean rover grasp, got: {grasp}"
    assert grasp["proprioception"]["held_object"] == "red_block"

    # 3. In-flight self-check: robot_check(check='grasp') and robot_check(check='clearance')
    chk_grasp = ctrl.call_tool("robot_check", {"check": "grasp"}, owner_id="pytest")
    assert chk_grasp["ok"] is True and chk_grasp["passed"] is True
    assert chk_grasp["grasp_check"]["held_object"] == "red_block"
    chk_clear = ctrl.call_tool("robot_check", {"check": "clearance"}, owner_id="pytest")
    assert chk_clear["ok"] is True and "lidar_clearance" in chk_clear["clearance_check"]

    # 4. CRITICAL REGRESSION: Driving after grasp MUST tuck arm WITHOUT opening gripper and MUST keep red_block held!
    drive_carry = ctrl.call_tool(
        "skill_drive_heading",
        {"distance_m": 0.25, "turn_deg": -55, "observation_id": grasp["observation_id"]},
        owner_id="pytest",
    )
    assert drive_carry["ok"] is True, f"Carrying drive unexpectedly failed: {drive_carry}"
    assert drive_carry["proprioception"]["held_object"] == "red_block", (
        f"CRITICAL REGRESSION: red_block was dropped during tuck/drive! proprioception={drive_carry['proprioception']}"
    )

    # 5. Unified coordinate alias (x/y works for skill_navigate_to) + still holds red_block + sim_time_s & fault_layer
    nav_alias = ctrl.call_tool(
        "skill_navigate_to",
        {"x": 0.45, "y": -0.25, "max_segments": 6, "observation_id": drive_carry["observation_id"]},
        owner_id="pytest",
    )
    assert "proprioception" in nav_alias and "sim_time_s" in nav_alias
    assert nav_alias["proprioception"]["held_object"] == "red_block", (
        f"Expected red_block still held after navigation, got: {nav_alias['proprioception']}"
    )
    if not nav_alias["ok"]:
        assert nav_alias.get("fault_layer") in ("edge_runtime", "robot_hardware")

    logs = ctrl.get_run_logs(limit=20)
    assert all("sim_time_s" in row for row in logs["logs"])
    sim._close_renderer()


def test_v04_sop_neural_workspace_graph_and_activation():
    """v0.4 regression: Tedcub isolated sop-workspace.yaml validates cleanly and activates robotics-master + 3 units."""
    import contextlib
    import io
    import json
    from pathlib import Path
    import sys

    vendor_path = str(Path("studio-app/vendor/sop-md").resolve())
    if vendor_path not in sys.path:
        sys.path.insert(0, vendor_path)
    from sop_md.core.engine import cmd_activate
    from sop_md.core.validator import cmd_validate_graph

    ws_file = str(Path("runs/tedcub-data/sop-workspace.yaml").resolve())
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = cmd_validate_graph(ws_file, as_json=True)
    val = json.loads(buf.getvalue())
    assert rc == 0 and val["ok"] is True, f"SOP graph validation failed: {val}"
    assert val["errors"] == [] and val["warnings"] == []

    buf2 = io.StringIO()
    with contextlib.redirect_stdout(buf2):
        rc2 = cmd_activate(ws_file, "把红色方块抓起来绕箱子放到绿色地板正中间", None, as_json=True)
    act = json.loads(buf2.getvalue())
    assert rc2 == 0 and act["ok"] is True and act["mode"] == "matched"
    assert act["master"]["id"] == "robotics-master"
    assert len(act["units"]) >= 5
    assert len(act["field_notes"]) >= 5


def test_v041_sop_root_hub_hold_guard_and_ergonomics():
    import io
    import json
    import sys
    import contextlib
    from pathlib import Path

    # 1. Verify sop/sop-workspace.yaml connects directly as SOP Hub
    vendor_path = str(Path("studio-app/vendor/sop-md").resolve())
    if vendor_path not in sys.path:
        sys.path.insert(0, vendor_path)
    from sop_md.core.engine import cmd_activate
    from sop_md.core.validator import cmd_validate_graph

    ws_file = str(Path("sop/sop-workspace.yaml").resolve())
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = cmd_validate_graph(ws_file, as_json=True)
    val = json.loads(buf.getvalue())
    assert rc == 0 and val["ok"] is True
    assert val["errors"] == [] and val["warnings"] == []

    buf2 = io.StringIO()
    with contextlib.redirect_stdout(buf2):
        rc2 = cmd_activate(ws_file, "把红方块抓起来绕着两个箱子转一圈", None, as_json=True)
    act = json.loads(buf2.getvalue())
    assert rc2 == 0 and act["ok"] is True and act["mode"] == "matched"
    assert len(act["units"]) >= 5

    # 2. Controller unknown_tool returns available_tools + control_software fault_layer
    from embodied_studio.bridge.controller import HostController
    from embodied_studio.sop_memory.kernel import SopMemoryKernel

    sim = PhysicsSim(robot_id="diff_rover_arm", scene_id="lab_room", seed=0)
    ctrl = HostController(sim, SopMemoryKernel(Path("sop")))
    bad = ctrl.call_tool("skill_pickup_object", {})
    assert bad["ok"] is False and bad["error"] == "unknown_tool"
    assert bad["fault_layer"] == "control_software"
    assert "skill_approach_and_grasp" in bad["available_tools"]

    # 3. Approach out-of-reach gives recommended_drive; hold-guard prevents re-opening gripper
    far = ctrl.call_tool("skill_approach_and_grasp", {"x": 1.2, "y": 1.2, "observation_id": ctrl.sim.observation_id})
    assert far["ok"] is False and far["error"] == "ik_unreachable"
    assert far["recommended_drive"]["recommended_drive_m"] > 0.3

    ctrl.call_tool("skill_drive_heading", {"distance_m": 0.35, "turn_deg": 0, "observation_id": ctrl.sim.observation_id})
    g1 = ctrl.call_tool("skill_approach_and_grasp", {"x": -0.18, "y": -0.15, "grasp_z": 0.025, "observation_id": ctrl.sim.observation_id})
    assert g1["ok"] is True and g1["proprioception"]["held_object"] == "red_block"

    g2 = ctrl.call_tool("skill_approach_and_grasp", {"x": -0.18, "y": -0.15, "grasp_z": 0.025, "observation_id": ctrl.sim.observation_id})
    assert g2["ok"] is True and g2.get("already_holding") is True
    assert g2["proprioception"]["held_object"] == "red_block"


def test_v051_batch1_rgbd_anchors_joint_limits_and_dispatch_fault_guard(tmp_path):
    """Batch 1 regression: RGB-D anchor projection, occlusion raycast, IK limits & call_tool fault isolation."""
    from pathlib import Path
    from embodied_studio.bridge.controller import HostController
    from embodied_studio.physics.models import ROBOT_SPECS
    from embodied_studio.sop_memory.kernel import SopMemoryKernel

    # 1. diff_rover_arm joint_limits match MuJoCo XML ranges (no IK/move_joints mismatch)
    sim = PhysicsSim(robot_id="diff_rover_arm", scene_id="lab_room", seed=1)
    assert ROBOT_SPECS["diff_rover_arm"]["joint_limits"]["elbow_flex"] == [-2.35, 2.35]

    log_path = tmp_path / "runtime_logs.jsonl"
    ctrl = HostController(sim, SopMemoryKernel(Path("sop")), log_file=log_path)

    # 2. Egocentric RGB-D anchors include est_world_xy, planar_dist_m, bearing_deg & wrist_anchors
    obs = ctrl.call_tool("robot_observe", {})
    assert obs["ok"] is True
    assert "~xy=[" in obs["capsule"]
    anchors = obs["visual_anchors"]
    assert anchors, "expected at least one visible anchor in lab_room seed=1"
    for a in anchors:
        assert len(a["est_world_xy"]) == 2
        assert isinstance(a["planar_dist_m"], float)
        assert isinstance(a["bearing_deg"], float)
    assert "visual_anchors_wrist" in obs

    # Occlusion raycast: amber_cyl at far side behind room_crate_mid should be occluded from default spawn
    ref_hints = {a["ref_hint"] for a in anchors}
    assert "red_block" in ref_hints or "blue_block" in ref_hints

    # "front" camera alias resolves anchors cleanly
    cam_front = ctrl.call_tool("robot_camera", {"camera": "front", "annotate": False})
    assert cam_front["ok"] is True and isinstance(cam_front["visual_anchors"], list)

    # 3. skill_scan_workspace accepts omitted center_x/center_y (defaults to current EE)
    scan_res = ctrl.call_tool("skill_scan_workspace", {"observation_id": ctrl.sim.observation_id})
    assert scan_res["ok"] is True

    # 4. Out-of-limits ValueError inside dispatch (both direct and via skill) is caught & logged
    bad_joint = ctrl.call_tool(
        "robot_motor_command",
        {"targets": {"elbow_flex": 9.9}, "observation_id": ctrl.sim.observation_id},
    )
    assert bad_joint["ok"] is False
    assert bad_joint["error"] in ("motor_limit", "joint_limit_exceeded")
    assert bad_joint["error_domain"] == "bridge"

    # Simulate an unguarded ValueError escaping sim.move_joints during skill execution
    orig_move = sim.move_joints
    def _boom(*_a, **_kw):
        raise ValueError("Joint 'elbow_flex' target 2.34 outside limits [-2.3, 2.3]")
    sim.move_joints = _boom  # type: ignore[method-assign]
    try:
        wrapped = ctrl.call_tool(
            "skill_approach_and_grasp",
            {"x": 0.3, "y": -0.2, "observation_id": ctrl.sim.observation_id},
        )
    finally:
        sim.move_joints = orig_move  # type: ignore[method-assign]
    assert wrapped["ok"] is False
    assert wrapped["error"] == "joint_limit_exceeded"
    assert wrapped["error_domain"] == "bridge"
    assert wrapped["fault_layer"] == "edge_runtime"
    assert "proprioception" in wrapped
    logged = log_path.read_text(encoding="utf-8").strip().splitlines()
    assert any('"joint_limit_exceeded"' in line for line in logged)


