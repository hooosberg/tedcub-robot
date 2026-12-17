"""Damped Least Squares (DLS) Jacobian inverse kinematics for articulated arms."""
from __future__ import annotations

import math
import numpy as np
import mujoco


def solve_arm_ik(
    model: mujoco.MjModel,
    data: mujoco.MjData,
    arm_joints: list[str],
    target_pos: tuple[float, float, float],
    *,
    site_name: str = "ee_site",
    target_tool_z: tuple[float, float, float] | None = (0.0, 0.0, -1.0),
    joint_limits: dict[str, list[float]] | None = None,
    initial_qpos_overrides: dict[str, float] | None = None,
    max_iters: int = 80,
    damping: float = 0.06,
    pos_tol: float = 0.004,
) -> dict[str, object]:
    """Compute valid joint targets using MuJoCo's analytic Jacobian on a scratch MjData.

    Never mutates the live simulation `data`.
    """
    scratch = mujoco.MjData(model)
    scratch.qpos[:] = data.qpos[:]
    scratch.qvel[:] = 0.0
    if initial_qpos_overrides:
        for jname, qval in initial_qpos_overrides.items():
            jid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT, jname)
            if jid >= 0:
                scratch.qpos[int(model.jnt_qposadr[jid])] = float(qval)
    mujoco.mj_forward(model, scratch)

    site_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_SITE, site_name)
    if site_id < 0:
        raise ValueError(f"Unknown site '{site_name}'")

    jids = [mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT, j) for j in arm_joints]
    qpos_adrs = [int(model.jnt_qposadr[j]) for j in jids]
    dof_adrs = [int(model.jnt_dofadr[j]) for j in jids]
    j_low = np.array([float(model.jnt_range[j, 0]) for j in jids], dtype=float)
    j_high = np.array([float(model.jnt_range[j, 1]) for j in jids], dtype=float)
    if joint_limits:
        for idx, jname in enumerate(arm_joints):
            if jname in joint_limits:
                lo_s, hi_s = float(joint_limits[jname][0]), float(joint_limits[jname][1])
                j_low[idx] = max(j_low[idx], lo_s + 1e-5)
                j_high[idx] = min(j_high[idx], hi_s - 1e-5)

    target_p = np.asarray(target_pos, dtype=float)
    target_z = None if target_tool_z is None else np.asarray(target_tool_z, dtype=float)
    if target_z is not None:
        norm = float(np.linalg.norm(target_z))
        target_z = target_z / max(norm, 1e-9)

    jacp = np.zeros((3, model.nv), dtype=float)
    jacr = np.zeros((3, model.nv), dtype=float)

    best_err = float("inf")
    best_q = np.array([scratch.qpos[a] for a in qpos_adrs], dtype=float)

    for _ in range(max_iters):
        cur_p = scratch.site_xpos[site_id].copy()
        err_p = target_p - cur_p
        p_norm = float(np.linalg.norm(err_p))

        if p_norm < best_err:
            best_err = p_norm
            best_q = np.array([scratch.qpos[a] for a in qpos_adrs], dtype=float)

        if p_norm <= pos_tol:
            if target_z is None:
                break
            rot = scratch.site_xmat[site_id].reshape(3, 3)
            cur_z = rot[:, 2]
            if float(np.dot(cur_z, target_z)) > 0.96:
                break

        mujoco.mj_jacSite(model, scratch, jacp, jacr, site_id)
        Jp = jacp[:, dof_adrs]

        if target_z is not None:
            rot = scratch.site_xmat[site_id].reshape(3, 3)
            cur_z = rot[:, 2]
            # Axis-angle alignment error between current tool +Z and desired tool +Z
            err_r = np.cross(cur_z, target_z)
            # Soft weight so position dominates when close to workspace edge
            w_ori = 0.18
            J = np.vstack([Jp, w_ori * jacr[:, dof_adrs]])
            err = np.concatenate([err_p, w_ori * err_r])
        else:
            J = Jp
            err = err_p

        # Damped least squares: dq = J^T (J J^T + lambda^2 I)^-1 err
        jjt = J @ J.T + (damping * damping) * np.eye(J.shape[0])
        dq = J.T @ np.linalg.solve(jjt, err)
        # Clamp per-iteration step for stability
        max_step = float(np.max(np.abs(dq)))
        if max_step > 0.25:
            dq = dq * (0.25 / max_step)

        q_now = np.array([scratch.qpos[a] for a in qpos_adrs], dtype=float)
        q_next = np.clip(q_now + dq, j_low, j_high)
        for idx, adr in enumerate(qpos_adrs):
            scratch.qpos[adr] = float(q_next[idx])
        mujoco.mj_forward(model, scratch)

    # Final check on best_q
    for idx, adr in enumerate(qpos_adrs):
        scratch.qpos[adr] = float(best_q[idx])
    mujoco.mj_forward(model, scratch)
    final_pos = scratch.site_xpos[site_id].copy()
    final_err = float(np.linalg.norm(target_p - final_pos))
    rot = scratch.site_xmat[site_id].reshape(3, 3)
    align_dot = float(np.dot(rot[:, 2], target_z)) if target_z is not None else 1.0

    return {
        "ok": final_err <= 0.025 and math.isfinite(final_err),
        "joint_targets": {j: round(float(best_q[i]), 5) for i, j in enumerate(arm_joints)},
        "achieved_pos": [round(float(v), 5) for v in final_pos],
        "position_error_m": round(final_err, 5),
        "tool_alignment_cos": round(align_dot, 4),
    }
