"""FastAPI application factory and Uvicorn entrypoint for the NetForge server."""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api.admin import router as admin_router
from .api.classroom import router as classroom_router
from .api.health import router as health_router
from .api.history import router as history_router
from .api.metrics import router as metrics_router
from .api.nodes import router as nodes_router
from .api.snapshot import router as snapshot_router
from .api.telemetry import router as telemetry_router
from .api.websocket import router as websocket_router
from .config import ServerConfig
from .lifecycle import lifespan
from .state import ServerState


def create_app(config: ServerConfig | None = None) -> FastAPI:
    """Create an isolated server application; safe for tests and multiple instances."""
    app = FastAPI(title="NetForge Server", version="0.1.0", lifespan=lifespan)
    server_config = config or ServerConfig(
        admin_token=os.getenv("NETFORGE_ADMIN_TOKEN"),
        persistence_path=Path(
            os.getenv(
                "NETFORGE_SERVER_DB",
                str(Path.home() / ".local/share/netforge/server/history.sqlite3"),
            )
        ),
    )
    app.state.netforge = ServerState(server_config)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(server_config.cors_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["content-type", "x-netforge-admin-token"],
    )
    app.include_router(health_router)
    app.include_router(classroom_router)
    app.include_router(history_router)
    app.include_router(metrics_router)
    app.include_router(admin_router)
    app.include_router(nodes_router)
    app.include_router(snapshot_router)
    app.include_router(telemetry_router)
    app.include_router(websocket_router)
    return app


app = create_app()
