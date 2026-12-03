import asyncio
import json
from contextlib import AsyncExitStack
from dataclasses import replace
from uuid import uuid4

import httpx
import pytest
from netforge.agent import AgentEngine
from netforge.agent.main import create_app as agent_app
from netforge.agent.metrics import AgentMetrics
from netforge.protocol import (
    AgentMetricSnapshot,
    Hello,
    Telemetry,
    TransferTelemetry,
    decode_control,
    encode_control,
)
from netforge.server.config import ServerConfig
from netforge.server.main import create_app
from websockets.asyncio.client import connect

from test_switching_integration import MAC_A, MAC_B, agent_config, running_app
from test_transfer_api import DATA, completed, upload


async def wait_until(operation, timeout=6):
    async with asyncio.timeout(timeout):
        while True:
            value = await operation()
            if value:
                return value
            await asyncio.sleep(0.02)


@pytest.fixture
async def telemetry_lab(tmp_path):
    application = create_app(
        ServerConfig(
            admin_token="telemetry-token",
            heartbeat_interval_s=1,
            offline_timeout_s=10,
            telemetry_stale_after_s=0.2,
        )
    )
    async with AsyncExitStack() as stack:
        server = await stack.enter_async_context(running_app(application))
        clients = []
        engines = []
        for label, mac in (("a", MAC_A), ("b", MAC_B)):
            cfg = replace(
                agent_config(tmp_path / label, server),
                telemetry_interval_s=0.05,
                max_transfer_bytes=len(DATA),
            )
            engine = AgentEngine.from_config(cfg, "node-" + label, mac)
            url = await stack.enter_async_context(running_app(agent_app(cfg, engine=engine)))
            client = await stack.enter_async_context(httpx.AsyncClient(base_url=url))
            assert (await client.post("/api/v1/connect", json={})).status_code == 200
            clients.append(client)
            engines.append(engine)
        server_client = await stack.enter_async_context(httpx.AsyncClient(base_url=server))
        yield *clients, *engines, server_client, application, server


async def report_for(client, node_id, predicate=lambda _: True):
    async def inspect():
        response = await client.get(f"/api/v1/telemetry/{node_id}")
        if response.status_code != 200:
            return None
        report = response.json()
        return report if report["status"] == "AVAILABLE" and predicate(report) else None

    return await wait_until(inspect)


async def test_agent_telemetry_reports_real_metrics_to_server(telemetry_lab):
    _, _, sender, receiver, server, *_ = telemetry_lab
    await sender.send_text(MAC_B, "real distributed telemetry")
    await wait_until(lambda: asyncio.sleep(0, result=sender.metrics.counters["valid_acks"] == 1))
    sender_report = await report_for(
        server,
        "node-a",
        lambda item: item["metrics"]["rtt_sample_count"] == 1,
    )
    receiver_report = await report_for(
        server,
        "node-b",
        lambda item: item["metrics"]["received_application_messages"] == 1,
    )
    assert sender_report["metrics"]["original_transmissions"] == 1
    assert sender_report["metrics"]["last_rtt_ms"] > 0
    assert receiver_report["metrics"]["payload_bytes_received"] == len(
        b"real distributed telemetry"
    )
    assert sender_report["process_instance_id"] != receiver_report["process_instance_id"]


async def test_remote_crc_and_retransmission_telemetry_are_correlated(telemetry_lab):
    _, _, sender, _, server, *_ = telemetry_lab
    response = await server.post(
        "/api/v1/faults",
        headers={"X-NetForge-Admin-Token": "telemetry-token"},
        json={
            "fault_type": "corrupt_frame",
            "source_node_id": "node-a",
            "destination_node_id": "node-b",
            "frame_type": "DATA",
        },
    )
    response.raise_for_status()
    await sender.send_text(MAC_B, "CRC telemetry correlation")
    sender_report = await report_for(
        server, "node-a", lambda item: item["metrics"]["retransmissions"] == 1
    )
    receiver_report = await report_for(
        server,
        "node-b",
        lambda item: item["metrics"]["crc_errors"] == 1
        and item["metrics"]["received_application_messages"] == 1,
    )
    assert sender_report["transmissions"][0]["state"] == "delivered"
    assert sender_report["transmissions"][0]["retry_count"] == 1
    assert receiver_report["metrics"]["received_application_messages"] == 1
    snapshot = (await server.get("/snapshot")).json()
    assert any(event["category"] == "FAULT_FRAME_CORRUPTED" for event in snapshot["events"])
    assert snapshot["metrics"]["crc_errors"] == 0
    assert snapshot["telemetry"]["agent_reported_metrics"]["crc_errors"] == 1


async def test_file_transfer_telemetry_preserves_identity_and_metrics(telemetry_lab):
    a, b, _, receiver, server, application, _ = telemetry_lab
    transfer_id = (await upload(a, name="private-name.bin")).json()["transfer_id"]
    outgoing = await completed(a, transfer_id)
    incoming = await completed(b, transfer_id)
    await report_for(
        server,
        "node-a",
        lambda item: any(
            transfer["transfer_id"] == transfer_id and transfer["status"] == "COMPLETED"
            for transfer in item["transfers"]
        ),
    )
    await report_for(
        server,
        "node-b",
        lambda item: any(
            transfer["transfer_id"] == transfer_id and transfer["status"] == "COMPLETED"
            for transfer in item["transfers"]
        ),
    )
    records = (await server.get("/api/v1/transfers")).json()["transfers"]
    matching = [record for record in records if record["transfer_id"] == transfer_id]
    assert {record["direction"] for record in matching} == {"incoming", "outgoing"}
    assert all(record["confirmed_bytes"] == len(DATA) for record in matching)
    sent = next(record for record in matching if record["direction"] == "outgoing")
    received = next(record for record in matching if record["direction"] == "incoming")
    assert sent["duration_ms"] > 0 and sent["goodput_bytes_per_second"] > 0
    assert received["integrity_verified"] is True
    assert "filename" not in sent and "private-name.bin" not in json.dumps(records)
    aggregate = (await server.get("/api/v1/telemetry")).json()["agent_reported_metrics"]
    assert aggregate["completed_outgoing_payload_bytes"] == len(DATA)
    assert not hasattr(application.state.netforge, "transfer_root")
    assert (receiver.transfer_root / "received" / incoming["filename"]).read_bytes() == DATA
    assert outgoing["transfer_id"] == incoming["transfer_id"]


def zero_metrics():
    values = AgentMetrics().public()
    return AgentMetricSnapshot(**{name: values[name] for name in AgentMetricSnapshot.model_fields})


def telemetry(session_id, sequence=0, transfers=()):
    return Telemetry(
        request_id=uuid4(),
        protocol_version=1,
        session_id=session_id,
        process_instance_id=uuid4(),
        report_sequence=sequence,
        measurement_timestamp="2026-11-28T20:00:00Z",
        metrics=zero_metrics(),
        transfers=list(transfers),
    )


async def error_code(websocket):
    return decode_control(await websocket.recv()).code


async def register(websocket):
    hello = Hello(request_id=uuid4(), protocol_version=1, node_id="manual-node", virtual_mac=MAC_A)
    await websocket.send(encode_control(hello))
    return decode_control(await websocket.recv())


async def test_telemetry_rejects_invalid_identity_and_stale_sessions(tmp_path):
    application = create_app(ServerConfig(telemetry_stale_after_s=0.2))
    async with running_app(application) as server:
        socket_url = server.replace("http", "ws", 1) + "/ws"
        async with connect(socket_url) as websocket:
            await websocket.send("x" * (256 * 1024 + 1))
            assert await error_code(websocket) == "CONTROL_TOO_LARGE"
            await websocket.send(encode_control(telemetry(uuid4())))
            assert await error_code(websocket) == "NOT_REGISTERED"
            acknowledgement = await register(websocket)
            old_session = acknowledgement.session_id
            wrong_endpoint = TransferTelemetry(
                transfer_id=uuid4(),
                direction="outgoing",
                source_node="forged-node",
                source_mac=MAC_B,
                destination_node=None,
                destination_mac=MAC_A,
                vlan_id=10,
                session_id=old_session,
                total_bytes=1,
                confirmed_bytes=0,
                total_chunks=1,
                completed_chunks=0,
                status="PENDING",
            )
            await websocket.send(encode_control(telemetry(old_session, transfers=[wrong_endpoint])))
            assert await error_code(websocket) == "INVALID_TELEMETRY"
            malformed = json.loads(encode_control(telemetry(old_session)))
            malformed["unexpected"] = True
            await websocket.send(json.dumps(malformed))
            assert await error_code(websocket) == "INVALID_CONTROL"
            valid = telemetry(old_session, sequence=1)
            await websocket.send(encode_control(valid))
            await websocket.send(encode_control(valid))
            assert await error_code(websocket) == "INVALID_TELEMETRY"
        await wait_until(
            lambda: asyncio.sleep(
                0,
                result=not application.state.netforge.connections._connections,
            )
        )
        async with connect(socket_url) as websocket:
            acknowledgement = await register(websocket)
            assert acknowledgement.session_id != old_session
            await websocket.send(encode_control(telemetry(old_session, sequence=2)))
            assert await error_code(websocket) == "INVALID_TELEMETRY"
            await websocket.send(encode_control(telemetry(acknowledgement.session_id)))
            async with httpx.AsyncClient(base_url=server) as client:
                report = await wait_until(
                    lambda: _current_session(client, acknowledgement.session_id)
                )
                assert report["session_id"] == str(acknowledgement.session_id)
                assert report["report_sequence"] == 0


async def _current_session(client, session_id):
    response = await client.get("/api/v1/telemetry/manual-node")
    if response.status_code != 200:
        return None
    item = response.json()
    return item if item["session_id"] == str(session_id) else None


async def test_telemetry_lifecycle_does_not_block_arq_or_heartbeats(telemetry_lab):
    a, _, sender, _, server, application, _ = telemetry_lab
    await sender.send_text(MAC_B, "ARQ remains operational")
    await wait_until(lambda: asyncio.sleep(0, result=sender.metrics.counters["valid_acks"] == 1))
    transfer_id = (await upload(a, name="lifecycle.bin")).json()["transfer_id"]
    await completed(a, transfer_id)
    report = await report_for(
        server,
        "node-a",
        lambda item: (
            item["metrics"]["valid_acks"] >= 1
            and any(t["transfer_id"] == transfer_id for t in item["transfers"])
        ),
    )
    assert report["status"] == "AVAILABLE"
    telemetry_tasks = [
        task for task in asyncio.all_tasks() if task.get_name() == "netforge-agent-telemetry-node-a"
    ]
    assert len(telemetry_tasks) == 1
    sender._telemetry_task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await sender._telemetry_task
    await asyncio.sleep(0.23)
    assert (await server.get("/api/v1/telemetry/node-a")).json()["status"] == "STALE"
    await wait_until(
        lambda: asyncio.sleep(
            0,
            result=any(
                event.category == "HEARTBEAT"
                for event in application.state.netforge.events.recent()
            ),
        ),
        timeout=2,
    )
    old_session = (await sender.state.snapshot())["session_id"]
    await sender.disconnect()
    assert sender._telemetry_task is None
    await sender.connect()
    new_session = (await sender.state.snapshot())["session_id"]
    assert new_session != old_session
    current = await report_for(server, "node-a", lambda item: item["session_id"] == new_session)
    assert current["report_sequence"] >= 0
    assert (
        len(
            [
                task
                for task in asyncio.all_tasks()
                if task.get_name() == "netforge-agent-telemetry-node-a" and not task.done()
            ]
        )
        == 1
    )
