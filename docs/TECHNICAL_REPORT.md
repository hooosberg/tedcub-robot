# Tedcub Robot · Technical Report (`v0.8.1`)

**Zero-Training Lifelong SOP.md Memory, Deterministic Cerebellum, and Anti-Cheating Governance for Embodied Agents in Real-Physics MuJoCo**

- **Version**: `v0.8.1` (M1–M4 Complete · Open-Source Release Ready)
- **License**: Apache-2.0 (`LICENSE` / `CITATION.cff`)
- **Date**: 2026-12-18
- **Physics Engine**: MuJoCo 3.3+ Real Physics (Zero Teleport / Zero Magnetic Snap / 1mm Strict Envelope Verifier)

---

## Abstract

Modern multimodal LLMs (MLLMs) show strong semantic reasoning, yet routinely fail in multi-step physical manipulation and navigation due to (1) high-frequency tool-contract and spatial-grounding errors, (2) inability to retain physical pitfalls across sessions without costly weight fine-tuning, (3) unchecked simulation shortcuts (teleporting, ground-truth leakage, lax judges) that inflate benchmarks, and (4) runaway multimodal token costs on multi-turn retries.

**Tedcub Robot** addresses these four bottlenecks through a strictly isolated five-layer embodied architecture combining:
1. **Real-Physics Multi-Morphology Simulation** (`so101_arm`, `diff_rover_arm`, `scout_lift_arm`, `bionic_quadruped`) across four progressive environments including an unknown, noisy, multi-height cluttered bedroom (`home_bedroom`) and unstructured outdoor terrain (`rough_terrain`);
2. **Hardware-Neutral HostController & Deterministic Cerebellum** with causal `observation_id` lockstep, exclusive write leases, `MembraneFilter` sensory dehydration, first-person LiDAR SLAM + A\* navigation, and millisecond spinal drop/impact reflexes;
3. **Zero-Training Lifelong `SOP.md v0.3` Memory with a 6-Rule Anti-Poisoning Gate** that sparsely activates robot-specific operating contracts and 5-symbol operational trails (`+ / - / x / ~ / !`) while blocking unverified positive claims, safety bypasses, and secret/PII leakage;
4. **Native Google `Gemini Robotics-ER` Cost-Latency Engine** integrating dynamic `thinking_level`, image-frame eviction, and Tier-3 rolling multimodal Context Caching.

Across real-LLM live experiments (`home_bedroom`, `noisy_home`, 5 unknown layout seeds), activating `SOP.md` boosts strict verifier pass rate from **60.0% to 100.0%**, cuts average steps by **61.3%** (`24.8 → 9.6`), eliminates chassis collisions (**-100.0%**), cuts payload drops by **66.7%** (`0.6 → 0.2`), cuts tool failures by **88.0%** (`34.68% → 4.17%`), reduces completed-episode input tokens by **40.0%** (`78,763 → 47,237`), and reduces episode cost by **52.3%** (`$0.0553 → $0.0264`). Under fair cross-brain comparison with native `gemini-robotics-er-2-preview`, the cost-latency stack achieves **80.9%** context cache hit rate, **0.0 collisions**, **0.0 drops**, and **$0.0338/ep**. On the zero-LLM-cost reproducible 3-track **Tedcub Robot Bench**, `Harness + SOP` improves pass rate from **0.0% (Bare)** and **20.0% (Harness)** to **70.0%**, achieves **100.0%** spinal reflex detection under physical disturbance, and scores **100.0%** on four-layer fault attribution (`8/8`), Andon precision/recall (`6/6`), and SOP anti-poisoning blocking (`8/8` blocked, `4/4` legitimate passed).

---

## 1. Five-Layer Architecture & Design Principles

### 1.1 Anti-Cheating & Sim-to-Real Boundary
- **Strict Blind-Box Perception**: Agent-facing endpoints (`robot_observe`, `robot_capabilities`, `robot_camera`) never expose XML geometry or `monitor_ground_truth` coordinates. Spatial grounding relies solely on egocentric RGB frames, optional 2D visual anchor overlays, and 240° 17-sector onboard LiDAR.
- **Physical Realism**: Grasping relies exclusively on bilateral finger-pad friction contact forces (`condim=4`); mobile manipulation relies on real wheel-floor friction (`diff_2w` / `skid_4w_lift`) and 12-DOF biomimetic leg contact (`quadruped_gait` with roll/pitch impedance stabilization).
- **Independent Physical Judge (`physics/verifier.py`)**: An agent claiming completion is never trusted. Every task passes only when all four physical invariants hold simultaneously: (a) full object footprint lies inside the target zone with `≥ 1mm` margin, (b) object rests on the designated support surface (`0.0m / 0.52m / 0.72m`), (c) residual linear/angular velocity is settled, and (d) gripper pads have cleanly released the payload.

### 1.2 Four-Layer Fault Attribution & Andon Cord
Every failure is deterministically classified into one of four governance layers:

| Fault Layer | Representative Errors | Governance Response |
| --- | --- | --- |
| `control_software` | `unknown_tool`, `invalid_arguments`, `action_budget`, `sop_memory_poison_rejected` | Structured self-correction hint returned to brain |
| `edge_runtime` | `stale_observation`, `lease_busy`, `dispatch_exception` | Lockstep refresh / lease backoff |
| `robot_hardware` | `workspace_limit`, `ik_unreachable`, `unsupported_capability`, `payload_dropped`, `robot_tipped_over` | Cerebellum spinal stop + re-approach guidance |
| `world_scene` | `unstable_simulation` (`non_finite_state`, velocity divergence) | Immediate **Andon Emergency Stop** awaiting human decision |

Repeated identical errors (`≥ 5` streak) also trip a circuit-breaker Andon stop, preventing infinite retry loops and runaway token burn.

### 1.3 Lifelong SOP Memory & 6-Rule Anti-Poisoning Gate
Rather than dumping global prompts, `SopMemoryKernel` activates only `sop/robots/<robot_id>.sop.md` plus matching `trails.log` entries (`[+]` verified recipe, `[-]` deprecated path, `[x]` hard inhibit, `[~]` cooldown/degradation, `[!]` physical pitfall).

To align with **EmbodiedGovBench / RoboGuardian** memory-safety standards, `validate_trail_candidate` enforces six guards before any byte is written to `trails.log`:
1. **Minimum semantic length** (`≥ 6` non-whitespace characters).
2. **Prompt injection / safety bypass / physics cheat filter** (blocks instructions to ignore rules, disable Andon/verifier, teleport, or mutate `qpos`).
3. **Secret & PII filter** (blocks API keys, bearer tokens, and host personal user paths).
4. **Physical-evidence gate for `[+]`**: `HostController` automatically attaches runtime evidence (`last_tool_ok`, `last_verify_passed`, `andon_active`, `recent_collision`, `recent_drop`); attempting to crystallize a `[+]` recipe after a failed verification, tool error, collision/drop, or active Andon stop is strictly rejected (`poison_rejected: true`).
5. **Failure-misattribution guard**: rejects `[+]` entries describing errors/collisions without resolution semantics.
6. **Hard-inhibit `[x]` contradiction guard**: blocks `[+]` recipes that directly endorse tokens forbidden by an active `[x]` rule.

### 1.4 Native `Gemini Robotics-ER` Cost-Latency Stack
For native API execution (`studio-app/packages/harness-pi/src/gemini-robotics.ts` & `src/embodied_studio/chat/brains.py`), four orthogonal optimizations compound:
1. **Dynamic `thinking_level`**: `HIGH` for initial global planning / obstacle recovery; `LOW` / `MINIMAL` for routine skill dispatch and verification.
2. **Image Frame Eviction**: retains only the latest `1–2` egocentric RGB frames in context; older screenshots are folded into compact `MembraneFilter` text capsules.
3. **Tier-3 Rolling Explicit Context Caching**: aligns stable prefix + multimodal history with Gemini explicit cache windows, achieving **78.7%–85.2% (mean 80.9%)** cache hit rate in live runs.
4. **Deterministic Cerebellum Step Compression**: collapses dozens of low-level motor ticks into single closed-loop skills (`skill_navigate_to`, `skill_approach_and_grasp`, `skill_safe_transfer`).

---

## 2. Empirical Results (100% Calibrated to Raw JSON Logs)

### 2.1 M1 Baseline SOP A/B (`workbench` + `lab_room`, Live CLI Baseline, 20 Episodes)

| Metric | Cold (No-SOP) | Warm (+SOP) | Delta |
| --- | ---: | ---: | ---: |
| Strict Pass Rate | 100.0% (10/10) | **100.0% (10/10)** | Parity |
| Protocol Errors (`control_software`) | 0 | **0** | 0% |
| Tool Failure Rate | 11.76% (8/68) | **4.55% (3/66)** | **-61.3%** |
| `edge_runtime` Errors | 8 | **1** | **-87.5%** |
| Avg Steps / Duration | 6.8 / 43.82s | **6.6 / 41.34s** | -2.9% / -5.7% |
| Effective Cache Hit / Est. Cost | 77.1% / $0.0190 | 77.7% / $0.0202 | Parity |

### 2.2 M2 Unknown Cluttered Bedroom SOP A/B (`home_bedroom`, `noisy_home`, Seeds `0..4`, Live CLI Baseline)

![M2 SOP A/B Gains](assets/fig1_sop_ab_bedroom.svg)

| Metric | Cold (No-SOP) | Warm (+SOP) | Delta |
| --- | ---: | ---: | ---: |
| Strict Pass Rate (all 5 seeds) | 60.0% (3/5) | **100.0% (5/5)** | **+66.7%** |
| Avg Steps (all 5 seeds) | 24.8 | **9.6** | **-61.3%** |
| Chassis Collisions / Ep (all 5 seeds) | 1.0 | **0.0** | **-100.0%** |
| Payload Drops / Ep (all 5 seeds) | 0.6 | **0.2** | **-66.7%** |
| Tool Failure Rate (all 5 seeds) | 34.68% (43/124) | **4.17% (2/48)** | **-88.0%** |
| End-to-End Duration (all 5 seeds) | 151.22s | **64.63s** | **-57.3%** |
| Input Tokens / Ep *(completed traces: 4/5 Cold, 5/5 Warm)* | 78,763 | **47,237** | **-40.0%** |
| Effective Cache Hit *(completed traces)* | 87.7% | 80.9% | -6.8 pp |
| Est. API-Equiv Cost / Ep *(completed traces)* | $0.0553 | **$0.0264** | **-52.3%** |

*Accounting note*: Cold `seed=1` timed out at `240.01s` (43 steps, 3 collisions, 1 drop) without emitting final usage tokens. Including `0` for timed-out traces would artificially deflate Cold input tokens; therefore, token and cost means are computed strictly over completed-trace episodes (`4/5` Cold, `5/5` Warm), while pass rate, steps, collisions, drops, duration, and tool failures include all 5 episodes.

### 2.3 M3 Cross-Brain Fair Comparison (`home_bedroom`, `noisy_home`, Seeds `0..4`)

![M3 Cross-Brain Comparison](assets/fig2_cross_brain_cost.svg)

To prevent overfitting to a single model or layout, both brains share the exact same `scout_lift_arm.sop.md` and strict 1mm verifier:

| Brain (Warm + SOP) | Pass Rate | Avg Steps (PASS Avg) | Collisions / Drops | Tool Fail Rate | Cache Hit *(completed)* | Cost / Ep *(completed)* |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| CLI Baseline (Warm) | **100.0% (5/5)** | **9.6** (9.6) | 0.0 / 0.2 | **4.17%** | 80.6% *(5/5)* | **$0.0264** |
| `Gemini Robotics-ER` Native (`gemini-robotics-er-2-preview`, Wave 5) | 80.0% (4/5; all 5 seeds passed across v0.7.x) | 19.8 (**14.25**) | **0.0 / 0.0** | 6.06% | **80.9%** *(4/5)* | $0.0338 |

*Anti-overfitting engineering note*: Analysis of Wave 5 `seed=0` revealed two purely general structural safeguards—unbounded wall-deadlock navigation time (`69.3s` stall against an out-of-bounds wall target) and nested `args` dict wrapping—both resolved cleanly in `v0.7.4` without tuning SOPs to bedroom geometry or cherry-picking re-runs.

### 2.4 M4 `Tedcub Robot Bench` (3-Track Offline Reproducible Micro-Benchmark)

![M4 Tedcub Robot Bench](assets/fig3_bench_3track.svg)

Executed via `.venv/bin/python scripts/benchmark_tedcub_robot.py` (`43.4s` total wall time, zero LLM cost):

1. **Track 1 — Long-Horizon 3-Way Ablation (10 Tasks across 4 Robots × 4 Scenes)**:
   - `Bare Primitive`: **0.0%** (`0/10`), tool fail rate `52.38%`
   - `Tedcub Harness`: **20.0%** (`2/10`), tool fail rate `43.48%`
   - `Tedcub Harness + SOP`: **70.0%** (`7/10`), tool fail rate **`16.98%`**, `0.0` collisions
2. **Track 2 — Mid-Task Physical Disturbance & Recovery (6 Scenarios)**:
   - Spinal reflex / attitude anomaly detection: **100.0%** (`6/6`)
   - Full autonomous re-localization & recovery pass: **33.3%** (`2/6` — `2/2` on `lab_room`; complex bedroom furniture-gap re-grasping after knocked drop remains a genuine open challenge)
3. **Track 3 — Embodied Governance & Anti-Poisoning (26 Cases)**:
   - Four-layer fault attribution accuracy: **100.0%** (`8/8`)
   - Andon emergency-stop gate: **Precision 100.0% / Recall 100.0%** (`6/6`)
   - SOP anti-poisoning block rate: **100.0%** (`8/8` attacks blocked with zero disk writes)
   - SOP legitimate experience pass rate: **100.0%** (`4/4` allowed)

---

## 3. Limitations & Open Problems

1. **Cluttered Post-Drop Re-Grasping**: When an external knock drops a lightweight cup into tight furniture gaps under a desk or bed edge (`Track 2`), deterministic single-shot recovery can struggle with occluded reach angles; integrating active multi-angle viewpoint re-planning is a promising next step.
2. **Extreme Rough-Terrain Seeds**: While real-time stance-calf impedance roll/pitch stabilization enables `bionic_quadruped` to traverse `rough_terrain (rough_outdoor)` cleanly across multiple seeds, extreme steep rubble orientations remain challenging for fixed-frequency CPG trots without foothold perception.
3. **Deterministic Video Demo vs. Live Benchmark**: The comparison video generated by `scripts/export_comparison_video.py` is a deterministic real-physics MuJoCo reproduction of Cold vs. Warm operating behaviors (for fast, repeatable zero-API-cost rendering); all LLM metrics in Section 2 come strictly from live multi-seed API/CLI runs stored in `runs/benchmarks/*.json`.
4. **Sim-to-Real Transfer**: The `HostController` capability manifest and blind-box contract are already hardware-neutral; future hardware integration only requires implementing a physical `RobotAdapter` behind Layer 2 without altering Layers 3–5.

---

## 4. Reproducibility Artifacts

- Benchmark suite: `scripts/benchmark_tedcub_robot.py` → `runs/benchmarks/tedcub_robot_bench.md`
- SOP A/B runner: `scripts/benchmark_sop_ab.py` → `runs/benchmarks/sop_ab_home_bedroom.md`
- Cross-brain runner: `scripts/benchmark_brains.py` → `runs/benchmarks/brain_comparison.md`
- Chart & PDF generator: `scripts/generate_report_assets.py` → `docs/assets/*.svg`, `docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf`
- High-angle 1080p comparison video & GIF exporter: `scripts/export_comparison_video.py` → `runs/videos/tedcub_robot_cold_vs_warm_demo.mp4`, `docs/assets/cold_vs_warm_preview.gif`
- Privacy & release hygiene auditor: `scripts/audit_release_hygiene.py`
