"""Persistent logical Agent identity; no physical interface is inspected."""

from __future__ import annotations

import json
import socket
from dataclasses import asdict, dataclass
from pathlib import Path

from netforge.protocol import generate_virtual_mac, mac_to_bytes, mac_to_text
from netforge.protocol.addressing import validate_source_mac


@dataclass(frozen=True, slots=True)
class AgentIdentity:
    node_id: str
    hostname: str
    virtual_mac: str

    def __post_init__(self) -> None:
        if not self.node_id or len(self.node_id) > 64:
            raise ValueError("node_id must contain 1 to 64 characters")
        if not self.hostname or len(self.hostname) > 255:
            raise ValueError("hostname must contain 1 to 255 characters")
        validate_source_mac(mac_to_bytes(self.virtual_mac))

    @classmethod
    def create(cls, node_id: str, virtual_mac: str | None = None) -> AgentIdentity:
        mac = virtual_mac or mac_to_text(generate_virtual_mac())
        return cls(
            node_id=node_id,
            hostname=socket.gethostname(),
            virtual_mac=mac_to_text(mac_to_bytes(mac)),
        )


def load_or_create_identity(
    data_dir: Path, node_id: str, virtual_mac: str | None = None
) -> AgentIdentity:
    """Reuse saved identity, rejecting an accidental request for another Node ID."""
    data_dir.mkdir(parents=True, exist_ok=True)
    path = data_dir / "identity.json"
    if path.exists():
        identity = AgentIdentity(**json.loads(path.read_text(encoding="utf-8")))
        if identity.node_id != node_id:
            raise ValueError("data directory belongs to a different node_id")
        if virtual_mac is not None and identity.virtual_mac != mac_to_text(
            mac_to_bytes(virtual_mac)
        ):
            raise ValueError("data directory belongs to a different virtual MAC")
        return identity
    identity = AgentIdentity.create(node_id, virtual_mac)
    path.write_text(json.dumps(asdict(identity), sort_keys=True) + "\n", encoding="utf-8")
    return identity
