"""CRC32 helpers for NFP frame-integrity checks."""

from __future__ import annotations

import struct
import zlib

from .exceptions import FrameFormatError


def crc32(data: bytes) -> int:
    """Return unsigned IEEE CRC32 compatible with ``zlib.crc32``.

    CRC detects many accidental changes to protected header/payload bytes. It is not
    cryptographic authentication: an attacker can recompute it. If a fault corrupts a
    serialized frame after this calculation, the unchanged transmitted CRC can detect it.
    """
    if not isinstance(data, bytes):
        raise TypeError("CRC32 input must be bytes")
    return zlib.crc32(data) & 0xFFFFFFFF


def pack_crc32(value: int) -> bytes:
    if not 0 <= value <= 0xFFFFFFFF:
        raise ValueError("CRC32 must be an unsigned 32-bit integer")
    return struct.pack("!I", value)


def unpack_crc32(raw: bytes) -> int:
    if not isinstance(raw, bytes) or len(raw) != 4:
        raise FrameFormatError("CRC field must contain exactly four bytes")
    return struct.unpack("!I", raw)[0]
