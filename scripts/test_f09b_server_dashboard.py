"""Run the five F09-B browser scenarios against an already running loopback lab."""

from __future__ import annotations

import asyncio
import json
import os
import signal
import urllib.error
import urllib.request

from test_f09_frontend_browser import DEBUG, Browser, http_json

__test__ = False

ADMIN_TOKEN = os.environ.get("NETFORGE_F09_ADMIN_TOKEN", "f09-browser-admin")
SERVER = "http://127.0.0.1:8000"
AGENT_A = "http://127.0.0.1:8001"


def request_json(
    path: str,
    method: str = "GET",
    body: dict | None = None,
    token: str | None = None,
):
    raw = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(SERVER + path, data=raw, method=method)
    if raw is not None:
        request.add_header("content-type", "application/json")
    if token is not None:
        request.add_header("X-NetForge-Admin-Token", token)
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)


async def wait_for(predicate, timeout: float = 12):
    async with asyncio.timeout(timeout):
        while True:
            value = await asyncio.to_thread(predicate)
            if value:
                return value
            await asyncio.sleep(0.2)


async def evaluate(browser: Browser, expression: str):
    result = await browser.call(
        "Runtime.evaluate",
        {
            "expression": expression,
            "returnByValue": True,
            "awaitPromise": True,
        },
    )
    exception = result.get("exceptionDetails")
    if exception:
        raise AssertionError(exception)
    return result.get("result", {}).get("value")


async def click(browser: Browser, test_id: str):
    clicked = await evaluate(
        browser,
        f"""(() => {{ const element = document.querySelector('[data-testid={json.dumps(test_id)}]'); if (!element) return false; element.click(); return true; }})()""",
    )
    assert clicked, f"missing control {test_id}"


async def set_control(browser: Browser, test_id: str, value: str):
    changed = await evaluate(
        browser,
        f"""(() => {{ const element = document.querySelector('[data-testid={json.dumps(test_id)}]'); if (!element) return false; const setter = Object.getOwnPropertyDescriptor(element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value').set; setter.call(element, {json.dumps(value)}); element.dispatchEvent(new Event('change', {{ bubbles: true }})); element.dispatchEvent(new Event('input', {{ bubbles: true }})); return true; }})()""",
    )
    assert changed, f"missing field {test_id}"


async def open_from_sidebar(browser: Browser, path: str):
    clicked = await evaluate(
        browser,
        f"""(() => {{ const link = document.querySelector('a[href={json.dumps(path)}]'); if (!link) return false; link.click(); return true; }})()""",
    )
    assert clicked, f"missing route link {path}"
    await asyncio.sleep(0.4)


async def configure_token(
    browser: Browser,
    token: str = ADMIN_TOKEN,
    *,
    expect_authenticated: bool = True,
):
    await browser.navigate("/server/settings")
    await browser.wait_text("Acceso administrativo")
    await set_control(browser, "admin-token", token)
    await click(browser, "set-admin-token")

    if not expect_authenticated:
        await browser.wait_text("Credencial administrativa rechazada")

    await browser.wait_testid_state(
        "admin-token-state",
        "data-authenticated",
        "true" if expect_authenticated else "false",
    )


async def send_message(content: str):
    nodes = await asyncio.to_thread(http_json, SERVER + "/nodes")
    destination = next(
        node["virtual_mac"]
        for node in nodes["nodes"]
        if node["node_id"] == "f09-agent-b"
    )
    return await asyncio.to_thread(
        http_json,
        AGENT_A + "/api/v1/messages",
        "POST",
        {"destination_mac": destination, "content": content},
    )


def agent_metrics():
    return http_json(AGENT_A + "/api/v1/metrics")["metrics"]


async def test_topology_and_mac(browser: Browser):
    await browser.navigate("/server/topology")
    text = await browser.wait_text("f09-agent-b")
    assert "f09-agent-a" in text and "No es un mapa físico de radio WLAN" in text
    await browser.navigate("/server/agents")
    text = await browser.wait_text("f09-agent-a")
    assert "02:00:00:00:00:01" in text and "02:00:00:00:00:02" in text
    await send_message("F09-B topology and MAC learning")
    await wait_for(lambda: len(request_json("/api/v1/mac-table")[1]["entries"]) >= 1)
    await browser.navigate("/server/mac-table")
    await browser.wait_text("02:00:00:00:00:01")
    await browser.navigate("/server/traffic")
    await browser.wait_text("FRAME_RECEIVED")
    await configure_token(browser)
    await open_from_sidebar(browser, "/server/mac-table")
    await click(browser, "clear-mac")
    await click(browser, "confirm-clear-mac")
    await wait_for(lambda: request_json("/api/v1/mac-table")[1]["entries"] == [])
    empty_msg = "No hay entradas MAC aprendidas"
    assert empty_msg in await browser.wait_text(empty_msg)
    await browser.screenshot("f09-b-topology-mac-table.png")
    print("PASS test_server_topology_and_mac_table_reflect_real_switching")


async def test_vlan(browser: Browser):
    await configure_token(browser)
    await open_from_sidebar(browser, "/server/vlans")
    await browser.wait_text("f09-agent-b")
    await set_control(browser, "vlan-node", "f09-agent-b")
    await set_control(browser, "vlan-target", "20")
    await evaluate(browser, "window.confirm = () => true")
    await click(browser, "assign-vlan")
    await wait_for(
        lambda: (
            next(
                node
                for node in request_json("/nodes")[1]["nodes"]
                if node["node_id"] == "f09-agent-b"
            )["vlan_id"]
            == 20
        )
    )
    await browser.wait_text("VLAN 20")
    before = agent_metrics()["failed_transmissions"]
    await send_message("F09-B must not cross VLANs")
    await wait_for(
        lambda: agent_metrics()["failed_transmissions"] > before,
        timeout=15,
    )
    assert not any(
        entry["node_id"] == "f09-agent-b" and entry["vlan_id"] == 10
        for entry in request_json("/api/v1/mac-table")[1]["entries"]
    )
    await set_control(browser, "vlan-target", "10")
    await click(browser, "assign-vlan")
    await wait_for(
        lambda: (
            next(
                node
                for node in request_json("/nodes")[1]["nodes"]
                if node["node_id"] == "f09-agent-b"
            )["vlan_id"]
            == 10
        )
    )
    await send_message("F09-B VLAN restored")
    await browser.screenshot("f09-b-vlan-manager.png")
    print("PASS test_server_vlan_management_updates_real_membership")


async def test_faults(browser: Browser):
    await configure_token(browser)
    await open_from_sidebar(browser, "/server/fault-injection")
    await browser.wait_text("f09-agent-b")
    await set_control(browser, "flow-source", "f09-agent-a")
    await set_control(browser, "flow-destination", "f09-agent-b")
    await set_control(browser, "fault-type", "drop_ack")
    await set_control(browser, "fault-frame-type", "DATA")
    before = agent_metrics()["retransmissions"]
    await click(browser, "arm-fault")
    await browser.wait_text("drop_ack")
    await send_message("F09-B real ACK drop")
    await wait_for(lambda: agent_metrics()["retransmissions"] > before)
    await wait_for(
        lambda: any(
            event["category"] == "FAULT_ACK_DROPPED"
            for event in request_json("/snapshot")[1]["events"]
        )
    )
    await set_control(browser, "fault-type", "corrupt_frame")
    await click(browser, "arm-fault")
    async with asyncio.timeout(5):
        while not await evaluate(
            browser,
            "[...document.querySelectorAll('tr')].some(item => item.innerText.includes('corrupt_frame') && item.innerText.includes('armed'))",
        ):
            await asyncio.sleep(0.1)
    cancelled = await evaluate(
        browser,
        """(() => { const row = [...document.querySelectorAll('tr')].find(item => item.innerText.includes('corrupt_frame') && item.innerText.includes('armed')); const button = row?.querySelector('button'); if (!button) return false; button.click(); return true; })()""",
    )
    assert cancelled
    await wait_for(
        lambda: (
            not any(
                rule["type"] == "corrupt_frame" and rule["status"] == "armed"
                for rule in request_json("/api/v1/faults")[1]["rules"]
            )
        )
    )
    await browser.screenshot("f09-b-fault-injection.png")
    print("PASS test_server_fault_injection_controls_trigger_real_arq")


async def test_conditions_and_pause(browser: Browser):
    await configure_token(browser)
    await open_from_sidebar(browser, "/server/fault-injection")
    await set_control(browser, "flow-source", "f09-agent-a")
    await set_control(browser, "flow-destination", "f09-agent-b")
    await send_message("F09-B unconditioned RTT baseline")
    baseline = agent_metrics().get("last_rtt_ms") or 0
    await set_control(browser, "latency", "50")
    await set_control(browser, "jitter", "0")
    await set_control(browser, "packet-loss", "0")
    await set_control(browser, "ber", "0")
    await click(browser, "apply-condition")
    await wait_for(
        lambda: len(request_json("/api/v1/network-conditions")[1]["conditions"]) == 1
    )
    await send_message("F09-B conditioned flow")
    await wait_for(lambda: (agent_metrics().get("last_rtt_ms") or 0) > baseline + 20)
    await click(browser, "pause-link")
    await wait_for(
        lambda: (
            ["f09-agent-a", "f09-agent-b"]
            in request_json("/api/v1/paused-links")[1]["links"]
        )
    )
    async with asyncio.timeout(5):
        while not await evaluate(
            browser,
            "!document.querySelector('[data-testid=restore-link]')?.disabled",
        ):
            await asyncio.sleep(0.1)
    await click(browser, "restore-link")
    await wait_for(lambda: request_json("/api/v1/paused-links")[1]["links"] == [])
    async with asyncio.timeout(5):
        while not await evaluate(
            browser,
            """(() => { const row = [...document.querySelectorAll('tr')].find(item => item.innerText.includes('Condición de red')); const button = row?.querySelector('button'); return Boolean(button && !button.disabled); })()""",
        ):
            await asyncio.sleep(0.1)
    await click(browser, "remove-condition-ui-f09-agent-a-f09-agent-b")
    await wait_for(
        lambda: request_json("/api/v1/network-conditions")[1]["conditions"] == []
    )
    text = await browser.text()
    assert "Jitter" in text and "Pérdida de tramas" in text and "BER" in text
    await browser.screenshot("f09-b-network-conditions.png")
    print("PASS test_server_network_conditions_and_pause_controls")


async def test_authorization_and_recovery(browser: Browser):
    await send_message("F09-B authorization setup")
    await wait_for(lambda: len(request_json("/api/v1/mac-table")[1]["entries"]) > 0)
    await browser.navigate("/server/mac-table")
    await browser.wait_text("Limpiar tabla MAC")
    await click(browser, "clear-mac")
    await click(browser, "confirm-clear-mac")
    await browser.wait_text("Inicia la sesión administrativa una vez")
    await configure_token(
        browser,
        "incorrect-token",
        expect_authenticated=False,
    )
    assert "incorrect-token" not in await browser.text()

    await open_from_sidebar(browser, "/server/mac-table")
    await click(browser, "clear-mac")
    await click(browser, "confirm-clear-mac")
    await browser.wait_text("Inicia la sesión administrativa una vez")

    assert len(request_json("/api/v1/mac-table")[1]["entries"]) > 0

    await configure_token(browser)
    await open_from_sidebar(browser, "/server/mac-table")
    await click(browser, "clear-mac")
    await click(browser, "confirm-clear-mac")
    await wait_for(lambda: request_json("/api/v1/mac-table")[1]["entries"] == [])
    server_pid = int(os.environ["NETFORGE_F09_SERVER_PID"])
    os.kill(server_pid, signal.SIGSTOP)
    try:
        await browser.navigate("/server")
        await browser.wait_testid_state(
            "server-api-state", "data-api-state", "error", timeout=12
        )
        text = await browser.text()
        assert (
            "No se muestran datos ficticios de red" in text
            and "MODO DEMO" not in text
        )
    finally:
        os.kill(server_pid, signal.SIGCONT)
    await browser.wait_testid_state(
        "server-api-state", "data-api-state", "connected", timeout=12
    )
    await browser.wait_testid_state(
        "connected-agent-count", "data-agent-count", "2", timeout=12
    )
    await browser.screenshot("f09-b-admin-recovery.png")
    print("PASS test_server_admin_authorization_and_error_recovery")


async def main():
    for port in (8001, 8002):
        snapshot = await asyncio.to_thread(
            http_json, f"http://127.0.0.1:{port}/api/v1/snapshot"
        )
        if snapshot["connection_state"] != "online":
            await asyncio.to_thread(
                http_json, f"http://127.0.0.1:{port}/api/v1/connect", "POST", {}
            )
    await wait_for(lambda: len(request_json("/nodes")[1]["nodes"]) == 2)
    nodes = request_json("/nodes")[1]["nodes"]
    agent_b = next(node for node in nodes if node["node_id"] == "f09-agent-b")
    if agent_b["vlan_id"] != 10:
        status, _ = request_json(
            "/api/v1/nodes/f09-agent-b/vlan",
            "PUT",
            {"vlan_id": 10},
            ADMIN_TOKEN,
        )
        assert status == 200
    for rule in request_json("/api/v1/faults")[1]["rules"]:
        if rule["status"] == "armed":
            request_json(
                f"/api/v1/faults/{rule['rule_id']}", "DELETE", token=ADMIN_TOKEN
            )
    for source, destination in request_json("/api/v1/paused-links")[1]["links"]:
        request_json(
            "/api/v1/paused-links",
            "DELETE",
            {"source_node_id": source, "destination_node_id": destination},
            ADMIN_TOKEN,
        )
    for condition in request_json("/api/v1/network-conditions")[1]["conditions"]:
        request_json(
            f"/api/v1/network-conditions?condition_id={condition['condition_id']}",
            "DELETE",
            token=ADMIN_TOKEN,
        )
    request_json("/api/v1/mac-table", "DELETE", token=ADMIN_TOKEN)
    targets = http_json(DEBUG)
    page = next(target for target in targets if target["type"] == "page")
    async with Browser(page["webSocketDebuggerUrl"]) as browser:
        scenarios = {
            "topology": test_topology_and_mac,
            "vlan": test_vlan,
            "faults": test_faults,
            "conditions": test_conditions_and_pause,
            "authorization": test_authorization_and_recovery,
        }
        selected = os.environ.get("NETFORGE_F09B_ONLY")
        if selected:
            await scenarios[selected](browser)
        else:
            for scenario in scenarios.values():
                await scenario(browser)


if __name__ == "__main__":
    asyncio.run(main())
