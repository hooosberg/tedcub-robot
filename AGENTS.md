# EmbodiedLimb Studio · 独立实验仓工程铁律

本目录是一个 **100% 独立隔离的具身智能机器人实验仓**（`embodied-limb-studio`），与主产品 Tedcub（`chat-sop-os`）及个人 `_SOP中枢` 零共享运行时、零共享数据库、零反向修改。

## 1. 五层单向隔离架构

```text
Layer 5  专属机器人聊天前端 (src/embodied_studio/web/)
           └─ 仅通过本仓 HTTP/SSE 接口通信：左侧聊天控制流 + 右侧实时双视角/遥测/SOP面板
Layer 4  聊天引擎与多大脑适配层 (src/embodied_studio/chat/ + server.py)
           └─ SQLite 独立会话库、运行中插话 Steer、安灯停线确认卡、可插拔大脑 (agy/claude/openai/ollama/cerebellum)
Layer 3  仓内隔离 SOP.md 记忆内核 (src/embodied_studio/sop_memory/ + sop/)
           └─ 按 robot_id 稀疏激活 *.sop.md、5符号 trails.log 避坑账本、run.yaml 断点账本
Layer 2  通用机器人上位机桥接框架 (src/embodied_studio/bridge/)  ★ 核心资产 ★
           └─ RobotAdapter 协议、observation_id 锁步、两分法归因 (bridge vs simulation)、
              物理租约 Lease、细胞膜感官脱水、小脑确定性技能、FastMCP stdio
Layer 1  真物理仿真沙盒 (src/embodied_studio/physics/)
           └─ MuJoCo 真关节/真轮地摩擦/真连杆碰撞模型、阻尼最小二乘 IK、多视角相机+视觉锚点、独立物理裁判
```

## 2. 核心不可违背红线

1. **绝不污染外部仓库**：所有代码、SOP 规范、痕量日志、SQLite 聊天库与仿真录像全部落盘在本仓库（`sop/`、`runs/`），严禁读写 `chat-sop-os` 或 `_SOP中枢`。
2. **真物理优先，拒绝作弊**：禁止对物体使用吸附、强制写 `qpos` 瞬移搬运或忽略碰撞；抓取必须靠真实夹爪指垫接触摩擦力；移动底盘必须靠轮地摩擦与真实车体碰撞。
3. **两分法故障归因**：`error_domain: "bridge"`（控制参数/限位/过期观测/自碰预警）由 AI 自主纠偏；`error_domain: "simulation"`（物理发散/刚体异常）立即触发安灯停线并由人确认复位。
4. **macOS 主线程渲染铁律**：MuJoCo 离屏 OpenGL `Renderer` 必须统一留在主线程执行，HTTP/聊天线程只通过命令队列交互，严禁在子线程直接调用 MuJoCo 渲染。
5. **独立物理裁判**：AI 声明“已完成”绝不等于任务完成，验收必须由 `physics/verifier.py` 独立检查支撑状态、接触力、离桌高度与速度稳定度。
6. **改动必测必记**：每次修改核心模块后必须跑通 `.venv/bin/python -m pytest -q`，并在 `docs/BUGFIX_LOG.md` 追加记录。
7. **纯软件仿真先行 & 目标驱动自迭代**：当前阶段 **100% 纯软件真物理仿真驱动，不采购任何实体硬件**。所有猴子测试规划、缺陷收口、未知杂乱空间建设（`home_bedroom`）、`Gemini Robotics-ER` 适配与行业对标迭代，必须严格对齐 **`docs/DEVELOPMENT_GOALS.md`** 中的 M1–M4 量化验收门槛与作业契约，并参考 `docs/EXPERIMENT_BENCHMARK.md` 与 `docs/ITERATION_ROADMAP.md` 推进。
