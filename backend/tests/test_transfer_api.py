import asyncio
import hashlib
import json
from contextlib import AsyncExitStack
from dataclasses import replace

import httpx
import pytest
from netforge.agent import AgentEngine
from netforge.agent.main import create_app as agent_app
from netforge.server.config import ServerConfig
from netforge.server.main import create_app
from websockets.asyncio.client import connect

from test_switching_integration import MAC_A, MAC_B, agent_config, running_app

API = "/api/v1/transfers"
DATA = bytes(range(256)) * 40


@pytest.fixture
async def lab(tmp_path, request):
    async with AsyncExitStack() as stack:
        server = await stack.enter_async_context(
            running_app(create_app(ServerConfig(admin_token="t")))
        )
        clients = []
        engines = []
        for label, mac in (("a", MAC_A), ("b", MAC_B)):
            cfg = replace(
                agent_config(tmp_path / label, server),
                max_transfer_bytes=len(DATA),
                **getattr(request, "param", {}),
            )
            engine = AgentEngine.from_config(cfg, "node-" + label, mac)
            url = await stack.enter_async_context(running_app(agent_app(cfg, engine=engine)))
            client = await stack.enter_async_context(httpx.AsyncClient(base_url=url))
            assert (await client.post("/api/v1/connect", json={})).status_code == 200
            clients.append(client)
            engines.append(engine)
        yield *clients, *engines, server


async def upload(client, name="example.bin", data=DATA, mac=MAC_B):
    return await client.post(API, files={"file": (name, data)}, data={"destination_mac": mac})


async def completed(client, tid):
    async with asyncio.timeout(5):
        while True:
            response = await client.get(f"{API}/{tid}")
            response.raise_for_status()
            rec = response.json()
            if rec["status"] == "COMPLETED":
                return rec
            assert rec["status"] not in {"FAILED", "CANCELLED"}, rec
            await asyncio.sleep(0.01)


async def latency(url):
    async with httpx.AsyncClient(base_url=url) as client:
        response = await client.put(
            "/api/v1/network-conditions",
            headers={"X-NetForge-Admin-Token": "t"},
            json={
                "condition_id": "slow",
                "source_node_id": "node-a",
                "destination_node_id": "node-b",
                "latency_ms": 60,
                "jitter_ms": 0,
                "packet_loss": 0,
                "bit_error_rate": 0,
            },
        )
        response.raise_for_status()


async def test_transfer_api_upload_completes_end_to_end(lab):
    a, b, _, receiver, _ = lab
    response = await upload(a)
    assert response.status_code == 202, response.text
    tid = response.json()["transfer_id"]
    print("HTTP 202", response.text)
    await completed(a, tid)
    incoming = await completed(b, tid)
    assert incoming["direction"] == "incoming"
    assert (receiver.transfer_root / "received" / incoming["filename"]).read_bytes() == DATA


async def test_completed_incoming_transfer_download_matches_original(lab):
    a, b, *_ = lab
    tid = (await upload(a)).json()["transfer_id"]
    await completed(a, tid)
    response = await b.get(f"{API}/{tid}/download")
    assert response.status_code == 200
    assert len(response.content) == len(DATA) and response.content == DATA
    assert hashlib.sha256(response.content).digest() == hashlib.sha256(DATA).digest()
    assert "attachment" in response.headers["content-disposition"]
    assert "example.bin" in response.headers["content-disposition"]
    print(
        "HTTP 200",
        response.headers["content-disposition"],
        hashlib.sha256(response.content).hexdigest(),
    )


async def test_transfer_history_and_progress_are_consistent(lab):
    a, b, _, _, server = lab
    await latency(server)
    url = str(a.base_url).replace("http:", "ws:").rstrip("/") + "/ws/v1/events"
    async with connect(url) as ws:
        tid = (await upload(a)).json()["transfer_id"]
        async with asyncio.timeout(5):
            while True:
                event = json.loads(await ws.recv())
                if (
                    event["category"] == "TRANSFER_PROGRESS"
                    and event["details"]["completed_chunks"]
                ):
                    break
        progress = (await a.get(f"{API}/{tid}")).json()
        assert progress["status"] == "TRANSFERRING"
        assert 0 < progress["confirmed_bytes"] == 1480 * progress["completed_chunks"] < len(DATA)
        assert progress["progress_percentage"] == 100 * progress["confirmed_bytes"] / len(DATA)
        await completed(a, tid)
    for client, direction in ((a, "outgoing"), (b, "incoming")):
        (rec,) = (await client.get(API)).json()["transfers"]
        assert rec["direction"] == direction and rec["status"] == "COMPLETED"
        assert rec["confirmed_bytes"] == len(DATA)
        assert rec["completed_chunks"] == rec["total_chunks"]
        assert (await client.get("/api/v1/snapshot")).json()["transfers"] == [rec]


async def test_transfer_api_rejects_invalid_uploads_and_downloads(lab):
    a, b, _, receiver, server = lab
    assert (await upload(a, data=DATA + b"x")).status_code == 413
    assert (await upload(a, mac="invalid")).status_code == 422
    for name in ("../escape", ".hidden"):
        assert (await upload(a, name=name)).status_code == 422
    assert (await a.get(API + "/missing")).status_code == 404
    assert (await a.get(API + "/missing/download")).status_code == 404
    await latency(server)
    tid = (await upload(a)).json()["transfer_id"]
    async with asyncio.timeout(3):
        while (await b.get(f"{API}/{tid}")).status_code == 404:
            await asyncio.sleep(0.01)
    assert (await b.get(f"{API}/{tid}/download")).status_code == 409
    assert (await a.get(f"{API}/{tid}/download")).status_code == 409
    await completed(a, tid)
    path = receiver.transfer_root / "received/example.bin"
    path.unlink()
    path.symlink_to(__file__)
    assert (await b.get(f"{API}/{tid}/download")).status_code == 404
    await a.post("/api/v1/disconnect")
    assert (await upload(a)).status_code == 409


async def test_transfer_api_busy_and_shutdown_cleanup(lab):
    a, b, sender, receiver, server = lab
    await latency(server)
    tid = (await upload(a)).json()["transfer_id"]
    task = sender.transfers.task
    assert (await upload(a)).status_code == 409
    assert sender.transfers.task is task
    assert (
        await a.post("/api/v1/messages", json={"destination_mac": MAC_B, "content": "busy"})
    ).status_code == 409
    async with asyncio.timeout(3):
        while (await b.get(f"{API}/{tid}")).status_code == 404:
            await asyncio.sleep(0.01)
    await sender.close()
    await receiver.close()
    assert task.cancelled()
    assert (await a.get(f"{API}/{tid}")).json()["status"] == "CANCELLED"
    assert not list((sender.transfer_root / "uploads").iterdir())
    assert not list((receiver.transfer_root / "received").iterdir())
