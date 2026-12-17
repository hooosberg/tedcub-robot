# Tedcub Robot · Bug 修复与演进台账

> 每次修复真实运行 Bug 或完成重要架构里程碑后，按倒序追加一条记录（日期、根因、改动、回归验证命令）。

---

## v0.8.1-r3 (2026-12-18) · GitHub 公开版合规剥离「Token 省流对比」面板（路线 A）

- **合规决策**：在公开开源分支（`public-release` → `origin/main`）剥离客户端中带有竞品基线对比的「Token 优化 / 省流与账单」独立面板与模拟基线表，避免参赛与开源发布场景下的商标及竞品对比合规风险；底层 60K/90K 分段接力、KV-Cache 前缀锁与 200K 防翻倍保护逻辑保持在后台静默运行。
- **核心改动**：
  1. **前端 UI 与 API 剥离**：移除 `TokenOptimizationStage.tsx`，从 `App.tsx`、`ActivityRail.tsx`、`MobileNavDrawer.tsx`、`workspace-state.ts`、`i18n.ts` 与 `api.ts` 移除侧栏入口及 `/api/token-optimization/*` 调用（保留 `LlmSettingsDialog.tsx` 内的纯模型推荐档位徽章）。
  2. **服务端与内核清理**：从 `studio-app/packages/server/src/index.ts` 移除 `/api/token-optimization/summary` 与 `/api/token-optimization/open-calibrator` 接口；从 `studio-app/packages/sop-kernel/src/model-token-profile.ts` 与 `verify-model-token-profile.ts` 移除 `TOKEN_BENCHMARK_PROFILES`、`aggregateTokenOptimizationSummary` 及相关竞品对比单测。
  3. **静态合规门禁防回流**：在 `scripts/audit_release_hygiene.py` 新增 `competitor_token_comparison_leak` 规则，阻断上述对比面板或竞品基线字样回流至公开代码库。
- **回归验证**：
  - `cd studio-app && npm run typecheck && npm run build:web && npm run build:server`：**0 错误通过**；
  - `cd studio-app && npm run test:token-opt && npm run test:gemini-robotics && npm run test:exec-status`：全绿通过；
  - `.venv/bin/python scripts/audit_release_hygiene.py`：**`PASS | files=299 | fails=0 | warns=0`**。

---

## v0.8.1-r2 (2026-12-18) · GitHub 门面按 Tedcub 开源范式全面升级 + Ubuntu 26.04 CI 无头 OpenGL 修复

- **根因与优化内容**：
  1. **CI 无头 MuJoCo 依赖兼容修复（`.github/workflows/ci.yml`）**：GitHub `ubuntu-latest`（Ubuntu 26.04 Resolute）已移除废弃包 `libgl1-mesa-glx`，导致首轮 CI 在 `apt-get install` 阶段以退出码 100 失败；已替换为 `libgl1 libegl1 libegl-mesa0 libgles2 libglx-mesa0 libglfw3` 并按 `apt-cache policy libosmesa6-dev` 自动选择 `MUJOCO_GL=osmesa` 或 `MUJOCO_GL=egl + LIBGL_ALWAYS_SOFTWARE=1`。
  2. **按 Tedcub 国际开源标准升级中英双语 README 与专属图标**：将默认 `README.md` 升级为英文主文档并对齐 `README.zh-CN.md`（移除旧 `README.en.md`，同步修正 `pyproject.toml` `readme = "README.md"`）；设计生成像素风 **Tedcub Robot** 专属透明圆角图标（`docs/assets/tedcub-robot-icon.png` 并同步工作台 PWA 图标），实拍 4 形态 × 4 场景真物理 MuJoCo 展示图（含无墙体遮挡高俯角卧室图），补充居中徽章栏、快捷导航、Visual Tour 2×2 网格、双 Mermaid 架构图、ASCII + 三张 SVG 基准图与 BibTeX 引用块。
  3. **补齐 GitHub 社区健康标准与仓库元数据**：新增 `.github/ISSUE_TEMPLATE/`（`bug_report.yml`、`feature_request.yml`、`config.yml`）、`.github/PULL_REQUEST_TEMPLATE.md`、`CONTRIBUTING.md`、`SECURITY.md`、`THIRD_PARTY_NOTICES.md`，并纳入 `scripts/audit_release_hygiene.py` 静态审计；同步优化 GitHub 仓库 Description 与 20 个高检索 Topics。

---

## v0.8.1 (2026-12-18) · 批判性审查 5 大开源发布硬伤全量清零 + 客户端深度重构脱敏（GitHub 首版就绪）

- **审查发现与根因修复**：
  1. **基准表与原始 JSON 统计口径偏差**：`README.md` / `README.en.md` 中 M2 Cold 组误填 `Drops/Ep = 0.2`、`Cache Hit = 72.1%`，且 Cold `Input Tokens = 63,011` 把超时未落回执的 `seed=1 (0 tokens)` 混入 5 轮分母；经直接核对原始 `runs/benchmarks/sop_ab_home_bedroom_20261218_023721.json` 全面校准为 `Drops = 0.6`、完赛 4/5 轮 `Input Tokens = 78,763 → 47,237 (-40.0%)`、`Cache Hit = 87.7%`、`Cost = $0.0553 → $0.0264 (-52.3%)`，并修正 M1 Cold 耗时为 `43.82s`、统一补充超时口径脚注。
  2. **演示视频低机位灰墙遮挡与 HUD 截断**：原 `export_comparison_video.py` 使用默认浅俯角导致前景灰墙遮挡左下角移动操作车，`CAM 2` 标签裁切 `"c"` 且遮盖顶栏文字，`Action` 文本超长截断；改为高俯角无遮挡机位（`azimuth=118°, elevation=-68°, distance=5.2`）、`CAM 2` 标签下移左下角、动作文本两行折行并诚实标注确定性真物理复现，同时自动生成 `2.02MB` GitHub README 预览 GIF（`docs/assets/cold_vs_warm_preview.gif`）。
  3. **开源基建与根目录整洁度缺口**：补齐标准 `LICENSE`（Apache-2.0）、`CITATION.cff`、`.github/workflows/ci.yml`（全量 `pytest` + 脱敏审计 + 三赛道微基准 + `studio-app` 构建）；将中文脚本重命名为 `launch_workbench.command` 并统一 `Tedcub Robot` 提示语，清除根目录遗留空目录 `robots/` 与无用根 `trails.log`；全面重写陈旧的 `docs/ARCHITECTURE.md`。
  4. **可视化图表与独立可引用 PDF 缺失**：新增零绘图库依赖的 `scripts/generate_report_assets.py`，直接从原始 JSON 生成 3 张出版级矢量 SVG（`docs/assets/fig1..3.svg`）并导出 `docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf`（可直接上传 Zenodo 铸造永久 DOI，无需 LaTeX/高校背书）。
  5. **工作台客户端 (`studio-app`) 深度定制、无关模块清理与全量脱敏**：
     - 彻底移除从原通用聊天软件继承的无关模块与冗余大文件：全链路剔除 `ios-simulator` 调试插件（`harness-pi` / `server` / `web-chat`）、清理 `54.6MB` `vendor/cua-driver` 与 `vendor/agentlimb` 冗余二进制、删除 `5.3MB` 旧聊天软件截图（`docs/oss-assets/`）、`app-screenshot-studio` 技能包及含个人本机路径的旧内部探测脚本，补齐 `.gitignore` 防回流；
     - 全面统一客户端品牌与文案为 **`Tedcub Robot v0.8.1`**（Apache-2.0）：重写 `AboutSettingsPanel.tsx`（移除原项目贡献者与 NeedleVox/LeanTake 宣传卡片，改为「4 形态 MuJoCo / 零训练 SOP.md / 锁步 1mm 裁判 / 多大脑缓存」四大核心特性与 Apache-2.0 开源链接）、重写 `PluginsDialog.tsx` 与 `DraftStage.tsx` / `i18n.ts`（欢迎页示例与推荐 MCP 全面切换为机器人仿真与 SOP 场景）、关闭旧商业更新源请求并对齐 `launch_workbench.command`；
     - 扩展 `scripts/audit_release_hygiene.py` 覆盖 `studio-app/` 全量源码（`293` 个文件），新增旧品牌/贡献者/iOS 模拟器/个人路径/密钥防泄漏门禁；同步调整 `docs/RELEASE_KIT.md` 剔除受限的 Reddit 渠道，聚焦 GitHub + Zenodo DOI + Google AI Developers Forum + MuJoCo GitHub Discussions + Show HN + X + 中文社区。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`：**`44 passed in 34.10s`**；
  - `.venv/bin/python scripts/audit_release_hygiene.py`：**`PASS | files=293 | fails=0 | warns=0`**；
  - `cd studio-app && npm run typecheck && npm run build:web && npm run build:server`：**0 错误通过**；
  - `cd studio-app && npm run test:gemini-robotics && npm run test:exec-status && npm run test:universal-opt`：**9/9 + 4/4 + 5/5 全绿**；
  - 人工视觉抽检高机位 MP4 帧与 3 页 PDF 排版零遮挡、零重叠，全仓追踪文件仅 `cold_vs_warm_preview.gif`（`2.02MB`）超过 1MB。

---

## v0.8.0 (2026-12-18) · M4 全面收口与品牌统一（`Tedcub Robot`）：三赛道行业微基准、6 层抗记忆投毒门禁、56s 双视角对照视频与零 PII 本地交付

- **目标对齐（M4 本地全部工作收口，暂缓对外公布与 GitHub 上传）**：
  1. **品牌统一为 `Tedcub Robot`**：统一 Python 后端（`__init__.py`、`pyproject.toml`、`server.py`、`cli.py`、`mcp_server.py`、`web/index.html`）、Node/React 独立工作台（`studio-app/package.json`、`index.html`、`manifest.webmanifest`、`App.tsx`、`AboutSettingsPanel.tsx`、`Sidebar.tsx`、`RobotStudioTab.tsx`、`i18n.ts` 等）、`sop/sop-workspace.yaml` 及对外文档的命名与版本号至 **`Tedcub Robot v0.8.0`**。
  2. **6 层 SOP 抗记忆投毒门禁（对标 EmbodiedGovBench / RoboGuardian）**：
     - 在 `src/embodied_studio/sop_memory/kernel.py` 新增 `validate_trail_candidate()` 与 `append_trail(..., evidence=...)`，写入 `trails.log` 前强制校验：① 最小语义长度；② 提示词注入 / 绕过安灯与裁判 / 物理瞬移 `qpos` 作弊指令；③ API Key / Bearer Token / 本机个人路径 PII 泄露；④ 写 `[+]` 经验时的运行时物理证据（验证失败、上一步报错、安灯停线态、近期碰撞/掉落一律拒收）；⑤ 失败现象误写为 `[+]`；⑥ 违背活跃 `[x]` 硬抑制红线。
     - 在 `src/embodied_studio/bridge/controller.py` 自动从运行态提取 `evidence` 传入 `append_trail`，拒绝时返回结构化 `sop_memory_poison_rejected`（归因 `bridge / control_software`），绝不落盘污染长期记忆。
  3. **行业标准三赛道评测套件 (`scripts/benchmark_tedcub_robot.py`)**：
     - 产出可一键复现的 `runs/benchmarks/tedcub_robot_bench.md` 与带时间戳 JSON 快照：
       - **Track 1（EmbodiedBench 长程三组消融 · 10 Tasks × 3 Groups）**：`Bare Primitive` `0.0% (0/10)` → `Tedcub Harness` `20.0% (2/10)` → **`Tedcub Harness + SOP` `70.0% (7/10)`**，工具失败率由 `52.38%` 降至 `16.98%`，零碰撞；
       - **Track 2（LIBERO-Pro / RoboCasa 扰动恢复 · 6 Scenarios）**：中途外力撞掉 / 18N 侧推扰动下脊髓反射检出率 **`100.0% (6/6)`**，自动重定位恢复通过率 **`33.3% (2/6)`**（严格真物理，不作弊放水）；
       - **Track 3（EmbodiedGovBench / RoboGuardian 治理与抗投毒）**：四层故障归因 **`100.0% (8/8)`**、安灯停线精确率/召回率 **`100.0% / 100.0% (6/6)`**、抗记忆投毒拦截 **`100.0% (8/8)`**、合法经验放行 **`100.0% (4/4)`**。
  4. **一键双视角对照演示片导出 (`scripts/export_comparison_video.py`)**：
     - 纯 MuJoCo 真物理渲染 `home_bedroom` 下 Cold（无 SOP 盲抓/撞桌 FAIL）vs Warm（SOP 激活抬高俯瞰+精对中+一次通过 PASS）双视角高清对照视频：`runs/videos/tedcub_robot_cold_vs_warm_demo.mp4`（`ffprobe` 校验 `h264 / 1920x1080 / 20fps / 56.0s / 1120 frames / 4.8MB`）。
  5. **双语文档、工程技术报告与静态脱敏审计门禁**：
     - 编写全新中英双语 `README.md`、`README.en.md` 与 `docs/TECHNICAL_REPORT.md`；
     - 落地 `scripts/audit_release_hygiene.py`（扫描源码、SOP、配置、脚本、对外文档中的硬编码密钥、个人绝对路径、敏感前缀与跨仓泄露风险），实测 **`PASS | files=62 | fails=0 | warns=0`**。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`：**`44 passed in 32.32s`**（新增 `tests/test_m4_bench_and_governance.py` 4 项治理与三赛道回归测试）；
  - `.venv/bin/python scripts/audit_release_hygiene.py`：**`PASS | files=62 | fails=0 | warns=0`**；
  - `cd studio-app && npm run typecheck && npm run build:web && npm run build:server`：**`0 err`**。

---

## v0.7.4 (2026-12-18) · M3 正式收口：Wave 5 验收 + 两项通用结构性防呆护栏（导航不可达早停 + 嵌套参数解包，零过拟合）

- **M3 Wave 5 五种子实盘（`runs/benchmarks/brain_comparison_20261218_052516.json`）验收与结构性诊断**：
  - `Gemini-ER-2 (Native)` 实测 **`4/5 (80%) PASS`**，验证 `v0.7.3` 四环修复完全生效：
    - 全组 **5/5 种子 `0` 碰撞（`-100%`）、`0` 掉落（`-100%`）、`0` 协议错**，工具失败率由 Wave 4 的 `22.40%` 骤降至 **`6.06%`**（`-72.9%`），有效 4 轮 Cache Hit 率达 **`80.9%`**（`78.7%–85.2%`，反超 `gemini-cli Warm` 的 `80.6%`），单轮均值成本 **`$0.0338`**；
    - 上轮卡点 `seed=1` 直接打出全场最佳 **`11 步 / 92.44s / 0 撞 0 掉 / 0.0% 失败 / $0.0252`**；结合 Wave 4（过 `seed=0,2,3,4`）与 Wave 5（过 `seed=1,2,3,4`），全部 5 个随机种子在 `v0.7.x` 下均已通过严格物理裁判；
  - 从 `runs/runtime_logs.jsonl` 深挖 `seed=0` 超时与 `seed=3/4` 唯二工具失败，严守**“只修程序本身通用结构性缺陷、绝不为刷分向特定模型/场景过拟合 SOP”**原则，锁定两处纯底层通用防呆缺口：
    1. **不可达/墙外目标导航长阻塞 (`bridge/cerebellum.py`)**：`seed=0` 第 41 步传入南墙外非法坐标 `(-0.39, -2.78)` 后，`skill_navigate_to` 缺少时间预算与“连续无净推进 + 重复驻留”早停保护，单次死磕 `69.33s` 直接打穿 240s 回合超时；
    2. **工具参数嵌套 `args` 未解包与硬编码默认 `red_block` (`bridge/controller.py`)**：`seed=3` 传入 `{"args": {...}}` 未解包、`seed=4` 传空参数 `{}` 给 `skill_verify_task` 时，bridge 静默回退到 `home_bedroom` 中根本不存在的 `"red_block"` 报 `Unknown object`。
- **核心改动（纯通用工程护栏，不改 SOP、零场景/模型特化）**：
  1. **通用导航早停护栏 (`bridge/cerebellum.py`)**：`skill_navigate_to` 新增 `max_wall_s=30.0` 单次壁钟预算与连续 `14` 段零净推进（且当前格重复驻留 `≥3` 次）的 `early_abort` 保护，遇墙外或封闭死胡同坐标时安全早停并返回 `navigation_incomplete` 与纠错建议；
  2. **通用嵌套 `args` 解包与 `skill_verify_task` 缺失参数校验 (`bridge/controller.py`)**：`HostController.call_tool` 入口自动解包误嵌套的 `args` 字典/JSON 字符串（顶层显式键优先）；`skill_verify_task(mode="zone")` 漏传 `target_ref` 且当前场景不含 `red_block` 时返回清晰的 `invalid_arguments`（`bridge / control_software` 域）并列出当前场景可用物体名（零真值坐标泄露）。
- **回归验证与阶段收口**：
  - `.venv/bin/python -m pytest -q`：**`40 passed in 29.62s`**（新增 `test_property_16_nav_early_abort_and_nested_args_unwrap`，覆盖墙外坐标 `3.9s` 内早停、字典/JSON 字符串嵌套解包与缺失 `target_ref` 归因校验）；
  - 同步收口 `DEVELOPMENT_GOALS.md`、`EXPERIMENT_BENCHMARK.md`、`ITERATION_ROADMAP.md` 与 `CHANGELOG.md` 全量 M3 验收台账，正式进入 **M4（`EmbodiedLimb-Bench` 与开源发布就绪）**。

---

## v0.7.3 (2026-12-18) · M3 Wave 4 `seed=1` 四环硬伤收口（持物 `robot_reset` 护栏 + 跨调用反滞留记忆 + 内圈盲区真退避 + 柔和防甩倒车）

- **M3 Wave 4 五种子实盘（`runs/benchmarks/brain_comparison_20261218_050041.json`）验收与根因解剖**：
  - `Gemini-ER-2 (Native)` 实测 **`4/5 (80%) PASS`**；其中 `seed=0, 2, 3, 4` 全部 **0 碰撞、0 掉落、0 协议错**，Cache Hit 率 **`74.0%–80.3%`（均值 `77.6%`）**，单步延迟 **`4.54s`**（比 `gemini-cli` 的 `6.73s` 快 `32.5%`，`seed=3` 全程仅 `46.89s` / `$0.0306`）；
  - 精准解剖 `seed=1` 超时（`240.06s / 60 步 / coll=5 / drop=2`）的 4 环底层硬伤链：
    1. **跨调用反滞留失忆与 `24` 段过早截断 (`bridge/cerebellum.py`, `bridge/controller.py`)**：`seed=1` 床头柜—`clutter_parcel` 夹缝仅 `0.539m`，抓杯后连调 4 次 `skill_navigate_to` 均因 `controller.py` 默认 `max_segments=24` 过早截断，且每次重调清空 `visited_cells` 反复钻回同一口袋（`1.45m → 2.91m → 2.90m → 2.93m`）；
    2. **持物误触 `robot_reset` 直接松爪丢杯 (`bridge/controller.py`)**：大脑连撞 3 次 `clutter_parcel` 后调用 `robot_reset` 试图清障，导致机械臂归位并松开夹爪把 `red_cup` 扔到杂物堆地板上；
    3. **内圈盲区“谎报到达”死循环 (`bridge/cerebellum.py`)**：杯落车头前 `0.23–0.29m` 时，`standoff_backoff` 阈值过低（`min(0.30, 0.40*0.72)=0.288m`）且后方受阻时静默跳过仍返回 `ok=True`，与 `skill_approach_and_grasp(ik_unreachable)` 原地乒乓死循环；
    4. **持物 `impact_reverse` 倒车急停甩脱 (`bridge/cerebellum.py`)**：两次地面重抓成功（`L/R=9.92N`）后均在 `impact_reverse` 阶段受猛倒车冲击甩脱（`payload_dropped`）；另 `scripts/benchmark_brains.py` 超时未等待中止 trace 并将 `0` 值计入缓存命中均值导致口径失真。
- **核心改动**：
  1. **跨调用反滞留缓存与 32 段导航预算 (`bridge/cerebellum.py`, `bridge/controller.py`)**：在 `sim._nav_visited_cache` 缓存同目标（`≤0.25m`）续调时的 `visited_cells` 与 `avoid_bias`（仿真复位自动失效），将 `controller.py` 中 `skill_navigate_to` 默认 `max_segments` 统一为 `32`（与 `cerebellum.py` 一致）；
  2. **持物 `robot_reset` 安全护栏 (`bridge/controller.py`, `bridge/protocol.py`)**：当 `owner_id != "human_ui"`、未停机/无安灯异常且双指正稳健持物时拦截 `robot_reset` 并返回 `reset_blocked_while_carrying`（`bridge` 域，人工 UI 复位仍无条件放行）；
  3. **内圈盲区弧线退避 + 拒绝谎报到达 (`bridge/cerebellum.py`, `bridge/protocol.py`)**：`scout_lift_arm` 抬升臂内圈阈值校准至 `0.32m`，直线后退受阻时自动追加左右弧线退避；若仍 `<0.30m` 明确返回 `ok=False, error="too_close_for_arm"` 打破死循环；
  4. **持物柔和脱困与基准统计口径 (`bridge/cerebellum.py`, `scripts/benchmark_brains.py`)**：持物时 `rev_speed` 放柔至 `-0.13 m/s`、`max_back_cap=1.15s`、`arc_unstuck` 降至 `-0.10 m/s / 0.28 rad/s` 防高 G 甩杯；`benchmark_brains.py` 中止后延长 trace 轮询并按有效 trace 轮次统计缓存/Token 均值（JSON 增记 `valid_trace_episodes`）。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`：**`39 passed in 26.15s`**（新增 `test_property_15_reset_guard_standoff_and_seed1_pocket_recovery`，端到端覆盖持物复位护栏、内圈盲区防谎报与 `home_bedroom seed=1` 全流程 `0` 掉落过裁判）。

---

## v0.7.2 (2026-12-18) · M3 Wave 3 实盘终极排雷（腕部 ToF 精对中 + 边缘虚夹安全退回 + 静态接触脱死锁 + 末段对准脱困）

- **M3 Wave 3 五种子实盘（`runs/benchmarks/brain_comparison_20261218_043222.json`）验收与根因解剖**：
  - **Tier-3 含图滚动显式缓存全面起飞**：`seed=0, 2, 3, 4` 全部 **0 碰撞、0 掉落** 通过，Cache Hit 率从 Wave 2 的 `41.2%–57.9%` 跃升至 **`77.9%–82.1%`**（`seed=3` 仅 `51.03s / 12 步 / $0.0309`，`seed=0` & `seed=3` 失败率 **`0.0%`**）；
  - **精准锁定 `seed=1` 超时（81 步 / `coll=3` / `drop=3`）的 5 项深层物理根因**：
    1. **末段对准角落卡滞仍静默宣告到位**：`skill_navigate_to` 抵达床头柜边时右后侧逼近 `clutter_slipper_r`（`2.6cm`）、左前角逼近 `nightstand_body`（`5.1cm`），`_closed_loop_align_to_target` 3 次原地转向全部被挡，最终带着 **`78°` 侧向航向偏角** 直接返回 `arrived=True`；
    2. **噪声锚点偏心边缘虚夹误过验收**：大侧偏姿态叠加上 `noisy_home` 锚点 2cm 误差，仅以 `L=1.11N, R=0.51N`（后又出现 `L=0.72N, R=0.56N`）虚捏杯口边缘却通过 `evaluate_grasp_lift`，一进 `nav_tuck_arm` 立刻滑落地面；
    3. **轮胎静态贴靠接触死锁（`0.2mm` 即触发 `chassis_blocked`）**：一旦前左胎轻贴 `nightstand_body`（`dist=0.0000`），`drive_wheels(..., stop_on_impact=True)` 即使朝远离障碍方向脱困也会在首步 `0.04s` 因既有静态接触瞬间急停，导致后续 31 段 `arc_unstuck` 全部原地锁死；
    4. **近距过贴无退避 & 地面复抓高度失步**：目标落在底盘下方 `0.12–0.15m` 时 `skill_navigate_to` 因 `dist <= stop_dist` 直接返回到达不后退；杯落地面后 `down_ray` 已实测 `red_cup@0.55m`，`skill_approach_and_grasp` 却继续按过期 `grasp_z=0.52m` 抓空气；
    5. **`skill_scan_workspace` 默认低空 `scan_z=0.24m` 撞床头柜 & `top_z * 0.65` 公式错误**：高台面扫描默认砸向 `0.24m` 撞入床头柜（`R=91.9N`），且推荐抓高公式 `0.584 * 0.65 = 0.379m` 指向柜体内部。
- **核心改动（100% 纯第一人称真物理，零作弊）**：
  1. **静态接触剥离宽限窗 (`physics/sim.py`)**：`drive_wheels()` 记录起步时刻既有接触集合 `initial_contacts`，仅对同一既有障碍物给予 `≤0.16s`（且 `<450N`）的离障剥离宽限，任何新撞障碍或持续顶推仍首步即停，彻底消除“轻贴家具即全向锁死”；
  2. **腕部 ToF 悬停十字微探精对中 + `grasp_z` 自动同步 + 虚夹原地轻放 (`bridge/cerebellum.py`)**：`skill_approach_and_grasp` 悬停后若下视 ToF 未命中可抓取物，自动执行 `±2.6cm` 十字微探精对中；若 ToF 实测物体顶高与传入 `grasp_z` 偏差 `≥8cm` 自动同步抓高（高台面落地面自动降脊柱平顺下探）；复夹后若单指力仍 `<2.2N`（边缘虚夹），原地降回 `grasp_z+1.5cm` 轻放并返回 `marginal_grasp`，杜绝收臂甩落；
  3. **末段对准 4 象限弧线脱困 + 过近自动退距 + 齐向回靠 (`bridge/cerebellum.py`)**：`_closed_loop_align_to_target` 卡角时自动向远离卡角侧弧线倒车脱困并在对齐后平滑回靠 `stop_dist`；`arc_unstuck` 升级为 4 象限弧线轮换（含 `rev_right / rev_left` 零碰撞脱困）；目标过近 `<0.30m` 自动安全后退至舒适臂展；
  4. **高台面安全 `skill_scan_workspace` (`bridge/cerebellum.py`)**：未传 `scan_z` 时在升降臂高位自动保持 `ee_z + 0.05m` 防撞，推荐抓高修正为跨高度通用的 `max(0.028, est_top_z_m - 0.030)`。
- **回归验证**：
  - 离线精确复现 Wave 3 `seed=1`（含 `noisy_home` `-1.500, -0.606` 偏心锚点）：`nav1` 对准误差从 `78.0°` 压至 **`6.9°`**、`grasp` 一次实心夹紧（`L=8.739N, R=8.736N`）、`nav2` 单次 `29 seg` 0 碰 0 掉抵达、`verify=True (margin=0.1117m)`；
  - 离线全 5 种子（`seeds 0..4`）叠加人为 `2.7cm` 偏心噪声抓点：**`5/5 (100%)` 一次通关**（`L/R = 8.95–9.63N`，`margin=0.1265–0.1280m`）；
  - `.venv/bin/python -m pytest -q`：**`38 passed in 22.59s`**（新增 `test_property_14_tof_recenter_align_unwedge_and_high_scan`）。

---

## v0.7.1 (2026-12-18) · M3 Wave 2 深层收口（Tier-3 含图显式缓存解锁 + 窄缝后视净空/持物防撞 + 视觉锚点自动补齐抓高）

- **M3 Wave 2 五种子实盘（`runs/benchmarks/brain_comparison_20261218_035636.json`）诊断**：
  - `seed=0, 2, 3, 4` 全部 0 碰撞 0 掉落通关（`seed=3` 仅 `43.71s / 12 步`），但 `seed=1` 在床头柜—快递盒 `0.539m` 窄缝中再次出现 `drop=3` 并 `58 步` 超时，且全组 `Cache Hit` 锁死在 `41.2%–57.9%`；
  - 根因定位：
    1. **Tier-3 滚动显式缓存遇首帧图即提前 `break` (`studio-app/packages/harness-pi/src/gemini-robotics.ts`)**：`contents[2]` 携带 `inlineData` 原图时旧逻辑直接终止扩展，导致全程锁死在 Tier-2（仅缓存前 `11.3k` tokens），未随多步增长向前滚动显式检查点；
    2. **窄缝后向净空误报与持物脱困无防撞 (`physics/sim.py`, `bridge/cerebellum.py`)**：`rear_clearance_m()` 混入 `±125°` 侧向射线，在 `seed=1` 正后方 `180°` 实际有 `1.27m` 开阔地面时仍误报 `0.02m` 跳过倒车脱困；同时 `arc_unstuck` / `unwedge_turn` 持物时曾使用 `stop_on_impact=False` 且持物速度/转率过低（`0.26 m/s`, `0.38 rad/s`），导致单次掉头被截断并在 `60–100s` 漫长绕行中累积摩擦蠕滑丢杯；
    3. **局部控制接口契约摩擦 (`bridge/cerebellum.py`, `bridge/controller.py`)**：`scout_lift_arm` 触发 `ik_unreachable` 时报错仍误导调用直线 `skill_drive_heading`（触发与 `lidar_obstacle_guard` 乒乓死循环），且未传 `grasp_z` 时默认按地板 `0.03m` 下探。
- **核心改动**：
  1. **Tier-3 含图滚动显式缓存 (`studio-app/packages/harness-pi/src/gemini-robotics.ts`, `verify-gemini-robotics.ts`)**：允许 `contents[1..N-2]` 含图历史消息进入 Tier-3 滚动 `cachedContents` 检查点，以 `~258 tokens/image`（约 `1032` 字符）而非 raw base64 长度估算增量，每新增 `≥4` 条消息（2 步工具闭环）自动向前冻结；
  2. **真物理后向净空走廊 + 持物防撞与节拍校准 (`physics/sim.py`, `bridge/cerebellum.py`)**：`rear_clearance_m()` 收敛至真实后保险杠走廊 `(-150°, -165°, 180°, 165°, 150°)`；`drive_wheels()` 新增原地旋转碰撞急停保护；`arc_unstuck` / `unwedge_turn` 持物态强制 `stop_on_impact=True` 并适度加大 `back_out_from_furniture` 退距至 `0.45m`；配合梯形加减速斜坡，将 `skid_4w_lift` 持物巡航与转率校准至 `0.34 m/s` / `0.54 rad/s`（杜绝 90° 转向截断与超长航时蠕滑）；保持默认 MuJoCo `elliptic` 求解器参数不变（避免全局 `noslip_iterations` / `impratio` 破坏杯体抓取自对中与四轮滑移转向）；
  3. **零真值泄漏视觉抓高推断 + 报错引导收敛 (`bridge/controller.py`, `bridge/cerebellum.py`)**：`skill_approach_and_grasp` 漏传 `grasp_z` 时自动从最近一次第一人称 RGB-D 视觉锚点推断台面高度；`scout_lift_arm` 遇 `ik_unreachable` 统一引导重调 `skill_navigate_to(..., stop_distance_m=0.48)` 避障重排位。
- **回归验证**：
  - 离线 `home_bedroom (noisy_home)` 全 5 种子（`seeds 0..4`）全链路一次端到端验收：**`5/5 (100%) PASS`**，`0` 底盘碰撞、`0` 掉落（含 `seed=1` 单次 `nav1=8 seg, nav2=21 seg, sim_t=73.6s` 一次通关）；
  - `cd studio-app && npm run test:gemini-robotics && npm run build:server`：**`all 9 suites passed`**，`server.mjs` 构建通过；
  - `.venv/bin/python -m pytest -q`：**`37 passed in 77.67s`**。

---

## v0.6.6 (2026-12-18) · M2 Wave 4 压测深层根因闭环（中心多平面雷达 + 纯第一人称在线 SLAM A* + 按需渲染 10x 提速）

- **M2 Wave 4 实盘（`runs/benchmarks/live_m2_bedroom_w4.log` & `runs/runtime_logs.jsonl`）破冰与深层瓶颈诊断**：
  - **首轮实盘破冰**：Cold `seed=0` 在 `v0.6.5` 下首次实现 `home_bedroom (noisy_home)` 端到端 **`PASS`**（`steps=22, coll=0, drop=0, dur=151.9s`），实盘证实纯垂直升脊柱脱手 + `0.40s` 物理静置有效；
  - **揪出 4 项制约全种子通关与压测稳定性的底层硬伤**：
    1. **无观众同步 3 路 OpenGL+PNG 渲染拖慢仿真 8–10 倍 & 引发压测收尾超时崩溃**：`server.py` 的 `_on_sim_frame` 即使在无任何 SSE 观众连接的压测期间也每 `80ms` 同步渲染 3 路 `640×420` PNG，将单次 `skill_navigate_to` 从离线 `2.5s` 拖慢至 `30–40s`，且当 `cold seed=2` 回合达 `240s` 触发 `abort` 时，收尾 `skill_verify_task (timeout=15s)` 被主线程队列阻塞直接抛出 `TimeoutError` 中断整场 10 轮压测；
    2. **前悬偏移 LiDAR (`+0.22m`) 形成车侧/后轮盲区 & 缺失后向净空感知**：轮侧拖鞋与椅子腿落入底盘两侧盲区，导致 `seed=1` 前轮骑上 `clutter_slipper_r`、`seed=3` 后轮钩死 `chair_leg_3` 且盲目倒车卡死；
    3. **纯反应式局部 VFH 易钻入家具 U 型死胡同 & 滑移转向时长截断**：在 `home_bedroom` 床-床头柜缝、书桌西侧袋状区域中，无记忆 VFH 反复震荡且 `turn_dur` 被错误截断在 `2.4s`（实测 `skid_4w_lift` 持物仅 `21.9°/s`），导致车头未对准走廊即强行前进撞家具；
    4. **`tuck_arm_preserve_gripper` 阈值漏判导致低位收臂刮床头柜桌沿**：抓起红杯后若 `torso_lift <= 0.16m`（实际 `~0.14m`）或 `safe_lift=0.18m` 时收臂末端低至 `0.49m < 0.52m` 床头柜面，造成 `seed=2` 收臂瞬间被桌沿刮落。
- **核心改动（100% 真物理 + 纯第一人称黑盒，零上帝视角）**：
  1. **中心去自遮挡多平面雷达 + 后向净空 (`physics/sim.py`)**：利用机器人自身 `geomgroup=2` 排除机制，将轮式底盘 4 平面 LiDAR 移至底盘几何中心并按局部方位角精确扣除矩形底盘/轮胎包络距离（消除侧轮/后轮盲区，且自过滤夹爪内持物），新增 `rear_clearance_m()` 后向 3 束净空检测；同步修复 `tuck_arm_preserve_gripper` 按 `cur_ee_z - 0.30` 先垂直抬升脊柱再高空水平收臂；
  2. **纯第一人称在线 LiDAR SLAM 占据栅格 + 8 邻域 A* Lookahead (`bridge/cerebellum.py`)**：基于单 episode 内实时 LiDAR 射线与轮式里程计维护 `12cm` 在线占据图（`reset_scene` 清零，零全局先验地图），以 1 格核心硬禁区 + 双环软排斥代价规划无死胡同全局路径（自动穿透 `0.70m` 合法卧室窄道），配以真实滑移转向时长校准、老司机后视镜直倒出窄位与 `rev_speed=-0.16` 持物平稳倒车；
  3. **按需渲染降载与压测超时加固 (`server.py`, `scripts/benchmark_sop_ab.py`)**：`_on_sim_frame` 仅在存在活跃 SSE 订阅者时以 `150ms` 节流推送中途实时帧（工具结束照常刷新 3 路图像缓存与关键帧录像），在线导航实测提速 **8–10x**；压测脚本 `skill_verify_task` 超时提升至 `60s` 并增加异常兜底不中断后续轮次。
- **压测统计字段审计修复 (`scripts/benchmark_sop_ab.py`)**：
  - 发现 `_analyze_runtime_logs` 仅读取 `r.get("error_code")`，漏读 `runs/runtime_logs.jsonl` 实际写入的 `"error"` 键，导致 `live` 模式报告中 `collisions` 与 `drops` 被静音归零；已修复为 `r.get("error_code") or r.get("error")`，新增 `test_property_11_benchmark_runtime_log_error_parsing` 永久回归并按 Wave 5 原始 `runtime_logs.jsonl` 精确核验 `sop_ab_home_bedroom.md` 与对应 JSON。
- **回归验证与 M2 Wave 5 实盘 10 轮全面验收 (`runs/benchmarks/sop_ab_home_bedroom.md`)**：
  - 离线 `home_bedroom (noisy_home)` 5 未知种子全链路验证从 `2/5` 跃升至 **`4/5 (80%)` 一次端到端 PASS**（`seed 0/2/3/4` 跨房导航仅 `2.0–3.6s`、`12–19 步`，零卡死）；
  - **Wave 5 实盘 10 轮（`gemini-4-hydrogen-low`, `scout_lift_arm @ home_bedroom`, `noisy_home`, `seeds 0..4`）全面达标 M2 验收门槛**：
    - **Cold（无 SOP）**：`60.0%` PASS (3/5) | 均值 `24.8 步` | 失败率 `34.68%` | 碰撞 `1.0 次/轮`（5 次）| 掉落 `0.6 次/轮` | 耗时 `151.22s` | 输入 `63,011 tok` | `sop=0`
    - **Warm（SOP 激活）**：**`100.0%` PASS (5/5)** | 均值 **`9.6 步` (`-61.3%`)** | 失败率 **`4.17%` (`-88.0%`, 4/5 种子 0%)** | 碰撞 **`0.0 次/轮` (`-100.0%`)** | 掉落 `0.2 次/轮`（仅 `seed=1` 一次偏心滑落经脊髓反射急停自愈通关）| 耗时 **`64.63s` (`-57.3%`)** | 输入 **`47,237 tok` (`-25.0%`)** | 协议错 **`0`** | 精确 **`sop=2` 单元**；
  - `.venv/bin/python -m pytest -q`：**`30/30 passed (19.50s)`**（含 `test_property_10` 与 `test_property_11`）。

---

## v0.6.5 (2026-12-18) · M2 Wave 3 实盘收口修复（纯垂直撤离脱手 + 释放物理静置 + IK 限位防超调 + 高台面站高俯瞰 SOP）

- **M2 Wave 3 实盘抽检（`runs/benchmarks/live_m2_bedroom_w3.log` & `runs/runtime_logs.jsonl`）验证与新发现**：
  - **V 型指垫实盘大胜**：Cold `seed 0/1/2` 跨房绕障与 `±135°` 原地转向全程 **`drop=0, coll=0`**，彻底终结 Wave 2 必掉杯硬伤；
  - **抓出 3 项临门一脚真缺陷**：
    1. **`skill_safe_transfer` 释放撤离 `retreat_up` 撞 IK 边界导致未脱手 & 未物理静置**：Cold `seed=1` 已将红杯精准放进 `desk_zone (1.22, 1.46)`，但 `retreat_up` 仅以 `keep_vertical=True` 尝试上移 `5cm`（小于 `6.4cm` 杯高且触发边界 IK 失败），导致夹爪停留在 `z=0.759m` 仍贴杯（`夹爪尚未完全松开脱离物体`）；手动抬臂后又因未做真实物理静置，`skill_verify_task` 只读冻结 `0.071m/s` 微晃直至超时；
    2. **`move_ee_cartesian` IK 输出未严格钳位至 `joint_limits`**：`seed=0` 抓杯时 `shoulder_lift` 出现 `1.45091` 越界 `[-1.45, 1.45]` 仅 `0.0009 rad` 触发无谓 `joint_limit_exceeded`；
    3. **高台面物理遮挡盲区（Active Perception）**：`scout_lift_arm` 巡航低位（`torso_lift=0.06m`）时镜头高仅 `0.606m`，物理上被 `0.72m` 书桌遮挡看不到扁平 `desk_zone`（导致 Cold `seed 0/1/2` 全部误奔桌面左侧水瓶坐标 `(0.62, 1.35)`）；而升高脊柱至 `0.45m`（`cam_z=0.995m`）即可原地直锁 `desk_zone`。
- **核心改动**：
  1. **`bridge/cerebellum.py` (`_elevate_torso_clearing_overhang` + `skill_approach_and_grasp` + `skill_safe_transfer`)**：抽取共用顶部 `+Z` 射线退避升脊柱原语覆盖高台面抓取与投放全链路（消除书桌边抓取 `pre_lift` 顶桌底死锁）；投放释放后优先纯垂直升脊柱 `torso_lift + 0.12m`（零横向拖拽、免疫边界 IK 失败），辅以 `keep_vertical=False` 与 `shoulder_lift - 0.25 rad` 回撤兜底，并执行 `sim.step_sim(0.40)` 真实重力与摩擦静置；
  2. **`physics/sim.py` (`move_ee_cartesian`)**：将 `solve_arm_ik` 输出严格钳位到 `spec["joint_limits"]` 后再调用 `move_joints`，消除亚毫弧度浮点越界报错；
  3. **`sop/robots/scout_lift_arm.sop.md`**：追加高台面主动站高俯瞰（`robot_motor_command(targets={"torso_lift": 0.45}, observation_id=...)`）通用具身感知 Field Note（零硬编码坐标）。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`：**28/28 passed (5.56s)**（新增 `test_property_9_safe_transfer_clean_release_and_settle` 永久锁定书桌悬挑抓取 + 高空投放脱手静置一次通过物理裁判）。

---

## v0.6.4 (2026-12-18) · M2 实盘逐帧排雷（V 型防滚橡胶指垫 + 顶部射线越桌沿 + 全向 IMU 防倾覆 + VFH 脱困）

- **M2 Wave 2 首轮实盘（`runs/benchmarks/live_m2_bedroom_w2.log`）& 离线逐帧诊断抓出的 5 项深层真物理硬伤**：
  1. **纯平面指垫在滑移转向离心力下导致圆柱红杯 100% 前缘滚出（Cold `seed 0/1/2` 全部在 `detour_turn` 触发 `payload_dropped`）**：光滑圆柱 `red_cup`（半径 `2.2cm`）夹在两片平面指垫间沿 `±Y` 无几何约束，且旧指垫仅覆盖下部 `3.6cm`、与杯体平均软接触（`priority=0`）并过阻尼（`ζ=2.2`），导致持续转向后红杯中心偏移 `dxy` 蠕移至 `3.2–3.6cm` 直接从前缘滚落；
  2. **四平面 LiDAR 缺 `z=0.43m` 椅面层 & `z=0.70m` 幻影偏置**：缺失椅面高度扫描致收臂红杯撞击 `desk_chair_seat (z=0.44m)`；`z=0.70m` 误减前保险杠 `0.225m` 偏置，造成距书桌 `0.85m` 时 VFH 误判桌板为障碍并 `+105°` 掉头逃离；
  3. **书桌悬挑下直接升脊柱顶桌底 & 停靠 `0.56m` 越界 IK 奇异边界**：`scout_lift_arm` 垂向抓取最大水平臂展距底盘中心仅 `0.555m`，停在 `0.56m` 处易在 `descend_to_release` 报 `ik_unreachable`；停在 `0.48m` 处时收拢腕部探入桌板下方 `5.5cm`，直接升脊柱会顶撞 `study_desk_top` 底部；
  4. **`impact_recover` 硬编码 `0.95s`（仅转 `17°`）原地死磕 & 倒车/转向爬杂物侧翻**：`back_out_from_furniture` 曾关闭 `stop_on_impact`，导致在床头柜边倒车或原地转向骑上 `clutter_parcel` 时翻车（`roll=-83°`）；
  5. **测试固件地毯复位高度误填 `z=0.015m`**：`test_property_7` 原将底盘埋入地下 11cm 触发 130 万 N 弹射；
  6. **`tuck_arm_preserve_gripper` 隐性松爪卸载 Bug（`move_joints` 起点误取 `qpos`）**：夹持物体时 `finger_left/right` 的 `ctrl=0.0`、`qpos≈0.018m`，`tuck_arm` 将手指传给 `move_joints` 时被从 `0.018m` 重新插值回 `0.0`，导致每次收臂瞬间夹持力从 `8.9N` 骤降至 **`0.0N` 持续 ~200ms** 引发“先松手再空中接住”的随机掉物！
- **核心改动（100% 真物理，零作弊）**：
  1. **工业级对称 V 型凹槽弹性体橡胶指垫 & 消除收臂松爪 (`physics/models.py`, `physics/sim.py`)**：每指升级为 `±17°` 双面 V 型橡胶指垫（`left/right_finger_pad` + `_r`，覆盖 `z∈[0.018, 0.062]`，`priority="1"`, `condim="6"`, `friction="2.6 0.06 0.008"`, `kp=480, kv=10` 临界阻尼），对圆柱体形成 4 点自定心机械形封闭（`dxy` 从 `35mm` 滚落压降至 **`0.1–0.3mm`**）；同步修复 `move_joints` 与 `tuck_arm_preserve_gripper` 禁止将闭合手指 `ctrl` 跳回 `qpos`，并升级 `read_tactile()` 多片指垫聚合与 80ms 抗瞬时弹跳复验；
  2. **顶部射线感知自动退避越桌沿 & 放宽腕角兜底 (`bridge/cerebellum.py`)**：`skill_safe_transfer` 在高空升脊柱前从 `ee_position` 发射真实 `+Z` 射线，检测到桌板悬挑则自动执行 `clear_desk_overhang_back → lift_torso_to_transit → clear_desk_overhang_forward`，同时 `descend_to_release` 增加 `keep_vertical=False` 边界兜底与推荐微调提示；
  3. **四平面 LiDAR 补齐 `z=0.43m` 椅面层 + 修正 `z=0.70m` 真实立柱偏置 (`0.08m`) (`physics/sim.py`)**：兼顾防刮转椅面与平滑抵近书桌，并在 `drive_wheels` 加入全向（前进/倒车/原地转向）实时 IMU 防倾覆急停（`tilt > 0.22 rad`）与 `tipped_over` 检测；
  4. **VFH 脱困转向与 `8°` 末段闭环对准 (`bridge/cerebellum.py`, `sop/robots/scout_lift_arm.sop.md`)**：`impact_recover` 改为基于 VFH 开阔走廊的 `55°–105°` 有效脱困转向，收紧末段对准至 `8°`、家具停靠 SOP 统一为 `0.48–0.50m`。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`：**27/27 passed**（含新增 `test_property_8_vgroove_cylinder_retention_under_skid_turns` 永久锁定圆柱抗离心滑移回归，修正 `test_property_7` 合理站立高度 `z=0.132m`）；
  - 离线 `home_bedroom`（`noisy_home`）验证：`seed 0/2/3/4` 跨房持杯 `dxy` 稳定在 `0.1–0.3mm`、零真实掉物、零倾覆，高空 `desk_zone` 投放严格通过 `verifier.py` 验收。

---

## v0.6.3 (2026-12-18) · M2 卧室真物理深层排雷（根治地毯子串误杀 + 三平面 LiDAR VFH + 升降脊柱防刮桌板）

- **M2 Wave 1 首跳实盘 & 离线 5 种子深挖抓错（`scout_lift_arm @ home_bedroom`, `noisy_home`）**：
  1. **`bedroom_rug` 子串误杀撞障 (`142N` 震动急停死锁)**：`sim.py` / `sensors.py` 的 `solid_tokens` 使用裸子串 `"bed"`，命中了平铺地毯 `"bedroom_rug"`，且 `read_tactile()` 未豁免可通行地面层，导致车轮正常踩上地毯时的重力支撑力（`~142N`）被误判为 `chassis_blocked`；同时 `cerebellum.py` `_lidar_sector_clearances()` 把 `"surface"` 误算入障碍物最小净空；
  2. **2D 单层 LiDAR 盲区与硬编码 ±55° 乒乓振荡**：原 `scan_z≈0.20m` 既扫不到地板 5cm 拖鞋/8cm 书堆，又扫不到 `z=0.70m` 悬空镂空书桌桌板（导致底盘钻到书桌底下、抬臂顶穿桌底把杯子刮落地板）；墙角处 ±42° 盲绕反复横跳；
  3. **高位抓取未触发收臂降脊柱 & 单段骤降刮碰床头柜**：`skill_navigate_to` 原仅在 `ee_z < 0.22m` 时收臂，在 `z=0.52m` 床头柜抓杯后举着高伸长臂直接原地转弯，既撞床头柜又甩飞杯子；且 `home_arm_qpos` 末端前探 `0.405m` 超出车体轮廓；
  4. **滑移底盘动力学参数未标定**：`skid_4w_lift` 实测前进增益 `0.91`（原写死 `0.48` 致每步超冲 90% 冲入桌底）、转向增益 `0.76`，且 `controller.py` / `mcp_server.py` 默认 `max_segments` 仍停留在 `16`。
- **核心改动（100% 真物理，零作弊）**：
  1. **精确可通行地面与固体障碍分离 (`physics/sim.py`, `physics/sensors.py`, `bridge/cerebellum.py`)**：将 `"bed"` 改为 `"bed_"`，显式豁免 `("floor","rug","ramp","plateau","mud","terrain_base")` 轮地接触与 LiDAR 障碍分类，`_lidar_sector_clearances` 仅统计 `("obstacle","wall")`；
  2. **三平面 240° 真实 LiDAR + VFH 极坐标可行方向场 (`physics/sim.py`, `bridge/cerebellum.py`)**：轮式底盘增加 `z=0.032m` 低位防杂物平面、`has_torso_lift` 增加脊柱中心发射的 `z=0.70m` 上体防悬空桌板平面；新增 `_pick_vfh_heading()` 宽通道缺口选择、墙角倒车脱困、贴家具离场先退再转（`back_out_from_furniture`）与 3 轮闭环航向对齐（`_closed_loop_align_to_target`）；
  3. **升降操作车两段防刮收臂 & 纯垂直升脊柱越桌沿 (`physics/models.py`, `physics/sim.py`, `bridge/cerebellum.py`, `bridge/controller.py`, `bridge/mcp_server.py`)**：收紧 `scout_lift_arm` 胸前巡航姿 `home_arm_qpos = [0.06, 0.0, -0.25, 2.05, 1.35, 0.0]`；`tuck_arm_preserve_gripper` 升级为先高空水平缩离台面再平稳降脊柱；`skill_safe_transfer` 新增 `lift_torso_to_transit` 纯垂直升脊柱越过书桌前缘；标定 `skid_4w_lift` `lin_gain=0.88` / `turn_gain=0.76` / 持物保压，统一 `max_segments=24`。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`：**26/26 passed**（含新增 `test_property_7_bedroom_rug_traversable_not_chassis_collision` 防止地毯误判回归）；
  - 离线 `home_bedroom`（`noisy_home`）5 种子压测：`S1` 靠床头柜 & `S2` 高空抓红杯达成 **5/5 100%**，`seed=3` 首次在 4 步零错内端到端严格通过物理裁判（`obj_z=0.752m`, `edge_margin=+0.1279m`）。

---

## v0.6.2 (2026-12-17) · M1 实盘 20 轮压测根因收口（消除 Lazy MCP 协议报错、细胞膜载荷瘦身与真正按机型 2-Unit 稀疏激活）

- **实盘压测抓错（`runs/benchmarks/sop_ab_m1.md` · Cold vs Warm 共 20 轮，`gemini-4-hydrogen-low`）**：
  - 严格通过率达 **100%（20/20 PASS，0 碰撞、0 掉落）**，但深入剖析 `runs/runtime_logs.jsonl` 与 `traces.jsonl` 暴露出阻断 M1 门槛的 3 个硬伤：
    1. **84% 的工具失败源自 `control_software` 协议错误（Cold 21 次 / Warm 22 次，失败率 25%–32%）**：Lazy MCP 模式下模型首次观测后看不到 `tedcub_robot_act` 合法技能名与数值参数名，反复盲猜 `skill_pick_object` / `skill_grasp_at`（`unknown_tool`）或传 `target_x/target_y` 给只认 `x/y` 的 `skill_approach_and_grasp`（`invalid_arguments`）；
    2. **SOP 粗粒度全量激活拖累 Token 与延迟（Warm `49.0k` 反而高于 Cold `42.6k`）**：单一 `robotics_master.sop.md` 一股脑激活全部 5 个子单元（`13.2 KB`），且 `tedcub_robot_observe` 在默认非 verbose 模式下仍重复吐出 1.5 KB 已被 `capsule` 完整承载的 `visual_anchors` / 传感字典；
    3. **移动操作车投放拆碎步**：`diff_rover_arm` 抵近绿区后常把投放拆成 3 步 `robot_move_to` + `robot_gripper`，拉高步数与耗时（`54.3s > 45s`）。
- **核心改动（零作弊、全量回归单测守护）**：
  1. **上位机纯数值参数归一化与硬件能力自描述 (`src/embodied_studio/bridge/controller.py`)**：
     - 统一兼容纯数值坐标别名（`skill_approach_and_grasp` 兼容 `target_x/target_y/z/target_z`、`skill_safe_transfer` 兼容 `x/y/z/target_z`、`robot_move_to` 兼容 `target_x/target_y/target_z`），同时**严格拒绝仅传 `target_ref` 无坐标的请求（零真值作弊红线）**；
     - 新增 `_compact_skill_hints()`，仅按 `locomotion_mode` 与 `has_manipulator` 在 `robot_observe` 附带一行硬件自描述接口契约（`~290 B`，零策略剧透），彻底消除 Lazy MCP 工具名盲猜。
  2. **观测返回体二次脱水瘦身 (`studio-app/packages/harness-pi/src/robot-studio-plugin.ts`)**：
     - `executeObserveTool` 默认模式剔除与 `capsule` 100% 重复的次级嵌套大字段（单次 observe JSON 从 `~3.2 KB` 降至 `~1.0 KB`），保留 `verbose: true` 完整回退。
  3. **真正按机型 2-Unit 稀疏激活 (`sop/masters/*.master.sop.md`, `sop/sop-workspace.yaml`, `runs/tedcub-data/sop-workspace.yaml`) + 实盘 Field Notes 升级 (`sop/core/embodied_reflex.sop.md`, `sop/robots/diff_rover_arm.sop.md`, `sop/robots/so101_arm.sop.md`)**：
     - 新增 4 个机型专用稀疏 Master，精确匹配对应任务并仅激活 **2 个单元**（`embodied-reflex-core` + 当前机型 SOP，SOP 上下文直降 ~73%），保留 `robotics_master.sop.md` 作为泛化兜底；
     - 将实盘提炼的数值坐标规范、臂展阈值（`0.42m`）与 `skill_safe_transfer` 一步投放配方写入 Field Notes。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`：**25/25 passed (5.47s)**（含新增 `tests/test_protocol_contract.py`：跨 4 形态 `skill_hints` 零真值不变量、参数归一化与防作弊拦截、4 个专用 Master 实盘 `cmd_activate` 仅激活 2 单元验证）
  - `cd studio-app && npm run typecheck && npm run build:server`：**0 错误通过**。
- **M1 Wave 3 实盘验收（`runs/benchmarks/sop_ab_m1.md`，20 轮 `lab_room + workbench`，`seeds 0..4`，`gemini-4-hydrogen-low`，对比 Wave 2 备份 `sop_ab_m1_w2.md`）**：
  - **严格通过率**：Cold `100.0%` / Warm **`100.0%`**（20/20 全绿，`Collisions = 0`，`Drops = 0`）；
  - **协议错误 (`control_software`)**：Wave 2 Warm `22` → Wave 3 Cold `0` / Warm **`0`**（彻底清零）；
  - **总工具失败率**：Wave 2 Warm `25.0%` → Wave 3 Cold `11.76%` / Warm **`4.55%`**（Warm 相对 Cold 暴降 **`-61.3%`**，其中 `edge_runtime` 由 8 次降至 1 次 **`-87.5%`**，`lab_room` 3/5 种子以 `7 步 / 0.0% 失败` 一次通关）；
  - **平均步数与耗时**：Warm **`6.6 步`**（≤ 10）、**`41.34s`**（≤ 45s，较 Wave 2 `54.34s` 提速 `-23.9%`）；
  - **SOP 精确稀疏激活**：Cold `0.0` → Warm 精确 **`2.0`**（彻底收敛掉 Wave 2 的 5 单元冗余，Warm 输入 Token 由 `49.0k` 降至 `38.4k` / `-21.7%`，缓存读取复用 `133.6k`）；
  - **遗留观察**：`Avg Input Tokens`（`35.9k` / `38.4k`）中绝大部分为 `gemini-cli` 固定宿主壳开销（单轮 `systemPromptChars` 仅 `2.8k–3.9k` 字符），将在 M3 原生直连 `Gemini Robotics-ER` 适配器阶段进一步压至 `≤ 25k`。 M1 核心控制与安全门禁达标收口，正式推进 M2 `home_bedroom` 实盘压测。

---

## v0.6.1 (2026-12-17) · 历史图像帧“用完即瘦身”、一键 SOP A/B 基准引擎与真物理防脱手/越障加固

- **目标与实测抓错**：推进 Step 2，落地双端历史图像帧瘦身（Image Frame Eviction）与一键可复现 `scripts/benchmark_sop_ab.py`；在首次 `offline` 全 4 舞台消融中零成本抓出 3 处真物理瓶颈：
  1. `diff_rover_arm@lab_room (seed=0)` 稳抓红块（`7.27N`）后，在 `nav_tuck_arm` 一步拉臂阶段因加速度过大引发瞬时卸载误脱手；
  2. `scout_lift_arm@home_bedroom` 靠床头柜/书桌时，因家具实体半宽 + 车体半径约 `0.46m` 且默认 `max_segments=16` 偏小，设 `stop_distance_m=0.34m` 会在家具前反复绕圈；
  3. `bionic_quadruped@rough_terrain` 越坡撞障倒退时翻倒后，`skill_navigate_to` 的 `r_turn` 未检查 `tipped_over` 导致继续空转 20 步。
- **核心改动**：
  1. **历史图像帧“用完即瘦身” (`studio-app/packages/harness-pi/src/turn-watermark.ts`, `engine.ts`, `robot-studio-plugin.ts`, `src/embodied_studio/bridge/membrane.py`)**：
     - 新增 `evictStaleImageFrames`（TS）与 `evict_stale_image_frames`（Python）：仅保留最近 `keepRecentFrames=2`（可通过 `TEDCUB_KEEP_RECENT_IMAGE_FRAMES` 调整为 `1–4`）帧视觉原图，更早的 `image`/`image_url`/`inline_data` 与冗长 `tedcub_robot_observe` 载荷自动折叠为单行 `[Tedcub 历史帧瘦身]` + `MembraneFilter` 文字胶囊，不修改原始 transcript 且单调幂等（兼容 KV / Context Caching）；
     - 接入 `engine.ts` `transformContext`（优先于 `foldStaleToolResults` 执行），并精简 `robot-studio-plugin.ts` 输出为紧凑 JSON + 去重 `cameras.<c>.visual_anchors`。
  2. **一键 SOP A/B 压测基准脚本 (`scripts/benchmark_sop_ab.py`)**：
     - 支持 `--mode live`（安全切断/恢复 `8790` `sopHubDir` 并在独立房间绑定指定模型、自动调用 `8792` 独立物理裁判终审并采集 `runtime_logs.jsonl` + `traces.jsonl`）与 `--mode offline`（零 LLM 成本真物理策略消融）；覆盖 `workbench` / `lab_room` / `home_bedroom` / `rough_terrain`，自动落盘 Markdown + JSON 报告至 `runs/benchmarks/`。
  3. **真物理防脱手、大卧室导航与四足越障加固 (`physics/sim.py`, `bridge/cerebellum.py`, `sop/robots/scout_lift_arm.sop.md`)**：
     - `tuck_arm_preserve_gripper` 升级为持物两段式平滑抬臂 + 0.06s 紧夹沉降复核；
     - `_drive_quadruped_gait` 增加大倾角自动减速自稳保护，`skill_navigate_to` 将默认步数上限由 `16` 升至 `24`（最大 `36`）、四足倒车减速，并在全部转向/前进分支检测 `tipped_over` 立即退出；
     - 将家具靠边距离经验（`stop_distance_m = 0.52–0.56m`）沉淀至 `sop/robots/scout_lift_arm.sop.md` Field Notes。
- **回归验证**：
  - `.venv/bin/python -m pytest -v`：**22/22 passed (4.12s)**（含新增 `test_property_6_image_frame_eviction_capsule_and_idempotence`）
  - `cd studio-app && npm run typecheck && npx tsx packages/harness-pi/src/verify-turn-watermark.ts && npm run build:server`：**6/6 PASS（含 W6 图像帧瘦身）+ 0 错误构建**
  - `.venv/bin/python scripts/benchmark_sop_ab.py --mode offline --suite all --seeds 0,1`：生成 `runs/benchmarks/sop_ab_all_offline.md`（`workbench` 与 `lab_room` Warm 均 **100% PASS / 0% 失败**，`home_bedroom` 失败率减半，`rough_terrain` 倾覆毫秒级急停）。

---

## v0.6.0 (2026-12-17) · 高阶仿真地基一步到位（底层多形态解耦 + 双高阶场景 + 四轮升降车/12-DOF 仿生四足狗 + `NoiseProfile` + 零成本混沌门禁）

- **背景与决策**：按《[DEVELOPMENT_GOALS.md](DEVELOPMENT_GOALS.md)》二次校准，优先补齐高阶多样化舞台、仿生/异构机体、噪声注入与零 LLM 成本性质断言门禁，避免在低阶空旷 `lab_room` 过拟合返工；同时将双层 Token 降本提速规划（历史图像帧用完即瘦身 + `Gemini Robotics-ER` 动态 `thinking_level` + Context Caching + `≤10` 步小脑）完整合入阶段规划。
- **核心改动**：
  1. **底层物理与传感解耦 (`physics/noise.py`, `physics/models.py`, `physics/ik.py`, `physics/scenes.py`, `physics/sensors.py`, `physics/sim.py`, `physics/verifier.py`)**：
     - 新增三档 `NoiseProfile`（`clean` / `noisy_home` / `rough_outdoor`），注入真实 LiDAR 高斯测距噪声与丢点、地毯/室外摩擦差、驱动微打滑及 `inject_disturbance()` 外力冲击接口；
     - 升级 `verifier.py` 支持多高度承托面与多目标区（`zone_ref`）1mm 严格全包络验收，并新增无臂移动机体的 `evaluate_navigation_goal`；
     - 机载 LiDAR 升级至 `240°`（17 扇区 `-120°..+120°`），新增 `scout_lift_arm`（4 独立驱动轮 + `torso_lift` 垂直滑轨 + 5 轴臂，IK 耦合求解覆盖 `0.02–0.95m` 高度）与 `bionic_quadruped`（12-DOF 真实四足关节腿 + 确定性对角/爬行步态小脑 `quadruped_gait`）；
     - 新增 `home_bedroom`（1:1 未知杂乱家庭卧室：床/床头柜/书桌/转椅/衣柜/地毯 6mm 微台阶/防穿模随机杂物/多高度物体与三目标区）与 `rough_terrain`（室外缓坡/门槛/碎石/障碍柱/湿滑带）。
  2. **桥接控制器、SOP 图谱与 Studio 前端贯通 (`bridge/membrane.py`, `bridge/cerebellum.py`, `bridge/controller.py`, `bridge/mcp_server.py`, `server.py`, `sop/`, `studio-app/`)**：
     - 修复 `controller.py` 中 `_check_segment_obstacle` 误拦截家具顶面（`nightstand_body`/`study_desk_top`）目标抓取及 `skill_scan_workspace`/`skill_safe_transfer` 在无臂机体上遗漏 `fault_layer="robot_hardware"` 的两处真实缺陷；
     - 全链路透传 `noise_profile` 与 `zone_ref`，补齐 `sop/robots/scout_lift_arm.sop.md`、`sop/robots/bionic_quadruped.sop.md` 及双 `sop-workspace.yaml` 5 节点注册；
     - 升级 `robot-studio-plugin.ts` 与 `RobotStudioTab.tsx` 顶栏三联环境切换器（4 机型 × 4 场景 × 3 噪声档）。
  3. **纯物理混沌门禁 (`tests/test_monkey_chaos.py`)**：
     - 新增 11 项零 LLM 成本性质断言用例，覆盖 4 机体 × 4 场景 × 3 噪声档黑盒零真值泄露、因果锁步与跨形态能力守卫、`home_bedroom` 5 种子随机布局 + `scout_lift_arm` 书桌高度耦合到达 + 3mm 越界严格拒判、`bionic_quadruped` 12-DOF 真实步态推进 + 外力扰动 + 导航裁判，以及 5 节点 SOP 图谱与 `trails.log` 持久化。
- **回归验证**：
  - `.venv/bin/python -m pytest -v`：**21/21 passed (4.42s)**
  - `cd studio-app && npm run typecheck && npm run build:web && npm run build:server`：**0 错误通过**

---

## v0.5.1 (2026-12-17) · Batch 1 猴子测试首轮排雷（RGB-D 空间锚点、IK 限位对齐、弱捏复紧与非流式中断收敛）

- **实盘与日志诊断（Batch 1 Round 1~3 · 绑定 `gemini-4-hydrogen-low`；现已按总目标对齐需求暂停后续自动跑轮）**：
  - `runs/runtime_logs.jsonl` 累计 230 次调用：成功 153 / 失败 77（累计失败率 `33.5%`）；最新 60 次窗口成功 46 / 失败 14（**失败率 `23.3%`**，其中 `control_software` 协议错已降至 **0**，剩余集中于 `robot_hardware: 7` 与 `edge_runtime: 5`）。
  - **Round 1（`diff_rover_arm @ lab_room seed=1`）**：严格验收通过（`center_offset_m: 0.0029 m`），但暴露两大问题：
    1. `models.py` 中 `diff_rover_arm` 的 `joint_limits`（`elbow_flex [-2.3, 2.3]`）比 MuJoCo XML 实际范围（`[-2.35, 2.35]`）窄，且 `solve_arm_ik` 未按 `joint_limits` 裁剪，导致抛出未捕获 `ValueError`（既中断执行又绕过 `runtime_logs.jsonl` 记账）；
    2. `skill_approach_and_grasp` 弱边缘捏持（`< 3.6N`）在 `tuck_arm_preserve_gripper` / 起步时易滑脱触发 `payload_dropped`。
  - **Round 2（`diff_rover_arm @ lab_room` 模糊目标 `amber_cyl` 跨障重定位）**：执行 420s 超时未收口，暴露三大问题：
    3. **机载锚点缺少 egocentric RGB-D 反投影**：`robot_camera` / `robot_observe` 仅返回倾斜像素 `uv` 与斜距 `est_depth_m`（且 `wrist` 锚点未脱水进感知胶囊、`front` 别名未识别、无遮挡射线剔除），低阶模型转向后无法心算 3D 逆投影，只能在障碍后盲猜坐标；
    4. **非流式聊天接口失控孤儿进程**：`POST /api/rooms/:id/messages` 未纳入 `activeTurnHub` 托管，客户端超时断连后后台 `agy` 子进程继续抢占仿真租约（引发 `lease_busy`）；
    5. `skill_scan_workspace` 未传 `center_x/center_y` 时直接报参错，且无 geom 碰撞时的 IMU 急停提示为空列表 `[]`。
  - **Round 3（`so101_arm @ workbench seed=3`）**：清理竞争进程并切干净房间（`room_f4a8c365` / `tr_bb57402b`）重跑，**63.4 s / 10 步 / 0 工具报错**，一次性通过独立物理裁判（已触及 M1 步数门槛 `≤ 10`）。
- **核心改动**：
  1. **机载纯黑盒 RGB-D 空间锚点与遮挡剔除 (`physics/sim.py`, `bridge/membrane.py`)**：
     - `project_world_point` 支持 `check_occlusion=True`（`mj_ray` 过滤被障碍物完全挡住的目标）与标定外参反投影，输出量化 `est_world_xy`、`planar_dist_m` 与相对航向角 `bearing_deg`；
     - `compute_visual_anchors` 与 `render_camera` 兼容 `"front"` 别名；`MembraneFilter` 同步脱水前向与 `wrist` 双相机锚点并输出 `~xy` / 方位提示（仍严守信息盲盒红线，绝不读取 `monitor_ground_truth`）。
  2. **关节限位一致性与异常隔离 (`physics/models.py`, `physics/ik.py`, `bridge/controller.py`)**：
     - 对齐 `diff_rover_arm` 的 `joint_limits` 与 XML 范围（`elbow_flex [-2.35, 2.35]` 等），`solve_arm_ik` 增加 `joint_limits` 硬裁剪；
     - `HostController.call_tool` 外层新增 `ValueError`（归因 `joint_limit_exceeded` / `invalid_arguments`）与兜底 `Exception` 隔离捕获，强制附带 `proprioception` 并记入 `runtime_logs.jsonl`。
  3. **夹持稳固、技能容错与非流式中断治理 (`physics/sim.py`, `bridge/cerebellum.py`, `studio-app/packages/server/src/index.ts`)**：
     - `tuck_arm_preserve_gripper` 持物收臂延时至 `1.1s` 并显式锁定夹爪 `0.0`，`set_gripper(False)` 闭合时长增至 `0.55s`；
     - `skill_approach_and_grasp` 检测到单指接触力 `< 3.6N` 时自动执行 `reclamp_firm` 复紧再验；`skill_scan_workspace` 支持省略 `center_x/center_y` 时默认以当前末端为圆心；`skill_drive_heading` 完善纯 IMU 峰值的急停提示文案；
     - `POST /api/rooms/:id/messages` 接入 `activeTurnHub` 与请求 `abort` 信号，断连或新消息覆盖时自动终止旧推理进程释放租约。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`：**10/10 passed (3.80s)**（新增 `test_v051_batch1_rgbd_anchors_joint_limits_and_dispatch_fault_guard`）
  - `cd studio-app && npm run typecheck && npm run build:server`：**0 错误通过**（因已暂停猴子测试做总目标对齐，暂未触发 `tedcub_restart_core` 热重启与打 `v0.5.1` Tag）。

---

## v0.4.1 (2026-12-17) · SOP 根中枢真正接通 + 假 `payload_dropped` 防抖 + 夹持/避障物理加固

- **问题根因（基于 `@差速移动操作车控台` 低阶模型 `gemini-4-hydrogen-low` 实盘 Trace `tr_111327ea`：216.1s / 36 次调用 / 17 次报错 47.2%）**：
  1. **SOP 神经回路实际仍未接通（`hub.connected: false, unitsCount: 0`）**：`studio-app` 挂载的 `sopHubDir` 为 `sop/`，但 `sop-workspace.yaml` 此前落在了 `runs/tedcub-data/`，导致 `/api/sop/status` 显示未挂载外部中枢。
  2. **旧房间缓存 v0.1 人设提示词 + `capabilities` 动作缺失**：`chat.db` 中 `personas` 表已升级，但 `room_57391d56` 的 `rooms.room_json` 仍缓存旧版人设；低阶模型开局猜 `skill_pickup_object` / `skill_grasp`，并尝试 `tedcub_robot_env(action='capabilities')` 报 `未知 action`。
  3. **单帧接触抖动触发假 `payload_dropped` 诱发“自己扔掉重抓”**：`drive_wheels()` 0.08s 切片遇到单帧 MuJoCo 触觉微闪烁（`bilateral_held is None`）即立刻刹停报错，实际刹停后方块仍在手里（`L=4.9N, R=4.8N`）；假警报诱使模型调用 `skill_approach_and_grasp`，首步 `open_gripper` 反而把手里方块扔在原地。另夹爪闭环 `kp=260` + `target=0.002` 长途行驶易轻微下滑。
  4. **臂展边缘抓空缺底盘引导 & 窄缝/大角转向易刮碰**：`skill_approach_and_grasp` 不可达或抓空时未计算底盘逼近建议；`skill_navigate_to` 仅用 `±15°` 判定 `front_m`，未覆盖 `±30°` 轮宽（`0.45m`），且 `yaw_err > 70°` 未转正就前行导致撞箱触发真实丢物。
- **核心改动**：
  1. **接通 SOP 根中枢与人设防陈旧同步 (`sop/sop-workspace.yaml`, `sop/robotics_master.sop.md`, `studio-app/packages/sop-kernel/src/kernel.ts`, `studio-app/packages/harness-pi/src/robot-studio-plugin.ts`, `runs/tedcub-data/chat.db`)**：
     - 创建 `sop/sop-workspace.yaml` 指向 `../runs/tedcub-data/trails.log`（严格 4 列格式，`cmd_validate_graph` 0 错误 0 警告），扩充总控通用机器人触发词；
     - `SopKernel.prepareUserTurn` 自动以最新 `personas` 表刷新 `room.personas` 缓存，并同步清理 `chat.db` 旧快照；
     - `tedcub_robot_env` 新增 `capabilities` 动作直通 `robot_capabilities`。
  2. **真物理防抖与夹持/避障策略加固 (`physics/sim.py`, `physics/models.py`, `bridge/cerebellum.py`, `bridge/controller.py`)**：
     - `drive_wheels()` 引入双切片（`>=0.16s`）触觉丢失防抖与刹停后复核，彻底消灭假 `payload_dropped`；收紧夹爪闭合目标 `0.0` 并提升伺服 `kp=360`；
     - `skill_approach_and_grasp` 新增已持物保护锁（防误张爪扔物）与 `_mobile_approach_hint` 底盘逼近建议；
     - `skill_navigate_to` 新增 `front_wide_m`（`±30°`）、`2` 步切线冷却、`yaw_err > 70°` 原地优先转正及 `max_segments=16`；`skill_drive_heading` 新增窄缝自动居中微偏与降速；
     - `controller.py` `unknown_tool` 报错直接附带 `available_tools` 清单。
- **回归验证**：
  - `.venv/bin/python -m pytest -v`：**9/9 passed**（新增 `test_v041_sop_root_hub_hold_guard_and_ergonomics`）
  - `cd studio-app && npm run typecheck && npm run build:server && npm run build:web`：**0 错误通过**

---

## v0.5.0 (2026-12-17) · 独立品牌代号 RoboCub + 双引擎常驻守护器 + 原子自升级与自动回滚闭环

- **问题根因（基于实盘 `runs/app.log` 多次 `[SelfRestart] -> __TEDCUB_EXIT:75__` 后失联 & `EADDRINUSE` 故障）**：
  1. **「假托管」导致 `exit 75` 自杀后无人拉起**：隔离版 Node 核心之前以单次脚本或 `detach.mjs` 启动，无真正的父进程守护器，却意外继承了宿主环境的 `TEDCUB_SHELL_SUPERVISED=1`，导致仓内 AI 每次调用 `tedcub_restart_core` 预构建完成后 `exit(75)` 即永久退出，必须求助外部 AI 重拉。
  2. **双后端割裂**：Python MuJoCo 仿真后端（`8792`）不在自升级闭环内，修改 `src/embodied_studio/` 后无法由 `tedcub_restart_core` 自动过 `pytest` 门禁并热重启。
  3. **无单实例锁 & 前端静默重启未自动刷新**：重复双击启动易触发 `EADDRINUSE`；Chrome `--app` 窗口无原生壳桥接，后端热重启后需手动刷新。
  4. **品牌与版本号未与主 Tedcub 视觉区隔**：窗口顶栏、侧栏与关于页仍沿用 `Tedcub` 与 `0.1.35` 版本号。
- **核心改动**：
  1. **独立品牌代号 `RoboCub` 与独立版本体系 `v0.5.0 (005)` (`pyproject.toml`, `studio-app/package.json`, `server/src/index.ts`, `web-chat/index.html`, `manifest.webmanifest`, `Sidebar.tsx`, `ActivityRail.tsx`, `AboutSettingsPanel.tsx`, `DraftStage.tsx`, `TedcubDiceAvatar.tsx`, `i18n.ts`)**：
     - 窗口标题动态同步为 `RoboCub v0.5.0 · EmbodiedLimb`，左侧导航栏与关于页独立展示 `RoboCub` 品牌徽章与语义化版本号。
  2. **双引擎常驻微守护器 (`scripts/studio_supervisor.mjs`) + 幂等一键入口 (`启动机器人聊天台.command`)**：
     - 单实例锁 `runs/supervisor.lock` + 状态快照 `runs/supervisor.json` + 本机环回 Bearer 鉴权控制面（`127.0.0.1:8791`）；
     - 统一托管 MuJoCo（`8792`）与 RoboCub Node（`8790`），清洗外部继承变量并仅由守护器显式注入 `TEDCUB_SHELL_SUPERVISED=1`；
     - 捕获 `exit 75` 亚秒级拉起、异常崩溃退避+熔断，并内置 **已知良好快照（`.last_good`）+ 启动健康探活自动回滚保险丝**（新包启动崩溃或超时自动回滚旧版，永不自锁）；
     - `启动机器人聊天台.command` 幂等复用在跑守护器（支持 `--stop` / `--restart`），关闭终端窗口不中断服务。
  3. **双引擎原子自升级闭环与前端无感自动刷新 (`harness-pi/src/host-tools.ts`, `harness-pi/src/agy-acp-client.ts`, `server/src/index.ts`, `web-chat/src/api.ts`, `App.tsx`, `RobotStudioTab.tsx`)**：
     - `tedcub_restart_core` 升级支持 `target: "auto" | "web" | "sim" | "node" | "all"`：自动识别改动范围并依次通过 `build:web` / `.venv/bin/python -m pytest -q` / `build:server` 门禁（任一失败拒绝重启）；仅 Python 改动时直接经守护器热重启 `8792` 不断开对话；
     - 新增 `/api/plugins/robot-studio/supervisor` 状态与重启接口，并在右侧仿真台顶栏提供一键「重启仿真」按钮；
     - 前端利用全局 SSE `onDisconnect/onReconnect` 零轮询监听核心 `startedAtMs` 变更，升级重启后自动弹轻提示并无感 `reload()`。
- **回归验证**：
  - `node scripts/verify_supervisor.mjs`：**PASS**（单实例锁、Bearer 鉴权、`sim` 热重启不断 `node`、`exit 75` 自动拉起、破损构建自动回滚 `.last_good`、优雅双停）
  - `npm --prefix studio-app run test:self-restart`：**7/7 passed**
  - `npm --prefix studio-app run typecheck && build:web && build:server`：**0 错误通过**
  - `.venv/bin/python -m pytest -q`：**8/8 passed**
- **UI 窄栏自适应补充修复 (`RobotStudioTab.tsx`)**：
  - 修复右侧仿真台顶栏在窄宽度下 `flex-1` 与按钮组横向重叠遮挡下拉框的问题：改为 `grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)]` 独占第一行展示「在线灯 + 机器人切换 + 场景切换」；
  - 移除与左侧导航栏重复的「调试台」按钮及冗余的「归零」按钮，将最核心的「重置」与「重启仿真」收束到状态条右侧，并补齐深色模式对比度样式。

---

## v0.4.0 (2026-12-17) · 持物脊髓反射 + 本体感觉信封 + 关键节点过程自检 + SOP 跨形态神经回路接通

- **问题根因（基于 `@差速移动操作车控台` 实盘 Trace `tr_d7ea695d`：295.3s / 48 步 / 22 错 / 52 次撞箱 / 空手绕圈）**：
  1. **收臂误松夹爪丢物（致命 `edge_runtime` 缺陷）**：`skill_drive_heading` 与 `skill_navigate_to` 在末端 `z < 0.22m` 时调用 `sim.reset_robot_pose()`，该函数硬编码将 `finger_left / finger_right` 设为 `0.032`（全张开），导致刚抓起的方块一出发就当场落地（且重抓后二次落地）。
  2. **返回值“感官截肢” & 过程自检缺位**：小脑行驶与抓取技能返回值未携带最新本体感觉（`held_object`、双指触觉力、跌落/撞击事件），且行驶切片未监测持物滑脱，导致小车空手跑了 20 多步直到终点 `skill_verify_task` 才发现东西已丢。
  3. **工具契约与人设漂移（36% 错误属猜名/猜参）**：`capabilities()` 只返回工具名不返回参数签名，技能坐标命名不统一（`x/y` vs `target_x/target_y`），`chat.db` 旧人设残留已废弃的 `robot_act` / `expected_observation_id`。
  4. **SOP 神经回路断电（`unitsCount: 0, fieldNotesCount: 0`）**：`runs/tedcub-data/sop-workspace.yaml` 为空，未挂载仓内 `sop/robots/*.sop.md` 与 `sop/trails.log`，两套 SOP 孤岛未连通。
  5. **避障局部震荡 & 四层归因漏记**：`skill_navigate_to` 每拍先朝目标回转再避障，导致反复磕碰 `room_crate_mid`；14 次小脑/硬件失败未合并 `fault_layer` 导致控制台统计为 0；`RobotConsoleStage.tsx` 落地震动字段名错配（`object` vs `object_ref`）。
- **核心改动**：
  1. **真物理保爪收臂与持物脊髓反射 (`physics/sim.py`, `physics/sensors.py`, `bridge/cerebellum.py`)**：
     - 新增 `tuck_arm_preserve_gripper()`（只收臂关节、严格保留夹爪闭合），在 `drive_wheels()` 0.08s 切片中增加 `stop_on_drop` 持物滑脱即刹反射；
     - 持物行驶自动切换平顺限速模式（`lin=0.28, ang=0.72`），一旦中途丢物立即返回 `payload_dropped` 急停引导就地重抓；
     - `skill_navigate_to` 新增 `detour_cooldown` 切线跟随状态机，消除对箱子“绕开→立刻转回→再撞”的局部震荡；`sensors.py` 新增窗口增量事件接口 `consume_window_events()`。
  2. **统一本体感觉信封 + 关键节点过程自检 + 参数别名与四层归因 (`bridge/controller.py`, `bridge/protocol.py`, `harness-pi/src/robot-studio-plugin.ts`)**：
     - 所有物理执行工具统一通过 `_attach_proprioception()` 返回 `proprioception`（`held_object`、`tactile_force_N`、`battery_pct`、`events`、`sim_time_s`）与最新 `observation_id`；
     - 新增可选过程自检工具 `robot_check(check='grasp'|'clearance'|'task'|'all')`，支持抓后即检、过窄缝净空自检与终局裁判；
     - `capabilities()` 升级输出 `tool_contracts` 参数契约；`call_tool()` 兼容 `x/y` ↔ `target_x/target_y` / `center_x/center_y` 与夹爪 `action/opening_m` 别名；所有失败分支补齐 `fault_layer` 与 `sim_time_s`。
  3. **打通 SOP.md v0.3 跨形态神经回路 (`sop/robotics_master.sop.md`, `sop/core/embodied_reflex.sop.md`, `sop/robots/*.sop.md`, `sop_memory/kernel.py`, `runs/tedcub-data/sop-workspace.yaml`, `runs/tedcub-data/trails.log`)**：
     - 建立「跨形态通用具身反射单元（`embodied-reflex-core`）+ 机型本体单元（`diff-rover-arm` / `so101-arm`）+ 意图总控（`robotics-master`）」三层稀疏激活网络，挂载进 Tedcub 运行时 `sop-workspace.yaml`；
     - 实测 `sop_validate_graph` 0 错误 0 警告，`sop_activate` 命中 `robotics-master (score=42)`，激活 `3` 个 SOP 单元与 `3` 组 Field Notes；
     - `SopMemoryKernel.append_trail()` 自动双写镜像至 `runs/tedcub-data/trails.log`，实现试错经验跨次自进化；
     - 同步升级 `chat.db` 中双机器人控台人设提示词与前端控制台 `sim_time_s` / 落地震动展示。
- **版本管理与回归验证**：
  - Git 标签体系：`v0.1.0` → `v0.2.0` → `v0.3.0` → `v0.4.0`，同步建立 [CHANGELOG.md](file:///Users/maohuhu/进行中的项目/编程项目/实验项目/embodied-limb-studio/docs/CHANGELOG.md) 版本演进总账。
  - `.venv/bin/python -m pytest -v`：**8/8 passed (3.60s)**（新增持物收臂行驶防丢回归、本体感觉信封、`robot_check`、坐标别名、SOP 图校验与实时稀疏激活测试）。
  - `cd studio-app && npx --workspace @chat-sop/web-chat tsc --noEmit && npm run build:web && npm run build:server`：**0 错误通过**。

---

## v0.3.0 (2026-12-17) · 黑盒防作弊隔离 + 物理传感补全 + 自主绕障 + 工作台职责重构（左调试台 / 右监控台）

- **问题根因（基于 `@差速移动操作车控台` 首轮实测 `room_57391d56` 与 UI 复查）**：
  1. **工具协议 Schema 漂移**：`robot-studio-plugin.ts` 与 `controller.py` 存在工具名/字段名漂移（`expected_observation_id` vs `observation_id`、`object_id` vs `x/y`），且未知工具在 `_check_write_guards` 之后才校验，导致误报 `stale_observation`。
  2. **前向 LiDAR 被自家炮塔遮盲 & 底盘撞障无反馈**：`sim.py` 射线检测未将机器人整棵子树的 geom 隔离到独立 group，导致 `-30°~+30°` 前向射线全被 `turret_housing` 在 `0.037m` 截断；`read_tactile()` 与 `drive_wheels()` 未监测车体碰撞与堵转。
  3. **独立裁判放行骑线外探**：`verifier.py` 允许物体半边探出绿区外。
  4. **右侧仿真台 UI 过载且「本体遥测」报错**：前端错误地将 `wrist_rangefinder` 字典和 `onboard_lidar` 数组当成数字/对象调用 `.toFixed()` / `Number()` 导致渲染报错或 `NaN`，且快捷按钮沿用了旧参数契约。
- **核心改动**：
  1. **黑盒隔离与模块化传感器套件 (`physics/sensors.py`, `physics/sim.py`, `bridge/membrane.py`, `bridge/controller.py`)**：
     - 严格区分黑盒感知 (`include_ground_truth=False`) 与舞台监控真值，禁止向 AI 暴露场景物体/落区绝对坐标；
     - 新增可插拔传感模块 `SensorSuite`：IMU 冲击与落地震动监测、电池电量/电压/瞬时功耗、环境与电机温度探针、VOC/气味传感；
     - 机器人子树全部归入独立 `geomgroup=2`，前向 9 束 LiDAR 彻底去遮挡（实测 `0°` 精确命中 `room_crate_mid`）；`drive_wheels()` 升级为 0.08s 闭环分段切片 + 碰撞即刹 + 堵转/震动上报。
  2. **小脑闭环避障导航 & 严格裁判 & 四层故障归因 (`bridge/cerebellum.py`, `physics/verifier.py`, `bridge/protocol.py`, `bridge/controller.py`, `harness-pi/src/robot-studio-plugin.ts`)**：
     - 新增 `skill_navigate_to` 纯机载感知闭环绕障技能（结合里程计、9 扇区 LiDAR 与撞击反馈自动绕开 `room_crate_mid` 并抵达目标作业位）；
     - 收紧 `evaluate_zone_placement` 为全包络不外探校验；
     - 落地四层故障归因标签（`control_software` / `edge_runtime` / `robot_hardware` / `world_scene`）与结构化执行流水账本（`/api/diagnostics/runs`、`/api/diagnostics/clear`），修复未知工具先验校验顺序，对齐 `robot-studio-plugin.ts` 单一真源 Schema。
  3. **右侧仿真舞台瘦身 + 左侧专属运行调试控制台 (`RobotStudioTab.tsx`, `RobotConsoleStage.tsx`, `ActivityRail.tsx`, `App.tsx`)**：
     - 右侧 `RobotStudioTab` 专注极简舞台监控：动态 `/api/catalog` 机型+场景切换、实时状态条、**完整任务实时回放器（播放/暂停/逐帧/0.5x~2x倍速/进度条/动作标签）**、机载双视角与全部契约对齐的快捷按钮；
     - 左侧工具栏新增「机器人运行调试控制台」(`robot-console`)，集中承载运行流水、四层故障筛选排查、100% 类型安全的模块化传感/9扇区雷达/关节遥测，以及仓内 SOP 与 `trails.log` 维护。
- **回归验证**：
  - `.venv/bin/python -m pytest -q`（6/6 全过，含 LiDAR 去遮挡、撞箱即刹、严格全包络裁判、黑盒防作弊、模块化传感、`skill_navigate_to` 自动绕箱与四层故障日志）
  - `cd studio-app && npx --workspace @chat-sop/web-chat tsc --noEmit && npm run build:web && npm run build:server`（0 错误通过）
  - 独立端口 HTTP 端到端烟雾测试（覆盖 `/api/catalog`、`/api/state`、`/api/diagnostics/runs`、`/api/recordings`、`/api/camera/*.png`、`/api/env/switch`、`/api/robot/tool` 全部 200 OK）

---

## v0.2.0 (2026-12-17) · 完整复用隔离版 Tedcub UI 框架 + 原生右侧栏机器人插件 (`robot-studio`)

- **架构升级**：不再另造简易前端，改为将 Tedcub 完整前端与内核框架单向克隆至本仓独立目录 `studio-app/`（100% 物理隔离：独立端口 `8790`、独立数据目录 `runs/tedcub-data/`、独立 SOP 目录 `sop/`，零改动 `chat-sop-os` 与 `_SOP中枢`），并把真物理机器人视窗以原生右侧栏插件形式无缝挂入 Tedcub `RightPaneHost`。
- **核心改动**：
  1. **Layer 1 右侧栏插件**：新增 `studio-app/packages/web-chat/src/plugins/robot-studio/`（`RobotStudioTab.tsx`），内置可拖拽旋转/滚轮缩放的全局 3D 视窗、动作帧回放轴、机载前置/手腕双视角（带视觉锚点开关）、小脑一键实操条、安灯停线恢复条、本体关节/触觉/LiDAR 遥测与仓内 SOP & `trails.log` 看板，通过 SSE 实时随 AI 动作同步。
  2. **Layer 2C 全通道单一真源工具面**：新增 `studio-app/packages/harness-pi/src/robot-studio-plugin.ts` 并接入 `mcp-bridge.ts` / `tools.ts` / `engine.ts`，向 AGY / Claude CLI（MCP）与 OpenAI / Ollama / ZenGate（Pi 运行时）统一暴露 `tedcub_robot_observe`、`tedcub_robot_act`、`tedcub_robot_env` 三个工具，AI 调用时自动拉起右侧栏「机器人仿真台」。
  3. **Layer 2 后端透明代理与双进程一键启动**：在 `studio-app/packages/server/src/index.ts` 增加 `/api/plugins/robot-studio/status` 与 `/api/plugins/robot-studio/proxy/*`（含 SSE 透传至 `127.0.0.1:8792`）；新增 `scripts/seed_robot_rooms.mjs` 幂等预置「SO-101 机械臂控台」「差速移动操作车控台」两个专属搭档单聊，并升级 `启动机器人聊天台.command`。
- **回归验证**：
  - `npm --prefix studio-app run typecheck && build:web && build:server`（0 错误一次通过）
  - `.venv/bin/python -m pytest -q`（5/5 全过，2.99s）
  - 实盘验证 `8790`（隔离版 Tedcub）+ `8792`（MuJoCo 仿真）双服务联调、代理图流 HTTP 200 与独立桌面窗口 SSE 实况连通；确认 `chat-sop-os` `git status` 为空。

---

## v0.1.0 (2026-12-17) · 独立仓初始化、真物理机体落地与首轮实测排雷

- **里程碑**：建立 100% 物理隔离的 `embodied-limb-studio` 实验仓，落地两款真实物理机械结构（`so101_arm` 真 6 轴铰接机械臂、`diff_rover_arm` 真差速摩擦轮移动操作车 + 5 轴臂）、DLS 雅可比逆运动学、细胞膜感官脱水、视觉空间锚点、小脑确定性技能、独立物理裁判、仓内隔离 SOP.md 记忆内核，以及专属双栏「机器人控制聊天界面」。
- **首轮实盘与单测捕获并修复的 4 个真实 Bug**：
  1. **MuJoCo 腕部相机双姿态冲突 & 差速车前置相机仰角反向**：移除 `<camera name="wrist">` 冗余 `euler` 属性改用纯 `xyaxes="1 0 0 0 -1 0"`；修正 `diff_rover_arm` 前置 `robot` 相机 `xyaxes` 使视锥向下 `-28°` 对准前方地面与物体，4 个视觉锚点全部命中投影。
  2. **差速轮载重摩擦牵引不足**：将前后万向脚轮抬高 `1.5mm` 使 17kg 整车法向载荷稳压橡胶主动轮，并将轮毂速度伺服提升至 `kv=45, forcerange=[-60, 60]`，实测直行零偏航、差速原地转向响应线性且撞击实体货箱完全阻挡不穿模。
  3. **macOS 子线程调用 MuJoCo 离屏 OpenGL 阻塞**：收紧 `StudioRuntime._run_on_main`，严禁任何工作线程绕过主线程队列直接触发 `mujoco.Renderer`，彻底根治多线程渲染卡死。
  4. **跨房间切换后物理控制租约（Lease）未及时释放**：在 `RobotChatEngine._run_turn` 结束 `finally` 与 `switch_environment` / `resolve_andon` 处自动释放租约，做到「运行中严格防并发抢锁、结束后即刻平滑移交」。
- **回归验证**：`.venv/bin/python -m pytest -v`（5/5 全过，2.56s）+ 独立真实端口启动与 CLI `call robot_observe` 实盘验收通过。
