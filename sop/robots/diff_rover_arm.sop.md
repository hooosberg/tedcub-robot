---
sop_version: "0.3"
id: diff-rover-arm
kind: unit
title: "差速轮移动操作车 + 5轴臂操作与安全契约"
gate: auto
---

# SOP · 差速轮移动操作车 + 5轴臂操作与安全契约 (`diff_rover_arm`)

> 归属：本实验仓 `embodied-limb-studio` 独立隔离 SOP（稀疏激活条件：`robot_id == "diff_rover_arm"`）。

## 1. 真轮地摩擦驾驶与避障守则
1. **持物平滑驾驶**：小脑行驶技能已内置保夹爪收臂（`tuck_arm_preserve_gripper`）与持物降速平滑模式；若触发 `payload_dropped` 急停，立刻就地观察重抓。
2. **优先闭环绕障导航**：长距离或有障碍箱场景，优先使用 `skill_navigate_to({ target_x, target_y, observation_id })` 结合 9 扇区无遮挡 LiDAR 切线绕行；精细微调再使用 `skill_drive_heading`。
3. **窄缝穿行先对齐**：穿过两个货箱之间的窄通道前，先在通道入口正前方停稳对正航向并调用 `robot_check(check="clearance")` 确认左右净空，再短步推进。

## 2. 抵达后的机械臂精细作业
1. 抵达目标前方 `0.30m ~ 0.45m` 处完全刹停，结合 `robot_camera(camera="wrist")` 与 `skill_approach_and_grasp` 完成抓取；抓后读 `proprioception.held_object` 确认真夹紧再移动。
2. 投放至目标区时，将末端对准目标区正中心而非边缘，松爪后调用 `robot_check(check="task")` 或 `skill_verify_task` 通过独立物理裁判全包络验收。

## 3. 两分法故障处置红线
- `error_domain: "bridge"`：自主纠偏（刷新观测、切换视角、绕障或重抓）。
- `error_domain: "simulation"`：立即触发**安灯停线**交由人类确认复位。

## Field Notes
- [2026-12-17] diff_rover_arm 车体宽约 0.32m、机械臂有效抓取/投放半径约 0.42m：凡距离目标或投放区 >0.42m，必须先调用 `skill_navigate_to({target_x, target_y, stop_distance_m: 0.35, observation_id})` 靠边停稳（避免直接伸臂触发 `ik_unreachable`），到位后再一步调用 `skill_approach_and_grasp` 抓取或 `skill_safe_transfer({target_x, target_y, release: true})` 投放（严禁拆成多步 `robot_move_to` + `robot_gripper`）。
- [2026-12-17] 穿过双箱窄缝时务必先正对缝口、低速短段推进，避免侧角刮碰 room_crate_mid 引发高 G 冲击甩脱手中物体；投放绿色区域时目标点取绿区中心附近，确保全包络落位。
