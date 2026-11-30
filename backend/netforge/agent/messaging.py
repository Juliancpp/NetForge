"""NFP DATA construction and bounded local frame inspection."""

from __future__ import annotations

from time import monotonic
from uuid import UUID

from netforge.protocol import FrameType, NFPFrame, crc32, encode_frame, mac_to_bytes, mac_to_text

from .models import FrameDirection, FrameRecord, TransmissionStatus


def build_data_frame(
    *,
    source_mac: str,
    destination_mac: str,
    vlan_id: int,
    sequence_number: int,
    text: str,
    maximum_payload: int,
) -> tuple[NFPFrame, bytes]:
    if not isinstance(text, str):
        raise ValueError("message content must be text")
    payload = text.encode("utf-8")
    if len(payload) > maximum_payload:
        raise ValueError(f"UTF-8 message exceeds {maximum_payload} bytes")
    frame = NFPFrame(
        destination_mac=mac_to_bytes(destination_mac),
        source_mac=mac_to_bytes(source_mac),
        vlan_id=vlan_id,
        sequence_number=sequence_number,
        payload=payload,
        frame_type=FrameType.DATA,
    )
    return frame, encode_frame(frame)


def inspect_frame(
    raw: bytes,
    frame: NFPFrame,
    direction: FrameDirection,
    status: TransmissionStatus,
    *,
    origin_session_id: UUID | None = None,
    acknowledged_frame_type: FrameType | None = None,
) -> FrameRecord:
    """Keep metadata plus wire hex, not a second unbounded payload copy."""
    return FrameRecord(
        source_mac=mac_to_text(frame.source_mac),
        destination_mac=mac_to_text(frame.destination_mac),
        vlan_id=frame.vlan_id,
        sequence_number=frame.sequence_number,
        frame_type=frame.frame_type,
        payload_length=frame.payload_length,
        crc32=f"0x{crc32(raw[:-4]):08X}",
        monotonic_time=monotonic(),
        direction=direction,
        status=status,
        hexadecimal=raw.hex(),
        origin_session_id=origin_session_id,
        acknowledged_frame_type=acknowledged_frame_type,
    )
