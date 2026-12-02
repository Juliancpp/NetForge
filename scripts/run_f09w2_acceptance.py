"""Run the isolated real-browser F09-W2 interoperability acceptance."""

from __future__ import annotations

import argparse
import http.client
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
ADMIN_TOKEN = "f09w2-browser-admin"
PORTS = (8000, 8001, 5173, 9222)
HARNESS_URL = "http://127.0.0.1:5173/browser-agent-harness.html"
SCENARIOS = (
    "browser_to_native",
    "native_to_browser",
    "browser_to_browser",
    "ack_loss_retransmission",
    "crc_corruption_recovery",
    "vlan_isolation_recovery",
    "distributed_telemetry",
    "reconnect_new_session",
)


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--evidence-dir", type=Path)
    result.add_argument("--lab-dir", type=Path)
    result.add_argument("--keep-lab-data", action="store_true")
    result.add_argument(
        "--chrome", default=os.environ.get("NETFORGE_CHROME", "google-chrome")
    )
    return result


def reachable(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=0.5) as response:
            return response.status == 200
    except (OSError, urllib.error.URLError):
        return False


def wait_until(predicate, timeout: float, description: str) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.1)
    raise TimeoutError(f"timed out waiting for {description}")


def probe_http(url: str) -> dict[str, object]:
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            body = response.read(8192).decode("utf-8", errors="replace")
            return {
                "url": url,
                "status": response.status,
                "body_excerpt": " ".join(body.split())[:500],
                "harness_marker": "NetForge Browser Agent integration harness" in body,
                "module_marker": "/src/browser-agent-harness.ts" in body,
                "error": None,
            }
    except urllib.error.HTTPError as error:
        body = error.read(8192).decode("utf-8", errors="replace")
        return {
            "url": url,
            "status": error.code,
            "body_excerpt": " ".join(body.split())[:500],
            "harness_marker": "NetForge Browser Agent integration harness" in body,
            "module_marker": "/src/browser-agent-harness.ts" in body,
            "error": str(error),
        }
    except (OSError, urllib.error.URLError, http.client.HTTPException) as error:
        return {
            "url": url,
            "status": None,
            "body_excerpt": "",
            "harness_marker": False,
            "module_marker": False,
            "error": f"{type(error).__name__}: {error}",
        }


def log_tail(path: Path, lines: int = 40) -> list[str]:
    if not path.exists():
        return []
    return path.read_text(encoding="utf-8", errors="replace").splitlines()[-lines:]


def wait_for_harness(
    process: subprocess.Popen, log_path: Path, timeout: float = 20
) -> None:
    deadline = time.monotonic() + timeout
    probe: dict[str, object] = {
        "url": HARNESS_URL,
        "status": None,
        "body_excerpt": "",
        "harness_marker": False,
        "module_marker": False,
        "error": "not probed",
    }
    while time.monotonic() < deadline:
        probe = probe_http(HARNESS_URL)
        if (
            probe["status"] == 200
            and probe["harness_marker"] is True
            and probe["module_marker"] is True
        ):
            return
        if process.poll() is not None:
            break
        time.sleep(0.2)
    diagnostic = {
        "phase": "vite_harness_startup",
        "probe": probe,
        "vite_process": {
            "pid": process.pid,
            "return_code": process.poll(),
            "running": process.poll() is None,
        },
        "vite_log_tail": log_tail(log_path),
    }
    raise RuntimeError(json.dumps(diagnostic, ensure_ascii=True, sort_keys=True))


def write_startup_failure(evidence: Path, error: Exception) -> None:
    scenarios = [
        {
            "scenario": "startup",
            "status": "FAIL",
            "error": f"{type(error).__name__}: {error}",
        },
        *[
            {
                "scenario": scenario,
                "status": "NOT_RUN",
                "reason": "acceptance startup did not complete",
            }
            for scenario in SCENARIOS
        ],
    ]
    payload = {
        "suite": "F09-W2 Browser Agent interoperability",
        "generated_at": datetime.now(UTC).isoformat(),
        "phase": "startup",
        "passed": 0,
        "failed": 1,
        "not_run": len(SCENARIOS),
        "scenarios": scenarios,
    }
    (evidence / "results.json").write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    rows = [
        "# F09-W2 Browser Agent acceptance",
        "",
        "| Scenario | Result |",
        "|---|---|",
    ]
    rows.extend(f"| {item['scenario']} | {item['status']} |" for item in scenarios)
    rows.extend(
        ["", "## Startup failure", "", f"```text\n{type(error).__name__}: {error}\n```"]
    )
    (evidence / "report.md").write_text("\n".join(rows) + "\n", encoding="utf-8")


def post_json(url: str) -> dict[str, object]:
    request = urllib.request.Request(
        url,
        data=b"{}",
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)


def get_json(url: str) -> dict[str, object]:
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
) -> tuple[subprocess.Popen, object]:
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


def stop(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=8)
    except (ProcessLookupError, subprocess.TimeoutExpired):
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=3)


def main() -> int:
    arguments = parser().parse_args()
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    evidence = (
        arguments.evidence_dir or ROOT / ".netforge-evidence" / "f09w2" / stamp
    ).resolve()
    if evidence.exists():
        raise FileExistsError(f"evidence directory already exists: {evidence}")
    lab_created = arguments.lab_dir is None
    lab = (
        Path(tempfile.mkdtemp(prefix="netforge-f09w2-"))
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
    environment = os.environ.copy()
    environment.update(
        {
            "PYTHONPATH": str(ROOT / "backend"),
            "NETFORGE_F09W2_ROOT": str(lab),
            "NETFORGE_F09W2_EVIDENCE": str(evidence),
            "NETFORGE_BROWSER_EVIDENCE": str(evidence),
            "NETFORGE_ADMIN_TOKEN": ADMIN_TOKEN,
        }
    )
    processes: list[subprocess.Popen] = []
    logs = []
    acceptance_code = 1
    try:
        occupied = [port for port in PORTS if port_in_use(port)]
        if occupied:
            raise RuntimeError(f"required loopback ports already in use: {occupied}")
        definitions = [
            (
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "scripts.f09w2_lab_apps:server_app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "8000",
                    "--log-level",
                    "warning",
                ],
                ROOT,
                evidence / "server.log",
            ),
            (
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "scripts.f09w2_lab_apps:native_agent",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "8001",
                    "--log-level",
                    "warning",
                ],
                ROOT,
                evidence / "native-agent.log",
            ),
            (
                [
                    "npm",
                    "run",
                    "dev",
                    "--",
                    "--config",
                    "vite.browser-agent.config.ts",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "5173",
                ],
                ROOT / "frontend",
                evidence / "vite.log",
            ),
        ]
        for command, cwd, log_path in definitions:
            process, log = start(
                command, cwd=cwd, environment=environment, log_path=log_path
            )
            processes.append(process)
            logs.append(log)
        wait_until(lambda: reachable("http://127.0.0.1:8000/health"), 15, "Server")
        wait_until(
            lambda: reachable("http://127.0.0.1:8001/api/v1/health"),
            15,
            "Native Agent",
        )
        post_json("http://127.0.0.1:8001/api/v1/connect")
        wait_until(
            lambda: len(get_json("http://127.0.0.1:8000/nodes")["nodes"]) == 1,
            15,
            "Native Agent registration",
        )
        wait_until(
            lambda: (
                get_json("http://127.0.0.1:8001/api/v1/status")["connection_state"]
                == "online"
            ),
            15,
            "Native Agent online state",
        )
        wait_for_harness(processes[2], evidence / "vite.log")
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
        with (evidence / "acceptance.log").open("ab") as acceptance_log:
            completed = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "scripts" / "test_f09w2_browser_agent.py"),
                ],
                cwd=ROOT,
                env=environment | {"PYTHONPATH": str(ROOT / "scripts")},
                stdout=acceptance_log,
                stderr=subprocess.STDOUT,
                check=False,
            )
        acceptance_code = completed.returncode
        if not (evidence / "results.json").exists():
            write_startup_failure(
                evidence,
                RuntimeError(
                    "acceptance process exited without writing results.json "
                    f"(exit code {acceptance_code}); inspect acceptance.log"
                ),
            )
    except Exception as error:  # noqa: BLE001 - preserve startup evidence and cleanup
        acceptance_code = 1
        write_startup_failure(evidence, error)
    finally:
        for process in reversed(processes):
            stop(process)
        for log in logs:
            log.close()
        lifecycle = {
            "suite_exit_code": acceptance_code,
            "all_launcher_processes_stopped": all(
                process.poll() is not None for process in processes
            ),
            "loopback_ports_released": {
                str(port): not port_in_use(port) for port in PORTS
            },
            "lab_data_retained": arguments.keep_lab_data or not lab_created,
        }
        (evidence / "lifecycle.json").write_text(
            json.dumps(lifecycle, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        if lab_created and not arguments.keep_lab_data:
            shutil.rmtree(lab)
    print(f"NetForge F09-W2 evidence: {evidence}")
    if not lifecycle["all_launcher_processes_stopped"] or not all(
        lifecycle["loopback_ports_released"].values()
    ):
        return 1
    return acceptance_code


if __name__ == "__main__":
    raise SystemExit(main())
