---
sop_version: "0.3"
id: so101-arm
kind: unit
title: "SO-101 6轴铰接机械臂操作与安全契约"
gate: auto
---

# SOP · SO-101 6轴铰接机械臂操作与安全契约 (`so101_arm`)

> 归属：本实验仓 `embodied-limb-studio` 独立隔离 SOP（稀疏激活条件：`robot_id == "so101_arm"`）。

## 1. 接入必做检查
1. 先调用 `tedcub_robot_observe(includeCapabilities=true)` 核对工作空间极限、关节软限位与最新 `observation_id`。
2. 严禁依赖上帝视角真值坐标：优先使用 `robot_camera`（前置 / 腕部双视角 + 视觉锚点 `obj_1 / zone_A`）或 `skill_scan_workspace`（腕部垂直测距扫描）定位目标。

## 2. 抓取与跨障标准动作流（优先调用小脑技能）
1. **门字形安全转移**：工作台中央存在实体障碍（`center_barrier`，顶面约 `z=0.096m`），水平横移前末端必须抬升至安全净空 `z >= 0.165m`，严禁低空直线横穿。
2. **真摩擦抓取验收**：夹爪闭合靠近桌面时指垫可能擦桌，绝不以单帧触觉判定抓取成功；优先用 `skill_approach_and_grasp` 自动抬升验货，并在关键节点可用 `robot_check(check="grasp")` 复核。
3. **优先使用小脑宏技能**：`skill_scan_workspace` → `skill_approach_and_grasp` → `skill_safe_transfer` → `robot_check(check="task")`。

## 3. 两分法故障处置红线
- `error_domain: "bridge"`（过期 `observation_id` / IK 不可达 / 障碍拦截 / 关节限位）：底层物理世界正常，刷新观测或调整航路点自主纠偏。
- `error_domain: "simulation"`（物理求解发散 / 异常飞出）：立即停止后续动作，触发**安灯停线（Andon Cord）**等待人工复位场景。

## Field Notes
- [2026-12-17] 夹爪降至 z<=0.032m 贴桌时指垫易与桌面接触，必须抬升至 z>=0.06m 后复核双指力与离桌高度，禁止凭桌面静态接触误判抓牢。
- [2026-12-17] 固定工作台搬运最优闭环仅需 4 步：`tedcub_robot_observe` → `skill_approach_and_grasp({x, y, observation_id})`（自动抬升验货）→ `skill_safe_transfer({target_x, target_y, release: true, observation_id})`（自动门字形 `z>=0.165m` 越障并放下）→ `skill_verify_task`，无需中途插入多余 `robot_move_to` 或 `robot_gripper`。
