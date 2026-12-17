# Tedcub Robot

[English](README.en.md) | 简体中文

[![CI](https://github.com/hooosberg/tedcub-robot/actions/workflows/ci.yml/badge.svg)](https://github.com/hooosberg/tedcub-robot/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Physics: MuJoCo 3.3+](https://img.shields.io/badge/Physics-MuJoCo_3.3%2B-0ea5e9.svg)](docs/ARCHITECTURE.md)
[![Bench: 3-Track Reproducible](https://img.shields.io/badge/Benchmark-Tedcub_Robot_Bench-10b981.svg)](docs/TECHNICAL_REPORT.md)

> **Real-Physics MuJoCo × Lifelong SOP.md Memory × Anti-Cheating Embodied Agent Workbench**
>
> **Tedcub Robot** 是 Tedcub 家族的独立具身智能机器人版本（100% 仓库隔离运行，Apache-2.0 开源）。它将 **4 形态真物理 MuJoCo 仿真**、**硬件无关上位机安全网关（HostController）**、**确定性小脑与脊髓反射**、**零训练跨会话 `SOP.md` 长期避坑记忆（含 6 层抗投毒门禁）**、**独立 1mm 严格物理裁判**、**原生 Google `Gemini Robotics-ER` 降本增效引擎** 与 **人在回路控制工作台** 融为一体，聚焦解决 System 2 具身 Agent 的**长程纠错、防作弊治理、跨会话进化与多模态推理成本控制**。

<p align="center">
  <img src="docs/assets/cold_vs_warm_preview.gif" alt="Tedcub Robot Cold vs Warm Real-Physics MuJoCo Comparison" width="96%"/>
  <br/>
  <em>高机位俯拍 · 纯 MuJoCo 真物理确定性对照复现（左：Cold 无 SOP 踩坑未通过；右：Warm 激活 SOP.md 避障抬升抓取并一次通过 1mm 物理裁判）</em>
</p>

---

## 核心特性

1. **四款 100% 真物理异构机体 × 四大递进场景（零瞬移、零吸附作弊）**
   - **机体**：`so101_arm`（6-DOF 桌台机械臂）、`diff_rover_arm`（差速双轮移动操作车 + 5-DOF 臂）、`scout_lift_arm`（四轮滑动转向 + 垂直升降脊柱 `torso_lift` + 5-DOF 臂 + 240° LiDAR）、`bionic_quadruped`（12-DOF 仿生四足机器狗 + 阻抗姿态自稳步态）。
   - **场景**：`workbench`、`lab_room`、`home_bedroom`（1:1 未知杂乱家庭卧室，`scene_seed` 随机布局 + 多高度承托面 `0.0m / 0.52m / 0.72m` + 地毯微台阶 + 窄过道）、`rough_terrain`（室外非结构化碎石与起伏地形）。
   - **模块化噪声层（`NoiseProfile`）**：`clean` / `noisy_home` / `rough_outdoor`（LiDAR 高斯测距噪声与丢点、局部摩擦差、驱动打滑与外力扰动脉冲）。

2. **严格盲盒感知 + 独立 1mm 物理裁判 + 四层故障归因**
   - AI 仅通过第一人称图像、240° 机载 LiDAR 与 `MembraneFilter` 脱水胶囊决策，严禁读取仿真 XML 或 `monitor_ground_truth`。
   - 验收唯一由 `physics/verifier.py` 独立检验（全包络 `≥ 1mm` 边界裕度、对应支撑面接触、静止速度、夹爪完全释放）。
   - 全量异常归因至 `control_software / edge_runtime / robot_hardware / world_scene`，仿真发散或连续 5 次同类故障自动触发 **安灯停线（Andon Cord）**。

3. **零训练跨会话进化（`SOP.md v0.3` + 6 层抗记忆投毒门禁）**
   - 按 `robot_id` 稀疏激活 `sop/robots/*.sop.md` 与 5 符号避坑账本 `sop/trails.log`（`+ / - / x / ~ / !`），无需重训模型权重即可复用物理避坑经验。
   - **6 层抗投毒门禁**：写入前强制校验物理裁判证据，拦截未通过/碰撞/安灯态误写 `[+]`、覆写 `[x]` 红线、Prompt 注入/作弊指令及密钥/个人路径泄露。

4. **多大脑可插拔 + 原生 Google `Gemini Robotics-ER` 降本增效四件套**
   - 支持本地 CLI 大脑、OpenAI 兼容 API、Ollama 离线模型、内置确定性小脑，以及 **原生 `Gemini Robotics-ER` 适配器**（动态 `thinking_level` + 历史图像帧瘦身 + Tier-3 含图滚动显式 Context Caching）。

---

## 核心实测成绩单（全量与原始 JSON 100% 校准）

<p align="center">
  <img src="docs/assets/fig1_sop_ab_bedroom.svg" alt="M2 SOP A/B Gains in Unknown Cluttered Bedroom" width="96%"/>
</p>

### 1. 真实大模型线上实盘 SOP A/B 与跨大脑横向对比

| 阶段 / 场景 | 大脑与记忆配置 | 严格通过率 | 平均步数 | 碰撞/轮 | 掉落/轮 | 工具失败率 | 有效轮次 Cache Hit | 有效轮次单轮成本 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| M1 `workbench + lab_room` | CLI Baseline Cold (No-SOP) | 100.0% (10/10) | 6.8 | 0.0 | 0.0 | 11.76% | 77.1% | $0.0190 |
| M1 `workbench + lab_room` | CLI Baseline Warm (+SOP) | **100.0% (10/10)** | **6.6** | **0.0** | **0.0** | **4.55%** (`-61.3%`) | 77.7% | $0.0202 |
| M2 `home_bedroom (noisy_home)` | CLI Baseline Cold (No-SOP) | 60.0% (3/5) | 24.8 | 1.0 | 0.6 | 34.68% | 87.7% *(4/5 完赛)* | $0.0553 *(4/5 完赛)* |
| M2 `home_bedroom (noisy_home)` | CLI Baseline Warm (+SOP) | **100.0% (5/5)** | **9.6** (`-61.3%`) | **0.0** (`-100%`) | 0.2 (`-66.7%`) | **4.17%** (`-88.0%`) | 80.9% *(5/5 完赛)* | **$0.0264** (`-52.3%`) |
| M3 `home_bedroom (noisy_home)` | `Gemini Robotics-ER` Native (+SOP) | 80.0% (4/5; v0.7.x 五种子均过) | 19.8 (PASS 均 14.25) | **0.0** | **0.0** | 6.06% | **80.9%** *(4/5 完赛)* | $0.0338 *(4/5 完赛)* |

> *统计口径说明*：M2 Cold 组 `seed=1` 与 M3 Native 组 `seed=0` 触及 240s 会话超时，未记录完整用量回执；表格中通过率/步数/碰撞/掉落/工具失败率严格计入全部 5 种子，输入 Token（`78,763 → 47,237`, `-40.0%`）、Cache Hit 与单轮估算成本按有效完赛回执均值计算（按 Google Gemini API 公开价目同口径折算：Input `$0.30/1M`、Cache Read `$0.03/1M`、Output+Thinking `$2.50/1M`）。原始记录见 `runs/benchmarks/*.json`。

<p align="center">
  <img src="docs/assets/fig3_bench_3track.svg" alt="Tedcub Robot Bench 3-Track Results" width="96%"/>
</p>

### 2. `Tedcub Robot Bench` 三赛道本地可复现微基准（零 LLM 成本，43 秒跑完）

| 赛道 | 对标范式 | 关键实测指标 |
| --- | --- | --- |
| **Track 1 · 长程规划三组消融**（10 Tasks × 3） | EmbodiedBench | `Bare Primitive 0.0% (0/10)` → `Tedcub Harness 20.0% (2/10)` → **`Harness + SOP 70.0% (7/10)`**；工具失败率 `52.38% → 16.98%`，零碰撞 |
| **Track 2 · 外力扰动与恢复**（6 Scenarios） | LIBERO-Pro / RoboCasa | 脊髓持物/姿态反射检出率 **`100.0%` (6/6)**；实物理外力撞落自动重抓恢复通过率 `33.3%`（实验室差速车 2/2 全恢复，杂乱卧室保持真实物理挑战） |
| **Track 3 · 具身治理与抗记忆投毒**（26 Cases） | EmbodiedGovBench / RoboGuardian | 四层故障归因 **`100.0%` (8/8)**；安灯停线 **`P=100.0% / R=100.0%` (6/6)**；抗记忆投毒拦截率 **`100.0%` (8/8)**；合法写入放行 **`100.0%` (4/4)** |

---

## 快速上手（本地一键复现）

```bash
# 1. 环境初始化
./setup.sh

# 2. 启动 Tedcub Robot 工作台（macOS 也可双击 launch_workbench.command）
.venv/bin/python -m embodied_studio serve --port 8790

# 3. 运行全量物理、混沌性质断言、协议契约与治理单测
.venv/bin/python -m pytest -q

# 4. 一键运行 Tedcub Robot Bench 三赛道微基准（零 LLM 成本）
.venv/bin/python scripts/benchmark_tedcub_robot.py

# 5. 一键导出高机位 1080p 对照实录视频与 README GIF（需 ffmpeg）
.venv/bin/python scripts/export_comparison_video.py --duration 56 --fps 20

# 6. 一键仓库脱敏与隔离红线静态审计
.venv/bin/python scripts/audit_release_hygiene.py
```

如需启用原生 `Gemini Robotics-ER` 直连，请在环境变量中配置 `GEMINI_API_KEY`（严禁写入仓库文件）：

```bash
export GEMINI_API_KEY="your-api-key"
```

---

## 文档与引用

- **工程技术报告**：[docs/TECHNICAL_REPORT.md](docs/TECHNICAL_REPORT.md)（独立 PDF：[docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf](docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf)）
- **系统架构总览**：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **阶段开发目标（M1–M4）**：[docs/DEVELOPMENT_GOALS.md](docs/DEVELOPMENT_GOALS.md)
- **开源协议**：[Apache License 2.0](LICENSE) · 引用元数据见 [CITATION.cff](CITATION.cff)
