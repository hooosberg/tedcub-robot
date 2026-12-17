"""Offline unit & mock tests for Gemini Robotics-ER spatial grounding & Python direct brain."""
from __future__ import annotations

import threading
from typing import Any

from embodied_studio.bridge.spatial_grounding import (
    ground_2d_points_to_anchors,
    parse_gemini_2d_points,
)
from embodied_studio.chat.brains import (
    _sanitize_gemini_schema_py,
    run_gemini_robotics_brain,
)
from embodied_studio.physics.sim import PhysicsSim


def test_parse_and_ground_gemini_2d_points() -> None:
    raw = (
        "定位结果如下：\n```json\n"
        '[{"point": [500, 250], "label": "red_mug"}, {"point": [800, 900], "label": "goal_tray"}]\n'
        "```"
    )
    pts = parse_gemini_2d_points(raw, image_width=640, image_height=480)
    assert len(pts) == 2
    assert pts[0]["point_yx"] == [500, 250]
    assert pts[0]["norm_uv"] == [0.25, 0.5]
    assert pts[0]["pixel_uv"] == [160, 240]

    anchors = [
        {
            "anchor_id": "A1",
            "label": "red_mug",
            "ref_hint": "red_mug",
            "gemini_point_yx": [505, 252],
            "est_world_xy": [0.45, -0.2],
            "est_world_z": 0.78,
        },
        {
            "anchor_id": "A2",
            "label": "goal_tray",
            "ref_hint": "goal_tray",
            "norm_uv": [0.91, 0.79],
            "est_world_xy": [1.5, 0.8],
            "est_world_z": 0.76,
        },
    ]
    grounded = ground_2d_points_to_anchors(pts, anchors, max_norm_distance=0.1)
    assert grounded[0]["matched"] is True
    assert grounded[0]["anchor_id"] == "A1"
    assert grounded[0]["ref_hint"] == "red_mug"
    assert grounded[1]["matched"] is True
    assert grounded[1]["anchor_id"] == "A2"


def test_sanitize_gemini_schema_py() -> None:
    cleaned = _sanitize_gemini_schema_py(
        {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "skill": {"type": "string", "enum": ["skill_navigate_to", "skill_verify_task"]},
                "coords": {"type": "array", "items": {"type": "number"}},
            },
            "required": ["skill", "missing_field"],
        }
    )
    assert cleaned["type"] == "OBJECT"
    assert "additionalProperties" not in cleaned
    assert cleaned["required"] == ["skill"]
    assert cleaned["properties"]["skill"]["type"] == "STRING"
    assert cleaned["properties"]["coords"]["items"]["type"] == "NUMBER"


def test_sim_visual_anchors_emit_gemini_point_yx() -> None:
    """Verify MuJoCo egocentric visual anchors include 0..1000 [y, x] gemini_point_yx."""
    sb = PhysicsSim("scout_lift_arm", "home_bedroom", seed=0)
    obs = sb.observe(include_ground_truth=False)
    anchors = obs.get("visual_anchors_robot_cam") or []
    assert len(anchors) > 0
    for anchor in anchors:
        assert "gemini_point_yx" in anchor
        yx = anchor["gemini_point_yx"]
        assert isinstance(yx, list) and len(yx) == 2
        assert 0 <= yx[0] <= 1000
        assert 0 <= yx[1] <= 1000


def test_run_gemini_robotics_brain_mock_loop(monkeypatch: Any) -> None:
    """Verify Python direct Gemini Robotics-ER tool-calling + thoughtSignature + dynamic thinking loop offline."""
    captured_requests: list[dict[str, Any]] = []
    executed_tools: list[tuple[str, dict[str, Any]]] = []
    step_events: list[dict[str, Any]] = []

    class _FakeResp:
        def __init__(self, payload: dict[str, Any]) -> None:
            self._payload = payload

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return self._payload

    class _FakeClient:
        def __init__(self, timeout: float = 60.0) -> None:
            self.timeout = timeout

        def __enter__(self) -> "_FakeClient":
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def post(self, url: str, headers: dict[str, str], json: dict[str, Any]) -> _FakeResp:
            assert headers.get("x-goog-api-key") == "AIzaSyMockKeyPythonTest1234567890"
            captured_requests.append(json)
            if len(captured_requests) == 1:
                return _FakeResp(
                    {
                        "candidates": [
                            {
                                "content": {
                                    "role": "model",
                                    "parts": [
                                        {"text": "先观测并校验任务", "thought": True},
                                        {
                                            "functionCall": {
                                                "id": "fc_verify_1",
                                                "name": "skill_verify_task",
                                                "args": {},
                                            },
                                            "thoughtSignature": "py_sig_001",
                                        },
                                    ],
                                }
                            }
                        ]
                    }
                )
            return _FakeResp(
                {
                    "candidates": [
                        {
                            "content": {
                                "role": "model",
                                "parts": [{"text": "红杯已就位并通过验收。"}],
                            }
                        }
                    ]
                }
            )

    monkeypatch.setattr("embodied_studio.chat.brains.httpx.Client", _FakeClient)

    def _tool_exec(name: str, args: dict[str, Any]) -> dict[str, Any]:
        executed_tools.append((name, args))
        return {"ok": True, "passed": True, "capsule": "verified"}

    reply = run_gemini_robotics_brain(
        "把红杯放到托盘",
        history=[{"role": "user", "content": "准备开始"}],
        system_prompt="测试系统提示词",
        tool_schemas=[
            {
                "name": "skill_verify_task",
                "description": "Verify task completion",
                "parameters": {"type": "object", "properties": {}},
            }
        ],
        call_tool=_tool_exec,
        on_step=step_events.append,
        cancel_event=threading.Event(),
        api_key="AIzaSyMockKeyPythonTest1234567890",
        model="gemini-robotics-er-2-preview",
    )

    assert "红杯已就位" in reply
    assert executed_tools == [("skill_verify_task", {})]
    assert len(captured_requests) == 2
    assert captured_requests[0]["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "high"}
    assert captured_requests[1]["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "minimal"}
    model_parts = [c["parts"] for c in captured_requests[1]["contents"] if c["role"] == "model"][0]
    fc_part = [p for p in model_parts if "functionCall" in p][0]
    assert fc_part["thoughtSignature"] == "py_sig_001"
    assert any(ev.get("type") == "tool_call" for ev in step_events)
    assert any(ev.get("type") == "tool_result" for ev in step_events)


def test_benchmark_brains_cost_and_trace_extraction() -> None:
    """Verify M3 cross-brain benchmark extracts roboticsStats, cacheHitRatio, evictedImages, and USD cost."""
    import sys
    from pathlib import Path

    scripts_dir = str(Path(__file__).resolve().parent.parent / "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import benchmark_brains as bb

    cost = bb._estimate_episode_cost_usd(
        "gemini-robotics",
        "gemini-robotics-er-2-preview",
        input_tokens=20_000,
        cache_read_tokens=80_000,
        output_tokens=2_000,
    )
    # 20k * 0.30/1M + 80k * 0.03/1M + 2k * 2.50/1M = 0.006 + 0.0024 + 0.005 = 0.0134
    assert abs(cost - 0.0134) < 1e-5

    metrics = bb._extract_rich_trace_metrics(
        [
            {
                "traceId": "tr_demo",
                "roomId": "room_bench",
                "sopActivation": {"unitsCount": 2},
                "contextStats": {"inputTokens": 18000, "outputTokens": 2400, "cacheReadTokens": 72000},
                "roboticsStats": {
                    "cacheHitRatio": 0.80,
                    "thoughtsTokens": 1500,
                    "thinkingLevels": {"high": 2, "low": 6, "minimal": 1},
                    "evictedImages": 2,
                    "explicitCacheName": "cachedContents/abc123",
                },
            }
        ],
        "room_bench",
    )
    assert metrics["trace_id"] == "tr_demo"
    assert metrics["sop_units"] == 2
    assert metrics["cache_hit_rate_pct"] == 80.0
    assert metrics["evicted_images"] == 2
    assert metrics["explicit_cache_used"] is True
    assert metrics["thinking_levels"] == {"high": 2, "low": 6, "minimal": 1}
