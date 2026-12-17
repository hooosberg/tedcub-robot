"""Tests for HostController lockstep, fault attribution, circuit breaker, lease, and isolated SOP memory."""
from __future__ import annotations

from pathlib import Path

from embodied_studio.bridge.controller import HostController
from embodied_studio.physics.sim import PhysicsSim
from embodied_studio.sop_memory.kernel import SopMemoryKernel


def test_lockstep_obstacle_guard_and_circuit_breaker(tmp_path: Path):
    sop = SopMemoryKernel(tmp_path / "sop")
    sim = PhysicsSim("so101_arm", "workbench", seed=0)
    ctrl = HostController(sim, sop)

    # 1. Stale observation_id rejected under error_domain="bridge"
    err = ctrl.call_tool("robot_move_to", {"x": 0.0, "y": 0.0, "z": 0.20, "observation_id": "wrong:0"})
    assert err["ok"] is False
    assert err["error"] == "stale_observation"
    assert err["error_domain"] == "bridge"

    # 2. Swept obstacle path blocked over center_barrier (pos [0, 0.06, 0.048])
    obs = ctrl.call_tool("robot_observe", {})
    obs_id = obs["observation_id"]
    # Move horizontally at safe height first, descend beside barrier, then attempt low cut across barrier
    r_high = ctrl.call_tool("robot_move_to", {"x": -0.16, "y": 0.06, "z": 0.18, "observation_id": obs_id})
    assert r_high["ok"] is True
    r1 = ctrl.call_tool("robot_move_to", {"x": -0.16, "y": 0.06, "z": 0.08, "observation_id": r_high["observation_id"]})
    assert r1["ok"] is True
    r2 = ctrl.call_tool("robot_move_to", {"x": 0.16, "y": 0.06, "z": 0.08, "observation_id": r1["observation_id"]})
    assert r2["ok"] is False
    assert r2["error"] == "obstacle_path"
    assert r2["error_domain"] == "bridge"

    # 3. 5x consecutive same-error triggers Andon Cord circuit breaker
    for _ in range(4):
        res = ctrl.call_tool("robot_move_to", {"x": 0.16, "y": 0.06, "z": 0.08, "observation_id": r1["observation_id"]})
    assert ctrl.stopped is True
    assert ctrl.andon_state is not None and ctrl.andon_state["active"] is True
    assert res.get("circuit_breaker_tripped") is True

    # 4. Resolve Andon card unlocks controller
    ctrl.resolve_andon("clear_andon")
    assert ctrl.stopped is False
    assert ctrl.andon_state is None

    # 5. Physical write lease blocks a second concurrent owner
    obs2 = ctrl.call_tool("robot_observe", {})
    ok_a = ctrl.call_tool("robot_gripper", {"open": True, "observation_id": obs2["observation_id"]}, owner_id="room_A")
    assert ok_a["ok"] is True
    blocked_b = ctrl.call_tool("robot_gripper", {"open": False, "observation_id": ok_a["observation_id"]}, owner_id="room_B")
    assert blocked_b["ok"] is False
    assert blocked_b["error"] == "lease_busy"
    sim._close_renderer()


def test_isolated_sop_memory_sparse_activation_and_trails(tmp_path: Path):
    sop = SopMemoryKernel(tmp_path / "sop")
    (tmp_path / "sop" / "robots" / "so101_arm.sop.md").write_text("# SO101 Rules\nKeep z>=0.16m.", encoding="utf-8")
    (tmp_path / "sop" / "robots" / "diff_rover_arm.sop.md").write_text("# Rover Rules\nCheck lidar.", encoding="utf-8")

    sop.append_trail("!", "so101_arm", "贴桌抓取须抬升复核")
    sop.append_trail("!", "so101_arm", "贴桌抓取须抬升复核")  # dedupe
    sop.append_trail("x", "diff_rover_arm", "禁止盲冲障碍")
    sop.append_trail("+", "global", "优先调用小脑宏技能")

    arm_trails = sop.read_trails(robot_id="so101_arm")
    assert len(arm_trails) == 2
    assert all(t["scope"] in ("so101_arm", "global") for t in arm_trails)

    ctx = sop.build_prompt_context("so101_arm", "room_test")
    assert "SO101 Rules" in ctx
    assert "Rover Rules" not in ctx
    assert "贴桌抓取须抬升复核" in ctx

    saved = sop.save_run_state("room_test", {"goal": "搬运红块", "phase": "running", "steps": [{"tool": "scan"}]})
    loaded = sop.load_run_state("room_test")
    assert loaded["goal"] == saved["goal"] == "搬运红块"
    assert len(loaded["steps"]) == 1
