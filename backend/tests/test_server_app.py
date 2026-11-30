import asyncio
import socket
from contextlib import asynccontextmanager
from uuid import UUID

import httpx
import pytest
import uvicorn
from netforge.protocol import (
    Error,
    FrameType,
    Heartbeat,
    Hello,
    HelloAck,
    NFPFrame,
    decode_control,
    encode_control,
    encode_frame,
    mac_to_bytes,
)
from netforge.server.config import ServerConfig
from netforge.server.main import create_app
from websockets.asyncio.client import connect

MAC_A = "02:00:00:00:00:01"
MAC_B = "02:00:00:00:00:02"
REQUEST_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")


def unused_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


@asynccontextmanager
async def live_server(config: ServerConfig | None = None):
    port = unused_port()
    server = uvicorn.Server(
        uvicorn.Config(
            create_app(config),
            host="127.0.0.1",
            port=port,
            log_level="warning",
            access_log=False,
        )
    )
    task = asyncio.create_task(server.serve())
    for _ in range(100):
        if server.started:
            break
        await asyncio.sleep(0.01)
    else:
        server.should_exit = True
        await task
        raise AssertionError("Uvicorn did not start")
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, timeout=3)


def hello(node_id: str = "node-a", mac: str = MAC_A) -> str:
    return encode_control(
        Hello(request_id=REQUEST_ID, protocol_version=1, node_id=node_id, virtual_mac=mac)
    )


@pytest.mark.asyncio
async def test_health_and_empty_snapshot() -> None:
    async with live_server() as base_url, httpx.AsyncClient(base_url=base_url) as client:
        assert (await client.get("/health")).json() == {
            "status": "ok",
            "service": "netforge",
            "online_nodes": 0,
        }
        snapshot = (await client.get("/snapshot")).json()
        assert snapshot["nodes"] == []
        assert snapshot["events"] == []
        assert snapshot["protocol_version"] == 1


@pytest.mark.asyncio
async def test_server_cors_allows_configured_frontend_origin() -> None:
    origin = "http://127.0.0.1:5173"
    async with live_server() as base_url, httpx.AsyncClient(base_url=base_url) as client:
        response = await client.get("/health", headers={"Origin": origin})
        assert response.headers["access-control-allow-origin"] == origin
        preflight = await client.options(
            "/api/v1/mac-table",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "DELETE",
                "Access-Control-Request-Headers": "X-NetForge-Admin-Token",
            },
        )
        assert preflight.status_code == 200
        assert "DELETE" in preflight.headers["access-control-allow-methods"]
        assert "x-netforge-admin-token" in preflight.headers["access-control-allow-headers"].lower()


@pytest.mark.asyncio
async def test_websocket_registers_node_and_exposes_it_via_rest() -> None:
    async with live_server() as base_url, httpx.AsyncClient(base_url=base_url) as client:
        async with connect(base_url.replace("http", "ws", 1) + "/ws") as websocket:
            await websocket.send(hello())
            response = decode_control(await websocket.recv())
            assert isinstance(response, HelloAck)
            assert response.node_id == "node-a"
            assert response.vlan_id == 10
            nodes = (await client.get("/nodes")).json()["nodes"]
            assert len(nodes) == 1
            assert nodes[0]["virtual_mac"] == MAC_A
            assert nodes[0]["status"] == "online"


@pytest.mark.asyncio
async def test_binary_before_hello_is_rejected() -> None:
    async with live_server() as base_url:
        async with connect(base_url.replace("http", "ws", 1) + "/ws") as websocket:
            await websocket.send(b"not-a-frame")
            response = decode_control(await websocket.recv())
            assert isinstance(response, Error)
            assert response.code == "NOT_REGISTERED"


@pytest.mark.asyncio
async def test_heartbeat_and_valid_frame_emit_observable_events() -> None:
    async with live_server() as base_url, httpx.AsyncClient(base_url=base_url) as client:
        async with connect(base_url.replace("http", "ws", 1) + "/ws") as websocket:
            await websocket.send(hello())
            registered = decode_control(await websocket.recv())
            assert isinstance(registered, HelloAck)
            await websocket.send(
                encode_control(
                    Heartbeat(
                        request_id=REQUEST_ID,
                        protocol_version=1,
                        session_id=registered.session_id,
                        node_id="node-a",
                        sent_monotonic_ms=1,
                    )
                )
            )
            frame = NFPFrame(
                destination_mac=mac_to_bytes(MAC_B),
                source_mac=mac_to_bytes(MAC_A),
                vlan_id=10,
                sequence_number=1,
                payload=b"event",
                frame_type=FrameType.DATA,
            )
            await websocket.send(encode_frame(frame))
            events = (await client.get("/snapshot")).json()["events"]
            categories = [event["category"] for event in events]
            assert categories[:2] == ["NODE_ONLINE", "HEARTBEAT"]
            assert "MAC_LEARNED" in categories
            assert "FRAME_RECEIVED" in categories
            assert "FRAME_FLOODED" in categories


@pytest.mark.asyncio
async def test_duplicate_identity_and_invalid_frame_are_reported() -> None:
    config = ServerConfig(liveness_sweep_interval_s=60)
    async with live_server(config) as base_url:
        async with connect(base_url.replace("http", "ws", 1) + "/ws") as first:
            await first.send(hello())
            assert isinstance(decode_control(await first.recv()), HelloAck)
            async with connect(base_url.replace("http", "ws", 1) + "/ws") as duplicate:
                await duplicate.send(hello())
                response = decode_control(await duplicate.recv())
                assert isinstance(response, Error)
                assert response.code == "DUPLICATE_IDENTITY"
            await first.send(b"NFX")
            response = decode_control(await first.recv())
            assert isinstance(response, Error)
            assert response.code == "INVALID_FRAME"
