"""Pure ACK payload and frame helpers; these do not run ARQ timers."""

from __future__ import annotations

import struct
from dataclasses import dataclass
from uuid import UUID

from .constants import ACK_PAYLOAD_FORMAT, ACK_PAYLOAD_SIZE, FrameType
from .exceptions import ACKValidationError
from .frame import NFPFrame


@dataclass(frozen=True, slots=True)
class AckPayload:
    """The 24-byte payload carried by an NFP ACK frame."""

    session_id: UUID
    acknowledged_sequence_number: int
    acknowledged_frame_type: FrameType

    def __post_init__(self) -> None:
        if not isinstance(self.session_id, UUID):
            raise ACKValidationError("ACK session ID must be a UUID")
        if (
            not isinstance(self.acknowledged_sequence_number, int)
            or isinstance(self.acknowledged_sequence_number, bool)
            or not 0 <= self.acknowledged_sequence_number <= 0xFFFFFFFF
        ):
            raise ACKValidationError("ACK sequence number must be unsigned 32-bit")
        try:
            frame_type = FrameType(self.acknowledged_frame_type)
        except (TypeError, ValueError) as exc:
            raise ACKValidationError("ACK contains an unknown acknowledged frame type") from exc
        if frame_type is FrameType.ACK:
            raise ACKValidationError("ACK frames must not acknowledge ACK frames")
        object.__setattr__(self, "acknowledged_frame_type", frame_type)


def encode_ack_payload(ack: AckPayload) -> bytes:
    """Encode an ACK payload with its three reserved bytes set to zero."""
    if not isinstance(ack, AckPayload):
        raise TypeError("encode_ack_payload expects AckPayload")
    return struct.pack(
        ACK_PAYLOAD_FORMAT,
        ack.session_id.bytes,
        ack.acknowledged_sequence_number,
        int(ack.acknowledged_frame_type),
        b"\x00\x00\x00",
    )


def decode_ack_payload(raw: bytes) -> AckPayload:
    """Decode exactly 24 bytes and reject non-zero reserved fields."""
    if not isinstance(raw, bytes) or len(raw) != ACK_PAYLOAD_SIZE:
        raise ACKValidationError(f"ACK payload must be exactly {ACK_PAYLOAD_SIZE} bytes")
    session_bytes, sequence, frame_type_value, reserved = struct.unpack(ACK_PAYLOAD_FORMAT, raw)
    if reserved != b"\x00\x00\x00":
        raise ACKValidationError("ACK reserved bytes must be zero")
    try:
        frame_type = FrameType(frame_type_value)
    except (TypeError, ValueError) as exc:
        raise ACKValidationError("ACK contains an unknown acknowledged frame type") from exc
    return AckPayload(UUID(bytes=session_bytes), sequence, frame_type)


def build_ack_frame(received: NFPFrame, session_id: UUID) -> NFPFrame:
    """Build an ACK frame for a received reliable frame.

    The caller obtains ``session_id`` from the authenticated control-plane session;
    it cannot be inferred from the 24-byte NFP header. The ACK header sequence repeats
    the confirmed sequence for traceability, while the ACK payload remains authoritative.
    """
    if received.frame_type is FrameType.ACK:
        raise ACKValidationError("ACK frames must not generate ACK frames")
    payload = encode_ack_payload(
        AckPayload(session_id, received.sequence_number, received.frame_type)
    )
    return NFPFrame(
        destination_mac=received.source_mac,
        source_mac=received.destination_mac,
        vlan_id=received.vlan_id,
        sequence_number=received.sequence_number,
        payload=payload,
        frame_type=FrameType.ACK,
    )


def validate_ack_frame(
    ack_frame: NFPFrame, original_frame: NFPFrame, session_id: UUID
) -> AckPayload:
    """Validate an ACK using the pending transmission and its external session context."""
    if ack_frame.frame_type is not FrameType.ACK:
        raise ACKValidationError("frame is not an ACK")
    if original_frame.frame_type is FrameType.ACK:
        raise ACKValidationError("an ACK cannot be a pending acknowledged frame")
    if ack_frame.source_mac != original_frame.destination_mac:
        raise ACKValidationError("ACK source MAC does not match original destination")
    if ack_frame.destination_mac != original_frame.source_mac:
        raise ACKValidationError("ACK destination MAC does not match original source")
    if ack_frame.vlan_id != original_frame.vlan_id:
        raise ACKValidationError("ACK VLAN does not match original frame")
    if ack_frame.sequence_number != original_frame.sequence_number:
        raise ACKValidationError("ACK header sequence does not match original frame")
    payload = decode_ack_payload(ack_frame.payload)
    if payload.session_id != session_id:
        raise ACKValidationError("ACK session ID does not match pending session")
    if payload.acknowledged_sequence_number != original_frame.sequence_number:
        raise ACKValidationError("ACK payload sequence does not match original frame")
    if payload.acknowledged_frame_type is not original_frame.frame_type:
        raise ACKValidationError("ACK type does not match original frame type")
    return payload
