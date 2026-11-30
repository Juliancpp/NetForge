"""Run one configurable NetForge Server for a local or physical laboratory."""

from __future__ import annotations

import argparse
import os
from pathlib import Path

import uvicorn
from netforge.server.config import ServerConfig
from netforge.server.main import create_app

DEFAULT_CORS = ("http://127.0.0.1:5173", "http://localhost:5173")


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--host", default="127.0.0.1")
    result.add_argument("--port", type=int, default=8000)
    result.add_argument(
        "--db",
        type=Path,
        default=Path.home() / ".local/share/netforge/server/history.sqlite3",
    )
    result.add_argument(
        "--cors-origin",
        action="append",
        dest="cors_origins",
        help="Allowed dashboard origin; repeat for each exact origin.",
    )
    return result


def main() -> None:
    arguments = parser().parse_args()
    config = ServerConfig(
        admin_token=os.getenv("NETFORGE_ADMIN_TOKEN"),
        persistence_path=arguments.db,
        cors_origins=tuple(arguments.cors_origins or DEFAULT_CORS),
    )
    app = create_app(config)
    uvicorn.run(app, host=arguments.host, port=arguments.port)


if __name__ == "__main__":
    main()
