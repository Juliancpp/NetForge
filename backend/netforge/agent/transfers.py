"""Local, bounded file-transfer history and outgoing task ownership."""

import asyncio
import logging
import math
import os
import stat
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic
from uuid import UUID

from netforge.protocol import MAX_CHUNK_DATA

from .file_transfer import send_file

TERMINAL = {"COMPLETED", "FAILED", "CANCELLED"}
EVENTS = {"PENDING": "CREATED", "STARTING": "STARTED", "TRANSFERRING": "PROGRESS"}


def now():
    return datetime.now(UTC).isoformat()


def safe_name(name):
    if (
        not name
        or name.startswith(".")
        or "/" in name
        or "\\" in name
        or not name.isprintable()
        or len(name.encode()) > 255
    ):
        raise ValueError("filename must be a visible single path component")


@dataclass
class Transfer:
    transfer_id: UUID
    direction: str
    filename: str
    source_node: str | None
    source_mac: str
    destination_node: str | None
    destination_mac: str
    vlan_id: int
    session_id: UUID
    total_bytes: int
    total_chunks: int
    confirmed_bytes: int = 0
    completed_chunks: int = 0
    status: str = "PENDING"
    created_at: str = field(default_factory=now)
    started_at: str | None = None
    completed_at: str | None = None
    failure_reason: str | None = None

    original_frames: int = 0
    retransmissions: int = 0
    successful_transport_sends: int = 0
    nfp_bytes_sent: int = 0
    persisted_duration_ms: float | None = None
    persisted_goodput: float | None = None
    persisted_nfp_rate: float | None = None
    sha256_digest: str | None = None
    relative_path: str | None = None
    download_eligible: bool = False

    def __post_init__(self):
        self.first_attempt = None
        self.finished = None

    def public(self):
        elapsed = (
            (self.finished or monotonic()) - self.first_attempt
            if self.first_attempt is not None
            else None
        )
        sender = self.direction == "outgoing"
        values = asdict(self)
        for private in (
            "persisted_duration_ms",
            "persisted_goodput",
            "persisted_nfp_rate",
            "relative_path",
        ):
            values.pop(private)
        duration_ms = elapsed * 1000 if elapsed and elapsed > 0 else self.persisted_duration_ms
        goodput = (
            self.confirmed_bytes / elapsed if elapsed and elapsed > 0 else self.persisted_goodput
        )
        nfp_rate = (
            self.nfp_bytes_sent / elapsed if elapsed and elapsed > 0 else self.persisted_nfp_rate
        )
        return {
            **values,
            "original_frames": self.original_frames if sender else None,
            "transmission_attempts": self.original_frames + self.retransmissions
            if sender
            else None,
            "successful_transport_sends": self.successful_transport_sends if sender else None,
            "retransmissions": self.retransmissions if sender else None,
            "nfp_bytes_sent": self.nfp_bytes_sent if sender else None,
            "duration_ms": duration_ms,
            "goodput_bytes_per_second": goodput,
            "nfp_bytes_per_second": nfp_rate,
            "transfer_id": str(self.transfer_id),
            "session_id": str(self.session_id),
            "progress_percentage": (
                100 * self.confirmed_bytes / self.total_bytes
                if self.total_bytes
                else 100
                if self.status == "COMPLETED"
                else 0
            ),
            "download_available": (
                self.direction == "incoming"
                and self.status == "COMPLETED"
                and self.download_eligible
            ),
        }


class Transfers:
    def __init__(self, engine):
        self.engine = engine
        self.records = {}
        self.published = {}
        self.last_progress = {}
        self.task = None
        self.reserved = False

    def create(
        self, tid, direction, filename, peer_mac, peer_node, vlan, session, size, chunks=None
    ):
        if tid in self.records:
            raise ValueError("transfer UUID already exists")
        if len(self.records) >= self.engine.config.transfer_history_size:
            oldest = next((k for k, v in self.records.items() if v.status in TERMINAL), None)
            if oldest is None:
                raise ValueError("transfer history is at capacity")
            del self.records[oldest]
            self.published.pop(oldest, None)
        me = self.engine.identity
        endpoints = (me.node_id, me.virtual_mac, peer_node, peer_mac)
        if direction == "incoming":
            endpoints = (*endpoints[2:], *endpoints[:2])
        rec = Transfer(
            tid,
            direction,
            filename,
            *endpoints,
            vlan,
            session,
            size,
            math.ceil(size / MAX_CHUNK_DATA) if chunks is None else chunks,
        )
        self.records[tid] = rec
        self.update(rec, "PENDING")
        return rec

    def update(self, rec, status, reason=None):
        rec.status = status
        if status == "STARTING":
            rec.started_at = now()
        if status in TERMINAL:
            rec.finished = rec.finished or monotonic()
            rec.completed_at = now()
            rec.failure_reason = reason
            self.last_progress.pop(rec.transfer_id, None)
        if status == "TRANSFERRING":
            stamp = monotonic()
            if stamp - self.last_progress.get(rec.transfer_id, -1) < 0.1:
                return
            self.last_progress[rec.transfer_id] = stamp
        category = "TRANSFER_" + EVENTS.get(status, status)
        self.engine.events.emit(category, status.lower(), **rec.public())
        if self.engine.persistence.available:
            self.engine.persistence.transfer(rec)

    def progress(self, rec, amount):
        rec.confirmed_bytes += amount
        rec.completed_chunks += 1
        self.update(rec, "TRANSFERRING")

    def history(self):
        return [rec.public() for rec in reversed(self.records.values())]

    def launch(self, rec, path: Path, temp: TemporaryDirectory):
        async def run():
            try:
                self.update(rec, "STARTING")
                await send_file(self.engine, rec.destination_mac, path, record=rec)
                self.update(rec, "COMPLETED")
            except asyncio.CancelledError:
                self.update(rec, "CANCELLED", "session closed")
                raise
            except Exception as exc:
                logging.getLogger(__name__).exception("Transfer %s failed", rec.transfer_id)
                reason = exc.strerror if isinstance(exc, OSError) else str(exc)
                self.update(rec, "FAILED", reason)

        task = asyncio.create_task(run())
        self.task = task

        def finish(done):
            if done.cancelled() and rec.status not in TERMINAL:
                self.update(rec, "CANCELLED", "session closed")
            try:
                temp.cleanup()
            finally:
                self.task = None
                self.reserved = False

        task.add_done_callback(finish)


def open_download(root, filename, verified):
    """Pin the authorized directory and regular file before streaming."""
    directory = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    finally:
        os.close(directory)
    current = os.fstat(fd)
    if (
        not stat.S_ISREG(current.st_mode)
        or not os.path.samestat(current, verified)
        or current.st_ctime_ns != verified.st_ctime_ns
    ):
        os.close(fd)
        raise ValueError("file unavailable")
    return os.fdopen(fd, "rb")
