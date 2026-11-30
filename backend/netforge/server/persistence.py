"""SQLite history for Server sessions, events, and Agent telemetry reports."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from netforge.persistence import SQLitePersistence, utc_now


class ServerPersistence(SQLitePersistence):
    worker_name = "netforge-server-sqlite-writer"
    schema = """
    CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY, node_id TEXT NOT NULL, virtual_mac TEXT NOT NULL,
        vlan_id INTEGER NOT NULL, connected_at TEXT NOT NULL,
        disconnected_at TEXT, disconnection_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS sessions_node_time ON sessions(node_id, connected_at DESC);
    CREATE TABLE IF NOT EXISTS network_events (
        event_id TEXT PRIMARY KEY, occurred_at TEXT NOT NULL, event_type TEXT NOT NULL,
        session_id TEXT, node_id TEXT, source_mac TEXT, destination_mac TEXT,
        vlan_id INTEGER, sequence_number INTEGER, frame_type TEXT, metadata_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_time ON network_events(occurred_at DESC, event_id DESC);
    CREATE TABLE IF NOT EXISTS telemetry_samples (
        reporting_session TEXT NOT NULL, report_sequence INTEGER NOT NULL,
        node_id TEXT NOT NULL, virtual_mac TEXT NOT NULL, vlan_id INTEGER NOT NULL,
        process_instance_id TEXT NOT NULL, measurement_timestamp TEXT NOT NULL,
        received_at TEXT NOT NULL, metrics_json TEXT NOT NULL,
        PRIMARY KEY(reporting_session, report_sequence)
    );
    CREATE INDEX IF NOT EXISTS telemetry_time ON telemetry_samples(received_at DESC);
    CREATE TABLE IF NOT EXISTS transmission_reports (
        reporting_session TEXT NOT NULL, transmission_id TEXT NOT NULL,
        reporting_node_id TEXT NOT NULL, origin_session_id TEXT NOT NULL,
        source_mac TEXT NOT NULL, destination_mac TEXT NOT NULL, vlan_id INTEGER NOT NULL,
        sequence_number INTEGER NOT NULL, frame_type TEXT NOT NULL, state TEXT NOT NULL,
        attempt_count INTEGER NOT NULL, retry_count INTEGER NOT NULL,
        rtt_ms REAL, delivery_duration_ms REAL, failure_reason TEXT, updated_at TEXT NOT NULL,
        PRIMARY KEY(reporting_session, transmission_id)
    );
    CREATE TABLE IF NOT EXISTS transfer_reports (
        reporting_session TEXT NOT NULL, transfer_id TEXT NOT NULL, direction TEXT NOT NULL,
        reporting_node_id TEXT NOT NULL, source_node TEXT, source_mac TEXT NOT NULL,
        destination_node TEXT, destination_mac TEXT NOT NULL, vlan_id INTEGER NOT NULL,
        transfer_session_id TEXT NOT NULL, status TEXT NOT NULL, total_bytes INTEGER NOT NULL,
        confirmed_bytes INTEGER NOT NULL, total_chunks INTEGER NOT NULL,
        completed_chunks INTEGER NOT NULL, retransmissions INTEGER, duration_ms REAL,
        goodput_bytes_per_second REAL, nfp_bytes_per_second REAL,
        integrity_verified INTEGER, failure_reason TEXT, updated_at TEXT NOT NULL,
        PRIMARY KEY(reporting_session, transfer_id, direction)
    );
    """

    def __init__(self, config) -> None:
        super().__init__(
            config.persistence_path,
            queue_capacity=config.persistence_queue_capacity,
            batch_size=config.persistence_batch_size,
            flush_timeout_s=config.persistence_flush_timeout_s,
            busy_timeout_ms=config.persistence_busy_timeout_ms,
            write_delay_s=config.persistence_write_delay_s,
        )
        self.config = config
        self.instance_id = str(uuid4())

    async def restore(self) -> None:
        if self._connection is None:
            return

        def interrupt_open() -> None:
            assert self._connection is not None
            self._connection.execute("BEGIN IMMEDIATE")
            self._connection.execute(
                """UPDATE sessions SET disconnected_at=?, disconnection_reason=?
                   WHERE disconnected_at IS NULL""",
                (utc_now(), "server process restarted"),
            )
            self._connection.commit()

        await asyncio.to_thread(interrupt_open)

    def session_opened(self, node) -> bool:
        return self.enqueue(
            "session_open",
            {
                "session_id": str(node.session_id),
                "node_id": node.node_id,
                "virtual_mac": node.public()["virtual_mac"],
                "vlan_id": node.vlan_id,
                "connected_at": utc_now(),
            },
            critical=True,
        )

    def session_closed(self, session_id, reason: str) -> bool:
        return self.enqueue(
            "session_close",
            {"session_id": str(session_id), "at": utc_now(), "reason": reason},
            critical=True,
        )

    def session_vlan(self, session_id, vlan_id: int) -> bool:
        return self.enqueue(
            "session_vlan",
            {"session_id": str(session_id), "vlan_id": vlan_id},
            critical=True,
        )

    def event(self, event) -> bool:
        public = event.public()
        details = public["details"]
        return self.enqueue(
            "event",
            {
                "event_id": f"{self.instance_id}:{event.sequence}",
                "occurred_at": utc_now(),
                "event_type": event.category,
                "session_id": public["session_id"],
                "node_id": event.node_id,
                "source_mac": details.get("source_mac"),
                "destination_mac": details.get("destination_mac"),
                "vlan_id": details.get("vlan_id"),
                "sequence_number": details.get("sequence_number"),
                "frame_type": details.get("frame_type"),
                "metadata_json": json.dumps(details, separators=(",", ":"), default=str),
            },
        )

    def telemetry(self, record) -> bool:
        report = record.report
        payload = {
            "reporting_session": str(record.session_id),
            "report_sequence": report.report_sequence,
            "node_id": record.node_id,
            "virtual_mac": record.virtual_mac,
            "vlan_id": record.vlan_id,
            "process_instance_id": str(report.process_instance_id),
            "measurement_timestamp": report.measurement_timestamp.isoformat(),
            "received_at": record.received_at,
            "metrics_json": json.dumps(
                report.metrics.model_dump(mode="json"), separators=(",", ":")
            ),
            "transmissions": [item.model_dump(mode="json") for item in report.transmissions],
            "transfers": [item.model_dump(mode="json") for item in report.transfers],
        }
        terminal = bool(report.transmissions) or any(
            item.status in {"COMPLETED", "FAILED", "CANCELLED"} for item in report.transfers
        )
        return self.enqueue("telemetry", payload, critical=terminal)

    def write_item(self, connection, kind, payload) -> None:
        if kind == "session_open":
            connection.execute(
                """INSERT INTO sessions(session_id,node_id,virtual_mac,vlan_id,connected_at)
                   VALUES(:session_id,:node_id,:virtual_mac,:vlan_id,:connected_at)
                   ON CONFLICT(session_id) DO NOTHING""",
                payload,
            )
        elif kind == "session_close":
            connection.execute(
                """UPDATE sessions SET disconnected_at=:at, disconnection_reason=:reason
                   WHERE session_id=:session_id""",
                payload,
            )
        elif kind == "session_vlan":
            connection.execute(
                "UPDATE sessions SET vlan_id=:vlan_id WHERE session_id=:session_id", payload
            )
        elif kind == "event":
            connection.execute(
                """INSERT OR IGNORE INTO network_events VALUES
                   (:event_id,:occurred_at,:event_type,:session_id,:node_id,:source_mac,
                    :destination_mac,:vlan_id,:sequence_number,:frame_type,:metadata_json)""",
                payload,
            )
        elif kind == "telemetry":
            connection.execute(
                """INSERT OR IGNORE INTO telemetry_samples VALUES
                   (:reporting_session,:report_sequence,:node_id,:virtual_mac,:vlan_id,
                    :process_instance_id,:measurement_timestamp,:received_at,:metrics_json)""",
                payload,
            )
            now = utc_now()
            for item in payload["transmissions"]:
                connection.execute(
                    """INSERT INTO transmission_reports VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(reporting_session,transmission_id) DO UPDATE SET
                       state=excluded.state,attempt_count=excluded.attempt_count,
                       retry_count=excluded.retry_count,rtt_ms=excluded.rtt_ms,
                       delivery_duration_ms=excluded.delivery_duration_ms,
                       failure_reason=excluded.failure_reason,updated_at=excluded.updated_at""",
                    (
                        payload["reporting_session"],
                        item["transmission_id"],
                        payload["node_id"],
                        item["origin_session_id"],
                        item["source_mac"],
                        item["destination_mac"],
                        item["vlan_id"],
                        item["sequence_number"],
                        item["frame_type"],
                        item["state"],
                        item["attempt_count"],
                        item["retry_count"],
                        item["rtt_ms"],
                        item["delivery_duration_ms"],
                        item["failure_reason"],
                        now,
                    ),
                )
            for item in payload["transfers"]:
                values = {
                    "reporting_session": payload["reporting_session"],
                    "reporting_node_id": payload["node_id"],
                    "updated_at": now,
                    **item,
                    "integrity_verified": (
                        None
                        if item["integrity_verified"] is None
                        else int(item["integrity_verified"])
                    ),
                }
                connection.execute(
                    """INSERT INTO transfer_reports(
                       reporting_session,transfer_id,direction,reporting_node_id,
                       source_node,source_mac,destination_node,destination_mac,vlan_id,
                       transfer_session_id,status,total_bytes,confirmed_bytes,total_chunks,
                       completed_chunks,retransmissions,duration_ms,goodput_bytes_per_second,
                       nfp_bytes_per_second,integrity_verified,failure_reason,updated_at)
                       VALUES(:reporting_session,:transfer_id,:direction,:reporting_node_id,
                       :source_node,:source_mac,:destination_node,:destination_mac,:vlan_id,
                       :session_id,:status,:total_bytes,:confirmed_bytes,:total_chunks,
                       :completed_chunks,:retransmissions,:duration_ms,
                       :goodput_bytes_per_second,:nfp_bytes_per_second,:integrity_verified,
                       :failure_reason,:updated_at)
                       ON CONFLICT(reporting_session,transfer_id,direction) DO UPDATE SET
                       status=excluded.status,confirmed_bytes=excluded.confirmed_bytes,
                       completed_chunks=excluded.completed_chunks,retransmissions=excluded.retransmissions,
                       duration_ms=excluded.duration_ms,goodput_bytes_per_second=excluded.goodput_bytes_per_second,
                       nfp_bytes_per_second=excluded.nfp_bytes_per_second,
                       integrity_verified=excluded.integrity_verified,
                       failure_reason=excluded.failure_reason,updated_at=excluded.updated_at""",
                    values,
                )
        else:
            raise RuntimeError(f"unknown Server persistence item {kind}")

    def apply_retention(self, connection: sqlite3.Connection) -> None:
        cutoff = (
            datetime.now(UTC) - timedelta(days=self.config.persistence_retention_days)
        ).isoformat()
        limits = {
            "network_events": ("occurred_at", self.config.persistence_event_limit),
            "telemetry_samples": ("received_at", self.config.persistence_telemetry_limit),
            "sessions": ("connected_at", self.config.persistence_session_limit),
            "transmission_reports": ("updated_at", self.config.persistence_transmission_limit),
            "transfer_reports": ("updated_at", self.config.persistence_transfer_limit),
        }
        for table, (column, limit) in limits.items():
            connection.execute(f"DELETE FROM {table} WHERE {column} < ?", (cutoff,))
            connection.execute(
                f"""DELETE FROM {table} WHERE rowid IN
                    (SELECT rowid FROM {table} ORDER BY {column} DESC LIMIT -1 OFFSET ?)""",
                (limit,),
            )

    async def history(self, table: str, filters: dict, limit: int, offset: int) -> list[dict]:
        allowed = {
            "sessions": {"node_id", "session_id", "vlan_id"},
            "network_events": {"event_type", "session_id", "node_id", "vlan_id"},
            "telemetry_samples": {"reporting_session", "node_id", "vlan_id"},
            "transmission_reports": {"reporting_session", "state", "frame_type"},
            "transfer_reports": {
                "reporting_session",
                "transfer_id",
                "status",
                "direction",
                "vlan_id",
            },
        }
        time_column = {
            "sessions": "connected_at",
            "network_events": "occurred_at",
            "telemetry_samples": "received_at",
            "transmission_reports": "updated_at",
            "transfer_reports": "updated_at",
        }[table]
        clauses, values = [], []
        for name, value in filters.items():
            if value is not None and name in allowed[table]:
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
            for key in ("metadata_json", "metrics_json"):
                if key in row:
                    row[key.removesuffix("_json")] = json.loads(row.pop(key))
            if "integrity_verified" in row and row["integrity_verified"] is not None:
                row["integrity_verified"] = bool(row["integrity_verified"])
        return rows
