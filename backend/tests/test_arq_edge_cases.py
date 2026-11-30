from uuid import uuid4

import pytest
from netforge.agent import AgentConfig, AgentEngine
from netforge.agent.models import AgentSession
from netforge.agent.reliability import ArqState, new_pending
from netforge.protocol import FrameType, NFPFrame, build_ack_frame, encode_frame, mac_to_bytes

MAC_A = "02:00:00:00:00:01"
MAC_B = "02:00:00:00:00:02"


def pair():
    frame = NFPFrame(
        destination_mac=mac_to_bytes(MAC_B),
        source_mac=mac_to_bytes(MAC_A),
        vlan_id=10,
        sequence_number=4,
        payload=b"edge",
        frame_type=FrameType.DATA,
    )
    return frame, uuid4()


@pytest.mark.asyncio
async def test_invalid_ack_rejected_without_completing_pending(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    frame, session = pair()
    engine._pending = new_pending(session, frame, encode_frame(frame))
    invalid = build_ack_frame(frame, uuid4())
    await engine._accept_ack(invalid)
    assert engine._pending is not None
    assert engine.metrics.counters["rejected_acks"] == 1


@pytest.mark.asyncio
async def test_duplicate_ack_does_not_change_terminal_state_or_rtt(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    frame, session = pair()
    engine._pending = new_pending(session, frame, encode_frame(frame))
    ack = build_ack_frame(frame, session)
    await engine._accept_ack(ack)
    samples = engine.metrics.public()["rtt_sample_count"]
    await engine._accept_ack(ack)
    assert engine._pending is None
    assert engine.metrics.public()["rtt_sample_count"] == samples
    assert engine.metrics.counters["delivered_transmissions"] == 1


@pytest.mark.asyncio
async def test_duplicate_data_increments_metric_and_replies_without_delivery(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    session = uuid4()
    frame, _ = pair()
    frame = frame.__class__(
        destination_mac=mac_to_bytes(MAC_A),
        source_mac=frame.source_mac,
        vlan_id=frame.vlan_id,
        sequence_number=frame.sequence_number,
        payload=frame.payload,
        frame_type=frame.frame_type,
    )
    await engine.state.establish(AgentSession(session, 10, 5), "ws://test/ws")
    engine._websocket = _AckSocket()
    from netforge.protocol import ForwardingEnvelope, encode_envelope

    raw = encode_envelope(ForwardingEnvelope(session, encode_frame(frame)))
    await engine._receive_frame(raw)
    await engine._receive_frame(raw)
    assert engine.metrics.counters["duplicate_frames"] == 1
    assert engine.metrics.counters["received_application_messages"] == 1


class _AckSocket:
    def __init__(self) -> None:
        self.sent: list[bytes] = []

    async def send(self, payload: bytes) -> None:
        self.sent.append(payload)


@pytest.mark.asyncio
async def test_old_session_ack_cannot_confirm_new_pending(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    frame, old_session = pair()
    new_session = uuid4()
    engine._pending = new_pending(new_session, frame, encode_frame(frame))
    await engine._accept_ack(build_ack_frame(frame, old_session))
    assert engine._pending is not None
    assert engine._pending.state is ArqState.WAITING_ACK


@pytest.mark.asyncio
async def test_late_ack_after_failed_does_not_confirm_new_pending(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    frame, session = pair()
    old = new_pending(session, frame, encode_frame(frame))
    old.state = ArqState.FAILED
    engine._pending = None
    await engine._accept_ack(build_ack_frame(frame, session))
    assert engine._pending is None
    assert engine.metrics.counters["delivered_transmissions"] == 0
