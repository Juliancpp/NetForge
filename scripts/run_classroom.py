"""Start one NetForge Classroom Server and its participant/admin frontend."""

from __future__ import annotations

import argparse
import os
import secrets
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA_DIR = Path.home() / ".local/share/netforge/classroom"


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--lan-address",
        required=True,
        help="LAN IPv4/hostname reachable by students",
    )
    parser.add_argument("--bind-address", default="0.0.0.0")
    parser.add_argument("--server-port", type=int, default=8000)
    parser.add_argument("--frontend-port", type=int, default=5173)
    parser.add_argument("--name", default="NetForge Classroom")
    parser.add_argument("--admission-code")
    parser.add_argument("--max-sessions", type=int, default=64)
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    parser.add_argument("--ap-name", default="Laboratory AP (administrator declared)")
    default_http_logs = os.environ.get("NETFORGE_HTTP_LOGS", "quiet").strip().lower()
    if default_http_logs not in {"quiet", "full", "errors-only"}:
        default_http_logs = "quiet"
    parser.add_argument(
        "--http-logs",
        choices=("quiet", "full", "errors-only"),
        default=default_http_logs,
        help=(
            "quiet hides routine 200/304 GET polling logs while keeping errors, "
            "mutations, startup/shutdown, and NFP logs; full enables all HTTP access logs; "
            "errors-only keeps HTTP 4xx/5xx access logs."
        ),
    )
    return parser.parse_args()


def validate_port(value: int) -> int:
    if not 1 <= value <= 65535:
        raise ValueError("ports must be between 1 and 65535")
    return value


def ensure_available(host: str, port: int) -> None:
    with socket.socket() as probe:
        probe.settimeout(0.2)
        if probe.connect_ex((host, port)) == 0:
            raise RuntimeError(f"port {port} is already in use on {host}")


def stop(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=8)
    except (ProcessLookupError, subprocess.TimeoutExpired):
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=3)


def build_allowed_origins(
    lan_address: str, bind_address: str, frontend_port: int
) -> tuple[str, ...]:
    origins = [f"http://{lan_address}:{frontend_port}"]
    if bind_address in {"0.0.0.0", "127.0.0.1", "localhost", "::"}:
        for local_host in ("127.0.0.1", "localhost"):
            candidate = f"http://{local_host}:{frontend_port}"
            if candidate not in origins:
                origins.append(candidate)
    return tuple(origins)


def main() -> int:
    config = arguments()
    lan_address = config.lan_address.strip()
    if not lan_address or "://" in lan_address or "/" in lan_address:
        raise ValueError("--lan-address must be a bare IPv4/hostname without scheme")
    if not config.name.strip() or len(config.name) > 128:
        raise ValueError("--name must contain 1-128 characters")
    if config.admission_code is not None and not config.admission_code.strip():
        raise ValueError("--admission-code cannot be blank")
    server_port = validate_port(config.server_port)
    frontend_port = validate_port(config.frontend_port)
    if server_port == frontend_port:
        raise ValueError("Server and frontend ports must differ")
    if config.max_sessions < 1:
        raise ValueError("--max-sessions must be positive")
    ensure_available("127.0.0.1", server_port)
    ensure_available("127.0.0.1", frontend_port)
    if config.bind_address not in {"0.0.0.0", "127.0.0.1", "localhost", "::"}:
        ensure_available(config.bind_address, server_port)
        ensure_available(config.bind_address, frontend_port)
    config.data_dir.mkdir(parents=True, exist_ok=True)
    admin_token = secrets.token_urlsafe(32)
    admission_code = config.admission_code or f"NF-{secrets.randbelow(1_000_000):06d}"
    token_file = config.data_dir / ".admin-token"
    token_file.write_text(admin_token + "\n", encoding="utf-8")
    token_file.chmod(0o600)
    frontend_origin = f"http://{lan_address}:{frontend_port}"
    server_rest = f"http://{lan_address}:{server_port}"
    allowed_origins = build_allowed_origins(lan_address, config.bind_address, frontend_port)
    environment = os.environ.copy()
    environment.update(
        {
            "PYTHONPATH": str(ROOT / "backend"),
            "NETFORGE_ADMIN_TOKEN": admin_token,
            "NETFORGE_CLASSROOM_CODE": admission_code,
            "NETFORGE_CLASSROOM_NAME": config.name,
            "NETFORGE_CLASSROOM_ORIGIN": frontend_origin,
            "NETFORGE_CLASSROOM_ALLOWED_ORIGINS": ",".join(allowed_origins),
            "NETFORGE_CLASSROOM_DATA_DIR": str(config.data_dir.resolve()),
            "NETFORGE_CLASSROOM_MAX_SESSIONS": str(config.max_sessions),
            "NETFORGE_HTTP_LOGS": config.http_logs,
            "VITE_NETFORGE_SERVER_REST_URL": server_rest,
            "VITE_NETFORGE_SERVER_NFP_URL": f"ws://{lan_address}:{server_port}/ws",
            "VITE_NETFORGE_CLASSROOM_JOIN_URL": f"{frontend_origin}/join",
            "VITE_NETFORGE_CLASSROOM_AP_NAME": config.ap_name,
            "VITE_NETFORGE_CLASSROOM_SERVER_LABEL": lan_address,
        }
    )
    commands = (
        (
            [
                sys.executable,
                "-m",
                "scripts.classroom_apps",
                "--host",
                config.bind_address,
                "--port",
                str(server_port),
                "--ws-max-size",
                str(256 * 1024),
                "--http-logs",
                config.http_logs,
            ],
            ROOT,
        ),
        (
            [
                "npm",
                "run",
                "dev",
                "--",
                "--host",
                config.bind_address,
                "--port",
                str(frontend_port),
            ],
            ROOT / "frontend",
        ),
    )
    processes: list[subprocess.Popen[bytes]] = []
    interrupted = False
    try:
        for command, cwd in commands:
            processes.append(
                subprocess.Popen(
                    command,
                    cwd=cwd,
                    env=environment,
                    start_new_session=True,
                )
            )
        time.sleep(0.6)
        if any(process.poll() is not None for process in processes):
            print("A Classroom child process exited during startup.", file=sys.stderr)
            return 1
        print(f"Classroom: {config.name}")
        print(f"Participant URL: {frontend_origin}/join")
        print(f"Admin Dashboard: {frontend_origin}/server/classroom")
        print(f"Allowed Origins: {', '.join(allowed_origins)}")
        print(f"Admission code: {admission_code}")
        print(f"Private admin token file: {token_file}")
        print(f"HTTP access logs: {config.http_logs} (use --http-logs full for verbose HTTP logs)")
        print("Press Ctrl+C to stop both processes.")
        while all(process.poll() is None for process in processes):
            time.sleep(1)
    except KeyboardInterrupt:
        interrupted = True
    finally:
        for process in reversed(processes):
            stop(process)
    if interrupted:
        return 0
    return (
        0
        if all(
            process.returncode in {0, -signal.SIGTERM, 128 + signal.SIGTERM}
            for process in processes
        )
        else 1
    )


if __name__ == "__main__":
    raise SystemExit(main())
