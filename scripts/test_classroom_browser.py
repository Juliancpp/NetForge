"""Real Chrome acceptance for the NetForge Classroom participant UI."""

from __future__ import annotations

import asyncio
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any
from uuid import uuid4

from netforge.protocol import Error, Hello, decode_control, encode_control
from test_f09_frontend_browser import Browser, http_json
from websockets.asyncio.client import connect

FRONTEND = "http://127.0.0.1:5173"
SERVER = "http://127.0.0.1:8000"
DEBUG = "http://127.0.0.1:9222"
CODE = "netforge-classroom-test"
ADMIN = "netforge-classroom-admin"
EVIDENCE = Path(os.environ["NETFORGE_CLASSROOM_EVIDENCE"])


async def evaluate(browser: Browser, expression: str):
    result = await browser.call(
        "Runtime.evaluate",
        {"expression": expression, "returnByValue": True, "awaitPromise": True},
    )
    if result.get("exceptionDetails"):
        raise AssertionError(result["exceptionDetails"])
    return result.get("result", {}).get("value")


async def wait_for(predicate, description: str, timeout: float = 15):
    try:
        async with asyncio.timeout(timeout):
            while True:
                value = predicate()
                if asyncio.iscoroutine(value):
                    value = await value
                if value:
                    return value
                await asyncio.sleep(0.1)
    except TimeoutError as error:
        raise AssertionError(f"timed out waiting for {description}") from error


async def set_input(browser: Browser, selector: str, value: str) -> None:
    await evaluate(
        browser,
        f"""(() => {{
            const element = document.querySelector({json.dumps(selector)});
            if (!element) throw new Error('missing input: ' + {json.dumps(selector)});
            const setter = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                'value'
            ).set;
            setter.call(element, {json.dumps(value)});
            element.dispatchEvent(new Event('input', {{ bubbles: true }}));
        }})()""",
    )


async def click(browser: Browser, selector: str) -> None:
    await wait_for(
        lambda: evaluate(
            browser,
            f"""(() => {{
                const element = document.querySelector({json.dumps(selector)});
                return Boolean(element && !element.disabled);
            }})()""",
        ),
        f"enabled control {selector}",
    )
    await evaluate(
        browser,
        f"""(() => {{
            const element = document.querySelector({json.dumps(selector)});
            if (!element) throw new Error('missing control: ' + {json.dumps(selector)});
            element.click();
        }})()""",
    )


async def select_peer(browser: Browser, node_id: str) -> None:
    await wait_for(
        lambda: evaluate(
            browser,
            f"""(() => {{
                const button = [...document.querySelectorAll('.classroom-peers button')]
                    .find(element => element.innerText.includes({json.dumps(node_id)}));
                return Boolean(button && !button.disabled);
            }})()""",
        ),
        f"enabled peer {node_id}",
    )
    await evaluate(
        browser,
        f"""(() => {{
            const button = [...document.querySelectorAll('.classroom-peers button')]
                .find(element => element.innerText.includes({json.dumps(node_id)}));
            if (!button) throw new Error('missing peer: ' + {json.dumps(node_id)});
            button.click();
        }})()""",
    )
    await wait_for(
        lambda: evaluate(
            browser,
            f"""(() => {{
                const button = document.querySelector('.classroom-peers button.selected');
                return Boolean(button && button.innerText.includes({json.dumps(node_id)}));
            }})()""",
        ),
        f"selected peer {node_id}",
    )


async def outgoing_status(browser: Browser, destination_mac: str) -> dict[str, Any]:
    return await evaluate(
        browser,
        f"""(() => {{
            const mac = {json.dumps(destination_mac)};
            const selector = '.classroom-message-list article.outgoing';
            const articles = [...document.querySelectorAll(selector)].filter(
                el => el.querySelector('p')?.textContent?.trim() === 'DATA to ' + mac
            );
            const states = articles.map(
                el => el.querySelector('span')?.textContent?.trim() ?? ''
            );
            const delivered = states.filter(text => text.startsWith('DELIVERED'));
            const failed = states.filter(text => text.startsWith('FAILED'));
            const metrics = Object.fromEntries(
                [...document.querySelectorAll('.classroom-metrics > div')].map(div => [
                    div.querySelector('span')?.textContent?.trim() ?? '',
                    div.querySelector('strong')?.textContent?.trim() ?? '',
                ])
            );
            const input = document.querySelector('input[aria-label="Message"]');
            return {{
                deliveredCount: delivered.length,
                deliveredTexts: delivered,
                failedTexts: failed,
                deliveredMetric: Number(metrics['Delivered'] ?? 0),
                retransmissionsMetric: metrics['Retransmissions / CRC'] ?? '',
                inputDisabled: input ? input.disabled : true,
            }};
        }})()""",
    )


async def wait_for_delivered(
    browser: Browser,
    destination_mac: str,
    before: dict[str, Any],
    description: str,
    *,
    min_attempts: int = 1,
) -> dict[str, Any]:
    async def check():
        status = await outgoing_status(browser, destination_mac)
        if len(status["failedTexts"]) > len(before["failedTexts"]):
            raise AssertionError(
                f"{description} entered FAILED state: {status['failedTexts']}"
            )
        if (
            status["deliveredCount"] == before["deliveredCount"] + 1
            and status["deliveredMetric"] >= before["deliveredMetric"] + 1
            and not status["inputDisabled"]
        ):
            latest = status["deliveredTexts"][-1]
            match = re.search(r"attempts\s+(\d+)", latest)
            if match and int(match.group(1)) >= min_attempts:
                return status
        return None

    return await wait_for(check, description)


async def join(browser: Browser, alias: str) -> None:
    await browser.navigate("/join")
    await browser.wait_text("Join NetForge Acceptance Classroom")
    await set_input(browser, '[data-testid="join-alias"]', alias)
    await set_input(browser, '[data-testid="join-code"]', CODE)
    await click(browser, '[data-testid="join-network"]')
    await browser.wait_text("CONNECTED")


def request_json(path: str, method: str = "GET", body=None, admin: bool = False):
    raw = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(SERVER + path, data=raw, method=method)
    request.add_header("Accept", "application/json")
    if raw is not None:
        request.add_header("Content-Type", "application/json")
    if admin:
        request.add_header("X-NetForge-Admin-Token", ADMIN)
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)


async def new_page(path: str = "/join") -> Browser:
    url = f"{DEBUG}/json/new?{urllib.parse.quote(FRONTEND + path, safe=':/?=&')}"
    request = urllib.request.Request(url, method="PUT")
    with urllib.request.urlopen(request, timeout=5) as response:
        target = json.load(response)
    browser = Browser(target["webSocketDebuggerUrl"])
    await browser.__aenter__()
    return browser


async def main() -> None:
    page_a = await new_page()
    page_b = await new_page()
    try:
        await join(page_a, "Alice")
        await join(page_b, "Bob")
        nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
        browser_nodes = [node for node in nodes if node["client_type"] == "browser"]
        assert len(browser_nodes) == 2
        node_a = next(node for node in browser_nodes if "Alice" in node["node_id"])
        node_b = next(node for node in browser_nodes if "Bob" in node["node_id"])
        await wait_for(
            lambda: evaluate(
                page_a,
                f"document.body.innerText.includes({json.dumps(node_b['node_id'])})",
            ),
            "Alice peer discovery",
        )
        bob_mac = str(node_b["virtual_mac"])
        before_b2b = await outgoing_status(page_a, bob_mac)
        await select_peer(page_a, str(node_b["node_id"]))
        await set_input(
            page_a, 'input[aria-label="Message"]', "Classroom Browser to Browser"
        )
        await click(page_a, 'button[aria-label="Send message"]')
        await page_b.wait_text("Classroom Browser to Browser")
        await wait_for_delivered(page_a, bob_mac, before_b2b, "Browser to Browser ACK")
        await browser_to_native(page_a)
        await retransmission(page_a, node_a, node_b)
        await vlan_visibility(page_a, node_b)
        await disconnect_and_rejoin(page_b, str(node_b["session_id"]))
        await admission_security()
        await mobile_view(page_b)
        await server_dashboard()
        await page_a.screenshot("classroom-participants.png")
        print("PASS NetForge Classroom core acceptance")
    finally:
        await page_b.__aexit__(None, None, None)
        await page_a.__aexit__(None, None, None)


async def browser_to_native(browser: Browser) -> None:
    nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
    native_node = next(
        (node for node in nodes if node["node_id"] == "NATIVE-CLASSROOM"),
        None,
    )
    assert native_node is not None, f"NATIVE-CLASSROOM missing from /nodes: {nodes}"
    native_mac = str(native_node["virtual_mac"])
    await browser.wait_text("NATIVE-CLASSROOM")
    before = await outgoing_status(browser, native_mac)
    await select_peer(browser, "NATIVE-CLASSROOM")
    await set_input(
        browser, 'input[aria-label="Message"]', "Classroom Browser to Native"
    )
    await click(browser, 'button[aria-label="Send message"]')

    async def native_received() -> bool:
        native = await asyncio.to_thread(
            http_json, "http://127.0.0.1:8001/api/v1/snapshot"
        )
        return any(
            item["payload_text"] == "Classroom Browser to Native"
            for item in native["received_messages"]
        )

    await wait_for(native_received, "Browser to Native application delivery")
    await wait_for_delivered(browser, native_mac, before, "Browser to Native ACK")


async def retransmission(
    browser: Browser, node_a: dict[str, object], node_b: dict[str, object]
) -> None:
    _, rule = await asyncio.to_thread(
        request_json,
        "/api/v1/faults",
        "POST",
        {
            "fault_type": "drop_ack",
            "source_node_id": node_a["node_id"],
            "destination_node_id": node_b["node_id"],
            "frame_type": "DATA",
        },
        True,
    )
    try:
        bob_mac = str(node_b["virtual_mac"])
        before = await outgoing_status(browser, bob_mac)
        await select_peer(browser, str(node_b["node_id"]))
        await set_input(browser, 'input[aria-label="Message"]', "Classroom ACK loss")
        await click(browser, 'button[aria-label="Send message"]')
        await wait_for(
            lambda: evaluate(
                browser,
                "document.body.innerText.includes('Retransmissions / CRC') && "
                "!document.body.innerText.includes('0 / 0')",
            ),
            "visible retransmission",
        )
        await wait_for_delivered(
            browser,
            bob_mac,
            before,
            "retransmitted message ACK",
            min_attempts=2,
        )
    finally:
        await asyncio.to_thread(
            request_json, f"/api/v1/faults/{rule['rule_id']}", "DELETE", None, True
        )


async def vlan_visibility(browser: Browser, node_b: dict[str, object]) -> None:
    try:
        status, _ = await asyncio.to_thread(
            request_json,
            f"/api/v1/nodes/{node_b['node_id']}/vlan",
            "PUT",
            {"vlan_id": 20},
            True,
        )
        assert status == 200
        await browser.wait_text("VLAN 20")
    finally:
        await asyncio.to_thread(
            request_json,
            f"/api/v1/nodes/{node_b['node_id']}/vlan",
            "PUT",
            {"vlan_id": 10},
            True,
        )


async def admission_security() -> None:
    status, _ = await asyncio.to_thread(
        request_json,
        "/api/v1/classroom/admissions",
        "POST",
        {"node_id": "wrong-code", "virtual_mac": "02:4E:46:00:30:01", "code": "wrong"},
    )
    assert status == 403
    async with connect(
        "ws://127.0.0.1:8000/ws", origin="http://127.0.0.1:5173"
    ) as websocket:
        await websocket.send(
            encode_control(
                Hello(
                    request_id=uuid4(),
                    protocol_version=1,
                    node_id="bypass",
                    virtual_mac="02:4E:46:00:30:02",
                    client_type="browser",
                )
            )
        )
        rejected = decode_control(await websocket.recv())
        assert isinstance(rejected, Error) and rejected.code == "ADMISSION_REJECTED"
    status, _ = await asyncio.to_thread(
        request_json,
        "/api/v1/classroom/admissions",
        "POST",
        {"node_id": "over-limit", "virtual_mac": "02:4E:46:00:30:03", "code": CODE},
    )
    assert status == 409


async def disconnect_and_rejoin(browser: Browser, previous_session: str) -> None:
    await evaluate(
        browser,
        "[...document.querySelectorAll('button')]"
        ".find(e => e.innerText.includes('Disconnect')).click()",
    )
    await browser.wait_text("Join NetForge Acceptance Classroom")

    async def old_session_gone() -> bool:
        nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
        return all(node["session_id"] != previous_session for node in nodes)

    await wait_for(old_session_gone, "old Browser session cleanup")
    await join(browser, "Bob-Reconnected")

    async def new_session_visible() -> bool:
        nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
        return any(
            "Bob-Reconnected" in node["node_id"]
            and node["session_id"] != previous_session
            for node in nodes
        )

    await wait_for(
        new_session_visible, "new Browser session after voluntary disconnect"
    )


async def mobile_view(browser: Browser) -> None:
    await browser.call(
        "Emulation.setDeviceMetricsOverride",
        {"width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True},
    )
    assert await evaluate(
        browser, "document.documentElement.scrollWidth <= window.innerWidth"
    )
    leaked = await evaluate(
        browser,
        "document.documentElement.innerHTML.includes('netforge-classroom-admin') || "
        "JSON.stringify(Object.entries(localStorage)).includes('netforge-classroom-admin') || "
        "JSON.stringify(Object.entries(sessionStorage)).includes('netforge-classroom-admin')",
    )
    assert not leaked
    await browser.screenshot("classroom-mobile.png")


async def server_dashboard() -> None:
    dashboard = await new_page("/server/classroom")
    try:
        await dashboard.navigate("/server/classroom")
        await dashboard.wait_text("Participant Join URL")
        await dashboard.wait_text("BROWSER-Alice")
        await wait_for(
            lambda: evaluate(
                dashboard,
                "(() => { const img = document.querySelector('img.classroom-qr'); "
                "return Boolean(img && img.complete && img.naturalWidth > 0 "
                "&& img.src.startsWith('data:image/png;base64,')); })()",
            ),
            "local QR rendering",
        )
        text = await dashboard.text()
        assert "Logical NFP Switch" in text
        assert "Physical WLAN" in text
        assert "browser" in text and "native" in text
        await dashboard.screenshot("classroom-server-dashboard.png")
    finally:
        await dashboard.__aexit__(None, None, None)


if __name__ == "__main__":
    asyncio.run(main())
