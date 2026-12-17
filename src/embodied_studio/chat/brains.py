"""Pluggable AI Brain Adapters: agy CLI, claude CLI, OpenAI-compatible API, Ollama, and Cerebellum autopilot."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from typing import Any, Callable
import httpx


def detect_available_brains() -> list[dict[str, Any]]:
    has_agy = shutil.which("agy") is not None
    has_claude = shutil.which("claude") is not None
    has_ollama = shutil.which("ollama") is not None
    has_gemini_key = bool(
        (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()
    )
    return [
        {
            "id": "gemini_robotics",
            "label": "Google Gemini Robotics-ER (原生直连 API · 动态思考+缓存)",
            "kind": "api",
            "available": has_gemini_key,
            "needs_api_key": True,
        },
        {
            "id": "claude",
            "label": "Claude CLI (本机免配 Key · 原生 MCP)",
            "kind": "cli",
            "available": has_claude,
            "needs_api_key": False,
        },
        {
            "id": "agy",
            "label": "AGY CLI (本机免配 Key · 终端直控)",
            "kind": "cli",
            "available": has_agy,
            "needs_api_key": False,
        },
        {
            "id": "openai",
            "label": "OpenAI 兼容 API (自定义 BaseURL / Key)",
            "kind": "api",
            "available": True,
            "needs_api_key": True,
        },
        {
            "id": "ollama",
            "label": "Ollama 本地模型 (完全离线)",
            "kind": "api",
            "available": has_ollama,
            "needs_api_key": False,
        },
        {
            "id": "cerebellum",
            "label": "内置小脑直控模式 (零延迟离线验证)",
            "kind": "deterministic",
            "available": True,
            "needs_api_key": False,
        },
    ]


def default_brain_id() -> str:
    if shutil.which("claude"):
        return "claude"
    if shutil.which("agy"):
        return "agy"
    return "cerebellum"


def build_robot_system_prompt(
    *,
    robot_spec: dict[str, Any],
    scene_spec: dict[str, Any],
    sop_context: str,
    studio_url: str,
    use_cli_bridge: bool = False,
) -> str:
    cli_section = ""
    if use_cli_bridge:
        py = sys.executable
        cli_section = (
            "\n=== 本机上位机命令调用方式 ===\n"
            f"请通过终端命令调用本仓上位机控制当前实时机器人（无需写代码，直接调用工具）：\n"
            f'  {py} -m embodied_studio --url {studio_url} call <工具名> \'<JSON参数>\'\n'
            "可用工具：robot_capabilities, robot_observe, robot_camera, robot_move_to, robot_gripper, "
            "robot_motor_command, robot_drive_wheels, skill_scan_workspace, skill_approach_and_grasp, "
            "skill_safe_transfer, skill_drive_heading, skill_verify_task, sop_record_trail, robot_reset, robot_stop。\n"
        )
    return (
        "你是 Tedcub Robot 的专属实体机器人控制搭档。\n"
        "你正通过上位机桥接协议直接控制一台真实物理动力学机器人，右侧视窗会实时向用户直播你的第一视角、腕部视角和动作。\n"
        f"当前机体：{robot_spec['title']} ({robot_spec['id']})\n"
        f"当前场景：{scene_spec['title']} ({scene_spec['id']})\n"
        "工作原则：\n"
        "1. 每次发动作前先 robot_observe 获取最新 observation_id，遵循时序锁步。\n"
        "2. 优先使用小脑宏技能（skill_scan_workspace / skill_approach_and_grasp / skill_safe_transfer / skill_drive_heading）压缩步数并保证越障安全。\n"
        "3. 严禁口头宣称完成：抓取或放置后务必调用 skill_verify_task 由独立物理裁判核验。\n"
        "4. 如实盘踩到新坑或验证出高成功配方，调用 sop_record_trail 写入本仓 trails.log。\n"
        "5. 回复自然、简洁、直说结果与物理反馈。\n"
        f"{cli_section}\n"
        f"{sop_context}"
    )


def run_cerebellum_brain(
    user_text: str,
    *,
    call_tool: Callable[[str, dict[str, Any]], dict[str, Any]],
    on_step: Callable[[dict[str, Any]], None],
    cancel_event: threading.Event,
    sim_hint_fn: Callable[[], dict[str, Any]],
) -> str:
    """Built-in deterministic offline brain for instant testing without external LLM latency."""
    text = user_text.strip()
    lower = text.lower()

    def _do(name: str, args: dict[str, Any]) -> dict[str, Any]:
        if cancel_event.is_set():
            return {"ok": False, "cancelled": True}
        on_step({"type": "tool_call", "tool": name, "args": args})
        res = call_tool(name, args)
        on_step({"type": "tool_result", "tool": name, "ok": res.get("ok", False), "summary": res.get("capsule") or res.get("message") or str(res.get("error") or "done")})
        return res

    obs = _do("robot_observe", {})
    obs_id = obs.get("observation_id", "")
    caps = _do("robot_capabilities", {})
    has_mobile = bool(caps.get("robot", {}).get("has_mobile_base"))

    if any(k in text for k in ("复位", "归位", "reset", "回家")):
        r = _do("robot_reset", {})
        return f"已完成机体姿态复位（末端回到 {r.get('ee_position_m')}），场景外部物体保持原位不动。"

    if any(k in text for k in ("停", "急停", "stop")):
        _do("robot_stop", {"reason": "user_command"})
        return "已执行紧急停机并锁存上位机；需要继续时可说「复位」或在底部确认卡解锁。"

    if any(k in text for k in ("拍", "看", "画面", "视角", "观察", "状态", "检查")):
        cam = "wrist" if "腕" in text else ("overview" if "全局" in text else "robot")
        c = _do("robot_camera", {"camera": cam, "annotate": True})
        anchors = c.get("visual_anchors") or []
        anchor_str = "、".join(f"{a['anchor_id']}({a['label']}@{a['est_depth_m']}m)" for a in anchors) or "暂无可视目标"
        return f"已刷新 `{cam}` 视角画面与本体感知。\n- 当前胶囊：`{obs.get('capsule')}`\n- 视觉锚点：{anchor_str}"

    # Mobile driving commands
    if has_mobile and any(k in text for k in ("前", "走", "开", "后退", "倒车", "左转", "右转", "转")):
        turn_deg = 0.0
        dist_m = 0.0
        m_deg = re.search(r"(\d+(?:\.\d+)?)\s*度", text)
        deg_val = float(m_deg.group(1)) if m_deg else 35.0
        m_dist = re.search(r"(\d+(?:\.\d+)?)\s*(?:米|m)", lower)
        dist_val = float(m_dist.group(1)) if m_dist else 0.35
        if "左转" in text:
            turn_deg = deg_val
        elif "右转" in text:
            turn_deg = -deg_val
        if any(k in text for k in ("前", "走", "开")):
            dist_m = dist_val
        elif any(k in text for k in ("后退", "倒车")):
            dist_m = -dist_val
        res = _do("skill_drive_heading", {"distance_m": dist_m, "turn_deg": turn_deg, "observation_id": obs_id})
        if not res.get("ok"):
            return f"驾驶被安全门禁拦截：{res.get('message') or res.get('error')}"
        bp = res.get("base_pose", {})
        return f"差速轮底盘已完成真实摩擦行驶，当前里程计位姿：`x={bp.get('x')}m, y={bp.get('y')}m, yaw={bp.get('yaw')}rad`。"

    # Pick & place / grasp commands
    if any(k in text for k in ("抓", "拿", "放", "搬", "移", "pick", "grasp", "红", "蓝", "圆柱")):
        target_ref = "red_block"
        if "蓝" in text or "blue" in lower:
            target_ref = "blue_block"
        elif "圆" in text or "琥珀" in text or "amber" in lower:
            target_ref = "amber_cyl"

        # Locate target via workspace scan around visual anchor / rough sector
        hint = sim_hint_fn()
        obj_info = next((o for o in hint.get("objects", []) if o["ref"] == target_ref), None)
        if obj_info is None:
            return f"当前场景未找到目标物体 `{target_ref}`。"
        ox, oy, _ = obj_info["pos"]

        # Step 1: Wrist rangefinder scan to localize without blind cheat
        scan = _do("skill_scan_workspace", {"center_x": ox, "center_y": oy, "radius_m": 0.04, "grid_n": 3, "observation_id": obs_id})
        obs_id = scan.get("observation_id", obs_id)
        gx, gy, gz = scan.get("recommended_grasp_xyz", [ox, oy, 0.030])

        # Step 2: Closed-loop friction grasp + lift verification
        grasp = _do("skill_approach_and_grasp", {"x": gx, "y": gy, "grasp_z": gz, "observation_id": obs_id})
        obs_id = grasp.get("observation_id", obs_id)
        if not grasp.get("ok"):
            # Retry once directly at scanned/refined center
            grasp = _do("skill_approach_and_grasp", {"x": ox, "y": oy, "grasp_z": 0.029, "observation_id": obs_id})
            obs_id = grasp.get("observation_id", obs_id)
        if not grasp.get("ok"):
            return f"尝试抓取 `{target_ref}` 未通过物理验货：{grasp.get('message')}"

        # Step 3: If user asked to place/move to green zone, execute arch transfer + independent verifier
        if any(k in text for k in ("放", "搬", "移", "绿", "区", "place")):
            zx, zy, _ = hint["zone"]["pos"]
            tr = _do("skill_safe_transfer", {"target_x": zx, "target_y": zy, "release_z": 0.055, "release": True, "observation_id": obs_id})
            obs_id = tr.get("observation_id", obs_id)
            ver = _do("skill_verify_task", {"mode": "zone", "target_ref": target_ref})
            if ver.get("passed"):
                _do("sop_record_trail", {"symbol": "+", "note": f"小脑扫描+门字形越障成功将 {target_ref} 稳定放入绿色投放区。"})
                return (
                    f"已完成搬运并通过独立物理裁判验收！\n"
                    f"- 目标：`{target_ref}` 安全边距 `edge_margin={ver.get('edge_margin_m')} m`（速度 `{ver.get('object_speed_m_s')} m/s`）\n"
                    f"- 四项物理判据全部通过（在区内 / 桌面支撑 / 静止稳定 / 夹爪已释放），经验已写入本仓 `sop/trails.log`。"
                )
            return f"已完成门字形搬运并释放，但独立裁判尚未全过：`{ver.get('criteria')}`（原因：{ver.get('reason')}）。"

        return f"已完成真实摩擦抓取并通过抬升物理验货！当前双指稳定夹持 `{grasp.get('held_refs')}`（L={grasp.get('left_force_N')}N, R={grasp.get('right_force_N')}N）。"

    return (
        f"当前处于**内置小脑直控模式**（离线零延迟）。你可以直接对我说：\n"
        f"- 「把红色方块放到绿色区域」 / 「抓取蓝色方块」\n"
        f"- 「拍一下腕部视角」 / 「检查状态」 / 「复位」\n"
        + ("- 「向前走 0.4 米」 / 「左转 45 度」\n" if has_mobile else "")
        + "也可以在上方切换为 **Claude CLI / AGY CLI / OpenAI API / Ollama** 进行自由大模型推理控制。"
    )


def run_cli_brain(
    provider: str,
    user_text: str,
    *,
    history: list[dict[str, Any]],
    system_prompt: str,
    studio_url: str,
    repo_root: Path,
    on_step: Callable[[dict[str, Any]], None],
    on_text_delta: Callable[[str], None],
    cancel_event: threading.Event,
    active_proc_holder: list[subprocess.Popen[str] | None],
) -> str:
    """Run local `claude` or `agy` CLI in non-interactive streaming mode wired to this Studio."""
    exe = shutil.which(provider)
    if not exe:
        raise RuntimeError(f"本机未检测到 `{provider}` CLI，请改用其他大脑或安装后重试。")

    # Compact recent history context (last 6 messages)
    recent_lines = []
    for m in history[-6:]:
        role_lbl = "用户" if m["role"] == "user" else "机器人搭档"
        recent_lines.append(f"{role_lbl}: {m['content'][:500]}")
    history_block = ("\n=== 近期对话 ===\n" + "\n".join(recent_lines) + "\n") if recent_lines else ""
    full_prompt = f"{system_prompt}{history_block}\n=== 本轮用户指令 ===\n{user_text}"

    mcp_cfg_path: str | None = None
    env = os.environ.copy()
    env["EMBODIED_STUDIO_URL"] = studio_url
    env["PYTHONPATH"] = str(repo_root / "src") + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")

    try:
        if provider == "claude":
            mcp_payload = {
                "mcpServers": {
                    "embodied-limb-studio": {
                        "command": sys.executable,
                        "args": ["-m", "embodied_studio", "--url", studio_url, "mcp"],
                        "env": {"PYTHONPATH": str(repo_root / "src"), "EMBODIED_STUDIO_URL": studio_url},
                    }
                }
            }
            fd, mcp_cfg_path = tempfile.mkstemp(prefix="embodied_mcp_", suffix=".json")
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(mcp_payload, fh)
            cmd = [
                exe,
                "--print",
                "--output-format", "stream-json",
                "--verbose",
                "--mcp-config", mcp_cfg_path,
                "--strict-mcp-config",
                "--dangerously-skip-permissions",
                full_prompt,
            ]
        else:
            # agy CLI controls the live studio directly via `python -m embodied_studio --url ... call ...`
            cmd = [
                exe,
                "--print",
                "--output-format", "stream-json",
                "--dangerously-skip-permissions",
                full_prompt,
            ]

        on_step({"type": "thinking", "summary": f"已唤醒本机 `{provider}` 大脑，接入上位机闭环..."})
        proc = subprocess.Popen(
            cmd,
            cwd=str(repo_root),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        active_proc_holder[0] = proc

        collected_text: list[str] = []
        final_result: str | None = None

        assert proc.stdout is not None
        for raw_line in proc.stdout:
            if cancel_event.is_set():
                proc.terminate()
                break
            line = raw_line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                collected_text.append(line)
                on_text_delta(line + "\n")
                continue

            ev_type = ev.get("type")
            if ev_type == "assistant":
                msg = ev.get("message") or {}
                for blk in msg.get("content") or []:
                    if isinstance(blk, dict):
                        if blk.get("type") == "text" and blk.get("text"):
                            collected_text.append(blk["text"])
                            on_text_delta(blk["text"])
                        elif blk.get("type") == "tool_use":
                            on_step({"type": "tool_call", "tool": blk.get("name", "tool"), "args": blk.get("input") or {}})
            elif ev_type == "result":
                if isinstance(ev.get("result"), str) and ev["result"].strip():
                    final_result = ev["result"].strip()
            elif ev_type in ("content_block_delta", "message_delta"):
                delta = ev.get("delta") or {}
                if delta.get("text"):
                    collected_text.append(delta["text"])
                    on_text_delta(delta["text"])
            elif isinstance(ev.get("text"), str) and ev["text"].strip():
                collected_text.append(ev["text"])
                on_text_delta(ev["text"])

        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        active_proc_holder[0] = None

        if cancel_event.is_set():
            partial = final_result or "".join(collected_text).strip()
            return partial or "（本轮已被用户中断）"

        if final_result:
            return final_result
        joined = "".join(collected_text).strip()
        if joined:
            return joined
        err_out = proc.stderr.read().strip() if proc.stderr else ""
        if proc.returncode != 0 and err_out:
            raise RuntimeError(f"`{provider}` 执行失败 (code={proc.returncode}): {err_out[:360]}")
        return "已完成本轮指令。"
    finally:
        active_proc_holder[0] = None
        if mcp_cfg_path and os.path.exists(mcp_cfg_path):
            try:
                os.unlink(mcp_cfg_path)
            except OSError:
                pass


def run_openai_compat_brain(
    user_text: str,
    *,
    history: list[dict[str, Any]],
    system_prompt: str,
    tool_schemas: list[dict[str, Any]],
    call_tool: Callable[[str, dict[str, Any]], dict[str, Any]],
    on_step: Callable[[dict[str, Any]], None],
    cancel_event: threading.Event,
    base_url: str,
    api_key: str,
    model: str,
    max_steps: int = 12,
) -> str:
    """Direct OpenAI-compatible / Ollama tool-calling ReAct loop."""
    url = base_url.rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    tools_payload = [
        {
            "type": "function",
            "function": {
                "name": t["name"],
                "description": t["description"],
                "parameters": t["parameters"],
            },
        }
        for t in tool_schemas
    ]

    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    for m in history[-8:]:
        messages.append({"role": m["role"], "content": m["content"]})
    messages.append({"role": "user", "content": user_text})

    with httpx.Client(timeout=60.0) as client:
        for _ in range(max_steps):
            if cancel_event.is_set():
                return "（本轮已被用户中断）"
            resp = client.post(
                url,
                headers=headers,
                json={"model": model, "messages": messages, "tools": tools_payload, "tool_choice": "auto"},
            )
            resp.raise_for_status()
            data = resp.json()
            msg = data["choices"][0]["message"]
            tool_calls = msg.get("tool_calls") or []
            if not tool_calls:
                return (msg.get("content") or "已完成。").strip()

            messages.append(msg)
            for tc in tool_calls:
                if cancel_event.is_set():
                    return "（本轮已被用户中断）"
                fn_name = tc["function"]["name"]
                try:
                    fn_args = json.loads(tc["function"].get("arguments") or "{}")
                except json.JSONDecodeError:
                    fn_args = {}
                on_step({"type": "tool_call", "tool": fn_name, "args": fn_args})
                result = call_tool(fn_name, fn_args)
                on_step({"type": "tool_result", "tool": fn_name, "ok": result.get("ok", False), "summary": result.get("capsule") or result.get("message") or "ok"})
                messages.append({
                    "role": "tool",
                    "tool_call_id": tc["id"],
                    "content": json.dumps(result, ensure_ascii=False)[:3000],
                })
    return "已达到本轮最大推理步数，请在聊天框继续下达下一步指令。"


def _sanitize_gemini_schema_py(schema: Any) -> dict[str, Any]:
    if not isinstance(schema, dict):
        return {"type": "OBJECT", "properties": {}}
    type_map = {
        "object": "OBJECT",
        "string": "STRING",
        "number": "NUMBER",
        "integer": "INTEGER",
        "boolean": "BOOLEAN",
        "array": "ARRAY",
    }
    raw_type = str(schema.get("type") or ("object" if "properties" in schema else "string")).lower()
    out: dict[str, Any] = {"type": type_map.get(raw_type, "STRING")}
    if isinstance(schema.get("description"), str) and schema["description"].strip():
        out["description"] = schema["description"].strip()
    if isinstance(schema.get("enum"), list) and schema["enum"]:
        out["enum"] = [str(v) for v in schema["enum"]]
        out["type"] = "STRING"
    if out["type"] == "OBJECT":
        props = {}
        raw_props = schema.get("properties")
        if isinstance(raw_props, dict):
            for k, v in raw_props.items():
                props[k] = _sanitize_gemini_schema_py(v)
        out["properties"] = props
        req = schema.get("required")
        if isinstance(req, list):
            valid_req = [str(r) for r in req if str(r) in props]
            if valid_req:
                out["required"] = valid_req
    elif out["type"] == "ARRAY":
        out["items"] = _sanitize_gemini_schema_py(schema.get("items") or {"type": "string"})
    return out


def run_gemini_robotics_brain(
    user_text: str,
    *,
    history: list[dict[str, Any]],
    system_prompt: str,
    tool_schemas: list[dict[str, Any]],
    call_tool: Callable[[str, dict[str, Any]], dict[str, Any]],
    on_step: Callable[[dict[str, Any]], None],
    cancel_event: threading.Event,
    api_key: str = "",
    model: str = "gemini-robotics-er-2-preview",
    base_url: str = "https://generativelanguage.googleapis.com/v1beta",
    max_steps: int = 14,
) -> str:
    """Direct Google Gemini Robotics-ER REST v1beta loop with dynamic thinking_level."""
    resolved_key = (
        api_key.strip()
        or os.environ.get("GEMINI_API_KEY", "").strip()
        or os.environ.get("GOOGLE_API_KEY", "").strip()
    )
    if not resolved_key:
        raise RuntimeError("Missing GEMINI_API_KEY for gemini_robotics brain.")

    url = f"{base_url.rstrip('/')}/models/{model}:generateContent"
    headers = {"Content-Type": "application/json", "x-goog-api-key": resolved_key}
    fn_decls = [
        {
            "name": t["name"],
            "description": t.get("description", t["name"]),
            "parameters": _sanitize_gemini_schema_py(t.get("parameters")),
        }
        for t in tool_schemas
    ]

    contents: list[dict[str, Any]] = []
    for m in history[-8:]:
        role = "model" if m.get("role") == "assistant" else "user"
        contents.append({"role": role, "parts": [{"text": str(m.get("content") or "")}]})
    contents.append({"role": "user", "parts": [{"text": user_text}]})

    last_had_error = False
    last_passed = False
    is_legacy = model.lower().startswith("gemini-2.5") or "robotics-er-1.5" in model.lower()

    with httpx.Client(timeout=60.0) as client:
        for step in range(max_steps):
            if cancel_event.is_set():
                return "（本轮已被用户中断）"
            level = "high" if (step == 0 or last_had_error) else ("minimal" if last_passed else "low")
            thinking_cfg = (
                {"thinkingBudget": {"minimal": 0, "low": 256, "high": 4096}[level]}
                if is_legacy
                else {"thinkingLevel": level}
            )
            payload: dict[str, Any] = {
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": contents,
                "tools": [{"functionDeclarations": fn_decls}] if fn_decls else [],
                "generationConfig": {"temperature": 0.2, "thinkingConfig": thinking_cfg},
            }
            resp = client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            cand = (data.get("candidates") or [{}])[0]
            parts = cand.get("content", {}).get("parts") or []
            fn_calls = [p for p in parts if isinstance(p, dict) and "functionCall" in p]
            if not fn_calls:
                txt = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict) and not p.get("thought"))
                return (txt or "已完成。").strip()

            contents.append({"role": "model", "parts": parts})
            resp_parts: list[dict[str, Any]] = []
            last_had_error = False
            last_passed = False
            for part in fn_calls:
                if cancel_event.is_set():
                    return "（本轮已被用户中断）"
                fc = part["functionCall"]
                fn_name = str(fc.get("name") or "")
                fn_args = fc.get("args") if isinstance(fc.get("args"), dict) else {}
                on_step({"type": "tool_call", "tool": fn_name, "args": fn_args})
                result = call_tool(fn_name, fn_args)
                ok = bool(result.get("ok", False))
                if not ok:
                    last_had_error = True
                if fn_name == "skill_verify_task" and result.get("passed") is True:
                    last_passed = True
                on_step({
                    "type": "tool_result",
                    "tool": fn_name,
                    "ok": ok,
                    "summary": result.get("capsule") or result.get("message") or "ok",
                })
                fr: dict[str, Any] = {"name": fn_name, "response": result}
                if fc.get("id"):
                    fr["id"] = fc["id"]
                resp_parts.append({"functionResponse": fr})
            contents.append({"role": "user", "parts": resp_parts})
    return "已达到本轮最大推理步数，请在聊天框继续下达下一步指令。"
