"""Concurrency-safe registration and liveness state for logical NetForge nodes."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from time import monotonic
from uuid import UUID, uuid4

from netforge.protocol.addressing import mac_to_bytes
from netforge.protocol.control import Hello

from .models import NodeStatus, RegisteredNode


class RegistryError(Exception):
    """Base registration error suitable for a structured control-plane response."""


class DuplicateIdentityError(RegistryError):
    """A live node already owns the requested Node ID or virtual MAC."""


class UnknownSessionError(RegistryError):
    """The control or binary message does not belong to an active session."""


class NodeRegistry:
    def __init__(self, default_vlan_id: int) -> None:
        self._default_vlan_id = default_vlan_id
        self._nodes_by_session: dict[UUID, RegisteredNode] = {}
        self._session_by_node_id: dict[str, UUID] = {}
        self._session_by_mac: dict[bytes, UUID] = {}
        self._lock = asyncio.Lock()

    async def register(
        self, hello: Hello, remote_ip: str | None, *, max_sessions: int | None = None
    ) -> RegisteredNode:
        mac = mac_to_bytes(hello.virtual_mac)
        async with self._lock:
            online_count = sum(
                node.status is NodeStatus.ONLINE for node in self._nodes_by_session.values()
            )
            if max_sessions is not None and online_count >= max_sessions:
                raise RegistryError("maximum concurrent session limit reached")
            if hello.node_id in self._session_by_node_id or mac in self._session_by_mac:
                raise DuplicateIdentityError("node ID or virtual MAC is already online")
            now = monotonic()
            node = RegisteredNode(
                session_id=uuid4(),
                node_id=hello.node_id,
                virtual_mac=mac,
                vlan_id=self._default_vlan_id,
                remote_ip=remote_ip,
                status=NodeStatus.ONLINE,
                connected_monotonic=now,
                last_heartbeat_monotonic=now,
                client_type=hello.client_type or "unknown",
            )
            self._nodes_by_session[node.session_id] = node
            self._session_by_node_id[node.node_id] = node.session_id
            self._session_by_mac[node.virtual_mac] = node.session_id
            return node

    async def get(self, session_id: UUID) -> RegisteredNode:
        async with self._lock:
            node = self._nodes_by_session.get(session_id)
            if node is None or node.status is not NodeStatus.ONLINE:
                raise UnknownSessionError("session is not online")
            return node

    async def heartbeat(self, session_id: UUID, node_id: str) -> RegisteredNode:
        async with self._lock:
            node = self._nodes_by_session.get(session_id)
            if node is None or node.status is not NodeStatus.ONLINE or node.node_id != node_id:
                raise UnknownSessionError("heartbeat does not match an online session")
            refreshed = replace(node, last_heartbeat_monotonic=monotonic())
            self._nodes_by_session[session_id] = refreshed
            return refreshed

    async def disconnect(self, session_id: UUID) -> RegisteredNode | None:
        async with self._lock:
            node = self._nodes_by_session.get(session_id)
            if node is None or node.status is NodeStatus.OFFLINE:
                return None
            offline = replace(node, status=NodeStatus.OFFLINE)
            self._nodes_by_session[session_id] = offline
            self._session_by_node_id.pop(node.node_id, None)
            self._session_by_mac.pop(node.virtual_mac, None)
            return offline

    async def expire(self, offline_timeout_s: int) -> list[RegisteredNode]:
        threshold = monotonic() - offline_timeout_s
        async with self._lock:
            expired: list[RegisteredNode] = []
            for session_id, node in list(self._nodes_by_session.items()):
                if node.status is NodeStatus.ONLINE and node.last_heartbeat_monotonic < threshold:
                    offline = replace(node, status=NodeStatus.OFFLINE)
                    self._nodes_by_session[session_id] = offline
                    self._session_by_node_id.pop(node.node_id, None)
                    self._session_by_mac.pop(node.virtual_mac, None)
                    expired.append(offline)
            return expired

    async def nodes(self, *, include_offline: bool = False) -> list[RegisteredNode]:
        async with self._lock:
            values = list(self._nodes_by_session.values())
            if include_offline:
                return values
            return [node for node in values if node.status is NodeStatus.ONLINE]

    async def by_mac(self, mac: bytes) -> RegisteredNode | None:
        """Lookup is only for policy (for example VLAN isolation), never MAC learning."""
        async with self._lock:
            session_id = self._session_by_mac.get(mac)
            return self._nodes_by_session.get(session_id) if session_id else None

    async def nodes_in_vlan(self, vlan_id: int) -> list[RegisteredNode]:
        async with self._lock:
            return [
                node
                for node in self._nodes_by_session.values()
                if node.status is NodeStatus.ONLINE and node.vlan_id == vlan_id
            ]

    async def assign_vlan(self, node_id: str, vlan_id: int) -> RegisteredNode:
        """Atomically change the registry membership for an already online node."""
        async with self._lock:
            session_id = self._session_by_node_id.get(node_id)
            node = self._nodes_by_session.get(session_id) if session_id else None
            if node is None or node.status is not NodeStatus.ONLINE:
                raise UnknownSessionError("node is not online")
            changed = replace(node, vlan_id=vlan_id)
            self._nodes_by_session[changed.session_id] = changed
            return changed
