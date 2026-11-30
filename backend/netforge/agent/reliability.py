"""One-pending-frame Stop-and-Wait ARQ state, independent from WebSocket I/O."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from time import monotonic
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from netforge.protocol import NFPFrame

if TYPE_CHECKING:
    from .transfers import Transfer


class ArqState(StrEnum):
    IDLE = "idle"
    WAITING_ACK = "waiting_ack"
    RETRANSMITTING = "retransmitting"
    DELIVERED = "delivered"
    FAILED = "failed"


@dataclass(slots=True)
class PendingFrame:
    transmission_id: UUID
    origin_session_id: UUID
    frame: NFPFrame
    raw: bytes
    first_sent_monotonic: float
    last_attempt_monotonic: float
    attempt_count: int = 1
    retry_count: int = 0
    state: ArqState = ArqState.WAITING_ACK
    completion_reason: str | None = None
    delivered_monotonic: float | None = None

    transfer: Transfer | None = None

    def public(self) -> dict[str, object]:
        try:
            payload_text = (
                self.frame.payload.decode("utf-8") if self.frame.frame_type.name == "DATA" else None
            )
        except UnicodeDecodeError:
            payload_text = None
        return {
            "transmission_id": str(self.transmission_id),
            "origin_session_id": str(self.origin_session_id),
            "sequence_number": self.frame.sequence_number,
            "frame_type": self.frame.frame_type.name,
            "source_mac": ":".join(f"{part:02X}" for part in self.frame.source_mac),
            "destination_mac": ":".join(f"{part:02X}" for part in self.frame.destination_mac),
            "vlan_id": self.frame.vlan_id,
            "payload_length": self.frame.payload_length,
            "payload_text": payload_text,
            "created_monotonic": self.first_sent_monotonic,
            "attempt_count": self.attempt_count,
            "retry_count": self.retry_count,
            "state": self.state,
            "completion_reason": self.completion_reason,
            "rtt_ms": (
                (self.delivered_monotonic - self.first_sent_monotonic) * 1000
                if self.delivered_monotonic is not None and self.retry_count == 0
                else None
            ),
            "delivery_duration_ms": (
                (self.delivered_monotonic - self.first_sent_monotonic) * 1000
                if self.delivered_monotonic is not None
                else None
            ),
        }


def new_pending(session_id: UUID, frame: NFPFrame, raw: bytes) -> PendingFrame:
    now = monotonic()
    return PendingFrame(uuid4(), session_id, frame, raw, now, now)
