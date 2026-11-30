import asyncio
import socket
from contextlib import asynccontextmanager
from uuid import uuid4

import httpx
import pytest
import uvicorn
from netforge.agent import AgentConfig, AgentDisconnectedError, AgentEngine, AgentError
from netforge.agent.main import create_app as create_agent_app
from netforge.agent.models import AgentSession, ConnectionState, TransmissionStatus
from netforge.protocol import (
    ForwardingEnvelope,
    FrameType,
    NFPFrame,
    encode_envelope,
    encode_frame,
    mac_to_bytes,
)
from netforge.server.config import ServerConfig
from netforge.server.main import create_app as create_server_app

MAC_A = "02:00:00:00:00:01"
MAC_B = "02:00:00:00:00:02"


def unused_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


@asynccontextmanager
async def running_app(app):
    port = unused_port()
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", access_log=False)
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


async def start_server_on_port(app, port: int):
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", access_log=False)
    )
    task = asyncio.create_task(server.serve())
    for _ in range(100):
        if server.started:
            return server, task
        await asyncio.sleep(0.01)
    server.should_exit = True
    await task
    raise AssertionError("Uvicorn did not start")


def config(tmp_path, server_base: str) -> AgentConfig:
    return AgentConfig(
        server_url=server_base.replace("http", "ws", 1) + "/ws",
        data_dir=tmp_path,
        heartbeat_interval_s=1,
        reconnect_initial_delay_s=0.05,
        reconnect_max_delay_s=0.1,
    )


@pytest.mark.asyncio
async def test_agent_registers_sends_data_and_never_claims_delivery(tmp_path) -> None:
    server_config = ServerConfig(heartbeat_interval_s=1, offline_timeout_s=4)
    async with running_app(create_server_app(server_config)) as server_base:
        first = AgentEngine.from_config(config(tmp_path / "a", server_base), "node-a", MAC_A)
        second = AgentEngine.from_config(config(tmp_path / "b", server_base), "node-b", MAC_B)
        try:
            first_status = await first.connect()
            second_status = await second.connect()
            assert first_status["session_id"] != second_status["session_id"]
            nodes = await first.refresh_nodes()
            assert {node["node_id"] for node in nodes} == {"node-a", "node-b"}
            sent = await first.send_text(MAC_B, "hello from node-a")
            assert sent["frame"]["status"] == TransmissionStatus.SENT_TO_SERVER
            assert second.state.frames_received == 0
            await asyncio.sleep(1.05)
            async with httpx.AsyncClient(base_url=server_base) as client:
                events = (await client.get("/snapshot")).json()["events"]
            categories = [event["category"] for event in events]
            assert "FRAME_RECEIVED" in categories
            assert "HEARTBEAT" in categories
            assert any(event.category == "HEARTBEAT_SENT" for event in first.events.recent())
        finally:
            await first.close()
            await second.close()


@pytest.mark.asyncio
async def test_agent_rejects_send_while_disconnected_and_server_unavailable(tmp_path) -> None:
    engine = AgentEngine.from_config(
        AgentConfig(
            server_url="ws://127.0.0.1:9/ws",
            data_dir=tmp_path,
            reconnect_initial_delay_s=0.05,
            reconnect_max_delay_s=0.1,
        ),
        "node-a",
        MAC_A,
    )
    try:
        with pytest.raises(AgentDisconnectedError):
            await engine.send_text(MAC_B, "offline")
        with pytest.raises(AgentError):
            await engine.connect()
        assert (await engine.state.snapshot())["connection_state"] in {
            ConnectionState.ERROR,
            ConnectionState.RECONNECTING,
        }
    finally:
        await engine.close()


@pytest.mark.asyncio
async def test_heartbeat_starts_once_after_registration_and_stops_on_disconnect(tmp_path) -> None:
    server_config = ServerConfig(heartbeat_interval_s=1, offline_timeout_s=4)
    async with running_app(create_server_app(server_config)) as server_base:
        engine = AgentEngine.from_config(config(tmp_path, server_base), "node-a", MAC_A)
        try:
            await engine.connect()
            first_task = engine._heartbeat_task
            assert first_task is not None
            await engine.connect()
            assert engine._heartbeat_task is first_task
            await asyncio.sleep(1.05)
            assert any(event.category == "HEARTBEAT_SENT" for event in engine.events.recent())
            await engine.disconnect()
            assert engine._heartbeat_task is None
            assert engine._receiver_task is None
        finally:
            await engine.close()


@pytest.mark.asyncio
async def test_network_loss_reconnects_with_a_new_server_session(tmp_path) -> None:
    port = unused_port()
    base_url = f"http://127.0.0.1:{port}"
    first_server, first_task = await start_server_on_port(create_server_app(), port)
    engine = AgentEngine.from_config(config(tmp_path, base_url), "node-a", MAC_A)
    try:
        first_session = (await engine.connect())["session_id"]
        first_server.should_exit = True
        await asyncio.wait_for(first_task, timeout=3)
        for _ in range(100):
            if (await engine.state.snapshot())["connection_state"] == ConnectionState.RECONNECTING:
                break
            await asyncio.sleep(0.01)
        second_server, second_task = await start_server_on_port(create_server_app(), port)
        try:
            for _ in range(200):
                snapshot = await engine.state.snapshot()
                if snapshot["connection_state"] == ConnectionState.ONLINE:
                    break
                await asyncio.sleep(0.01)
            snapshot = await engine.state.snapshot()
            assert snapshot["connection_state"] == ConnectionState.ONLINE
            assert snapshot["session_id"] != first_session
        finally:
            second_server.should_exit = True
            await asyncio.wait_for(second_task, timeout=3)
    finally:
        await engine.close()


@pytest.mark.asyncio
async def test_receiver_accepts_only_valid_local_binary_frames(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    await engine.state.establish(
        AgentSession(session_id=uuid4(), vlan_id=10, heartbeat_interval_s=5),
        engine.config.server_url,
    )
    valid = NFPFrame(
        destination_mac=mac_to_bytes(MAC_A),
        source_mac=mac_to_bytes(MAC_B),
        vlan_id=10,
        sequence_number=1,
        payload=b"unit receive",
        frame_type=FrameType.DATA,
    )
    await engine._receive_frame(encode_frame(valid))
    assert engine.state.frames_received == 1
    wrong_destination = NFPFrame(
        destination_mac=mac_to_bytes("02:00:00:00:00:03"),
        source_mac=mac_to_bytes(MAC_B),
        vlan_id=10,
        sequence_number=2,
        payload=b"wrong",
        frame_type=FrameType.DATA,
    )
    await engine._receive_frame(encode_frame(wrong_destination))
    corrupted = bytearray(encode_frame(valid))
    corrupted[-1] ^= 1
    await engine._receive_frame(bytes(corrupted))
    assert engine.state.frames_received == 1
    assert engine.state.crc_errors == 1


@pytest.mark.asyncio
async def test_receiver_delivers_enveloped_data_with_original_session_context(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    await engine.state.establish(
        AgentSession(session_id=uuid4(), vlan_id=10, heartbeat_interval_s=5),
        engine.config.server_url,
    )
    origin = uuid4()
    addressed = NFPFrame(
        destination_mac=mac_to_bytes(MAC_A),
        source_mac=mac_to_bytes(MAC_B),
        vlan_id=10,
        sequence_number=4,
        payload="mensaje válido".encode(),
        frame_type=FrameType.DATA,
    )
    envelope = encode_envelope(ForwardingEnvelope(origin, encode_frame(addressed)))
    await engine._receive_frame(envelope)
    received = engine.state.received_messages[-1]
    assert received.source_session_id == origin
    assert received.payload_text == "mensaje válido"
    other = NFPFrame(
        destination_mac=mac_to_bytes("02:00:00:00:00:03"),
        source_mac=mac_to_bytes(MAC_B),
        vlan_id=10,
        sequence_number=5,
        payload=b"filtered",
        frame_type=FrameType.DATA,
    )
    await engine._receive_frame(encode_envelope(ForwardingEnvelope(origin, encode_frame(other))))
    assert len(engine.state.received_messages) == 1


@pytest.mark.asyncio
async def test_local_api_connect_status_message_and_disconnect(tmp_path) -> None:
    async with running_app(create_server_app()) as server_base:
        agent_config = config(tmp_path / "agent", server_base)
        engine = AgentEngine.from_config(agent_config, "node-a", MAC_A)
        async with running_app(create_agent_app(agent_config, engine=engine)) as agent_base:
            async with httpx.AsyncClient(base_url=agent_base) as client:
                assert (await client.get("/api/v1/health")).status_code == 200
                assert (await client.get("/api/v1/status")).status_code == 200
                assert (await client.get("/api/v1/snapshot")).status_code == 200
                assert (await client.post("/api/v1/messages", json={})).status_code == 422
                offline = await client.post(
                    "/api/v1/messages",
                    json={"destination_mac": MAC_B, "content": "offline"},
                )
                assert offline.status_code == 409
                response = await client.post(
                    "/api/v1/connect", json={"server_url": agent_config.server_url}
                )
                assert response.status_code == 200
                assert response.json()["connection_state"] == ConnectionState.ONLINE
                message = await client.post(
                    "/api/v1/messages",
                    json={"destination_mac": MAC_B, "content": "local API message"},
                )
                assert message.status_code == 200
                assert message.json()["frame"]["status"] == TransmissionStatus.SENT_TO_SERVER
                assert (await client.get("/api/v1/frames")).json()["count"] == 1
                assert (await client.get("/api/v1/nodes")).status_code == 200
                assert (await client.post("/api/v1/disconnect")).json() == {
                    "status": "disconnected"
                }
