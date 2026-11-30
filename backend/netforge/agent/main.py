"""Local FastAPI adapter for one NetForge Agent Engine."""

from __future__ import annotations

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api.connection import router as connection_router
from .api.history import router as history_router
from .api.messages import router as messages_router
from .api.snapshot import router as snapshot_router
from .api.transfers import router as transfers_router
from .api.websocket import router as websocket_router
from .config import AgentConfig
from .engine import AgentEngine


def create_app(
    config: AgentConfig | None = None,
    node_id: str | None = None,
    engine: AgentEngine | None = None,
) -> FastAPI:
    """Create an isolated localhost API; engine remains usable without this adapter."""
    agent_config = config or AgentConfig()
    configured_node_id = node_id or os.environ.get("NETFORGE_NODE_ID", "agent-local")
    app = FastAPI(title="NetForge Agent", version="0.1.0")

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        agent_engine = engine or AgentEngine.from_config(agent_config, configured_node_id)
        app.state.agent_engine = agent_engine
        await agent_engine.persistence.start()
        try:
            yield
        finally:
            await agent_engine.close()
            await agent_engine.persistence.stop()

    app.router.lifespan_context = lifespan
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(agent_config.cors_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST"],
        allow_headers=["content-type"],
    )
    app.include_router(connection_router)
    app.include_router(history_router)
    app.include_router(messages_router)
    app.include_router(snapshot_router)
    app.include_router(transfers_router)
    app.include_router(websocket_router)
    return app


app = create_app()
