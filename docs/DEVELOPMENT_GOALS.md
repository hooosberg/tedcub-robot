# RoboCub（EmbodiedLimb Studio）· 阶段开发总目标与行业对标自迭代指南

> **文档角色**：本仓最高优先级**阶段开发总目标与自我迭代行动宪章**（适用版本：`v0.5.0` 起）。  
> **阅读对象**：人类总设计师、仓内自我迭代总控搭档（周屿 / RoboCub 自进化代理）及自动化猴子测试规划器。  
> **核心拍板（2026-12-17）**：本阶段 **100% 纯软件真物理仿真驱动，不采购任何实体硬件**。所有能力验证、未知空间探索、SOP 长期记忆对照、行业基准对标与对外展示录像，均在 MuJoCo 真物理 + 严格信息盲盒仿真舞台内完成。

---

## 一、 战略定位：我们在行业里打哪场仗？（做什么 / 不做什么）

### 1. 选定主战场：System 2 具身 Agent 治理 × SOP 长期记忆 × 确定性小脑
- **不硬刚端到端 VLA 算力战**：不与 $\pi_0 / \pi_{0.5}$、OpenVLA、NVIDIA GR00T 拼海量真机遥操作数据与 50Hz 低层视觉-动作神经网络；也不去刷已饱和的传统 LIBERO 榜单。
- **主攻高差异化前沿赛道**：**Embodied Agent Harness + Lifelong SOP Memory（带长期避坑记忆、严格物理裁判与安灯停线的通用机器人上位机框架与调试工作台）**，直接对标 2026 行业最前沿的「具身可控性、长程任务纠错、零训练跨会话记忆」方向，并与 `SOP.md` + `AgentLimb` 共同构成 **「数字世界 × 物理世界」同构 Agent 记忆协议**。

### 2. 四张核心独特性王牌（所有优化必须强化这 4 点）
1. **零训练跨会话物理进化（`SOP.md` + 5 符号 `trails.log`）**：踩一次物理坑（如窄道剐蹭、滑移偏移、夹持抖动），沉淀为 `[x]` 硬红线 / `[!]` 物理坑点 / `[+]` 稳定配方，**不重训模型权重**，下次跨会话稀疏激活立即生效。
2. **真物理防作弊治理闭环（盲盒感知 + 全包络裁判 + 四层归因）**：AI 与上位机严禁偷看仿真 XML 或 `monitor_ground_truth`；任务通过与否唯一由 `physics/verifier.py` 独立物理裁判判定；所有异常强制归因至 `control_software / edge_runtime / robot_hardware / world_scene` 并接入安灯停线。
3. **低 Token 与安全工程架构（细胞膜脱水 + 本体感觉信封 + 脊髓反射）**：`MembraneFilter` 增量胶囊降本，所有执行原语附带 `proprioception` 信封，行驶途丢物/撞障由小脑毫秒级脊髓反射急停，告别裸喂原图与盲目碎步试探。
4. **人在回路自迭代工作台（Embodied Agent IDE / Debugger）**：多视角监控 + 倍速回放 + 运行诊断台 + 运行中插话（Steer）+ 双引擎守护自升级回滚（`v0.5.0`）。

### 3. 纯软件仿真先行边界（硬件暂缓原则）
- **本阶段不买任何真机硬件**（暂缓 SO-101 实体臂采购、串口调试、实机标定等硬件杂务）。
- 架构代码仍必须遵守 `Capability Manifest` 与黑盒传感接口隔离（保证未来切换真机上层零重构），但**研发与实验资源 100% 投入纯软件真物理仿真、未知杂乱空间建模、多大脑适配、自动化基准测试与 SOP 进化算法**。

---

## 二、 当前真实水位基线（截至 `v0.5.0` · 2026-12-17）

任何自迭代规划必须直面真实日志，严禁自我感觉良好：

| 维度 | `v0.5.0` 实测现状 | 核心瓶颈 / 待补缺口 |
|---|---|---|
| **工程基础设施** | 双引擎微守护器（`8791`）、热重启 MuJoCo（`8792`）、`.last_good` 回滚、`pytest 8/8`、精简 UI 已跑稳 | 需新增自动化猴子/混沌测试与一键 SOP A/B 基准脚本 |
| **SOP 神经回路** | 最新一轮 `tr_563b68fb` 已验证 `sopActivation.unitsCount = 3`，链路打通 | **尚缺可复现的 Cold vs Warm（无 SOP vs 有 SOP）量化对照曲线** |
| **执行效率与错误率** | `runtime_logs.jsonl` 累计 148 次工具调用：成功 93 / 失败 55（**失败率约 37%**，其中 `robot_hardware: 25`、`control_software: 11`、`edge_runtime: 4`）；最新单轮耗时 **201s / 36 步 / 101k 输入 Token + 2.93M 缓存** | 离目标（`≤ 10 步 / ≤ 45s / ≤ 25k 输入 Token / 协议错 0%`）差距仍大 |
| **仿真场景复杂度** | 仍停留在简单空旷场景（`workbench`、`lab_room`） | **缺少高辨识度的未知杂乱空间**（如 1:1 杂乱卧室 `home_bedroom`）与受控随机化/噪声注入 |
| **大模型生态适配** | 通过本地 `agy` / 通用通道驱动 | **缺少 Google `Gemini Robotics-ER` 原生直连适配器**，尚未抢占谷歌官方具身生态参考案例位 |
| **行业基准对照** | 仅有仓内手工任务记录 | **缺少对标 EmbodiedBench / RoboCasa / EmbodiedGovBench 范式的标准化自动微基准套件** |

---

## 三、 四大阶段开发总目标（M1–M4 · 先筑高阶地基再压测）

> **执行顺序拍板（2026-12-17 二次校准）**：**不先在低阶空旷方块屋（`lab_room`）上空转 10 轮大模型压测**，避免过拟合玩具环境与重复返工。正确推进顺序为：
> **Step 1 · `v0.6.0` 高阶地基一步到位（重构多高度多区场景/裁判 + `NoiseProfile` + `home_bedroom` 未知杂乱卧室 + `rough_terrain` 室外起伏地形 + `scout_lift_arm` 四轮升降操作车 + `bionic_quadruped` 12-DOF 仿生四足狗 + 零 LLM 成本 `tests/test_monkey_chaos.py` 混沌单测门禁）** → **Step 2 · 直接在高阶舞台+跨形态机体上开跑大模型猴子压测、压低失败率/步数/Token 与 `scripts/benchmark_sop_ab.py`（M1+M2 联合收口）** → **Step 3 · 补齐谷歌 `Gemini Robotics-ER` 原生直连（M3）** → **Step 4 · 打包 `EmbodiedLimb-Bench` 与对外开源发布弹药（M4）**。

### 阶段 M0/M2-Pre（✅ 已于 `v0.6.0` 落地过门禁 · 高阶仿真地基与仿生/异构机体建设）
**目标**：彻底告别“单高度空旷方格地 + 2 个低阶机型”，先把物理世界、异构/仿生机体、多高度严格裁判、噪声注入与无大模型成本的混沌单测门禁全部做到位，为后续大模型压测提供真正有行业含金量的试验场。

1. **物理与控制底层插件化重构（消除低阶硬编码债务）**：
   - **多承托面/多目标区严格裁判（`physics/verifier.py` + `physics/scenes.py`）**：解除 `surface_z=0.0` 与单一 `zone` 硬编码，支持任意指定 `(target_ref, target_zone_ref)` 的多高度平面（地板 `0.0m` / 床头柜 `0.52m` / 书桌 `0.72m`）全包络 1mm 严格验收；
   - **模块化噪声层（`NoiseProfile`）**：支持 `clean` / `noisy_home` / `rough_outdoor` 三档可开关配置（LiDAR 测距高斯噪声 + 随机丢点、地毯/泥地局部摩擦差、驱动微打滑、任务中途外力扰动脉冲）；
   - **跨形态运动学解耦（`locomotion_mode`）**：`sim.py` / `cerebellum.py` / `controller.py` 按 `fixed` / `diff_2w` / `skid_4w_lift` / `quadruped_gait` 分派底层执行，对外统一保持硬件无关的 `Capability Manifest` 与 `skill_navigate_to` / `skill_drive_heading` / `skill_approach_and_grasp` 契约，并升级机载 LiDAR 至 `240°` 宽视场（17 扇区）消除窄道侧向盲区。
2. **高阶双场景一步到位**：
   - **`home_bedroom`（1:1 未知杂乱家庭卧室）**：床铺、床头柜（`z=0.52m`）、标准书桌（`z=0.72m`）、四腿镂空椅、衣柜、独立低摩擦/高阻尼地毯微台阶、0.65–0.90m 窄道、防穿模程序化随机杂物（拖鞋/快递纸箱/书本）与多高度目标物（红杯/蓝瓶/绿盒/黄积木），支持多投放区（`desk_zone` / `bedside_zone` / `floor_bin_zone`）与 `scene_seed` 未知布局；
   - **`rough_terrain`（室外非结构化起伏越障地形）**：连续缓坡/门槛台阶、随机碎石凸起、实体障碍柱、低摩擦湿滑带与目标巡检/投送区，专为测试仿生足式越障与野外鲁棒性设计。
3. **双新真物理形态机体一步到位（含仿生四足 + 工业级升降操作车）**：
   - **`scout_lift_arm`（4 轮移动升降操作车 · 对标 Fetch / Stretch / AgileX）**：4 独立真摩擦驱动轮 + **真实垂直升降脊柱滑轨 (`torso_lift` prismatic joint)** + 5 轴铰接臂 + 摩擦双指 + 240° LiDAR，覆盖 `z=0.02m` 地面到 `z=0.78m` 标准书桌全高度作业；
   - **`bionic_quadruped`（12-DOF 仿生四足机器狗 · 对标 Unitree Go2 / Spot）**：4 条真实 3-DOF 关节腿（`hip/thigh/calf` = 12 真物理铰链）+ 球形橡胶足底摩擦 + 躯干 IMU 姿态自稳 + 确定性对角/爬行步态小脑（`quadruped_gait`）+ 前置/下视双相机 + 240° LiDAR，可真实跨越地毯微台阶、门槛与 `rough_terrain` 起伏坡道；同步补齐两款新机体的独立 SOP（`sop/robots/scout_lift_arm.sop.md`、`sop/robots/bionic_quadruped.sop.md`）并接入 `robotics_master.sop.md`。
4. **纯物理自动化猴子/混沌性质测试门禁（`tests/test_monkey_chaos.py`）**：
   - 覆盖全部 4 机体 × 4 场景 × `NoiseProfile` 的零 LLM 成本自动化性质断言（防作弊盲盒零真值泄露、因果锁步拦截、多高度 1mm 严苛裁判、脊髓防抖与真丢物急停、升降脊柱多高度实抓、仿生四足真步行稳定不翻倒、`trails.log` 重启稀疏激活）。

### 阶段 M1（P0 · 地基就绪后即刻开跑）：高阶实盘压测收敛 + SOP A/B 硬数据
**目标**：直接在高阶仿真地基上（兼顾 `lab_room`/`workbench` 基线回归 + `home_bedroom` / `rough_terrain` 实战），把大模型执行链路打磨到工业级稳健，并产出可公开复现的 SOP 增益对照报告。

1. **根治高频工具与物理摩擦 + 软件层降 Token 瘦身（按 `runtime_logs.jsonl` Top 根因逐项销项）**：
   - 优先消灭 `control_software`（参数/契约错误）→ 压至 **0%**；
   - 压缩 `robot_hardware` / `edge_runtime` 失败（IK 不可达前未先挪车逼近、窄缝卡死、重复探索、过早/误触发丢物等）→ 总工具调用失败率压至 **≤ 5%**；
   - **双轨压减步数与输入 Token**：一方面靠默认提示词 + 小脑复合动作将单任务压至 `≤ 10 步`（减少 70% 上下文重放），另一方面落地 **历史图像帧“用完即瘦身”（Image Frame Eviction）**——历史轮次上下文中仅保留最新 `1–2` 帧相机原图，更早轮次旧截图自动折叠为 `MembraneFilter` 文字胶囊，配合段内固定前缀保护 KV Cache 命中率。
2. **建设进化式猴子与混沌测试套件（`tests/test_monkey_chaos.py`）**：
   - 不只测“不崩溃”，必须写**性质断言（Property-Based Invariants）**：
     - **防作弊不变量**：随机状态下 `observe` / `capabilities` 返回体绝不泄露任何场景真值坐标；
     - **因果锁步不变量**：过期/错乱 `observation_id` 必被拦截且归因明确；
     - **物理与脊髓反射不变量**：随机推挤/外力扰动下，真实丢物必触发 `payload_dropped` 急停，正常行驶微抖动绝不误报假丢物；
     - **严格裁判不变量**：任何越界 ≥ 1mm 的骑线投放绝不可被 `verifier.py` 判通过；
     - **SOP 演化不变量**：写入 `trails.log` 的 `[x]`/`[!]`/`[+]` 经重启后必可被 `sop` 稀疏激活读取，且无损坏格式。
3. **落地一键可复现 SOP A/B 对照基准脚本（`scripts/benchmark_sop_ab.py`）**：
   - **对照组 A（Cold / No-SOP）**：禁用 `sop/robots/*.sop.md` 与空 `trails.log` 跑 N 轮（建议 `N ≥ 5`）多随机种子任务；
   - **实验组 B（Warm / SOP + Trails 闭环）**：开启稀疏激活 + 失败/踩坑自动回写 `trails.log` 再跑同批与变体任务；
   - 自动汇总输出 Markdown + JSON 成绩单至 `runs/benchmarks/`（含 4 项核心指标：严格通过率、平均步数、碰撞/丢物次数、端到端耗时与 Token 账单）。

**M1 量化验收门槛（`v0.6.2` Wave 3 实盘 20 轮验收状态 · `runs/benchmarks/sop_ab_m1.md`）**：
- [x] `diff_rover_arm @ lab_room` 与 `so101_arm @ workbench` 连续 10 轮严格裁判通过率 **≥ 90%**（实测 Cold `100.0%` / Warm **`100.0%`**，0 碰撞、0 掉落）；
- [x] 工具协议/Schema 报错率 **= 0%**（实测 **`0`**，较 Wave 2 的 22 次归零），总工具调用失败率 **≤ 5%**（实测 Warm **`4.55%`**，相对 Cold `11.76%` 降幅 **`-61.3%`**）；
- [x] 单任务平均步数 **≤ 10 步**（实测 Warm **`6.6 步`**）、平均耗时 **≤ 45 s**（实测 Warm **`41.34 s`**）；*(注：新增输入 Token 实测 `38.4k` 含 `gemini-cli` 固定工具壳基线，RoboCub 自身 `systemPromptChars` 仅 `3.9k` 字符且缓存读取复用 `133.6k`，待 M3 原生 `Gemini Robotics-ER` API 直连脱离 CLI 壳开销后进一步压至 `≤ 25k`)*；
- [x] `pytest`（含猴子混沌性质测试与协议契约测试）**100% 全绿**（`25/25 passed`）；
- [x] 产出 `runs/benchmarks/sop_ab_m1.md`：Warm 精确激活 **2 单元 SOP**，将 `edge_runtime` 失误由 8 次压至 1 次（**`-87.5%`**）、总工具失败率压降 **`-61.3%`**；简单场景步数已近下限（5–7 步），更大跨会话步数/碰撞代差将在 **M2 未知杂乱卧室 `home_bedroom`** 中实盘验证。

---

### 阶段 M2（P1 · 核心辨识度王牌）：未知杂乱家庭空间 `home_bedroom`（纯软件真物理仿真）
**目标**：告别“空旷实验室方块屋”，在纯软件 MuJoCo 中构建高逼真、不可预测、带噪声的未知杂乱空间，证明 RoboCub 在复杂物理世界中依然高鲁棒且越用越聪明。

1. **落地 1:1 杂乱家庭卧室场景 `home_bedroom`（`physics/scenes.py`）**：
   - **真实空间布局**：单人/双人床铺、床头柜、书桌、转椅/餐椅、衣柜边角、**低矮地毯（独立地面摩擦系数与边缘微台阶）**、**0.65m–0.90m 狭窄过道**；
   - **地面与桌面杂物（多物体语义消歧）**：散落拖鞋、快递纸箱、靠垫/书本、不同颜色/形状的目标物（如红杯/蓝瓶/绿盒/黄色积木），分布在床头柜、书桌、地板等多高度平面；
   - **未知空间与随机化生成器（Procedural Clutter Seed）**：支持 `scene_seed` 参数，每次重置在物理合法范围内随机化杂物摆放、椅脚朝向与目标物位置——**AI 事前完全不知道家具与杂物分布**，彻底杜绝背坐标过关；
   - **多阶段家庭自然语言任务集（≥ 5 个典型任务）**：例如“绕过地面杂物，把床头柜上的红杯子放到书桌右侧清理区”、“清理过道中央挡路小箱并归位到床边收纳区”、“连续整理两个目标物到各自指定区域”。
2. **落地可开关的现实物理与感知噪声配置（`NoiseProfile`）**：
   - `clean`（基准模式）vs `noisy_home`（真实家庭噪声模式）：
     - LiDAR 测距高斯噪声（如 $\sigma = 1.5\text{cm}$）+ 3% 随机丢点；
     - 轮地局部摩擦差异（木地板 vs 地毯）与轻度驱动打滑；
     - 可选任务中途扰动注入（模拟轻微碰撞/外力晃动），实测脊髓反射与自主恢复。
3. **升级空间探索与未知空间 SOP 沉淀机制**：
   - 小脑增强窄道通行、未知盲区主动环视扫图（`scan`）与局部代价地图记忆；
   - 在 `home_bedroom` 上跑通 **SOP A/B 对照实验**（记录首次进未知卧室摸索踩坑 → 沉淀户型窄道/高度/抓握经验进 `sop/trails.log` → 第二次换物体位置仍一次丝滑完成）。
4. **一键导出高清对照演示片能力**：
   - 利用本仓回放器/离屏渲染帧序列，支持脚本一键合成 60 秒双视角对比视频（左/上：Cold 无 SOP 踩坑碰壁；右/下：Warm SOP 激活丝滑避障与一次投放通过），为后续 GitHub 与谷歌案例展示备好最强视觉素材。

**M2 量化验收门槛（✅ 已于 `v0.6.6` Wave 5 实盘 10 轮全面达标 · `runs/benchmarks/sop_ab_home_bedroom.md`）**：
- [x] `home_bedroom` 在 **5 个不同随机种子（`seeds 0..4`）** 未知布局下，严格物理裁判通过率 **≥ 80%**（实测 Warm **`100.0%` (5/5 PASS)**，相对 Cold `60.0%` (3/5) 提升 **`+66.7%`**）；
- [x] `noisy_home` 噪声模式下通过率 **≥ 70%**，零不可恢复硬卡死（实测全部 5 轮均开启 `noisy_home`，Warm 通过率 **`100.0%`**，连 `seed=1` 中途偏心滑落也经脊髓持物反射急停 → 就地重抓 → 一次验收通过）；
- [x] 盲盒防作弊单测 100% 覆盖 `home_bedroom`（零真值泄露，`.venv/bin/python -m pytest -q` **`30/30 passed`**，含纯第一人称在线 LiDAR SLAM + A\* 多随机种子回归门禁）；
- [x] 产出 `runs/benchmarks/sop_ab_home_bedroom.md`：Warm 组精确激活 **2 单元 SOP**，相对 Cold 组步数降幅 **`-61.3%`**（`24.8 → 9.6 步`，远超 ≥30% 门槛）、底盘碰撞降幅 **`-100.0%`**（`1.0 → 0.0 次/轮`，远超 ≥60% 门槛）、总工具失败率降幅 **`-88.0%`**（`34.68% → 4.17%`，4/5 种子 0% 失败）、耗时降幅 **`-57.3%`**（`151.22s → 64.63s`）、输入 Token 降幅 **`-25.0%`**（`63,011 → 47,237`）、协议错 **`0`**；
- [ ] （可选扩展）后续按需横向扩展 `home_apartment`（客厅+卧室多房间长程任务链）与一键 60s 双视角对照视频导出（收归 M4 对外开源弹药）。

---

### 阶段 M3（P1 · 谷歌生态核心抓手）：`Gemini Robotics-ER` 原生直连适配器
**目标**：把 RoboCub 打造为 **Google `Gemini Robotics-ER` + `MuJoCo` + `SOP.md`** 的开源标准参考实现，直接抢占谷歌 AI Studio / Build with AI / Gemini Robotics 生态的稀缺高质量开源案例位。

1. **新增原生 Gemini Robotics-ER 大脑适配器与双层叠乘降本提速引擎（`studio-app/packages/harness-pi/` 与 `src/embodied_studio/chat/`）**：
   - 直接对接 Google Gemini API（模型可配置，支持 `gemini-robotics-er-*` 具身推理模型及 `gemini-2.5-*` / 最新 Gemini 多模态模型）；
   - **安全红线**：API Key 严格走运行时环境变量（如 `GEMINI_API_KEY`）或 UI 设置存储，**严禁硬编码或写入代码/日志/文档**；
   - 支持 **多视角图像原帧 + 细胞膜脱水遥测 + 结构化 Function Calling** 原生闭环；
   - 适配 Gemini Robotics-ER 特有的 **2D 空间指向/点位推理输出**，并与本仓视觉锚点系统对齐映射，减少盲目坐标猜测与报错返工；
   - **软件 × 模型双层叠乘成本与延迟优化（4 件套协同）**：
     1. **动态分级思考（`thinking_level`：`MINIMAL / LOW / MEDIUM / HIGH`）**：按步态/决策阶段动态下发思考深度——常规小脑执行、开合夹爪、过程自检走 `MINIMAL/LOW`，首次全局规划或触发窄道绕障/异常纠错时自动切至 `HIGH`，同步压缩端到端延迟与思考 Token 消耗；
     2. **原生 Context Caching（隐式 + 显式缓存）**：与 Tedcub 段内固定前缀（`model-token-profile.ts`）和 SOP 按机型稀疏激活严丝合缝，目标缓存命中率 `≥ 90%`（输入读取单价降维）；
     3. **历史图像帧用完即瘦身（Image Frame Eviction）**：对话历史中仅保留最近 `1–2` 帧多视角原图，更早历史帧自动折叠为 `MembraneFilter` 文字增量胶囊，杜绝多轮重试堆图烧 Token；
     4. **小脑少步数叠乘效应**：结合 M1–M2 的 `≤ 10 步` 确定性小脑与 2D 空间一次命中，将完整杂乱家居任务的端到端耗时压进数十秒内、单轮推理成本压至分币级。
2. **横向模型对照基准（`scripts/benchmark_brains.py`）**：
   - 在完全相同的 `lab_room` + `home_bedroom` 任务集与统一裁判下，对比不同大脑（如默认 `agy` 通道 vs 直连 `Gemini Robotics-ER`）的：
     - 严格通过率、空间定位一次命中率、平均步数、单步延迟、KV/Context 缓存命中率、`thinking_level` 分布与单轮 Token/费用成本；
     - 叠加 **SOP.md 记忆前后** 的二阶增益（验证无论底座大模型多强，`SOP.md + trails.log` 仍能带来可观的跨会话省步与降错收益）。
3. **（可选增强）Gemini Live API 实时交互探索**：
   - 评估接入实时语音/流式插话 Steer（在任务运行中途口头喊停改指令：“别放书桌了，改放床头柜”），放大谷歌生态演示辨识度。

**M3 量化验收门槛（✅ 已于 `v0.7.4` 达成收口 · 客观横向对比 `runs/benchmarks/brain_comparison.md`，拒绝为刷分过拟合 SOP）**：
- [x] `Gemini Robotics-ER` 适配器配置环境变量（`GEMINI_API_KEY`）后一键可选可用（`studio-app/packages/harness-pi/src/gemini-robotics.ts` + `src/embodied_studio/chat/brains.py`），具备完整离线 Mock 单测（`npm run test:gemini-robotics` 9/9 suites + `tests/test_gemini_robotics.py`）与实盘全链路记录；
- [x] 已落地**历史图像帧瘦身（保留最近 1–2 帧）+ 动态 `thinking_level`（`MINIMAL/LOW/MEDIUM/HIGH`）+ Tier-3 含图滚动显式 Context Caching 固定前缀对齐**（实盘 Wave 5 有效 4 轮 Cache Hit 率 **`78.7%–85.2%`，均值 `80.9%`**，反超 `gemini-cli Warm` 的 `80.6%`）；
- [x] 在 `home_bedroom`（`noisy_home` 噪声模式）完成多波次共 25 轮端到端实盘任务，`seeds 0..4` 全部 5 个随机种子在 `v0.7.x` 下均已实盘通过严格物理裁判（Wave 4 过 `seed 0/2/3/4`，Wave 5 过 `seed 1/2/3/4` 且 **5/5 全员 `0` 底盘碰撞、`0` 掉落、`0` 协议错**，工具失败率由 `22.4%` 压至 `6.06%`，其中 `seed=1` 仅 `11 步 / 92.44s / $0.0252`）；同期落地通用导航早停护栏与工具嵌套参数解包（`v0.7.4`）消除结构性防呆缺陷，刻意保持跨大脑 SOP 公平一致不过拟合刷分；
- [x] 产出 `runs/benchmarks/brain_comparison.md` 横向实测对比表（含 `gemini-cli Warm 100% / 9.6 步 / 64.63s / $0.0264` vs `Gemini-ER-2 Native 80% / 19.8 步（PASS 均值 14.25 步）/ 0 碰 0 掉 / Cache 80.9% / $0.0338` 完整账单与 `thinking_level` 分布），正式切入 **M4**。

---

### 阶段 M4（P2 · 行业标准对标与本地发布就绪）：`Tedcub Robot Bench`（`EmbodiedLimb-Bench`）全面收口
**目标**：把内部实验能力升级为行业公认可复现的评测证据，统一品牌为 **Tedcub Robot**，并在本地完成全部基准、演示、脱敏与技术文档交付（暂不对外推送 GitHub，待你拍板时一键发布）。

**M4 量化验收门槛（✅ 已于 `v0.8.0` 在本地全部收口）**：
- [x] **统一品牌为 `Tedcub Robot`（`v0.8.0`）**：Python 后端、MCP 服务、`studio-app` 聊天台、前端标题/侧栏/关于页、`sop-workspace.yaml`、`README.md` / `README.en.md` 与 `docs/TECHNICAL_REPORT.md` 全链路品牌与版本号统一为 **`Tedcub Robot v0.8.0`**；
- [x] **构建 `Tedcub Robot Bench` 三赛道行业标准微基准（`scripts/benchmark_tedcub_robot.py` → `runs/benchmarks/tedcub_robot_bench.md`）**：
  - **Track 1 长程规划与三组消融（对标 EmbodiedBench，10 Tasks × 3 Groups）**：`Bare Primitive` **0.0% (0/10)** → `Tedcub Harness` **20.0% (2/10)** → `Tedcub Harness + SOP` **70.0% (7/10)**（工具失败率 `52.38% → 16.98%`，零碰撞）；
  - **Track 2 外力扰动注入与未知环境恢复（对标 LIBERO-Pro / RoboCasa，6 Scenarios）**：脊髓反射 / 姿态异常检出率 **100.0% (6/6)**，外力掉物自动重定位恢复通过率 **33.3% (2/6)**（保留真实物理难度，拒绝过拟合放水）；
  - **Track 3 具身治理与抗记忆投毒门禁（对标 EmbodiedGovBench / RoboGuardian）**：四层故障归因准确率 **100.0% (8/8)**、安灯停线精确率/召回率 **100.0% / 100.0% (6/6)**、SOP 抗记忆投毒拦截率 **100.0% (8/8)**、合法经验放行率 **100.0% (4/4)**；落地 6 层 `validate_trail_candidate` 写盘前硬门禁（拦截提示词注入、物理作弊、密钥/PII 泄露、验证失败后误写 `[+]`、安灯停线态误写 `[+]` 及违背 `[x]` 红线）；
- [x] **四形态纯仿真泛化验证**：同一套 `HostController` + `SOP.md v0.3` 已在 4 种异构真物理机体（`so101_arm` 6 轴固定臂、`diff_rover_arm` 差速移动操作车、`scout_lift_arm` 四轮升降操作车、`bionic_quadruped` 12-DOF 仿生四足狗）与 4 个渐进场景（`workbench` / `lab_room` / `home_bedroom` / `rough_terrain`）全链路通过；
- [x] **本地发布级资产与脱敏审计全部就绪（暂缓外发，仅留本地）**：
  - **一键 1080p 双视角对照实录视频脚本**：`scripts/export_comparison_video.py` 实测导出 `runs/videos/tedcub_robot_cold_vs_warm_demo.mp4`（`1920×1080` H.264 / `20fps` / `56.0s` / `1120` 帧 / `4.8MB`，Cold 踩坑 FAIL vs Warm 一次丝滑 PASS 同屏对照）；
  - **双语文档与工程技术报告**：全新撰写中英双语 `README.md` / `README.en.md` 与 `docs/TECHNICAL_REPORT.md`（覆盖 M1–M4 全部实测曲线与可复现命令）；
  - **零 PII / 零个人路径 / 零密钥静态脱敏门禁**：落地 `scripts/audit_release_hygiene.py`，全仓扫描 **62 文件 `fails=0 / warns=0`**，配套 `tests/test_m4_bench_and_governance.py` 全量 `pytest` **44/44 passed**。

---

## 四、 自我迭代总控执行契约（给 RoboCub / 周屿的直接作业协议）

当你（仓内自迭代代理）接到「按开发目标做测试规划 / 猴子测试 / 自我改进」指令时，**严格按以下 6 步闭环推进**：

1. **读账定位**：先核对本文档当前所在阶段（从 **M1** 起依次推进，未过验收门槛不跳过），并读取最新 `runs/tedcub-data/diagnostics/traces.jsonl`、`tool-errors.jsonl` 与 `runs/runtime_logs.jsonl` 汇总当前真实指标。
2. **聚焦 Top 痛点**：按 `fault_layer` 归类，每次迭代只锁定 **2–3 个最高杠杆根因**（优先解决造成报错、卡死、绕远路、Token 暴涨的问题），禁止无依据大重写。
3. **先写测试/性质断言再改代码**：每修一个问题，必须在 `tests/` 追加对应自动化单测或猴子测试性质断言，防止后续迭代回退。
4. **严守工程红线**：
   - 严禁作弊（禁止吸附、瞬移 `qpos`、向 AI 透传真值坐标、放宽 `verifier.py` 判据）；
   - 严禁触碰仓外 `chat-sop-os` 或 `_SOP中枢`；
   - 严禁硬编码 API Key；
   - 保持 MuJoCo 离屏渲染严格在主线程执行。
5. **门禁验证与热升级**：
   - Python 改动必过 `.venv/bin/python -m pytest -q`；
   - 前后端改动必过 `npm run typecheck && npm run build:web && npm run build:server`；
   - 改动同步记录进 `docs/BUGFIX_LOG.md` 与 `docs/CHANGELOG.md`，并更新本文档对应复选框进度；
   - 通过 `tedcub_restart_core` 完成原子自升级生效。
6. **阶段汇报格式**：每完成一轮迭代或猴子测试，直接输出 **「前后指标对比表（通过率 / 步数 / 报错率 / 耗时 / Token）+ 本轮根因修复清单 + 下一步对齐 M1–M4 的具体计划」**，供人类验收官拍板。
