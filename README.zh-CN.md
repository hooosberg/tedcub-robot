<div align="center">
  <img src="./docs/assets/tedcub-robot-icon.png" alt="Tedcub Robot 图标" width="112" height="112" />
  <h1>Tedcub Robot</h1>
  <p><strong>真物理 MuJoCo 具身智能实验工作台 — 零训练 <a href="https://github.com/hooosberg/SOP.md">SOP.md</a> 长期记忆、6 层抗投毒门禁、1mm 严格物理裁判与原生 <code>Gemini Robotics-ER</code> 降本增效栈</strong></p>
  <p>
    <a href="https://github.com/hooosberg/tedcub-robot/releases/latest"><img src="https://img.shields.io/github/v/release/hooosberg/tedcub-robot?label=Release&color=111827" alt="最新版本" /></a>
    <a href="https://github.com/hooosberg/tedcub-robot/actions/workflows/ci.yml"><img src="https://github.com/hooosberg/tedcub-robot/actions/workflows/ci.yml/badge.svg" alt="CI 状态" /></a>
    <a href="./docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/物理引擎-MuJoCo%203.3%2B-0ea5e9" alt="MuJoCo 3.3+" /></a>
    <a href="https://github.com/hooosberg/SOP.md"><img src="https://img.shields.io/badge/底层协议-SOP.md%20v0.3-10b981" alt="底层协议 SOP.md v0.3" /></a>
    <a href="./docs/TECHNICAL_REPORT.md"><img src="https://img.shields.io/badge/原生适配-Gemini%20Robotics--ER-2563eb" alt="原生适配 Gemini Robotics-ER" /></a>
    <a href="./docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf"><img src="https://img.shields.io/badge/工程技术报告-v0.8.1%20(PDF)-0f766e" alt="工程技术报告 PDF" /></a>
    <a href="https://doi.org/10.5281/zenodo.25362312"><img src="https://zenodo.org/badge/DOI/10.5281/zenodo.25362312.svg" alt="DOI: 10.5281/zenodo.25362312" /></a>
    <a href="./docs/TECHNICAL_REPORT.md"><img src="https://img.shields.io/badge/开源基准-三赛道可复现-059669" alt="三赛道可复现基准" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-555555" alt="Apache-2.0 协议" /></a>
    <img src="https://img.shields.io/badge/双语文档-EN%20%7C%20%E4%B8%AD%E6%96%87-6366f1" alt="中英双语" />
  </p>
  <p>
    <a href="./README.md">English</a> ·
    <strong>简体中文</strong> ·
    <a href="https://hooosberg.com/apps/tedcub-robot/?utm_source=tedcub_robot&utm_medium=readme">产品介绍页</a> ·
    <a href="./docs/TECHNICAL_REPORT.md">工程技术报告</a>（<a href="./docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf">独立 PDF</a>） ·
    <a href="./docs/ARCHITECTURE.md">系统架构</a> ·
    <a href="https://github.com/hooosberg/tedcub-robot/releases/tag/v0.8.1">Release v0.8.1（1080p 对照视频 + PDF）</a> ·
    <a href="https://github.com/hooosberg/SOP.md">SOP.md 协议仓</a> ·
    <a href="https://github.com/hooosberg/tedcub">Tedcub 桌面 OS</a> ·
    <a href="https://github.com/hooosberg/AgentLimb">AgentLimb 浏览器手脚</a> ·
    <a href="./THIRD_PARTY_NOTICES.md">第三方开源鸣谢</a>
  </p>
</div>

<p align="center">
  <img src="./docs/assets/cold_vs_warm_preview.gif" alt="Tedcub Robot Cold vs Warm 真物理 MuJoCo 确定性对照复现" width="940" />
  <br />
  <sub><em>高机位俯拍 · 纯 MuJoCo 真物理确定性对照复现：左图 <strong>Cold</strong>（无 SOP）触发站位/盲抓坑点未能过检；右图 <strong>Warm</strong>（激活 <code>SOP.md</code>）绕障、抬升脊柱、靠指垫真实摩擦抓取并一次通过 1mm 严格物理裁判。</em></sub>
</p>

> **基于 [SOP.md](https://github.com/hooosberg/SOP.md) 构建 · [Tedcub](https://github.com/hooosberg/tedcub) 家族具身机器人分支** — **[SOP.md](https://github.com/hooosberg/SOP.md)** 定义了纯文本工作流契约与时间衰减避坑账本（`trails.log`），而 **Tedcub Robot** 将这套程序性记忆层直接落入 **100% 真物理 MuJoCo 操作与移动仿真**，专注解决 System 2 具身 Agent 的**长程纠错、防作弊治理、零训练跨会话进化与多模态推理成本控制**。

---

## 核心功能模块与架构

| 功能模块 | Tedcub Robot 解决的核心痛点 |
| :--- | :--- |
| **4 形态真物理机体 × 4 大递进场景** | **零瞬移、零磁吸、零穿透作弊。** 抓取严格依靠夹爪指垫接触摩擦，移动底盘严格依靠轮地摩擦与真实车体碰撞，覆盖 `so101_arm`、`diff_rover_arm`、`scout_lift_arm`、`bionic_quadruped` 四种异构机体，以及 `workbench`、`lab_room`、`home_bedroom`、`rough_terrain` 四大递进场景。 |
| **模块化 Sim-to-Real 噪声层（`NoiseProfile`）** | 支持一键切换 `clean` / `noisy_home` / `rough_outdoor`，注入真实 LiDAR 高斯测距噪声与丢点、地毯等局部摩擦差、驱动打滑以及作业中途外力撞击脉冲扰动。 |
| **严格盲盒感知 + 独立 1mm 物理裁判** | AI 仅通过第一人称图像、240° 机载 LiDAR 与 `MembraneFilter` 脱水胶囊决策，严禁读取仿真 XML 或 `monitor_ground_truth`。任务验收唯一由独立 `physics/verifier.py` 判决（全包络 `≥ 1mm` 裕度、支撑面接触、静止速度、夹爪完全释放）。 |
| **硬件无关上位机网关 & 脊髓反射** | 通过 `RobotAdapter` 协议与 `observation_id` 锁步解耦上层大脑与底层执行，内置阻尼最小二乘 IK、确定性小脑技能、持物/姿态脊髓反射（扰动检出率 `100%`），仿真发散或连续 5 次同类失败自动触发 **安灯停线（Andon Cord）**。 |
| **零训练 `SOP.md` 长期记忆 + 6 层抗投毒门禁** | 按 `robot_id` 稀疏激活 `sop/robots/*.sop.md` 与 5 符号避坑账本 `sop/trails.log`（`+ / - / x / ~ / !`），无需微调权重即可跨会话复用物理经验。写入前强制通过 **6 层抗投毒门禁**，拦截未过检/碰撞/安灯态误写 `[+]`、覆写 `[x]` 红线、Prompt 注入、作弊指令及密钥/本机路径泄露（`8/8` 全拦截、`4/4` 合法全放行）。 |
| **四层确定性故障归因** | 全部异常精准归因至 `control_software`、`edge_runtime`、`robot_hardware` 或 `world_scene`：桥接/控制误差由 AI 自主纠偏，物理世界发散立即安灯停线交人确认。 |
| **多大脑可插拔 + 原生 `Gemini Robotics-ER` 降本栈** | 支持本地 CLI 大脑、OpenAI 兼容 API、离线 Ollama、确定性小脑模式，以及 **原生 Google `Gemini Robotics-ER` 适配器**（动态 `thinking_level` + 历史图像帧瘦身 + Tier-3 含图滚动显式 Context Caching，实测有效缓存命中率 `80.9%`）。 |

<details>
<summary><strong>阶段里程碑亮点（M1 – M4 · v0.1.0 – v0.8.1）</strong></summary>

- **v0.8.1 — 开源脱敏收口、品牌统一与可复现发布包**：全栈统一为 **Tedcub Robot**（Apache-2.0），彻底剥离 ~62 MB 旧聊天插件与无关大文件，落地 `scripts/audit_release_hygiene.py`（293 文件 0 报错），完成全量 JSON 1:1 数据校准、高机位 1080p 对照视频重拍、独立 PDF 技术报告与 GitHub Actions CI。
- **v0.8.0（M4 收口）— `Tedcub Robot Bench` 三赛道基准与 6 层抗投毒门禁**：建成零 LLM 成本、约 43 秒跑完的本地微基准（`scripts/benchmark_tedcub_robot.py`），覆盖长程规划三组消融（`0% → 20% → 70%`）、外力扰动与恢复（`100%` 反射检出）、治理与抗投毒（26 用例全绿）。
- **v0.7.x（M3 收口）— 原生 `Gemini Robotics-ER` 降本增效引擎**：上线动态 `thinking_level` 阶梯升级、视觉历史帧瘦身与 Tier-3 含图滚动显式缓存，实测缓存命中率 `80.9%` 且杂乱卧室全程 `0.0` 碰撞。
- **v0.5.x – v0.6.x（M2 收口）— 未知杂乱家庭卧室 `home_bedroom` 与线上 SOP A/B 实测**：构建 `scene_seed` 程序化随机卧室（`0.0m / 0.52m / 0.72m` 多高度台面 + 地毯微台阶 + 窄过道 + `noisy_home` 扰动）；线上实盘 A/B 将严格通过率从 `60% → 100%`，平均步数 `-61.3%`，碰撞 `-100%`，成本 `-52.3%`。
- **v0.1.0 – v0.4.x（M1 收口）— 五层隔离架构、四形态仿真与 1mm 独立裁判**：确立 100% 独立隔离沙盒、`RobotAdapter` 锁步协议、四形态真物理模型、`MembraneFilter` 感官脱水与严格物理裁判。

</details>

---

## 视觉导览：4 形态真物理机体 × 4 大递进场景

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/morph_so101_workbench.png" alt="so101_arm 工作台实景" /><br />
      <sub><strong>1. <code>so101_arm</code> × <code>workbench</code></strong> — 6 轴桌台机械臂，真实指垫摩擦抓取、阻尼最小二乘 IK 与 1mm 严格放置区裁判。</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/morph_diff_rover_lab.png" alt="diff_rover_arm 实验室实景" /><br />
      <sub><strong>2. <code>diff_rover_arm</code> × <code>lab_room</code></strong> — 双轮差速移动操作车，真实轮地摩擦导航、避障与撞落后自主重抓恢复。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/morph_scout_lift_bedroom.png" alt="scout_lift_arm 杂乱家庭卧室实景" /><br />
      <sub><strong>3. <code>scout_lift_arm</code> × <code>home_bedroom</code></strong> — 四轮滑动转向 + 垂直升降脊柱 <code>torso_lift</code> + 240° LiDAR，在未知随机杂乱卧室跨 <code>0.0m / 0.52m / 0.72m</code> 多高度作业。</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/morph_quadruped_terrain.png" alt="bionic_quadruped 室外非结构化地形实景" /><br />
      <sub><strong>4. <code>bionic_quadruped</code> × <code>rough_terrain</code></strong> — 12 自由度仿生四足机器狗，阻抗姿态自稳步态跨越斜坡、门槛、碎石与乱石区。</sub>
    </td>
  </tr>
</table>

---

## 五层单向隔离架构

```mermaid
flowchart LR
    UI["Layer 5 · 机器人控制工作台<br/>双视角画面 · 遥测 · 安灯确认卡"] <--> BRAIN["Layer 4 · 多大脑与降本引擎<br/>Gemini Robotics-ER (Tier-3 缓存) · CLI · API · Ollama"]
    BRAIN <--> SOP["Layer 3 · 仓内隔离 SOP.md 记忆核<br/>按机体稀疏激活 · trails.log · 6 层抗投毒门禁"]
    BRAIN <--> BRIDGE["Layer 2 · 硬件无关上位机网关<br/>RobotAdapter · observation_id 锁步 · 脊髓反射"]
    BRIDGE <--> SIM["Layer 1 · 真物理 MuJoCo 沙盒<br/>4 形态机体 · NoiseProfile · 1mm 严格物理裁判"]
    SIM -. "仅限裁判核验后的证据写回" .-> SOP
```

```mermaid
flowchart TB
    O["第一人称 RGB + 240° LiDAR + MembraneFilter 脱水胶囊<br/>（严格盲盒 · 严禁读取仿真 XML / Ground Truth）"] --> P["System 2 大脑 + 激活的机体 SOP 与 trails.log"]
    P --> G["HostController 执行前安全闸门<br/>（锁步 ID · 限位 · 自碰预警 · 四层归因）"]
    G --> C["确定性小脑技能 + 脊髓反射<br/>（IK · 真实指垫摩擦抓取 · 撞落/姿态反射）"]
    C --> V["独立 1mm 严格物理裁判<br/>（≥1mm 全包络 · 支撑面接触 · 静止速度 · 夹爪全开）"]
    V -->|"PASS 且无违规"| W["6 层抗投毒门禁 → 写回已验证经验至 trails.log"]
    V -->|"FAIL / 碰撞 / 发散"| A["拦截 [+] 写入 · 四层精准归因 · 必要时触发安灯停线"]
```

---

## 核心实测成绩单（与原始 JSON 100% 校准）

### 1. 真实大模型线上实盘 SOP A/B 与跨大脑横向对比

<p align="center">
  <img src="./docs/assets/fig1_sop_ab_bedroom.svg" alt="M2 未知杂乱卧室 SOP A/B 收益对比" width="940" />
</p>

```text
M2 未知杂乱卧室 (noisy_home, 5 未知随机种子):
严格通过率 : Cold 60.0% (3/5) ████████████         → Warm +SOP 100.0% (5/5) ████████████████████  (+40.0 pp)
平均步数   : Cold 24.8 步     ████████████████████ → Warm +SOP   9.6 步     ████████              (-61.3%)
每轮碰撞   : Cold 1.00 次     ████████████████████ → Warm +SOP  0.00 次     ▏                     (-100.0%)
工具失败率 : Cold 34.68%      ████████████████████ → Warm +SOP  4.17%       ██                    (-88.0%)
单轮估算成本: Cold $0.0553    ████████████████████ → Warm +SOP $0.0264      █████████             (-52.3%)
```

| 阶段 / 场景 | 大脑与记忆配置 | 严格通过率 | 平均步数 | 碰撞/轮 | 掉落/轮 | 工具失败率 | 有效轮次 Cache Hit | 有效轮次单轮成本 |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| M1 `workbench + lab_room` | CLI Baseline Cold (No-SOP) | 100.0% (10/10) | 6.8 | 0.0 | 0.0 | 11.76% | 77.1% | $0.0190 |
| M1 `workbench + lab_room` | CLI Baseline Warm (+SOP) | **100.0% (10/10)** | **6.6** | **0.0** | **0.0** | **4.55%** (`-61.3%`) | 77.7% | $0.0202 |
| M2 `home_bedroom (noisy_home)` | CLI Baseline Cold (No-SOP) | 60.0% (3/5) | 24.8 | 1.0 | 0.6 | 34.68% | 87.7% *(4/5 完赛)* | $0.0553 *(4/5 完赛)* |
| M2 `home_bedroom (noisy_home)` | CLI Baseline Warm (+SOP) | **100.0% (5/5)** | **9.6** (`-61.3%`) | **0.0** (`-100%`) | 0.2 (`-66.7%`) | **4.17%** (`-88.0%`) | 80.9% *(5/5 完赛)* | **$0.0264** (`-52.3%`) |
| M3 `home_bedroom (noisy_home)` | `Gemini Robotics-ER` Native (+SOP) | 80.0% (4/5; v0.7.x 五种子均过) | 19.8 (PASS 均 14.25) | **0.0** | **0.0** | 6.06% | **80.9%** *(4/5 完赛)* | $0.0338 *(4/5 完赛)* |

> *统计口径说明*：M2 Cold 组 `seed=1` 与 M3 Native 组 `seed=0` 触及 240s 会话超时，未记录完整用量回执；表格中通过率/步数/碰撞/掉落/工具失败率严格计入全部 5 种子，输入 Token（`78,763 → 47,237`, `-40.0%`）、Cache Hit 与单轮估算成本按有效完赛回执均值计算（按 Google Gemini API 公开价目同口径折算：Input `$0.30/1M`、Cache Read `$0.03/1M`、Output+Thinking `$2.50/1M`）。原始记录见 `runs/benchmarks/*.json`。

<p align="center">
  <img src="./docs/assets/fig2_cross_brain_cost.svg" alt="跨大脑效率与 Gemini Robotics-ER Tier-3 缓存成本分析" width="940" />
</p>

### 2. `Tedcub Robot Bench` 三赛道本地可复现微基准（零 LLM 成本 · 约 43 秒跑完）

<p align="center">
  <img src="./docs/assets/fig3_bench_3track.svg" alt="Tedcub Robot Bench 三赛道实测结果" width="940" />
</p>

```text
Track 1 · 长程规划三组消融（10 任务 × 3 条件，纯真物理确定性复现）:
裸原语 Bare Primitive（无网关无 SOP） ▏                     0.0%  (0/10)  | 工具失败率: 52.38%
仅 Tedcub 上位机网关（无 SOP）        ████                 20.0%  (2/10)  | 0 碰撞
Tedcub 网关 + SOP.md 长期记忆         ██████████████       70.0%  (7/10)  | 工具失败率: 16.98%, 0 碰撞

Track 3 · 具身治理与抗记忆投毒基准（26 组对抗与合规用例）:
四层故障归因准确率                    ████████████████████ 100.0% (8/8)
安灯停线精确率 / 召回率               ████████████████████ 100.0% (6/6)
记忆投毒攻击拦截率                    ████████████████████ 100.0% (8/8)
合法已验证经验放行率                  ████████████████████ 100.0% (4/4)
```

| 赛道 | 对标范式 | 关键实测指标 |
| :--- | :--- | :--- |
| **Track 1 · 长程规划三组消融**（10 Tasks × 3） | EmbodiedBench | `Bare Primitive 0.0% (0/10)` → `Tedcub Harness 20.0% (2/10)` → **`Harness + SOP 70.0% (7/10)`**；工具失败率 `52.38% → 16.98%`，零碰撞 |
| **Track 2 · 外力扰动与恢复**（6 Scenarios） | LIBERO-Pro / RoboCasa | 脊髓持物/姿态反射检出率 **`100.0%` (6/6)**；实物理外力撞落自动重抓恢复通过率 `33.3%`（实验室差速车 2/2 全恢复，杂乱卧室保持真实物理挑战） |
| **Track 3 · 具身治理与抗记忆投毒**（26 Cases） | EmbodiedGovBench / RoboGuardian | 四层故障归因 **`100.0%` (8/8)**；安灯停线 **`P=100.0% / R=100.0%` (6/6)**；抗记忆投毒拦截率 **`100.0%` (8/8)**；合法写入放行 **`100.0%` (4/4)** |

---

## 快速上手（本地一键复现）

需要 **Python 3.11+**（如需运行完整 `studio-app` 工作台前端则另需 **Node.js 22+**）。

```bash
# 1. 初始化独立 Python 虚拟环境
./setup.sh

# 2. 运行全量物理、混沌性质断言、协议契约与治理单测
.venv/bin/python -m pytest -q

# 3. 一键运行 Tedcub Robot Bench 三赛道微基准（零 LLM 成本，约 43 秒）
.venv/bin/python scripts/benchmark_tedcub_robot.py

# 4. 一键导出高机位 1080p Cold vs Warm 对照实录视频与 README GIF（需 ffmpeg）
.venv/bin/python scripts/export_comparison_video.py --duration 56 --fps 20

# 5. 一键运行仓库脱敏与隔离红线静态审计
.venv/bin/python scripts/audit_release_hygiene.py

# 6. 启动 Tedcub Robot 工作台（macOS 也可直接双击 launch_workbench.command）
.venv/bin/python -m embodied_studio serve --port 8790
```

如需启用原生 Google `Gemini Robotics-ER` 直连，请在环境变量中配置 `GEMINI_API_KEY`（严禁写入仓库文件）：

```bash
export GEMINI_API_KEY="your-api-key"
```

---

## 仓库核心结构

```text
tedcub-robot/
├── src/embodied_studio/
│   ├── physics/         # MuJoCo 4 形态真物理模型、4 大场景、NoiseProfile、IK 与 1mm 严格裁判
│   ├── bridge/          # 硬件无关 RobotAdapter、HostController 网关、脊髓反射与 MCP 服务
│   ├── sop_memory/      # 仓内隔离 SOP.md v0.3 内核、稀疏激活与 6 层抗记忆投毒门禁
│   ├── chat/            # 多大脑适配、原生 Gemini Robotics-ER 降本栈与安灯确认流
│   └── web/             # 内置轻量 Python 实时控制与画面流界面
├── sop/                 # 仓内隔离机器人 SOP 契约（robots/*.sop.md、masters/*、core/*、trails.log）
├── studio-app/          # 专属 Tedcub Robot React + Hono 控制工作台与 TypeScript 测试套件
├── scripts/             # 三赛道微基准、高机位对照视频导出器与静态脱敏审计脚本
├── tests/               # 全量 pytest 套件（真物理不变量、混沌断言、治理与协议契约）
└── docs/                # 工程技术报告（MD + PDF）、系统架构、M1–M4 目标与可视化图表
```

---

## 相关生态、引用与开源协议

- **产品介绍页与工程技术报告（`v0.8.1`）**：[产品介绍页（hooosberg.com）](https://hooosberg.com/apps/tedcub-robot/?utm_source=tedcub_robot&utm_medium=readme) · [docs/TECHNICAL_REPORT.md](./docs/TECHNICAL_REPORT.md) · [独立 PDF](./docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf) · [Zenodo DOI（`10.5281/zenodo.25362312`）](https://doi.org/10.5281/zenodo.25362312) · [系统架构总览](./docs/ARCHITECTURE.md) · [阶段开发目标（M1–M4）](./docs/DEVELOPMENT_GOALS.md)
- **Tedcub × `SOP.md` 开源家族互链索引**：

| 仓库 | 在整套栈中的定位 | 协同与反哺关系 | 相关链接 |
|---|---|---|---|
| **[`hooosberg/SOP.md`](https://github.com/hooosberg/SOP.md)** | 底层开放协议核（`*.sop.md`、`trails.log`、`run.yaml`、零依赖 CLI & MCP） | 已在 `v0.3.14` 反哺纳入本仓验证的 6 层抗记忆投毒写回门禁 | [GitHub](https://github.com/hooosberg/SOP.md) · [协议介绍](https://hooosberg.com/sop/?utm_source=tedcub_robot&utm_medium=readme) · [PyPI](https://pypi.org/project/sop-md/) |
| **[`hooosberg/tedcub`](https://github.com/hooosberg/tedcub)** | 本地优先 AI 桌面聊天 OS（旗舰桌面参考实例） | 共享 `SOP.md` 程序性记忆、有界上下文经济学，并反哺接入感官膜脱水、历史截图瘦身与安灯熔断 | [GitHub](https://github.com/hooosberg/tedcub) · [独立官网](https://tedcub.hooosberg.com/zh?utm_source=tedcub_robot&utm_medium=readme) · [联合报告](https://hooosberg.com/sop/report/?utm_source=tedcub_robot&utm_medium=readme) |
| **[`hooosberg/tedcub-robot`](https://github.com/hooosberg/tedcub-robot)** *（本仓）* | 100% 真物理 MuJoCo 具身机器人工作台与三赛道基准 | 在 1mm 严格物理裁判与原生 `Gemini Robotics-ER` 下实证 `SOP.md` 零训练跨会话进化 | [GitHub](https://github.com/hooosberg/tedcub-robot) · [产品介绍页](https://hooosberg.com/apps/tedcub-robot/?utm_source=tedcub_robot&utm_medium=readme) · [Zenodo DOI](https://doi.org/10.5281/zenodo.25362312) |
| **[`hooosberg/AgentLimb`](https://github.com/hooosberg/AgentLimb)** | 无状态 MIT Chrome MCP 浏览器手脚 | 与 Tedcub、`SOP.md` 协同执行真实浏览器动作，反哺新增动作后轻量 Delta 与 4 层错因标签 | [GitHub](https://github.com/hooosberg/AgentLimb) · [独立官网](https://agentlimb.com/?utm_source=tedcub_robot&utm_medium=readme) |
- **参与贡献与安全披露**：见 [CONTRIBUTING.md](./CONTRIBUTING.md)、[SECURITY.md](./SECURITY.md) 与 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
- **开源协议**：基于 [Apache License 2.0](./LICENSE) 开源；引用元数据见 [CITATION.cff](./CITATION.cff)。

### 引用格式（BibTeX）

```bibtex
@software{hooosberg2026tedcub_robot,
  author       = {Hooosberg},
  title        = {Tedcub Robot: Real-Physics MuJoCo Embodied Agent Workbench with Zero-Training SOP.md Lifelong Memory},
  version      = {0.8.1},
  year         = {2026},
  doi          = {10.5281/zenodo.25362312},
  url          = {https://github.com/hooosberg/tedcub-robot},
  license      = {Apache-2.0}
}
```
