# Contributing to Tedcub Robot

Thank you for your interest in contributing to **Tedcub Robot**! Whether you are adding a new MuJoCo morphology, hardening a `RobotAdapter` for real hardware, expanding `Tedcub Robot Bench`, or improving the `Gemini Robotics-ER` adapter, please follow these core engineering principles.

## Core Engineering Rules

1. **Real Physics Only (Zero Cheating)**
   - Never teleport objects via `qpos` overrides, never attach objects magnetically, and never disable contact/collision checks to make a task pass.
   - Grasping must succeed through genuine gripper finger-pad friction; mobile locomotion must rely on real wheel/foot-ground contact.
2. **Strict Blind-Box Perception & Independent Verification**
   - Agent-facing modules (`src/embodied_studio/chat/`, prompts, tools) must never read simulation XML or `monitor_ground_truth`.
   - Task success is decided exclusively by `src/embodied_studio/physics/verifier.py`.
3. **100% Self-Contained Repository & Zero PII**
   - Never commit API keys, tokens, personal absolute paths, or external-repo runtime dependencies.
4. **macOS Main-Thread OpenGL Discipline**
   - Offscreen `mujoco.Renderer` calls must stay on the main thread when running inside the interactive server.

## Local Development Workflow

```bash
# 1. Create and activate local virtual environment
./setup.sh

# 2. Run the full pytest suite
.venv/bin/python -m pytest -q

# 3. Run the 3-track offline reproducible benchmark (~43s)
.venv/bin/python scripts/benchmark_tedcub_robot.py

# 4. Run static release & privacy hygiene audit
.venv/bin/python scripts/audit_release_hygiene.py
```

If you modify the TypeScript workbench under `studio-app/`:

```bash
cd studio-app
npm install
npm run typecheck
npm run build:web
npm run build:server
npm run test:gemini-robotics
```

## Submitting Pull Requests

- Keep PRs focused on a single layer or capability.
- Include unit or property tests for physics invariants, fault attribution, or anti-poisoning rules whenever applicable.
- Ensure CI (`python-physics-and-hygiene` and `studio-app-typecheck`) passes cleanly.
