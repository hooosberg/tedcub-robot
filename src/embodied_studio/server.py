"""Integrated HTTP + SSE Studio Server with macOS-safe main-thread MuJoCo engine loop."""
from __future__ import annotations

from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import queue
import signal
import threading
import time
from typing import Any
from urllib.parse import parse_qs, urlparse

from .bridge.controller import HostController
from .chat.engine import RobotChatEngine
from .chat.store import ChatStore
from .physics.models import get_robot_spec, list_robots
from .physics.noise import list_noise_profiles
from .physics.scenes import list_scenes
from .physics.sim import PhysicsSim
from .recordings import FrameRingRecorder
from .sop_memory.kernel import SopMemoryKernel


class StudioRuntime:
    """Owns MuJoCo on the main thread while serving concurrent HTTP/SSE chat & viewports."""

    def __init__(
        self,
        repo_root: Path,
        *,
        port: int = 8790,
        robot_id: str = "so101_arm",
        scene_id: str | None = None,
        seed: int = 0,
        inline_mode: bool = False,
    ) -> None:
        self.repo_root = Path(repo_root).resolve()
        self.port = int(port)
        self.studio_url = f"http://127.0.0.1:{self.port}"
        self.inline_mode = inline_mode

        self.runs_dir = self.repo_root / "runs"
        self.runs_dir.mkdir(parents=True, exist_ok=True)
        self.cam_out_dir = self.runs_dir / "snapshots"
        self.cam_out_dir.mkdir(parents=True, exist_ok=True)

        self.sop = SopMemoryKernel(self.repo_root / "sop")
        self.store = ChatStore(self.runs_dir / "studio_chat.db")
        self.recorder = FrameRingRecorder(max_frames=240)
        self._current_action_label = "初始待机"

        self._cmd_queue: queue.Queue[tuple[Any, threading.Event, dict[str, Any]]] = queue.Queue()
        self._stop_event = threading.Event()
        self._sse_lock = threading.Lock()
        self._sse_subscribers: list[queue.Queue[str]] = []

        self._cache_lock = threading.Lock()
        self._frame_seq = 0
        self._frame_cache: dict[str, bytes] = {}
        self._telemetry_cache: dict[str, Any] = {}
        self._camera_angle = {"azimuth": 128.0, "elevation": -30.0, "distance": 1.35}
        self._annotate_onboard = True
        self._last_frame_publish_t = 0.0

        self.sim = PhysicsSim(robot_id=robot_id, scene_id=scene_id, seed=seed)
        self._camera_angle = {
            "azimuth": float(self.sim.meta["overview_default"]["azimuth"]),
            "elevation": float(self.sim.meta["overview_default"]["elevation"]),
            "distance": float(self.sim.meta["overview_default"]["distance"]),
        }
        self.controller = HostController(
            self.sim,
            self.sop,
            on_frame=self._on_sim_frame,
            log_file=self.runs_dir / "runtime_logs.jsonl",
        )

        self.chat = RobotChatEngine(
            self.store,
            self.sop,
            dispatch_tool=self.execute_tool,
            release_lease=self.controller.lease.release,
            get_runtime_meta=self.get_runtime_meta,
            get_sim_hint=self.get_sim_hint,
            broadcast_event=self.broadcast,
            studio_url=self.studio_url,
            repo_root=self.repo_root,
        )
        self.store.ensure_default_room(self.chat.default_brain())
        self._refresh_caches_on_main_thread(record_frame=True)

    def broadcast(self, event_name: str, payload: dict[str, Any]) -> None:
        msg = f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
        with self._sse_lock:
            dead = []
            for q in self._sse_subscribers:
                try:
                    q.put_nowait(msg)
                except queue.Full:
                    dead.append(q)
            for q in dead:
                self._sse_subscribers.remove(q)

    def subscribe_sse(self) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=120)
        with self._sse_lock:
            self._sse_subscribers.append(q)
        return q

    def unsubscribe_sse(self, q: queue.Queue[str]) -> None:
        with self._sse_lock:
            if q in self._sse_subscribers:
                self._sse_subscribers.remove(q)

    def _on_sim_frame(self, _sim: PhysicsSim) -> None:
        # Avoid burning 3x offscreen OpenGL+PNG encodes per 80ms when no live viewer is connected
        # (tool completion still refreshes all 3 camera caches & records the keyframe).
        with self._sse_lock:
            has_viewers = bool(self._sse_subscribers)
        if not has_viewers:
            return
        now = time.monotonic()
        if now - self._last_frame_publish_t < 0.15:
            return
        self._refresh_caches_on_main_thread(record_frame=True)

    def _refresh_caches_on_main_thread(self, *, record_frame: bool = False) -> None:
        self._last_frame_publish_t = time.monotonic()
        sim = self.controller.sim
        rob_png = sim.render_png_bytes("robot", annotate=self._annotate_onboard)
        wrist_png = sim.render_png_bytes("wrist", annotate=self._annotate_onboard)
        ov_png = sim.render_png_bytes(
            "overview",
            azimuth=self._camera_angle["azimuth"],
            elevation=self._camera_angle["elevation"],
            distance=self._camera_angle["distance"],
            annotate=False,
        )
        obs = sim.observe(include_ground_truth=True)
        capsule = self.controller.membrane.dehydrate(obs)["capsule"]
        with self._cache_lock:
            self._frame_seq += 1
            seq = self._frame_seq
            self._frame_cache = {"robot": rob_png, "wrist": wrist_png, "overview": ov_png}
            self._telemetry_cache = {
                "frame_seq": seq,
                "robot_id": sim.robot_id,
                "scene_id": sim.scene_id,
                "seed": sim.seed,
                "noise_profile": sim.noise_profile,
                "locomotion_mode": sim.spec.get("locomotion_mode", "fixed"),
                "has_manipulator": bool(sim.spec.get("has_manipulator", True)),
                "has_torso_lift": bool(sim.spec.get("has_torso_lift", False)),
                "observation_id": sim.observation_id,
                "sim_time_s": obs["sim_time_s"],
                "stable": obs["stable"],
                "capsule": capsule,
                "base_pose": obs["base_pose"],
                "ee_position_m": obs["ee_position_m"],
                "gripper_opening_m": obs["gripper_opening_m"],
                "joints": obs["joints"],
                "joint_limits": sim.spec.get("joint_limits", {}),
                "tactile": obs["tactile"],
                "sensors": obs["sensors"],
                "wrist_rangefinder": obs["wrist_rangefinder"],
                "onboard_lidar": obs["onboard_lidar"],
                "visual_anchors_robot": obs["visual_anchors_robot_cam"],
                "visual_anchors_wrist": obs["visual_anchors_wrist_cam"],
                "monitor_ground_truth": obs["monitor_ground_truth"],
                "actions_used": self.controller.actions_used,
                "max_actions": self.controller.max_actions,
                "stopped": self.controller.stopped,
                "stop_reason": self.controller.stop_reason,
                "andon": self.controller.andon_state,
                "lease": self.controller.lease.status(),
                "camera_angle": dict(self._camera_angle),
                "annotate_onboard": self._annotate_onboard,
            }
        if record_frame:
            self.recorder.record(
                ov_png,
                sim_time_s=obs["sim_time_s"],
                observation_id=sim.observation_id,
                action_label=self._current_action_label,
            )
        self.broadcast("telemetry_frame", {"frame_seq": seq, "telemetry": self._telemetry_cache})

    def _run_on_main(self, fn: Any) -> Any:
        if threading.current_thread() is threading.main_thread():
            return fn()
        done = threading.Event()
        box: dict[str, Any] = {}
        self._cmd_queue.put((fn, done, box))
        done.wait(timeout=60.0)
        if "error" in box:
            raise box["error"]
        return box.get("result")

    def drain_main_queue_once(self, timeout: float = 0.05) -> None:
        try:
            fn, done, box = self._cmd_queue.get(timeout=timeout)
        except queue.Empty:
            return
        try:
            box["result"] = fn()
        except Exception as exc:
            box["error"] = exc
        finally:
            done.set()

    # --- Thread-safe public methods called by HTTP handlers & ChatEngine ---

    def execute_tool(self, tool_name: str, args: dict[str, Any], owner_id: str = "studio") -> dict[str, Any]:
        def _do() -> dict[str, Any]:
            self._current_action_label = tool_name
            res = self.controller.call_tool(
                tool_name,
                args,
                owner_id=owner_id,
                camera_out_dir=self.cam_out_dir,
            )
            self._refresh_caches_on_main_thread(record_frame=tool_name not in ("robot_observe", "robot_capabilities", "robot_camera"))
            if self.controller.andon_state:
                self.broadcast("andon_update", {"andon": self.controller.andon_state})
            return res

        return self._run_on_main(_do)

    def switch_environment(
        self,
        robot_id: str,
        scene_id: str | None = None,
        seed: int = 0,
        noise_profile: str = "clean",
    ) -> dict[str, Any]:
        def _do() -> dict[str, Any]:
            caps = self.controller.switch_environment(
                robot_id=robot_id,
                scene_id=scene_id,
                seed=seed,
                noise_profile=noise_profile,
            )
            self.sim = self.controller.sim
            ov = self.sim.meta["overview_default"]
            self._camera_angle = {"azimuth": float(ov["azimuth"]), "elevation": float(ov["elevation"]), "distance": float(ov["distance"])}
            self.recorder.clear()
            self._refresh_caches_on_main_thread(record_frame=True)
            return caps

        return self._run_on_main(_do)

    def reset_scene(self, seed: int | None = None, noise_profile: str | None = None) -> dict[str, Any]:
        def _do() -> dict[str, Any]:
            self.controller.sim.reset_scene(seed=seed, noise_profile=noise_profile)
            self.controller._reset_controller_counters()
            self.recorder.clear()
            self._refresh_caches_on_main_thread(record_frame=True)
            self.broadcast("andon_update", {"andon": None})
            return {
                "ok": True,
                "observation_id": self.controller.sim.observation_id,
                "noise_profile": self.controller.sim.noise_profile,
            }

        return self._run_on_main(_do)

    def reset_robot_pose(self) -> dict[str, Any]:
        return self.execute_tool("robot_reset", {}, owner_id="human_ui")

    def resolve_andon(self, action_id: str) -> dict[str, Any]:
        def _do() -> dict[str, Any]:
            res = self.controller.resolve_andon(action_id)
            self._refresh_caches_on_main_thread(record_frame=True)
            self.broadcast("andon_update", {"andon": self.controller.andon_state})
            return res

        return self._run_on_main(_do)

    def update_camera_angle(self, azimuth: float, elevation: float, distance: float, annotate: bool | None = None) -> dict[str, Any]:
        def _do() -> dict[str, Any]:
            self._camera_angle = {
                "azimuth": max(-180.0, min(180.0, float(azimuth))),
                "elevation": max(-88.0, min(-6.0, float(elevation))),
                "distance": max(0.55, min(9.0, float(distance))),
            }
            if annotate is not None:
                self._annotate_onboard = bool(annotate)
            self._refresh_caches_on_main_thread(record_frame=False)
            return {"ok": True, "camera_angle": dict(self._camera_angle), "annotate_onboard": self._annotate_onboard}

        return self._run_on_main(_do)

    def get_frame_png(self, camera: str) -> bytes:
        with self._cache_lock:
            return self._frame_cache.get(camera) or self._frame_cache.get("robot") or b""

    def get_telemetry(self) -> dict[str, Any]:
        with self._cache_lock:
            return dict(self._telemetry_cache)

    def get_runtime_meta(self) -> dict[str, Any]:
        with self._cache_lock:
            tel = dict(self._telemetry_cache)
        return {
            "robot": self.controller.sim.spec,
            "scene": self.controller.sim.scene_spec,
            "observation_id": tel.get("observation_id"),
            "andon": tel.get("andon"),
            "tool_schemas": self.controller.tool_schemas(),
        }

    def get_sim_hint(self) -> dict[str, Any]:
        with self._cache_lock:
            return dict(self._telemetry_cache.get("monitor_ground_truth") or {})


def create_http_server(runtime: StudioRuntime, host: str = "127.0.0.1", port: int = 8790) -> ThreadingHTTPServer:
    web_dir = Path(__file__).resolve().parent / "web"

    class StudioHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            return  # Keep terminal clean

        def _send_json(self, data: Any, status: int = 200) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_bytes(self, data: bytes, content_type: str, status: int = 200) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length).decode("utf-8")
            return json.loads(raw) if raw.strip() else {}

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            if path == "/" or path == "/index.html":
                self._send_bytes((web_dir / "index.html").read_bytes(), "text/html; charset=utf-8")
                return
            if path == "/styles.css":
                self._send_bytes((web_dir / "styles.css").read_bytes(), "text/css; charset=utf-8")
                return
            if path == "/app.js":
                self._send_bytes((web_dir / "app.js").read_bytes(), "application/javascript; charset=utf-8")
                return

            if path == "/api/health":
                self._send_json({"ok": True, "service": "embodied-limb-studio", "port": runtime.port})
                return

            if path == "/api/bootstrap":
                rooms = runtime.store.list_rooms()
                tel = runtime.get_telemetry()
                self._send_json({
                    "ok": True,
                    "robots": list_robots(),
                    "scenes": list_scenes(),
                    "noise_profiles": list_noise_profiles(),
                    "brains": runtime.chat.available_brains(),
                    "api_settings": {
                        "openai_base_url": runtime.chat.api_settings["openai_base_url"],
                        "openai_model": runtime.chat.api_settings["openai_model"],
                        "has_openai_key": bool(runtime.chat.api_settings["openai_api_key"]),
                        "ollama_base_url": runtime.chat.api_settings["ollama_base_url"],
                        "ollama_model": runtime.chat.api_settings["ollama_model"],
                    },
                    "rooms": rooms,
                    "telemetry": tel,
                    "recordings": runtime.recorder.list_meta(),
                })
                return

            if path == "/api/state":
                self._send_json({"ok": True, "telemetry": runtime.get_telemetry()})
                return

            if path == "/api/catalog":
                self._send_json({
                    "ok": True,
                    "robots": list_robots(),
                    "scenes": list_scenes(),
                    "noise_profiles": list_noise_profiles(),
                })
                return

            if path == "/api/diagnostics/runs":
                qs = parse_qs(parsed.query)
                limit = int((qs.get("limit") or ["80"])[0])
                tel = runtime.get_telemetry()
                robot_id = str(tel.get("robot_id") or "so101_arm")
                self._send_json({
                    "ok": True,
                    "telemetry": tel,
                    "runs": runtime.controller.get_run_logs(limit=limit),
                    "sop": {
                        "robot_id": robot_id,
                        "sop_markdown": runtime.sop.load_robot_sop(robot_id),
                        "trails": runtime.sop.read_trails(robot_id=robot_id, limit=40),
                    },
                    "recordings_count": len(runtime.recorder.list_meta()),
                })
                return

            if path.startswith("/api/camera/") and path.endswith(".png"):
                cam = path.removeprefix("/api/camera/").removesuffix(".png")
                self._send_bytes(runtime.get_frame_png(cam), "image/png")
                return

            if path == "/api/recordings":
                self._send_json({"ok": True, "frames": runtime.recorder.list_meta()})
                return

            if path.startswith("/api/recordings/") and path.endswith(".png"):
                fid_str = path.removeprefix("/api/recordings/").removesuffix(".png")
                try:
                    png = runtime.recorder.get_frame_png(int(fid_str))
                except ValueError:
                    png = None
                if png is None:
                    self._send_json({"ok": False, "error": "frame_not_found"}, status=404)
                else:
                    self._send_bytes(png, "image/png")
                return

            if path == "/api/rooms":
                self._send_json({"ok": True, "rooms": runtime.store.list_rooms()})
                return

            if path.startswith("/api/rooms/") and path.endswith("/messages"):
                room_id = path.removeprefix("/api/rooms/").removesuffix("/messages")
                room = runtime.store.get_room(room_id)
                if not room:
                    self._send_json({"ok": False, "error": "room_not_found"}, status=404)
                    return
                self._send_json({
                    "ok": True,
                    "room": room,
                    "messages": runtime.store.list_messages(room_id),
                    "active_turn": runtime.chat.active_turn_snapshot(room_id),
                })
                return

            if path == "/api/sop":
                qs = parse_qs(parsed.query)
                tel = runtime.get_telemetry()
                robot_id = (qs.get("robot_id") or [tel.get("robot_id", "so101_arm")])[0]
                room_id = (qs.get("room_id") or ["default"])[0]
                self._send_json({
                    "ok": True,
                    "robot_id": robot_id,
                    "sop_markdown": runtime.sop.load_robot_sop(robot_id),
                    "trails": runtime.sop.read_trails(robot_id=robot_id, limit=30),
                    "run_state": runtime.sop.load_run_state(room_id),
                })
                return

            if path == "/api/events":
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                q = runtime.subscribe_sse()
                try:
                    init_payload = json.dumps({"telemetry": runtime.get_telemetry()}, ensure_ascii=False)
                    self.wfile.write(f"event: hello\ndata: {init_payload}\n\n".encode("utf-8"))
                    self.wfile.flush()
                    while not runtime._stop_event.is_set():
                        try:
                            chunk = q.get(timeout=12.0)
                            self.wfile.write(chunk.encode("utf-8"))
                            self.wfile.flush()
                        except queue.Empty:
                            self.wfile.write(b": keepalive\n\n")
                            self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
                finally:
                    runtime.unsubscribe_sse(q)
                return

            self._send_json({"ok": False, "error": "not_found"}, status=404)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            try:
                body = self._read_json()
            except Exception as exc:
                self._send_json({"ok": False, "error": f"invalid_json: {exc}"}, status=400)
                return

            try:
                if path == "/api/rooms":
                    robot_id = str(body.get("robot_id") or "so101_arm")
                    spec = get_robot_spec(robot_id)
                    scene_id = str(body.get("scene_id") or spec["default_scene"])
                    noise_profile = str(body.get("noise_profile") or "clean")
                    brain = str(body.get("brain_provider") or runtime.chat.default_brain())
                    title = str(body.get("title") or f"{spec['name']}实验")
                    room = runtime.store.create_room(title=title, robot_id=robot_id, scene_id=scene_id, brain_provider=brain)
                    runtime.switch_environment(
                        robot_id=robot_id,
                        scene_id=scene_id,
                        seed=int(body.get("seed", 0)),
                        noise_profile=noise_profile,
                    )
                    self._send_json({"ok": True, "room": room, "telemetry": runtime.get_telemetry()})
                    return

                if path.startswith("/api/rooms/") and path.endswith("/messages"):
                    room_id = path.removeprefix("/api/rooms/").removesuffix("/messages")
                    text = str(body.get("text") or "")
                    res = runtime.chat.send_message(room_id, text)
                    self._send_json(res)
                    return

                if path.startswith("/api/rooms/") and path.endswith("/stop"):
                    room_id = path.removeprefix("/api/rooms/").removesuffix("/stop")
                    stopped = runtime.chat.stop_turn(room_id)
                    self._send_json({"ok": True, "stopped": stopped})
                    return

                if path.startswith("/api/rooms/") and path.endswith("/config"):
                    room_id = path.removeprefix("/api/rooms/").removesuffix("/config")
                    updated = runtime.store.update_room(
                        room_id,
                        title=body.get("title"),
                        robot_id=body.get("robot_id"),
                        scene_id=body.get("scene_id"),
                        brain_provider=body.get("brain_provider"),
                        brain_model=body.get("brain_model"),
                    )
                    if not updated:
                        self._send_json({"ok": False, "error": "room_not_found"}, status=404)
                        return
                    if body.get("robot_id") or body.get("scene_id"):
                        runtime.switch_environment(updated["robot_id"], updated["scene_id"], seed=int(body.get("seed", 0)))
                    self._send_json({"ok": True, "room": updated, "telemetry": runtime.get_telemetry()})
                    return

                if path == "/api/settings/api":
                    for key in ("openai_base_url", "openai_api_key", "openai_model", "ollama_base_url", "ollama_model"):
                        if key in body and body[key] is not None:
                            runtime.chat.api_settings[key] = str(body[key]).strip()
                    self._send_json({"ok": True})
                    return

                if path == "/api/robot/tool":
                    tool_name = str(body.get("tool") or "")
                    args = body.get("args") or {}
                    owner = str(body.get("owner_id") or "external")
                    res = runtime.execute_tool(tool_name, args, owner_id=owner)
                    self._send_json(res)
                    return

                if path == "/api/env/switch":
                    robot_id = str(body.get("robot_id") or "so101_arm")
                    scene_id = body.get("scene_id")
                    seed = int(body.get("seed", 0))
                    noise_profile = str(body.get("noise_profile") or "clean")
                    caps = runtime.switch_environment(
                        robot_id,
                        scene_id,
                        seed=seed,
                        noise_profile=noise_profile,
                    )
                    self._send_json({"ok": True, "capabilities": caps, "telemetry": runtime.get_telemetry()})
                    return

                if path == "/api/env/reset_scene":
                    res = runtime.reset_scene(
                        seed=body.get("seed"),
                        noise_profile=body.get("noise_profile"),
                    )
                    self._send_json({**res, "telemetry": runtime.get_telemetry()})
                    return

                if path == "/api/env/reset_robot":
                    res = runtime.reset_robot_pose()
                    self._send_json({**res, "telemetry": runtime.get_telemetry()})
                    return

                if path == "/api/andon/resolve":
                    action_id = str(body.get("action_id") or "clear_andon")
                    res = runtime.resolve_andon(action_id)
                    self._send_json({**res, "telemetry": runtime.get_telemetry()})
                    return

                if path == "/api/camera/angle":
                    cur = runtime.get_telemetry().get("camera_angle") or {"azimuth": 128, "elevation": -30, "distance": 1.35}
                    res = runtime.update_camera_angle(
                        float(body.get("azimuth", cur["azimuth"])),
                        float(body.get("elevation", cur["elevation"])),
                        float(body.get("distance", cur["distance"])),
                        annotate=body.get("annotate"),
                    )
                    self._send_json(res)
                    return

                if path == "/api/sop/trails":
                    from .sop_memory.kernel import TrailPoisonRejectedError

                    sym = str(body.get("symbol") or "!")
                    scope = str(body.get("scope") or runtime.get_telemetry().get("robot_id", "global"))
                    note = str(body.get("note") or "")
                    try:
                        entry = runtime.sop.append_trail(sym, scope, note)
                    except TrailPoisonRejectedError as exc:
                        self._send_json(
                            {
                                "ok": False,
                                "error": "sop_memory_poison_rejected",
                                "poison_rejected": True,
                                "rule_id": exc.rule_id,
                                "message": exc.reason,
                                "details": exc.details,
                            },
                            status=400,
                        )
                        return
                    self._send_json({"ok": True, "entry": entry})
                    return

                if path == "/api/diagnostics/clear":
                    runtime.controller.clear_run_logs()
                    self._send_json({"ok": True})
                    return

                self._send_json({"ok": False, "error": "not_found"}, status=404)
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=400)

        def do_DELETE(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path.startswith("/api/rooms/"):
                room_id = parsed.path.removeprefix("/api/rooms/")
                ok = runtime.store.delete_room(room_id)
                self._send_json({"ok": ok})
                return
            self._send_json({"ok": False, "error": "not_found"}, status=404)

    return ThreadingHTTPServer((host, port), StudioHandler)


def run_studio_server(
    repo_root: Path,
    *,
    host: str = "127.0.0.1",
    port: int = 8790,
    robot_id: str = "so101_arm",
    scene_id: str | None = None,
    seed: int = 0,
) -> None:
    """Start HTTP server in a daemon thread and keep MuJoCo stepping/rendering on the main thread."""
    runtime = StudioRuntime(repo_root, port=port, robot_id=robot_id, scene_id=scene_id, seed=seed)
    httpd = create_http_server(runtime, host=host, port=port)
    http_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    http_thread.start()

    def _handle_sig(_signum: int, _frame: Any) -> None:
        runtime._stop_event.set()

    signal.signal(signal.SIGINT, _handle_sig)
    signal.signal(signal.SIGTERM, _handle_sig)

    print(f"[Tedcub Robot] 机器人控制聊天台已启动：http://{host}:{port}", flush=True)
    print(f"[Tedcub Robot] 当前机体：{runtime.sim.robot_id} | 场景：{runtime.sim.scene_id} | 隔离仓库：{repo_root}", flush=True)

    try:
        while not runtime._stop_event.is_set():
            runtime.drain_main_queue_once(timeout=0.05)
    finally:
        httpd.shutdown()
        runtime.controller.sim._close_renderer()
