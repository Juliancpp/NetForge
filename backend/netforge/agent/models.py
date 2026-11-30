"""Presentation-safe Agent state and frame-inspector models."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

from netforge.protocol import FrameType


class ConnectionState(StrEnum):
    DISCONNECTED = "disconnected"
    CONNECTING = "connecting"
    REGISTERING = "registering"
    ONLINE = "online"
    RECONNECTING = "reconnecting"
    ERROR = "error"


class FrameDirection(StrEnum):
    SENT = "sent"
    RECEIVED = "received"


class TransmissionStatus(StrEnum):
    CREATED = "created"
    SENT_TO_SERVER = "sent_to_server"
    RECEIVED = "received"
    FAILED = "failed"


@dataclass(frozen=True, slots=True)
class FrameRecord:
    source_mac: str
    destination_mac: str
    vlan_id: int
    sequence_number: int
    frame_type: FrameType
    payload_length: int
    crc32: str
    monotonic_time: float
    direction: FrameDirection
    status: TransmissionStatus
    hexadecimal: str
    origin_session_id: UUID | None = None
    acknowledged_frame_type: FrameType | None = None

    def public(self) -> dict[str, object]:
        return {
            "source_mac": self.source_mac,
            "destination_mac": self.destination_mac,
            "vlan_id": self.vlan_id,
            "sequence_number": self.sequence_number,
            "frame_type": self.frame_type.name,
            "payload_length": self.payload_length,
            "crc32": self.crc32,
            "monotonic_time": self.monotonic_time,
            "direction": self.direction,
            "status": self.status,
            "hexadecimal": self.hexadecimal,
            "origin_session_id": (str(self.origin_session_id) if self.origin_session_id else None),
            "acknowledged_frame_type": (
                self.acknowledged_frame_type.name
                if self.acknowledged_frame_type is not None
                else None
            ),
        }


@dataclass(frozen=True, slots=True)
class AgentEvent:
    sequence: int
    category: str
    message: str
    monotonic_time: float
    details: dict[str, object]

    def public(self) -> dict[str, object]:
        return {
            "sequence": self.sequence,
            "category": self.category,
            "message": self.message,
            "monotonic_time": self.monotonic_time,
            "details": self.details,
        }


@dataclass(frozen=True, slots=True)
class AgentSession:
    session_id: UUID
    vlan_id: int
    heartbeat_interval_s: float


@dataclass(frozen=True, slots=True)
class ReceivedMessage:
    source_mac: str
    destination_mac: str
    source_session_id: UUID | None
    sequence_number: int
    vlan_id: int
    monotonic_time: float
    payload: bytes
    payload_text: str | None
    frame_type: FrameType

    def public(self) -> dict[str, object]:
        return {
            "source_mac": self.source_mac,
            "destination_mac": self.destination_mac,
            "source_session_id": str(self.source_session_id) if self.source_session_id else None,
            "sequence_number": self.sequence_number,
            "vlan_id": self.vlan_id,
            "monotonic_time": self.monotonic_time,
            "payload_length": len(self.payload),
            "payload_text": self.payload_text,
            "frame_type": self.frame_type.name,
        }
