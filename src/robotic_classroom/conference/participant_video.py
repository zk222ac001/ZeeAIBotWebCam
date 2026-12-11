"""Latest remote camera frame for the room display; no media is saved to disk."""
from __future__ import annotations

import asyncio
from time import monotonic
from typing import Any


class ParticipantVideo:
    def __init__(self) -> None:
        self.jpeg: bytes | None = None
        self.updated_at = 0.0
        self.last_error = ""

    @staticmethod
    def encode(frame: Any) -> bytes:
        import cv2

        image = frame.to_ndarray(format="bgr24")
        height, width = image.shape[:2]
        if max(height, width) > 640:
            scale = 640 / max(height, width)
            image = cv2.resize(image, (max(1, round(width * scale)), max(1, round(height * scale))))
        ok, encoded = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 75])
        if not ok:
            raise RuntimeError("Unable to encode participant camera frame")
        return encoded.tobytes()

    def latest(self) -> bytes | None:
        return self.jpeg if monotonic() - self.updated_at < 5 else None

    async def receive(self, track: Any) -> None:
        try:
            while True:
                frame = await track.recv()
                if monotonic() - self.updated_at >= 0.2:
                    self.jpeg = await asyncio.to_thread(self.encode, frame)
                    self.updated_at = monotonic()
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - isolate camera/transport errors per participant
            # A remote camera ending must not end the audio/conference session.
            self.last_error = str(exc)
        finally:
            self.jpeg = None
