"""Streaming file sender built on AgentEngine's existing Stop-and-Wait ARQ."""

from __future__ import annotations

import asyncio
import hashlib
import math
from pathlib import Path
from uuid import uuid4

from netforge.protocol import (
    MAX_CHUNK_DATA,
    FileChunkPayload,
    FileEndPayload,
    FileStartPayload,
    FrameType,
)


class FileTransferError(ValueError):
    """A file cannot be accepted under the configured transfer policy."""


async def send_file(
    engine, destination_mac: str, path: Path, *, chunk_size: int = MAX_CHUNK_DATA, record=None
) -> dict[str, object]:
    """Send a stable, bounded file using FILE_START/CHUNK/END frames."""
    path = path.resolve()
    if not path.is_file():
        raise FileTransferError("source is not a regular file")
    if chunk_size < 1 or chunk_size > MAX_CHUNK_DATA:
        raise FileTransferError("invalid chunk size")
    total_size = path.stat().st_size

    def checksum():
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").digest()

    digest = await asyncio.to_thread(checksum)
    if record:
        record.sha256_digest = digest.hex()
    transfer_id = record.transfer_id if record else uuid4()
    total_chunks = math.ceil(total_size / chunk_size) if total_size else 0
    start = FileStartPayload(transfer_id, path.name, total_size, chunk_size, total_chunks, digest)
    await _send_and_wait(engine, destination_mac, FrameType.FILE_START, start.encode(), record)
    if record:
        engine.transfers.update(record, "TRANSFERRING")
    with path.open("rb") as stream:
        for index in range(total_chunks):
            data = stream.read(chunk_size)
            await _send_and_wait(
                engine,
                destination_mac,
                FrameType.FILE_CHUNK,
                FileChunkPayload(transfer_id, index, data).encode(),
                record,
            )
    if record:
        engine.transfers.update(record, "VERIFYING")
    end = FileEndPayload(transfer_id, total_size, total_chunks, digest)
    await _send_and_wait(engine, destination_mac, FrameType.FILE_END, end.encode(), record)
    return {
        "transfer_id": str(transfer_id),
        "filename": path.name,
        "total_size": total_size,
        "total_chunks": total_chunks,
    }


async def _send_and_wait(
    engine, destination_mac: str, frame_type, payload: bytes, record=None
) -> None:
    failures = engine.metrics.counters["failed_transmissions"]
    await engine.send_frame(destination_mac, frame_type, payload, record=record)
    while engine._pending is not None:
        await asyncio.sleep(0.001)
    if engine.metrics.counters["failed_transmissions"] > failures:
        raise FileTransferError(
            "file frame not confirmed (session changed or ACK retries exhausted)"
        )
