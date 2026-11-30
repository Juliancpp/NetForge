"""Dynamic, VLAN-scoped logical MAC address table."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from time import monotonic
from uuid import UUID

from netforge.protocol import mac_to_text


@dataclass(frozen=True, slots=True)
class MacTableEntry:
    vlan_id: int
    mac: bytes
    node_id: str
    session_id: UUID
    port_id: UUID
    learned_monotonic: float
    last_seen_monotonic: float
    learned_utc: datetime
    last_seen_utc: datetime

    def public(self) -> dict[str, object]:
        return {
            "vlan_id": self.vlan_id,
            "mac": mac_to_text(self.mac),
            "node_id": self.node_id,
            "session_id": str(self.session_id),
            "port_id": str(self.port_id),
            "learned_monotonic": self.learned_monotonic,
            "last_seen_monotonic": self.last_seen_monotonic,
            "learned_utc": self.learned_utc.isoformat(),
            "last_seen_utc": self.last_seen_utc.isoformat(),
        }


class MacTable:
    """Separate from the Node Registry: HELLO never creates an entry here."""

    def __init__(self, clock: Callable[[], float] = monotonic) -> None:
        self._clock = clock
        self._entries: dict[tuple[int, bytes], MacTableEntry] = {}
        self._lock = asyncio.Lock()

    async def learn(
        self, vlan_id: int, mac: bytes, node_id: str, session_id: UUID, port_id: UUID
    ) -> tuple[MacTableEntry, bool]:
        now = self._clock()
        wall = datetime.now(UTC)
        key = (vlan_id, mac)
        async with self._lock:
            existing = self._entries.get(key)
            entry = MacTableEntry(
                vlan_id=vlan_id,
                mac=mac,
                node_id=node_id,
                session_id=session_id,
                port_id=port_id,
                learned_monotonic=existing.learned_monotonic if existing else now,
                last_seen_monotonic=now,
                learned_utc=existing.learned_utc if existing else wall,
                last_seen_utc=wall,
            )
            self._entries[key] = entry
            return entry, existing is None

    async def lookup(self, vlan_id: int, mac: bytes) -> MacTableEntry | None:
        async with self._lock:
            return self._entries.get((vlan_id, mac))

    async def remove(self, vlan_id: int, mac: bytes) -> MacTableEntry | None:
        async with self._lock:
            return self._entries.pop((vlan_id, mac), None)

    async def remove_by_session(self, session_id: UUID) -> list[MacTableEntry]:
        async with self._lock:
            removed = [entry for entry in self._entries.values() if entry.session_id == session_id]
            for entry in removed:
                self._entries.pop((entry.vlan_id, entry.mac), None)
            return removed

    async def remove_by_vlan(self, vlan_id: int) -> list[MacTableEntry]:
        async with self._lock:
            removed = [entry for entry in self._entries.values() if entry.vlan_id == vlan_id]
            for entry in removed:
                self._entries.pop((entry.vlan_id, entry.mac), None)
            return removed

    async def clear(self) -> list[MacTableEntry]:
        async with self._lock:
            removed = list(self._entries.values())
            self._entries.clear()
            return removed

    async def age_out(self, aging_seconds: float) -> list[MacTableEntry]:
        threshold = self._clock() - aging_seconds
        async with self._lock:
            entries = self._entries.values()
            removed = [entry for entry in entries if entry.last_seen_monotonic < threshold]
            for entry in removed:
                self._entries.pop((entry.vlan_id, entry.mac), None)
            return removed

    async def snapshot(self) -> list[MacTableEntry]:
        async with self._lock:
            return sorted(self._entries.values(), key=lambda entry: (entry.vlan_id, entry.mac))
