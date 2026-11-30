"""Typed switching decisions, separated from WebSocket delivery."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

from netforge.protocol import mac_to_text


class ForwardAction(StrEnum):
    FORWARD = "forward"
    FLOOD = "flood"
    DROP = "drop"
    FILTER = "filter"


@dataclass(frozen=True, slots=True)
class ForwardingDecision:
    action: ForwardAction
    reason: str
    ingress_port: UUID
    egress_ports: tuple[UUID, ...]
    vlan_id: int
    source_mac: bytes
    destination_mac: bytes
    sequence_number: int

    def public(self) -> dict[str, object]:
        return {
            "action": self.action,
            "reason": self.reason,
            "ingress_port": str(self.ingress_port),
            "egress_ports": [str(port) for port in self.egress_ports],
            "vlan_id": self.vlan_id,
            "source_mac": mac_to_text(self.source_mac),
            "destination_mac": mac_to_text(self.destination_mac),
            "sequence_number": self.sequence_number,
        }
