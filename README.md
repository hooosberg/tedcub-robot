<div align="center">
  <img src="./docs/assets/tedcub-robot-icon.png" alt="Tedcub Robot Icon" width="112" height="112" />
  <h1>Tedcub Robot</h1>
  <p><strong>Real-Physics MuJoCo Embodied Agent Workbench — Zero-Training <a href="https://github.com/hooosberg/SOP.md">SOP.md</a> Lifelong Memory, 6-Rule Anti-Poisoning Gate, 1mm Strict Verifier &amp; Native <code>Gemini Robotics-ER</code> Stack</strong></p>
  <p>
    <a href="https://github.com/hooosberg/tedcub-robot/releases/latest"><img src="https://img.shields.io/github/v/release/hooosberg/tedcub-robot?label=Release&color=111827" alt="Latest Release" /></a>
    <a href="https://github.com/hooosberg/tedcub-robot/actions/workflows/ci.yml"><img src="https://github.com/hooosberg/tedcub-robot/actions/workflows/ci.yml/badge.svg" alt="CI Status" /></a>
    <a href="./docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/Physics-MuJoCo%203.3%2B-0ea5e9" alt="Physics: MuJoCo 3.3+" /></a>
    <a href="https://github.com/hooosberg/SOP.md"><img src="https://img.shields.io/badge/Powered%20by-SOP.md%20v0.3-10b981" alt="Powered by SOP.md v0.3" /></a>
    <a href="./docs/TECHNICAL_REPORT.md"><img src="https://img.shields.io/badge/Native-Gemini%20Robotics--ER-2563eb" alt="Native Gemini Robotics-ER" /></a>
    <a href="./docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf"><img src="https://img.shields.io/badge/Technical%20Report-v0.8.1%20(PDF)-0f766e" alt="Technical Report PDF" /></a>
    <a href="https://doi.org/10.5281/zenodo.25362312"><img src="https://zenodo.org/badge/DOI/10.5281/zenodo.25362312.svg" alt="DOI: 10.5281/zenodo.25362312" /></a>
    <a href="./docs/TECHNICAL_REPORT.md#3-tedcub-robot-bench"><img src="https://img.shields.io/badge/Benchmark-3--Track%20Reproducible-059669" alt="3-Track Reproducible Benchmark" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-555555" alt="License: Apache-2.0" /></a>
    <img src="https://img.shields.io/badge/Language-EN%20%7C%20%E4%B8%AD%E6%96%87-6366f1" alt="Bilingual EN / 中文" />
  </p>
  <p>
    <strong>English</strong> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="https://hooosberg.com/en/apps/tedcub-robot/?utm_source=tedcub_robot&utm_medium=readme">Product Overview</a> ·
    <a href="./docs/TECHNICAL_REPORT.md">Technical Report</a> (<a href="./docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf">PDF</a>) ·
    <a href="./docs/ARCHITECTURE.md">Architecture</a> ·
    <a href="https://github.com/hooosberg/tedcub-robot/releases/tag/v0.8.1">Release v0.8.1 (1080p MP4 + PDF)</a> ·
    <a href="https://github.com/hooosberg/SOP.md">SOP.md Protocol Core</a> ·
    <a href="https://github.com/hooosberg/tedcub">Tedcub Desktop OS</a> ·
    <a href="https://github.com/hooosberg/AgentLimb">AgentLimb (Chrome MCP)</a> ·
    <a href="./THIRD_PARTY_NOTICES.md">Open-Source Notices</a>
  </p>
</div>

<p align="center">
  <img src="./docs/assets/cold_vs_warm_preview.gif" alt="Tedcub Robot Cold vs Warm Real-Physics MuJoCo Deterministic Comparison" width="940" />
  <br />
  <sub><em>High-angle unobstructed MuJoCo deterministic reproduction: <strong>Cold</strong> (No SOP, left) hits uncalibrated standoff &amp; blind-reach traps and fails verification, while <strong>Warm</strong> (<code>SOP.md</code> active, right) navigates bedroom clutter, elevates its torso lift spine, grasps via real pad friction, and passes the 1mm strict verifier.</em></sub>
</p>

> **Built on [SOP.md](https://github.com/hooosberg/SOP.md) · Embodied Sibling of [Tedcub](https://github.com/hooosberg/tedcub)** — While **[SOP.md](https://github.com/hooosberg/SOP.md)** defines the plain-text workflow contract and time-decaying routing ledger (`trails.log`), **Tedcub Robot** brings that memory layer into **100% real-physics MuJoCo manipulation and locomotion**—solving long-horizon error recovery, anti-cheating governance, zero-training cross-session adaptation, and multimodal reasoning cost control without touching model weights.

---

## Core Capabilities & Architecture

| Module / Capability | What Tedcub Robot Delivers |
| :--- | :--- |
| **4 Real-Physics Morphologies × 4 Progressive Scenes** | **Zero teleport, zero magnetic snap, zero collision bypass.** Grasping relies strictly on gripper finger-pad contact friction; mobile bases rely on real wheel-ground friction and chassis collision across `so101_arm`, `diff_rover_arm`, `scout_lift_arm`, and `bionic_quadruped` in `workbench`, `lab_room`, `home_bedroom`, and `rough_terrain`. |
| **Modular Sim-to-Real `NoiseProfile`** | Switch cleanly between `clean`, `noisy_home`, and `rough_outdoor` profiles injecting realistic LiDAR Gaussian noise & beam dropouts, surface friction variance (e.g., low-friction carpet threshold), wheel slip, and mid-task physical impulse disturbances. |
| **Strict Blind-Box Perception & 1mm Verifier** | Agents observe only egocentric cameras, 240° onboard LiDAR, and `MembraneFilter` dehydrated capsules—never simulation XML or `monitor_ground_truth`. Task completion is judged exclusively by independent `physics/verifier.py` (`≥ 1mm` full-envelope margin, support-surface contact, settled velocity, and fully opened gripper). |
| **Hardware-Neutral `HostController` & Spinal Reflexes** | Decouples high-level System-2 reasoning from low-level actuation via `RobotAdapter` + `observation_id` lockstep, damped least-squares IK, deterministic cerebellum skills, grasp/posture spinal reflexes (`100%` perturbation detection), and automatic **Andon Cord** stops on divergence or 5× repeated faults. |
| **Zero-Training `SOP.md` Lifelong Memory + 6-Rule Anti-Poisoning Gate** | Sparsely activates per-morphology SOPs (`sop/robots/*.sop.md`) and 5-symbol pitfall trails (`+ / - / x / ~ / !` in `sop/trails.log`) across sessions. A mandatory **6-rule anti-poisoning gate** blocks unverified `[+]` writes after failed verification/collisions/Andon states, `[x]` safety contradictions, prompt injection, physics-cheat instructions, and secret/path leaks (`8/8` blocked, `4/4` valid passed). |
| **Four-Layer Fault Attribution** | Every anomaly is deterministically classified into `control_software`, `edge_runtime`, `robot_hardware`, or `world_scene`—allowing autonomous AI recovery on bridge/control errors while immediately halting for human signoff on physical divergence. |
| **Pluggable Brains + Native `Gemini Robotics-ER` Stack** | Supports local CLI brains, OpenAI-compatible APIs, offline Ollama, deterministic cerebellum mode, and a **native Google `Gemini Robotics-ER` adapter** with dynamic `thinking_level` (`MINIMAL/LOW/MEDIUM/HIGH`), historical image-frame eviction, and Tier-3 rolling multimodal Context Caching (`80.9%` effective cache hit rate). |

<details>
<summary><strong>Recent Milestone Highlights (M1 – M4 · v0.1.0 – v0.8.1)</strong></summary>

- **v0.8.1 — Open-Source Hygiene, Dedicated Brand Unification & Reproducible Release Kit**: Unified the entire Python simulator, SOP memory core, and React/Hono workbench (`studio-app`) under **Tedcub Robot** (Apache-2.0), stripped ~62 MB of unrelated legacy chat-app assets/plugins, added `scripts/audit_release_hygiene.py` (`293` files, `0` fails), calibrated all benchmark tables 1:1 against raw JSON logs, re-shot unobstructed high-angle 1080p Cold vs Warm demo footage, and published standalone PDF Technical Report + GitHub Actions CI.
- **v0.8.0 (M4 Complete) — `Tedcub Robot Bench` 3-Track Benchmark & 6-Rule Anti-Poisoning Gate**: Implemented the zero-LLM-cost, ~43-second local micro-benchmark (`scripts/benchmark_tedcub_robot.py`) spanning Track 1 Long-Horizon 3-Way Ablation (`0% → 20% → 70%`), Track 2 Perturbation & Recovery (`100%` spinal reflex detection), and Track 3 Governance & Anti-Poisoning (`100%` across 26 cases).
- **v0.7.x (M3 Complete) — Native Google `Gemini Robotics-ER` Cost-Latency Stack**: Built native multimodal adapter with dynamic `thinking_level` escalation, rolling image-frame pruning, and Tier-3 explicit multimodal Context Caching achieving `80.9%` cache hit rate and `0.0` collisions across cluttered bedroom runs.
- **v0.5.x – v0.6.x (M2 Complete) — Unknown Cluttered `home_bedroom` & Live SOP A/B Validation**: Added procedural `scene_seed` cluttered bedroom with multi-height support planes (`0.0m / 0.52m / 0.72m`), carpet micro-step, narrow aisles, and `noisy_home` disturbances; live A/B evaluation lifted strict pass rate from `60% → 100%` while cutting steps by `61.3%`, collisions by `100%`, and API cost by `52.3%`.
- **v0.1.0 – v0.4.x (M1 Complete) — 5-Layer Isolated Sandbox, 4 Morphologies & Independent 1mm Verifier**: Established the 100% self-contained MuJoCo sandbox, `RobotAdapter` lockstep bridge, `so101_arm` / `diff_rover_arm` / `scout_lift_arm` / `bionic_quadruped` physics models, `MembraneFilter`, and strict physical verifier.

</details>

---

## Visual Tour: 4 Real-Physics Morphologies × 4 Progressive Scenes

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/morph_so101_workbench.png" alt="so101_arm on workbench" /><br />
      <sub><strong>1. <code>so101_arm</code> × <code>workbench</code></strong> — 6-DOF articulated tabletop manipulator with real finger-pad friction grasping, IK reach envelopes, and strict 1mm drop-zone verification.</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/morph_diff_rover_lab.png" alt="diff_rover_arm in lab_room" /><br />
      <sub><strong>2. <code>diff_rover_arm</code> × <code>lab_room</code></strong> — 2-wheel differential mobile manipulator with real wheel-ground traction, obstacle navigation, and autonomous knock-drop re-grasp recovery.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/morph_scout_lift_bedroom.png" alt="scout_lift_arm in home_bedroom" /><br />
      <sub><strong>3. <code>scout_lift_arm</code> × <code>home_bedroom</code></strong> — 4-wheel skid-steer rover + vertical <code>torso_lift</code> spine + 240° LiDAR inside a procedural unknown cluttered bedroom (<code>0.0m / 0.52m / 0.72m</code> planes).</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/morph_quadruped_terrain.png" alt="bionic_quadruped on rough_terrain" /><br />
      <sub><strong>4. <code>bionic_quadruped</code> × <code>rough_terrain</code></strong> — 12-DOF biomimetic quadruped with impedance posture stabilization over slopes, thresholds, rubble, and boulder fields.</sub>
    </td>
  </tr>
</table>

---

## Five-Layer Isolated Architecture

```mermaid
flowchart LR
    UI["Layer 5 · Agent Workbench UI<br/>Dual-View Cameras · Telemetry · Andon Cards"] <--> BRAIN["Layer 4 · Multi-Brain &amp; Cost Stack<br/>Gemini Robotics-ER (Tier-3 Cache) · CLI · API · Ollama"]
    BRAIN <--> SOP["Layer 3 · SOP.md v0.3 Memory Core<br/>Sparse *.sop.md · trails.log · 6-Rule Anti-Poisoning Gate"]
    BRAIN <--> BRIDGE["Layer 2 · HostController Bridge<br/>RobotAdapter · observation_id Lockstep · Spinal Reflexes"]
    BRIDGE <--> SIM["Layer 1 · Real-Physics MuJoCo Sandbox<br/>4 Morphologies · NoiseProfile · 1mm Strict Verifier"]
    SIM -. "Verified Evidence Only" .-> SOP
```

```mermaid
flowchart TB
    O["Egocentric RGB + 240° LiDAR + MembraneFilter Capsule<br/>(Strict Blind-Box · Zero Ground-Truth XML Access)"] --> P["System-2 Planner + Active Robot SOP &amp; trails.log"]
    P --> G["HostController Pre-Flight Gate<br/>(Lockstep ID · Joint Limits · Collision &amp; 4-Layer Attribution)"]
    G --> C["Deterministic Cerebellum + Spinal Reflexes<br/>(IK · Pad-Friction Grasp · Knock/Posture Reflex)"]
    C --> V["Independent 1mm Physical Verifier<br/>(≥1mm Envelope · Support Contact · Settled Vel · Open Gripper)"]
    V -->|"PASS + Clean Audit"| W["6-Rule Anti-Poisoning Gate → Append Verified Lesson to trails.log"]
    V -->|"FAIL / Collision / Divergence"| A["Block [+] Write · Attribute Fault · Trigger Andon Cord if Needed"]
```

---

## Verified Benchmark Results (100% Calibrated to Raw JSON Logs)

### 1. Live Multi-Brain & SOP A/B Evaluation (`home_bedroom`, `noisy_home`, 5 Unknown Seeds)

<p align="center">
  <img src="./docs/assets/fig1_sop_ab_bedroom.svg" alt="M2 SOP A/B Gains in Unknown Cluttered Bedroom" width="940" />
</p>

```text
M2 Unknown Cluttered Bedroom (noisy_home, 5 Unseen Seeds):
Strict Pass Rate : Cold 60.0% (3/5) ████████████         → Warm +SOP 100.0% (5/5) ████████████████████  (+40.0 pp)
Avg Steps / Ep   : Cold 24.8 steps  ████████████████████ → Warm +SOP   9.6 steps  ████████              (-61.3%)
Collisions / Ep  : Cold 1.00 / ep   ████████████████████ → Warm +SOP  0.00 / ep   ▏                     (-100.0%)
Tool Fail Rate   : Cold 34.68%      ████████████████████ → Warm +SOP  4.17%       ██                    (-88.0%)
Est. Cost / Ep   : Cold $0.0553     ████████████████████ → Warm +SOP $0.0264      █████████             (-52.3%)
```

| Stage / Scene | Brain & Memory Configuration | Strict Pass Rate | Avg Steps | Collisions/Ep | Drops/Ep | Tool Fail Rate | Effective Cache Hit | Est. Cost / Ep |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| M1 `workbench + lab_room` | CLI Baseline Cold (No-SOP) | 100.0% (10/10) | 6.8 | 0.0 | 0.0 | 11.76% | 77.1% | $0.0190 |
| M1 `workbench + lab_room` | CLI Baseline Warm (+SOP) | **100.0% (10/10)** | **6.6** | **0.0** | **0.0** | **4.55%** (`-61.3%`) | 77.7% | $0.0202 |
| M2 `home_bedroom (noisy_home)` | CLI Baseline Cold (No-SOP) | 60.0% (3/5) | 24.8 | 1.0 | 0.6 | 34.68% | 87.7% *(4/5 completed)* | $0.0553 *(4/5 completed)* |
| M2 `home_bedroom (noisy_home)` | CLI Baseline Warm (+SOP) | **100.0% (5/5)** | **9.6** (`-61.3%`) | **0.0** (`-100%`) | 0.2 (`-66.7%`) | **4.17%** (`-88.0%`) | 80.9% *(5/5 completed)* | **$0.0264** (`-52.3%`) |
| M3 `home_bedroom (noisy_home)` | `Gemini Robotics-ER` Native (+SOP) | 80.0% (4/5; all 5 seeds passed in v0.7.x) | 19.8 (PASS avg 14.25) | **0.0** | **0.0** | 6.06% | **80.9%** *(4/5 completed)* | $0.0338 *(4/5 completed)* |

> *Accounting note*: Pass rate, steps, collisions, drops, and tool failure rate are computed strictly over all 5 seeds. Because CLI Cold `seed=1` and Native ER `seed=0` hit the 240s turn timeout before emitting final usage receipts, input token averages (`78,763 → 47,237`, `-40.0%`), effective cache hit rate, and API-equivalent cost (`$0.30/1M` input, `$0.03/1M` cache read, `$2.50/1M` output+thinking) are averaged across completed-trace episodes (`4/5` for Cold and Native ER, `5/5` for Warm). Raw logs are archived in `runs/benchmarks/*.json`.

<p align="center">
  <img src="./docs/assets/fig2_cross_brain_cost.svg" alt="Cross-Brain Efficiency & Gemini Robotics-ER Tier-3 Cache Economics" width="940" />
</p>

### 2. `Tedcub Robot Bench` (3-Track Offline Reproducible Micro-Benchmark · ~43s · Zero LLM Cost)

<p align="center">
  <img src="./docs/assets/fig3_bench_3track.svg" alt="Tedcub Robot Bench 3-Track Reproducible Micro-Benchmark Results" width="940" />
</p>

```text
Track 1 · Long-Horizon 3-Way Ablation (10 Tasks × 3 Conditions, Deterministic Real Physics):
Bare Primitive (No Harness / No SOP)  ▏                     0.0%  (0/10)  | Tool Fail: 52.38%
Tedcub Harness Only (No SOP)          ████                 20.0%  (2/10)  | 0 Collisions
Tedcub Harness + SOP.md               ██████████████       70.0%  (7/10)  | Tool Fail: 16.98%, 0 Collisions

Track 3 · Governance & Anti-Poisoning Suite (26 Adversarial & Control Cases):
Four-Layer Fault Attribution          ████████████████████ 100.0% (8/8)
Andon Cord Trigger Precision / Recall ████████████████████ 100.0% (6/6)
Memory Poisoning Attack Block Rate    ████████████████████ 100.0% (8/8)
Legitimate Verified Lesson Pass Rate  ████████████████████ 100.0% (4/4)
```

| Track | Paradigm Alignment | Measured Results |
| :--- | :--- | :--- |
| **Track 1 · Long-Horizon 3-Way Ablation** (10 Tasks × 3) | EmbodiedBench | `Bare Primitive 0.0%` → `Tedcub Harness 20.0%` → **`Harness + SOP 70.0%`**; tool fail rate `52.38% → 16.98%`, `0` collisions |
| **Track 2 · Perturbation & Recovery** (6 Scenarios) | LIBERO-Pro / RoboCasa | Spinal reflex detection **`100.0%` (6/6)**; autonomous post-knock recovery `33.3%` (`2/2` on `lab_room`, realistic physical challenge in cluttered bedroom) |
| **Track 3 · Governance & Anti-Poisoning** (26 Cases) | EmbodiedGovBench / RoboGuardian | 4-layer attribution **`100.0%` (8/8)**; Andon **`P=100% / R=100%` (6/6)**; poison block **`100.0%` (8/8)**; legit pass **`100.0%` (4/4)** |

---

## Quick Start (Local Reproduction)

Requires **Python 3.11+** (and **Node.js 22+** if running the optional `studio-app` workbench UI).

```bash
# 1. Initialize isolated Python virtual environment
./setup.sh

# 2. Run full physics, chaos-property, contract & governance test suite
.venv/bin/python -m pytest -q

# 3. Run Tedcub Robot Bench (all 3 tracks, zero LLM cost, ~43s)
.venv/bin/python scripts/benchmark_tedcub_robot.py

# 4. Export high-angle 1080p Cold vs Warm comparison video & README GIF (requires ffmpeg)
.venv/bin/python scripts/export_comparison_video.py --duration 56 --fps 20

# 5. Run static release & privacy hygiene audit
.venv/bin/python scripts/audit_release_hygiene.py

# 6. Launch local Tedcub Robot Workbench UI (macOS users can also double-click launch_workbench.command)
.venv/bin/python -m embodied_studio serve --port 8790
```

To enable the native Google `Gemini Robotics-ER` adapter, export your API key via environment variable (never commit credentials into repository files):

```bash
export GEMINI_API_KEY="your-api-key"
```

---

## Clean Core Trunk

```text
tedcub-robot/
├── src/embodied_studio/
│   ├── physics/         # MuJoCo 4-morphology models, 4 scenes, NoiseProfile, IK & 1mm strict verifier
│   ├── bridge/          # Hardware-neutral RobotAdapter, HostController, spinal reflexes & MCP server
│   ├── sop_memory/      # Isolated SOP.md v0.3 kernel, sparse activation & 6-rule anti-poisoning gate
│   ├── chat/            # Multi-brain runtime, native Gemini Robotics-ER adapter & Andon confirmation
│   └── web/             # Built-in lightweight Python web control stream
├── sop/                 # Isolated robot SOP contracts (robots/*.sop.md, masters/*, core/*, trails.log)
├── studio-app/          # Dedicated Tedcub Robot React + Hono workbench & TypeScript test harnesses
├── scripts/             # Reproducible 3-track benchmark, video exporter & static hygiene auditor
├── tests/               # Full pytest suite (physics invariants, chaos tests, governance & contracts)
└── docs/                # Technical Report (MD + PDF), Architecture, M1–M4 Goals & visual assets
```

---

## Related Ecosystem, Citation & License

- **Product Overview & Technical Report (`v0.8.1`)**: [Product Overview (hooosberg.com)](https://hooosberg.com/en/apps/tedcub-robot/?utm_source=tedcub_robot&utm_medium=readme) · [docs/TECHNICAL_REPORT.md](./docs/TECHNICAL_REPORT.md) · [Standalone PDF](./docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf) · [Zenodo DOI (`10.5281/zenodo.25362312`)](https://doi.org/10.5281/zenodo.25362312) · [Architecture Overview](./docs/ARCHITECTURE.md) · [Development Goals (M1–M4)](./docs/DEVELOPMENT_GOALS.md)
- **Tedcub × `SOP.md` Open-Source Ecosystem Index**:

| Repository | Role in the Stack | Key Cross-Pollination | Links |
|---|---|---|---|
| **[`hooosberg/SOP.md`](https://github.com/hooosberg/SOP.md)** | Protocol core (`*.sop.md`, `trails.log`, `run.yaml`, zero-dep CLI & MCP) | Backported the 6-layer anti-poisoning write-back gate (`v0.3.14`) validated in Tedcub Robot | [GitHub](https://github.com/hooosberg/SOP.md) · [Overview](https://hooosberg.com/sop/?utm_source=tedcub_robot&utm_medium=readme) · [PyPI](https://pypi.org/project/sop-md/) |
| **[`hooosberg/tedcub`](https://github.com/hooosberg/tedcub)** | Local-first AI Desktop Chat OS (flagship desktop reference app) | Shares `SOP.md` procedural memory, bounded context economics, sensory membrane dehydration & Andon circuit-breaker | [GitHub](https://github.com/hooosberg/tedcub) · [Site](https://tedcub.hooosberg.com/?utm_source=tedcub_robot&utm_medium=readme) · [Tech Report](https://hooosberg.com/sop/report/?utm_source=tedcub_robot&utm_medium=readme) |
| **[`hooosberg/tedcub-robot`](https://github.com/hooosberg/tedcub-robot)** *(this repo)* | Real-physics MuJoCo embodied agent workbench & 3-track benchmark | Proves zero-training `SOP.md` lifelong memory under strict 1mm physics & native `Gemini Robotics-ER` | [GitHub](https://github.com/hooosberg/tedcub-robot) · [Overview](https://hooosberg.com/en/apps/tedcub-robot/?utm_source=tedcub_robot&utm_medium=readme) · [Zenodo DOI](https://doi.org/10.5281/zenodo.25362312) |
| **[`hooosberg/AgentLimb`](https://github.com/hooosberg/AgentLimb)** | Stateless MIT Chrome MCP browser hands | Pairs with Tedcub & `SOP.md` for real-browser execution with post-action state delta & 4-layer fault tags | [GitHub](https://github.com/hooosberg/AgentLimb) · [Site](https://agentlimb.com/?utm_source=tedcub_robot&utm_medium=readme) |
- **Contributing & Security**: See [CONTRIBUTING.md](./CONTRIBUTING.md), [SECURITY.md](./SECURITY.md), and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
- **License**: Released under the [Apache License 2.0](./LICENSE).

### Citation

If you use **Tedcub Robot**, `Tedcub Robot Bench`, or the 6-rule anti-poisoning SOP memory gate in your research or engineering work, please cite using [CITATION.cff](./CITATION.cff):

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
