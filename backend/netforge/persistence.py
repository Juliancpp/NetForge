"""Small bounded SQLite writer shared by Server and Agent persistence stores."""

from __future__ import annotations

import asyncio
import sqlite3
import time
from collections import deque
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


def utc_now() -> str:
    return datetime.now(UTC).isoformat()


class SQLitePersistence:
    """Lifecycle-owned single writer with bounded, priority-aware admission."""

    schema_version = 1
    schema = ""

    def __init__(
        self,
        path: Path | None,
        *,
        queue_capacity: int = 1024,
        batch_size: int = 64,
        flush_timeout_s: float = 5.0,
        busy_timeout_ms: int = 5000,
        write_delay_s: float = 0,
    ) -> None:
        self.path = path
        self.enabled = path is not None
        self.available = False
        self.queue_capacity = queue_capacity
        self.batch_size = batch_size
        self.flush_timeout_s = flush_timeout_s
        self.busy_timeout_ms = busy_timeout_ms
        self.write_delay_s = write_delay_s
        self.records_written = 0
        self.records_dropped = 0
        self.write_errors = 0
        self.last_successful_write: str | None = None
        self._queue: deque[tuple[str, dict[str, Any], bool]] = deque()
        self._wake = asyncio.Event()
        self._drained = asyncio.Event()
        self._drained.set()
        self._stopping = False
        self._worker: asyncio.Task[None] | None = None
        self._connection: sqlite3.Connection | None = None

    def _connect(self) -> sqlite3.Connection:
        if self.path is None:
            raise RuntimeError("persistence is disabled")
        connection = sqlite3.connect(
            self.path,
            timeout=self.busy_timeout_ms / 1000,
            check_same_thread=False,
        )
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute(f"PRAGMA busy_timeout={self.busy_timeout_ms}")
        return connection

    def _initialize(self) -> None:
        assert self.path is not None
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        connection = self._connect()
        try:
            current = int(connection.execute("PRAGMA user_version").fetchone()[0])
            if current not in {0, self.schema_version}:
                raise RuntimeError(f"unsupported SQLite schema version {current}")
            connection.execute("BEGIN IMMEDIATE")
            connection.executescript(self.schema)
            connection.execute(f"PRAGMA user_version={self.schema_version}")
            connection.commit()
        except BaseException:
            connection.rollback()
            connection.close()
            raise
        self._connection = connection

    async def start(self) -> None:
        if not self.enabled or self._worker is not None:
            return
        try:
            await asyncio.to_thread(self._initialize)
        except (OSError, sqlite3.Error, RuntimeError):
            self.write_errors += 1
            self.available = False
            return
        self.available = True
        self._stopping = False
        try:
            await self.restore()
        except (OSError, sqlite3.Error, RuntimeError, ValueError):
            self.write_errors += 1
            self.available = False
            connection, self._connection = self._connection, None
            if connection is not None:
                await asyncio.to_thread(connection.close)
            return
        self._worker = asyncio.create_task(self._run(), name=self.worker_name)

    @property
    def worker_name(self) -> str:
        return "netforge-sqlite-writer"

    async def restore(self) -> None:
        """Subclass hook executed after schema initialization and before writes."""

    def enqueue(self, kind: str, payload: dict[str, Any], *, critical: bool = False) -> bool:
        if not self.enabled:
            return False
        if not self.available or self._stopping:
            self.records_dropped += 1
            return False
        if len(self._queue) >= self.queue_capacity:
            if not critical:
                self.records_dropped += 1
                return False
            expendable = next(
                (index for index, item in enumerate(self._queue) if not item[2]), None
            )
            if expendable is None:
                self.records_dropped += 1
                return False
            del self._queue[expendable]
            self.records_dropped += 1
        self._queue.append((kind, payload, critical))
        self._drained.clear()
        self._wake.set()
        return True

    async def _run(self) -> None:
        while not self._stopping or self._queue:
            if not self._queue:
                self._drained.set()
                self._wake.clear()
                await self._wake.wait()
                continue
            batch = [self._queue.popleft() for _ in range(min(self.batch_size, len(self._queue)))]
            try:
                written = await asyncio.to_thread(self._write_batch, batch)
            except (OSError, sqlite3.Error, RuntimeError):
                self.write_errors += 1
                self.records_dropped += len(batch)
                self.available = False
            else:
                self.records_written += written
                self.last_successful_write = utc_now()
        self._drained.set()

    def _write_batch(self, batch: list[tuple[str, dict[str, Any], bool]]) -> int:
        if self.write_delay_s:
            time.sleep(self.write_delay_s)
        if self._connection is None:
            raise RuntimeError("SQLite connection is unavailable")
        self._connection.execute("BEGIN IMMEDIATE")
        try:
            for kind, payload, _ in batch:
                self.write_item(self._connection, kind, payload)
            self.apply_retention(self._connection)
            self._connection.commit()
        except BaseException:
            self._connection.rollback()
            raise
        return len(batch)

    def write_item(
        self, connection: sqlite3.Connection, kind: str, payload: dict[str, Any]
    ) -> None:
        raise NotImplementedError

    def apply_retention(self, connection: sqlite3.Connection) -> None:
        pass

    async def flush(self) -> bool:
        if not self.enabled or self._worker is None:
            return True
        self._wake.set()
        try:
            await asyncio.wait_for(self._drained.wait(), timeout=self.flush_timeout_s)
        except TimeoutError:
            return False
        return True

    async def stop(self) -> None:
        if self._worker is None:
            return
        self._stopping = True
        self._wake.set()
        try:
            await asyncio.wait_for(self._worker, timeout=self.flush_timeout_s)
        except TimeoutError:
            self.records_dropped += len(self._queue)
            self._queue.clear()
            self._worker.cancel()
            await asyncio.gather(self._worker, return_exceptions=True)
        self._worker = None
        connection, self._connection = self._connection, None
        if connection is not None:
            await asyncio.to_thread(connection.close)
        self.available = False

    def public(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "available": self.available,
            "queue_depth": len(self._queue),
            "queue_capacity": self.queue_capacity,
            "records_written": self.records_written,
            "records_dropped": self.records_dropped,
            "write_errors": self.write_errors,
            "last_successful_write": self.last_successful_write,
        }

    async def query(self, sql: str, parameters: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        if not self.enabled or self.path is None:
            return []

        def execute() -> list[dict[str, Any]]:
            connection = self._connect()
            try:
                return [dict(row) for row in connection.execute(sql, parameters).fetchall()]
            finally:
                connection.close()

        return await asyncio.to_thread(execute)
