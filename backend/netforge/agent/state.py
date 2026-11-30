"""Concurrency-safe mutable state for one Agent Engine."""

from __future__ import annotations

import asyncio
from collections import deque
from time import monotonic

from .config import AgentConfig
from .identity import AgentIdentity
from .models import AgentSession, ConnectionState, FrameRecord, ReceivedMessage


class AgentState:
    def __init__(self, config: AgentConfig, identity: AgentIdentity) -> None:
        self.config = config
        self.identity = identity
        self.connection_state = ConnectionState.DISCONNECTED
        self.server_url = config.server_url
        self.session: AgentSession | None = None
        self.known_nodes: list[dict[str, object]] = []
        self.frames: deque[FrameRecord] = deque(maxlen=config.frame_history_size)
        self.received_messages: deque[ReceivedMessage] = deque(maxlen=config.frame_history_size)
        self.frames_sent = 0
        self.frames_received = 0
        self.crc_errors = 0
        self.next_sequence = 0
        self.last_error: str | None = None
        self._lock = asyncio.Lock()

    async def set_connection(self, state: ConnectionState, error: str | None = None) -> None:
        async with self._lock:
            self.connection_state = state
            self.last_error = error

    async def establish(self, session: AgentSession, server_url: str) -> None:
        async with self._lock:
            self.session = session
            self.server_url = server_url
            self.connection_state = ConnectionState.ONLINE
            self.last_error = None
            self.next_sequence = 0

    async def clear_session(self, state: ConnectionState = ConnectionState.DISCONNECTED) -> None:
        async with self._lock:
            self.session = None
            self.connection_state = state
            self.next_sequence = 0

    async def update_vlan(self, vlan_id: int) -> None:
        async with self._lock:
            if self.session is None:
                raise RuntimeError("cannot update VLAN without an active session")
            self.session = AgentSession(
                session_id=self.session.session_id,
                vlan_id=vlan_id,
                heartbeat_interval_s=self.session.heartbeat_interval_s,
            )

    async def allocate_sequence(self) -> int:
        async with self._lock:
            if self.session is None or self.connection_state is not ConnectionState.ONLINE:
                raise RuntimeError("agent is not online")
            if self.next_sequence > 0xFFFFFFFF:
                raise RuntimeError("sequence space exhausted for this session")
            sequence = self.next_sequence
            self.next_sequence += 1
            return sequence

    async def add_frame(self, record: FrameRecord) -> None:
        async with self._lock:
            self.frames.append(record)
            if record.direction.value == "sent":
                self.frames_sent += 1
            else:
                self.frames_received += 1

    async def add_crc_error(self) -> None:
        async with self._lock:
            self.crc_errors += 1

    async def add_received_message(self, message: ReceivedMessage) -> None:
        async with self._lock:
            self.received_messages.append(message)

    async def set_known_nodes(self, nodes: list[dict[str, object]]) -> None:
        async with self._lock:
            self.known_nodes = nodes

    async def snapshot(self) -> dict[str, object]:
        async with self._lock:
            return {
                "identity": {
                    "node_id": self.identity.node_id,
                    "hostname": self.identity.hostname,
                    "virtual_mac": self.identity.virtual_mac,
                },
                "session_id": str(self.session.session_id) if self.session else None,
                "vlan_id": self.session.vlan_id if self.session else None,
                "connection_state": self.connection_state,
                "server_url": self.server_url,
                "known_nodes": list(self.known_nodes),
                "frames_sent": self.frames_sent,
                "frames_received": self.frames_received,
                "crc_errors": self.crc_errors,
                "received_messages": [message.public() for message in self.received_messages],
                "rtt_ms": None,
                "throughput_mbps": None,
                "last_error": self.last_error,
                "updated_monotonic": monotonic(),
            }
