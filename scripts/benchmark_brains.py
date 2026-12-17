#!/usr/bin/env python3
"""Cross-Brain Embodied Benchmark Runner for EmbodiedLimb Studio (M3).

Compares different embodied brains (e.g. native `gemini-robotics` direct API vs
`gemini-cli` harness baseline) on the same real-physics MuJoCo scene (`home_bedroom`,
`noisy_home`, seeds 0..4) with identical Warm SOP memory and independent physical
verification (`skill_verify_task`).

Supports importing an existing Wave 5 `sop_ab_*.json` warm baseline via `--import-baseline`
to avoid redundant CLI runs when comparing against a freshly run native Gemini Robotics-ER brain.

Outputs:
  - `runs/benchmarks/brain_comparison.md`
  - `runs/benchmarks/brain_comparison_<timestamp>.json`
"""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass, field
from datetime import datetime
import json
from pathlib import Path
import sys
import time
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = REPO_ROOT / "scripts"
SRC_DIR = REPO_ROOT / "src"
for p in (str(SRC_DIR), str(SCRIPTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from benchmark_sop_ab import (  # noqa: E402
    SUITES,
    TaskSpec,
    _analyze_runtime_logs,
    _count_lines,
    _ensure_bench_persona_and_room,
    _http_json,
    _read_jsonl_since,
)


def _run_post_verify(sim_url: str, task: TaskSpec) -> dict[str, Any]:
    v_args: dict[str, Any] = {"mode": task.verify_mode, "zone_ref": task.zone_ref}
    if task.target_ref:
        v_args["target_ref"] = task.target_ref
    try:
        _, ver_res = _http_json(
            "POST",
            f"{sim_url}/api/robot/tool",
            {"tool": "skill_verify_task", "args": v_args, "owner_id": "bench_verifier"},
            timeout=60.0,
        )
    except Exception as exc:
        ver_res = {"ok": False, "passed": False, "reasons": [f"verifier_http_error: {exc}"]}
    return {
        "passed": bool(ver_res.get("passed")),
        "edge_margin_m": ver_res.get("edge_margin_m"),
        "reasons": list(ver_res.get("reasons") or []),
    }


@dataclass
class BrainEpisodeResult:
    brain_label: str
    provider: str
    model: str
    suite: str
    task_id: str
    robot_id: str
    scene_id: str
    seed: int
    noise_profile: str
    passed: bool
    duration_s: float
    tool_calls: int
    tool_failures: int
    tool_fail_rate_pct: float
    protocol_errors: int
    collisions: int
    drops: int
    sop_units: int
    input_tokens: int
    output_tokens: int
    cache_read_tokens: int
    cache_hit_rate_pct: float
    thoughts_tokens: int = 0
    thinking_levels: dict[str, int] = field(default_factory=dict)
    spatial_points_count: int = 0
    evicted_images: int = 0
    explicit_cache_used: bool = False
    est_cost_usd: float = 0.0
    edge_margin_m: float | None = None
    verify_reasons: list[str] = field(default_factory=list)
    trace_id: str | None = None
    error: str | None = None


def _estimate_episode_cost_usd(
    provider: str,
    model: str,
    input_tokens: int,
    cache_read_tokens: int,
    output_tokens: int,
) -> float:
    """Transparent USD cost estimate based on public Google Gemini API per-1M token tiers.

    For `gemini-cli` (subscription/OAuth), reports API-equivalent list-price cost for apples-to-apples comparison.
    """
    m = (model or "").lower()
    # Public Gemini API list rates ($ / 1M tokens): (uncached_in, cached_in, output_incl_thinking)
    if "robotics-er" in m or "flash-lite" in m or "hydrogen" in m or "flash" in m:
        # Gemini Flash / Robotics-ER tier ($0.30/1M in, $0.03/1M cached in, $2.50/1M out+thinking)
        in_rate, cache_rate, out_rate = 0.30, 0.03, 2.50
    elif "pro" in m or "neon" in m or "carbon" in m:
        in_rate, cache_rate, out_rate = 1.25, 0.125, 10.00
    else:
        in_rate, cache_rate, out_rate = 0.30, 0.03, 2.50
    cost = (
        (max(0, input_tokens) * in_rate)
        + (max(0, cache_read_tokens) * cache_rate)
        + (max(0, output_tokens) * out_rate)
    ) / 1_000_000.0
    return round(cost, 5)


def _extract_rich_trace_metrics(traces: list[dict[str, Any]], room_id: str) -> dict[str, Any]:
    matched = [t for t in traces if t.get("roomId") == room_id]
    if not matched:
        return {
            "trace_id": None,
            "sop_units": 0,
            "input_tokens": 0,
            "output_tokens": 0,
            "cache_read_tokens": 0,
            "cache_hit_rate_pct": 0.0,
            "thoughts_tokens": 0,
            "thinking_levels": {},
            "spatial_points_count": 0,
            "evicted_images": 0,
            "explicit_cache_used": False,
        }
    last = matched[-1]
    stats = last.get("contextStats") or last.get("usage") or {}
    sop = last.get("sopActivation") or {}
    rob = last.get("roboticsStats") or {}
    inp = int(stats.get("inputTokens") or stats.get("input") or 0)
    out = int(stats.get("outputTokens") or stats.get("output") or 0)
    cache = int(stats.get("cacheReadTokens") or stats.get("cacheRead") or 0)
    if isinstance(rob.get("cacheHitRatio"), (int, float)) and rob.get("cacheHitRatio") > 0:
        hit_rate = round(float(rob["cacheHitRatio"]) * 100.0, 1)
    else:
        total_prompt = int(rob.get("totalPromptTokens") or (inp + cache))
        hit_rate = round((cache / total_prompt) * 100.0, 1) if total_prompt > 0 else 0.0
    return {
        "trace_id": last.get("traceId"),
        "sop_units": int(sop.get("unitsCount") or 0),
        "input_tokens": inp,
        "output_tokens": out,
        "cache_read_tokens": cache,
        "cache_hit_rate_pct": hit_rate,
        "thoughts_tokens": int(rob.get("thoughtsTokens") or 0),
        "thinking_levels": dict(rob.get("thinkingLevels") or {}),
        "spatial_points_count": int(rob.get("spatialPointsCount") or 0),
        "evicted_images": int(rob.get("evictedImages") or 0),
        "explicit_cache_used": bool(rob.get("explicitCacheName")),
    }


def _parse_brain_spec(spec: str) -> tuple[str, str, str]:
    """Parse `[label=]provider:model` into `(label, provider, model)`."""
    if "=" in spec:
        label, rest = spec.split("=", 1)
    else:
        label, rest = "", spec
    if ":" not in rest:
        raise ValueError(f"Invalid brain spec '{spec}'. Expected 'provider:model' or 'label=provider:model'.")
    provider, model = rest.split(":", 1)
    provider = provider.strip()
    model = model.strip()
    label = (label.strip() or f"{provider}/{model}")
    return label, provider, model


def _load_imported_baseline(path: Path, label: str, arm: str = "warm") -> list[BrainEpisodeResult]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    episodes = raw.get("episodes") or []
    out: list[BrainEpisodeResult] = []
    for ep in episodes:
        if ep.get("arm") != arm:
            continue
        inp = int(ep.get("input_tokens") or 0)
        out_tok = int(ep.get("output_tokens") or 0)
        cache = int(ep.get("cache_read_tokens") or 0)
        total_p = inp + cache
        hit_rate = round((cache / total_p) * 100.0, 1) if total_p > 0 else 0.0
        prov = str(raw.get("provider") or "gemini-cli")
        mod = str(ep.get("model") or raw.get("model") or "unknown")
        out.append(
            BrainEpisodeResult(
                brain_label=label,
                provider=prov,
                model=mod,
                suite=str(ep.get("suite") or raw.get("suite") or "home_bedroom"),
                task_id=str(ep.get("task_id") or ""),
                robot_id=str(ep.get("robot_id") or "scout_lift_arm"),
                scene_id=str(ep.get("scene_id") or "home_bedroom"),
                seed=int(ep.get("seed") or 0),
                noise_profile=str(ep.get("noise_profile") or "noisy_home"),
                passed=bool(ep.get("passed")),
                duration_s=float(ep.get("duration_s") or 0.0),
                tool_calls=int(ep.get("tool_calls") or 0),
                tool_failures=int(ep.get("tool_failures") or 0),
                tool_fail_rate_pct=float(ep.get("tool_fail_rate_pct") or 0.0),
                protocol_errors=int(ep.get("protocol_errors") or 0),
                collisions=int(ep.get("collisions") or 0),
                drops=int(ep.get("drops") or 0),
                sop_units=int(ep.get("sop_units") or 0),
                input_tokens=inp,
                output_tokens=out_tok,
                cache_read_tokens=cache,
                cache_hit_rate_pct=hit_rate,
                est_cost_usd=_estimate_episode_cost_usd(prov, mod, inp, cache, out_tok),
                edge_margin_m=ep.get("edge_margin_m"),
                verify_reasons=list(ep.get("verify_reasons") or []),
                trace_id=ep.get("trace_id"),
                error=ep.get("error"),
            )
        )
    return out


def _run_brain_episode(
    task: TaskSpec,
    *,
    brain_label: str,
    provider: str,
    model: str,
    seed: int,
    noise_profile: str,
    node_url: str,
    sim_url: str,
    turn_timeout: float,
    persona_id: str | None,
    bench_room_id: str | None,
) -> BrainEpisodeResult:
    runtime_log_path = REPO_ROOT / "runs" / "runtime_logs.jsonl"
    traces_log_path = REPO_ROOT / "runs" / "tedcub-data" / "diagnostics" / "traces.jsonl"

    st, sw = _http_json(
        "POST",
        f"{sim_url}/api/env/switch",
        {
            "robot_id": task.robot_id,
            "scene_id": task.scene_id,
            "seed": seed,
            "noise_profile": noise_profile,
        },
        timeout=30.0,
    )
    if st != 200 or sw.get("ok") is False:
        return BrainEpisodeResult(
            brain_label=brain_label,
            provider=provider,
            model=model,
            suite=task.suite,
            task_id=task.task_id,
            robot_id=task.robot_id,
            scene_id=task.scene_id,
            seed=seed,
            noise_profile=noise_profile,
            passed=False,
            duration_s=0.0,
            tool_calls=0,
            tool_failures=0,
            tool_fail_rate_pct=0.0,
            protocol_errors=0,
            collisions=0,
            drops=0,
            sop_units=0,
            input_tokens=0,
            output_tokens=0,
            cache_read_tokens=0,
            cache_hit_rate_pct=0.0,
            error=f"env_switch_failed({st}): {sw}",
        )

    room_id = bench_room_id
    if not room_id:
        raise RuntimeError("Missing benchmark room id")

    _http_json("POST", f"{node_url}/api/rooms/{room_id}/clear-chat", {}, timeout=10.0)
    patch_body: dict[str, Any] = {
        "archived": False,
        "preferredLlm": {"mode": provider, "model": model},
    }
    if persona_id:
        patch_body["primaryPersonaId"] = persona_id
    _http_json("PATCH", f"{node_url}/api/rooms/{room_id}", patch_body, timeout=15.0)

    rt_offset = _count_lines(runtime_log_path)
    tr_offset = _count_lines(traces_log_path)
    t0 = time.perf_counter()

    turn_error: str | None = None
    try:
        st_m, msg_res = _http_json(
            "POST",
            f"{node_url}/api/rooms/{room_id}/messages",
            {
                "text": task.prompt_zh,
                "locale": "zh-CN",
                **({"personaId": persona_id} if persona_id else {}),
            },
            timeout=turn_timeout,
        )
        if st_m not in (200, 201):
            turn_error = f"http_{st_m}: {str(msg_res)[:240]}"
    except Exception as exc:
        turn_error = f"turn_exception: {exc}"
        _http_json("POST", f"{node_url}/api/rooms/{room_id}/abort", {}, timeout=8.0)

    dur = round(time.perf_counter() - t0, 2)
    ver = _run_post_verify(sim_url, task)
    tr_rows: list[dict[str, Any]] = []
    tr_stats = _extract_rich_trace_metrics([], room_id)
    max_trace_polls = 20 if turn_error else 8
    for _ in range(max_trace_polls):
        tr_rows = _read_jsonl_since(traces_log_path, tr_offset)
        tr_stats = _extract_rich_trace_metrics(tr_rows, room_id)
        if tr_stats["trace_id"]:
            break
        time.sleep(0.1)
    rt_rows = _read_jsonl_since(runtime_log_path, rt_offset)
    rt_stats = _analyze_runtime_logs(rt_rows)

    return BrainEpisodeResult(
        brain_label=brain_label,
        provider=provider,
        model=model,
        suite=task.suite,
        task_id=task.task_id,
        robot_id=task.robot_id,
        scene_id=task.scene_id,
        seed=seed,
        noise_profile=noise_profile,
        passed=bool(ver["passed"]),
        duration_s=dur,
        tool_calls=rt_stats["tool_calls"],
        tool_failures=rt_stats["tool_failures"],
        tool_fail_rate_pct=rt_stats["tool_fail_rate_pct"],
        protocol_errors=rt_stats["protocol_errors"],
        collisions=rt_stats["collisions"],
        drops=rt_stats["drops"],
        sop_units=tr_stats["sop_units"],
        input_tokens=tr_stats["input_tokens"],
        output_tokens=tr_stats["output_tokens"],
        cache_read_tokens=tr_stats["cache_read_tokens"],
        cache_hit_rate_pct=tr_stats["cache_hit_rate_pct"],
        thoughts_tokens=tr_stats["thoughts_tokens"],
        thinking_levels=tr_stats["thinking_levels"],
        spatial_points_count=tr_stats["spatial_points_count"],
        evicted_images=tr_stats["evicted_images"],
        explicit_cache_used=tr_stats["explicit_cache_used"],
        est_cost_usd=_estimate_episode_cost_usd(
            provider,
            model,
            tr_stats["input_tokens"],
            tr_stats["cache_read_tokens"],
            tr_stats["output_tokens"],
        ),
        edge_margin_m=ver["edge_margin_m"],
        verify_reasons=ver["reasons"],
        trace_id=tr_stats["trace_id"],
        error=turn_error,
    )


def _summarize_brain(rows: list[BrainEpisodeResult]) -> dict[str, Any]:
    n = len(rows)
    if n == 0:
        return {}
    passed = sum(1 for r in rows if r.passed)
    total_calls = sum(r.tool_calls for r in rows)
    total_fails = sum(r.tool_failures for r in rows)
    merged_levels: dict[str, int] = {}
    for r in rows:
        for k, v in r.thinking_levels.items():
            merged_levels[k] = merged_levels.get(k, 0) + int(v)
    avg_steps = round(sum(r.tool_calls for r in rows) / n, 2)
    avg_dur = round(sum(r.duration_s for r in rows) / n, 2)
    traced = [r for r in rows if r.trace_id or r.input_tokens > 0 or r.cache_read_tokens > 0]
    tn = len(traced) or n
    src_rows = traced if traced else rows
    return {
        "episodes": n,
        "valid_trace_episodes": len(traced),
        "provider": rows[0].provider,
        "model": rows[0].model,
        "passed": passed,
        "pass_rate_pct": round(passed / n * 100.0, 1),
        "avg_steps": avg_steps,
        "avg_step_s": round(avg_dur / avg_steps, 2) if avg_steps > 0 else 0.0,
        "tool_fail_rate_pct": round((total_fails / total_calls * 100.0) if total_calls else 0.0, 2),
        "protocol_errors": sum(r.protocol_errors for r in rows),
        "avg_collisions": round(sum(r.collisions for r in rows) / n, 2),
        "avg_drops": round(sum(r.drops for r in rows) / n, 2),
        "avg_duration_s": avg_dur,
        "avg_input_tokens": round(sum(r.input_tokens for r in src_rows) / tn, 1),
        "avg_output_tokens": round(sum(r.output_tokens for r in src_rows) / tn, 1),
        "avg_cache_read_tokens": round(sum(r.cache_read_tokens for r in src_rows) / tn, 1),
        "avg_cache_hit_rate_pct": round(sum(r.cache_hit_rate_pct for r in src_rows) / tn, 1),
        "avg_thoughts_tokens": round(sum(r.thoughts_tokens for r in src_rows) / tn, 1),
        "avg_evicted_images": round(sum(r.evicted_images for r in src_rows) / tn, 1),
        "avg_cost_usd": round(sum(r.est_cost_usd for r in src_rows) / tn, 5),
        "thinking_levels": merged_levels,
        "avg_sop_units": round(sum(r.sop_units for r in src_rows) / tn, 2),
    }


def _render_markdown(
    suite: str,
    noise_profile: str,
    seeds: list[int],
    grouped: dict[str, list[BrainEpisodeResult]],
    summaries: dict[str, dict[str, Any]],
) -> str:
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    lines = [
        f"# EmbodiedLimb Studio · 跨大脑横向对比实验报告（`{suite}`）",
        "",
        f"- **生成时间**: `{now}`",
        f"- **物理场景**: `{suite}`（`scout_lift_arm`, 噪声配置: `{noise_profile}`, 随机种子: `{seeds}`）",
        "- **评测条件**: 统一启用 Warm SOP 稀疏激活记忆 + 独立真物理裁判 (`skill_verify_task`)，严禁瞬移/吸附作弊",
        "- **费用口径**: 按 Google Gemini API 公开价目估算（Flash/Robotics-ER 档：新增 Input `$0.30/1M`、Cache Read `$0.03/1M`、Output+Thinking `$2.50/1M`；`gemini-cli` 亦按同口径折算 API 等价成本以便横向对比）",
        "",
        "## 一、核心指标横向对比",
        "",
        "| 大脑方案 | Provider / Model | 通过率 | 平均步数 | 单步延迟 | 碰撞/轮 | 掉落/轮 | 工具失败率 | 协议错 | 平均耗时 (s) | 新增 Input | Cache Hit 率 | Output+思考 | 驱逐旧帧 | 单轮估算成本 | 动态分级分布 |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ]
    for label, s in summaries.items():
        if not s:
            continue
        levels_str = ", ".join(f"{k}:{v}" for k, v in sorted(s.get("thinking_levels", {}).items())) or "—"
        cny = round(s["avg_cost_usd"] * 7.25, 3)
        lines.append(
            f"| **{label}** | `{s['provider']}/{s['model']}` | "
            f"**{s['pass_rate_pct']}%** ({s['passed']}/{s['episodes']}) | "
            f"{s['avg_steps']} | {s['avg_step_s']}s | {s['avg_collisions']} | {s['avg_drops']} | "
            f"{s['tool_fail_rate_pct']}% | {s['protocol_errors']} | "
            f"**{s['avg_duration_s']}s** | {int(round(s['avg_input_tokens'])):,} | "
            f"{s['avg_cache_hit_rate_pct']}% | {int(round(s['avg_output_tokens'])):,} ({int(round(s['avg_thoughts_tokens'])):,}) | "
            f"{s['avg_evicted_images']} | `${s['avg_cost_usd']:.4f}` (¥{cny:.3f}) | `{levels_str}` |"
        )

    lines.extend(["", "## 二、逐轮实盘明细", ""])
    lines.append(
        "| 大脑方案 | Seed | 物理裁判 | 耗时 (s) | 步数 | 失败率 | 碰撞 | 掉落 | SOP 单元 | Input Token | Cache Read | Cache% | Output/思考 | 估算成本 | 思考等级分布 | 备注 |"
    )
    lines.append(
        "| --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |"
    )
    for label, rows in grouped.items():
        for r in rows:
            lv = ",".join(f"{k[0].upper()}:{v}" for k, v in sorted(r.thinking_levels.items())) or "—"
            note = r.error or (", ".join(r.verify_reasons) if not r.passed else f"margin={r.edge_margin_m}m")
            lines.append(
                f"| {label} | `{r.seed}` | {'✅ PASS' if r.passed else '❌ FAIL'} | "
                f"{r.duration_s} | {r.tool_calls} | {r.tool_fail_rate_pct}% | "
                f"{r.collisions} | {r.drops} | {r.sop_units} | "
                f"{r.input_tokens:,} | {r.cache_read_tokens:,} | {r.cache_hit_rate_pct}% | "
                f"{r.output_tokens:,}/{r.thoughts_tokens:,} | `${r.est_cost_usd:.4f}` | `{lv}` | {note} |"
            )

    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Cross-brain benchmark for EmbodiedLimb Studio (M3)")
    parser.add_argument("--suite", default="home_bedroom", choices=sorted(SUITES.keys()))
    parser.add_argument("--seeds", default="0,1,2,3,4")
    parser.add_argument("--noise-profile", default="")
    parser.add_argument("--node-url", default="http://127.0.0.1:8790")
    parser.add_argument("--sim-url", default="http://127.0.0.1:8792")
    parser.add_argument("--turn-timeout", type=float, default=240.0)
    parser.add_argument(
        "--brain",
        action="append",
        default=[],
        help="Brain spec '[label=]provider:model' (repeatable), e.g. 'Gemini-ER-2=gemini-robotics:gemini-robotics-er-2-preview'",
    )
    parser.add_argument(
        "--import-baseline",
        action="append",
        default=[],
        help="Import Warm arm from existing sop_ab JSON as 'label=path/to/sop_ab.json'",
    )
    parser.add_argument("--out-md", default=str(REPO_ROOT / "runs" / "benchmarks" / "brain_comparison.md"))
    args = parser.parse_args()

    seeds = [int(s.strip()) for s in args.seeds.split(",") if s.strip()]
    tasks = SUITES[args.suite]
    task = tasks[0]
    noise_profile = args.noise_profile or task.default_noise

    grouped: dict[str, list[BrainEpisodeResult]] = {}

    for imp in args.import_baseline:
        if "=" not in imp:
            raise SystemExit(f"Invalid --import-baseline '{imp}', expected 'label=path.json'")
        lbl, pth = imp.split("=", 1)
        grouped[lbl.strip()] = _load_imported_baseline(Path(pth.strip()), lbl.strip(), arm="warm")
        print(f"[import] Loaded {len(grouped[lbl.strip()])} warm baseline episodes for '{lbl.strip()}'", flush=True)

    if args.brain:
        st_cfg, orig_ctx = _http_json("GET", f"{args.node_url}/api/config/context", timeout=10.0)
        if st_cfg != 200:
            raise SystemExit(f"RoboCub Node server unreachable at {args.node_url}: {orig_ctx}")
        orig_sop = (orig_ctx.get("context") or {}).get("sopHubDir")
        st_set, res_set = _http_json(
            "POST",
            f"{args.node_url}/api/config/context",
            {"sopHubDir": str(REPO_ROOT / "sop")},
            timeout=10.0,
        )
        if st_set != 200:
            raise SystemExit(f"Failed to enable Warm SOP hub ({st_set}): {res_set}")

        persona_id, bench_room_id = _ensure_bench_persona_and_room(args.node_url)
        if not bench_room_id:
            raise SystemExit("Failed to obtain dedicated benchmark direct room")

        try:
            for spec in args.brain:
                label, provider, model = _parse_brain_spec(spec)
                grouped.setdefault(label, [])
                print(f"\n=== Brain: {label} ({provider} / {model}) ===", flush=True)
                for seed in seeds:
                    print(f"  -> Running {task.task_id} seed={seed} ({noise_profile})...", flush=True)
                    ep = _run_brain_episode(
                        task,
                        brain_label=label,
                        provider=provider,
                        model=model,
                        seed=seed,
                        noise_profile=noise_profile,
                        node_url=args.node_url,
                        sim_url=args.sim_url,
                        turn_timeout=args.turn_timeout,
                        persona_id=persona_id,
                        bench_room_id=bench_room_id,
                    )
                    grouped[label].append(ep)
                    status = "PASS" if ep.passed else "FAIL"
                    print(
                        f"     [{status}] dur={ep.duration_s}s steps={ep.tool_calls} "
                        f"coll={ep.collisions} drop={ep.drops} sop={ep.sop_units} "
                        f"inp={ep.input_tokens} cache={ep.cache_read_tokens} ({ep.cache_hit_rate_pct}%) "
                        f"cost=${ep.est_cost_usd:.4f} lv={ep.thinking_levels}"
                        + (f" err={ep.error}" if ep.error else ""),
                        flush=True,
                    )
        finally:
            _http_json("POST", f"{args.node_url}/api/config/context", {"sopHubDir": orig_sop}, timeout=10.0)

    summaries = {lbl: _summarize_brain(rows) for lbl, rows in grouped.items()}
    md = _render_markdown(args.suite, noise_profile, seeds, grouped, summaries)

    out_md = Path(args.out_md)
    out_md.parent.mkdir(parents=True, exist_ok=True)
    out_md.write_text(md, encoding="utf-8")

    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    out_json = out_md.parent / f"brain_comparison_{ts}.json"
    out_json.write_text(
        json.dumps(
            {
                "timestamp": ts,
                "suite": args.suite,
                "noise_profile": noise_profile,
                "seeds": seeds,
                "summaries": summaries,
                "episodes": {lbl: [asdict(r) for r in rows] for lbl, rows in grouped.items()},
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"\n[done] Markdown report: {out_md}", flush=True)
    print(f"[done] JSON report:     {out_json}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
