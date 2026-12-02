"""Launch an isolated real Server, Native Agent, UI, and Chrome Classroom test."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

from run_f09w2_acceptance import port_in_use, reachable, start, stop, wait_until

ROOT = Path(__file__).resolve().parents[1]
PORTS = (8000, 8001, 5173, 9222)


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--evidence-dir", type=Path)
    result.add_argument(
        "--chrome", default=os.environ.get("NETFORGE_CHROME", "google-chrome")
    )
    return result


def json_request(url: str, method: str = "GET", body=None):
    raw = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=raw, method=method)
    if raw is not None:
        request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)


def main() -> int:
    arguments = parser().parse_args()
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    evidence = (
        arguments.evidence_dir or ROOT / ".netforge-evidence" / "classroom" / stamp
    ).resolve()
    if evidence.exists():
        raise FileExistsError(f"evidence directory already exists: {evidence}")
    evidence.mkdir(parents=True)
    lab = Path(tempfile.mkdtemp(prefix="netforge-classroom-"))
    environment = os.environ | {
        "PYTHONPATH": str(ROOT / "backend"),
        "NETFORGE_CLASSROOM_TEST_ROOT": str(lab),
        "NETFORGE_CLASSROOM_EVIDENCE": str(evidence),
        "NETFORGE_BROWSER_EVIDENCE": str(evidence),
        "VITE_NETFORGE_SERVER_REST_URL": "http://127.0.0.1:8000",
        "VITE_NETFORGE_SERVER_NFP_URL": "ws://127.0.0.1:8000/ws",
        "VITE_NETFORGE_CLASSROOM_JOIN_URL": "http://127.0.0.1:5173/join",
    }
    processes: list[subprocess.Popen] = []
    logs = []
    code = 1
    startup_error: str | None = None
    try:
        occupied = [port for port in PORTS if port_in_use(port)]
        if occupied:
            raise RuntimeError(f"required ports already in use: {occupied}")
        server, log = start(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "scripts.classroom_acceptance_apps:server_app",
                "--host",
                "127.0.0.1",
                "--port",
                "8000",
                "--log-level",
                "warning",
            ],
            cwd=ROOT,
            environment=environment,
            log_path=evidence / "server.log",
        )
        processes.append(server)
        logs.append(log)
        wait_until(lambda: reachable("http://127.0.0.1:8000/health"), 15, "Server")
        admission = json_request(
            "http://127.0.0.1:8000/api/v1/classroom/admissions",
            "POST",
            {
                "node_id": "NATIVE-CLASSROOM",
                "virtual_mac": "02:4E:46:00:20:01",
                "code": "netforge-classroom-test",
            },
        )
        environment["NETFORGE_CLASSROOM_NATIVE_TICKET"] = admission["ticket"]
        definitions = (
            (
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "scripts.classroom_acceptance_apps:native_app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "8001",
                    "--log-level",
                    "warning",
                ],
                ROOT,
                evidence / "native.log",
            ),
            (
                [
                    "npm",
                    "run",
                    "dev",
                    "--",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "5173",
                ],
                ROOT / "frontend",
                evidence / "vite.log",
            ),
            (
                [
                    arguments.chrome,
                    "--headless=new",
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                    "--remote-debugging-port=9222",
                    f"--user-data-dir={lab / 'chrome'}",
                    "about:blank",
                ],
                ROOT,
                evidence / "chrome.log",
            ),
        )
        for command, cwd, path in definitions:
            process, log = start(
                command, cwd=cwd, environment=environment, log_path=path
            )
            processes.append(process)
            logs.append(log)
        wait_until(
            lambda: reachable("http://127.0.0.1:8001/api/v1/health"),
            15,
            "Native Agent",
        )
        json_request("http://127.0.0.1:8001/api/v1/connect", "POST", {})
        wait_until(
            lambda: any(
                node["node_id"] == "NATIVE-CLASSROOM"
                for node in json_request("http://127.0.0.1:8000/nodes")["nodes"]
            ),
            15,
            "Native Agent registration",
        )
        wait_until(lambda: reachable("http://127.0.0.1:5173/join"), 20, "Classroom UI")
        wait_until(lambda: reachable("http://127.0.0.1:9222/json"), 15, "Chrome")
        with (evidence / "acceptance.log").open("wb") as output:
            completed = subprocess.run(
                [sys.executable, str(ROOT / "scripts/test_classroom_browser.py")],
                cwd=ROOT,
                env=environment | {"PYTHONPATH": f"{ROOT / 'backend'}:{ROOT / 'scripts'}"},
                stdout=output,
                stderr=subprocess.STDOUT,
                check=False,
            )
        code = completed.returncode
    except Exception as error:  # noqa: BLE001 - preserve startup evidence
        startup_error = f"{type(error).__name__}: {error}"
        (evidence / "startup-error.txt").write_text(startup_error + "\n", encoding="utf-8")
    finally:
        for process in reversed(processes):
            stop(process)
        for log in logs:
            log.close()
        lifecycle = {
            "exit_code": code,
            "processes_stopped": all(process.poll() is not None for process in processes),
            "ports_released": {str(port): not port_in_use(port) for port in PORTS},
        }
        (evidence / "lifecycle.json").write_text(
            json.dumps(lifecycle, indent=2) + "\n", encoding="utf-8"
        )
        result = {
            "suite": "NetForge Classroom core acceptance",
            "generated_at": datetime.now(UTC).isoformat(),
            "status": "PASS" if code == 0 else "FAIL",
            "exit_code": code,
            "acceptance_log": "acceptance.log" if startup_error is None else None,
            "startup_error": startup_error,
        }
        (evidence / "results.json").write_text(
            json.dumps(result, indent=2) + "\n", encoding="utf-8"
        )
        report_notes = (
            f"Startup error: `{startup_error}` (`startup-error.txt`)."
            if startup_error
            else "See `acceptance.log`, screenshots, service logs, and `lifecycle.json`."
        )
        (evidence / "report.md").write_text(
            "# NetForge Classroom acceptance\n\n"
            f"Result: **{result['status']}**\n\n"
            f"{report_notes}\n",
            encoding="utf-8",
        )
        shutil.rmtree(lab, ignore_errors=True)
    print(f"Classroom evidence: {evidence}")
    if not lifecycle["processes_stopped"] or not all(lifecycle["ports_released"].values()):
        return 1
    return code


if __name__ == "__main__":
    raise SystemExit(main())
