"""Run F09-A browser acceptance checks against an already running local lab."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import signal
import urllib.request
from pathlib import Path

from websockets.asyncio.client import connect

FRONTEND = "http://127.0.0.1:5173"
DEBUG = "http://127.0.0.1:9222/json"
EVIDENCE = Path(
    os.environ.get(
        "NETFORGE_BROWSER_EVIDENCE",
        str(Path(__file__).resolve().parents[1] / "docs" / "evidence"),
    )
)


def http_json(url: str, method: str = "GET", body: dict | None = None):
    raw = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=raw, method=method)
    if raw is not None:
        request.add_header("content-type", "application/json")
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)


class Browser:
    def __init__(self, websocket_url: str):
        self.websocket_url = websocket_url
        self.websocket = None
        self.identifier = 0

    async def __aenter__(self):
        self.websocket = await connect(self.websocket_url, max_size=8 * 1024 * 1024)
        await self.call("Page.enable")
        await self.call("Runtime.enable")
        return self

    async def __aexit__(self, *_):
        await self.websocket.close()

    async def call(self, method: str, params: dict | None = None):
        self.identifier += 1
        identifier = self.identifier
        await self.websocket.send(
            json.dumps({"id": identifier, "method": method, "params": params or {}})
        )
        while True:
            response = json.loads(await self.websocket.recv())
            if response.get("id") == identifier:
                if "error" in response:
                    raise RuntimeError(response["error"])
                return response.get("result", {})

    async def navigate(self, path: str):
        await self.call("Page.navigate", {"url": FRONTEND + path})
        await asyncio.sleep(0.5)

    async def text(self):
        result = await self.call(
            "Runtime.evaluate",
            {"expression": "document.body.innerText", "returnByValue": True},
        )
        return result["result"]["value"]

    async def wait_text(self, expected: str, timeout: float = 10):
        async with asyncio.timeout(timeout):
            while expected not in (text := await self.text()):
                await asyncio.sleep(0.2)
        return text

    async def screenshot(self, name: str):
        result = await self.call(
            "Page.captureScreenshot", {"format": "png", "captureBeyondViewport": True}
        )
        EVIDENCE.mkdir(parents=True, exist_ok=True)
        (EVIDENCE / name).write_bytes(base64.b64decode(result["data"]))


async def main():
    targets = http_json(DEBUG)
    page = next(target for target in targets if target["type"] == "page")
    async with Browser(page["webSocketDebuggerUrl"]) as browser:
        await browser.navigate("/server")
        await browser.wait_text("2 registered agents")
        text = await browser.text()
        assert (
            "f09-agent-a" in text and "f09-agent-b" in text and "DEMO MODE" not in text
        )
        await browser.screenshot("f09-a-server-two-agents.png")
        await asyncio.to_thread(
            http_json, "http://127.0.0.1:8002/api/v1/disconnect", "POST", {}
        )
        await browser.wait_text("1 registered agents")
        await asyncio.to_thread(
            http_json, "http://127.0.0.1:8002/api/v1/connect", "POST", {}
        )
        await browser.wait_text("2 registered agents")
        print("PASS test_server_overview_reflects_connected_agents")

        nodes = await asyncio.to_thread(http_json, "http://127.0.0.1:8000/nodes")
        destination = next(
            node["virtual_mac"]
            for node in nodes["nodes"]
            if node["node_id"] == "f09-agent-b"
        )
        await asyncio.to_thread(
            http_json,
            "http://127.0.0.1:8001/api/v1/messages",
            "POST",
            {"destination_mac": destination, "content": "F09-A browser transmission"},
        )
        await browser.navigate("/agent")
        await browser.wait_text("NFP connected")
        async with asyncio.timeout(10):
            while True:
                text = await browser.text()
                rtt = text.split("RTT average", 1)[1].split("Transmissions", 1)[0]
                if "Transmissions\n1" in text and "Unavailable" not in rtt:
                    break
                await asyncio.sleep(0.2)
        assert "f09-agent-a" in text and "RTT average" in text
        await browser.screenshot("f09-a-agent-transmission.png")
        print("PASS test_agent_overview_reflects_connection_and_metrics")

        server_pid = int(os.environ["NETFORGE_F09_SERVER_PID"])
        os.kill(server_pid, signal.SIGSTOP)
        try:
            await browser.navigate("/server")
            await browser.wait_text("Server API error", timeout=12)
            unavailable = await browser.text()
            assert (
                "No synthetic network data is shown" in unavailable
                and "NODE-A" not in unavailable
            )
            await browser.screenshot("f09-a-server-unavailable.png")
        finally:
            os.kill(server_pid, signal.SIGCONT)
        await browser.wait_text("Server API connected", timeout=12)
        await browser.wait_text("2 registered agents", timeout=12)
        await browser.screenshot("f09-a-server-recovered.png")
        print("PASS test_frontend_handles_backend_unavailability_and_recovery")


if __name__ == "__main__":
    asyncio.run(main())
