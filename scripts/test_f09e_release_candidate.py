"""Integrated F09-E acceptance sequence against an already-running RC lab."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import signal
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path

import test_f09_frontend_browser as browser_helpers
import test_f09b_server_dashboard as f09b
import test_f09c_agent_dashboard as f09c
from test_f09_frontend_browser import Browser, http_json

__test__ = False

ROOT = Path(__file__).resolve().parents[1]
LAB_ROOT = Path(os.environ["NETFORGE_F09E_ROOT"])
EVIDENCE = Path(os.environ["NETFORGE_F09E_EVIDENCE"])
DOWNLOADS = EVIDENCE / "downloads"
SERVER = "http://127.0.0.1:8000"
AGENT_A = "http://127.0.0.1:8001"
AGENT_B = "http://127.0.0.1:8002"
FRONTEND_A = "http://127.0.0.1:5173"
FRONTEND_B = "http://127.0.0.1:5174"
ADMIN_TOKEN = os.environ.get("NETFORGE_ADMIN_TOKEN", "f09e-browser-admin")
server_pid = int(os.environ["NETFORGE_F09_SERVER_PID"])
agent_a_pid = int(os.environ["NETFORGE_F09_AGENT_A_PID"])
agent_b_pid = int(os.environ["NETFORGE_F09_AGENT_B_PID"])
spawned: list[subprocess.Popen] = []
child_pid_log = os.environ.get("NETFORGE_BROWSER_CHILD_PIDS")
results: list[dict[str, object]] = []
artifacts: dict[str, object] = {}


def request_json(
    base: str,
    path: str,
    method: str = "GET",
    body: dict | None = None,
    token: str | None = None,
):
    raw = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(base + path, data=raw, method=method)
    if raw is not None:
        request.add_header("content-type", "application/json")
    if token:
        request.add_header("X-NetForge-Admin-Token", token)
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)


def reachable(base: str, path: str) -> bool:
    try:
        return request_json(base, path)[0] == 200
    except (OSError, urllib.error.URLError):
        return False


async def wait_for(predicate: Callable[[], object], timeout: float = 20):
    async with asyncio.timeout(timeout):
        while True:
            value = await asyncio.to_thread(predicate)
            if value:
                return value
            await asyncio.sleep(0.15)


async def wait_unavailable(url: str):
    async with asyncio.timeout(10):
        while True:
            try:
                await asyncio.to_thread(urllib.request.urlopen, url, None, 0.25)
            except (OSError, urllib.error.URLError):
                return
            await asyncio.sleep(0.1)


def terminate(pid: int):
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return


def spawn_uvicorn(app: str, port: int):
    environment = os.environ.copy()
    environment["PYTHONPATH"] = str(ROOT / "backend")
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
    spawned.append(process)
    if child_pid_log:
        with Path(child_pid_log).open("a", encoding="utf-8") as stream:
            stream.write(f"{process.pid}\n")
    return process


async def restart_server():
    global server_pid
    for base in (AGENT_A, AGENT_B):
        request_json(base, "/api/v1/disconnect", "POST", {})
    terminate(server_pid)
    await wait_unavailable(SERVER + "/health")
    process = spawn_uvicorn("scripts.f09e_lab_apps:server_app", 8000)
    server_pid = process.pid
    await wait_for(lambda: reachable(SERVER, "/health"))
    for base in (AGENT_A, AGENT_B):
        request_json(base, "/api/v1/connect", "POST", {})
    await wait_for(lambda: len(request_json(SERVER, "/nodes")[1]["nodes"]) == 2)


async def restart_agent_b():
    global agent_b_pid
    request_json(AGENT_B, "/api/v1/disconnect", "POST", {})
    terminate(agent_b_pid)
    await wait_unavailable(AGENT_B + "/api/v1/health")
    process = spawn_uvicorn("scripts.f09e_lab_apps:agent_b", 8002)
    agent_b_pid = process.pid
    await wait_for(lambda: reachable(AGENT_B, "/api/v1/health"))
    request_json(AGENT_B, "/api/v1/connect", "POST", {})
    await wait_for(
        lambda: (
            request_json(AGENT_B, "/api/v1/status")[1]["connection_state"] == "online"
        )
    )


def nodes():
    return request_json(SERVER, "/nodes")[1]["nodes"]


def node(node_id: str):
    return next(item for item in nodes() if item["node_id"] == node_id)


def agent_metrics(base: str):
    return request_json(base, "/api/v1/metrics")[1]["metrics"]


async def scenario_start(browser: Browser):
    registered = nodes()
    assert {item["node_id"] for item in registered} == {
        "f09-agent-a",
        "f09-agent-b",
    }
    assert len({item["session_id"] for item in registered}) == 2
    assert all(item["vlan_id"] == 10 for item in registered)
    await wait_for(
        lambda: (
            request_json(SERVER, "/api/v1/telemetry")[1]["population"][
                "available_reports"
            ]
            == 2
        )
    )
    await browser.navigate("/server/topology")
    text = await browser.wait_text("f09-agent-b")
    assert "f09-agent-a" in text and "MODO DEMO" not in text
    await browser.screenshot("01-start-topology.png")
    await browser.navigate("/server/metrics")
    telemetry_text = await browser.wait_text("Telemetría distribuida por Agente")
    assert "AVAILABLE" in telemetry_text
    await browser.screenshot("01-start-telemetry.png")
    return {"sessions": [item["session_id"] for item in registered], "vlan": 10}


async def scenario_switching(browser: Browser):
    await f09b.test_topology_and_mac(browser)
    mac_a = node("f09-agent-a")["virtual_mac"]
    mac_b = node("f09-agent-b")["virtual_mac"]
    learn_payload = "F09-E learn B"
    forward_payload = "F09-E selective forwarding"

    def ready(base: str, destination: str):
        nodes_status, nodes_response = request_json(base, "/api/v1/nodes")
        current = request_json(base, "/api/v1/snapshot")[1]
        peer = next(
            (
                item
                for item in nodes_response.get("nodes", [])
                if item["virtual_mac"] == destination
            ),
            None,
        )
        active = [
            item
            for item in current["transmissions"]
            if item["state"] in {"waiting_ack", "retransmitting"}
        ]
        return (
            nodes_status == 200
            and current["connection_state"] == "online"
            and peer is not None
            and peer["status"] == "online"
            and peer["vlan_id"] == current["vlan_id"]
            and not active
        )

    async def wait_ready(base: str, destination: str, label: str):
        try:
            await wait_for(lambda: ready(base, destination), timeout=12)
        except TimeoutError as error:
            nodes_status, nodes_response = request_json(base, "/api/v1/nodes")
            status_status, status_response = request_json(base, "/api/v1/status")
            snapshot_status, current = request_json(base, "/api/v1/snapshot")
            server_status, server_response = request_json(SERVER, "/nodes")

            def node_summary(item):
                return {
                    "node_id": item.get("node_id"),
                    "virtual_mac": item.get("virtual_mac"),
                    "vlan_id": item.get("vlan_id"),
                    "status": item.get("status"),
                    "session_id": item.get("session_id"),
                }

            diagnostic = {
                "peer_property": "GET /api/v1/nodes response.nodes",
                "nodes_http_status": nodes_status,
                "nodes_source": nodes_response.get("source"),
                "nodes": [
                    node_summary(item) for item in nodes_response.get("nodes", [])
                ],
                "status_http_status": status_status,
                "status": {
                    "connection_state": status_response.get("connection_state"),
                    "session_id": status_response.get("session_id"),
                    "vlan_id": status_response.get("vlan_id"),
                    "cached_known_nodes_count": len(
                        status_response.get("known_nodes", [])
                    ),
                    "last_error": status_response.get("last_error"),
                },
                "snapshot_http_status": snapshot_status,
                "snapshot": {
                    "connection_state": current.get("connection_state"),
                    "session_id": current.get("session_id"),
                    "vlan_id": current.get("vlan_id"),
                    "cached_known_nodes_count": len(current.get("known_nodes", [])),
                    "node_list_events": [
                        event
                        for event in current.get("events", [])
                        if "NODE_LIST" in event.get("category", "")
                    ][-5:],
                },
                "active_transmissions": [
                    {
                        "transmission_id": item.get("transmission_id"),
                        "destination_mac": item.get("destination_mac"),
                        "state": item.get("state"),
                    }
                    for item in current["transmissions"]
                    if item["state"] in {"waiting_ack", "retransmitting"}
                ],
                "server_nodes_http_status": server_status,
                "server_nodes": [
                    node_summary(item) for item in server_response.get("nodes", [])
                ],
            }
            raise AssertionError(
                f"{label} was not ready for UI messaging to {destination}: "
                f"{json.dumps(diagnostic, sort_keys=True)}"
            ) from error

    received_by_a = sum(
        item.get("payload_text") == learn_payload
        for item in request_json(AGENT_A, "/api/v1/snapshot")[1]["received_messages"]
    )
    await wait_ready(AGENT_B, mac_a, "Agent B")
    await f09c.send_ui(browser, FRONTEND_B, mac_a, learn_payload)
    await wait_for(
        lambda: (
            sum(
                item.get("payload_text") == learn_payload
                for item in request_json(AGENT_A, "/api/v1/snapshot")[1][
                    "received_messages"
                ]
            )
            == received_by_a + 1
        )
    )

    received_by_b = sum(
        item.get("payload_text") == forward_payload
        for item in request_json(AGENT_B, "/api/v1/snapshot")[1]["received_messages"]
    )
    await wait_ready(AGENT_A, mac_b, "Agent A")
    await f09c.send_ui(browser, FRONTEND_A, mac_b, forward_payload)
    await wait_for(
        lambda: (
            sum(
                item.get("payload_text") == forward_payload
                for item in request_json(AGENT_B, "/api/v1/snapshot")[1][
                    "received_messages"
                ]
            )
            == received_by_b + 1
        )
    )
    snapshot = request_json(SERVER, "/snapshot")[1]
    flood_observed = any(
        event["category"] == "FRAME_FLOODED"
        and event["details"].get("source_mac") == mac_b
        and event["details"].get("destination_mac") == mac_a
        for event in snapshot["events"]
    )
    forward_observed = any(
        event["category"] == "FRAME_FORWARDED"
        and event["details"].get("source_mac") == mac_a
        and event["details"].get("destination_mac") == mac_b
        for event in snapshot["events"]
    )
    assert flood_observed and forward_observed
    learned_macs = {
        entry["mac"]
        for entry in request_json(SERVER, "/api/v1/mac-table")[1]["entries"]
    }
    assert {mac_a, mac_b}.issubset(learned_macs)
    await browser.call("Page.navigate", {"url": FRONTEND_A + "/server/traffic"})
    await browser.wait_text("FRAME_FORWARDED")
    await browser.screenshot("02-switching-traffic.png")
    return {
        "mac_entries": len(learned_macs),
        "flood_observed": flood_observed,
        "forward_observed": forward_observed,
        "bidirectional_application_delivery": True,
    }


async def scenario_vlan(browser: Browser):
    before = agent_metrics(AGENT_A)["failed_transmissions"]
    before_delivered = agent_metrics(AGENT_A)["delivered_transmissions"]
    await f09b.test_vlan(browser)
    after = agent_metrics(AGENT_A)["failed_transmissions"]
    await wait_for(
        lambda: agent_metrics(AGENT_A)["delivered_transmissions"] > before_delivered
    )
    incompatible_deliveries = sum(
        item.get("payload_text") == "F09-B must not cross VLANs"
        for item in request_json(AGENT_B, "/api/v1/snapshot")[1]["received_messages"]
    )
    assert incompatible_deliveries == 0
    assert after > before and node("f09-agent-b")["vlan_id"] == 10
    return {
        "controlled_failures": after - before,
        "restored_vlan": 10,
        "communication_recovered": True,
    }


async def scenario_arq_crc(browser: Browser):
    payload = "F09-B real ACK drop"
    before_delivery = sum(
        item.get("payload_text") == payload
        for item in request_json(AGENT_B, "/api/v1/snapshot")[1]["received_messages"]
    )
    before_retry = agent_metrics(AGENT_A)["retransmissions"]
    await f09b.test_faults(browser)
    after_retry = agent_metrics(AGENT_A)["retransmissions"]
    after_delivery = sum(
        item.get("payload_text") == payload
        for item in request_json(AGENT_B, "/api/v1/snapshot")[1]["received_messages"]
    )
    assert after_retry > before_retry and after_delivery == before_delivery + 1
    before_crc = agent_metrics(AGENT_B)["crc_errors"]
    await f09c.test_frames_metrics(browser)
    after_crc = agent_metrics(AGENT_B)["crc_errors"]
    assert after_crc > before_crc
    await wait_for(
        lambda: (
            (reports := request_json(SERVER, "/api/v1/telemetry")[1]["reports"])
            and next(
                report for report in reports if report["node_id"] == "f09-agent-a"
            )["metrics"]["retransmissions"]
            >= after_retry
            and next(
                report for report in reports if report["node_id"] == "f09-agent-b"
            )["metrics"]["crc_errors"]
            >= after_crc
        )
    )
    event_categories = {
        event["category"] for event in request_json(SERVER, "/snapshot")[1]["events"]
    }
    assert "FAULT_ACK_DROPPED" in event_categories
    assert "FAULT_FRAME_CORRUPTED" in event_categories
    return {
        "retransmissions_delta": after_retry - before_retry,
        "crc_errors_delta": after_crc - before_crc,
        "application_deliveries": after_delivery - before_delivery,
        "last_rtt_ms": agent_metrics(AGENT_A).get("last_rtt_ms"),
    }


def set_condition(identifier: str, source: str, destination: str, latency_ms: float):
    status, payload = request_json(
        SERVER,
        "/api/v1/network-conditions",
        "PUT",
        {
            "condition_id": identifier,
            "source_node_id": source,
            "destination_node_id": destination,
            "latency_ms": latency_ms,
            "jitter_ms": 0,
            "packet_loss": 0,
            "bit_error_rate": 0,
        },
        ADMIN_TOKEN,
    )
    assert status == 200, payload


def delete_condition(identifier: str):
    status, payload = request_json(
        SERVER,
        f"/api/v1/network-conditions?condition_id={identifier}",
        "DELETE",
        token=ADMIN_TOKEN,
    )
    assert status == 200, payload


async def transfer_from_ui(
    browser: Browser, path: Path, *, expect_progress: bool = False
):
    mac_b = node("f09-agent-b")["virtual_mac"]
    await f09c.navigate(browser, FRONTEND_A, "/agent/transfers")
    await f09c.set_control(browser, "transfer-destination", mac_b)
    await f09c.set_file(browser, "transfer-file", path)
    await f09c.click(browser, "transfer-upload")
    progress_observed = False
    if expect_progress:
        await browser.wait_text("TRANSFERRING", timeout=8)
        progress_observed = True
    outgoing = await wait_for(
        lambda: next(
            (
                item
                for item in request_json(AGENT_A, "/api/v1/transfers")[1]["transfers"]
                if item["filename"] == path.name and item["status"] == "COMPLETED"
            ),
            None,
        ),
        timeout=40,
    )
    incoming = await wait_for(
        lambda: next(
            (
                item
                for item in request_json(AGENT_B, "/api/v1/transfers")[1]["transfers"]
                if item["filename"] == path.name and item["status"] == "COMPLETED"
            ),
            None,
        ),
        timeout=15,
    )
    await f09c.navigate(browser, FRONTEND_B, "/agent/transfers")
    await browser.wait_text(path.name)
    downloaded = DOWNLOADS / path.name
    downloaded.unlink(missing_ok=True)
    await f09c.click(browser, f"download-{incoming['transfer_id']}")
    await wait_for(downloaded.exists)
    original_sha = hashlib.sha256(path.read_bytes()).hexdigest()
    downloaded_sha = hashlib.sha256(downloaded.read_bytes()).hexdigest()
    assert downloaded.read_bytes() == path.read_bytes()
    assert original_sha == downloaded_sha
    return outgoing, incoming, original_sha, progress_observed


async def scenario_transfer(browser: Browser):
    baseline_file = EVIDENCE / "baseline-10k.bin"
    latency_file = EVIDENCE / "latency-10k.bin"
    content = bytes((index * 37 + 19) % 256 for index in range(10 * 1024))
    baseline_file.write_bytes(content)
    latency_file.write_bytes(content)
    baseline, baseline_incoming, baseline_sha, _ = await transfer_from_ui(
        browser, baseline_file
    )
    set_condition("f09e-a-b", "f09-agent-a", "f09-agent-b", 100)
    set_condition("f09e-b-a", "f09-agent-b", "f09-agent-a", 100)
    try:
        latency, _, latency_sha, progress_observed = await transfer_from_ui(
            browser, latency_file, expect_progress=True
        )
    finally:
        delete_condition("f09e-a-b")
        delete_condition("f09e-b-a")
    assert baseline_sha == latency_sha
    assert progress_observed
    assert latency["duration_ms"] > baseline["duration_ms"]
    assert latency["goodput_bytes_per_second"] < baseline["goodput_bytes_per_second"]
    await browser.screenshot("05-transfer-performance.png")
    artifacts.update(
        {
            "verified_transfer_id": baseline_incoming["transfer_id"],
            "verified_filename": baseline_file.name,
            "verified_sha256": baseline_sha,
        }
    )
    return {
        "sha256": baseline_sha,
        "baseline_duration_ms": baseline["duration_ms"],
        "baseline_goodput_Bps": baseline["goodput_bytes_per_second"],
        "latency_duration_ms": latency["duration_ms"],
        "latency_goodput_Bps": latency["goodput_bytes_per_second"],
        "latency_each_direction_ms": 100,
        "active_progress_observed": progress_observed,
    }


async def scenario_persistence(browser: Browser):
    old_sessions = {item["session_id"] for item in nodes()}
    await wait_for(
        lambda: old_sessions.issubset(
            {
                item["session_id"]
                for item in request_json(SERVER, "/api/v1/history/sessions?limit=200")[
                    1
                ]["items"]
            }
        )
    )
    await restart_server()
    current_sessions = {item["session_id"] for item in nodes()}
    assert old_sessions.isdisjoint(current_sessions)
    history = request_json(SERVER, "/api/v1/history/sessions")[1]["items"]
    assert old_sessions.intersection(item["session_id"] for item in history)
    await browser.call("Page.navigate", {"url": FRONTEND_A + "/server/history"})
    await browser.wait_text("Historial persistente (SQLite)")
    await browser.screenshot("06-server-history-restart.png")

    transfer_id = str(artifacts["verified_transfer_id"])
    filename = str(artifacts["verified_filename"])
    expected_sha = str(artifacts["verified_sha256"])
    await wait_for(
        lambda: any(
            item["transfer_id"] == transfer_id
            for item in request_json(
                AGENT_B,
                f"/api/v1/history/transfers?transfer_id={transfer_id}",
            )[1]["items"]
        )
    )
    await restart_agent_b()
    await f09c.navigate(browser, FRONTEND_B, "/agent/transfers")
    await browser.wait_text(transfer_id)
    downloaded = DOWNLOADS / filename
    downloaded.unlink(missing_ok=True)
    await f09c.click(browser, f"persistent-download-{transfer_id}")
    await wait_for(downloaded.exists)
    restored_sha = hashlib.sha256(downloaded.read_bytes()).hexdigest()
    assert restored_sha == expected_sha
    await browser.screenshot("06-agent-history-download.png")
    return {
        "old_sessions_restored_as_live": False,
        "historical_sessions": len(history),
        "transfer_id": transfer_id,
        "sha256_after_restart": restored_sha,
    }


async def scenario_recovery(browser: Browser):
    os.kill(agent_a_pid, signal.SIGSTOP)
    try:
        await browser.call("Page.navigate", {"url": FRONTEND_A + "/agent"})
        text = await browser.wait_text("API Agent: Error", timeout=12)
        assert "MODO DEMO" not in text
        await browser.screenshot("07-agent-backend-unavailable.png")
    finally:
        try:
            os.kill(agent_a_pid, signal.SIGCONT)
        except ProcessLookupError:
            pass
    await browser.wait_text("API Agent: Conectado", timeout=12)
    await browser.screenshot("07-agent-backend-recovered.png")
    return {"frontend_recovered": True, "fixtures_used": False}


async def run_scenario(
    number: int,
    name: str,
    operation: Callable[[Browser], Awaitable[dict[str, object]]],
    browser: Browser,
):
    started = time.monotonic()
    record: dict[str, object] = {"scenario": number, "name": name}
    try:
        record["details"] = await operation(browser)
        record["status"] = "PASS"
    except Exception as error:  # noqa: BLE001 - report every acceptance failure
        record["status"] = "FAIL"
        record["error"] = f"{type(error).__name__}: {error}"
        record["traceback"] = traceback.format_exc()
    record["duration_seconds"] = round(time.monotonic() - started, 3)
    results.append(record)


def write_report():
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    report = {
        "schema_version": 1,
        "generated_at": datetime.now(UTC).isoformat(),
        "environment": "logical loopback; not a physical WLAN measurement",
        "results": results,
        "artifacts": artifacts,
    }
    (EVIDENCE / "results.json").write_text(
        json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    lines = [
        "# NetForge F09-E acceptance report",
        "",
        "> Logical loopback evidence. These values are not physical WLAN measurements.",
        "",
        "| # | Scenario | Result | Duration |",
        "|---:|---|---|---:|",
    ]
    for item in results:
        lines.append(
            f"| {item['scenario']} | {item['name']} | {item['status']} | "
            f"{item['duration_seconds']} s |"
        )
    lines.extend(["", "Full structured measurements: `results.json`.", ""])
    (EVIDENCE / "report.md").write_text("\n".join(lines), encoding="utf-8")


async def main():
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    browser_helpers.EVIDENCE = EVIDENCE
    f09c.DOWNLOADS = DOWNLOADS
    f09c.TOKEN = ADMIN_TOKEN
    targets = http_json(browser_helpers.DEBUG)
    page = next(target for target in targets if target["type"] == "page")
    scenarios = [
        (1, "Start and connection", scenario_start),
        (2, "Switching and MAC learning", scenario_switching),
        (3, "VLAN isolation", scenario_vlan),
        (4, "ARQ, CRC and telemetry correlation", scenario_arq_crc),
        (5, "File transfer and latency", scenario_transfer),
        (6, "SQLite restart recovery", scenario_persistence),
        (7, "Backend recovery and close readiness", scenario_recovery),
    ]
    async with Browser(page["webSocketDebuggerUrl"]) as browser:
        await browser.call(
            "Browser.setDownloadBehavior",
            {"behavior": "allow", "downloadPath": str(DOWNLOADS)},
        )
        for number, name, operation in scenarios:
            await run_scenario(number, name, operation, browser)
    write_report()
    if any(item["status"] != "PASS" for item in results):
        raise SystemExit(1)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    finally:
        write_report()
        for process in spawned:
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=3)
