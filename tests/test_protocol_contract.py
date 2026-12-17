"""Property & contract tests for HostController argument normalization, skill_hints, and sparse SOP masters."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from embodied_studio.bridge.controller import HostController
from embodied_studio.physics.sim import PhysicsSim
from embodied_studio.sop_memory.kernel import SopMemoryKernel

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_skill_hints_match_robot_capabilities_and_zero_ground_truth(tmp_path: Path):
    """Every robot morphology exposes compact skill_hints in robot_observe without leaking ground truth."""
    cases = [
        ("so101_arm", "workbench", ["skill_approach_and_grasp", "skill_safe_transfer"], ["skill_navigate_to"]),
        ("diff_rover_arm", "lab_room", ["skill_navigate_to", "skill_approach_and_grasp", "skill_safe_transfer"], []),
        ("scout_lift_arm", "home_bedroom", ["skill_navigate_to", "skill_approach_and_grasp", "skill_safe_transfer"], []),
        ("bionic_quadruped", "rough_terrain", ["skill_navigate_to", "skill_drive_heading"], ["skill_approach_and_grasp", "skill_safe_transfer"]),
    ]
    for robot_id, scene_id, must_include, must_exclude in cases:
        sop = SopMemoryKernel(tmp_path / f"sop_{robot_id}")
        sim = PhysicsSim(robot_id, scene_id, seed=0)
        try:
            ctrl = HostController(sim, sop)
            obs = ctrl.call_tool("robot_observe", {})
            assert obs["ok"] is True
            hints = obs.get("skill_hints")
            assert isinstance(hints, str) and len(hints) > 20 and len(hints) <= 420
            for kw in must_include:
                assert kw in hints, f"{robot_id} skill_hints missing {kw}: {hints}"
            for kw in must_exclude:
                assert kw not in hints, f"{robot_id} skill_hints must not advertise unsupported {kw}: {hints}"
            # Anti-cheat invariant: observe payload must never leak ground_truth keys
            raw_text = json.dumps(obs, ensure_ascii=False)
            assert "ground_truth" not in raw_text
            assert "monitor_ground_truth" not in raw_text
        finally:
            sim._close_renderer()


def test_unified_coordinate_normalization_and_anti_cheat_target_ref_rejection(tmp_path: Path):
    """Numeric coordinate aliases (x/y <-> target_x/target_y, z/target_z -> grasp_z/release_z) work cleanly,
    while passing only target_ref without numeric coordinates MUST still fail (zero ground-truth cheating)."""
    sop = SopMemoryKernel(tmp_path / "sop_norm")
    sim = PhysicsSim("so101_arm", "workbench", seed=0)
    try:
        ctrl = HostController(sim, sop)
        obs = ctrl.call_tool("robot_observe", {})
        obs_id = obs["observation_id"]

        # 1. Passing only target_ref without numeric coordinates MUST be rejected (anti-cheat)
        bad = ctrl.call_tool("skill_approach_and_grasp", {"target_ref": "red_block", "observation_id": obs_id})
        assert bad["ok"] is False
        assert bad["error"] == "invalid_arguments"
        assert bad["fault_layer"] == "control_software"

        bad_tx = ctrl.call_tool("skill_safe_transfer", {"zone_ref": "green_zone", "observation_id": obs_id})
        assert bad_tx["ok"] is False
        assert bad_tx["error"] == "invalid_arguments"

        # 2. Numeric aliases target_x/target_y/target_z are accepted by robot_move_to
        mv = ctrl.call_tool(
            "robot_move_to",
            {"target_x": 0.0, "target_y": 0.05, "target_z": 0.19, "observation_id": obs_id},
        )
        assert mv["ok"] is True

        # 3. Numeric aliases target_x/target_y/z are accepted by skill_approach_and_grasp
        # Use anchor estimate from black-box visual_anchors (zero ground truth!)
        red_anchor = next(a for a in obs["visual_anchors"] if a.get("ref_hint") == "red_block")
        ax, ay = red_anchor["est_world_xy"]
        grasp = ctrl.call_tool(
            "skill_approach_and_grasp",
            {"target_x": ax, "target_y": ay, "z": 0.028, "observation_id": mv["observation_id"]},
        )
        # Even if grasp fails physically due to anchor noise, it MUST NOT fail with invalid_arguments
        assert grasp.get("error") != "invalid_arguments"
        assert grasp.get("fault_layer") != "control_software"

        # 4. Numeric aliases x/y/z are accepted by skill_safe_transfer
        obs2 = ctrl.call_tool("robot_observe", {})
        tx = ctrl.call_tool(
            "skill_safe_transfer",
            {"x": 0.19, "y": 0.10, "z": 0.055, "release": True, "observation_id": obs2["observation_id"]},
        )
        assert tx.get("error") != "invalid_arguments"
        assert tx.get("fault_layer") != "control_software"
    finally:
        sim._close_renderer()


def test_sparse_per_robot_sop_masters_structure():
    """sop/sop-workspace.yaml registers dedicated 2-unit sparse masters per robot morphology."""
    ws_path = REPO_ROOT / "sop" / "sop-workspace.yaml"
    ws_text = ws_path.read_text(encoding="utf-8")
    expected_masters = [
        ("masters/so101_arm.master.sop.md", "sop://so101-arm"),
        ("masters/diff_rover_arm.master.sop.md", "sop://diff-rover-arm"),
        ("masters/scout_lift_arm.master.sop.md", "sop://scout-lift-arm"),
        ("masters/bionic_quadruped.master.sop.md", "sop://bionic-quadruped"),
    ]
    for rel, unit_ref in expected_masters:
        assert rel in ws_text, f"{rel} missing from sop-workspace.yaml"
        fp = REPO_ROOT / "sop" / rel
        assert fp.exists(), f"Missing master SOP file: {fp}"
        body = fp.read_text(encoding="utf-8")
        assert "sop://embodied-reflex-core" in body
        assert unit_ref in body
        # Sparse invariant: each robot master mounts ONLY 2 units (reflex core + its own body SOP)
        unit_lines = [ln.strip() for ln in body.splitlines() if ln.strip().startswith('- "sop://')]
        assert len(unit_lines) == 2, f"{rel} should mount exactly 2 sparse units, got {unit_lines}"

    # Verify live sop-md sparse activation matches the right 2-unit master for each benchmark prompt
    import contextlib
    import io
    import sys

    vendor_path = str((REPO_ROOT / "studio-app" / "vendor" / "sop-md").resolve())
    if vendor_path not in sys.path:
        sys.path.insert(0, vendor_path)
    from sop_md.core.engine import cmd_activate

    prompt_cases = [
        ("请操控当前工作台机械臂，把红色方块（red_block）搬运并放置到绿色投放区（green_zone）", "so101-arm-master"),
        ("请操控当前移动操作车，找到并搬运红色方块（red_block）到绿色投放区（green_zone）", "diff-rover-arm-master"),
        ("你现在位于一间未知布局的杂乱家庭卧室（home_bedroom）。找到红色杯子（red_cup）搬运到书桌投放区（desk_zone）", "scout-lift-arm-master"),
        ("请操控当前四足机器狗穿越室外起伏地形（rough_terrain），抵达绿色信标区（green_zone）", "bionic-quadruped-master"),
    ]
    for prompt, expected_master in prompt_cases:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = cmd_activate(str(ws_path), prompt, None, as_json=True)
        act = json.loads(buf.getvalue())
        assert rc == 0 and act["ok"] is True and act["mode"] == "matched"
        assert act["master"]["id"] == expected_master, f"Prompt '{prompt}' matched {act['master']['id']} instead of {expected_master}"
        assert len(act["units"]) == 2, f"Expected 2 sparse units for {expected_master}, got {len(act['units'])}"
