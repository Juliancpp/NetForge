"""Immutable in-memory representation of fields actually carried by an NFP frame."""

from __future__ import annotations

from dataclasses import dataclass

from .addressing import validate_destination_mac, validate_source_mac
from .constants import (
    MAX_PAYLOAD_SIZE,
    MAX_SEQUENCE_NUMBER,
    MAX_VLAN_ID,
    MIN_VLAN_ID,
    VERSION,
    FrameType,
)
from .exceptions import FrameValidationError


@dataclass(frozen=True, slots=True)
class NFPFrame:
    """An NFP wire frame, excluding transport/session metadata.

    Session identity belongs to the established WebSocket/control-plane context and is
    deliberately absent from the fixed 24-byte NFP header.
    """

    destination_mac: bytes
    source_mac: bytes
    vlan_id: int
    sequence_number: int
    payload: bytes
    frame_type: FrameType = FrameType.DATA
    version: int = VERSION

    def __post_init__(self) -> None:
        try:
            frame_type = FrameType(self.frame_type)
        except (TypeError, ValueError) as exc:
            raise FrameValidationError(f"unknown frame type: {self.frame_type!r}") from exc
        object.__setattr__(self, "frame_type", frame_type)
        if (
            not isinstance(self.version, int)
            or isinstance(self.version, bool)
            or self.version != VERSION
        ):
            raise FrameValidationError(f"unsupported NFP version: {self.version!r}")
        validate_destination_mac(self.destination_mac)
        validate_source_mac(self.source_mac)
        if (
            not isinstance(self.vlan_id, int)
            or isinstance(self.vlan_id, bool)
            or not MIN_VLAN_ID <= self.vlan_id <= MAX_VLAN_ID
        ):
            raise FrameValidationError(f"VLAN ID must be between {MIN_VLAN_ID} and {MAX_VLAN_ID}")
        if (
            not isinstance(self.sequence_number, int)
            or isinstance(self.sequence_number, bool)
            or not 0 <= self.sequence_number <= MAX_SEQUENCE_NUMBER
        ):
            raise FrameValidationError("sequence number must be an unsigned 32-bit integer")
        if not isinstance(self.payload, bytes):
            raise FrameValidationError("payload must be bytes")
        if len(self.payload) > MAX_PAYLOAD_SIZE:
            raise FrameValidationError(f"payload exceeds {MAX_PAYLOAD_SIZE} bytes")

    @property
    def payload_length(self) -> int:
        """The transmitted payload length derived from bytes, never supplied separately."""
        return len(self.payload)
