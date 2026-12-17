---
sop_version: "0.3"
id: bionic-quadruped
kind: unit
title: "12-DOF 仿生四足机器狗步态越障与安全契约"
gate: auto
---

# SOP · 12-DOF 仿生四足机器狗步态越障与安全契约 (`bionic_quadruped`)

> 归属：本实验仓 `embodied-limb-studio` 独立隔离 SOP（稀疏激活条件：`robot_id == "bionic_quadruped"`）。

## 1. 无臂仿生足式形态边界
1. **严格遵守能力清单**：本机体为 12-DOF 仿生四足巡检狗（4 条 3-DOF 真物理关节腿：`hip / thigh / calf`），**无机械臂与夹爪**；严禁调用 `robot_move_to`、`robot_gripper`、`skill_approach_and_grasp`、`skill_safe_transfer` 或 `skill_scan_workspace`。
2. **统一移动与导航接口**：直接调用 `skill_navigate_to({ target_x, target_y, observation_id })`、`skill_drive_heading({ distance_m, turn_deg, observation_id })` 或 `robot_drive_wheels`，底层自动分派至确定性对角/爬行步态小脑（`quadruped_gait`）。

## 2. 起伏地形与室外越障守则
1. **缓坡与门槛正对跨越**：在 `rough_terrain` 或 `home_bedroom` 跨越门槛/碎石/缓坡前，先将机身航向尽量正对坡道法向，以短段步态推进，避免大侧倾角（`roll`）侧滑翻倒。
2. **240° LiDAR + 姿态自检**：绕行实体障碍柱（`boulder_pillar_*`）或窄缝前调用 `robot_check(check="clearance")` 核对前宽与侧向净空，以及躯干高度 `z` 和 IMU 冲击记录。
3. **巡检/抵达独立裁判验收**：抵达目标区（如 `green_zone`）后，调用 `skill_verify_task(mode="navigation", zone_ref="green_zone")` 或 `robot_check(check="task", zone_ref="green_zone")` 校验机身质心稳态落区且姿态端正。

## Field Notes
- [2026-12-17] bionic_quadruped 依靠真实 12 关节足底摩擦步态推进，遇到湿滑低摩擦带（rough_outdoor）或碎石凸起时存在自然航向微偏，优先使用 skill_navigate_to 闭环纠偏而非单次长距离开环盲走。
- [2026-12-17] 若遭遇强冲击或翻倒触发 simulation 域异常，严格遵守两分法立即安灯停线等待重置，严禁强行连续猛蹬关节导致求解发散。
