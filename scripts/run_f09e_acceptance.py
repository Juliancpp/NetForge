"""Start, run and stop one isolated NetForge F09 browser acceptance suite."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SUITES = {
    "f09a": "test_f09_frontend_browser.py",
    "f09b": "test_f09b_server_dashboard.py",
    "f09c": "test_f09c_agent_dashboard.py",
    "f09d3": "test_f09d3_observability.py",
    "f09e": "test_f09e_release_candidate.py",
}
ADMIN_TOKEN = "f09-browser-admin"


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--suite", choices=tuple(SUITES), default="f09e")
    result.add_argument("--evidence-dir", type=Path)
    result.add_argument("--lab-dir", type=Path)
    result.add_argument("--keep-lab-data", action="store_true")
    result.add_argument(
        "--chrome",
        default=os.environ.get("NETFORGE_CHROME", "google-chrome"),
    )
    return result


def reachable(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=0.5) as response:
            return response.status == 200
    except (OSError, urllib.error.URLError):
        return False


def wait_until(predicate, timeout: float, description: str):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.1)
    raise TimeoutError(f"timed out waiting for {description}")


def post_json(url: str):
    request = urllib.request.Request(
        url,
        data=b"{}",
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)


def get_json(url: str):
    with urllib.request.urlopen(url, timeout=5) as response:
        return json.load(response)


def port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.2)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def start(
    command: list[str],
    *,
    cwd: Path,
    environment: dict[str, str],
    log_path: Path,
):
    log = log_path.open("ab")
    process = subprocess.Popen(
        command,
        cwd=cwd,
        env=environment,
        stdout=log,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    return process, log


def stop(process: subprocess.Popen):
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=8)
    except (ProcessLookupError, subprocess.TimeoutExpired):
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=3)


def stop_recorded_process_groups(path: Path) -> None:
    if not path.exists():
        return
    for raw in reversed(path.read_text(encoding="utf-8").splitlines()):
        try:
            pid = int(raw)
            os.killpg(pid, signal.SIGTERM)
        except (ValueError, ProcessLookupError):
            continue


def main() -> int:
    arguments = parser().parse_args()
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    evidence = (
        arguments.evidence_dir or ROOT / ".netforge-evidence" / arguments.suite / stamp
    ).resolve()
    if evidence.exists():
        raise FileExistsError(f"evidence directory already exists: {evidence}")
    lab_created = arguments.lab_dir is None
    lab = (
        Path(tempfile.mkdtemp(prefix=f"netforge-{arguments.suite}-"))
        if lab_created
        else arguments.lab_dir.resolve()
    )
    if not lab_created and lab.exists() and any(lab.iterdir()):
        raise RuntimeError(f"laboratory directory must be empty: {lab}")
    lab.mkdir(parents=True, exist_ok=True)
    if evidence.is_relative_to(lab):
        if lab_created:
            shutil.rmtree(lab)
        raise RuntimeError(
            "evidence directory must be outside the laboratory directory"
        )
    evidence.mkdir(parents=True)
    downloads = evidence / "downloads"
    inputs = evidence / "inputs"
    child_pid_log = evidence / "spawned-processes.txt"
    downloads.mkdir()
    inputs.mkdir()
    environment = os.environ.copy()
    environment.update(
        {
            "PYTHONPATH": str(ROOT / "backend"),
            "NETFORGE_F09D3_ROOT": str(lab),
            "NETFORGE_F09E_ROOT": str(lab),
            "NETFORGE_F09E_EVIDENCE": str(evidence),
            "NETFORGE_BROWSER_EVIDENCE": str(evidence),
            "NETFORGE_BROWSER_DOWNLOADS": str(downloads),
            "NETFORGE_BROWSER_TEMP": str(inputs),
            "NETFORGE_BROWSER_CHILD_PIDS": str(child_pid_log),
            "NETFORGE_ADMIN_TOKEN": ADMIN_TOKEN,
            "NETFORGE_F09_ADMIN_TOKEN": ADMIN_TOKEN,
        }
    )
    processes: list[subprocess.Popen] = []
    logs = []
    acceptance_code = 1
    cleanup: dict[str, object] = {}
    try:
        occupied = [
            port for port in (8000, 8001, 8002, 5173, 5174, 9222) if port_in_use(port)
        ]
        if occupied:
            raise RuntimeError(f"required loopback ports already in use: {occupied}")
        definitions = [
            (
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "scripts.f09e_lab_apps:server_app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "8000",
                    "--log-level",
                    "warning",
                ],
                ROOT,
                environment,
                evidence / "server.log",
            ),
            (
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "scripts.f09e_lab_apps:agent_a",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "8001",
                    "--log-level",
                    "warning",
                ],
                ROOT,
                environment,
                evidence / "agent-a.log",
            ),
            (
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "scripts.f09e_lab_apps:agent_b",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "8002",
                    "--log-level",
                    "warning",
                ],
                ROOT,
                environment,
                evidence / "agent-b.log",
            ),
        ]
        for command, cwd, child_environment, log_path in definitions:
            process, log = start(
                command,
                cwd=cwd,
                environment=child_environment,
                log_path=log_path,
            )
            processes.append(process)
            logs.append(log)
        wait_until(lambda: reachable("http://127.0.0.1:8000/health"), 15, "Server")
        wait_until(
            lambda: reachable("http://127.0.0.1:8001/api/v1/health"),
            15,
            "Agent A",
        )
        wait_until(
            lambda: reachable("http://127.0.0.1:8002/api/v1/health"),
            15,
            "Agent B",
        )
        post_json("http://127.0.0.1:8001/api/v1/connect")
        post_json("http://127.0.0.1:8002/api/v1/connect")
        wait_until(
            lambda: len(get_json("http://127.0.0.1:8000/nodes")["nodes"]) == 2,
            15,
            "two registered Agents",
        )
        wait_until(
            lambda: all(
                get_json(f"http://127.0.0.1:{port}/api/v1/status")["connection_state"]
                == "online"
                for port in (8001, 8002)
            ),
            15,
            "both Agents online",
        )
        if arguments.suite == "f09a":
            for port, label in ((8001, "A"), (8002, "B")):
                agent_snapshot = get_json(f"http://127.0.0.1:{port}/api/v1/snapshot")
                agent_metrics = get_json(f"http://127.0.0.1:{port}/api/v1/metrics")[
                    "metrics"
                ]
                if (
                    agent_snapshot["transmissions"]
                    or agent_metrics["original_transmissions"] != 0
                ):
                    raise RuntimeError(
                        f"F09-A requires fresh Agent {label} counters and history"
                    )

        vite_a_environment = environment | {
            "VITE_NETFORGE_AGENT_REST_URL": "http://127.0.0.1:8001",
            "VITE_NETFORGE_AGENT_EVENTS_URL": "ws://127.0.0.1:8001/ws/v1/events",
        }
        vite_b_environment = environment | {
            "VITE_NETFORGE_AGENT_REST_URL": "http://127.0.0.1:8002",
            "VITE_NETFORGE_AGENT_EVENTS_URL": "ws://127.0.0.1:8002/ws/v1/events",
        }
        for port, child_environment, name in (
            (5173, vite_a_environment, "vite-a"),
            (5174, vite_b_environment, "vite-b"),
        ):
            process, log = start(
                ["npm", "run", "dev", "--", "--host", "127.0.0.1", "--port", str(port)],
                cwd=ROOT / "frontend",
                environment=child_environment,
                log_path=evidence / f"{name}.log",
            )
            processes.append(process)
            logs.append(log)
        wait_until(lambda: reachable("http://127.0.0.1:5173"), 20, "Vite A")
        wait_until(lambda: reachable("http://127.0.0.1:5174"), 20, "Vite B")

        chrome, log = start(
            [
                arguments.chrome,
                "--headless=new",
                "--no-sandbox",
                "--disable-dev-shm-usage",
                "--remote-debugging-port=9222",
                f"--user-data-dir={lab / 'chrome'}",
                "about:blank",
            ],
            cwd=ROOT,
            environment=environment,
            log_path=evidence / "chrome.log",
        )
        processes.append(chrome)
        logs.append(log)
        wait_until(lambda: reachable("http://127.0.0.1:9222/json"), 15, "Chrome")

        test_environment = environment | {
            "PYTHONPATH": str(ROOT / "scripts"),
            "NETFORGE_F09_SERVER_PID": str(processes[0].pid),
            "NETFORGE_F09_AGENT_A_PID": str(processes[1].pid),
            "NETFORGE_F09_AGENT_B_PID": str(processes[2].pid),
        }
        suite_script = ROOT / "scripts" / SUITES[arguments.suite]
        suite_started = datetime.now(UTC).isoformat()
        completed = subprocess.run(
            [sys.executable, str(suite_script)],
            cwd=ROOT,
            env=test_environment,
            check=False,
        )
        acceptance_code = completed.returncode
        (evidence / "suite-result.json").write_text(
            json.dumps(
                {
                    "suite": arguments.suite,
                    "script": suite_script.name,
                    "started_at": suite_started,
                    "completed_at": datetime.now(UTC).isoformat(),
                    "exit_code": acceptance_code,
                },
                indent=2,
                sort_keys=True,
            )
            + "\n",
            encoding="utf-8",
        )
    finally:
        stop_recorded_process_groups(child_pid_log)
        for process in reversed(processes):
            stop(process)
        for log in logs:
            log.close()
        partials = [str(path.relative_to(lab)) for path in lab.rglob("*.part")]
        staged = [
            str(path.relative_to(lab))
            for path in lab.rglob("uploads/*")
            if path.is_file()
        ]
        cleanup = {
            "suite": arguments.suite,
            "suite_exit_code": acceptance_code,
            "all_launcher_processes_stopped": all(
                process.poll() is not None for process in processes
            ),
            "loopback_ports_released": {
                str(port): not port_in_use(port)
                for port in (8000, 8001, 8002, 5173, 5174, 9222)
            },
            "partial_files": partials,
            "staged_uploads": staged,
            "lab_data_retained": arguments.keep_lab_data or not lab_created,
        }
        (evidence / "lifecycle.json").write_text(
            json.dumps(cleanup, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        if lab_created and not arguments.keep_lab_data:
            shutil.rmtree(lab)
    print(f"NetForge {arguments.suite} evidence: {evidence}")
    if cleanup.get("partial_files") or cleanup.get("staged_uploads"):
        return 1
    if not cleanup.get("all_launcher_processes_stopped") or not all(
        cleanup.get("loopback_ports_released", {}).values()
    ):
        return 1
    return acceptance_code


if __name__ == "__main__":
    raise SystemExit(main())
