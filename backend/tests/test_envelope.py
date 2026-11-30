from uuid import UUID

import pytest
from netforge.protocol import (
    EnvelopeError,
    ForwardingEnvelope,
    FrameType,
    NFPFrame,
    decode_envelope,
    encode_envelope,
    encode_frame,
    mac_to_bytes,
)


def raw_frame() -> bytes:
    return encode_frame(
        NFPFrame(
            destination_mac=mac_to_bytes("02:00:00:00:00:02"),
            source_mac=mac_to_bytes("02:00:00:00:00:01"),
            vlan_id=10,
            sequence_number=7,
            payload=b"envelope",
            frame_type=FrameType.DATA,
        )
    )


def test_forwarding_envelope_round_trip_preserves_nfp_bytes_and_crc() -> None:
    frame = raw_frame()
    session_id = UUID("12345678-1234-5678-1234-567812345678")
    encoded = encode_envelope(ForwardingEnvelope(session_id, frame))
    decoded = decode_envelope(encoded)
    assert decoded.origin_session_id == session_id
    assert decoded.frame_bytes == frame
    assert encoded[19:] == frame


@pytest.mark.parametrize(
    "raw",
    [b"", b"NE", b"XX" + b"\x01" + b"x" * 44, b"NE" + b"\x02" + b"x" * 44],
)
def test_invalid_or_truncated_envelope_is_rejected(raw: bytes) -> None:
    with pytest.raises(EnvelopeError):
        decode_envelope(raw)


def test_envelope_rejects_inner_frame_outside_nfp_bounds() -> None:
    with pytest.raises(EnvelopeError):
        ForwardingEnvelope(UUID(int=1), b"x" * 27)


def test_maximum_envelope_size_is_1547_bytes() -> None:
    frame = encode_frame(
        NFPFrame(
            destination_mac=mac_to_bytes("02:00:00:00:00:02"),
            source_mac=mac_to_bytes("02:00:00:00:00:01"),
            vlan_id=10,
            sequence_number=1,
            payload=b"x" * 1500,
            frame_type=FrameType.DATA,
        )
    )
    encoded = encode_envelope(ForwardingEnvelope(UUID(int=1), frame))
    assert len(encoded) == 1547
    assert decode_envelope(encoded).frame_bytes == frame
