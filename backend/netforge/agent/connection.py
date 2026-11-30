"""Transport creation isolated from Agent Engine policy."""

from __future__ import annotations

from websockets.asyncio.client import ClientConnection, connect


async def open_connection(server_url: str, timeout_s: float) -> ClientConnection:
    return await connect(server_url, open_timeout=timeout_s)
