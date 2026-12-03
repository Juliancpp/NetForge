"""Isolated Server and optional Native Agent for Classroom acceptance."""

from __future__ import annotations

import os
from pathlib import Path

from netforge.agent.config import AgentConfig
from netforge.agent.identity import load_or_create_identity
from netforge.agent.main import create_app as create_agent_app
from netforge.server.config import ServerConfig
from netforge.server.main import create_app as create_server_app

ROOT = Path(os.environ["NETFORGE_CLASSROOM_TEST_ROOT"])
ORIGIN = "http://127.0.0.1:5173"
CODE = "netforge-classroom-test"
ADMIN = "netforge-classroom-admin"

server_app = create_server_app(
    ServerConfig(
        admin_token=ADMIN,
        cors_origins=(ORIGIN,),
        persistence_path=ROOT / "server.sqlite3",
        classroom_enabled=True,
        classroom_name="NetForge Acceptance Classroom",
        classroom_admission_code=CODE,
        classroom_require_admission=True,
        classroom_max_sessions=int(os.environ.get("NETFORGE_CLASSROOM_TEST_LIMIT", "3")),
        classroom_allowed_origins=(ORIGIN,),
        heartbeat_interval_s=1,
        offline_timeout_s=5,
    )
)

native_dir = ROOT / "native"
load_or_create_identity(native_dir, "NATIVE-CLASSROOM", "02:4E:46:00:20:01")
native_app = create_agent_app(
    AgentConfig(
        server_url="ws://127.0.0.1:8000/ws",
        local_api_port=8001,
        data_dir=native_dir,
        admission_ticket=os.environ.get("NETFORGE_CLASSROOM_NATIVE_TICKET"),
        cors_origins=(ORIGIN,),
    ),
    "NATIVE-CLASSROOM",
)
