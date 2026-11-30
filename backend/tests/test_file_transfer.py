import hashlib
from uuid import uuid4

import httpx
import pytest
from netforge.agent import AgentEngine
from netforge.agent.file_transfer import send_file
from netforge.protocol import (
    MAX_CHUNK_DATA,
    FileChunkPayload,
    FileEndPayload,
    FilePayloadError,
    FileStartPayload,
)
from netforge.server.config import ServerConfig
from netforge.server.main import create_app

from test_switching_integration import MAC_A, MAC_B, agent_config, running_app, wait_for


def test_file_payload_codecs_round_trip() -> None:
    transfer = uuid4()
    digest = bytes(range(32))
    start = FileStartPayload(transfer, "sample.bin", 3000, 1480, 3, digest)
    assert FileStartPayload.decode(start.encode()) == start
    chunk = FileChunkPayload(transfer, 1, b"payload")
    assert FileChunkPayload.decode(chunk.encode()) == chunk
    end = FileEndPayload(transfer, 3000, 3, digest)
    assert FileEndPayload.decode(end.encode()) == end


def test_file_chunk_limit_and_safe_filename() -> None:
    transfer = uuid4()
    with pytest.raises(FilePayloadError):
        FileChunkPayload(transfer, 0, b"x" * (MAX_CHUNK_DATA + 1)).encode()
    with pytest.raises(FilePayloadError):
        FileStartPayload(transfer, "../escape", 1, 1, 1, b"x" * 32).encode()


def test_empty_file_metadata_is_valid() -> None:
    payload = FileStartPayload(uuid4(), "empty.bin", 0, 1480, 0, b"x" * 32)
    assert FileStartPayload.decode(payload.encode()).total_chunks == 0


@pytest.mark.asyncio
async def test_file_transfer_end_to_end_preserves_bytes_and_sha256(tmp_path) -> None:
    data = bytes((index * 37) % 256 for index in range(10 * 1024))
    source = tmp_path / "sample.bin"
    source.write_bytes(data)
    async with running_app(create_app(ServerConfig(offline_timeout_s=10))) as base_url:
        sender = AgentEngine.from_config(agent_config(tmp_path / "a", base_url), "node-a", MAC_A)
        receiver = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await sender.connect()
            await receiver.connect()
            await send_file(sender, MAC_B, source)
            output = tmp_path / "b" / "received" / "sample.bin"
            await wait_for(lambda: output.exists())
            assert output.read_bytes() == data
            assert hashlib.sha256(output.read_bytes()).digest() == hashlib.sha256(data).digest()
        finally:
            await sender.close()
            await receiver.close()


async def _transfer_with_fault(tmp_path, fault_type: str, frame_type: str):
    data = bytes((index * 19) % 256 for index in range(4096))
    source = tmp_path / "fault.bin"
    source.write_bytes(data)
    token = "file-token"
    async with running_app(
        create_app(ServerConfig(admin_token=token, offline_timeout_s=10))
    ) as base_url:
        sender = AgentEngine.from_config(agent_config(tmp_path / "a", base_url), "node-a", MAC_A)
        receiver = AgentEngine.from_config(agent_config(tmp_path / "b", base_url), "node-b", MAC_B)
        try:
            await sender.connect()
            await receiver.connect()
            async with httpx.AsyncClient(base_url=base_url) as client:
                response = await client.post(
                    "/api/v1/faults",
                    json={
                        "fault_type": fault_type,
                        "source_node_id": "node-a",
                        "destination_node_id": "node-b",
                        "frame_type": frame_type,
                    },
                    headers={"X-NetForge-Admin-Token": token},
                )
                assert response.status_code == 200
            await send_file(sender, MAC_B, source)
            output = tmp_path / "b" / "received" / source.name
            await wait_for(lambda: output.exists())
            assert output.read_bytes() == data
        finally:
            await sender.close()
            await receiver.close()


@pytest.mark.asyncio
async def test_file_chunk_drop_recovers_without_data_loss(tmp_path) -> None:
    await _transfer_with_fault(tmp_path, "drop_frame", "FILE_CHUNK")


@pytest.mark.asyncio
async def test_file_chunk_ack_loss_does_not_duplicate_bytes(tmp_path) -> None:
    await _transfer_with_fault(tmp_path, "drop_ack", "FILE_CHUNK")


@pytest.mark.asyncio
async def test_corrupted_file_chunk_is_rejected_and_retransmitted(tmp_path) -> None:
    await _transfer_with_fault(tmp_path, "corrupt_frame", "FILE_CHUNK")


@pytest.mark.asyncio
async def test_file_end_ack_loss_does_not_publish_duplicate_file(tmp_path) -> None:
    await _transfer_with_fault(tmp_path, "drop_ack", "FILE_END")
