import asyncio

import pytest
from fastapi.testclient import TestClient

from robotic_classroom.conference.aiortc_backend import AiortcConferenceBackend
from robotic_classroom.conference.models import SessionDescription
from robotic_classroom.core.config import ConferenceConfig
from robotic_classroom.web.app import app


def test_participant_display_and_frames_require_conference_access(monkeypatch):
    with TestClient(app) as client:
        monkeypatch.setattr(app.state.settings.conference, "auth_required", True)
        monkeypatch.setattr(app.state.settings.conference, "access_token", "synthetic-media-token-123456")
        monkeypatch.setattr(app.state.conference, "participant_frames", lambda: {"test-peer": b"jpeg"})
        assert client.get("/participants").status_code == 200
        assert client.get("/api/conference/participants").status_code == 401
        assert client.get("/api/conference/participants/test-peer/frame").status_code == 401
        headers = {"Authorization": "Bearer synthetic-media-token-123456"}
        listed = client.get("/api/conference/participants", headers=headers)
        assert listed.json() == {"participants": [{"session_id": "test-peer"}]}
        frame = client.get("/api/conference/participants/test-peer/frame", headers=headers)
        assert frame.content == b"jpeg"
        assert frame.headers["content-type"] == "image/jpeg"
        assert frame.headers["cache-control"] == "no-store"
        assert client.get("/api/conference/participants/missing/frame", headers=headers).status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("share_after_connect", [False, True])
async def test_real_remote_video_is_available_and_removed_on_disconnect(share_after_connect):
    rtc = pytest.importorskip("aiortc")
    pytest.importorskip("cv2")
    backend = AiortcConferenceBackend(
        ConferenceConfig(publish_video=False, publish_audio=False, ice_servers=[]),
        None, frame_rate=10,
    )
    peer = rtc.RTCPeerConnection(rtc.RTCConfiguration(iceServers=[]))
    source = rtc.VideoStreamTrack()
    sender = peer.addTransceiver("video", direction="sendrecv").sender
    if not share_after_connect:
        sender.replaceTrack(source)
    try:
        await backend.start()
        await peer.setLocalDescription(await peer.createOffer())
        answer = await backend.create_answer(SessionDescription(
            type=peer.localDescription.type, sdp=peer.localDescription.sdp,
        ))
        await peer.setRemoteDescription(rtc.RTCSessionDescription(
            type=answer.description.type, sdp=answer.description.sdp,
        ))
        if share_after_connect:
            async with asyncio.timeout(10):
                while peer.connectionState != "connected":
                    await asyncio.sleep(0.05)
            assert backend.participant_frames() == {}
            sender.replaceTrack(source)
        async with asyncio.timeout(10):
            while not backend.participant_frames():
                await asyncio.sleep(0.05)
        frame = backend.participant_frames()[answer.session_id]
        assert frame.startswith(b"\xff\xd8")
        import cv2
        import numpy as np

        image = cv2.imdecode(np.frombuffer(frame, dtype=np.uint8), cv2.IMREAD_COLOR)
        assert image is not None
        assert max(image.shape[:2]) <= 640
        await backend.close_session(answer.session_id)
        assert backend.participant_frames() == {}
    finally:
        source.stop()
        await peer.close()
        await backend.stop()
