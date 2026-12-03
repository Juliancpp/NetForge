"""Five F09-C browser scenarios against an already-running two-Agent lab."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import signal
import urllib.error
import urllib.request
from pathlib import Path

from test_f09_frontend_browser import DEBUG, Browser, http_json

__test__ = False

SERVER = "http://127.0.0.1:8000"
AGENT_A = "http://127.0.0.1:8001"
AGENT_B = "http://127.0.0.1:8002"
FRONTEND_A = "http://127.0.0.1:5173"
FRONTEND_B = "http://127.0.0.1:5174"
TOKEN = os.environ.get("NETFORGE_F09_ADMIN_TOKEN", "f09-browser-admin")
ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = Path(
    os.environ.get("NETFORGE_BROWSER_EVIDENCE", str(ROOT / "docs" / "evidence"))
)
DOWNLOADS = Path(
    os.environ.get("NETFORGE_BROWSER_DOWNLOADS", "/tmp/netforge-f09c-downloads")
)
TEMP_ROOT = Path(os.environ.get("NETFORGE_BROWSER_TEMP", "/tmp"))
UPLOAD = TEMP_ROOT / f"netforge-f09c-10k-{os.getpid()}.bin"
BUSY_UPLOAD = TEMP_ROOT / f"netforge-f09c-busy-{os.getpid()}.bin"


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


async def wait_for(predicate, timeout: float = 15):
    async with asyncio.timeout(timeout):
        while True:
            value = await asyncio.to_thread(predicate)
            if value:
                return value
            await asyncio.sleep(0.15)


async def evaluate(browser: Browser, expression: str):
    result = await browser.call(
        "Runtime.evaluate",
        {"expression": expression, "returnByValue": True, "awaitPromise": True},
    )
    if result.get("exceptionDetails"):
        raise AssertionError(result["exceptionDetails"])
    return result.get("result", {}).get("value")


async def navigate(browser: Browser, base: str, path: str):
    await browser.call("Page.navigate", {"url": base + path})
    await asyncio.sleep(0.6)


async def click(browser: Browser, test_id: str):
    found = await evaluate(
        browser,
        f"""(() => {{ const item=document.querySelector('[data-testid={json.dumps(test_id)}]'); if(!item)return false; item.click(); return true; }})()""",
    )
    assert found, f"missing control {test_id}"


async def set_control(browser: Browser, test_id: str, value: str):
    changed = await evaluate(
        browser,
        f"""(() => {{ const item=document.querySelector('[data-testid={json.dumps(test_id)}]'); if(!item)return false; const proto=item instanceof HTMLSelectElement?HTMLSelectElement.prototype:item instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto,'value').set.call(item,{json.dumps(value)}); item.dispatchEvent(new Event('input',{{bubbles:true}})); item.dispatchEvent(new Event('change',{{bubbles:true}})); return true; }})()""",
    )
    assert changed, f"missing field {test_id}"


async def set_file(browser: Browser, test_id: str, path: Path):
    document = await browser.call("DOM.getDocument")
    queried = await browser.call(
        "DOM.querySelector",
        {
            "nodeId": document["root"]["nodeId"],
            "selector": f"[data-testid={test_id}]",
        },
    )
    assert queried["nodeId"], f"missing file input {test_id}"
    await browser.call(
        "DOM.setFileInputFiles",
        {"nodeId": queried["nodeId"], "files": [str(path)]},
    )
    await evaluate(
        browser,
        f"document.querySelector('[data-testid={json.dumps(test_id)}]').dispatchEvent(new Event('change',{{bubbles:true}}))",
    )


def nodes():
    return request_json(SERVER, "/nodes")[1]["nodes"]


def node(node_id: str):
    return next(item for item in nodes() if item["node_id"] == node_id)


def snapshot(base: str):
    return request_json(base, "/api/v1/snapshot")[1]


def metrics(base: str):
    return request_json(base, "/api/v1/metrics")[1]["metrics"]


def assign_vlan(node_id: str, vlan: int):
    return request_json(
        SERVER,
        f"/api/v1/nodes/{node_id}/vlan",
        "PUT",
        {"vlan_id": vlan},
        TOKEN,
    )


def condition(latency: float):
    return request_json(
        SERVER,
        "/api/v1/network-conditions",
        "PUT",
        {
            "condition_id": "f09c-a-b",
            "source_node_id": "f09-agent-a",
            "destination_node_id": "f09-agent-b",
            "latency_ms": latency,
            "jitter_ms": 0,
            "packet_loss": 0,
            "bit_error_rate": 0,
        },
        TOKEN,
    )


async def connection_ui_state(browser: Browser):
    return await evaluate(
        browser,
        """(() => {
          const connect = document.querySelector('[data-testid=agent-connect]');
          const disconnect = document.querySelector('[data-testid=agent-disconnect]');
          const identity = document.querySelector('[data-testid=agent-live-identity]');
          return {
            url: window.location.href,
            connectPresent: Boolean(connect),
            connectDisabled: connect?.disabled ?? null,
            disconnectPresent: Boolean(disconnect),
            disconnectDisabled: disconnect?.disabled ?? null,
            nfpState: identity?.dataset.nfpState ?? null,
            apiState: identity?.dataset.apiState ?? null,
            observedState: identity?.innerText ?? null,
            requests: window.__netforgeConnectionRequests ?? [],
          };
        })()""",
    )


def connection_backend_state():
    current = snapshot(AGENT_A)
    return {
        "connection_state": current["connection_state"],
        "session_id": current["session_id"],
        "vlan_id": current["vlan_id"],
        "last_error": current["last_error"],
        "reconnect_events": [
            {
                "sequence": event["sequence"],
                "category": event["category"],
                "message": event["message"],
            }
            for event in current["events"]
            if any(
                marker in event["category"]
                for marker in ("CONNECT", "DISCONNECT", "REGISTRATION")
            )
        ][-8:],
    }


async def wait_connection_ui(browser: Browser, description: str, predicate):
    last = None
    try:
        async with asyncio.timeout(10):
            while True:
                last = await connection_ui_state(browser)
                if predicate(last):
                    return last
                await asyncio.sleep(0.1)
    except TimeoutError as error:
        raise AssertionError(
            f"connection UI did not reach {description}; "
            f"frontend={json.dumps(last, sort_keys=True)}; "
            f"backend={json.dumps(connection_backend_state(), sort_keys=True)}"
        ) from error


async def install_connection_request_probe(browser: Browser):
    installed = await evaluate(
        browser,
        r"""(() => {
          if (window.__netforgeConnectionProbeInstalled) return true;
          window.__netforgeConnectionProbeInstalled = true;
          window.__netforgeConnectionRequests = [];
          const originalFetch = window.fetch.bind(window);
          window.fetch = async (input, init = {}) => {
            const url = typeof input === 'string' ? input : input.url;
            const method = init.method ?? (typeof input === 'string' ? 'GET' : input.method);
            try {
              const response = await originalFetch(input, init);
              if (/\/api\/v1\/(connect|disconnect)$/.test(new URL(url, location.href).pathname)) {
                window.__netforgeConnectionRequests.push({ url, method, status: response.status });
              }
              return response;
            } catch (error) {
              if (/\/api\/v1\/(connect|disconnect)$/.test(new URL(url, location.href).pathname)) {
                window.__netforgeConnectionRequests.push({ url, method, error: String(error) });
              }
              throw error;
            }
          };
          return true;
        })()""",
    )
    assert installed


async def wait_connection_backend(browser: Browser, expected: str):
    try:
        await wait_for(lambda: snapshot(AGENT_A)["connection_state"] == expected)
    except TimeoutError as error:
        raise AssertionError(
            f"Agent A did not reach backend connection state {expected}; "
            f"frontend={json.dumps(await connection_ui_state(browser), sort_keys=True)}; "
            f"backend={json.dumps(connection_backend_state(), sort_keys=True)}"
        ) from error


async def test_connect(browser: Browser):
    await navigate(browser, FRONTEND_A, "/agent/connection")
    await browser.wait_text("Estado observado")
    first = snapshot(AGENT_A)["session_id"]
    assert first is not None
    await wait_connection_ui(
        browser,
        "a hydrated online session with Disconnect enabled",
        lambda state: (
            state["disconnectPresent"]
            and not state["disconnectDisabled"]
            and state["observedState"] is not None
            and state["nfpState"] == "connected"
            and first in state["observedState"]
        ),
    )
    await install_connection_request_probe(browser)
    await click(browser, "agent-disconnect")
    await wait_connection_backend(browser, "disconnected")
    disconnected = await wait_connection_ui(
        browser,
        "a disconnected session with Connect enabled",
        lambda state: (
            state["connectPresent"]
            and not state["connectDisabled"]
            and state["observedState"] is not None
            and state["nfpState"] == "disconnected"
            and any(
                request.get("status") == 200
                and request.get("method") == "POST"
                and request.get("url", "").endswith("/api/v1/disconnect")
                for request in state["requests"]
            )
        ),
    )
    assert any(
        request.get("status") == 200
        for request in disconnected["requests"]
        if request.get("url", "").endswith("/api/v1/disconnect")
    )
    await click(browser, "agent-connect")
    await wait_connection_backend(browser, "online")
    second = snapshot(AGENT_A)["session_id"]
    assert second is not None and first != second
    reconnected = await wait_connection_ui(
        browser,
        "a reconnected session with a new UUID",
        lambda state: (
            state["observedState"] is not None
            and state["nfpState"] == "connected"
            and second in state["observedState"]
            and any(
                request.get("status") == 200
                and request.get("method") == "POST"
                and request.get("url", "").endswith("/api/v1/connect")
                for request in state["requests"]
            )
        ),
    )
    assert any(
        request.get("status") == 200
        for request in reconnected["requests"]
        if request.get("url", "").endswith("/api/v1/connect")
    )
    await browser.screenshot("f09-c-connect-recovery.png")
    print("PASS test_agent_ui_connect_disconnect_and_recovery")


async def send_ui(browser: Browser, base: str, destination: str, content: str):
    await navigate(browser, base, "/agent/messages")
    await browser.wait_text("Mensajes DATA confiables")

    async def form_state():
        return await evaluate(
            browser,
            f"""(() => {{
              const select = document.querySelector('[data-testid=message-destination]');
              const textarea = document.querySelector('[data-testid=message-content]');
              const button = document.querySelector('[data-testid=message-send]');
              const options = select ? [...select.options].map((option) => ({{
                value: option.value,
                label: option.textContent,
                disabled: option.disabled,
              }})) : [];
              const requested = options.find((option) => option.value === {json.dumps(destination)});
              return {{
                url: window.location.href,
                selectPresent: Boolean(select),
                requestedOptionPresent: Boolean(requested),
                requestedOptionDisabled: requested?.disabled ?? null,
                selectedValue: select?.value ?? null,
                contentValue: textarea?.value ?? null,
                sendPresent: Boolean(button),
                sendDisabled: button?.disabled ?? null,
                options,
              }};
            }})()""",
        )

    def backend_state():
        try:
            nodes_status, nodes_response = request_json(base, "/api/v1/nodes")
            status_status, status_response = request_json(base, "/api/v1/status")
            snapshot_status, current = request_json(base, "/api/v1/snapshot")
            server_status, server_nodes = request_json(SERVER, "/nodes")
            return {
                "peer_property": "GET /api/v1/nodes response.nodes",
                "nodes_http_status": nodes_status,
                "nodes_source": nodes_response.get("source"),
                "nodes": [
                    {
                        "node_id": item["node_id"],
                        "virtual_mac": item["virtual_mac"],
                        "vlan_id": item["vlan_id"],
                        "status": item["status"],
                        "session_id": item["session_id"],
                    }
                    for item in nodes_response.get("nodes", [])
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
                        "transmission_id": item["transmission_id"],
                        "destination_mac": item["destination_mac"],
                        "state": item["state"],
                    }
                    for item in current["transmissions"]
                    if item["state"] in {"waiting_ack", "retransmitting"}
                ],
                "server_nodes_http_status": server_status,
                "server_nodes": [
                    {
                        "node_id": item["node_id"],
                        "virtual_mac": item["virtual_mac"],
                        "vlan_id": item["vlan_id"],
                        "status": item["status"],
                        "session_id": item["session_id"],
                    }
                    for item in server_nodes.get("nodes", [])
                ],
            }
        except Exception as error:  # noqa: BLE001 - diagnostics must survive API failure
            return {"diagnostic_error": f"{type(error).__name__}: {error}"}

    async def wait_form(description: str, predicate):
        last = None
        try:
            async with asyncio.timeout(8):
                while True:
                    last = await form_state()
                    if predicate(last):
                        return
                    await asyncio.sleep(0.05)
        except TimeoutError as error:
            raise AssertionError(
                f"message form did not reach {description}; "
                f"frontend={json.dumps(last, sort_keys=True)}; "
                f"backend={json.dumps(backend_state(), sort_keys=True)}"
            ) from error

    await wait_form(
        "an enabled destination option",
        lambda state: (
            state["requestedOptionPresent"] and not state["requestedOptionDisabled"]
        ),
    )
    await set_control(browser, "message-destination", destination)
    await set_control(browser, "message-content", content)
    await wait_form(
        "the requested values and an enabled send button",
        lambda state: (
            state["selectedValue"] == destination
            and state["contentValue"] == content
            and state["sendPresent"]
            and not state["sendDisabled"]
        ),
    )
    await click(browser, "message-send")


async def test_messages(browser: Browser):
    mac_a, mac_b = (
        node("f09-agent-a")["virtual_mac"],
        node("f09-agent-b")["virtual_mac"],
    )
    await send_ui(browser, FRONTEND_A, mac_b, "F09-C A to B")
    await wait_for(
        lambda: any(
            m["payload_text"] == "F09-C A to B"
            for m in snapshot(AGENT_B)["received_messages"]
        )
    )
    await browser.wait_text("DELIVERED")
    await send_ui(browser, FRONTEND_B, mac_a, "F09-C B to A")
    await wait_for(
        lambda: any(
            m["payload_text"] == "F09-C B to A"
            for m in snapshot(AGENT_A)["received_messages"]
        )
    )
    before = metrics(AGENT_A)["retransmissions"]
    before_deliveries = sum(
        message["payload_text"] == "F09-C exactly once after ACK drop"
        for message in snapshot(AGENT_B)["received_messages"]
    )
    request_json(
        SERVER,
        "/api/v1/faults",
        "POST",
        {
            "fault_type": "drop_ack",
            "source_node_id": "f09-agent-a",
            "destination_node_id": "f09-agent-b",
            "frame_type": "DATA",
        },
        TOKEN,
    )
    await send_ui(browser, FRONTEND_A, mac_b, "F09-C exactly once after ACK drop")
    await wait_for(lambda: metrics(AGENT_A)["retransmissions"] > before)
    messages = [
        m
        for m in snapshot(AGENT_B)["received_messages"]
        if m["payload_text"] == "F09-C exactly once after ACK drop"
    ]
    assert len(messages) == before_deliveries + 1
    await browser.wait_text("reintentos 1")
    await browser.screenshot("f09-c-bidirectional-messages.png")
    print("PASS test_agent_ui_bidirectional_messages_and_arq_states")


async def test_transfer(browser: Browser):
    condition(150)
    mac_b = node("f09-agent-b")["virtual_mac"]
    await navigate(browser, FRONTEND_A, "/agent/transfers")
    await browser.wait_text("Enviar un archivo")
    await set_control(browser, "transfer-destination", mac_b)
    await set_file(browser, "transfer-file", UPLOAD)
    await click(browser, "transfer-upload")
    await browser.wait_text("TRANSFERRING", timeout=8)
    await wait_for(
        lambda: any(
            t["status"] == "COMPLETED" and t["filename"] == UPLOAD.name
            for t in request_json(AGENT_A, "/api/v1/transfers")[1]["transfers"]
        ),
        timeout=25,
    )
    await navigate(browser, FRONTEND_B, "/agent/transfers")
    text = await browser.wait_text(UPLOAD.name)
    assert "Entrante · Completado (COMPLETED)" in text
    transfer = next(
        t
        for t in request_json(AGENT_B, "/api/v1/transfers")[1]["transfers"]
        if t["filename"] == UPLOAD.name
    )
    await click(browser, f"download-{transfer['transfer_id']}")
    downloaded = DOWNLOADS / UPLOAD.name
    await wait_for(downloaded.exists)
    original_sha = hashlib.sha256(UPLOAD.read_bytes()).hexdigest()
    downloaded_sha = hashlib.sha256(downloaded.read_bytes()).hexdigest()
    assert (
        original_sha == downloaded_sha
        and downloaded.read_bytes() == UPLOAD.read_bytes()
    )
    await browser.screenshot("f09-c-transfer-download.png")
    request_json(
        SERVER,
        "/api/v1/network-conditions?condition_id=f09c-a-b",
        "DELETE",
        token=TOKEN,
    )
    print(
        f"PASS test_agent_ui_upload_progress_and_download_integrity SHA256={original_sha}"
    )


async def test_frames_metrics(browser: Browser):
    mac_b = node("f09-agent-b")["virtual_mac"]
    before_crc = metrics(AGENT_B)["crc_errors"]
    before_retry = metrics(AGENT_A)["retransmissions"]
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
        TOKEN,
    )
    await send_ui(browser, FRONTEND_A, mac_b, "F09-C corrupted then recovered")
    await wait_for(lambda: metrics(AGENT_B)["crc_errors"] > before_crc)
    await wait_for(lambda: metrics(AGENT_A)["retransmissions"] > before_retry)
    await navigate(browser, FRONTEND_B, "/agent/frames")
    text = await browser.wait_text("CRC_ERROR observado")
    assert "DATA" in text and "ACK" in text and "Estructura binaria NFP" in text
    await navigate(browser, FRONTEND_A, "/agent/metrics")
    text = await browser.wait_text("Contadores de confiabilidad ARQ")
    assert (
        "Retransmisiones" in text and str(metrics(AGENT_A)["retransmissions"]) in text
    )
    await browser.screenshot("f09-c-frame-metrics-fault.png")
    print(
        f"PASS test_agent_ui_frame_inspector_and_metrics_reflect_real_faults CRC={metrics(AGENT_B)['crc_errors']} retries={metrics(AGENT_A)['retransmissions']}"
    )


async def test_errors(browser: Browser):
    mac_b = node("f09-agent-b")["virtual_mac"]
    condition(50)
    await navigate(browser, FRONTEND_A, "/agent/transfers")
    await set_control(browser, "transfer-destination", mac_b)
    await set_file(browser, "transfer-file", BUSY_UPLOAD)
    await click(browser, "transfer-upload")
    await wait_for(
        lambda: any(
            t["status"] not in {"COMPLETED", "FAILED", "CANCELLED"}
            for t in request_json(AGENT_A, "/api/v1/transfers")[1]["transfers"]
        )
    )
    await send_ui(browser, FRONTEND_A, mac_b, "must be rejected while busy")
    await browser.wait_text("El backend respondió con HTTP 409")
    await wait_for(
        lambda: all(
            t["status"] in {"COMPLETED", "FAILED", "CANCELLED"}
            for t in request_json(AGENT_A, "/api/v1/transfers")[1]["transfers"]
        ),
        timeout=30,
    )
    condition(0)
    assert assign_vlan("f09-agent-b", 20)[0] == 200
    await navigate(browser, FRONTEND_A, "/agent/messages")
    await browser.wait_text("VLAN 20 incompatible")
    assert await evaluate(
        browser,
        f"document.querySelector('[data-testid=message-destination] option[value={json.dumps(mac_b)}]')?.disabled",
    )
    assert assign_vlan("f09-agent-b", 10)[0] == 200
    status, _ = request_json(
        AGENT_A, "/api/v1/disconnect", "POST", {}
    )
    assert status == 200

    await wait_for(
        lambda: snapshot(AGENT_A)["connection_state"] == "disconnected"
    )

    async def wait_state_text(expected: str, timeout: float = 12):
        async with asyncio.timeout(timeout):
            while expected.casefold() not in (await browser.text()).casefold():
                await asyncio.sleep(0.2)

    await wait_state_text("NFP: desconectado")

    agent_pid = int(os.environ["NETFORGE_F09_AGENT_A_PID"])
    os.kill(agent_pid, signal.SIGSTOP)
    try:
        await wait_state_text("API Agent: error")
        assert "MODO DEMO" not in await browser.text()
    finally:
        os.kill(agent_pid, signal.SIGCONT)

    await wait_state_text("API Agent: conectado")

    status, _ = request_json(
        AGENT_A, "/api/v1/connect", "POST", {}
    )
    assert status == 200

    await wait_for(
        lambda: snapshot(AGENT_A)["connection_state"] == "online"
    )
    await wait_state_text("NFP: conectado")
    await browser.screenshot("f09-c-errors-recovery.png")
    print("PASS test_agent_ui_handles_busy_vlan_and_backend_errors")


async def main():
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    TEMP_ROOT.mkdir(parents=True, exist_ok=True)
    (DOWNLOADS / UPLOAD.name).unlink(missing_ok=True)
    UPLOAD.write_bytes(bytes((index * 17 + 3) % 256 for index in range(10 * 1024)))
    BUSY_UPLOAD.write_bytes(
        bytes((index * 31 + 7) % 256 for index in range(300 * 1024))
    )
    for agent in (AGENT_A, AGENT_B):
        if snapshot(agent)["connection_state"] != "online":
            request_json(agent, "/api/v1/connect", "POST", {})
    await wait_for(lambda: len(nodes()) == 2)
    targets = http_json(DEBUG)
    page = next(target for target in targets if target["type"] == "page")
    async with Browser(page["webSocketDebuggerUrl"]) as browser:
        await browser.call(
            "Browser.setDownloadBehavior",
            {"behavior": "allow", "downloadPath": str(DOWNLOADS)},
        )
        await test_connect(browser)
        await test_messages(browser)
        await test_transfer(browser)
        await test_frames_metrics(browser)
        await test_errors(browser)


if __name__ == "__main__":
    asyncio.run(main())
