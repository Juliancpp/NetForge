import asyncio
import socket
from contextlib import asynccontextmanager

import httpx
import pytest
import uvicorn
from netforge.agent import AgentConfig, AgentEngine
from netforge.server.config import ServerConfig
from netforge.server.main import create_app

MAC_A = "02:00:00:00:00:01"
MAC_B = "02:00:00:00:00:02"
MAC_C = "02:00:00:00:00:03"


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


def agent_config(tmp_path, base_url: str) -> AgentConfig:
    return AgentConfig(
        server_url=base_url.replace("http", "ws", 1) + "/ws",
        data_dir=tmp_path,
        heartbeat_interval_s=1,
        reconnect_initial_delay_s=0.05,
        reconnect_max_delay_s=0.1,
    )


async def wait_for(predicate) -> None:
    for _ in range(100):
        if predicate():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("timed out waiting for expected switching result")


@pytest.mark.asyncio
async def test_three_agents_flood_learn_forward_and_isolate_vlans(tmp_path) -> None:
    config = ServerConfig(admin_token="local-test-token", offline_timeout_s=10)
    async with running_app(create_app(config)) as base_url:
        a = AgentEngine.from_config(agent_config(tmp_path / "a", base_url), "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        c = AgentEngine.from_config(agent_config(tmp_path / "c", base_url), "node-c", MAC_C)
        replacement_b: AgentEngine | None = None
        try:
            a_status = await a.connect()
            b_status = await b.connect()
            await c.connect()
            assert {a_status["vlan_id"], b_status["vlan_id"]} == {10}
            async with httpx.AsyncClient(base_url=base_url) as client:
                assert (await client.get("/api/v1/mac-table")).json()["entries"] == []

            await a.send_text(MAC_B, "flood to node-b")
            await wait_for(lambda: len(b.state.received_messages) == 1)
            assert b.state.received_messages[-1].payload_text == "flood to node-b"
            assert len(c.state.received_messages) == 0
            assert any(event.category == "FRAME_REJECTED" for event in c.events.recent())

            await b.send_text(MAC_A, "learn node-b")
            await wait_for(lambda: len(a.state.received_messages) == 1)
            await a.send_text(MAC_B, "known unicast")
            await wait_for(lambda: len(b.state.received_messages) == 2)
            assert len(c.state.received_messages) == 0

            async with httpx.AsyncClient(base_url=base_url) as client:
                snapshot = (await client.get("/snapshot")).json()
                assert snapshot["metrics"]["flooded_frames"] == 1
                assert snapshot["metrics"]["flood_copies"] == 2
                assert snapshot["metrics"]["frames_forwarded"] >= 2
                table = (await client.get("/api/v1/mac-table")).json()["entries"]
                assert {(entry["vlan_id"], entry["mac"]) for entry in table} == {
                    (10, MAC_A),
                    (10, MAC_B),
                }
                unauthorized = await client.put("/api/v1/nodes/node-c/vlan", json={"vlan_id": 20})
                assert unauthorized.status_code == 403
                reassigned = await client.put(
                    "/api/v1/nodes/node-c/vlan",
                    json={"vlan_id": 20},
                    headers={"X-NetForge-Admin-Token": "local-test-token"},
                )
                assert reassigned.status_code == 200
            await wait_for_value(c.state.snapshot, lambda snapshot: snapshot["vlan_id"] == 20)
            await a.send_text(MAC_C, "must not cross VLAN")
            await asyncio.sleep(0.1)
            assert len(c.state.received_messages) == 0

            await b.close()
            async with httpx.AsyncClient(base_url=base_url) as client:
                await wait_for_async(
                    lambda: client.get("/nodes"),
                    lambda response: len(response.json()["nodes"]) == 2,
                )
            replacement_b = AgentEngine.from_config(
                agent_config(tmp_path / "b", base_url), "node-b", MAC_B
            )
            renewed = await replacement_b.connect()
            assert renewed["session_id"] != b_status["session_id"]
        finally:
            await a.close()
            await b.close()
            await c.close()
            if replacement_b is not None:
                await replacement_b.close()


@pytest.mark.asyncio
async def test_real_lifecycle_mac_aging_returns_next_send_to_flooding(tmp_path) -> None:
    config = ServerConfig(mac_aging_seconds=0.05, mac_sweep_interval_s=0.01, offline_timeout_s=10)
    async with running_app(create_app(config)) as base_url:
        a = AgentEngine.from_config(agent_config(tmp_path / "a", base_url), "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            await a.send_text(MAC_B, "learn then expire")
            await wait_for(lambda: len(b.state.received_messages) == 1)
            await asyncio.sleep(0.12)
            async with httpx.AsyncClient(base_url=base_url) as client:
                assert (await client.get("/api/v1/mac-table")).json()["entries"] == []
            await b.send_text(MAC_A, "unknown after aging")
            await wait_for(lambda: len(a.state.received_messages) == 1)
            async with httpx.AsyncClient(base_url=base_url) as client:
                events = (await client.get("/snapshot")).json()["events"]
                categories = [event["category"] for event in events]
            assert categories.count("FRAME_FLOODED") == 2
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_drop_ack_causes_retry_without_duplicate_application_delivery(tmp_path) -> None:
    config = ServerConfig(admin_token="local-test-token", offline_timeout_s=10)
    async with running_app(create_app(config)) as base_url:
        agent_a_config = AgentConfig(
            server_url=base_url.replace("http", "ws", 1) + "/ws",
            data_dir=tmp_path / "a",
            heartbeat_interval_s=1,
            ack_timeout_s=0.05,
            max_retransmissions=3,
        )
        a = AgentEngine.from_config(agent_a_config, "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            async with httpx.AsyncClient(base_url=base_url) as client:
                response = await client.post(
                    "/api/v1/faults",
                    json={
                        "fault_type": "drop_ack",
                        "source_node_id": "node-a",
                        "destination_node_id": "node-b",
                    },
                    headers={"X-NetForge-Admin-Token": "local-test-token"},
                )
                assert response.status_code == 200
            before = a.metrics.public()
            await a.send_text(MAC_B, "drop first ack")
            await wait_for(lambda: len(b.state.received_messages) == 1)
            await wait_for(lambda: a._pending is None)
            assert len(b.state.received_messages) == 1
            categories = [event.category for event in a.events.recent()]
            assert "RETRANSMISSION" in categories
            assert "MESSAGE_DELIVERED" in categories
            assert any(event.category == "DUPLICATE_DETECTED" for event in b.events.recent())
            after = a.metrics.public()
            assert after["total_attempts"] - before["total_attempts"] == 2
            assert after["retransmissions"] - before["retransmissions"] == 1
            assert after["timeouts"] - before["timeouts"] == 1
            assert after["rtt_sample_count"] - before["rtt_sample_count"] == 0
            assert after["last_delivery_duration_ms"] is not None
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_normal_delivery_metrics_are_exact_deltas(tmp_path) -> None:
    async with running_app(create_app(ServerConfig(offline_timeout_s=10))) as base_url:
        a = AgentEngine.from_config(agent_config(tmp_path / "a", base_url), "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            before = a.metrics.public()
            await a.send_text(MAC_B, "normal")
            await wait_for(lambda: a._pending is None and len(b.state.received_messages) == 1)
            after = a.metrics.public()
            assert after["original_transmissions"] - before["original_transmissions"] == 1
            assert after["total_attempts"] - before["total_attempts"] == 1
            assert after["retransmissions"] - before["retransmissions"] == 0
            assert after["timeouts"] - before["timeouts"] == 0
            assert after["valid_acks"] - before["valid_acks"] == 1
            assert after["delivered_transmissions"] - before["delivered_transmissions"] == 1
            assert after["rtt_sample_count"] - before["rtt_sample_count"] == 1
            assert after["last_rtt_ms"] is not None
            assert after["last_delivery_duration_ms"] is not None
            assert b.state.received_messages[-1].payload_text == "normal"
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_drop_data_metrics_are_exact_deltas(tmp_path) -> None:
    async with running_app(
        create_app(ServerConfig(admin_token="token", offline_timeout_s=10))
    ) as base_url:
        a = AgentEngine.from_config(
            AgentConfig(
                server_url=base_url.replace("http", "ws", 1) + "/ws",
                data_dir=tmp_path / "a",
                heartbeat_interval_s=1,
                ack_timeout_s=0.05,
            ),
            "node-a",
            MAC_A,
        )
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            before = a.metrics.public()
            async with httpx.AsyncClient(base_url=base_url) as client:
                response = await client.post(
                    "/api/v1/faults",
                    json={
                        "fault_type": "drop_frame",
                        "source_node_id": "node-a",
                        "destination_node_id": "node-b",
                    },
                    headers={"X-NetForge-Admin-Token": "token"},
                )
                assert response.status_code == 200
            await a.send_text(MAC_B, "drop data")
            await wait_for(lambda: a._pending is None and len(b.state.received_messages) == 1)
            after = a.metrics.public()
            assert after["original_transmissions"] - before["original_transmissions"] == 1
            assert after["total_attempts"] - before["total_attempts"] == 2
            assert after["retransmissions"] - before["retransmissions"] == 1
            assert after["timeouts"] - before["timeouts"] == 1
            assert after["valid_acks"] - before["valid_acks"] == 1
            assert after["rtt_sample_count"] - before["rtt_sample_count"] == 0
            assert after["last_delivery_duration_ms"] is not None
            assert len(b.state.received_messages) == 1
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_corrupt_frame_reaches_receiver_crc_fails_then_retries(tmp_path) -> None:
    config = ServerConfig(admin_token="local-test-token", offline_timeout_s=10)
    async with running_app(create_app(config)) as base_url:
        a_config = AgentConfig(
            server_url=base_url.replace("http", "ws", 1) + "/ws",
            data_dir=tmp_path / "a",
            heartbeat_interval_s=1,
            ack_timeout_s=0.05,
        )
        a = AgentEngine.from_config(a_config, "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            async with httpx.AsyncClient(base_url=base_url) as client:
                response = await client.post(
                    "/api/v1/faults",
                    json={
                        "fault_type": "corrupt_frame",
                        "source_node_id": "node-a",
                        "destination_node_id": "node-b",
                    },
                    headers={"X-NetForge-Admin-Token": "local-test-token"},
                )
                assert response.status_code == 200
            await a.send_text(MAC_B, "corrupt once")
            await wait_for(lambda: a._pending is None)
            assert len(b.state.received_messages) == 1
            assert b.state.crc_errors == 1
            async with httpx.AsyncClient(base_url=base_url) as client:
                events = (await client.get("/snapshot")).json()["events"]
            assert any(event["category"] == "FAULT_FRAME_CORRUPTED" for event in events)
            assert a.metrics.counters["retransmissions"] == 1
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_pause_exhausts_retries_then_restore_delivers(tmp_path) -> None:
    config = ServerConfig(admin_token="local-test-token", offline_timeout_s=10)
    async with running_app(create_app(config)) as base_url:
        a_config = AgentConfig(
            server_url=base_url.replace("http", "ws", 1) + "/ws",
            data_dir=tmp_path / "a",
            heartbeat_interval_s=1,
            ack_timeout_s=0.03,
            max_retransmissions=3,
        )
        a = AgentEngine.from_config(a_config, "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            async with httpx.AsyncClient(base_url=base_url) as client:
                headers = {"X-NetForge-Admin-Token": "local-test-token"}
                assert (
                    await client.post(
                        "/api/v1/paused-links",
                        json={"source_node_id": "node-a", "destination_node_id": "node-b"},
                        headers=headers,
                    )
                ).status_code == 200
            await a.send_text(MAC_B, "paused")
            await wait_for(lambda: a._pending is None)
            assert len(b.state.received_messages) == 0
            assert a.metrics.counters["total_attempts"] == 4
            async with httpx.AsyncClient(base_url=base_url) as client:
                headers = {"X-NetForge-Admin-Token": "local-test-token"}
                await client.request(
                    "DELETE",
                    "/api/v1/paused-links",
                    json={"source_node_id": "node-a", "destination_node_id": "node-b"},
                    headers=headers,
                )
            await a.send_text(MAC_B, "restored")
            await wait_for(lambda: len(b.state.received_messages) == 1)
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_directed_latency_increases_rtt_without_retransmission(tmp_path) -> None:
    async with running_app(
        create_app(ServerConfig(admin_token="token", offline_timeout_s=10))
    ) as base_url:
        a = AgentEngine.from_config(
            AgentConfig(
                server_url=base_url.replace("http", "ws", 1) + "/ws",
                data_dir=tmp_path / "a",
                heartbeat_interval_s=1,
                ack_timeout_s=1,
            ),
            "node-a",
            MAC_A,
        )
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            await a.send_text(MAC_B, "baseline")
            await wait_for(lambda: a._pending is None)
            baseline = a.metrics.public()["last_rtt_ms"]
            async with httpx.AsyncClient(base_url=base_url) as client:
                response = await client.put(
                    "/api/v1/network-conditions",
                    json={
                        "condition_id": "a-b",
                        "source_node_id": "node-a",
                        "destination_node_id": "node-b",
                        "latency_ms": 100,
                        "jitter_ms": 0,
                        "packet_loss": 0,
                        "bit_error_rate": 0,
                    },
                    headers={"X-NetForge-Admin-Token": "token"},
                )
                assert response.status_code == 200
            await a.send_text(MAC_B, "delayed")
            await wait_for(lambda: a._pending is None)
            delayed = a.metrics.public()["last_rtt_ms"]
            assert delayed is not None and baseline is not None and delayed > baseline + 50
            assert a.metrics.counters["retransmissions"] == 0
        finally:
            await a.close()
            await b.close()


@pytest.mark.asyncio
async def test_packet_loss_100_percent_exhausts_and_zero_recovers(tmp_path) -> None:
    async with running_app(
        create_app(ServerConfig(admin_token="token", offline_timeout_s=10))
    ) as base_url:
        a = AgentEngine.from_config(
            AgentConfig(
                server_url=base_url.replace("http", "ws", 1) + "/ws",
                data_dir=tmp_path / "a",
                heartbeat_interval_s=1,
                ack_timeout_s=0.03,
                max_retransmissions=3,
            ),
            "node-a",
            MAC_A,
        )
        b = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await a.connect()
            await b.connect()
            async with httpx.AsyncClient(base_url=base_url) as client:
                headers = {"X-NetForge-Admin-Token": "token"}
                response = await client.put(
                    "/api/v1/network-conditions",
                    json={
                        "condition_id": "loss",
                        "source_node_id": "node-a",
                        "destination_node_id": "node-b",
                        "latency_ms": 0,
                        "jitter_ms": 0,
                        "packet_loss": 100,
                        "bit_error_rate": 0,
                    },
                    headers=headers,
                )
                assert response.status_code == 200
                assert (await client.get("/api/v1/network-conditions")).json()["conditions"][0][
                    "packet_loss"
                ] == 100
            await a.send_text(MAC_B, "lost")
            await wait_for(lambda: a._pending is None)
            assert len(b.state.received_messages) == 0
            assert a.metrics.counters["total_attempts"] == 4
            async with httpx.AsyncClient(base_url=base_url) as client:
                await client.delete(
                    "/api/v1/network-conditions",
                    params={"condition_id": "loss"},
                    headers={"X-NetForge-Admin-Token": "token"},
                )
            await a.send_text(MAC_B, "recovered")
            await wait_for(lambda: len(b.state.received_messages) == 1)
        finally:
            await a.close()
            await b.close()


async def wait_for_async(operation, predicate) -> None:
    for _ in range(100):
        response = await operation()
        if predicate(response):
            return
        await asyncio.sleep(0.02)
    raise AssertionError("timed out waiting for expected asynchronous HTTP state")


async def wait_for_value(operation, predicate) -> None:
    for _ in range(100):
        value = await operation()
        if predicate(value):
            return
        await asyncio.sleep(0.02)
    raise AssertionError("timed out waiting for expected asynchronous state")
