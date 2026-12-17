## Summary

<!-- Briefly describe what this PR changes and why. -->

## Affected Layers

- [ ] Layer 1 — MuJoCo Physics / Scenes / `NoiseProfile` / 1mm Verifier
- [ ] Layer 2 — `HostController` / `RobotAdapter` / Spinal Reflexes
- [ ] Layer 3 — `SOP.md` Memory / `trails.log` / 6-Rule Anti-Poisoning Gate
- [ ] Layer 4 — Multi-Brain / `Gemini Robotics-ER` Adapter
- [ ] Layer 5 — `studio-app` Workbench UI / Server
- [ ] Docs / Benchmarks / CI

## Non-Negotiable Engineering Checklist

- [ ] **Real physics preserved**: Zero teleportation, zero magnetic-snap grasping, zero collision bypass, and zero ground-truth XML leakage to agent prompts.
- [ ] **Tests pass**: `.venv/bin/python -m pytest -q` passes locally.
- [ ] **Release hygiene passes**: `.venv/bin/python scripts/audit_release_hygiene.py` reports `0 fails` (no secrets, no personal host paths).
- [ ] **Studio app check** *(if `studio-app/` was modified)*: `npm run typecheck && npm run build:web && npm run build:server` succeeds.
- [ ] **Documentation updated** *(if behavior or metrics changed)*.
