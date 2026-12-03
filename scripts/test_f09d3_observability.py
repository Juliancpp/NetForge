"""Five F09-D3 browser scenarios using real Uvicorn, WebSockets and SQLite."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import signal
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

from test_f09_frontend_browser import DEBUG, Browser, http_json
from test_f09c_agent_dashboard import (
    AGENT_A,
    AGENT_B,
    DOWNLOADS,
    FRONTEND_A,
    FRONTEND_B,
    SERVER,
    click,
    evaluate,
    navigate,
    node,
    request_json,
    send_ui,
    set_control,
    set_file,
    wait_for,
)

__test__ = False

ROOT = Path(__file__).resolve().parents[1]
LAB_ROOT = Path(os.environ.get("NETFORGE_F09D3_ROOT", "/tmp/netforge-f09d3"))
EVIDENCE = Path(
    os.environ.get("NETFORGE_BROWSER_EVIDENCE", str(ROOT / "docs" / "evidence"))
)
TEMP_ROOT = Path(os.environ.get("NETFORGE_BROWSER_TEMP", "/tmp"))
UPLOAD = TEMP_ROOT / f"netforge-f09d3-{os.getpid()}.bin"
CHILD_PID_LOG = os.environ.get("NETFORGE_BROWSER_CHILD_PIDS")
ADMIN_TOKEN = os.environ.get("NETFORGE_F09_ADMIN_TOKEN", "f09-browser-admin")
PROCESSES: list[subprocess.Popen] = []
server_pid = int(os.environ["NETFORGE_F09_SERVER_PID"])
agent_b_pid = int(os.environ["NETFORGE_F09_AGENT_B_PID"])


def history(path: str):
    return request_json(SERVER, f"/api/v1/history/{path}")[1]


def reachable(base: str, path: str) -> bool:
    try:
        return request_json(base, path)[0] == 200
    except (OSError, urllib.error.URLError):
        return False


def terminate(pid: int):
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return


async def wait_unavailable(url: str):
    async with asyncio.timeout(8):
        while True:
            try:
                await asyncio.to_thread(urllib.request.urlopen, url, None, 0.25)
            except (OSError, urllib.error.URLError):
                return
            await asyncio.sleep(0.1)


def spawn_uvicorn(app: str, port: int, *, slow_writes: float = 0):
    environment = os.environ.copy()
    environment["PYTHONPATH"] = str(ROOT / "backend")
    environment["NETFORGE_F09D3_ROOT"] = str(LAB_ROOT)
    environment["NETFORGE_F09D3_WRITE_DELAY"] = str(slow_writes)
    log = (EVIDENCE / f"{app.replace(':', '-')}-{port}.log").open("ab")
    try:
        process = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                app,
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--log-level",
                "warning",
            ],
            cwd=ROOT,
            env=environment,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    finally:
        log.close()
    PROCESSES.append(process)
    if CHILD_PID_LOG:
        with Path(CHILD_PID_LOG).open("a", encoding="utf-8") as stream:
            stream.write(f"{process.pid}\n")
    return process


async def restart_server(*, slow_writes: float = 0):
    global server_pid
    terminate(server_pid)
    await wait_unavailable(SERVER + "/health")
    process = spawn_uvicorn(
        "scripts.f09d3_lab_apps:server_app", 8000, slow_writes=slow_writes
    )
    server_pid = process.pid
    await wait_for(lambda: reachable(SERVER, "/health"), timeout=12)
    await wait_for(
        lambda: len(request_json(SERVER, "/nodes")[1]["nodes"]) == 2, timeout=15
    )


async def restart_agent_b():
    global agent_b_pid
    terminate(agent_b_pid)
    await wait_unavailable(AGENT_B + "/api/v1/health")
    process = spawn_uvicorn("scripts.f09d3_lab_apps:agent_b", 8002)
    agent_b_pid = process.pid
    await wait_for(lambda: reachable(AGENT_B, "/api/v1/health"), timeout=12)
    request_json(AGENT_B, "/api/v1/connect", "POST", {})
    await wait_for(
        lambda: (
            request_json(AGENT_B, "/api/v1/status")[1]["connection_state"] == "online"
        ),
        timeout=12,
    )


async def test_distributed_telemetry(browser: Browser):
    mac_b = node("f09-agent-b")["virtual_mac"]
    await send_ui(browser, FRONTEND_A, mac_b, "F09-D3 telemetry baseline")
    await wait_for(
        lambda: (
            request_json(SERVER, "/api/v1/telemetry")[1]["population"][
                "available_reports"
            ]
            == 2
        )
    )
    before_crc = request_json(AGENT_B, "/api/v1/metrics")[1]["metrics"]["crc_errors"]
    request_json(
        SERVER,
        "/api/v1/faults",
        "POST",
        {
            "fault_type": "corrupt_frame",
            "source_node_id": "f09-agent-a",
            "destination_node_id": "f09-agent-b",
            "frame_type": "DATA",
        },
        ADMIN_TOKEN,
    )
    await send_ui(browser, FRONTEND_A, mac_b, "F09-D3 corrupt then recover")
    await wait_for(
        lambda: (
            request_json(AGENT_B, "/api/v1/metrics")[1]["metrics"]["crc_errors"]
            > before_crc
        )
    )
    await wait_for(
        lambda: any(
            report["node_id"] == "f09-agent-b"
            and report["metrics"]
            and report["metrics"]["crc_errors"] > before_crc
            for report in request_json(SERVER, "/api/v1/telemetry")[1]["reports"]
        )
    )
    await navigate(browser, FRONTEND_A, "/server/metrics")
    text = await browser.wait_text("Telemetría distribuida por Agente", timeout=12)
    assert "f09-agent-a" in text and "f09-agent-b" in text
    assert (
        "Observado directamente por Server" in text
        and "Agregado reportado por Agents" in text
    )
    await browser.screenshot("f09-d3-distributed-telemetry.png")
    print("PASS test_server_ui_distributed_telemetry_reflects_real_agent_metrics")


async def test_freshness(browser: Browser):
    old_session = request_json(AGENT_A, "/api/v1/status")[1]["session_id"]
    agent_a_pid = int(os.environ["NETFORGE_F09_AGENT_A_PID"])
    os.kill(agent_a_pid, signal.SIGSTOP)
    try:
        await wait_for(
            lambda: (
                next(
                    report
                    for report in request_json(SERVER, "/api/v1/telemetry")[1][
                        "reports"
                    ]
                    if report["session_id"] == old_session
                )["status"]
                == "STALE"
            ),
            timeout=8,
        )
        await browser.wait_text("STALE", timeout=8)
    finally:
        os.kill(agent_a_pid, signal.SIGCONT)
    request_json(AGENT_A, "/api/v1/disconnect", "POST", {})
    await wait_for(
        lambda: (
            next(
                report
                for report in request_json(SERVER, "/api/v1/telemetry")[1]["reports"]
                if report["session_id"] == old_session
            )["status"]
            == "OFFLINE"
        ),
        timeout=8,
    )
    request_json(AGENT_A, "/api/v1/connect", "POST", {})
    await wait_for(
        lambda: (
            request_json(AGENT_A, "/api/v1/status")[1]["connection_state"] == "online"
        )
    )
    new_session = request_json(AGENT_A, "/api/v1/status")[1]["session_id"]
    assert new_session != old_session
    await wait_for(
        lambda: any(
            report["session_id"] == new_session and report["status"] == "AVAILABLE"
            for report in request_json(SERVER, "/api/v1/telemetry")[1]["reports"]
        )
    )
    await browser.screenshot("f09-d3-telemetry-freshness.png")
    print("PASS test_server_ui_telemetry_freshness_and_session_recovery")


async def test_server_restart_history(browser: Browser):
    prior_sessions = {item["session_id"] for item in history("sessions")["items"]}
    assert prior_sessions
    await restart_server()
    restored = history("sessions")
    assert prior_sessions.intersection(item["session_id"] for item in restored["items"])
    await navigate(browser, FRONTEND_A, "/server/history")
    text = await browser.wait_text("Historial persistente (SQLite)", timeout=12)
    assert "sessions" in text and "No se sustituyen filas históricas ficticias" not in text
    await set_control(browser, "history-page-size", "25")
    await set_control(browser, "history-category", "events")
    await asyncio.sleep(0.8)
    assert await evaluate(
        browser,
        "document.querySelectorAll('[data-testid=history-table] tbody tr').length > 0",
    )
    await browser.screenshot("f09-d3-history-after-server-restart.png")
    print("PASS test_server_ui_historical_data_survives_restart")


async def test_agent_restart_download(browser: Browser):
    UPLOAD.write_bytes(bytes((index * 29 + 11) % 256 for index in range(10 * 1024)))
    mac_b = node("f09-agent-b")["virtual_mac"]
    await navigate(browser, FRONTEND_A, "/agent/transfers")
    await set_control(browser, "transfer-destination", mac_b)
    await set_file(browser, "transfer-file", UPLOAD)
    await click(browser, "transfer-upload")
    incoming = await wait_for(
        lambda: next(
            (
                item
                for item in request_json(AGENT_B, "/api/v1/transfers")[1]["transfers"]
                if item["filename"] == UPLOAD.name and item["status"] == "COMPLETED"
            ),
            None,
        ),
        timeout=30,
    )
    transfer_id = incoming["transfer_id"]
    expected_sha = hashlib.sha256(UPLOAD.read_bytes()).hexdigest()
    await restart_agent_b()
    await navigate(browser, FRONTEND_B, "/agent/transfers")
    await browser.wait_text(transfer_id, timeout=12)
    downloaded = DOWNLOADS / UPLOAD.name
    downloaded.unlink(missing_ok=True)
    await click(browser, f"persistent-download-{transfer_id}")
    await wait_for(downloaded.exists)
    downloaded_sha = hashlib.sha256(downloaded.read_bytes()).hexdigest()
    assert downloaded_sha == expected_sha
    published = LAB_ROOT / "f09-agent-b" / "received" / UPLOAD.name
    assert published.exists()
    published.write_bytes(b"modified")
    await click(browser, f"persistent-download-{transfer_id}")
    await browser.wait_text("El backend respondió con HTTP 404", timeout=8)
    assert await evaluate(
        browser,
        f"document.querySelector('[data-testid={json.dumps(f'persistent-download-{transfer_id}')}').disabled",
    )
    await browser.screenshot("f09-d3-agent-history-download.png")
    print(
        f"PASS test_agent_ui_historical_transfer_download_survives_restart SHA256={expected_sha}"
    )


async def test_persistence_health(browser: Browser):
    await navigate(browser, FRONTEND_A, "/server/metrics")
    await browser.wait_text("Persistencia SQLite · Servidor")
    assert "Saludable" in await browser.text()
    await restart_server(slow_writes=0.25)
    mac_b = node("f09-agent-b")["virtual_mac"]
    for index in range(18):
        request_json(
            AGENT_A,
            "/api/v1/messages",
            "POST",
            {
                "destination_mac": mac_b,
                "content": f"F09-D3 persistence pressure {index}",
            },
        )
    await wait_for(
        lambda: (
            request_json(SERVER, "/api/v1/metrics")[1]["persistence"]["records_dropped"]
            > 0
        ),
        timeout=15,
    )
    await browser.wait_text("Degradada", timeout=12)
    assert "f09-agent-a" in await browser.text()
    await navigate(browser, FRONTEND_A, "/server/history")
    text = await browser.wait_text("Historial persistente (SQLite)")
    assert "MODO DEMO" not in text
    await restart_server()
    await navigate(browser, FRONTEND_A, "/server/metrics")
    await browser.wait_text("Saludable", timeout=12)
    await browser.screenshot("f09-d3-persistence-health-recovered.png")
    print("PASS test_ui_persistence_health_and_history_errors_are_visible")


async def main():
    LAB_ROOT.mkdir(parents=True, exist_ok=True)
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    TEMP_ROOT.mkdir(parents=True, exist_ok=True)
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    for agent in (AGENT_A, AGENT_B):
        request_json(agent, "/api/v1/disconnect", "POST", {})
        request_json(agent, "/api/v1/connect", "POST", {})
    await wait_for(
        lambda: (
            request_json(SERVER, "/api/v1/telemetry")[1]["population"][
                "available_reports"
            ]
            == 2
        ),
        timeout=12,
    )
    targets = http_json(DEBUG)
    page = next(target for target in targets if target["type"] == "page")
    async with Browser(page["webSocketDebuggerUrl"]) as browser:
        await browser.call(
            "Browser.setDownloadBehavior",
            {"behavior": "allow", "downloadPath": str(DOWNLOADS)},
        )
        await test_distributed_telemetry(browser)
        await test_freshness(browser)
        await test_server_restart_history(browser)
        await test_agent_restart_download(browser)
        await test_persistence_health(browser)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    finally:
        for process in PROCESSES:
            if process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                if process.poll() is None:
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                process.wait(timeout=3)
