"""Deterministic binary NFP encoding and defensive decoding."""

from __future__ import annotations

import struct

from .constants import (
    CRC_SIZE,
    HEADER_FORMAT,
    HEADER_SIZE,
    MAGIC,
    MAX_FRAME_SIZE,
    MAX_PAYLOAD_SIZE,
    MIN_FRAME_SIZE,
    VERSION,
    FrameType,
)
from .crc import crc32, pack_crc32, unpack_crc32
from .exceptions import CRCMismatchError, FrameFormatError
from .frame import NFPFrame


def encode_frame(frame: NFPFrame) -> bytes:
    """Serialize a validated frame as header, payload, then big-endian CRC32."""
    if not isinstance(frame, NFPFrame):
        raise TypeError("encode_frame expects NFPFrame")
    header = struct.pack(
        HEADER_FORMAT,
        MAGIC,
        frame.version,
        int(frame.frame_type),
        frame.destination_mac,
        frame.source_mac,
        frame.vlan_id,
        frame.sequence_number,
        frame.payload_length,
    )
    assert len(header) == HEADER_SIZE
    protected = header + frame.payload
    return protected + pack_crc32(crc32(protected))


def decode_frame(raw: bytes) -> NFPFrame:
    """Parse exactly one complete NFP frame from untrusted binary WebSocket bytes.

    Structural bounds, magic/version/type and announced length are checked before CRC.
    Semantic address/VLAN checks happen while constructing ``NFPFrame``. No ACK is
    created here: decoding and ARQ policy are deliberately separate.
    """
    if not isinstance(raw, bytes):
        raise FrameFormatError("NFP frame must be bytes")
    if len(raw) < MIN_FRAME_SIZE:
        raise FrameFormatError(f"frame is shorter than {MIN_FRAME_SIZE} bytes")
    if len(raw) > MAX_FRAME_SIZE:
        raise FrameFormatError(f"frame exceeds {MAX_FRAME_SIZE} bytes")

    magic, version, frame_type_value, destination, source, vlan_id, sequence, payload_length = (
        struct.unpack(HEADER_FORMAT, raw[:HEADER_SIZE])
    )
    if magic != MAGIC:
        raise FrameFormatError("invalid NFP magic")
    if version != VERSION:
        raise FrameFormatError(f"unsupported NFP version: {version}")
    try:
        frame_type = FrameType(frame_type_value)
    except ValueError as exc:
        raise FrameFormatError(f"unknown NFP frame type: {frame_type_value}") from exc
    if payload_length > MAX_PAYLOAD_SIZE:
        raise FrameFormatError(f"payload length exceeds {MAX_PAYLOAD_SIZE} bytes")
    expected_length = HEADER_SIZE + payload_length + CRC_SIZE
    if len(raw) != expected_length:
        raise FrameFormatError(
            f"announced payload length requires {expected_length} bytes, received {len(raw)}"
        )

    protected = raw[:-CRC_SIZE]
    expected_crc = unpack_crc32(raw[-CRC_SIZE:])
    actual_crc = crc32(protected)
    if actual_crc != expected_crc:
        raise CRCMismatchError(
            f"CRC mismatch: expected 0x{expected_crc:08X}, got 0x{actual_crc:08X}"
        )
    return NFPFrame(
        destination_mac=destination,
        source_mac=source,
        vlan_id=vlan_id,
        sequence_number=sequence,
        payload=raw[HEADER_SIZE:-CRC_SIZE],
        frame_type=frame_type,
        version=version,
    )
