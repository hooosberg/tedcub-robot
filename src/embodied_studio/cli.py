"""CLI entry point for Tedcub Robot (`serve`, `mcp`, `call`, `status`)."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import urllib.request

from .bridge.mcp_server import run_mcp_stdio
from .server import run_studio_server


def _default_repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tedcub-robot", description="Tedcub Robot CLI")
    parser.add_argument("--url", default=os.environ.get("EMBODIED_STUDIO_URL", "http://127.0.0.1:8790"), help="Running Studio HTTP base URL")
    parser.add_argument("--repo", default=str(_default_repo_root()), help="Studio repository root")

    sub = parser.add_subparsers(dest="command", required=True)

    p_serve = sub.add_parser("serve", help="启动一体化机器人控制聊天台（主线程 MuJoCo + 本地网页）")
    p_serve.add_argument("--host", default="127.0.0.1")
    p_serve.add_argument("--port", type=int, default=8790)
    p_serve.add_argument("--robot", default="so101_arm", choices=["so101_arm", "diff_rover_arm"])
    p_serve.add_argument("--scene", default=None, choices=[None, "workbench", "lab_room"])
    p_serve.add_argument("--seed", type=int, default=0)

    sub.add_parser("mcp", help="启动标准 FastMCP stdio 桥接服务")

    p_call = sub.add_parser("call", help="向运行中的上位机调用单个标准具身工具")
    p_call.add_argument("tool", help="工具名称")
    p_call.add_argument("args_json", nargs="?", default="{}", help="JSON 参数对象")

    sub.add_parser("status", help="探测运行中的 Studio 遥测状态")

    ns = parser.parse_args(argv)
    base_url = ns.url.rstrip("/")

    if ns.command == "serve":
        run_studio_server(Path(ns.repo), host=ns.host, port=ns.port, robot_id=ns.robot, scene_id=ns.scene, seed=ns.seed)
        return 0

    if ns.command == "mcp":
        run_mcp_stdio(studio_url=base_url)
        return 0

    if ns.command == "call":
        args = json.loads(ns.args_json)
        payload = json.dumps({"tool": ns.tool, "args": args, "owner_id": "cli"}).encode("utf-8")
        req = urllib.request.Request(
            f"{base_url}/api/robot/tool",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=45) as resp:
            print(resp.read().decode("utf-8"))
        return 0

    if ns.command == "status":
        with urllib.request.urlopen(f"{base_url}/api/state", timeout=10) as resp:
            print(resp.read().decode("utf-8"))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
