---
sop_version: "0.3"
id: embodied-reflex-core
kind: unit
title: "跨形态具身反射与过程自检核心回路"
gate: auto
---

# 跨形态具身反射与过程自检核心回路

> 适用于任意物理形态（机械臂 / 差速移动操作车 / 人形 / 无人机）与未知外部场景的通用鲁棒性神经元。

## 1. 感知先于动作，绝不盲猜外部世界
1. 首次接管或状态不明时，调用 `tedcub_robot_observe`（配合 `includeCapabilities=true` 获取准确工具参数契约，禁止猜测工具名或参数名）。
2. 每一次物理动作返回后，必读 `proprioception`（`held_object`、双指触觉力 `tactile_force_N`、`battery_pct`、`events`）与最新 `observation_id`。

## 2. 过程自检（In-Flight Checkpoint），严禁把验证全押在终点
1. **抓后即检**：抓起物体后核对 `proprioception.held_object` 与双指力，不确定时调用 `robot_check(check="grasp")` 或看腕部相机确认真正抓稳再出发。
2. **持物移动脊髓反射**：若移动中触发 `payload_dropped` 急停事件或 `held_object` 变为 `null`，**立即停止赶路，就地调用前视/腕部画面重新定位并抓取**，严禁空手继续执行后续路线。
3. **关键转折净空自检**：穿越窄通道、绕障碍或电量逼近阈值前，按需调用 `robot_check(check="clearance")` 核查多扇区净空与电量余量。

## 3. 失败即切模态，禁止原地重复盲试
1. 同一坐标抓取或移动连续失败 2 次，**严禁原参数第三次硬试**；必须切换感知手段（切 `wrist` 视角、调用 `skill_scan_workspace` 扫测距网格、或调整机身位置/朝向）。
2. 遇到 `error_domain: "bridge"`（控制/规划/硬件防护）自主纠偏；遇到 `error_domain: "simulation"`（物理世界发散）立即停止并交由人类在安灯停线卡确认复位。

## 4. 经验神经元反哺（试错自进化）
- 每次任务收尾（无论成败），若提炼出**可迁移到新环境**的通用避坑规律或高效策略，调用 `sop_record_trail` 或 `tedcub_robot_env(action="append_trail")` 沉淀为 `+`（有效配方）/ `!`（坑点）/ `x`（硬红线），让下一次面对新任务更稳更快。

## Field Notes
- [2026-12-17] 移动前收臂必须保留夹爪闭合状态（tuck_arm_preserve_gripper），且行驶中持续监测双指触觉，一旦触觉归零立即就地刹停重抓，杜绝空手跑完全程。
- [2026-12-17] 同一坐标抓取失败 2 次后禁止原地复读，切腕部视角或用 skill_scan_workspace 重定位后再抓，成功率显著提升。
- [2026-12-17] 严格遵守工具契约零试错：执行 `skill_navigate_to` / `skill_approach_and_grasp` / `skill_safe_transfer` 必须传入 `observation_id` 和从观测 `capsule` 视觉锚点 `~xy=[...]` 读取的数值坐标（严禁仅传 `target_ref`/`zone_ref` 而不传数值坐标）；抓取后直接调用 `skill_safe_transfer({target_x, target_y, release: true, observation_id})` 一步投放，严禁拆成多步 `robot_move_to` + `robot_gripper`。
