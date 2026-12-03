"""Isolated Server and Native Agent applications for F09-W2 acceptance."""

from __future__ import annotations

import os
from pathlib import Path

from netforge.agent.config import AgentConfig
from netforge.agent.identity import load_or_create_identity
from netforge.agent.main import create_app as create_agent_app
from netforge.server.config import ServerConfig
from netforge.server.main import create_app as create_server_app

ROOT = Path(os.environ["NETFORGE_F09W2_ROOT"])
ADMIN_TOKEN = os.environ.get("NETFORGE_ADMIN_TOKEN", "f09w2-browser-admin")
ORIGINS = ("http://127.0.0.1:5173",)

server_app = create_server_app(
    ServerConfig(
        admin_token=ADMIN_TOKEN,
        persistence_path=ROOT / "server.sqlite3",
        cors_origins=ORIGINS,
    )
)

native_data = ROOT / "native-agent"
native_config = AgentConfig(
    server_url="ws://127.0.0.1:8000/ws",
    local_api_port=8001,
    data_dir=native_data,
    heartbeat_interval_s=0.5,
    reconnect_initial_delay_s=0.1,
    reconnect_max_delay_s=0.5,
    telemetry_interval_s=0.5,
    cors_origins=ORIGINS,
)
load_or_create_identity(native_data, "NATIVE-A", "02:4E:46:00:00:01")
native_agent = create_agent_app(native_config, "NATIVE-A")
