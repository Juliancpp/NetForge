import asyncio
import socket
from contextlib import asynccontextmanager
from uuid import uuid4

import httpx
import pytest
import uvicorn
from netforge.agent import AgentConfig, AgentEngine, AgentRegistrationError
from netforge.protocol import Error, Hello, HelloAck, decode_control, encode_control
from netforge.server.config import ServerConfig
from netforge.server.main import create_app
from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus

ORIGIN = "http://127.0.0.1:5173"
CODE = "classroom-test-code"
MAC_A = "02:00:00:00:10:01"
MAC_B = "02:00:00:00:10:02"


def unused_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


@asynccontextmanager
async def classroom_server(*, max_sessions: int = 4, ticket_ttl_s: float = 60.0):
    port = unused_port()
    config = ServerConfig(
        classroom_enabled=True,
        classroom_name="Test Classroom",
        classroom_require_admission=True,
        classroom_admission_code=CODE,
        classroom_max_sessions=max_sessions,
        classroom_ticket_ttl_s=ticket_ttl_s,
        classroom_allowed_origins=(ORIGIN,),
        cors_origins=(ORIGIN,),
    )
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
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, timeout=3)


async def ticket(client: httpx.AsyncClient, node_id: str, mac: str, code: str = CODE):
    return await client.post(
        "/api/v1/classroom/admissions",
        json={"node_id": node_id, "virtual_mac": mac, "code": code},
        headers={"Origin": ORIGIN},
    )


def hello(
    node_id: str,
    mac: str,
    admission_ticket: str | None,
    *,
    client_type: str = "browser",
) -> str:
    return encode_control(
        Hello(
            request_id=uuid4(),
            protocol_version=1,
            node_id=node_id,
            virtual_mac=mac,
            client_type=client_type,
            admission_ticket=admission_ticket,
        )
    )


@pytest.mark.asyncio
async def test_classroom_rejects_wrong_code_and_direct_websocket_bypass() -> None:
    async with classroom_server() as base_url, httpx.AsyncClient(
        base_url=base_url
    ) as client:
        assert (await ticket(client, "student-a", MAC_A, "wrong")).status_code == 403
        async with connect(
            base_url.replace("http", "ws", 1) + "/ws", origin=ORIGIN
        ) as websocket:
            await websocket.send(hello("student-a", MAC_A, None))
            response = decode_control(await websocket.recv())
            assert isinstance(response, Error)
            assert response.code == "ADMISSION_REJECTED"


@pytest.mark.asyncio
async def test_classroom_ticket_is_single_use_and_identity_bound() -> None:
    async with classroom_server() as base_url, httpx.AsyncClient(
        base_url=base_url
    ) as client:
        issued = await ticket(client, "student-a", MAC_A)
        assert issued.status_code == 201
        value = issued.json()["ticket"]
        async with connect(
            base_url.replace("http", "ws", 1) + "/ws", origin=ORIGIN
        ) as websocket:
            await websocket.send(hello("student-a", MAC_A, value))
            response = decode_control(await websocket.recv())
            assert isinstance(response, HelloAck)
            nodes = (await client.get("/nodes")).json()["nodes"]
            assert nodes[0]["client_type"] == "browser"
        async with connect(
            base_url.replace("http", "ws", 1) + "/ws", origin=ORIGIN
        ) as same_identity_replay:
            await same_identity_replay.send(hello("student-a", MAC_A, value))
            response = decode_control(await same_identity_replay.recv())
            assert isinstance(response, Error)
            assert response.code == "ADMISSION_REJECTED"
        async with connect(
            base_url.replace("http", "ws", 1) + "/ws", origin=ORIGIN
        ) as other_identity_replay:
            await other_identity_replay.send(hello("student-b", MAC_B, value))
            response = decode_control(await other_identity_replay.recv())
            assert isinstance(response, Error)
            assert response.code == "ADMISSION_REJECTED"
        reissued = await ticket(client, "student-a", MAC_A)
        assert reissued.status_code == 201
        async with connect(
            base_url.replace("http", "ws", 1) + "/ws", origin=ORIGIN
        ) as websocket:
            await websocket.send(hello("student-a", MAC_A, reissued.json()["ticket"]))
            assert isinstance(decode_control(await websocket.recv()), HelloAck)


@pytest.mark.asyncio
async def test_classroom_rejects_expired_ticket() -> None:
    async with classroom_server(ticket_ttl_s=0.05) as base_url, httpx.AsyncClient(
        base_url=base_url
    ) as client:
        issued = await ticket(client, "student-a", MAC_A)
        assert issued.status_code == 201
        await asyncio.sleep(0.08)
        async with connect(
            base_url.replace("http", "ws", 1) + "/ws", origin=ORIGIN
        ) as websocket:
            await websocket.send(hello("student-a", MAC_A, issued.json()["ticket"]))
            response = decode_control(await websocket.recv())
            assert isinstance(response, Error)
            assert response.code == "ADMISSION_REJECTED"


@pytest.mark.asyncio
async def test_classroom_origin_and_native_agent_compatibility(tmp_path) -> None:
    async with classroom_server() as base_url, httpx.AsyncClient(
        base_url=base_url
    ) as client:
        with pytest.raises(InvalidStatus):
            async with connect(
                base_url.replace("http", "ws", 1) + "/ws",
                origin="http://evil.example:5173",
            ):
                pass
        issued = await ticket(client, "native-a", MAC_A)
        assert issued.status_code == 201
        agent = AgentEngine.from_config(
            AgentConfig(
                server_url=base_url.replace("http", "ws", 1) + "/ws",
                data_dir=tmp_path / "native-a",
                admission_ticket=issued.json()["ticket"],
                persistence_enabled=False,
            ),
            "native-a",
            MAC_A,
        )
        try:
            await agent.connect()
            nodes = (await client.get("/nodes")).json()["nodes"]
            assert nodes[0]["client_type"] == "native"
            await agent.disconnect()
            with pytest.raises(AgentRegistrationError, match="ADMISSION_REJECTED"):
                await agent.connect()
        finally:
            await agent.close()


@pytest.mark.asyncio
async def test_classroom_enforces_concurrent_participant_limit() -> None:
    async with classroom_server(max_sessions=1) as base_url, httpx.AsyncClient(
        base_url=base_url
    ) as client:
        issued = (await ticket(client, "student-a", MAC_A)).json()["ticket"]
        async with connect(
            base_url.replace("http", "ws", 1) + "/ws", origin=ORIGIN
        ) as websocket:
            await websocket.send(hello("student-a", MAC_A, issued))
            assert isinstance(decode_control(await websocket.recv()), HelloAck)
            refused = await ticket(client, "student-b", MAC_B)
            assert refused.status_code == 409
