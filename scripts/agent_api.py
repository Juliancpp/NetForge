"""Run one configurable NetForge Agent REST API for a local laboratory."""

from __future__ import annotations

import argparse
from pathlib import Path

import uvicorn
from netforge.agent import AgentConfig, AgentEngine
from netforge.agent.main import create_app


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--node-id", required=True)
    result.add_argument("--server-url", default="ws://127.0.0.1:8000/ws")
    result.add_argument("--virtual-mac")
    result.add_argument("--data-dir", required=True)
    result.add_argument("--host", default="127.0.0.1")
    result.add_argument("--port", type=int, default=8001)
    result.add_argument("--persistence-db", type=Path)
    result.add_argument(
        "--admission-ticket-file",
        type=Path,
        help="Private file containing a Classroom admission ticket.",
    )
    result.add_argument(
        "--cors-origin",
        action="append",
        dest="cors_origins",
        help="Allowed local dashboard origin; repeat for each exact origin.",
    )
    return result


def main() -> None:
    arguments = parser().parse_args()
    defaults = AgentConfig()
    admission_ticket = (
        arguments.admission_ticket_file.read_text(encoding="utf-8").strip()
        if arguments.admission_ticket_file
        else None
    )
    config = AgentConfig(
        server_url=arguments.server_url,
        local_api_host=arguments.host,
        local_api_port=arguments.port,
        data_dir=Path(arguments.data_dir),
        persistence_path=arguments.persistence_db,
        admission_ticket=admission_ticket,
        cors_origins=tuple(arguments.cors_origins or defaults.cors_origins),
    )
    engine = AgentEngine.from_config(config, arguments.node_id, arguments.virtual_mac)
    app = create_app(config, arguments.node_id, engine=engine)
    uvicorn.run(app, host=arguments.host, port=arguments.port)


if __name__ == "__main__":
    main()
