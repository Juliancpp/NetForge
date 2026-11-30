"""Real loopback applications used by the F09-D3 browser acceptance lab."""

from __future__ import annotations

import os
from pathlib import Path

from netforge.agent.config import AgentConfig
from netforge.agent.identity import load_or_create_identity
from netforge.agent.main import create_app as create_agent_app
from netforge.server.config import ServerConfig
from netforge.server.main import create_app as create_server_app

ROOT = Path(os.environ.get("NETFORGE_F09D3_ROOT", "/tmp/netforge-f09d3"))
SLOW_WRITES = float(os.environ.get("NETFORGE_F09D3_WRITE_DELAY", "0"))
ADMIN_TOKEN = os.environ.get("NETFORGE_ADMIN_TOKEN", "f09-browser-admin")

server_app = create_server_app(
    ServerConfig(
        admin_token=ADMIN_TOKEN,
        heartbeat_interval_s=1,
        offline_timeout_s=3,
        telemetry_stale_after_s=1.0,
        persistence_path=ROOT / "server.sqlite3",
        persistence_queue_capacity=8 if SLOW_WRITES else 2048,
        persistence_write_delay_s=SLOW_WRITES,
        cors_origins=(
            "http://127.0.0.1:5173",
            "http://127.0.0.1:5174",
        ),
    )
)


def agent(port: int, node_id: str):
    config = AgentConfig(
        server_url="ws://127.0.0.1:8000/ws",
        local_api_port=port,
        data_dir=ROOT / node_id,
        heartbeat_interval_s=0.5,
        reconnect_initial_delay_s=0.1,
        reconnect_max_delay_s=0.5,
        telemetry_interval_s=0.5,
    )
    virtual_mac = {
        "f09-agent-a": "02:00:00:00:00:01",
        "f09-agent-b": "02:00:00:00:00:02",
    }[node_id]
    load_or_create_identity(config.data_dir, node_id, virtual_mac)
    return create_agent_app(config, node_id)


agent_a = agent(8001, "f09-agent-a")
agent_b = agent(8002, "f09-agent-b")
