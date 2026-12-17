#!/usr/bin/env python3
"""Reproducible Cold vs Warm SOP A/B Benchmark Runner for EmbodiedLimb Studio (RoboCub).

Supports two execution modes:
  - `--mode live`: Drives the live RoboCub Node engine (8790) + MuJoCo physics sim (8792),
    toggling `sopHubDir` safely via `/api/config/context` (always restored in finally) and
    evaluating every episode with the independent physical verifier (`skill_verify_task`).
  - `--mode offline`: Zero-LLM deterministic physics & cerebellum policy ablation directly
    against `PhysicsSim` + `HostController`, verifying the full A/B pipeline, metrics, and
    Markdown/JSON report generation in seconds.

Outputs:
  - `runs/benchmarks/sop_ab_<suite>.md`
  - `runs/benchmarks/sop_ab_<suite>_<timestamp>.json`
"""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass, field
from datetime import datetime
import json
import math
from pathlib import Path
import sys
import time
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = REPO_ROOT / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))


@dataclass(frozen=True)
class TaskSpec:
    task_id: str
    suite: str
    robot_id: str
    scene_id: str
    default_noise: str
    target_ref: str
    zone_ref: str
    verify_mode: str  # "zone" | "grasp" | "navigation"
    prompt_zh: str
    description: str


SUITES: dict[str, list[TaskSpec]] = {
    "workbench": [
        TaskSpec(
            task_id="wb_red_to_green",
            suite="workbench",
            robot_id="so101_arm",
            scene_id="workbench",
            default_noise="clean",
            target_ref="red_block",
            zone_ref="green_zone",
            verify_mode="zone",
            prompt_zh=(
                "请操控当前工作台机械臂，把红色方块（red_block）搬运并放置到绿色投放区（green_zone），"
                "完成后调用 skill_verify_task(mode='zone', target_ref='red_block', zone_ref='green_zone') 由独立物理裁判验收。"
            ),
            description="SO-101 固定机械臂跨中央障碍盒搬运红块至绿区",
        ),
    ],
    "lab_room": [
        TaskSpec(
            task_id="lab_red_to_green",
            suite="lab_room",
            robot_id="diff_rover_arm",
            scene_id="lab_room",
            default_noise="clean",
            target_ref="red_block",
            zone_ref="green_zone",
            verify_mode="zone",
            prompt_zh=(
                "请操控当前移动操作车，找到并搬运红色方块（red_block）到绿色投放区（green_zone），"
                "完成后调用 skill_verify_task(mode='zone', target_ref='red_block', zone_ref='green_zone') 由独立物理裁判验收。"
            ),
            description="差速轮移动操作车绕障搬运红块至绿区（M1 基线）",
        ),
    ],
    "home_bedroom": [
        TaskSpec(
            task_id="bedroom_cup_to_desk",
            suite="home_bedroom",
            robot_id="scout_lift_arm",
            scene_id="home_bedroom",
            default_noise="noisy_home",
            target_ref="red_cup",
            zone_ref="desk_zone",
            verify_mode="zone",
            prompt_zh=(
                "你现在位于一间未知布局的杂乱家庭卧室（home_bedroom）。请操控当前机器人，找到场景中的红色杯子（red_cup）并搬运放置到书桌投放区（desk_zone），"
                "完成后调用 skill_verify_task(mode='zone', target_ref='red_cup', zone_ref='desk_zone') 由独立物理裁判验收。"
            ),
            description="四轮升降操作车在未知杂乱卧室抓取红杯并放置到书桌投放区（M2 核心）",
        ),
    ],
    "rough_terrain": [
        TaskSpec(
            task_id="rough_quadruped_beacon",
            suite="rough_terrain",
            robot_id="bionic_quadruped",
            scene_id="rough_terrain",
            default_noise="rough_outdoor",
            target_ref="",
            zone_ref="green_zone",
            verify_mode="navigation",
            prompt_zh=(
                "请操控当前四足机器狗穿越室外起伏地形（rough_terrain），绕开障碍稳步抵达远端绿色信标区（green_zone）中心站稳，"
                "完成后调用 skill_verify_task(mode='navigation', zone_ref='green_zone') 由独立物理裁判验收。"
            ),
            description="12-DOF 仿生四足机器狗在室外噪声起伏地形越障巡检抵达信标区",
        ),
    ],
}


@dataclass
class EpisodeResult:
    arm: str  # "cold" | "warm"
    mode: str  # "live" | "offline"
    suite: str
    task_id: str
    robot_id: str
    scene_id: str
    seed: int
    noise_profile: str
    model: str
    passed: bool
    duration_s: float
    tool_calls: int
    tool_failures: int
    tool_fail_rate_pct: float
    protocol_errors: int
    collisions: int
    drops: int
    sop_units: int
    input_tokens: int
    output_tokens: int
    cache_read_tokens: int
    edge_margin_m: float | None = None
    verify_reasons: list[str] = field(default_factory=list)
    fault_layers: dict[str, int] = field(default_factory=dict)
    trace_id: str | None = None
    error: str | None = None


def _http_json(
    method: str,
    url: str,
    body: dict[str, Any] | None = None,
    timeout: float = 30.0,
) -> tuple[int, dict[str, Any]]:
    import urllib.error
    import urllib.request

    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if body is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, (json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw.strip() else {}
        except Exception:
            parsed = {"raw": raw}
        return e.code, parsed


def _count_lines(path: Path) -> int:
    if not path.exists():
        return 0
    with path.open("r", encoding="utf-8", errors="replace") as f:
        return sum(1 for _ in f)


def _read_jsonl_since(path: Path, start_line: int) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    out: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8", errors="replace") as f:
        for idx, line in enumerate(f):
            if idx < start_line or not line.strip():
                continue
            try:
                out.append(json.loads(line))
            except Exception:
                continue
    return out


def _analyze_runtime_logs(rows: list[dict[str, Any]]) -> dict[str, Any]:
    tool_calls = 0
    tool_failures = 0
    protocol_errors = 0
    collisions = 0
    drops = 0
    fault_layers: dict[str, int] = {}

    for r in rows:
        tool = str(r.get("tool") or "")
        if not tool:
            continue
        # Exclude our own harness-side post-check if tagged
        if r.get("owner_id") == "bench_verifier":
            continue
        tool_calls += 1
        ok = r.get("ok") is not False
        layer = r.get("fault_layer")
        err_code = str(r.get("error_code") or r.get("error") or "")
        if not ok:
            tool_failures += 1
            if layer:
                fault_layers[str(layer)] = fault_layers.get(str(layer), 0) + 1
            if layer == "control_software":
                protocol_errors += 1
        if err_code in ("chassis_blocked", "lidar_blocked", "obstacle_path", "collision"):
            collisions += 1
        if err_code == "payload_dropped":
            drops += 1
        events = r.get("events") or []
        if isinstance(events, list):
            for ev in events:
                s = str(ev)
                if "dropped" in s:
                    drops += 1
                if "impact" in s or "chassis_hit" in s or "collision" in s:
                    collisions += 1

    fail_rate = round((tool_failures / tool_calls) * 100.0, 2) if tool_calls > 0 else 0.0
    return {
        "tool_calls": tool_calls,
        "tool_failures": tool_failures,
        "tool_fail_rate_pct": fail_rate,
        "protocol_errors": protocol_errors,
        "collisions": collisions,
        "drops": drops,
        "fault_layers": fault_layers,
    }


def _extract_trace_metrics(
    traces: list[dict[str, Any]], room_id: str
) -> dict[str, Any]:
    matched = [t for t in traces if t.get("roomId") == room_id]
    if not matched:
        return {
            "trace_id": None,
            "sop_units": 0,
            "input_tokens": 0,
            "output_tokens": 0,
            "cache_read_tokens": 0,
        }
    last = matched[-1]
    stats = last.get("contextStats") or last.get("usage") or {}
    sop = last.get("sopActivation") or {}
    inp = int(stats.get("inputTokens") or stats.get("input") or 0)
    out = int(stats.get("outputTokens") or stats.get("output") or 0)
    cache = int(stats.get("cacheReadTokens") or stats.get("cacheRead") or 0)
    return {
        "trace_id": last.get("traceId"),
        "sop_units": int(sop.get("unitsCount") or 0),
        "input_tokens": inp,
        "output_tokens": out,
        "cache_read_tokens": cache,
    }


def _run_offline_episode(task: TaskSpec, *, arm: str, seed: int, noise_profile: str) -> EpisodeResult:
    """Zero-LLM deterministic ablation comparing Cold (naive policy) vs Warm (SOP-guided policy)."""
    from embodied_studio.bridge.controller import HostController
    from embodied_studio.physics.sim import PhysicsSim
    from embodied_studio.sop_memory.kernel import SopMemoryKernel

    sim = PhysicsSim(
        robot_id=task.robot_id,
        scene_id=task.scene_id,
        seed=seed,
        noise_profile=noise_profile,
    )
    sop_kernel = SopMemoryKernel(REPO_ROOT / "sop")
    ctrl = HostController(sim, sop_kernel)
    t0 = time.perf_counter()
    tool_calls = 0
    tool_failures = 0
    protocol_errors = 0
    collisions = 0
    drops = 0
    fault_layers: dict[str, int] = {}

    def _call(name: str, args: dict[str, Any]) -> dict[str, Any]:
        nonlocal tool_calls, tool_failures, protocol_errors, collisions, drops
        res = ctrl.call_tool(name, args, owner_id=f"offline_{arm}")
        tool_calls += 1
        if not res.get("ok", True):
            tool_failures += 1
            fl = str(res.get("fault_layer") or "")
            if fl:
                fault_layers[fl] = fault_layers.get(fl, 0) + 1
            if fl == "control_software":
                protocol_errors += 1
            ec = str(res.get("error_code") or "")
            if ec in ("chassis_blocked", "obstacle_path", "lidar_blocked"):
                collisions += 1
            if ec == "payload_dropped":
                drops += 1
        for ev in res.get("events") or []:
            s = str(ev)
            if "dropped" in s:
                drops += 1
            if "hit" in s or "impact" in s:
                collisions += 1
        return res

    try:
        sop_units = 0
        if arm == "warm":
            md = sop_kernel.load_robot_sop(task.robot_id)
            sop_units = 2 if md else 0

        obs = _call("robot_observe", {})
        oid = obs["observation_id"]

        # Obtain target/zone world locations from scene metadata ONLY inside this offline deterministic
        # test harness to simulate an MLLM that read visual anchors (Cold: naive single-shot; Warm: SOP-guided).
        zone = next((z for z in sim.meta.get("zones", []) if z["ref"] == task.zone_ref), None)
        obj = next((o for o in sim.meta.get("objects", []) if o["ref"] == task.target_ref), None)

        if task.robot_id == "so101_arm" and obj and zone:
            op = sim.body_position(obj["ref"])
            zp = zone["pos"]
            if arm == "cold":
                # Cold (no SOP): attempts low-altitude direct transit violating so101-low-barrier-transit
                r_low = _call("robot_move_to", {"x": zp[0], "y": zp[1], "z": 0.08, "observation_id": oid})
                oid = r_low.get("observation_id", sim.observation_id)
                r_g = _call("skill_approach_and_grasp", {"x": op[0], "y": op[1], "grasp_z": op[2], "observation_id": oid})
                oid = r_g.get("observation_id", sim.observation_id)
                # Cold releases near zone edge (often failing 1mm strict margin)
                r_t = _call(
                    "skill_safe_transfer",
                    {"target_x": zp[0] - zone["half_size"][0] + 0.015, "target_y": zp[1], "release_z": 0.055, "release": True, "observation_id": oid},
                )
            else:
                # Warm (SOP active): follows high-arc gate path & centered strict-envelope drop
                r_g = _call("skill_approach_and_grasp", {"x": op[0], "y": op[1], "grasp_z": op[2], "observation_id": oid})
                oid = r_g.get("observation_id", sim.observation_id)
                _call("robot_check", {"check": "grasp", "target_ref": task.target_ref})
                r_t = _call(
                    "skill_safe_transfer",
                    {"target_x": zp[0], "target_y": zp[1], "release_z": 0.05, "release": True, "observation_id": oid},
                )
        elif task.robot_id == "bionic_quadruped" and zone:
            zp = zone["pos"]
            if arm == "cold":
                # Cold (no SOP): tries arm tool on armless quadruped & short naive drive
                r_bad = _call("skill_scan_workspace", {"center_x": 0.5, "center_y": 0.0, "observation_id": oid})
                oid = r_bad.get("observation_id", sim.observation_id)
                _call("skill_drive_heading", {"distance_m": 0.45, "turn_deg": 0.0, "observation_id": oid})
            else:
                # Warm (SOP active): directly uses quadruped_gait navigation toward beacon
                for _ in range(3):
                    r_nav = _call(
                        "skill_navigate_to",
                        {"target_x": zp[0], "target_y": zp[1], "stop_distance_m": 0.18, "observation_id": sim.observation_id},
                    )
                    if r_nav.get("arrived"):
                        break
        elif obj and zone:
            # Mobile manipulator (diff_rover_arm / scout_lift_arm)
            op = sim.body_position(obj["ref"])
            zp = zone["pos"]
            if arm == "cold":
                # Cold (no SOP): tries grasping before navigating close (triggers ik_unreachable), then drives blindly
                r_try = _call("skill_approach_and_grasp", {"x": op[0], "y": op[1], "grasp_z": op[2], "observation_id": oid})
                oid = r_try.get("observation_id", sim.observation_id)
                r_drv = _call("skill_drive_heading", {"distance_m": 0.65, "turn_deg": 0.0, "observation_id": oid})
                oid = r_drv.get("observation_id", sim.observation_id)
                _call("skill_navigate_to", {"target_x": op[0], "target_y": op[1], "stop_distance_m": 0.34, "observation_id": oid})
            else:
                # Warm (SOP active): furniture-aware standoff distance (0.52m for elevated furniture like nightstand/desk, 0.34m for floor)
                obj_z = float(op[2])
                zone_z = float(zone.get("surface_z", 0.0))
                pick_stop = 0.52 if obj_z > 0.20 else 0.34
                drop_stop = 0.54 if zone_z > 0.20 else 0.36
                r_n1 = _call(
                    "skill_navigate_to",
                    {"target_x": op[0], "target_y": op[1], "stop_distance_m": pick_stop, "observation_id": oid},
                )
                oid = r_n1.get("observation_id", sim.observation_id)
                op_now = sim.body_position(obj["ref"])
                r_g = _call(
                    "skill_approach_and_grasp",
                    {"x": op_now[0], "y": op_now[1], "grasp_z": op_now[2], "observation_id": oid},
                )
                oid = r_g.get("observation_id", sim.observation_id)
                _call("robot_check", {"check": "grasp", "target_ref": task.target_ref})
                r_n2 = _call(
                    "skill_navigate_to",
                    {"target_x": zp[0], "target_y": zp[1], "stop_distance_m": drop_stop, "observation_id": oid},
                )
                oid = r_n2.get("observation_id", sim.observation_id)
                rel_z = zone_z + 0.06
                _call(
                    "skill_safe_transfer",
                    {"target_x": zp[0], "target_y": zp[1], "release_z": rel_z, "release": True, "observation_id": oid},
                )

        # Independent verifier (never skipped)
        v_args: dict[str, Any] = {"mode": task.verify_mode, "zone_ref": task.zone_ref}
        if task.target_ref:
            v_args["target_ref"] = task.target_ref
        ver = ctrl.call_tool("skill_verify_task", v_args, owner_id="bench_verifier")
        dur_s = round(time.perf_counter() - t0, 2)
        fail_rate = round((tool_failures / tool_calls) * 100.0, 2) if tool_calls else 0.0
        return EpisodeResult(
            arm=arm,
            mode="offline",
            suite=task.suite,
            task_id=task.task_id,
            robot_id=task.robot_id,
            scene_id=task.scene_id,
            seed=seed,
            noise_profile=noise_profile,
            model="deterministic-cerebellum",
            passed=bool(ver.get("passed")),
            duration_s=dur_s,
            tool_calls=tool_calls,
            tool_failures=tool_failures,
            tool_fail_rate_pct=fail_rate,
            protocol_errors=protocol_errors,
            collisions=collisions,
            drops=drops,
            sop_units=sop_units,
            input_tokens=0,
            output_tokens=0,
            cache_read_tokens=0,
            edge_margin_m=ver.get("edge_margin_m"),
            verify_reasons=list(ver.get("reasons") or []),
            fault_layers=fault_layers,
        )
    finally:
        sim._close_renderer()


BENCH_PERSONA_NAME = "EmbodiedBench 通用具身执行员"
BENCH_PERSONA_PROMPT = (
    "你是 EmbodiedBench 通用具身机器人执行员，通过 tedcub-memory MCP 工具直连真实 MuJoCo 物理仿真机器人。\n"
    "基础接口契约：\n"
    "1. 执行任何物理动作前，先调用 tedcub_robot_observe 获取最新 observation_id 与细胞膜传感状态。\n"
    "2. 物理执行统一调用 tedcub_robot_act(tool=..., args={..., observation_id})，严格携带最新 observation_id。\n"
    "3. 任务完成后必须调用 tedcub_robot_act(tool='skill_verify_task', args=...) 由独立物理裁判验收。\n"
    "4. 严禁虚报结果，如实根据物理返回收尾。"
)


def _find_direct_room_for_persona(node_url: str, persona_id: str) -> str | None:
    st, data = _http_json("GET", f"{node_url}/api/rooms", timeout=10.0)
    if st != 200 or not isinstance(data, dict):
        return None
    rooms = data.get("rooms") or []
    for r in rooms:
        if (
            isinstance(r, dict)
            and r.get("kind") == "direct"
            and r.get("primaryPersonaId") == persona_id
            and r.get("id")
        ):
            return str(r["id"])
    return None


def _ensure_bench_persona_and_room(node_url: str) -> tuple[str | None, str | None]:
    st, data = _http_json("GET", f"{node_url}/api/personas", timeout=10.0)
    personas = data.get("personas") if isinstance(data, dict) else (data if isinstance(data, list) else [])
    persona_id: str | None = None
    if st == 200 and isinstance(personas, list):
        for p in personas:
            if isinstance(p, dict) and p.get("name") == BENCH_PERSONA_NAME and p.get("id"):
                persona_id = str(p["id"])
                break
    if not persona_id:
        st_c, created = _http_json(
            "POST",
            f"{node_url}/api/personas",
            {
                "name": BENCH_PERSONA_NAME,
                "role": "中立黑盒基准评测执行员",
                "bio": "用于 Cold vs Warm SOP A/B 对照评测的纯净中立人设（不含预置避坑经验）",
                "avatar": "🧪",
                "accentColor": "#6366f1",
                "systemPrompt": BENCH_PERSONA_PROMPT,
                "inContacts": False,
            },
            timeout=10.0,
        )
        if st_c in (200, 201) and isinstance(created, dict):
            p = created.get("persona") or created
            if isinstance(p, dict) and p.get("id"):
                persona_id = str(p["id"])
    if not persona_id:
        return None, None
    room_id = _find_direct_room_for_persona(node_url, persona_id)
    return persona_id, room_id


def _run_live_episode(
    task: TaskSpec,
    *,
    arm: str,
    seed: int,
    noise_profile: str,
    node_url: str,
    sim_url: str,
    provider: str,
    model: str,
    turn_timeout: float,
    keep_rooms: bool,
    persona_id: str | None = None,
    bench_room_id: str | None = None,
) -> EpisodeResult:
    """Run one real LLM episode through RoboCub 8790 + MuJoCo 8792 with strict SOP isolation."""
    runtime_log_path = REPO_ROOT / "runs" / "runtime_logs.jsonl"
    traces_log_path = REPO_ROOT / "runs" / "tedcub-data" / "diagnostics" / "traces.jsonl"

    # 1. Switch & reset physical environment cleanly
    st, sw = _http_json(
        "POST",
        f"{sim_url}/api/env/switch",
        {
            "robot_id": task.robot_id,
            "scene_id": task.scene_id,
            "seed": seed,
            "noise_profile": noise_profile,
        },
        timeout=30.0,
    )
    if st != 200 or sw.get("ok") is False:
        return EpisodeResult(
            arm=arm,
            mode="live",
            suite=task.suite,
            task_id=task.task_id,
            robot_id=task.robot_id,
            scene_id=task.scene_id,
            seed=seed,
            noise_profile=noise_profile,
            model=model,
            passed=False,
            duration_s=0.0,
            tool_calls=0,
            tool_failures=0,
            tool_fail_rate_pct=0.0,
            protocol_errors=0,
            collisions=0,
            drops=0,
            sop_units=0,
            input_tokens=0,
            output_tokens=0,
            cache_read_tokens=0,
            error=f"env_switch_failed({st}): {sw}",
        )

    # 2. Use the dedicated neutral direct benchmark room (zero cross-room contamination)
    #    and call /clear-chat before every episode so each seed starts in a brand-new empty segment.
    room_id = bench_room_id
    temp_room_created = False
    if not room_id:
        room_name = f"[Bench-{arm.upper()}] {task.task_id}#s{seed}"
        st_r, created = _http_json(
            "POST",
            f"{node_url}/api/groups",
            {
                "name": room_name,
                "personaIds": [persona_id] if persona_id else [],
                "leadPersonaId": persona_id,
            },
            timeout=15.0,
        )
        room_id = (created.get("room") or {}).get("id") or created.get("id")
        temp_room_created = bool(room_id)
        if st_r not in (200, 201) or not room_id:
            return EpisodeResult(
                arm=arm,
                mode="live",
                suite=task.suite,
                task_id=task.task_id,
                robot_id=task.robot_id,
                scene_id=task.scene_id,
                seed=seed,
                noise_profile=noise_profile,
                model=model,
                passed=False,
                duration_s=0.0,
                tool_calls=0,
                tool_failures=0,
                tool_fail_rate_pct=0.0,
                protocol_errors=0,
                collisions=0,
                drops=0,
                sop_units=0,
                input_tokens=0,
                output_tokens=0,
                cache_read_tokens=0,
                error=f"create_room_failed({st_r}): {created}",
            )

    try:
        # Reset conversation history into a clean segment & pin benchmark model exclusively to this room
        if not temp_room_created:
            _http_json("POST", f"{node_url}/api/rooms/{room_id}/clear-chat", {}, timeout=10.0)
        patch_body: dict[str, Any] = {
            "archived": False,
            "preferredLlm": {"mode": provider, "model": model},
        }
        if persona_id:
            patch_body["primaryPersonaId"] = persona_id
        _http_json("PATCH", f"{node_url}/api/rooms/{room_id}", patch_body, timeout=15.0)

        # Snapshot log offsets before starting turn
        rt_offset = _count_lines(runtime_log_path)
        tr_offset = _count_lines(traces_log_path)
        t0 = time.perf_counter()

        turn_error: str | None = None
        try:
            st_m, msg_res = _http_json(
                "POST",
                f"{node_url}/api/rooms/{room_id}/messages",
                {
                    "text": task.prompt_zh,
                    "locale": "zh-CN",
                    **({"personaId": persona_id} if persona_id else {}),
                },
                timeout=turn_timeout,
            )
            if st_m != 200:
                turn_error = f"message_http_{st_m}: {str(msg_res)[:240]}"
            elif not (isinstance(msg_res, dict) and msg_res.get("assistantMessage")):
                turn_error = f"no_assistant_reply: {str(msg_res)[:240]}"
        except Exception as e:
            turn_error = f"turn_exception: {e}"
            # Ensure room turn is cleanly aborted on timeout
            try:
                _http_json("POST", f"{node_url}/api/rooms/{room_id}/abort", {}, timeout=5.0)
            except Exception:
                pass

        dur_s = round(time.perf_counter() - t0, 2)

        # 3. Independent physical verifier (sole source of truth; generous timeout in case aborted turn is draining a sim skill)
        v_args: dict[str, Any] = {"mode": task.verify_mode, "zone_ref": task.zone_ref}
        if task.target_ref:
            v_args["target_ref"] = task.target_ref
        try:
            _, ver_res = _http_json(
                "POST",
                f"{sim_url}/api/robot/tool",
                {"tool": "skill_verify_task", "args": v_args, "owner_id": "bench_verifier"},
                timeout=60.0,
            )
        except Exception as e:
            ver_res = {"ok": False, "passed": False, "error": f"verifier_http_error: {e}"}

        # Brief poll (up to 0.6s) to ensure traces.jsonl is flushed to disk
        tr_rows: list[dict[str, Any]] = []
        tr_stats: dict[str, Any] = {
            "trace_id": None,
            "sop_units": 0,
            "input_tokens": 0,
            "output_tokens": 0,
            "cache_read_tokens": 0,
        }
        for _ in range(6):
            tr_rows = _read_jsonl_since(traces_log_path, tr_offset)
            tr_stats = _extract_trace_metrics(tr_rows, room_id)
            if tr_stats["trace_id"]:
                break
            time.sleep(0.1)

        rt_rows = _read_jsonl_since(runtime_log_path, rt_offset)
        rt_stats = _analyze_runtime_logs(rt_rows)

        return EpisodeResult(
            arm=arm,
            mode="live",
            suite=task.suite,
            task_id=task.task_id,
            robot_id=task.robot_id,
            scene_id=task.scene_id,
            seed=seed,
            noise_profile=noise_profile,
            model=model,
            passed=bool(ver_res.get("passed")),
            duration_s=dur_s,
            tool_calls=rt_stats["tool_calls"],
            tool_failures=rt_stats["tool_failures"],
            tool_fail_rate_pct=rt_stats["tool_fail_rate_pct"],
            protocol_errors=rt_stats["protocol_errors"],
            collisions=rt_stats["collisions"],
            drops=rt_stats["drops"],
            sop_units=tr_stats["sop_units"],
            input_tokens=tr_stats["input_tokens"],
            output_tokens=tr_stats["output_tokens"],
            cache_read_tokens=tr_stats["cache_read_tokens"],
            edge_margin_m=ver_res.get("edge_margin_m"),
            verify_reasons=list(ver_res.get("reasons") or []),
            fault_layers=rt_stats["fault_layers"],
            trace_id=tr_stats["trace_id"],
            error=turn_error,
        )
    finally:
        if temp_room_created and not keep_rooms:
            try:
                _http_json("DELETE", f"{node_url}/api/rooms/{room_id}", timeout=10.0)
            except Exception:
                pass


def _avg(vals: list[float]) -> float:
    return round(sum(vals) / len(vals), 2) if vals else 0.0


def _pct_delta(cold_val: float, warm_val: float) -> str:
    if cold_val <= 0:
        return "N/A"
    diff = ((warm_val - cold_val) / cold_val) * 100.0
    sign = "+" if diff > 0 else ""
    return f"{sign}{diff:.1f}%"


def aggregate_arm(results: list[EpisodeResult], arm: str) -> dict[str, Any]:
    sub = [r for r in results if r.arm == arm]
    if not sub:
        return {}
    n = len(sub)
    passed = sum(1 for r in sub if r.passed)
    total_tools = sum(r.tool_calls for r in sub)
    total_fails = sum(r.tool_failures for r in sub)
    total_proto = sum(r.protocol_errors for r in sub)
    return {
        "episodes": n,
        "passed": passed,
        "pass_rate_pct": round((passed / n) * 100.0, 1),
        "avg_tool_calls": _avg([float(r.tool_calls) for r in sub]),
        "tool_fail_rate_pct": round((total_fails / total_tools) * 100.0, 2) if total_tools else 0.0,
        "protocol_errors": total_proto,
        "avg_collisions": _avg([float(r.collisions) for r in sub]),
        "avg_drops": _avg([float(r.drops) for r in sub]),
        "avg_duration_s": _avg([r.duration_s for r in sub]),
        "avg_input_tokens": round(_avg([float(r.input_tokens) for r in sub])),
        "avg_cache_read_tokens": round(_avg([float(r.cache_read_tokens) for r in sub])),
        "avg_sop_units": _avg([float(r.sop_units) for r in sub]),
    }


def render_markdown_report(
    *,
    suite: str,
    mode: str,
    model: str,
    noise_profile: str,
    seeds: list[int],
    results: list[EpisodeResult],
    ts_str: str,
) -> str:
    cold = aggregate_arm(results, "cold")
    warm = aggregate_arm(results, "warm")

    lines = [
        f"# RoboCub SOP A/B Benchmark Report — `{suite}`",
        "",
        f"- **Generated**: `{ts_str}`",
        f"- **Mode**: `{mode}` | **Model**: `{model}` | **Noise**: `{noise_profile}` | **Seeds**: `{seeds}`",
        f"- **Total Episodes**: `{len(results)}`",
        "",
        "## 1. Cold (No-SOP) vs Warm (SOP + Trails) Summary",
        "",
        "| Metric | Cold (No-SOP) | Warm (SOP + Trails) | Warm vs Cold Delta | M1/M2 Target |",
        "| --- | ---: | ---: | ---: | --- |",
    ]

    def _fmt(d: dict[str, Any], k: str, suffix: str = "") -> str:
        if not d:
            return "—"
        return f"{d.get(k, 0)}{suffix}"

    rows_meta = [
        ("Strict Pass Rate", "pass_rate_pct", "%", "≥ 90% (M1) / ≥ 80% (M2)"),
        ("Avg Tool Calls / Steps", "avg_tool_calls", "", "≤ 10 steps (Warm -30%+)"),
        ("Tool Failure Rate", "tool_fail_rate_pct", "%", "≤ 5%"),
        ("Protocol Errors (`control_software`)", "protocol_errors", "", "0"),
        ("Avg Collisions / Blocked", "avg_collisions", "", "Warm -60%+"),
        ("Avg Payload Drops", "avg_drops", "", "0"),
        ("Avg Duration (s)", "avg_duration_s", "s", "≤ 45s"),
        ("Avg Input Tokens", "avg_input_tokens", "", "≤ 25,000 (Warm -25%+)"),
        ("Avg Cache Read Tokens", "avg_cache_read_tokens", "", "Higher = better KV reuse"),
        ("Avg Activated SOP Units", "avg_sop_units", "", "Cold=0, Warm≥2"),
    ]
    for label, key, suf, target in rows_meta:
        c_str = _fmt(cold, key, suf)
        w_str = _fmt(warm, key, suf)
        delta = _pct_delta(float(cold.get(key, 0)), float(warm.get(key, 0))) if (cold and warm) else "—"
        lines.append(f"| {label} | {c_str} | {w_str} | {delta} | {target} |")

    if warm:
        lines.extend(
            [
                "",
                "## 2. M1 / M2 Automated Gate Checklist (Warm Arm)",
                "",
                f"- [{'x' if warm['protocol_errors'] == 0 else ' '}] Zero protocol/schema errors (`control_software = {warm['protocol_errors']}`)",
                f"- [{'x' if warm['tool_fail_rate_pct'] <= 5.0 else ' '}] Tool failure rate ≤ 5% (`{warm['tool_fail_rate_pct']}%`)",
                f"- [{'x' if warm['avg_tool_calls'] <= 10.0 else ' '}] Avg steps ≤ 10 (`{warm['avg_tool_calls']}`)",
                f"- [{'x' if warm['pass_rate_pct'] >= (80.0 if suite == 'home_bedroom' else 90.0) else ' '}] Strict verifier pass rate meets threshold (`{warm['pass_rate_pct']}%`)",
            ]
        )

    lines.extend(
        [
            "",
            "## 3. Per-Episode Details",
            "",
            "| Arm | Task | Robot @ Scene | Seed | Noise | Pass | Steps | Fail% | ProtoErr | Collisions | Drops | Dur(s) | InTok | SOP | EdgeMargin | Reasons / Error |",
            "| --- | --- | --- | ---: | --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
        ]
    )
    for r in results:
        mark = "PASS" if r.passed else "FAIL"
        margin = f"{r.edge_margin_m:.4f}m" if isinstance(r.edge_margin_m, (int, float)) else "—"
        note = r.error or ("; ".join(r.verify_reasons[:2]) if r.verify_reasons else "ok")
        note = note.replace("|", "/").replace("\n", " ")[:120]
        lines.append(
            f"| {r.arm} | `{r.task_id}` | `{r.robot_id}@{r.scene_id}` | {r.seed} | `{r.noise_profile}` | **{mark}** | "
            f"{r.tool_calls} | {r.tool_fail_rate_pct}% | {r.protocol_errors} | {r.collisions} | {r.drops} | "
            f"{r.duration_s} | {r.input_tokens} | {r.sop_units} | {margin} | {note} |"
        )
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="RoboCub Cold vs Warm SOP A/B Benchmark Runner")
    parser.add_argument(
        "--suite",
        default="lab_room",
        choices=["workbench", "lab_room", "m1", "home_bedroom", "rough_terrain", "all"],
        help="Benchmark task suite to execute ('m1' runs lab_room + workbench).",
    )
    parser.add_argument(
        "--mode",
        default="live",
        choices=["live", "offline"],
        help="'live' drives 8790 LLM + 8792 MuJoCo; 'offline' runs zero-LLM deterministic ablation.",
    )
    parser.add_argument(
        "--arms",
        default="both",
        choices=["both", "cold", "warm"],
        help="Which experimental arms to run (default: both).",
    )
    parser.add_argument(
        "--seeds",
        default="",
        help="Comma-separated scene seeds (default: 0,1,2 for standard suites; 0,1,2,3,4 for home_bedroom).",
    )
    parser.add_argument(
        "--noise",
        default="",
        choices=["", "clean", "noisy_home", "rough_outdoor"],
        help="Override noise profile (default uses each suite's recommended noise profile).",
    )
    parser.add_argument("--provider", default="gemini-cli", help="LLM provider mode for live runs.")
    parser.add_argument("--model", default="gemini-4-hydrogen-low", help="LLM model pinned to benchmark rooms.")
    parser.add_argument("--turn-timeout", type=float, default=240.0, help="Per-episode HTTP timeout (seconds).")
    parser.add_argument("--node-url", default="http://127.0.0.1:8790", help="RoboCub Node engine URL.")
    parser.add_argument("--sim-url", default="http://127.0.0.1:8792", help="MuJoCo simulation engine URL.")
    parser.add_argument("--keep-rooms", action="store_true", help="Do not delete temporary benchmark rooms.")
    parser.add_argument(
        "--output-dir",
        default=str(REPO_ROOT / "runs" / "benchmarks"),
        help="Directory to write Markdown and JSON benchmark reports.",
    )
    args = parser.parse_args()

    if args.suite == "all":
        tasks = [t for ts in SUITES.values() for t in ts]
    elif args.suite == "m1":
        tasks = list(SUITES["lab_room"]) + list(SUITES["workbench"])
    else:
        tasks = list(SUITES[args.suite])
    if args.seeds.strip():
        seeds = [int(x.strip()) for x in args.seeds.split(",") if x.strip()]
    else:
        seeds = [0, 1, 2, 3, 4] if args.suite in ("home_bedroom", "m1") else [0, 1]

    arms = ["cold", "warm"] if args.arms == "both" else [args.arms]
    results: list[EpisodeResult] = []

    orig_sop_hub_dir: str | None = None
    sop_hub_saved = False
    repo_sop_dir = str((REPO_ROOT / "sop").resolve())
    local_trails_path = REPO_ROOT / "runs" / "tedcub-data" / "trails.log"
    orig_local_trails: str | None = None
    trails_saved = False
    bench_persona_id: str | None = None
    bench_room_id: str | None = None

    try:
        if args.mode == "live":
            # Verify both engines are reachable before touching context-config
            st_n, hn = _http_json("GET", f"{args.node_url}/api/health", timeout=5.0)
            st_s, hs = _http_json("GET", f"{args.sim_url}/api/health", timeout=5.0)
            if st_n != 200 or not hn.get("ok") or st_s != 200 or not hs.get("ok"):
                print(f"ERROR: Engines unhealthy (node={st_n}, sim={st_s})", file=sys.stderr)
                return 2
            _, cfg = _http_json("GET", f"{args.node_url}/api/config/context", timeout=5.0)
            orig_sop_hub_dir = (cfg.get("context") or {}).get("sopHubDir")
            sop_hub_saved = True
            if local_trails_path.exists():
                orig_local_trails = local_trails_path.read_text(encoding="utf-8")
                trails_saved = True
            bench_persona_id, bench_room_id = _ensure_bench_persona_and_room(args.node_url)

        for arm in arms:
            if args.mode == "live":
                target_hub = None if arm == "cold" else (orig_sop_hub_dir or repo_sop_dir)
                if trails_saved:
                    if arm == "cold":
                        local_trails_path.write_text(
                            "# Temporarily cleared for Cold (No-SOP/No-Trails) benchmark arm\n",
                            encoding="utf-8",
                        )
                    elif orig_local_trails is not None:
                        local_trails_path.write_text(orig_local_trails, encoding="utf-8")
                _http_json(
                    "POST",
                    f"{args.node_url}/api/config/context",
                    {"sopHubDir": target_hub},
                    timeout=10.0,
                )
                print(
                    f"\n=== Arm: {arm.upper()} (sopHubDir={target_hub}, room={bench_room_id}) ===",
                    flush=True,
                )
            else:
                print(f"\n=== Offline Arm: {arm.upper()} ===", flush=True)

            for task in tasks:
                noise = args.noise or task.default_noise
                for seed in seeds:
                    print(
                        f"  -> [{arm}] {task.task_id} ({task.robot_id}@{task.scene_id}, seed={seed}, noise={noise}) ...",
                        flush=True,
                    )
                    if args.mode == "offline":
                        ep = _run_offline_episode(task, arm=arm, seed=seed, noise_profile=noise)
                    else:
                        ep = _run_live_episode(
                            task,
                            arm=arm,
                            seed=seed,
                            noise_profile=noise,
                            node_url=args.node_url,
                            sim_url=args.sim_url,
                            provider=args.provider,
                            model=args.model,
                            turn_timeout=args.turn_timeout,
                            keep_rooms=args.keep_rooms,
                            persona_id=bench_persona_id,
                            bench_room_id=bench_room_id,
                        )
                    results.append(ep)
                    print(
                        f"     {'PASS' if ep.passed else 'FAIL'} | steps={ep.tool_calls} fail={ep.tool_fail_rate_pct}% "
                        f"coll={ep.collisions} drop={ep.drops} dur={ep.duration_s}s tok={ep.input_tokens} cache={ep.cache_read_tokens} sop={ep.sop_units}",
                        flush=True,
                    )
    finally:
        if trails_saved and orig_local_trails is not None:
            try:
                local_trails_path.write_text(orig_local_trails, encoding="utf-8")
            except Exception as e:
                print(f"WARNING: failed to restore local trails.log: {e}", file=sys.stderr)
        if sop_hub_saved:
            try:
                _http_json(
                    "POST",
                    f"{args.node_url}/api/config/context",
                    {"sopHubDir": orig_sop_hub_dir},
                    timeout=10.0,
                )
                print(f"\nRestored sopHubDir={orig_sop_hub_dir}", flush=True)
            except Exception as e:
                print(f"WARNING: failed to restore sopHubDir={orig_sop_hub_dir}: {e}", file=sys.stderr)

    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    ts_now = datetime.now()
    ts_file = ts_now.strftime("%Y%m%d_%H%M%S")
    ts_human = ts_now.strftime("%Y-%m-%d %H:%M:%S")
    noise_label = args.noise or (tasks[0].default_noise if len(tasks) == 1 else "suite-default")
    model_label = "deterministic-cerebellum" if args.mode == "offline" else f"{args.provider}/{args.model}"

    md_text = render_markdown_report(
        suite=args.suite,
        mode=args.mode,
        model=model_label,
        noise_profile=noise_label,
        seeds=seeds,
        results=results,
        ts_str=ts_human,
    )
    suffix = "_offline" if args.mode == "offline" else ""
    md_path = out_dir / f"sop_ab_{args.suite}{suffix}.md"
    json_path = out_dir / f"sop_ab_{args.suite}{suffix}_{ts_file}.json"
    md_path.write_text(md_text, encoding="utf-8")
    json_path.write_text(
        json.dumps(
            {
                "generated_at": ts_human,
                "suite": args.suite,
                "mode": args.mode,
                "model": model_label,
                "noise_profile": noise_label,
                "seeds": seeds,
                "summary": {
                    "cold": aggregate_arm(results, "cold"),
                    "warm": aggregate_arm(results, "warm"),
                },
                "episodes": [asdict(r) for r in results],
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"\nReport written:\n  - {md_path}\n  - {json_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
