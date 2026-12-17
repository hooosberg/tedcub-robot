# Tedcub Robot · System Architecture (`v0.8.1`)

> **Tedcub Robot** is a 100% self-contained, real-physics MuJoCo workbench and hardware-neutral embodied agent harness. It unifies **4 real-physics robot morphologies**, **4 progressive environments**, a **blind-box safety gateway with deterministic cerebellum & spinal reflexes**, **zero-training `SOP.md v0.3` lifelong memory with a 6-rule anti-poisoning gate**, **independent 1mm physical verification**, and **native Google `Gemini Robotics-ER` cost-latency optimizations**.

- Engineering Technical Report: [TECHNICAL_REPORT.md](TECHNICAL_REPORT.md)
- Development Goals (M1–M4): [DEVELOPMENT_GOALS.md](DEVELOPMENT_GOALS.md)
- Experiment & Benchmark Log: [EXPERIMENT_BENCHMARK.md](EXPERIMENT_BENCHMARK.md)
- Release & Community Publishing Kit: [RELEASE_KIT.md](RELEASE_KIT.md)

---

## 1. Five-Layer Unidirectional Isolated Architecture

```mermaid
flowchart TB
  L5["Layer 5 · Robot Control Workbench (studio-app/ & src/embodied_studio/web/)\nNatural-language chat · Mid-run Steer · Andon confirmation card · Multi-view monitor & replay"]
  L4["Layer 4 · Chat Engine & Pluggable Brains (src/embodied_studio/chat/ + server.py)\nIsolated SQLite sessions · Native Gemini Robotics-ER (dynamic thinking + frame eviction + Tier-3 cache) · Dual-engine supervisor"]
  L3["Layer 3 · Isolated SOP.md v0.3 Memory Kernel (src/embodied_studio/sop_memory/ + sop/)\nSparse robot_id SOP activation · 5-symbol trails.log (+/-/x/~/!) · 6-rule Anti-Poisoning Gate · run.yaml"]
  L2["Layer 2 · Hardware-Neutral HostController & Deterministic Cerebellum (src/embodied_studio/bridge/)\nCapability Manifest · observation_id lockstep · Write Lease · MembraneFilter · First-person LiDAR A* · Spinal reflexes"]
  L1["Layer 1 · Real-Physics MuJoCo Sandbox (src/embodied_studio/physics/)\nMuJoCo 3.3+ · 4 Morphologies · 4 Scenes · NoiseProfile · DLS IK · Independent 1mm Verifier"]

  L5 -->|HTTP / SSE| L4
  L4 --> L3
  L3 --> L2
  L2 --> L1
```

---

## 2. Core Design Invariants (Anti-Cheating & Governance)

1. **Strict Blind-Box Perception**: Agent-facing endpoints (`robot_observe`, `robot_capabilities`, `robot_camera`) never expose simulation XML or `monitor_ground_truth` coordinates. Agents rely strictly on egocentric RGB frames, optional 2D visual anchor overlays, 240° 17-sector onboard LiDAR, IMU/tactile telemetry, and `MembraneFilter` incremental capsules.
2. **Real-Physics Enforcement**: Zero teleportation (`qpos` cheats) and zero magnetic snapping. Grasping relies exclusively on bilateral finger-pad friction contacts (`condim=4`); mobile navigation relies on wheel-floor friction and 12-DOF foot-ground contacts with real chassis collision geometry.
3. **Independent Physical Judge (`physics/verifier.py`)**: Agent self-reports are never trusted. Task completion requires all four physical conditions simultaneously: full footprint inside target zone with `≥ 1mm` margin, resting on the target support height (`0.0m / 0.52m / 0.72m`), settled velocity, and open gripper pads.
4. **Four-Layer Fault Attribution & Andon Cord**:
   - `control_software`: Schema/argument/budget errors or `sop_memory_poison_rejected` → structured self-correction hint.
   - `edge_runtime`: Stale `observation_id`, lease contention, dispatch errors → lockstep refresh / backoff.
   - `robot_hardware`: IK unreachable, workspace limit, `payload_dropped`, `robot_tipped_over` → cerebellum spinal stop & recovery guidance.
   - `world_scene`: Simulation numerical instability → immediate **Andon Emergency Stop** awaiting human decision (5 consecutive identical errors also trip a circuit-breaker Andon stop).
5. **6-Rule SOP Anti-Poisoning Gate (`validate_trail_candidate`)**: Blocks short/noise entries, prompt-injection/physics-cheat instructions, secrets/PII paths, `[+]` claims after failed verification/collisions/drops/Andon stops, failure-misattribution `[+]` text, and `[+]` entries contradicting active `[x]` hard inhibits.

---

## 3. Four Real-Physics Robot Morphologies (`physics/models.py`)

| Robot ID | Locomotion Mode | Kinematical Chain & Sensors | Target Benchmarks |
| --- | --- | --- | --- |
| `so101_arm` | `fixed` | 6-DOF tabletop articulated arm + bilateral friction gripper (`robot` / `wrist` / `overview` cams) | `workbench` precision manipulation |
| `diff_rover_arm` | `diff_2w` | Freejoint 2-wheel differential chassis + 5-DOF arm + 240° LiDAR + IMU + tactile bumper | `lab_room` obstacle navigation & carry |
| `scout_lift_arm` | `skid_4w_lift` | 4-wheel skid-steer chassis + vertical prismatic `torso_lift` spine (`0.02m–0.78m` reach) + 5-DOF arm + 240° LiDAR | `home_bedroom` multi-height cluttered pick-and-place |
| `bionic_quadruped` | `quadruped_gait` | 12-DOF biomimetic quadruped (`4 × hip/thigh/calf`) + rubber spherical foot friction + real-time stance-calf impedance roll/pitch stabilization + 240° LiDAR | `rough_terrain` slopes, thresholds, rubble & lateral shoves |

---

## 4. Four Progressive Environments & `NoiseProfile` (`physics/scenes.py`)

- **`workbench`**: Precision tabletop manipulation with elevated obstacles and strict target zone.
- **`lab_room`**: Open mobile manipulation arena with central crate obstruction and floor delivery zone.
- **`home_bedroom`**: 1:1 unknown cluttered home bedroom with `scene_seed` procedural furniture/clutter layout, narrow `0.65–0.90m` aisles, low-friction carpet micro-step, and multi-height surfaces (`floor 0.0m`, `nightstand 0.52m`, `desk 0.72m`).
- **`rough_terrain`**: Unstructured outdoor slopes, wooden threshold step, boulders, randomized cobbles, and low-friction mud patches.
- **`NoiseProfile`**: `clean` | `noisy_home` (LiDAR Gaussian noise & dropout, local friction variance, drive slip) | `rough_outdoor` (outdoor friction shifts & lateral physical disturbance pulses).
