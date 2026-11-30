"""WebSocket connection ownership, kept separate from protocol/session validation."""

from __future__ import annotations

import asyncio
from uuid import UUID

from fastapi import WebSocket


class ConnectionManager:
    def __init__(self, write_timeout_s: float = 5.0) -> None:
        if write_timeout_s <= 0:
            raise ValueError("write_timeout_s must be positive")
        self.write_timeout_s = write_timeout_s
        self._connections: dict[UUID, WebSocket] = {}
        self._send_locks: dict[UUID, asyncio.Lock] = {}
        self._lock = asyncio.Lock()

    async def bind(self, session_id: UUID, websocket: WebSocket) -> None:
        async with self._lock:
            self._connections[session_id] = websocket
            self._send_locks[session_id] = asyncio.Lock()

    async def unbind(self, session_id: UUID) -> None:
        async with self._lock:
            self._connections.pop(session_id, None)
            self._send_locks.pop(session_id, None)

    async def connected_sessions(self) -> set[UUID]:
        async with self._lock:
            return set(self._connections)

    async def send_binary(self, session_id: UUID, payload: bytes) -> bool:
        """Serialize concurrent sends to one logical port; return false if it vanished."""
        async with self._lock:
            websocket = self._connections.get(session_id)
            send_lock = self._send_locks.get(session_id)
        if websocket is None or send_lock is None:
            return False
        async with send_lock:
            try:
                await asyncio.wait_for(websocket.send_bytes(payload), timeout=self.write_timeout_s)
            except (RuntimeError, TimeoutError):
                return False
        return True

    async def send_text(self, session_id: UUID, payload: str) -> bool:
        async with self._lock:
            websocket = self._connections.get(session_id)
            send_lock = self._send_locks.get(session_id)
        if websocket is None or send_lock is None:
            return False
        async with send_lock:
            try:
                await asyncio.wait_for(websocket.send_text(payload), timeout=self.write_timeout_s)
            except (RuntimeError, TimeoutError):
                return False
        return True
