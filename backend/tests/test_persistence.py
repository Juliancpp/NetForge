import asyncio
import hashlib
from contextlib import AsyncExitStack
from dataclasses import replace
from uuid import uuid4

import httpx
from netforge.agent import AgentEngine
from netforge.agent.main import create_app as agent_app
from netforge.protocol import (
    Hello,
    Telemetry,
    TransferTelemetry,
    TransmissionTelemetry,
    decode_control,
    encode_control,
)
from netforge.server.config import ServerConfig
from netforge.server.main import create_app
from websockets.asyncio.client import connect

from test_switching_integration import MAC_A, MAC_B, agent_config, running_app
from test_telemetry import zero_metrics
from test_transfer_api import DATA, completed, upload


async def wait_until(operation, timeout=8):
    async with asyncio.timeout(timeout):
        while True:
            value = await operation()
            if value:
                return value
            await asyncio.sleep(0.02)


async def test_server_history_survives_restart_without_restoring_live_state(tmp_path):
    database = tmp_path / "server.sqlite3"
    config = ServerConfig(
        persistence_path=database,
        heartbeat_interval_s=1,
        telemetry_stale_after_s=0.3,
    )
    first = create_app(config)
    async with running_app(first) as url:
        a = AgentEngine.from_config(
            replace(agent_config(tmp_path / "a", url), telemetry_interval_s=0.05),
            "node-a",
            MAC_A,
        )
        b = AgentEngine.from_config(
            replace(agent_config(tmp_path / "b", url), telemetry_interval_s=0.05),
            "node-b",
            MAC_B,
        )
        await a.connect()
        await b.connect()
        await a.send_text(MAC_B, "persist Server history")
        await wait_until(lambda: asyncio.sleep(0, result=a.metrics.counters["valid_acks"] == 1))

        async def both_telemetry_reports():
            records = await first.state.netforge.telemetry.records()
            return len(records) >= 2

        await wait_until(both_telemetry_reports)
        await a.close()
        await b.close()
        assert await first.state.netforge.persistence.flush()

    second = create_app(config)
    async with running_app(second) as url:
        async with httpx.AsyncClient(base_url=url) as client:
            sessions = (await client.get("/api/v1/history/sessions")).json()["items"]
            events = (await client.get("/api/v1/history/events")).json()["items"]
            telemetry = (await client.get("/api/v1/history/telemetry")).json()["items"]
            assert {item["node_id"] for item in sessions} >= {"node-a", "node-b"}
            assert all(item["disconnected_at"] is not None for item in sessions)
            assert any(item["event_type"] == "FRAME_RECEIVED" for item in events)
            assert {item["node_id"] for item in telemetry} >= {"node-a", "node-b"}
            assert (await client.get("/nodes")).json()["nodes"] == []
            assert (await client.get("/api/v1/mac-table")).json()["entries"] == []


async def test_agent_history_and_verified_download_survive_restart(tmp_path):
    server_app = create_app(ServerConfig())
    async with running_app(server_app) as server:
        sender_config = replace(
            agent_config(tmp_path / "sender", server), max_transfer_bytes=len(DATA)
        )
        receiver_config = replace(
            agent_config(tmp_path / "receiver", server), max_transfer_bytes=len(DATA)
        )
        sender = AgentEngine.from_config(sender_config, "node-a", MAC_A)
        async with running_app(agent_app(sender_config, engine=sender)) as sender_url:
            async with httpx.AsyncClient(base_url=sender_url) as a:
                receiver = AgentEngine.from_config(receiver_config, "node-b", MAC_B)
                async with running_app(agent_app(receiver_config, engine=receiver)) as receiver_url:
                    async with httpx.AsyncClient(base_url=receiver_url) as b:
                        await a.post("/api/v1/connect", json={})
                        await b.post("/api/v1/connect", json={})
                        transfer_id = (await upload(a, name="restart.bin")).json()["transfer_id"]
                        await completed(a, transfer_id)
                        await completed(b, transfer_id)
                        assert await receiver.persistence.flush()
                restored = AgentEngine.from_config(receiver_config, "node-b", MAC_B)
                async with running_app(agent_app(receiver_config, engine=restored)) as restored_url:
                    async with httpx.AsyncClient(base_url=restored_url) as client:
                        record = (await client.get(f"/api/v1/transfers/{transfer_id}")).json()
                        assert record["status"] == "COMPLETED" and record["download_available"]
                        downloaded = await client.get(f"/api/v1/transfers/{transfer_id}/download")
                        assert downloaded.content == DATA
                        expected = hashlib.sha256(DATA).hexdigest()
                        assert hashlib.sha256(downloaded.content).hexdigest() == expected
                        assert restored._pending is None and restored.transfers.task is None
                        path = restored.transfer_root / "received/restart.bin"
                        path.write_bytes(b"modified")
                        assert (
                            await client.get(f"/api/v1/transfers/{transfer_id}/download")
                        ).status_code == 404
                        assert not (await client.get(f"/api/v1/transfers/{transfer_id}")).json()[
                            "download_available"
                        ]


async def _register(socket, node_id, mac):
    hello = Hello(request_id=uuid4(), protocol_version=1, node_id=node_id, virtual_mac=mac)
    await socket.send(encode_control(hello))
    return decode_control(await socket.recv())


async def test_telemetry_persistence_is_idempotent(tmp_path):
    application = create_app(ServerConfig(persistence_path=tmp_path / "server.sqlite3"))
    transfer_id = uuid4()
    async with running_app(application) as url:
        socket_url = url.replace("http", "ws", 1) + "/ws"
        async with connect(socket_url) as a, connect(socket_url) as b:
            ack_a = await _register(a, "node-a", MAC_A)
            ack_b = await _register(b, "node-b", MAC_B)
            for sequence in range(2):
                for socket, ack, node, local, remote, direction in (
                    (a, ack_a, "node-a", MAC_A, MAC_B, "outgoing"),
                    (b, ack_b, "node-b", MAC_B, MAC_A, "incoming"),
                ):
                    transmission = TransmissionTelemetry(
                        transmission_id=UUID_A if node == "node-a" else UUID_B,
                        origin_session_id=ack_a.session_id,
                        source_mac=local,
                        destination_mac=remote,
                        vlan_id=10,
                        sequence_number=7,
                        frame_type="DATA",
                        state="delivered",
                        attempt_count=1,
                        retry_count=0,
                    )
                    transfer = TransferTelemetry(
                        transfer_id=transfer_id,
                        direction=direction,
                        source_node="node-a",
                        source_mac=MAC_A,
                        destination_node="node-b",
                        destination_mac=MAC_B,
                        vlan_id=10,
                        session_id=ack_a.session_id,
                        total_bytes=len(DATA),
                        confirmed_bytes=len(DATA),
                        total_chunks=7,
                        completed_chunks=7,
                        status="COMPLETED",
                        integrity_verified=True,
                    )
                    report = Telemetry(
                        request_id=uuid4(),
                        protocol_version=1,
                        session_id=ack.session_id,
                        process_instance_id=uuid4(),
                        report_sequence=sequence,
                        measurement_timestamp="2026-11-28T20:00:00Z",
                        metrics=zero_metrics(),
                        transmissions=[transmission],
                        transfers=[transfer],
                    )
                    await socket.send(encode_control(report))
            assert await application.state.netforge.persistence.flush()
            async with httpx.AsyncClient(base_url=url) as client:
                telemetry = (await client.get("/api/v1/history/telemetry?limit=1")).json()
                transmissions = (await client.get("/api/v1/history/transmissions")).json()["items"]
                transfers = (await client.get("/api/v1/history/transfers")).json()["items"]
                assert len(telemetry["items"]) == 1 and telemetry["has_more"]
                assert len(transmissions) == 2
                assert len(transfers) == 2
                assert sum(
                    item["confirmed_bytes"] for item in transfers if item["direction"] == "outgoing"
                ) == len(DATA)


UUID_A = uuid4()
UUID_B = uuid4()


async def test_sqlite_write_pressure_does_not_block_nfp_delivery(tmp_path):
    application = create_app(
        ServerConfig(
            persistence_path=tmp_path / "slow.sqlite3",
            persistence_queue_capacity=4,
            persistence_batch_size=1,
            persistence_write_delay_s=0.08,
            persistence_flush_timeout_s=3,
            heartbeat_interval_s=1,
        )
    )
    async with running_app(application) as url:
        a = AgentEngine.from_config(agent_config(tmp_path / "a", url), "node-a", MAC_A)
        b = AgentEngine.from_config(agent_config(tmp_path / "b", url), "node-b", MAC_B)
        await a.connect()
        await b.connect()
        for index in range(3):
            await a.send_text(MAC_B, f"pressure-{index}")
            await wait_until(
                lambda index=index: asyncio.sleep(
                    0, result=a.metrics.counters["valid_acks"] == index + 1
                )
            )
        await wait_until(
            lambda: asyncio.sleep(
                0,
                result=any(
                    event.category == "HEARTBEAT"
                    for event in application.state.netforge.events.recent()
                ),
            ),
            timeout=3,
        )
        stats = application.state.netforge.persistence.public()
        assert stats["queue_depth"] <= stats["queue_capacity"] == 4
        assert stats["records_dropped"] > 0
        assert a.metrics.counters["valid_acks"] == 3
        assert len(b.state.received_messages) == 3
        await a.close()
        await b.close()
        assert await application.state.netforge.persistence.flush()


async def test_interrupted_transfers_and_sessions_recover_safely(tmp_path):
    receiver_dir = tmp_path / "receiver"
    config = replace(
        agent_config(receiver_dir, "http://127.0.0.1:1"),
        persistence_transfer_limit=1,
        persistence_flush_timeout_s=2,
    )
    interrupted = AgentEngine.from_config(config, "node-b", MAC_B)
    await interrupted.persistence.start()
    interrupted.storage.acquire()
    transfer_id = uuid4()
    root = interrupted.transfer_root / "received"
    root.mkdir(parents=True, exist_ok=True)
    partial = root / f".{transfer_id}.part"
    partial.write_bytes(b"partial")
    record = interrupted.transfers.create(
        transfer_id, "incoming", "partial.bin", MAC_A, "node-a", 10, uuid4(), 100, 1
    )
    interrupted.transfers.update(record, "STARTING")
    assert await interrupted.persistence.flush()
    await interrupted.persistence.stop()
    interrupted.storage.close()

    restored = AgentEngine.from_config(config, "node-b", MAC_B)
    await restored.persistence.start()
    recovered = restored.transfers.records[transfer_id]
    assert recovered.status == "FAILED"
    assert "restart" in recovered.failure_reason
    assert not partial.exists() and restored._pending is None
    assert await restored.persistence.flush()
    published = restored.transfer_root / "received/keep.bin"
    published.write_bytes(b"published")
    extra = restored.transfers.create(
        uuid4(), "incoming", "keep.bin", MAC_A, "node-a", 10, uuid4(), 9, 1
    )
    extra.sha256_digest = hashlib.sha256(b"published").hexdigest()
    extra.relative_path = "received/keep.bin"
    extra.download_eligible = True
    restored.transfers.update(extra, "COMPLETED")
    another = restored.transfers.create(
        uuid4(), "outgoing", "new.bin", MAC_A, "node-a", 10, uuid4(), 1, 1
    )
    restored.transfers.update(another, "FAILED", "retention exercise")
    assert await restored.persistence.flush()
    assert published.read_bytes() == b"published"
    assert restored.transfers.task is None and restored._pending is None
    await restored.persistence.stop()
    restored.storage.close()

    server_app = create_app(ServerConfig())
    async with running_app(server_app) as server:
        receiver_config = replace(config, server_url=server.replace("http", "ws", 1) + "/ws")
        sender_config = replace(
            agent_config(tmp_path / "sender-after-restart", server),
            max_transfer_bytes=len(DATA),
        )
        sender = AgentEngine.from_config(sender_config, "node-a", MAC_A)
        receiver = AgentEngine.from_config(receiver_config, "node-b", MAC_B)
        async with AsyncExitStack() as stack:
            sender_url = await stack.enter_async_context(
                running_app(agent_app(sender_config, engine=sender))
            )
            receiver_url = await stack.enter_async_context(
                running_app(agent_app(receiver_config, engine=receiver))
            )
            a = await stack.enter_async_context(httpx.AsyncClient(base_url=sender_url))
            b = await stack.enter_async_context(httpx.AsyncClient(base_url=receiver_url))
            await a.post("/api/v1/connect", json={})
            await b.post("/api/v1/connect", json={})
            fresh_id = (await upload(a, name="after-restart.bin")).json()["transfer_id"]
            await completed(a, fresh_id)
            await completed(b, fresh_id)
            assert (receiver.transfer_root / "received/after-restart.bin").read_bytes() == DATA
            assert published.read_bytes() == b"published"
