"""End-to-end tests for isolated ChatStore, RobotChatEngine (cerebellum brain), and HTTP API."""
from __future__ import annotations

import json
from pathlib import Path
import threading
import time
import urllib.request

from embodied_studio.server import StudioRuntime, create_http_server


def _wait_room_idle(runtime: StudioRuntime, room_id: str, timeout_s: float = 35.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        runtime.drain_main_queue_once(timeout=0.02)
        if not runtime.chat.is_room_busy(room_id):
            return
    raise TimeoutError("Room turn did not finish in time")


def test_chat_studio_e2e_pick_place_and_rover_drive(tmp_path: Path):
    # Copy SOP docs into isolated tmp repo root
    (tmp_path / "sop" / "robots").mkdir(parents=True, exist_ok=True)
    (tmp_path / "sop" / "robots" / "so101_arm.sop.md").write_text("# SO101", encoding="utf-8")
    (tmp_path / "sop" / "robots" / "diff_rover_arm.sop.md").write_text("# Rover", encoding="utf-8")

    runtime = StudioRuntime(tmp_path, port=0, robot_id="so101_arm", scene_id="workbench")
    # Use deterministic offline cerebellum brain for reproducible CI test
    room = runtime.store.create_room(
        title="自动化测试-6轴臂",
        robot_id="so101_arm",
        scene_id="workbench",
        brain_provider="cerebellum",
    )

    # 1. Send natural Chinese task via chat engine
    send_res = runtime.chat.send_message(room["id"], "把红色方块放到绿色区域")
    assert send_res["ok"] is True
    _wait_room_idle(runtime, room["id"])

    msgs = runtime.store.list_messages(room["id"])
    assert len(msgs) == 2
    assert msgs[-1]["role"] == "assistant"
    assert "独立物理裁判验收" in msgs[-1]["content"]
    assert len(msgs[-1]["steps"]) >= 4

    # Verify trail auto-recorded into isolated tmp_path/sop/trails.log
    trails = runtime.sop.read_trails(robot_id="so101_arm")
    assert any("red_block" in t["note"] for t in trails)

    # 2. Switch to real differential-drive rover & drive via chat
    runtime.switch_environment("diff_rover_arm", "lab_room", seed=0)
    rover_room = runtime.store.create_room(
        title="自动化测试-差速车",
        robot_id="diff_rover_arm",
        scene_id="lab_room",
        brain_provider="cerebellum",
    )
    runtime.chat.send_message(rover_room["id"], "向前走 0.35 米")
    _wait_room_idle(runtime, rover_room["id"])
    rover_msgs = runtime.store.list_messages(rover_room["id"])
    assert "真实摩擦行驶" in rover_msgs[-1]["content"]
    assert runtime.get_telemetry()["base_pose"]["y"] > -0.70

    # 3. Verify HTTP endpoints serve customized web UI, telemetry, cameras, and SOP
    httpd = create_http_server(runtime, host="127.0.0.1", port=0)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=5) as r:
            html = r.read().decode("utf-8")
            assert "Tedcub Robot" in html
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/bootstrap", timeout=5) as r:
            boot = json.loads(r.read().decode("utf-8"))
            assert boot["ok"] is True
            assert len(boot["robots"]) >= 4
            assert len(boot["scenes"]) >= 4
            assert len(boot["noise_profiles"]) >= 3
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/camera/robot.png", timeout=5) as r:
            png = r.read()
            assert png[:8] == b"\x89PNG\r\n\x1a\n"
    finally:
        httpd.shutdown()
        runtime.controller.sim._close_renderer()
