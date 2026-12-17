# Tedcub Robot · Independent Open-Source Release & Distribution Kit (`v0.8.1`)

> **Target Persona**: Independent open-source builder / researcher (zero academic gatekeeping, zero endorsement barriers, zero extra API/hardware budget).
> **License**: `Apache-2.0` (`LICENSE` + `CITATION.cff`) — standard across Google (`MuJoCo`, `Gemini Cookbook`), ROS 2, and HuggingFace `LeRobot`.
> **Core Positioning**: Do **not** compete with big labs on VLA pre-training data; own the high-differentiation **Embodied Agent Harness × Zero-Training `SOP.md` Lifelong Memory × Anti-Cheating MuJoCo Governance × Native `Gemini Robotics-ER` Cost-Latency Stack** niche.

---

## Stage 1 · Permanent Archival & Zero-Barrier Credibility (15 Minutes, Free)

1. **GitHub Public Release (`v0.8.1`)**:
   - Push clean `main` branch + annotated tag `v0.8.1`.
   - Attach `runs/videos/tedcub_robot_cold_vs_warm_demo.mp4` and `docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf` directly to the GitHub Release assets.
   - Verify `.github/workflows/ci.yml` passes green (`pytest -q` + `audit_release_hygiene.py` + `benchmark_tedcub_robot.py`).
2. **Zenodo Permanent DOI (Zero University/arXiv Barrier)**:
   - Sign in to [zenodo.org](https://zenodo.org) with your GitHub account.
   - Enable the `Tedcub Robot` repository toggle under *GitHub → Zenodo* before (or right when) cutting release `v0.8.1`.
   - Alternatively, upload `docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf` as a Technical Report on Zenodo directly to mint an instant, permanent CERN-backed **DOI**.
   - Paste the generated DOI into `CITATION.cff` (`doi: ...`) and add the Zenodo DOI badge to `README.md` / `README.zh-CN.md`.
3. **(Optional, 5 min) HuggingFace Dataset Mirror**:
   - Create a lightweight free dataset repo on HuggingFace containing `runs/benchmarks/*.json` + `docs/Tedcub_Robot_Technical_Report_v0.8.1.pdf`, tagged `robotics`, `mujoco`, `embodied-ai`, `benchmark`, `gemini-robotics`.

---

## Stage 2 · Priority 1: Google Official Ecosystem Channels (Zero Cost, High Signal)

### Channel A · Google AI Developers Forum (`discuss.ai.google.dev` — Show & Tell / Gemini API)

**Suggested Title**:
`[Open Source] Benchmarking Gemini Robotics-ER + Dynamic thinking_level + Rolling Multimodal Context Caching in a Real-Physics Cluttered MuJoCo Bedroom (80.9% Cache Hit, $0.034/ep)`

**Ready-to-Post Body**:
> Hi everyone,
>
> I'm an independent open-source developer sharing **Tedcub Robot** (Apache-2.0), a self-contained MuJoCo 3.3+ real-physics workbench built specifically to test System-2 embodied agents—including a native **`Gemini Robotics-ER` (`gemini-robotics-er-2-preview`)** adapter—under strict anti-cheating constraints (blind-box egocentric perception, zero teleport/magnetic snap, and an independent 1mm full-envelope physical verifier).
>
> **What we built & tested with Gemini API:**
> 1. **Native Cost-Latency Stack for Multi-Step Robotics**:
>    - Dynamic `thinking_level` (`HIGH` for initial global planning / obstacle recovery; `LOW` / `MINIMAL` for routine skill dispatch & verification)
>    - History image-frame eviction (retaining only the latest 1–2 RGB frames while folding older steps into compact `MembraneFilter` telemetry capsules)
>    - Tier-3 rolling explicit multimodal Context Caching
>    - **Measured live results** across 5 randomized unknown bedroom layouts (`noisy_home` LiDAR noise + carpet friction): **80.9% context cache hit rate**, **0.0 chassis collisions**, **0.0 payload drops**, and **$0.0338 / episode** (all 5 seeds passed across v0.7.x; Wave 5 scored 4/5 with 0 collisions/0 drops, and we fixed the two general structural safeguards discovered from seed 0 without overfitting prompts).
> 2. **Zero-Training Lifelong Memory (`SOP.md v0.3`) + 6-Rule Anti-Poisoning Gate**:
>    - Across live multi-seed A/B trials in the same cluttered bedroom, sparsely activating robot-specific `SOP.md` contracts + 5-symbol pitfall logs (`trails.log`) improved strict 1mm pass rate from **60% → 100%**, cut steps by **-61.3% (24.8 → 9.6)**, eliminated collisions (**-100%**), cut tool failures by **-88.0%**, and reduced episode cost by **-52.3% ($0.0553 → $0.0264)**.
>    - A 6-rule write gate blocks unverified `[+]` recipes after failed verifications/collisions/Andon stops, prompt-injection/cheat directives, and secret/PII leakage (`8/8` attacks blocked, `4/4` legitimate trails allowed).
>
> **Reproduce locally in ~43 seconds (zero LLM cost for the 3-track offline bench):**
> - Repo: `https://github.com/hooosberg/tedcub-robot`
> - Technical Report (PDF + raw JSON logs): `https://github.com/hooosberg/tedcub-robot/releases/tag/v0.8.1`
> - 56s High-Angle Cold vs. Warm Real-Physics Video: `https://github.com/hooosberg/tedcub-robot/releases/download/v0.8.1/tedcub_robot_cold_vs_warm_demo.mp4`
>
> Feedback from the Gemini Robotics & API community is very welcome—especially around Streaming / Live API mid-task steering!

---

### Channel B · MuJoCo GitHub Discussions (`google-deepmind/mujoco` — Show & Tell)

**Suggested Title**:
`Tedcub Robot: 4 Real-Physics Morphologies (incl. 12-DOF Quadruped & Torso-Lift Mobile Arm) + Strict 1mm Anti-Cheating Verifier & Cluttered Bedroom Benchmark`

**Key Angles to Highlight**:
- Zero teleportation / zero magnetic snapping (`condim=4` bilateral pad friction + real wheel/foot friction).
- 4 morphologies sharing one hardware-neutral `HostController` contract (`so101_arm`, `diff_rover_arm`, `scout_lift_arm`, `bionic_quadruped` with stance-calf impedance roll/pitch stabilization).
- Real-physics 1:1 cluttered `home_bedroom` with `scene_seed` procedural clutter, multi-height surfaces (`0.0m / 0.52m / 0.72m`), 240° LiDAR SLAM + A\*, and an independent 1mm envelope verifier.
- Link repo + high-angle GIF + 43s zero-cost `Tedcub Robot Bench`.

---

## Stage 3 · Priority 2: High-Density Engineering & Robotics Circles (Free)

### Channel C · Hacker News (`Show HN`)

> **Platform Exclusion Note**: Reddit (`r/robotics`, `r/LocalLLaMA`) is intentionally omitted based on prior distribution experience (account/posting restrictions). Focus all English community energy on **GitHub + Zenodo DOI + Google AI Developers Forum + MuJoCo GitHub Discussions + Show HN + X**.

**Suggested Title**:
`Show HN: Tedcub Robot – Real-Physics MuJoCo Agent Workbench with Zero-Training SOP Memory & Anti-Poisoning Gate`

**3-Bullet Hook (HN-native, zero hype, transparent limitations)**:
- Built an Apache-2.0 MuJoCo 3.3+ embodied agent harness to solve four recurring System-2 robotics problems: tool-contract drift, cross-session amnesia without fine-tuning, sim-benchmark cheating, and runaway multimodal token burn.
- Activating sparse `SOP.md` + 5-symbol pitfall trails in an unknown noisy bedroom (5 seeds) took strict 1mm pass rate from 60% → 100%, steps 24.8 → 9.6 (-61.3%), collisions 1.0 → 0.0, and cost $0.055 → $0.026/ep. Native `Gemini Robotics-ER` hit 80.9% context cache reuse with 0 collisions and 0 drops.
- Honest limitations up front: post-knock re-grasping in tight bedroom furniture gaps is still only 33.3% (vs. 100% spinal reflex detection), and the included 56s video is a deterministic real-physics reproduction while all LLM numbers come from raw live JSON logs in the repo.

---

### Channel D · X (Twitter) & Chinese Tech Community (知乎 / V2EX / 掘金 — Series with `SOP.md`)

**X / Twitter Single-Post Pitch (attach 56s MP4 directly as native video)**:
> We extended `SOP.md` from digital workflows into real-physics MuJoCo robotics—zero model retraining, zero teleporting, strict 1mm verifier.
>
> In an unknown noisy bedroom (5 seeds):
> - Pass rate: 60% → 100%
> - Steps: 24.8 → 9.6 (-61.3%)
> - Collisions: 1.0 → 0.0 (-100%)
> - Cost: $0.055 → $0.026/ep (-52.3%)
> - Native Gemini Robotics-ER: 80.9% cache hit, 0 collisions, 0 drops
> - 6-rule Anti-Poisoning Gate: 8/8 memory-poisoning attacks blocked
>
> Apache-2.0 code, 43s offline bench & PDF report: `https://github.com/hooosberg/tedcub-robot`
> #EmbodiedAI #MuJoCo #GeminiRobotics #OpenSource

**Chinese Deep-Dive Post Angle (知乎 / V2EX · 联动此前 `SOP.md` 开源项目)**:
- **标题建议**：《把 `SOP.md` 长期记忆从数字世界搬进真物理机器人：纯 MuJoCo 杂乱卧室实测，不重训权重让通过率 60%→100%、成本砍半》
- **核心叙事**：延续此前开源 `SOP.md` 的思路——证明“文件级稀疏 SOP + 5 符号避坑痕量（`trails.log`）”不只适用于数字 Agent，在连续物理时空、带传感器噪声和 1mm 严苛裁判的机器人世界同样成立，且必须配套 **6 层抗记忆投毒门禁** 防止把失败操作固化为有毒记忆。

---

## Pre-Publish 5-Minute Final Checklist

- [ ] Run `.venv/bin/python -m pytest -q` (all green)
- [ ] Run `.venv/bin/python scripts/audit_release_hygiene.py` (`fails=0`, covering Python core + `studio-app/` + docs)
- [ ] Run `cd studio-app && npm run typecheck && npm run build:web && npm run build:server` (0 errors)
- [ ] Verify `docs/assets/cold_vs_warm_preview.gif` and `docs/assets/fig*.svg` render cleanly on GitHub preview
- [ ] Update `CITATION.cff` with your GitHub repository URL and Zenodo DOI once published
- [ ] Never commit `.env` or personal API keys (`GEMINI_API_KEY` stays strictly in runtime env)
