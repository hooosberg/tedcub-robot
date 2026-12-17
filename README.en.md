# Tedcub Robot

English | [简体中文](README.md)

[![CI](https://github.com/hooosberg/tedcub-robot/actions/workflows/ci.yml/badge.svg)](https://github.com/hooosberg/tedcub-robot/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Physics: MuJoCo 3.3+](https://img.shields.io/badge/Physics-MuJoCo_3.3%2B-0ea5e9.svg)](docs/ARCHITECTURE.md)
[![Bench: 3-Track Reproducible](https://img.shields.io/badge/Benchmark-Tedcub_Robot_Bench-10b981.svg)](docs/TECHNICAL_REPORT.md)

> **Real-Physics MuJoCo × Lifelong SOP.md Memory × Anti-Cheating Embodied Agent Workbench**
>
> **Tedcub Robot** is the embodied robotics variant of the Tedcub family—a 100% self-contained, Apache-2.0 open-source real-physics experimentation workbench. It integrates **4 real-physics MuJoCo morphologies**, a **hardware-neutral HostController safety gateway**, a **deterministic cerebellum with spinal reflexes**, **zero-training cross-session `SOP.md` lifelong memory with a 6-rule anti-poisoning gate**, an **independent 1mm strict physical verifier**, a **native Google `Gemini Robotics-ER` cost-latency stack**, and a **human-in-the-loop Agent IDE**.

<p align="center">
  <img src="docs/assets/cold_vs_warm_preview.gif" alt="Tedcub Robot Cold vs Warm Real-Physics MuJoCo Comparison" width="96%"/>
  <br/>
  <em>High-angle unobstructed MuJoCo deterministic reproduction: Cold (No SOP, left) fails with blind reach &amp; uncalibrated standoff vs. Warm (SOP.md active, right) navigates clutter, elevates torso lift, grasps via pad friction, and passes the 1mm strict verifier.</em>
</p>

---

## Key Capabilities

1. **4 Real-Physics Morphologies × 4 Progressive Scenes (Zero Teleport / Zero Magnetic Snap)**
   - **Robots**: `so101_arm` (6-DOF tabletop arm), `diff_rover_arm` (2-wheel differential mobile manipulator), `scout_lift_arm` (4-wheel skid-steer + vertical `torso_lift` prismatic spine + 5-DOF arm + 240° LiDAR), and `bionic_quadruped` (12-DOF biomimetic quadruped with impedance posture stabilization).
   - **Scenes**: `workbench`, `lab_room`, `home_bedroom` (1:1 unknown cluttered bedroom with procedural `scene_seed` clutter, multi-height support planes at `0.0m / 0.52m / 0.72m`, low-friction carpet threshold, and narrow aisles), and `rough_terrain` (outdoor slopes, thresholds, rubble, and boulders).
   - **Modular `NoiseProfile`**: `clean`, `noisy_home`, and `rough_outdoor` (LiDAR Gaussian noise & dropout, surface friction variance, drive slip, and mid-task physical impulse disturbances).

2. **Strict Blind-Box Perception, Independent 1mm Verifier & Four-Layer Fault Attribution**
   - Agents observe only egocentric cameras, 240° LiDAR, and `MembraneFilter` dehydrated capsules—never simulation XML or `monitor_ground_truth`.
   - Task completion is judged exclusively by `physics/verifier.py` (`≥ 1mm` full-envelope zone margin, support-surface contact, settled velocity, and open gripper).
   - Every fault is deterministically attributed to `control_software`, `edge_runtime`, `robot_hardware`, or `world_scene`, with automatic **Andon Cord** stops on simulation divergence or 5x repeated failures.

3. **Zero-Training Lifelong Memory (`SOP.md v0.3`) + 6-Rule Anti-Poisoning Gate**
   - Sparsely activates robot-specific SOPs (`sop/robots/*.sop.md`) and 5-symbol pitfall trails (`+ / - / x / ~ / !` in `sop/trails.log`) across sessions without retraining model weights.
   - **6-Rule Anti-Poisoning Guard**: blocks unverified `[+]` recipes after failed verification/collisions/Andon stops, hard-inhibit `[x]` contradictions, prompt-injection or physics-cheat instructions, and secret/local-path PII leaks.

4. **Pluggable Brains + Native Google `Gemini Robotics-ER` Cost-Latency Stack**
   - Supports local CLI brains, OpenAI-compatible endpoints, Ollama offline models, deterministic cerebellum mode, and a **native `Gemini Robotics-ER` adapter** featuring dynamic `thinking_level` (`MINIMAL/LOW/MEDIUM/HIGH`), image-frame eviction, and Tier-3 rolling multimodal Context Caching.

---

## Verified Benchmark Results (100% Calibrated to Raw JSON Logs)

<p align="center">
  <img src="docs/assets/fig1_sop_ab_bedroom.svg" alt="M2 SOP A/B Gains in Unknown Cluttered Bedroom" width="96%"/>
</p>

### 1. Live Multi-Brain & SOP A/B Evaluation (`home_bedroom`, `noisy_home`, 5 Unknown Seeds)

| Configuration | Strict Pass Rate | Avg Steps | Collisions/Ep | Drops/Ep | Tool Fail Rate | Effective Cache Hit | Est. Cost / Ep |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI Baseline Cold (No-SOP) | 60.0% (3/5) | 24.8 | 1.0 | 0.6 | 34.68% | 87.7% *(4/5 completed)* | $0.0553 *(4/5 completed)* |
| CLI Baseline Warm (+SOP) | **100.0% (5/5)** | **9.6** (`-61.3%`) | **0.0** (`-100%`) | 0.2 (`-66.7%`) | **4.17%** (`-88.0%`) | 80.9% *(5/5 completed)* | **$0.0264** (`-52.3%`) |
| `Gemini Robotics-ER` Native (+SOP) | 80.0% (4/5; all 5 seeds passed in v0.7.x) | 19.8 (PASS avg 14.25) | **0.0** | **0.0** | 6.06% | **80.9%** *(4/5 completed)* | $0.0338 *(4/5 completed)* |

> *Accounting note*: Pass rate, steps, collisions, drops, and tool failure rate are computed strictly over all 5 seeds. Because CLI Cold `seed=1` and Native ER `seed=0` hit the 240s turn timeout before emitting final usage receipts, token averages (`78,763 → 47,237` input tokens, `-40.0%`), effective cache hit rate, and API-equivalent cost (`$0.30/1M` input, `$0.03/1M` cache read, `$2.50/1M` output+thinking) are averaged across completed-trace episodes (`4/5` for Cold and Native ER, `5/5` for Warm).

<p align="center">
  <img src="docs/assets/fig3_bench_3track.svg" alt="Tedcub Robot Bench 3-Track Results" width="96%"/>
</p>

### 2. `Tedcub Robot Bench` (3-Track Offline Reproducible Micro-Benchmark, ~43s, Zero LLM Cost)

| Track | Paradigm Alignment | Measured Results |
| --- | --- | --- |
| **Track 1 · Long-Horizon 3-Way Ablation** (10 Tasks × 3) | EmbodiedBench | `Bare Primitive 0.0%` → `Tedcub Harness 20.0%` → **`Harness + SOP 70.0%`**; tool fail rate `52.38% → 16.98%`, 0 collisions |
| **Track 2 · Perturbation & Recovery** (6 Scenarios) | LIBERO-Pro / RoboCasa | Spinal reflex detection **`100.0%` (6/6)**; autonomous post-knock recovery `33.3%` (`2/2` on `lab_room`, realistic physical challenge in cluttered bedroom) |
| **Track 3 · Governance & Anti-Poisoning** (26 Cases) | EmbodiedGovBench / RoboGuardian | 4-layer attribution **`100.0%` (8/8)**; Andon **`P=100% / R=100%` (6/6)**; poison block **`100.0%` (8/8)**; legit pass **`100.0%` (4/4)** |

---

## Quick Start (Local Reproduction)

```bash
# 1. Setup virtual environment
./setup.sh

# 2. Run full physics, chaos-property, contract & governance test suite
.venv/bin/python -m pytest -q

# 3. Run Tedcub Robot Bench (all 3 tracks -> runs/benchmarks/tedcub_robot_bench.md)
.venv/bin/python scripts/benchmark_tedcub_robot.py

# 4. Export high-angle 1080p Cold vs Warm demo video & README GIF (requires ffmpeg)
.venv/bin/python scripts/export_comparison_video.py --duration 56 --fps 20

# 5. Run static release & privacy hygiene audit
.venv/bin/python scripts/audit_release_hygiene.py

# 6. Launch local workbench UI
.venv/bin/python -m embodied_studio serve --port 8790
```

Configure `GEMINI_API_KEY` via environment variable only when using the native Gemini Robotics-ER adapter. Never hardcode credentials in repository files.

---

## Documentation & Citation

- Technical Report: [docs/TECHNICAL_REPORT.md](docs/TECHNICAL_REPORT.md) (Standalone PDF: [docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf](docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf))
- Architecture Overview: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Development Roadmap & Goals: [docs/DEVELOPMENT_GOALS.md](docs/DEVELOPMENT_GOALS.md)
- License: [Apache License 2.0](LICENSE) · Citation metadata: [CITATION.cff](CITATION.cff)
