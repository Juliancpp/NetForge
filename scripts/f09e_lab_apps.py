"""Isolated real applications for the F09-E release-candidate laboratory."""

from __future__ import annotations

import os
from pathlib import Path

from netforge.agent.config import AgentConfig
from netforge.agent.identity import load_or_create_identity
from netforge.agent.main import create_app as create_agent_app
from netforge.server.config import ServerConfig
from netforge.server.main import create_app as create_server_app

ROOT = Path(os.environ["NETFORGE_F09E_ROOT"])
ADMIN_TOKEN = os.environ.get("NETFORGE_ADMIN_TOKEN", "f09e-browser-admin")
SERVER_ORIGINS = (
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
)

server_app = create_server_app(
    ServerConfig(
        admin_token=ADMIN_TOKEN,
        persistence_path=ROOT / "server.sqlite3",
        cors_origins=SERVER_ORIGINS,
    )
)


def agent(port: int, node_id: str, virtual_mac: str):
    data_dir = ROOT / node_id
    config = AgentConfig(
        server_url="ws://127.0.0.1:8000/ws",
        local_api_port=port,
        data_dir=data_dir,
        heartbeat_interval_s=0.5,
        reconnect_initial_delay_s=0.1,
        reconnect_max_delay_s=0.5,
        telemetry_interval_s=0.5,
        cors_origins=SERVER_ORIGINS,
    )
    load_or_create_identity(data_dir, node_id, virtual_mac)
    return create_agent_app(config, node_id)


agent_a = agent(8001, "f09-agent-a", "02:00:00:00:00:01")
agent_b = agent(8002, "f09-agent-b", "02:00:00:00:00:02")
