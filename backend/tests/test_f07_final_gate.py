import asyncio

import httpx
import pytest
from netforge.agent import AgentConfig, AgentEngine, AgentError
from netforge.agent.models import AgentSession
from netforge.agent.reliability import new_pending
from netforge.protocol import FrameType, NFPFrame, build_ack_frame, encode_frame, mac_to_bytes
from netforge.server.config import ServerConfig
from netforge.server.main import create_app

from test_switching_integration import (
    MAC_A,
    MAC_B,
    agent_config,
    running_app,
    wait_for,
    wait_for_value,
)


@pytest.mark.asyncio
async def test_bidirectional_concurrent_delivery_without_deadlock(tmp_path) -> None:
    async with running_app(create_app(ServerConfig(offline_timeout_s=10))) as base_url:
        a = AgentEngine.from_config(agent_config(tmp_path / "a", base_url), "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await asyncio.wait_for(asyncio.gather(a.connect(), b.connect()), 3)
            await asyncio.wait_for(
                asyncio.gather(a.send_text(MAC_B, "a-to-b"), b.send_text(MAC_A, "b-to-a")),
                3,
            )
            await wait_for(lambda: a._pending is None and b._pending is None)
            assert [m.payload_text for m in b.state.received_messages] == ["a-to-b"]
            assert [m.payload_text for m in a.state.received_messages] == ["b-to-a"]
            assert a.metrics.counters["retransmissions"] == 0
            assert b.metrics.counters["retransmissions"] == 0
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_concurrent_local_sends_preserve_stop_and_wait(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    session = __import__("uuid").uuid4()
    await engine.state.establish(AgentSession(session, 10, 5), "ws://test/ws")

    class Socket:
        async def send(self, _: bytes) -> None:
            return None

        async def close(self) -> None:
            return None

    engine._websocket = Socket()
    results = await asyncio.gather(
        engine.send_text(MAC_B, "one"), engine.send_text(MAC_B, "two"), return_exceptions=True
    )
    assert sum(isinstance(result, AgentError) for result in results) == 1
    assert engine._pending is not None
    assert engine._pending.frame.sequence_number == 0
    await engine.disconnect()


@pytest.mark.asyncio
async def test_ack_timeout_race_has_single_terminal_transition(tmp_path) -> None:
    engine = AgentEngine.from_config(AgentConfig(data_dir=tmp_path), "node-a", MAC_A)
    session = __import__("uuid").uuid4()
    frame = NFPFrame(
        destination_mac=mac_to_bytes(MAC_B),
        source_mac=mac_to_bytes(MAC_A),
        vlan_id=10,
        sequence_number=1,
        payload=b"race",
        frame_type=FrameType.DATA,
    )
    pending = new_pending(session, frame, encode_frame(frame))
    engine._pending = pending
    engine._pending_task = asyncio.create_task(engine._wait_for_ack(pending))
    await engine._accept_ack(build_ack_frame(frame, session))
    await asyncio.wait_for(engine._pending_task, 1)
    assert engine._pending is None
    assert engine.metrics.counters["delivered_transmissions"] == 1
    assert engine.metrics.counters["retransmissions"] == 0


@pytest.mark.asyncio
async def test_disconnect_during_waiting_ack_cancels_pending(tmp_path) -> None:
    async with running_app(create_app(ServerConfig(offline_timeout_s=10))) as base_url:
        a = AgentEngine.from_config(agent_config(tmp_path / "a", base_url), "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            first = await a.connect()
            await b.connect()
            await a.send_text(MAC_B, "before disconnect")
            old_task = a._pending_task
            assert a._pending is not None
            await a.disconnect()
            assert old_task is None or old_task.done()
            assert a.metrics.counters["failed_transmissions"] == 1
            second = await a.connect()
            assert second["session_id"] != first["session_id"]
            await a.send_text(MAC_B, "after reconnect")
            await wait_for(lambda: len(b.state.received_messages) == 2)
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_vlan_change_during_waiting_ack_invalidates_pending(tmp_path) -> None:
    token = "gate-token"
    async with running_app(
        create_app(ServerConfig(admin_token=token, offline_timeout_s=10))
    ) as base_url:
        a = AgentEngine.from_config(agent_config(tmp_path / "a", base_url), "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            async with httpx.AsyncClient(base_url=base_url) as client:
                await client.post(
                    "/api/v1/faults",
                    json={
                        "fault_type": "drop_ack",
                        "source_node_id": "node-a",
                        "destination_node_id": "node-b",
                    },
                    headers={"X-NetForge-Admin-Token": token},
                )
            await a.send_text(MAC_B, "vlan-old")
            await wait_for(lambda: len(b.state.received_messages) == 1 and a._pending is not None)
            async with httpx.AsyncClient(base_url=base_url) as client:
                response = await client.put(
                    "/api/v1/nodes/node-a/vlan",
                    json={"vlan_id": 20},
                    headers={"X-NetForge-Admin-Token": token},
                )
                assert response.status_code == 200
            await wait_for(lambda: a._pending is None)
            assert a.metrics.counters["failed_transmissions"] >= 1
            async with httpx.AsyncClient(base_url=base_url) as client:
                await client.put(
                    "/api/v1/nodes/node-a/vlan",
                    json={"vlan_id": 10},
                    headers={"X-NetForge-Admin-Token": token},
                )
            await wait_for_value(a.state.snapshot, lambda snapshot: snapshot["vlan_id"] == 10)
            await a.send_text(MAC_B, "vlan-new")
            await wait_for(lambda: len(b.state.received_messages) == 2)
        finally:
            await a.close()
            await b.close()
