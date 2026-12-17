"""Lightweight frame ring-buffer recorder for visual replay in the right studio pane."""
from __future__ import annotations

from collections import deque
import time
from typing import Any


class FrameRingRecorder:
    """Keeps recent simulation action frames in memory for instant timeline playback & scrubbing."""

    def __init__(self, max_frames: int = 240) -> None:
        self._frames: deque[dict[str, Any]] = deque(maxlen=max_frames)
        self._seq = 0

    def record(
        self,
        png_bytes: bytes,
        *,
        sim_time_s: float,
        observation_id: str,
        camera: str = "overview",
        action_label: str = "",
    ) -> int:
        self._seq += 1
        self._frames.append({
            "id": self._seq,
            "ts": round(time.time(), 3),
            "sim_time_s": round(sim_time_s, 3),
            "observation_id": observation_id,
            "camera": camera,
            "action_label": action_label,
            "png": png_bytes,
        })
        return self._seq

    def clear(self) -> None:
        self._frames.clear()

    def list_meta(self) -> list[dict[str, Any]]:
        return [
            {
                "id": f["id"],
                "ts": f["ts"],
                "sim_time_s": f["sim_time_s"],
                "observation_id": f["observation_id"],
                "camera": f["camera"],
                "action_label": f.get("action_label", ""),
            }
            for f in self._frames
        ]

    def get_frame_png(self, frame_id: int) -> bytes | None:
        for f in self._frames:
            if f["id"] == frame_id:
                return f["png"]
        return None
