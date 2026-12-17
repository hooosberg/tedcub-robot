"""RobotChatEngine — Backend-authoritative chat runtime with Steer, Stop & Andon Cord."""
from __future__ import annotations

from pathlib import Path
import subprocess
import threading
import time
from typing import Any, Callable

from ..sop_memory.kernel import SopMemoryKernel
from .brains import (
    build_robot_system_prompt,
    default_brain_id,
    detect_available_brains,
    run_cerebellum_brain,
    run_cli_brain,
    run_gemini_robotics_brain,
    run_openai_compat_brain,
)
from .store import ChatStore


class RobotChatEngine:
    """Manages active turns per room with mid-turn Steer and live SSE event broadcasting."""

    def __init__(
        self,
        store: ChatStore,
        sop: SopMemoryKernel,
        *,
        dispatch_tool: Callable[[str, dict[str, Any], str], dict[str, Any]],
        release_lease: Callable[[str], None] | None = None,
        get_runtime_meta: Callable[[], dict[str, Any]],
        get_sim_hint: Callable[[], dict[str, Any]],
        broadcast_event: Callable[[str, dict[str, Any]], None],
        studio_url: str,
        repo_root: Path,
    ) -> None:
        self.store = store
        self.sop = sop
        self.dispatch_tool = dispatch_tool
        self.release_lease = release_lease
        self.get_runtime_meta = get_runtime_meta
        self.get_sim_hint = get_sim_hint
        self.broadcast = broadcast_event
        self.studio_url = studio_url
        self.repo_root = Path(repo_root).resolve()

        self._lock = threading.Lock()
        self._active_turns: dict[str, dict[str, Any]] = {}
        self.api_settings: dict[str, str] = {
            "openai_base_url": "https://api.openai.com/v1",
            "openai_api_key": "",
            "openai_model": "gpt-4o-mini",
            "ollama_base_url": "http://127.0.0.1:11434/v1",
            "ollama_model": "qwen2.5:7b",
        }

    def available_brains(self) -> list[dict[str, Any]]:
        return detect_available_brains()

    def default_brain(self) -> str:
        return default_brain_id()

    def is_room_busy(self, room_id: str) -> bool:
        with self._lock:
            return room_id in self._active_turns

    def active_turn_snapshot(self, room_id: str) -> dict[str, Any] | None:
        with self._lock:
            t = self._active_turns.get(room_id)
            if not t:
                return None
            return {
                "room_id": room_id,
                "busy": True,
                "steps": list(t["steps"]),
                "partial_text": t["partial_text"],
                "started_at": t["started_at"],
            }

    def stop_turn(self, room_id: str) -> bool:
        with self._lock:
            turn = self._active_turns.get(room_id)
            if not turn:
                return False
            turn["cancel"].set()
            proc: subprocess.Popen[str] | None = turn["proc"][0]
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                except OSError:
                    pass
            return True

    def send_message(self, room_id: str, text: str) -> dict[str, Any]:
        room = self.store.get_room(room_id)
        if not room:
            raise ValueError(f"Unknown room '{room_id}'")
        clean_text = text.strip()
        if not clean_text:
            raise ValueError("消息不能为空")

        # Tedcub-style mid-turn Steer: if busy, gracefully interrupt and merge into new turn
        steered = False
        if self.is_room_busy(room_id):
            steered = True
            self.stop_turn(room_id)
            self.broadcast("turn_steered", {"room_id": room_id, "text": clean_text})
            # Brief wait for previous thread to release
            for _ in range(25):
                if not self.is_room_busy(room_id):
                    break
                time.sleep(0.06)

        user_msg = self.store.add_message(room_id, "user", clean_text, meta={"steered": steered})
        self.broadcast("message_created", {"room_id": room_id, "message": user_msg})

        cancel_ev = threading.Event()
        turn_state: dict[str, Any] = {
            "cancel": cancel_ev,
            "steps": [],
            "partial_text": "",
            "started_at": time.time(),
            "proc": [None],
        }
        with self._lock:
            self._active_turns[room_id] = turn_state

        worker = threading.Thread(
            target=self._run_turn,
            args=(room, clean_text, steered, turn_state),
            daemon=True,
        )
        worker.start()
        return {"ok": True, "steered": steered, "user_message": user_msg}

    def _run_turn(self, room: dict[str, Any], user_text: str, steered: bool, turn_state: dict[str, Any]) -> None:
        room_id = room["id"]
        provider = room["brain_provider"]
        cancel_ev: threading.Event = turn_state["cancel"]
        steps: list[dict[str, Any]] = turn_state["steps"]

        self.broadcast("turn_start", {"room_id": room_id, "provider": provider, "steered": steered})

        # Update run.yaml checkpoint
        run_state = self.sop.load_run_state(room_id)
        run_state["goal"] = user_text if not steered else f"{run_state.get('goal', '')} | 插话修正: {user_text}"
        run_state["phase"] = "running"
        self.sop.save_run_state(room_id, run_state)

        def _on_step(step: dict[str, Any]) -> None:
            steps.append(step)
            self.broadcast("turn_step", {"room_id": room_id, "step": step})

        def _on_delta(chunk: str) -> None:
            turn_state["partial_text"] += chunk
            self.broadcast("turn_delta", {"room_id": room_id, "chunk": chunk})

        def _call_tool(name: str, args: dict[str, Any]) -> dict[str, Any]:
            return self.dispatch_tool(name, args, f"room:{room_id}")

        reply_text = ""
        error_text: str | None = None
        try:
            meta = self.get_runtime_meta()
            sop_ctx = self.sop.build_prompt_context(meta["robot"]["id"], room_id)
            history = self.store.list_messages(room_id, limit=12)[:-1]  # exclude current user msg

            if provider == "cerebellum":
                reply_text = run_cerebellum_brain(
                    user_text,
                    call_tool=_call_tool,
                    on_step=_on_step,
                    cancel_event=cancel_ev,
                    sim_hint_fn=self.get_sim_hint,
                )
            elif provider in ("claude", "agy"):
                sys_prompt = build_robot_system_prompt(
                    robot_spec=meta["robot"],
                    scene_spec=meta["scene"],
                    sop_context=sop_ctx,
                    studio_url=self.studio_url,
                    use_cli_bridge=(provider == "agy"),
                )
                reply_text = run_cli_brain(
                    provider,
                    user_text,
                    history=history,
                    system_prompt=sys_prompt,
                    studio_url=self.studio_url,
                    repo_root=self.repo_root,
                    on_step=_on_step,
                    on_text_delta=_on_delta,
                    cancel_event=cancel_ev,
                    active_proc_holder=turn_state["proc"],
                )
            elif provider == "gemini_robotics":
                sys_prompt = build_robot_system_prompt(
                    robot_spec=meta["robot"],
                    scene_spec=meta["scene"],
                    sop_context=sop_ctx,
                    studio_url=self.studio_url,
                    use_cli_bridge=False,
                )
                model = room.get("brain_model") or "gemini-robotics-er-2-preview"
                reply_text = run_gemini_robotics_brain(
                    user_text,
                    history=history,
                    system_prompt=sys_prompt,
                    tool_schemas=meta["tool_schemas"],
                    call_tool=_call_tool,
                    on_step=_on_step,
                    cancel_event=cancel_ev,
                    api_key=self.api_settings.get("gemini_api_key", ""),
                    model=model,
                )
            elif provider in ("openai", "ollama"):
                sys_prompt = build_robot_system_prompt(
                    robot_spec=meta["robot"],
                    scene_spec=meta["scene"],
                    sop_context=sop_ctx,
                    studio_url=self.studio_url,
                    use_cli_bridge=False,
                )
                is_ollama = provider == "ollama"
                base_url = self.api_settings["ollama_base_url"] if is_ollama else self.api_settings["openai_base_url"]
                api_key = "" if is_ollama else self.api_settings["openai_api_key"]
                model = room.get("brain_model") or (self.api_settings["ollama_model"] if is_ollama else self.api_settings["openai_model"])
                reply_text = run_openai_compat_brain(
                    user_text,
                    history=history,
                    system_prompt=sys_prompt,
                    tool_schemas=meta["tool_schemas"],
                    call_tool=_call_tool,
                    on_step=_on_step,
                    cancel_event=cancel_ev,
                    base_url=base_url,
                    api_key=api_key,
                    model=model,
                )
            else:
                raise RuntimeError(f"未知大脑插件：{provider}")
        except Exception as exc:
            error_text = str(exc)
            reply_text = f"执行遇到异常：{error_text}\n（可切换顶部大脑模式，或先用「内置小脑直控模式」立即测试真物理仿真。）"
        finally:
            if self.release_lease is not None:
                self.release_lease(f"room:{room_id}")
            with self._lock:
                self._active_turns.pop(room_id, None)

        meta_after = self.get_runtime_meta()
        andon = meta_after.get("andon")
        run_state["phase"] = "halted_andon" if andon else ("cancelled" if cancel_ev.is_set() else "idle")
        run_state["last_observation_id"] = meta_after.get("observation_id")
        run_state["andon"] = andon
        run_state["steps"] = steps[-20:]
        self.sop.save_run_state(room_id, run_state)

        assistant_msg = self.store.add_message(
            room_id,
            "assistant",
            reply_text,
            steps=steps,
            meta={"provider": provider, "error": error_text, "cancelled": cancel_ev.is_set()},
        )
        self.broadcast(
            "turn_done",
            {
                "room_id": room_id,
                "message": assistant_msg,
                "andon": andon,
            },
        )
