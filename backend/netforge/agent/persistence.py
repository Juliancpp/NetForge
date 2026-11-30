"""Agent SQLite history and restart recovery for terminal local results."""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

from netforge.persistence import SQLitePersistence, utc_now

from .transfers import TERMINAL, Transfer


class AgentPersistence(SQLitePersistence):
    worker_name = "netforge-agent-sqlite-writer"
    schema = """
    CREATE TABLE IF NOT EXISTS transmissions (
        transmission_id TEXT PRIMARY KEY, origin_session_id TEXT NOT NULL,
        source_mac TEXT NOT NULL, destination_mac TEXT NOT NULL, vlan_id INTEGER NOT NULL,
        sequence_number INTEGER NOT NULL, frame_type TEXT NOT NULL, state TEXT NOT NULL,
        attempt_count INTEGER NOT NULL, retry_count INTEGER NOT NULL, rtt_ms REAL,
        delivery_duration_ms REAL, failure_reason TEXT, completed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_transmissions_time ON transmissions(completed_at DESC);
    CREATE TABLE IF NOT EXISTS transfers (
        transfer_id TEXT PRIMARY KEY, direction TEXT NOT NULL, filename TEXT NOT NULL,
        source_node TEXT, source_mac TEXT NOT NULL, destination_node TEXT,
        destination_mac TEXT NOT NULL, vlan_id INTEGER NOT NULL, session_id TEXT NOT NULL,
        total_bytes INTEGER NOT NULL, confirmed_bytes INTEGER NOT NULL,
        total_chunks INTEGER NOT NULL, completed_chunks INTEGER NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, started_at TEXT, completed_at TEXT,
        failure_reason TEXT, original_frames INTEGER NOT NULL, retransmissions INTEGER NOT NULL,
        successful_transport_sends INTEGER NOT NULL, nfp_bytes_sent INTEGER NOT NULL,
        duration_ms REAL, goodput_bytes_per_second REAL, nfp_bytes_per_second REAL,
        sha256_digest TEXT, relative_path TEXT, download_eligible INTEGER NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_transfers_time ON transfers(updated_at DESC);
    """

    def __init__(self, engine, path: Path | None) -> None:
        config = engine.config
        super().__init__(
            path,
            queue_capacity=config.persistence_queue_capacity,
            batch_size=config.persistence_batch_size,
            flush_timeout_s=config.persistence_flush_timeout_s,
            busy_timeout_ms=config.persistence_busy_timeout_ms,
            write_delay_s=config.persistence_write_delay_s,
        )
        self.engine = engine
        self.config = config

    async def restore(self) -> None:
        rows = await self.query("SELECT * FROM transfers ORDER BY created_at ASC")
        for row in rows:
            status = row["status"]
            reason = row["failure_reason"]
            if status not in TERMINAL:
                status = "FAILED"
                reason = "interrupted by Agent restart"
                row["completed_at"] = utc_now()
            record = Transfer(
                transfer_id=UUID(row["transfer_id"]),
                direction=row["direction"],
                filename=row["filename"],
                source_node=row["source_node"],
                source_mac=row["source_mac"],
                destination_node=row["destination_node"],
                destination_mac=row["destination_mac"],
                vlan_id=row["vlan_id"],
                session_id=UUID(row["session_id"]),
                total_bytes=row["total_bytes"],
                total_chunks=row["total_chunks"],
                confirmed_bytes=row["confirmed_bytes"],
                completed_chunks=row["completed_chunks"],
                status=status,
                created_at=row["created_at"],
                started_at=row["started_at"],
                completed_at=row["completed_at"],
                failure_reason=reason,
                original_frames=row["original_frames"],
                retransmissions=row["retransmissions"],
                successful_transport_sends=row["successful_transport_sends"],
                nfp_bytes_sent=row["nfp_bytes_sent"],
                persisted_duration_ms=row["duration_ms"],
                persisted_goodput=row["goodput_bytes_per_second"],
                persisted_nfp_rate=row["nfp_bytes_per_second"],
                sha256_digest=row["sha256_digest"],
                relative_path=row["relative_path"],
                download_eligible=bool(row["download_eligible"]),
            )
            if status == "COMPLETED" and record.direction == "incoming" and record.relative_path:
                path = self.engine.transfer_root / record.relative_path
                try:
                    record.download_eligible = path.is_file() and not path.is_symlink()
                    if record.download_eligible:
                        self.engine.transfers.published[record.transfer_id] = path.stat()
                except OSError:
                    record.download_eligible = False
            self.engine.transfers.records[record.transfer_id] = record
            if status != row["status"]:
                self.transfer(record, critical=True)

    def transmission(self, pending) -> bool:
        public = pending.public()
        public.pop("payload_text", None)
        public["completed_at"] = utc_now()
        return self.enqueue("transmission", public, critical=True)

    def transfer(self, record, *, critical: bool | None = None) -> bool:
        public = record.public()
        payload = {
            **public,
            "relative_path": record.relative_path,
            "sha256_digest": record.sha256_digest,
            "download_eligible": int(record.download_eligible),
            "updated_at": utc_now(),
        }
        return self.enqueue(
            "transfer",
            payload,
            critical=record.status in TERMINAL if critical is None else critical,
        )

    def write_item(self, connection, kind, payload) -> None:
        if kind == "transmission":
            connection.execute(
                """INSERT INTO transmissions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(transmission_id) DO UPDATE SET
                   state=excluded.state,attempt_count=excluded.attempt_count,
                   retry_count=excluded.retry_count,rtt_ms=excluded.rtt_ms,
                   delivery_duration_ms=excluded.delivery_duration_ms,
                   failure_reason=excluded.failure_reason,completed_at=excluded.completed_at""",
                (
                    payload["transmission_id"],
                    payload["origin_session_id"],
                    payload["source_mac"],
                    payload["destination_mac"],
                    payload["vlan_id"],
                    payload["sequence_number"],
                    payload["frame_type"],
                    payload["state"],
                    payload["attempt_count"],
                    payload["retry_count"],
                    payload["rtt_ms"],
                    payload["delivery_duration_ms"],
                    payload["completion_reason"],
                    payload["completed_at"],
                ),
            )
        elif kind == "transfer":
            connection.execute(
                """INSERT INTO transfers(
                   transfer_id,direction,filename,source_node,source_mac,destination_node,
                   destination_mac,vlan_id,session_id,total_bytes,confirmed_bytes,total_chunks,
                   completed_chunks,status,created_at,started_at,completed_at,failure_reason,
                   original_frames,retransmissions,successful_transport_sends,nfp_bytes_sent,
                   duration_ms,goodput_bytes_per_second,nfp_bytes_per_second,sha256_digest,
                   relative_path,download_eligible,updated_at)
                   VALUES(:transfer_id,:direction,:filename,:source_node,:source_mac,
                   :destination_node,:destination_mac,:vlan_id,:session_id,:total_bytes,
                   :confirmed_bytes,:total_chunks,:completed_chunks,:status,:created_at,
                   :started_at,:completed_at,:failure_reason,:raw_original_frames,:raw_retransmissions,
                   :raw_successful_transport_sends,:raw_nfp_bytes_sent,:duration_ms,
                   :goodput_bytes_per_second,:nfp_bytes_per_second,:sha256_digest,:relative_path,
                   :download_eligible,:updated_at)
                   ON CONFLICT(transfer_id) DO UPDATE SET
                   confirmed_bytes=excluded.confirmed_bytes,
                   completed_chunks=excluded.completed_chunks,status=excluded.status,
                   started_at=excluded.started_at,completed_at=excluded.completed_at,
                   failure_reason=excluded.failure_reason,original_frames=excluded.original_frames,
                   retransmissions=excluded.retransmissions,
                   successful_transport_sends=excluded.successful_transport_sends,
                   nfp_bytes_sent=excluded.nfp_bytes_sent,duration_ms=excluded.duration_ms,
                   goodput_bytes_per_second=excluded.goodput_bytes_per_second,
                   nfp_bytes_per_second=excluded.nfp_bytes_per_second,
                   sha256_digest=excluded.sha256_digest,relative_path=excluded.relative_path,
                   download_eligible=excluded.download_eligible,updated_at=excluded.updated_at""",
                {
                    **payload,
                    "raw_original_frames": payload["original_frames"] or 0,
                    "raw_retransmissions": payload["retransmissions"] or 0,
                    "raw_successful_transport_sends": payload["successful_transport_sends"] or 0,
                    "raw_nfp_bytes_sent": payload["nfp_bytes_sent"] or 0,
                },
            )
        else:
            raise RuntimeError(f"unknown Agent persistence item {kind}")

    def apply_retention(self, connection: sqlite3.Connection) -> None:
        cutoff = (
            datetime.now(UTC) - timedelta(days=self.config.persistence_retention_days)
        ).isoformat()
        connection.execute("DELETE FROM transmissions WHERE completed_at < ?", (cutoff,))
        connection.execute(
            """DELETE FROM transmissions WHERE rowid IN
               (SELECT rowid FROM transmissions ORDER BY completed_at DESC LIMIT -1 OFFSET ?)""",
            (self.config.persistence_transmission_limit,),
        )
        connection.execute(
            """DELETE FROM transfers WHERE updated_at < ?
               AND status IN ('COMPLETED','FAILED','CANCELLED')""",
            (cutoff,),
        )
        connection.execute(
            """DELETE FROM transfers WHERE rowid IN
               (SELECT rowid FROM transfers WHERE status IN ('COMPLETED','FAILED','CANCELLED')
                ORDER BY updated_at DESC LIMIT -1 OFFSET ?)""",
            (self.config.persistence_transfer_limit,),
        )

    async def history(self, table: str, filters: dict, limit: int, offset: int) -> list[dict]:
        allowed = {
            "transmissions": {"origin_session_id", "state", "frame_type"},
            "transfers": {"session_id", "transfer_id", "status", "direction", "vlan_id"},
        }[table]
        time_column = "completed_at" if table == "transmissions" else "updated_at"
        clauses, values = [], []
        for name, value in filters.items():
            if value is not None and name in allowed:
                clauses.append(f"{name}=?")
                values.append(value)
        if filters.get("start"):
            clauses.append(f"{time_column}>=?")
            values.append(filters["start"])
        if filters.get("end"):
            clauses.append(f"{time_column}<=?")
            values.append(filters["end"])
        where = " WHERE " + " AND ".join(clauses) if clauses else ""
        query = (
            f"SELECT * FROM {table}{where} ORDER BY {time_column} DESC, rowid DESC LIMIT ? OFFSET ?"
        )
        rows = await self.query(query, (*values, limit, offset))
        for row in rows:
            if "download_eligible" in row:
                row["download_eligible"] = bool(row["download_eligible"])
            row.pop("relative_path", None)
        return rows
