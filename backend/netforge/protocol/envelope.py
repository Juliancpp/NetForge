"""Server-to-Agent forwarding envelope; it never changes the inner NFP frame."""

from __future__ import annotations

import struct
from dataclasses import dataclass
from uuid import UUID

from .constants import MAX_FRAME_SIZE, MIN_FRAME_SIZE, VERSION
from .exceptions import EnvelopeError

ENVELOPE_MAGIC = b"NE"
ENVELOPE_HEADER_FORMAT = "!2sB16s"
ENVELOPE_HEADER_SIZE = struct.calcsize(ENVELOPE_HEADER_FORMAT)
MIN_ENVELOPE_SIZE = ENVELOPE_HEADER_SIZE + MIN_FRAME_SIZE
MAX_ENVELOPE_SIZE = ENVELOPE_HEADER_SIZE + MAX_FRAME_SIZE


@dataclass(frozen=True, slots=True)
class ForwardingEnvelope:
    """Immutable origin-session context plus the exact serialized NFP bytes."""

    origin_session_id: UUID
    frame_bytes: bytes
    version: int = VERSION

    def __post_init__(self) -> None:
        if self.version != VERSION:
            raise EnvelopeError(f"unsupported envelope version {self.version}")
        if not isinstance(self.frame_bytes, bytes):
            raise EnvelopeError("envelope frame_bytes must be bytes")
        if not MIN_FRAME_SIZE <= len(self.frame_bytes) <= MAX_FRAME_SIZE:
            raise EnvelopeError("inner NFP frame length is outside protocol bounds")


def encode_envelope(envelope: ForwardingEnvelope) -> bytes:
    """Serialize origin context and untouched NFP bytes in network byte order."""
    return (
        struct.pack(
            ENVELOPE_HEADER_FORMAT,
            ENVELOPE_MAGIC,
            envelope.version,
            envelope.origin_session_id.bytes,
        )
        + envelope.frame_bytes
    )


def decode_envelope(raw: bytes) -> ForwardingEnvelope:
    """Validate envelope bounds/magic/version without decoding its NFP payload."""
    if not isinstance(raw, bytes):
        raise EnvelopeError("forwarding envelope must be bytes")
    if not MIN_ENVELOPE_SIZE <= len(raw) <= MAX_ENVELOPE_SIZE:
        raise EnvelopeError("forwarding envelope length is outside protocol bounds")
    magic, version, session_bytes = struct.unpack(
        ENVELOPE_HEADER_FORMAT, raw[:ENVELOPE_HEADER_SIZE]
    )
    if magic != ENVELOPE_MAGIC:
        raise EnvelopeError("invalid forwarding envelope magic")
    if version != VERSION:
        raise EnvelopeError(f"unsupported envelope version {version}")
    return ForwardingEnvelope(UUID(bytes=session_bytes), raw[ENVELOPE_HEADER_SIZE:], version)
