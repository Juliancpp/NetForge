"""Server-domain models; transport objects do not leak into registry state."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID


class NodeStatus(StrEnum):
    CONNECTED = "connected"
    ONLINE = "online"
    OFFLINE = "offline"


@dataclass(frozen=True, slots=True)
class RegisteredNode:
    session_id: UUID
    node_id: str
    virtual_mac: bytes
    vlan_id: int
    remote_ip: str | None
    status: NodeStatus
    connected_monotonic: float
    last_heartbeat_monotonic: float
    client_type: str = "unknown"

    def public(self) -> dict[str, object]:
        from netforge.protocol.addressing import mac_to_text

        return {
            "session_id": str(self.session_id),
            "node_id": self.node_id,
            "virtual_mac": mac_to_text(self.virtual_mac),
            "vlan_id": self.vlan_id,
            "remote_ip": self.remote_ip,
            "status": self.status,
            "connected_monotonic": self.connected_monotonic,
            "last_heartbeat_monotonic": self.last_heartbeat_monotonic,
            "client_type": self.client_type,
        }


@dataclass(frozen=True, slots=True)
class ServerEvent:
    sequence: int
    category: str
    message: str
    monotonic_time: float
    session_id: UUID | None = None
    node_id: str | None = None
    details: dict[str, object] | None = None

    def public(self) -> dict[str, object]:
        return {
            "sequence": self.sequence,
            "category": self.category,
            "message": self.message,
            "monotonic_time": self.monotonic_time,
            "session_id": str(self.session_id) if self.session_id else None,
            "node_id": self.node_id,
            "details": self.details or {},
        }
