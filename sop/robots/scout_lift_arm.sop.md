---
sop_version: "0.3"
id: scout-lift-arm
kind: unit
title: "四轮升降移动操作车 + 5轴臂操作与安全契约"
gate: auto
---

# SOP · 四轮升降移动操作车 + 5轴臂操作与安全契约 (`scout_lift_arm`)

> 归属：本实验仓 `embodied-limb-studio` 独立隔离 SOP（稀疏激活条件：`robot_id == "scout_lift_arm"`）。

## 1. 垂直升降脊柱 (`torso_lift`) 与多高度作业守则
1. **行驶前先收低脊柱**：`torso_lift` 行程 `0.00m ~ 0.56m`，升高时重心抬高，长距离穿越窄道或地毯微台阶前由小脑自动收臂并降回安全巡航高度（`torso_lift <= 0.14m`），切勿高举重物高速急转。
2. **多高度桌面精准抓取**：
   - 地面目标（`z ≈ 0.02~0.06m`）：`torso_lift ≈ 0.00m`，停靠距离 `0.34~0.44m`；
   - 床头柜目标（`z ≈ 0.52m`）：停靠在床头柜边 `0.38~0.48m` 后，小脑 IK 会自动联动 `torso_lift` 与 5 轴臂；
   - 标准书桌目标（`z ≈ 0.72m`）：先绕开书桌转椅停靠至书桌前侧空隙，再执行 `skill_approach_and_grasp` 或 `skill_safe_transfer(..., release_z=0.76)`。
3. **240° 宽视场 LiDAR 窄道居中**：在 `home_bedroom` 的 0.65–0.90m 窄道穿行前，用 `robot_check(check="clearance")` 核对 `front_m / front_wide_m / side_left_m / side_right_m`，避免侧裙刮碰床框、衣柜或散落快递箱。

## 2. 噪声模式与多目标区验收
1. 在 `noisy_home` 模式下，地毯与木地板存在真实摩擦差且偶发驱动微打滑与 LiDAR 丢点，短段推进后务必以最新 `observation_id` 与机载相机视觉锚点复核实际位姿。
2. 投放多目标区（`desk_zone` / `bedside_zone` / `green_zone`）时，调用 `skill_verify_task(mode="zone", target_ref=..., zone_ref=...)` 明确指定目标区并要求全包络落位通过。

## Field Notes
- [2026-12-18] **高台面主动站高俯瞰（Active Perception）**：`scout_lift_arm` 前视相机装在升降脊柱上，巡航低位（`torso_lift≈0.06m`）时镜头高仅 `0.61m`，会被 `0.72m` 高桌面物理遮挡而看不到桌面上的扁平投放区（如 `desk_zone`）。在未知空间开局或寻找高台面目标/投放区前，先原地调用一次 `robot_motor_command(targets={"torso_lift": 0.45}, observation_id=...)` 站高至 `cam_z≈1.0m` 俯瞰环扫，从返回的 `anchors` 直接锁定高台面目标与投放区世界坐标后再调用 `skill_navigate_to`（小脑行驶前会自动收臂降脊柱），切勿误把桌面旁其他物件坐标当作投放区。
- [2026-12-18] `scout_lift_arm` 车体宽约 0.398m、带垂直升降脊柱（垂向抓/放水平最大臂展距底盘中心 `0.555m`），导航靠近实体家具抓取或投放时，`skill_navigate_to` 的 `stop_distance_m` 统一建议设为 **`0.48–0.50m`**（床头柜 `z=0.52m` 与书桌 `z=0.72m` 均适用，保证处于 IK 舒适包络内）；高空投放 `desk_zone` 时直接调用 `skill_safe_transfer(..., release_z=0.775)`，小脑会通过顶部射线自动感知桌板悬挑并完成“退避 → 垂直升脊柱越桌沿 → 复位伸臂轻放 → 纯垂直升脊柱干净脱手与静置”。
- [2026-12-18] 若单次 `skill_navigate_to` 返回 `navigation_incomplete`（杂乱卧室大绕行未达 24 段上限内），无需重抓、直接以最新 `observation_id` 续调一次 `skill_navigate_to` 即可继续抵近；若偶发 `payload_dropped` 立刻调用 `tedcub_robot_observe(camera="robot")` 或 `camera="wrist"` 视觉重定位后就地重抓，禁止空手继续驶往投放区，也严禁反复调用 `robot_check(check="task")` 探测位置（裁判不返回坐标）。
- [2026-12-18] **少步直达守则**：抵达床头柜或书桌作业位（`skill_navigate_to` 返回 `arrived=true`）后，直接调用 `skill_approach_and_grasp` 或 `skill_safe_transfer`（小脑内部会自动联动升降 `torso_lift` 与避障越桌沿），无需在抵达后再额外手调 `robot_motor_command(torso_lift=0.45)`，可稳步压缩总步数与延迟。
