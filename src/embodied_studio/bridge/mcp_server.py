"""Standard FastMCP stdio bridge forwarding directly to the live Studio HTTP API."""
from __future__ import annotations

import json
import os
import urllib.request
from typing import Any

from mcp.server.fastmcp import FastMCP


def build_mcp_server(studio_url: str | None = None) -> FastMCP:
    base_url = (studio_url or os.environ.get("EMBODIED_STUDIO_URL") or "http://127.0.0.1:8790").rstrip("/")
    mcp = FastMCP("embodied-limb-studio")

    def _call(tool_name: str, args: dict[str, Any]) -> str:
        payload = json.dumps({"tool": tool_name, "args": args, "owner_id": "mcp_client"}).encode("utf-8")
        req = urllib.request.Request(
            f"{base_url}/api/robot/tool",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=45) as resp:
            return resp.read().decode("utf-8")

    @mcp.tool()
    def robot_capabilities() -> str:
        """读取当前真实机械结构、自由度、关节软限位、工作空间与场景信息。"""
        return _call("robot_capabilities", {})

    @mcp.tool()
    def robot_observe(verbose: bool = False) -> str:
        """获取细胞膜脱水后的高信噪比本体感知（末端位姿、触觉力、腕部测距、视觉锚点与最新 observation_id）。"""
        return _call("robot_observe", {"verbose": verbose})

    @mcp.tool()
    def robot_camera(camera: str = "robot", annotate: bool = True) -> str:
        """拍摄第一视角(robot)、腕部抓手视角(wrist)或全局视角(overview)并叠加视觉锚点，返回图片绝对路径与锚点列表。"""
        return _call("robot_camera", {"camera": camera, "annotate": annotate})

    @mcp.tool()
    def robot_move_to(x: float, y: float, z: float, observation_id: str, duration_s: float = 0.75) -> str:
        """通过真实关节逆运动学(IK)移动末端夹爪至 (x,y,z)，受障碍包围盒保护。"""
        return _call("robot_move_to", {"x": x, "y": y, "z": z, "observation_id": observation_id, "duration_s": duration_s})

    @mcp.tool()
    def robot_gripper(open: bool, observation_id: str) -> str:
        """控制双指摩擦夹爪张开(True)或闭合(False)。"""
        return _call("robot_gripper", {"open": open, "observation_id": observation_id})

    @mcp.tool()
    def robot_motor_command(targets: dict[str, float], observation_id: str, duration_s: float = 0.7) -> str:
        """直接控制指定物理关节角度/行程（受软限位保护）。"""
        return _call("robot_motor_command", {"targets": targets, "observation_id": observation_id, "duration_s": duration_s})

    @mcp.tool()
    def robot_drive_wheels(linear_m_s: float, angular_rad_s: float, observation_id: str, duration_s: float = 0.8) -> str:
        """（移动操作车）以真实轮地摩擦驱动左右差速轮前进/转向。"""
        return _call("robot_drive_wheels", {"linear_m_s": linear_m_s, "angular_rad_s": angular_rad_s, "observation_id": observation_id, "duration_s": duration_s})

    @mcp.tool()
    def skill_scan_workspace(center_x: float, center_y: float, observation_id: str, radius_m: float = 0.08, grid_n: int = 3) -> str:
        """[小脑技能] 腕部向下激光网格扫描，精确定位可抓取物块中心与顶面高度。"""
        return _call("skill_scan_workspace", {"center_x": center_x, "center_y": center_y, "radius_m": radius_m, "grid_n": grid_n, "observation_id": observation_id})

    @mcp.tool()
    def skill_approach_and_grasp(x: float, y: float, observation_id: str, grasp_z: float = 0.030) -> str:
        """[小脑技能] 一站式闭环抓取（张爪→悬停→缓降→摩擦闭合→抬升独立物理验货）。"""
        return _call("skill_approach_and_grasp", {"x": x, "y": y, "grasp_z": grasp_z, "observation_id": observation_id})

    @mcp.tool()
    def skill_safe_transfer(target_x: float, target_y: float, observation_id: str, release_z: float = 0.055, release: bool = True) -> str:
        """[小脑技能] 门字形高空越障转移并释放撤离。"""
        return _call("skill_safe_transfer", {"target_x": target_x, "target_y": target_y, "release_z": release_z, "release": release, "observation_id": observation_id})

    @mcp.tool()
    def skill_drive_heading(observation_id: str, distance_m: float = 0.0, turn_deg: float = 0.0) -> str:
        """[小脑技能] 安全差速驾驶（自动收臂 + 前向雷达防撞门禁）。"""
        return _call("skill_drive_heading", {"distance_m": distance_m, "turn_deg": turn_deg, "observation_id": observation_id})

    @mcp.tool()
    def skill_navigate_to(
        target_x: float,
        target_y: float,
        observation_id: str,
        stop_distance_m: float = 0.36,
        max_segments: int = 24,
    ) -> str:
        """[小脑技能] 纯机载感知闭环绕障导航（支持差速车/四轮升降车/仿生四足狗）。"""
        return _call(
            "skill_navigate_to",
            {
                "target_x": target_x,
                "target_y": target_y,
                "stop_distance_m": stop_distance_m,
                "max_segments": max_segments,
                "observation_id": observation_id,
            },
        )

    @mcp.tool()
    def robot_check(check: str = "all", target_ref: str = "red_block", zone_ref: str | None = None) -> str:
        """[过程自检] 关键节点自检持物(grasp)、净空(clearance)、任务验收(task)或综合自检(all)。"""
        payload: dict[str, Any] = {"check": check, "target_ref": target_ref}
        if zone_ref:
            payload["zone_ref"] = zone_ref
        return _call("robot_check", payload)

    @mcp.tool()
    def skill_verify_task(mode: str = "zone", target_ref: str = "red_block", zone_ref: str | None = None) -> str:
        """[独立物理裁判] 独立核查抓取离桌状态(grasp)、多高度目标区落位(zone)或移动导航达标(navigation)。"""
        payload: dict[str, Any] = {"mode": mode, "target_ref": target_ref}
        if zone_ref:
            payload["zone_ref"] = zone_ref
        return _call("skill_verify_task", payload)

    @mcp.tool()
    def sop_record_trail(symbol: str, note: str) -> str:
        """将实盘避坑经验/红线/配方写入本仓 sop/trails.log。"""
        return _call("sop_record_trail", {"symbol": symbol, "note": note})

    @mcp.tool()
    def robot_reset() -> str:
        """平滑复位机器人姿态并解除停机锁存（外部物体原位不动）。"""
        return _call("robot_reset", {})

    @mcp.tool()
    def robot_stop(reason: str = "agent_stop") -> str:
        """紧急停机锁存上位机。"""
        return _call("robot_stop", {"reason": reason})

    return mcp


def run_mcp_stdio(studio_url: str | None = None) -> None:
    mcp = build_mcp_server(studio_url)
    mcp.run(transport="stdio")
