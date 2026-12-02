"""Environment-configured NetForge Classroom Server application."""

from __future__ import annotations

import os
from pathlib import Path

from netforge.server.config import ServerConfig
from netforge.server.main import create_app


def required(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(f"{name} is required by the Classroom launcher")
    return value


def allowed_origins() -> tuple[str, ...]:
    raw = os.environ.get("NETFORGE_CLASSROOM_ALLOWED_ORIGINS")
    if raw:
        items = tuple(item.strip() for item in raw.split(",") if item.strip())
        if items:
            return items
    return (required("NETFORGE_CLASSROOM_ORIGIN"),)


origins = allowed_origins()
data_dir = Path(required("NETFORGE_CLASSROOM_DATA_DIR"))
server_app = create_app(
    ServerConfig(
        admin_token=required("NETFORGE_ADMIN_TOKEN"),
        cors_origins=origins,
        persistence_path=data_dir / "server.sqlite3",
        classroom_enabled=True,
        classroom_name=os.environ.get("NETFORGE_CLASSROOM_NAME", "NetForge Classroom"),
        classroom_admission_code=required("NETFORGE_CLASSROOM_CODE"),
        classroom_require_admission=True,
        classroom_max_sessions=int(os.environ.get("NETFORGE_CLASSROOM_MAX_SESSIONS", "64")),
        classroom_ticket_ttl_s=float(os.environ.get("NETFORGE_CLASSROOM_TICKET_TTL_S", "60.0")),
        classroom_allowed_origins=origins,
    )
)
