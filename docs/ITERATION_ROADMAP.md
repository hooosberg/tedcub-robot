# RoboCub（EmbodiedLimb Studio）· 问题诊断报告与迭代路线图

> **依据来源**：2026-12-17 历史实盘对话记录（`runs/tedcub-data/chat.db`）、`diagnostics/traces.jsonl`、`diagnostics/tool-errors.jsonl`、`runs/runtime_logs.jsonl` 与源码逐行审计。  
> **当前阶段总目标权威入口**：请优先对照 **[DEVELOPMENT_GOALS.md](DEVELOPMENT_GOALS.md)**（`v0.5.0+` 行业对标与 M1–M4 纯软件仿真自迭代指南）排期与验收。

---

## 一、 首轮实盘全链路诊断（实证根因）

在「将红色方块放到纸箱上 → 再从纸箱取下放到绿色投放区」两轮任务中，虽然最终返回了 `passed: true`，但暴露出 **3 类必须根治的系统性问题**：

### 1. 工具调用层：两轮共发生 10 次 MCP 工具调用异常
在 `tool-errors.jsonl` 与 `traces.jsonl`（`tr_69ee0d19`、`tr_ad99ceef`）中记录到以下重复报错：
- `stale_observation`：`observation_id 过期（传入=None，当前=e8211df6c0:1）`
- `unknown_tool`：`未知工具 'robot_act'`
- `invalid_arguments`：`缺少合法的 x/y/z 数值`、`open 必须为布尔值`、`targets 必须为非空关节字典`
- KeyError `'x'`：调用 `skill_approach_and_grasp` 时参数缺失
- `obstacle_path` ×3、`ik_unreachable` ×1

**源码根因**：
- **双份 Schema 严重漂移**：`studio-app/packages/harness-pi/src/robot-studio-plugin.ts`（L47–68, L190）中暴露给大模型的 MCP 描述与示例，写的是虚构工具名 `robot_act`、虚构参数名 `expected_observation_id`（且状态类型声明为 `number`）、`target: [x,y,z]`、`object_id: 'obj_1'`；
- **实际底层接口不一致**：`src/embodied_studio/bridge/controller.py`（L214–382）定义的真实工具名是 `robot_move_to` / `robot_gripper` / `robot_motor_command` / `robot_drive_wheels`，锁步字段叫 `observation_id`（字符串如 `"e8211df6c0:1"`），移动参数是平铺的 `x, y, z`，抓取技能要求 `x, y` 而非 `object_id`；
- **多层转译冗余**：模型先读 `.json` Schema → 经 `tedcub-memory` MCP Server → `RobotStudioPluginManager` → HTTP Proxy → `HostController.call_tool`，中间任何字段映射不一致都会直接炸成参数错误，白白消耗上下文 token 与推理轮次。

### 2. 移动操作车导航与碰撞：撞上纸箱原地顶死，未能感知与绕行
从 `cam_overview_11.png`、`cam_overview_28.png` 与动作轨迹可见，差速车直接顶在中央障碍箱（`room_crate_mid`）上：
- 在 `e8211df6c0:22` 与 `e8211df6c0:25` 两次驱动中，实际位移 `distance_moved_m` 均为 **`0.0001 m`**（彻底顶死打滑），但工具仍返回 `ok: true`！

**源码根因（3 重缺陷叠加）**：
1. **前向 LiDAR 自遮挡致盲（最致命）**：
   - `src/embodied_studio/physics/sim.py:297-307` 中，`onboard_lidar_fan()` 从底盘中心上方 `z + 0.14` 发射射线，`exclude_body` **仅排除了 `rover_chassis` 单个 body**；
   - 然而 `arm_base` / `shoulder_turret` 是挂在 `rover_chassis` 下的**子刚体**（`models.py:222`），MuJoCo 的 `mj_ray(..., bodyexclude)` 不递归排除子刚体；
   - 导致正前方 `-30° ~ +30°` 全部射线在 **`0.037m` 处直接打在自家机械臂炮塔外壳（`turret_housing`）上被截断**，雷达彻底变成“睁眼瞎”，根本探测不到前方的 `room_crate_mid`！
2. **底盘碰撞完全无触觉/阻塞上报**：
   - `sim.py:228-234` 的 `read_tactile()` 只检测 `_arm_body_ids`（机械臂连杆）与障碍物的接触，**完全未检测 `rover_chassis` 车体与保险杠的碰撞**；
   - `sim.py:406-447` 的 `drive_wheels()` 也未检查“指令要求前进但实际位移接近 0（堵转/顶撞）”，导致撞箱后既不报错也不反馈阻力方向。
3. **小脑缺少闭环驾驶与局部绕障能力**：
   - `src/embodied_studio/bridge/cerebellum.py:201-255` 的 `skill_drive_heading()` 仅在开动前检查一次 `-15°/0°/+15°` 雷达，行驶过程中**没有实时停障中断**，也没有结合 `-45°/+45°` 侧向净空规划“先转角避让 → 绕过箱体 → 再对准目标”的局部路径。

### 3. 物体投放验收：方块骑在绿色区域边缘外探，仍被判通过
从 `cam_overview_28.png` 可清晰看到，红色方块放在绿色投放区左边缘，部分体积探出绿框外；数据上：
- `green_zone`（`scenes.py:30`）：中心 `(0.55, 0.55)`，`half_size = [0.18, 0.18]` → 区域边界为 **`x, y ∈ [0.37, 0.73]`**；
- `red_block`（`scenes.py:125`）：`half_size = [0.024, 0.024]` → 方块必须中心落在 **`[0.394, 0.706]`** 才算完全在区内存放；
- 实测落点 `object_pos = [0.3965, 0.3867, 0.024]` → Y 方向边界延伸至 `0.3867 - 0.024 = 0.3627 < 0.37`，**实际已探出绿色区边界 7.3mm**！

**源码根因**：
1. **车体被箱阻挡 + 臂展不够的凑合行为**：小车被 `room_crate_mid` 卡在 `(0.3048, -0.1542)`，首次尝试直接放到 `(0.55, 0.55)` 触发 `ik_unreachable (误差 0.04036m)` 后，大模型没有驾车绕箱靠近投放区中心，而是缩手放到刚好够得着的边界点 `(0.40, 0.39)`。
2. **独立裁判边界条件过松**：`src/embodied_studio/physics/verifier.py:59-62` 写的是：
   ```python
   inside_xy = (
       abs(pos[0] - zx) <= (zhx - ohx * 0.5)
       and abs(pos[1] - zy) <= (zhy - ohy * 0.5)
   )
   ```
   只要求半个方块在界内（`0.5 * ohx`），导致明显骑线外探依然返回 `passed: true`。

---

## 二、 分阶段迭代路线图（边做边改 · 小步闭环 · 截至 `v0.5.0` 状态同步）

> **阶段策略拍板（2026-12-17）**：本阶段聚焦 **纯软件真物理仿真**（不采购实体硬件），集中火力攻克 **M1（猴子测试收口 + SOP A/B 实证）→ M2（`home_bedroom` 未知杂乱空间）→ M3（`Gemini Robotics-ER` 原生适配器）→ M4（`EmbodiedLimb-Bench` 行业基准对标与开源发布）**，细化指标以 [DEVELOPMENT_GOALS.md](DEVELOPMENT_GOALS.md) 为准。

### Phase 0（P0 · 地基重构：防作弊盲盒、真实传感器、零报错工作台）— ✅ 已在 `v0.3.0` 完成
- [x] **P0-1 消除工具契约漂移（单一真源）**：对齐 `robot_move_to`/`robot_gripper`/`robot_drive_wheels`/`observation_id`，补齐 `tool_contracts` 与 `available_tools` 提示。
- [x] **P0-2 信息盲盒隔离 + 可插拔物理传感器 (`physics/sensors.py` + `sim.py`)**：`capabilities()` 彻底屏蔽真值坐标；`geomgroup=2` 根治 LiDAR 炮塔自遮挡；落地 IMU 震动/底盘碰撞堵转/电池/温控/气体传感器模块。
- [x] **P0-3 收紧物理验收裁判 (`verifier.py`) + 四层故障归因日志 (`controller.py`)**：全包络严格判据 + `edge_margin_m`；全量调用写入 `runtime_logs.jsonl` 与四层 `fault_layer`。
- [x] **P0-4 工作台职责重构（右侧极简舞台插件 + 左侧运行诊断控制台）**：右侧瘦身为纯监控+倍速回放+精简网格栏（`v0.5.0` 二次收口），左侧独立「运行诊断控制台」。

### Phase 1（P1 · 小脑闭环导航、脊髓反射与双引擎守护自升级）— ✅ 已在 `v0.4.0`–`v0.5.0` 完成
- [x] **P1-1 分步安全驾驶闭环与持物脊髓反射**：短时间片监测雷达/碰撞/IMU，遇阻软刹停；落地 `tuck_arm_preserve_gripper`、`proprioception` 本体感觉信封、`payload_dropped` 防抖急停与 `robot_check`。
- [x] **P1-2 小脑局部绕障技能 `skill_navigate_to`**：结合 9 扇区 LiDAR、`±30°` 宽扇区防撞与切线绕行冷却实现局部避障逼近。
- [x] **P1-3 品牌独立与双引擎自升级回滚 (`v0.5.0`)**：启用独立代号 **RoboCub `v0.5.0`**，落地 `studio_supervisor.mjs`（`8791` 守护 + `.last_good` 回滚）与 `tedcub_restart_core` 原子门禁热重启。
- [x] **P1-4 SOP 根中枢接通 (`v0.4.1`)**：落地 `sop/sop-workspace.yaml` 并验证 `sopActivation.unitsCount = 3`。

### Phase 2（P0/P1 · 对齐 M1–M2：猴子混沌测试、SOP A/B 硬数据与未知杂乱空间 `home_bedroom`）— 🚧 当前主线

#### 当前停火对齐与 M1 实测差距盘点（2026-12-17 · Batch 1 暂停快照）
> 已按 [DEVELOPMENT_GOALS.md](DEVELOPMENT_GOALS.md) 暂停自动猴子跑轮，先把 `v0.5.1-wip` 热重启生效并从 **M1** 严格起跑：

| 指标维度 | 全量累计 (`230` 调用) | Batch 1 最新窗口 (`60` 调用) | Round 3 标杆 (`so101_arm`) | M1 验收门槛 | 当前差距与动作 |
|---|---|---|---|---|---|
| **协议/契约错误** | `control_software: 11` | **`0` (0.0%)** | `0` | **0%** | 需保持并在混沌单测锁死 |
| **总工具失败率** | `33.5%` (`77/230`) | `23.3%` (`14/60`) | `0.0%` (`0/9`) | **≤ 5%** | **Top 根因**：`grasp_failed` (5/14)、`chassis_blocked/lidar` (3/14)、`stale_observation/lease_busy` (3/14) |
| **单任务步数 / 耗时** | — | `tr_563b68fb`: 36 步 / 201s | **10 步 / 63.4s** | **≤ 10 步 / ≤ 45s** | 移动车跨障仍偏长，需先热重启 `v0.5.1` 的 RGB-D 锚点并压缩绕障步数 |
| **单任务输入 Token** | — | `tr_563b68fb`: 101.6k | `48.7k` (`tr_bb57402b`) | **≤ 25k** | 需结合细胞膜紧凑度与小脑一次到位减少观测-试探往返 |
| **SOP A/B & 混沌单测** | `unitsCount=3` 已通 | `pytest 10/10` | `sop=3` | **Cold vs Warm 报告 + 性质断言** | **缺口**：待补 `tests/test_monkey_chaos.py` 与 `scripts/benchmark_sop_ab.py` |

#### 后续执行排期（2026-12-18 实时进度：M0/M1/M2/M3/M4 全部本地目标已全面收口 · 统一品牌 `Tedcub Robot v0.8.0`，暂缓对外推送）
- **Step 0（✅ 已完成 · `v0.5.1` 安全回滚基线）**：已提交并打 Tag `v0.5.1`（`ded10df`），保留 Batch 1 的 RGB-D 空间锚点、IK 限位与非流式中断修复作为重构前的安全回滚点。
- **Step 1（✅ 已完成 · `v0.6.0` 高阶地基一步到位）**：多承托面/多区 1mm 严格裁判、`NoiseProfile`、240° LiDAR、`scout_lift_arm` + `bionic_quadruped`、`home_bedroom` + `rough_terrain` 与 `tests/test_monkey_chaos.py` 全部落地通过门禁。
- **Step 2（✅ 已完成 · `v0.6.1–v0.6.6` M1+M2 实盘压测与 SOP A/B 全面达标）**：历史图像帧瘦身、`scripts/benchmark_sop_ab.py`、2-Unit 按机型精准稀疏 SOP、纯第一人称在线 LiDAR SLAM A\*、对称 V 型橡胶指垫与按需渲染 10x 提速全部落地；M1 实盘 20 轮（`sop_ab_m1.md`）Warm **100% PASS / 6.6 步 / 41.34s / 0 协议错 / 4.55% 失败率**；M2 `home_bedroom (noisy_home)` 实盘 10 轮（`sop_ab_home_bedroom.md`）Warm **100% PASS (5/5) vs Cold 60% / 步数 -61.3% / 碰撞 -100% / 失败率 -88.0%**。
- **Step 3（✅ 已完成 · `v0.7.0–v0.7.4` M3 `Gemini Robotics-ER` 原生直连与双层降本引擎）**：环境变量直连 `gemini-robotics-er-2-preview`、2D 空间指向映射、动态 `thinking_level`（`MINIMAL/LOW/MEDIUM/HIGH`）、Tier-3 含图滚动显式 Context Caching 与 `scripts/benchmark_brains.py` 全部落地；Wave 5 实盘产出客观横向对比表 `runs/benchmarks/brain_comparison.md`（**5/5 零碰撞零掉落、Cache Hit 80.9%、单轮成本 `$0.0338`、`seed=1..4` 4/4 PASS**，5 种子在 `v0.7.x` 均有实盘严格通过），并补齐通用导航早停与参数解包结构护栏（刻意不过拟合 SOP 以维护跨大脑对比公平性）。
- **Step 4（✅ 已完成本地收口 · `v0.8.0` M4 `Tedcub Robot Bench` 与本地发布就绪）**：
  - 全链路统一品牌为 **`Tedcub Robot v0.8.0`**；落地三赛道基准 `scripts/benchmark_tedcub_robot.py`（Track 1 `0%→20%→70%`、Track 2 反射检出 `100%` / 恢复 `33.3%`、Track 3 归因 `100%` / 安灯 `100%` / 抗记忆投毒 `100%` 8/8 拦截 + 4/4 合法放行）；导出 `56s` 1080p 双视角对照实录视频（`runs/videos/tedcub_robot_cold_vs_warm_demo.mp4`）；完成双语 `README.md` / `README.en.md`、`docs/TECHNICAL_REPORT.md` 与 `scripts/audit_release_hygiene.py`（62 文件 `0 fails / 0 warns`）。对外推送 GitHub 按指令暂缓，随时可一键发布。

#### Phase 2 原任务拆解清单
- [x] **P2-1（M1）猴子/混沌性质测试与执行效率收口**：`v0.6.2` 达标（协议错 `0%`、失败率 `4.55%`、均值 `6.6 步 / 41.34s`、严格通过率 `100%`），`tests/test_monkey_chaos.py` 扩充至 16 项性质断言。
- [x] **P2-2（M1）一键可复现 SOP A/B 基准脚本 (`scripts/benchmark_sop_ab.py`)**：产出 `runs/benchmarks/sop_ab_m1.md` 与 `runs/benchmarks/sop_ab_home_bedroom.md`。
- [x] **P2-3（M2）落地未知杂乱家庭卧室 `home_bedroom` + `NoiseProfile`**：`v0.6.6` 实盘 5 随机种子 `noisy_home` 达 **100% PASS / 步数 -61.3% / 碰撞 -100%**；56s 双视角对照演示片已于 `v0.8.0` 导出归档。
- [x] **P2-4 AgentLimb 具身原生直连与双层省 Token 优化**：双端历史图像帧瘦身、细胞膜二次脱水、2-Unit 精准稀疏激活与纯第一人称在线 SLAM 全部落地。

### Phase 3（P1/P2 · 对齐 M3–M4：`Gemini Robotics-ER` 谷歌生态适配与行业标准对标）— ✅ 本地全部收口
- [x] **P3-1（M3）新增 `Gemini Robotics-ER` 原生直连大脑适配器与双层降本提速引擎**：`v0.7.0–v0.7.4` 达成（`gemini-robotics-er-2-preview` 直连、动态 `thinking_level`、Tier-3 含图滚动 Context Caching 80.9% 命中率、通用防呆护栏与 `runs/benchmarks/brain_comparison.md` 横向实测表）。
- [x] **P3-2（M4）构建 `Tedcub Robot Bench`（`EmbodiedLimb-Bench`）行业对标微基准**：`v0.8.0` 达成（`scripts/benchmark_tedcub_robot.py` + `tests/test_m4_bench_and_governance.py`，覆盖 EmbodiedBench 消融 `0%→20%→70%`、LIBERO-Pro/RoboCasa 扰动恢复 `100%` 反射检出、EmbodiedGovBench/RoboGuardian 四层归因 `100%` + 安灯 `100%` + 6 层抗记忆投毒 `100%`）。
- [x] **P3-3（M4 · 纯仿真四形态跨形态验证）**：同一套上位机已验证 4 种真物理异构形态（`so101_arm` / `diff_rover_arm` / `scout_lift_arm` / `bionic_quadruped`）× 4 个场景；多房间 `home_apartment` 作为远期可选扩展留待后续按需追加。
- [x] **P3-4（M4）本地开源级脱敏与资产打包就绪（暂缓外发）**：`v0.8.0` 达成（统一品牌 `Tedcub Robot`、`audit_release_hygiene.py` 62 文件 `0 fails / 0 warns`、中英双语 README、`56s` 1080p 双视角对照演示片与 `docs/TECHNICAL_REPORT.md`；暂不推送 GitHub，待拍板后随时外发）。

### Phase 4（Future · 远期可选：真机边缘端部署 · 本阶段暂缓，不采购硬件）
- [ ] **P4-1（暂缓）抽离独立机载插件端 `robot-edge`**：Python + FastAPI/WebSocket 或 Eclipse Zenoh 边缘守护进程。
- [ ] **P4-2（暂缓）实体硬件适配器（`LeRobotAdapter` / `Ros2BridgeAdapter`）**：待纯软件仿真与行业基准全面跑出标杆数据后，再按需评估是否接入真实硬件。
