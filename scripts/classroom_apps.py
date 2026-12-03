"""Environment-configured NetForge Classroom Server application and CLI runner."""

from __future__ import annotations

import argparse
import copy
import logging
import os
import re
from pathlib import Path
from typing import Any

import uvicorn
from netforge.server.config import ServerConfig
from netforge.server.main import create_app
from uvicorn.config import LOGGING_CONFIG

ROUTINE_POLL_PATHS = frozenset(
    {
        "/health",
        "/snapshot",
        "/nodes",
        "/metrics",
        "/api/v1/classroom",
        "/api/v1/telemetry",
        "/api/v1/metrics",
        "/api/v1/mac-table",
        "/api/v1/vlans",
        "/api/v1/faults",
        "/api/v1/paused-links",
        "/api/v1/network-conditions",
        "/api/v1/transmissions",
        "/api/v1/transfers",
        "/api/v1/history",
    }
)
HTTP_LOG_MODES = ("quiet", "full", "errors-only")
_ACCESS_LINE_RE = re.compile(r'"([A-Z]+)\s+([^\s"]+)\s+HTTP/[^"]+"\s+(\d{3})')


class ClassroomHttpAccessFilter(logging.Filter):
    """Filter routine polling GET requests while keeping errors, mutations, and lifecycle logs."""

    def __init__(self, mode: str = "quiet") -> None:
        super().__init__()
        if mode not in HTTP_LOG_MODES:
            raise ValueError(f"unsupported HTTP log mode: {mode}")
        self.mode = mode

    @staticmethod
    def _extract_request(record: logging.LogRecord) -> tuple[str, str, int] | None:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 5:
            method = str(args[1]).upper()
            raw_path = str(args[2])
            try:
                status_code = int(args[4])
            except (TypeError, ValueError):
                status_code = None
            if status_code is not None:
                return method, raw_path.split("?", 1)[0], status_code
        match = _ACCESS_LINE_RE.search(record.getMessage())
        if match:
            return (
                match.group(1).upper(),
                match.group(2).split("?", 1)[0],
                int(match.group(3)),
            )
        return None

    def filter(self, record: logging.LogRecord) -> bool:
        if self.mode == "full" or record.levelno >= logging.WARNING:
            return True
        parsed = self._extract_request(record)
        if parsed is None:
            return True
        method, path, status_code = parsed
        if status_code >= 400:
            return True
        if self.mode == "errors-only":
            return False
        return not (
            method == "GET"
            and status_code in {200, 304}
            and (path in ROUTINE_POLL_PATHS or path.startswith("/api/v1/history/"))
        )


def build_uvicorn_log_config(mode: str = "quiet") -> dict[str, Any]:
    """Build Uvicorn logging config preserving startup/shutdown, errors, and NFP diagnostics."""
    if mode not in HTTP_LOG_MODES:
        raise ValueError(f"unsupported HTTP log mode: {mode}")
    config = copy.deepcopy(LOGGING_CONFIG)
    if mode != "full":
        filters = config.setdefault("filters", {})
        filters["classroom_http"] = {
            "()": ClassroomHttpAccessFilter,
            "mode": mode,
        }
        access_handler = config.get("handlers", {}).get("access")
        if isinstance(access_handler, dict):
            handler_filters = list(access_handler.get("filters", []))
            handler_filters.append("classroom_http")
            access_handler["filters"] = handler_filters
    return config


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
        classroom_max_sessions=int(
            os.environ.get("NETFORGE_CLASSROOM_MAX_SESSIONS", "64")
        ),
        classroom_ticket_ttl_s=float(
            os.environ.get("NETFORGE_CLASSROOM_TICKET_TTL_S", "60.0")
        ),
        classroom_allowed_origins=origins,
    )
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--ws-max-size", type=int, default=256 * 1024)
    parser.add_argument(
        "--http-logs",
        choices=HTTP_LOG_MODES,
        default=os.environ.get("NETFORGE_HTTP_LOGS", "quiet").strip().lower(),
    )
    args = parser.parse_args()
    uvicorn.run(
        server_app,
        host=args.host,
        port=args.port,
        ws_max_size=args.ws_max_size,
        log_config=build_uvicorn_log_config(args.http_logs),
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
