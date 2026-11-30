from uuid import UUID

import pytest
from netforge.protocol import (
    AckPayload,
    ACKValidationError,
    FrameType,
    NFPFrame,
    build_ack_frame,
    decode_ack_payload,
    encode_ack_payload,
    validate_ack_frame,
)

DESTINATION = bytes.fromhex("024e46000002")
SOURCE = bytes.fromhex("024e46000001")
SESSION = UUID("12345678-1234-5678-1234-567812345678")


def original_frame() -> NFPFrame:
    return NFPFrame(DESTINATION, SOURCE, 10, 99, b"payload", FrameType.FILE_CHUNK)


def test_ack_payload_is_exactly_24_bytes_with_expected_fields() -> None:
    payload = encode_ack_payload(AckPayload(SESSION, 99, FrameType.FILE_CHUNK))
    assert len(payload) == 24
    assert payload[:16] == SESSION.bytes
    assert payload[16:20] == b"\x00\x00\x00\x63"
    assert payload[20] == FrameType.FILE_CHUNK
    assert payload[21:] == b"\x00\x00\x00"
    assert decode_ack_payload(payload) == AckPayload(SESSION, 99, FrameType.FILE_CHUNK)


def test_valid_ack_frame_uses_external_session_context() -> None:
    original = original_frame()
    ack = build_ack_frame(original, SESSION)
    assert ack.frame_type is FrameType.ACK
    assert ack.source_mac == original.destination_mac
    assert ack.destination_mac == original.source_mac
    assert validate_ack_frame(ack, original, SESSION).session_id == SESSION


@pytest.mark.parametrize("change", ["source", "destination", "vlan", "sequence"])
def test_ack_header_context_mismatches_are_rejected(change: str) -> None:
    original = original_frame()
    ack = build_ack_frame(original, SESSION)
    fields = {
        "source_mac": ack.source_mac,
        "destination_mac": ack.destination_mac,
        "vlan_id": ack.vlan_id,
        "sequence_number": ack.sequence_number,
    }
    if change == "source":
        fields["source_mac"] = bytes.fromhex("024e46000003")
    elif change == "destination":
        fields["destination_mac"] = bytes.fromhex("024e46000003")
    elif change == "vlan":
        fields["vlan_id"] = 11
    else:
        fields["sequence_number"] = 100
    mismatched = NFPFrame(payload=ack.payload, frame_type=FrameType.ACK, **fields)  # type: ignore[arg-type]
    with pytest.raises(ACKValidationError):
        validate_ack_frame(mismatched, original, SESSION)


def test_ack_session_sequence_and_type_mismatches_are_rejected() -> None:
    original = original_frame()
    ack = build_ack_frame(original, SESSION)
    with pytest.raises(ACKValidationError):
        validate_ack_frame(ack, original, UUID(int=1))
    wrong_sequence = NFPFrame(
        ack.destination_mac,
        ack.source_mac,
        10,
        99,
        encode_ack_payload(AckPayload(SESSION, 100, FrameType.FILE_CHUNK)),
        FrameType.ACK,
    )
    with pytest.raises(ACKValidationError):
        validate_ack_frame(wrong_sequence, original, SESSION)
    wrong_type = NFPFrame(
        ack.destination_mac,
        ack.source_mac,
        10,
        99,
        encode_ack_payload(AckPayload(SESSION, 99, FrameType.DATA)),
        FrameType.ACK,
    )
    with pytest.raises(ACKValidationError):
        validate_ack_frame(wrong_type, original, SESSION)


@pytest.mark.parametrize(
    "payload", [b"", b"x" * 23, b"x" * 25, SESSION.bytes + b"\x00\x00\x00\x01\x01\x01\x00\x00"]
)
def test_malformed_ack_payload_is_rejected(payload: bytes) -> None:
    with pytest.raises(ACKValidationError):
        decode_ack_payload(payload)


def test_ack_does_not_generate_another_ack() -> None:
    with pytest.raises(ACKValidationError):
        build_ack_frame(build_ack_frame(original_frame(), SESSION), SESSION)
