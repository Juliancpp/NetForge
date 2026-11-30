"""Explicit lifespan-owned maintenance tasks."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI

from .state import ServerState


@asynccontextmanager
async def lifespan(app: FastAPI):
    state: ServerState = app.state.netforge
    stopped = asyncio.Event()
    await state.persistence.start()

    async def sweep_liveness() -> None:
        while not stopped.is_set():
            try:
                await asyncio.wait_for(
                    stopped.wait(), timeout=state.config.liveness_sweep_interval_s
                )
            except TimeoutError:
                expired = await state.registry.expire(state.config.offline_timeout_s)
                for node in expired:
                    state.persistence.session_closed(node.session_id, "heartbeat timeout")
                    await state.connections.unbind(node.session_id)
                    for entry in await state.mac_table.remove_by_session(node.session_id):
                        state.events.emit(
                            "MAC_REMOVED",
                            "session expired",
                            session_id=node.session_id,
                            node_id=entry.node_id,
                            details={"vlan_id": entry.vlan_id},
                        )
                    state.events.emit(
                        "NODE_OFFLINE",
                        "heartbeat timeout",
                        session_id=node.session_id,
                        node_id=node.node_id,
                    )

    async def sweep_mac_table() -> None:
        while not stopped.is_set():
            try:
                await asyncio.wait_for(stopped.wait(), timeout=state.config.mac_sweep_interval_s)
            except TimeoutError:
                for entry in await state.mac_table.age_out(state.config.mac_aging_seconds):
                    state.events.emit(
                        "MAC_AGED_OUT",
                        "dynamic MAC entry expired",
                        session_id=entry.session_id,
                        node_id=entry.node_id,
                        details={"vlan_id": entry.vlan_id},
                    )

    tasks = [
        asyncio.create_task(sweep_liveness(), name="netforge-liveness"),
        asyncio.create_task(sweep_mac_table(), name="netforge-mac-aging"),
    ]
    await state.scheduler.start()
    try:
        yield
    finally:
        stopped.set()
        for task in tasks:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError):
                await task
        await state.scheduler.stop()
        await state.persistence.stop()
