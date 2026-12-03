"""Real Chrome interoperability scenarios for the F09-W2 Browser Agent."""

from __future__ import annotations

import asyncio
import inspect
import json
import os
import traceback
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from test_f09_frontend_browser import DEBUG, Browser, http_json

__test__ = False

SERVER = "http://127.0.0.1:8000"
NATIVE = "http://127.0.0.1:8001"
HARNESS = "/browser-agent-harness.html"
ADMIN_TOKEN = os.environ.get("NETFORGE_ADMIN_TOKEN", "f09w2-browser-admin")
EVIDENCE = Path(os.environ["NETFORGE_F09W2_EVIDENCE"])
BROWSER_A = "browser-a"
BROWSER_B = "browser-b"
NODE_A = "BROWSER-A"
NODE_B = "BROWSER-B"
MAC_A = "02:4E:46:00:10:01"
MAC_B = "02:4E:46:00:10:02"
NATIVE_NODE = "NATIVE-A"
NATIVE_MAC = "02:4E:46:00:00:01"
SCENARIO_NAMES = (
    "browser_to_native",
    "native_to_browser",
    "browser_to_browser",
    "ack_loss_retransmission",
    "crc_corruption_recovery",
    "vlan_isolation_recovery",
    "distributed_telemetry",
    "reconnect_new_session",
)
PRIVATE_MESSAGE_TEXTS = (
    "F09-W2 Browser to Native",
    "F09-W2 Native to Browser",
    "F09-W2 Browser to Browser",
    "F09-W2 dropped ACK unique delivery",
    "F09-W2 corrupt frame recovery",
    "F09-W2 must not cross VLAN",
    "F09-W2 VLAN restored",
)
results: list[dict[str, object]] = []


def request_json(
    base: str,
    path: str,
    method: str = "GET",
    body: dict[str, object] | None = None,
    *,
    admin: bool = False,
) -> tuple[int, dict[str, object]]:
    raw = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(base + path, data=raw, method=method)
    request.add_header("accept", "application/json")
    if raw is not None:
        request.add_header("content-type", "application/json")
    if admin:
        request.add_header("X-NetForge-Admin-Token", ADMIN_TOKEN)
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)


async def evaluate(browser: Browser, expression: str):
    result = await browser.call(
        "Runtime.evaluate",
        {
            "expression": expression,
            "returnByValue": True,
            "awaitPromise": True,
        },
    )
    if result.get("exceptionDetails"):
        raise AssertionError(result["exceptionDetails"])
    return result.get("result", {}).get("value")


async def harness_call(browser: Browser, method: str, *arguments: object):
    encoded = ", ".join(json.dumps(argument) for argument in arguments)
    return await evaluate(
        browser,
        f"window.netforgeBrowserHarness.{method}({encoded})",
    )


async def snapshot(browser: Browser, name: str) -> dict[str, object]:
    value = await harness_call(browser, "snapshot", name)
    if not isinstance(value, dict):
        raise TypeError(f"invalid harness snapshot for {name}: {value!r}")
    return value


async def wait_for(
    predicate: Callable[[], object],
    timeout: float = 15,
    description: str = "condition",
    diagnostics: Callable[[], object] | None = None,
):
    try:
        async with asyncio.timeout(timeout):
            while True:
                value = predicate()
                if inspect.isawaitable(value):
                    value = await value
                if value:
                    return value
                await asyncio.sleep(0.1)
    except TimeoutError as error:
        detail: object = None
        if diagnostics is not None:
            try:
                detail = diagnostics()
                if inspect.isawaitable(detail):
                    detail = await detail
            except Exception as diagnostic_error:  # noqa: BLE001 - preserve root timeout
                detail = {"diagnostic_error": repr(diagnostic_error)}
        suffix = (
            f"; diagnostics={json.dumps(detail, sort_keys=True, default=str)}"
            if detail is not None
            else ""
        )
        raise AssertionError(f"timed out waiting for {description}{suffix}") from error


async def server_nodes() -> list[dict[str, object]]:
    _, body = await asyncio.to_thread(request_json, SERVER, "/nodes")
    return body["nodes"]


async def native_snapshot() -> dict[str, object]:
    _, body = await asyncio.to_thread(request_json, NATIVE, "/api/v1/snapshot")
    return body


async def native_nodes() -> tuple[int, dict[str, object]]:
    return await asyncio.to_thread(request_json, NATIVE, "/api/v1/nodes")


async def native_metrics() -> dict[str, object]:
    _, body = await asyncio.to_thread(request_json, NATIVE, "/api/v1/metrics")
    return body["metrics"]


async def browser_ready_for(
    browser: Browser, name: str, peer_node: str, vlan_id: int = 10
) -> bool:
    state = await snapshot(browser, name)
    return state["connectionState"] == "CONNECTED" and any(
        peer["nodeId"] == peer_node
        and peer["vlanId"] == vlan_id
        and peer["status"] in {"online", "connected"}
        for peer in state["peers"]
    )


async def browser_discovery_diagnostics(
    browser: Browser, name: str
) -> dict[str, object]:
    state = await snapshot(browser, name)
    server_status, server_body = await asyncio.to_thread(request_json, SERVER, "/nodes")
    browser_probe = await evaluate(
        browser,
        """(async () => {
          try {
            const response = await fetch("http://127.0.0.1:8000/nodes", {
              headers: { Accept: "application/json" }
            });
            let body;
            try { body = await response.json(); }
            catch (error) { body = { parseError: String(error) }; }
            return {
              origin: location.origin,
              url: response.url,
              ok: response.ok,
              status: response.status,
              body
            };
          } catch (error) {
            return { origin: location.origin, ok: false, error: String(error) };
          }
        })()""",
    )
    discovery_events = [
        event
        for event in state.get("events", [])
        if event.get("type") in {"PEER_DISCOVERY_ERROR", "PEERS_UPDATED"}
    ][-10:]
    return {
        "property_used": "snapshot.peers",
        "connection_state": state.get("connectionState"),
        "connection_error": state.get("lastError"),
        "session": state.get("session"),
        "peer_discovery": state.get("peerDiscovery"),
        "peers": state.get("peers"),
        "pending_transmission": state.get("pendingTransmission"),
        "discovery_events": discovery_events,
        "server_nodes": {"status": server_status, "body": server_body},
        "browser_origin_nodes_fetch": browser_probe,
    }


async def native_discovery_diagnostics() -> dict[str, object]:
    nodes_status, nodes_body = await native_nodes()
    status_code, status_body = await asyncio.to_thread(
        request_json, NATIVE, "/api/v1/status"
    )
    server_status, server_body = await asyncio.to_thread(request_json, SERVER, "/nodes")
    return {
        "property_used": "GET /api/v1/nodes response.nodes",
        "native_nodes": {"status": nodes_status, "body": nodes_body},
        "native_status": {
            "status": status_code,
            "body": {
                key: status_body.get(key)
                for key in (
                    "connection_state",
                    "node_id",
                    "virtual_mac",
                    "session_id",
                    "vlan_id",
                    "server_url",
                    "last_error",
                    "known_nodes",
                )
            },
        },
        "server_nodes": {"status": server_status, "body": server_body},
    }


async def runtime_diagnostics(
    browser: Browser, name: str = BROWSER_A
) -> dict[str, object]:
    browser_state = await snapshot(browser, name)
    native_state = await native_snapshot()
    faults_status, faults = await asyncio.to_thread(
        request_json, SERVER, "/api/v1/faults"
    )
    return {
        "browser": {
            "connection_state": browser_state.get("connectionState"),
            "session": browser_state.get("session"),
            "peer_discovery": browser_state.get("peerDiscovery"),
            "peers": browser_state.get("peers"),
            "pending_transmission": browser_state.get("pendingTransmission"),
            "transmissions": browser_state.get("transmissions"),
            "metrics": browser_state.get("metrics"),
            "received_message_count": len(browser_state.get("receivedMessages", [])),
            "recent_events": browser_state.get("events", [])[-20:],
        },
        "native": {
            "connection_state": native_state.get("connection_state"),
            "session_id": native_state.get("session_id"),
            "vlan_id": native_state.get("vlan_id"),
            "known_nodes": native_state.get("known_nodes"),
            "metrics": native_state.get("metrics"),
            "received_message_count": len(native_state.get("received_messages", [])),
            "transmissions": [
                {key: value for key, value in item.items() if key != "payload_text"}
                for item in native_state.get("transmissions", [])
            ],
        },
        "server_faults": {"status": faults_status, "body": faults},
    }


async def native_ready_for(node_id: str) -> bool:
    status, body = await native_nodes()
    return status == 200 and any(
        node.get("node_id") == node_id and node.get("status") in {"online", "connected"}
        for node in body.get("nodes", [])
    )


def native_message_count(state: dict[str, object], content: str) -> int:
    return sum(
        item.get("payload_text") == content for item in state["received_messages"]
    )


async def create_and_connect(
    browser: Browser, name: str, node_id: str, virtual_mac: str
) -> dict[str, object]:
    await harness_call(
        browser,
        "create",
        {
            "name": name,
            "nodeId": node_id,
            "virtualMac": virtual_mac,
            "serverWebSocketUrl": "ws://127.0.0.1:8000/ws",
            "serverRestUrl": SERVER,
        },
    )
    connected = await harness_call(browser, "connect", name)
    assert connected["connectionState"] == "CONNECTED"
    return connected


async def scenario_browser_to_native(browser: Browser) -> None:
    await create_and_connect(browser, BROWSER_A, NODE_A, MAC_A)
    await wait_for(
        lambda: browser_ready_for(browser, BROWSER_A, NATIVE_NODE),
        description="Browser A discovery of Native Agent",
        diagnostics=lambda: browser_discovery_diagnostics(browser, BROWSER_A),
    )
    content = "F09-W2 Browser to Native"
    sent = await harness_call(browser, "send", BROWSER_A, NATIVE_MAC, content)
    transmission_id = sent["pendingTransmission"]["transmissionId"]
    await wait_for(
        lambda: delivered(browser, BROWSER_A, transmission_id),
        description="Browser-to-Native validated ACK",
        diagnostics=lambda: runtime_diagnostics(browser),
    )
    await wait_for(
        lambda: native_received(content),
        description="Native application delivery",
        diagnostics=lambda: runtime_diagnostics(browser),
    )
    await browser.screenshot("01-browser-to-native.png")


async def delivered(browser: Browser, name: str, transmission_id: str) -> bool:
    state = await snapshot(browser, name)
    return any(
        item["transmissionId"] == transmission_id and item["state"] == "DELIVERED"
        for item in state["transmissions"]
    )


async def native_received(content: str) -> bool:
    return native_message_count(await native_snapshot(), content) == 1


async def scenario_native_to_browser(browser: Browser) -> None:
    content = "F09-W2 Native to Browser"
    await wait_for(
        lambda: native_ready_for(NODE_A),
        description="Native Agent discovery of Browser A",
        diagnostics=native_discovery_diagnostics,
    )
    status, response = await asyncio.to_thread(
        request_json,
        NATIVE,
        "/api/v1/messages",
        "POST",
        {"destination_mac": MAC_A, "content": content},
    )
    if status != 200:
        raise AssertionError(
            f"Native POST /api/v1/messages returned HTTP {status}: {response}"
        )
    transmission = response.get("transmission")
    if not isinstance(transmission, dict):
        raise TypeError(
            "Native POST /api/v1/messages response is missing object field "
            f"'transmission': {response}"
        )
    transmission_id = transmission.get("transmission_id")
    if not isinstance(transmission_id, str) or not transmission_id:
        raise TypeError(
            "Native POST /api/v1/messages response transmission is missing "
            f"'transmission_id': {transmission}"
        )
    await wait_for(
        lambda: browser_received(browser, BROWSER_A, content),
        description="Native-to-Browser application delivery",
        diagnostics=lambda: runtime_diagnostics(browser),
    )

    async def native_delivered() -> bool:
        code, item = await asyncio.to_thread(
            request_json,
            NATIVE,
            f"/api/v1/transmissions/{transmission_id}",
        )
        return code == 200 and item["state"] == "delivered"

    await wait_for(
        native_delivered,
        description="Native validated Browser ACK",
        diagnostics=lambda: runtime_diagnostics(browser),
    )
    await browser.screenshot("02-native-to-browser.png")


async def browser_received(browser: Browser, name: str, content: str) -> bool:
    state = await snapshot(browser, name)
    return sum(message["text"] == content for message in state["receivedMessages"]) == 1


async def scenario_browser_to_browser(browser: Browser) -> None:
    await create_and_connect(browser, BROWSER_B, NODE_B, MAC_B)
    await wait_for(
        lambda: browser_ready_for(browser, BROWSER_A, NODE_B),
        description="Browser A discovery of Browser B",
        diagnostics=lambda: browser_discovery_diagnostics(browser, BROWSER_A),
    )
    await wait_for(
        lambda: browser_ready_for(browser, BROWSER_B, NODE_A),
        description="Browser B discovery of Browser A",
        diagnostics=lambda: browser_discovery_diagnostics(browser, BROWSER_B),
    )
    content = "F09-W2 Browser to Browser"
    sent = await harness_call(browser, "send", BROWSER_A, MAC_B, content)
    transmission_id = sent["pendingTransmission"]["transmissionId"]
    await wait_for(
        lambda: browser_received(browser, BROWSER_B, content),
        description="Browser-to-Browser application delivery",
        diagnostics=lambda: runtime_diagnostics(browser, BROWSER_B),
    )
    await wait_for(
        lambda: delivered(browser, BROWSER_A, transmission_id),
        description="Browser-to-Browser validated ACK",
        diagnostics=lambda: runtime_diagnostics(browser),
    )
    await browser.screenshot("03-browser-to-browser.png")


async def arm_fault(fault_type: str) -> dict[str, object]:
    # DROP_ACK filters use the confirmed DATA flow in the Server dispatcher:
    # the physical ACK travels Native -> Browser, but the rule remains A -> Native.
    source_node_id = NODE_A
    destination_node_id = NATIVE_NODE
    status, response = await asyncio.to_thread(
        request_json,
        SERVER,
        "/api/v1/faults",
        "POST",
        {
            "fault_type": fault_type,
            "source_node_id": source_node_id,
            "destination_node_id": destination_node_id,
            "frame_type": "DATA",
        },
        admin=True,
    )
    assert status == 200, response
    return response


async def cancel_fault(rule_id: str) -> None:
    status, response = await asyncio.to_thread(
        request_json,
        SERVER,
        f"/api/v1/faults/{rule_id}",
        "DELETE",
        admin=True,
    )
    if status != 200:
        raise AssertionError(
            f"failed to remove fault rule {rule_id}: HTTP {status}: {response}"
        )


async def fault_triggered(rule_id: str) -> bool:
    status, response = await asyncio.to_thread(request_json, SERVER, "/api/v1/faults")
    return status == 200 and any(
        rule["rule_id"] == rule_id and rule["status"] == "triggered"
        for rule in response["rules"]
    )


async def scenario_ack_loss(browser: Browser) -> None:
    await wait_for(
        lambda: browser_ready_for(browser, BROWSER_A, NATIVE_NODE),
        description="Browser A readiness before ACK-loss fault",
        diagnostics=lambda: browser_discovery_diagnostics(browser, BROWSER_A),
    )
    rule = await arm_fault("drop_ack")
    rule_id = rule.get("rule_id")
    if not isinstance(rule_id, str):
        raise TypeError(f"fault response is missing rule_id: {rule}")
    try:
        before = await snapshot(browser, BROWSER_A)
        content = "F09-W2 dropped ACK unique delivery"
        sent = await harness_call(browser, "send", BROWSER_A, NATIVE_MAC, content)
        transmission_id = sent["pendingTransmission"]["transmissionId"]

        async def retransmitted_and_delivered() -> bool:
            state = await snapshot(browser, BROWSER_A)
            return state["metrics"]["retransmissions"] > before["metrics"][
                "retransmissions"
            ] and any(
                item["transmissionId"] == transmission_id
                and item["state"] == "DELIVERED"
                for item in state["transmissions"]
            )

        await wait_for(
            retransmitted_and_delivered,
            timeout=20,
            description="retransmission after ACK loss",
            diagnostics=lambda: runtime_diagnostics(browser),
        )
        assert await fault_triggered(rule_id)
        native = await native_snapshot()
        assert native_message_count(native, content) == 1
        await browser.screenshot("04-ack-loss-retransmission.png")
    finally:
        await cancel_fault(rule_id)


async def scenario_crc_corruption(browser: Browser) -> None:
    await wait_for(
        lambda: browser_ready_for(browser, BROWSER_A, NATIVE_NODE),
        description="Browser A readiness before corruption fault",
        diagnostics=lambda: browser_discovery_diagnostics(browser, BROWSER_A),
    )
    before_native = await native_metrics()
    before_browser = await snapshot(browser, BROWSER_A)
    rule = await arm_fault("corrupt_frame")
    rule_id = rule.get("rule_id")
    if not isinstance(rule_id, str):
        raise TypeError(f"fault response is missing rule_id: {rule}")
    try:
        content = "F09-W2 corrupt frame recovery"
        sent = await harness_call(browser, "send", BROWSER_A, NATIVE_MAC, content)
        transmission_id = sent["pendingTransmission"]["transmissionId"]

        async def recovered() -> bool:
            metrics = await native_metrics()
            state = await snapshot(browser, BROWSER_A)
            return (
                metrics["crc_errors"] > before_native["crc_errors"]
                and state["metrics"]["retransmissions"]
                > before_browser["metrics"]["retransmissions"]
                and any(
                    item["transmissionId"] == transmission_id
                    and item["state"] == "DELIVERED"
                    for item in state["transmissions"]
                )
            )

        await wait_for(
            recovered,
            timeout=20,
            description="CRC recovery",
            diagnostics=lambda: runtime_diagnostics(browser),
        )
        assert await fault_triggered(rule_id)
        assert await native_received(content)
        await browser.screenshot("05-crc-recovery.png")
    finally:
        await cancel_fault(rule_id)


async def assign_native_vlan(vlan_id: int) -> None:
    status, response = await asyncio.to_thread(
        request_json,
        SERVER,
        f"/api/v1/nodes/{NATIVE_NODE}/vlan",
        "PUT",
        {"vlan_id": vlan_id},
        admin=True,
    )
    assert status == 200, response


async def scenario_vlan(browser: Browser) -> None:
    blocked_content = "F09-W2 must not cross VLAN"
    try:
        await assign_native_vlan(20)
        await wait_for(
            lambda: browser_ready_for(browser, BROWSER_A, NATIVE_NODE, 20),
            description="Browser discovery of Native VLAN 20",
            diagnostics=lambda: browser_discovery_diagnostics(browser, BROWSER_A),
        )
        outcome = await evaluate(
            browser,
            """(() => { try {
              window.netforgeBrowserHarness.send(
                "browser-a", "02:4E:46:00:00:01", "F09-W2 must not cross VLAN"
              );
              return { sent: true, error: null };
            } catch (error) {
              return { sent: false, error: String(error) };
            } })()""",
        )
        assert not outcome["sent"]
        assert "incompatible VLAN" in outcome["error"]
        assert native_message_count(await native_snapshot(), blocked_content) == 0
    finally:
        await assign_native_vlan(10)
    await wait_for(
        lambda: browser_ready_for(browser, BROWSER_A, NATIVE_NODE, 10),
        description="Browser discovery of restored VLAN 10",
        diagnostics=lambda: browser_discovery_diagnostics(browser, BROWSER_A),
    )
    restored = "F09-W2 VLAN restored"
    sent = await harness_call(browser, "send", BROWSER_A, NATIVE_MAC, restored)
    transmission_id = sent["pendingTransmission"]["transmissionId"]
    await wait_for(
        lambda: native_received(restored),
        description="delivery after VLAN recovery",
        diagnostics=lambda: runtime_diagnostics(browser),
    )
    await wait_for(
        lambda: delivered(browser, BROWSER_A, transmission_id),
        description="validated ACK after VLAN recovery",
        diagnostics=lambda: runtime_diagnostics(browser),
    )
    await browser.screenshot("06-vlan-isolation-recovery.png")


async def scenario_telemetry(browser: Browser) -> None:
    browser_state = await snapshot(browser, BROWSER_A)
    metric_names = (
        "original_transmissions",
        "total_attempts",
        "successful_transport_sends",
        "retransmissions",
        "timeouts",
        "acks_sent",
        "acks_received",
        "valid_acks",
        "rejected_acks",
        "duplicate_frames",
        "crc_errors",
        "delivered_transmissions",
        "failed_transmissions",
        "received_application_messages",
        "payload_bytes_transmitted",
        "payload_bytes_received",
        "nfp_bytes_transmitted",
        "nfp_bytes_received",
    )
    expected_metrics = {name: browser_state["metrics"][name] for name in metric_names}
    if (
        expected_metrics["original_transmissions"] == 0
        and expected_metrics["received_application_messages"] == 0
    ):
        raise AssertionError(
            "telemetry precondition failed: Browser A has no real message activity; "
            f"metrics={expected_metrics}"
        )

    async def telemetry_available():
        status, report = await asyncio.to_thread(
            request_json, SERVER, f"/api/v1/telemetry/{NODE_A}"
        )
        if status != 200 or report.get("status") != "AVAILABLE":
            return False
        metrics = report.get("metrics")
        if not isinstance(metrics, dict) or any(
            metrics.get(name) != value for name, value in expected_metrics.items()
        ):
            return False
        return report

    async def telemetry_diagnostics() -> dict[str, object]:
        status, report = await asyncio.to_thread(
            request_json, SERVER, f"/api/v1/telemetry/{NODE_A}"
        )
        current = await snapshot(browser, BROWSER_A)
        current_session = current.get("session")
        return {
            "server_status": status,
            "server_report": report,
            "expected_session_id": (
                current_session.get("sessionId")
                if isinstance(current_session, dict)
                else None
            ),
            "expected_metrics": expected_metrics,
            "browser_metrics": current.get("metrics"),
            "browser_telemetry_events": [
                event
                for event in current.get("events", [])
                if event.get("type") in {"TELEMETRY_SENT", "TELEMETRY_ERROR"}
            ][-10:],
        }

    report = await wait_for(
        telemetry_available,
        timeout=15,
        description="Browser Agent telemetry at Server",
        diagnostics=telemetry_diagnostics,
    )
    assert (
        report["session_id"]
        == (await snapshot(browser, BROWSER_A))["session"]["sessionId"]
    )
    assert report["process_instance_id"]
    forbidden_fields = {
        "payload",
        "payload_text",
        "content",
        "message_content",
        "filename",
        "path",
        "absolute_path",
    }
    for transmission in report["transmissions"]:
        assert forbidden_fields.isdisjoint(transmission)
    serialized = json.dumps(report)
    assert all(content not in serialized for content in PRIVATE_MESSAGE_TEXTS)
    (EVIDENCE / "telemetry-browser-a.json").write_text(
        json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    await browser.screenshot("07-distributed-telemetry.png")


async def scenario_reconnect(browser: Browser) -> None:
    previous = (await snapshot(browser, BROWSER_A))["session"]["sessionId"]
    disconnected = await harness_call(browser, "disconnect", BROWSER_A)
    assert disconnected["connectionState"] == "DISCONNECTED"
    await wait_for(
        lambda: browser_absent_from_server(NODE_A),
        description="old Browser Agent session removal",
    )
    connected = await harness_call(browser, "connect", BROWSER_A)
    assert connected["connectionState"] == "CONNECTED"
    assert connected["session"]["sessionId"] != previous
    await wait_for(
        lambda: browser_ready_for(browser, BROWSER_A, NATIVE_NODE),
        description="peer recovery after reconnect",
        diagnostics=lambda: browser_discovery_diagnostics(browser, BROWSER_A),
    )
    await browser.screenshot("08-reconnect-new-session.png")


async def browser_absent_from_server(node_id: str) -> bool:
    return all(node["node_id"] != node_id for node in await server_nodes())


async def run_scenario(
    browser: Browser, name: str, operation: Callable[[Browser], object]
) -> None:
    started = datetime.now(UTC)
    try:
        value = operation(browser)
        if inspect.isawaitable(value):
            await value
    except Exception as error:  # noqa: BLE001 - acceptance matrix must retain evidence
        failure_traceback = traceback.format_exc()
        screenshot_error = None
        try:
            await browser.screenshot(f"failure-{name}.png")
        except Exception as capture_error:  # noqa: BLE001 - retain original failure
            screenshot_error = repr(capture_error)
        results.append(
            {
                "scenario": name,
                "status": "FAIL",
                "duration_ms": (datetime.now(UTC) - started).total_seconds() * 1000,
                "error": str(error),
                "traceback": failure_traceback,
                "screenshot_error": screenshot_error,
            }
        )
        print(f"FAIL {name}: {error}")
    else:
        results.append(
            {
                "scenario": name,
                "status": "PASS",
                "duration_ms": (datetime.now(UTC) - started).total_seconds() * 1000,
            }
        )
        print(f"PASS {name}")


def write_results(*, phase: str = "scenarios") -> int:
    passed = sum(item["status"] == "PASS" for item in results)
    failed = sum(item["status"] == "FAIL" for item in results)
    not_run = sum(item["status"] == "NOT_RUN" for item in results)
    payload = {
        "suite": "F09-W2 Browser Agent interoperability",
        "generated_at": datetime.now(UTC).isoformat(),
        "phase": phase,
        "passed": passed,
        "failed": failed,
        "not_run": not_run,
        "scenarios": results,
    }
    (EVIDENCE / "results.json").write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    rows = [
        "# F09-W2 Browser Agent acceptance",
        "",
        "| Scenario | Result |",
        "|---|---|",
    ]
    rows.extend(f"| {item['scenario']} | {item['status']} |" for item in results)
    failures = [item for item in results if item["status"] == "FAIL"]
    if failures:
        rows.extend(["", "## Failures", ""])
        for item in failures:
            rows.extend(
                [
                    f"### {item['scenario']}",
                    "",
                    f"```text\n{item.get('error', 'unknown error')}\n```",
                    "",
                ]
            )
    (EVIDENCE / "report.md").write_text("\n".join(rows) + "\n", encoding="utf-8")
    return 0 if passed == len(SCENARIO_NAMES) and failed == 0 and not_run == 0 else 1


async def harness_startup_diagnostics(browser: Browser) -> dict[str, object]:
    value = await evaluate(
        browser,
        """({
          url: location.href,
          readyState: document.readyState,
          title: document.title,
          bodyExcerpt: (document.body?.innerText || '').slice(0, 500),
          startupErrors: Array.isArray(window.netforgeHarnessStartupErrors)
            ? window.netforgeHarnessStartupErrors.slice(-10)
            : []
        })""",
    )
    return value if isinstance(value, dict) else {"diagnostic": repr(value)}


async def main() -> int:
    targets = await asyncio.to_thread(http_json, DEBUG)
    page = next(target for target in targets if target["type"] == "page")
    async with Browser(page["webSocketDebuggerUrl"]) as browser:
        await browser.navigate(HARNESS)
        try:
            await wait_for(
                lambda: evaluate(
                    browser, "typeof window.netforgeBrowserHarness === 'object'"
                ),
                description="Browser Agent harness module",
            )
        except Exception as error:  # noqa: BLE001 - retain real browser startup evidence
            diagnostics = await harness_startup_diagnostics(browser)
            results.append(
                {
                    "scenario": "browser_harness_startup",
                    "status": "FAIL",
                    "error": f"{type(error).__name__}: {error}",
                    "browser": diagnostics,
                    "traceback": traceback.format_exc(),
                }
            )
            results.extend(
                {
                    "scenario": name,
                    "status": "NOT_RUN",
                    "reason": "Browser harness module did not become ready",
                }
                for name in SCENARIO_NAMES
            )
            await browser.screenshot("00-harness-startup-failure.png")
            return write_results(phase="browser_harness_startup")
        scenarios = (
            ("browser_to_native", scenario_browser_to_native),
            ("native_to_browser", scenario_native_to_browser),
            ("browser_to_browser", scenario_browser_to_browser),
            ("ack_loss_retransmission", scenario_ack_loss),
            ("crc_corruption_recovery", scenario_crc_corruption),
            ("vlan_isolation_recovery", scenario_vlan),
            ("distributed_telemetry", scenario_telemetry),
            ("reconnect_new_session", scenario_reconnect),
        )
        assert tuple(name for name, _ in scenarios) == SCENARIO_NAMES
        for name, operation in scenarios:
            await run_scenario(browser, name, operation)
        diagnostics = await evaluate(
            browser,
            "Object.fromEntries(window.netforgeBrowserHarness.names().map(name => "
            "[name, window.netforgeBrowserHarness.snapshot(name)]))",
        )
        (EVIDENCE / "final-browser-snapshots.json").write_text(
            json.dumps(diagnostics, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        _, server_state = await asyncio.to_thread(request_json, SERVER, "/snapshot")
        (EVIDENCE / "final-server-snapshot.json").write_text(
            json.dumps(server_state, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        (EVIDENCE / "final-native-snapshot.json").write_text(
            json.dumps(await native_snapshot(), indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        await harness_call(browser, "dispose")
    return write_results()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
