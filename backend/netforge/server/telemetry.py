"""Bounded, session-correlated Agent telemetry registry."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from time import monotonic
from uuid import UUID

from netforge.protocol import Telemetry, TransferTelemetry
from netforge.protocol.addressing import mac_to_text

from .models import RegisteredNode


class TelemetryError(ValueError):
    """A report cannot be attributed safely to the active socket session."""


class TelemetryStatus(StrEnum):
    AVAILABLE = "AVAILABLE"
    STALE = "STALE"
    OFFLINE = "OFFLINE"
    NOT_REPORTED = "NOT_REPORTED"


@dataclass(frozen=True, slots=True)
class TelemetryRecord:
    node_id: str
    virtual_mac: str
    vlan_id: int
    session_id: UUID
    received_monotonic: float
    received_at: str
    report: Telemetry
    changed_transfers: tuple[TransferTelemetry, ...]


class TelemetryRegistry:
    def __init__(self, *, stale_after_s: float, history_limit: int) -> None:
        if stale_after_s <= 0 or history_limit < 1:
            raise ValueError("telemetry limits must be positive")
        self.stale_after_s = stale_after_s
        self.history_limit = history_limit
        self._records: OrderedDict[UUID, TelemetryRecord] = OrderedDict()
        self._lock = asyncio.Lock()

    @staticmethod
    def _validate_summary_identity(node: RegisteredNode, report: Telemetry) -> None:
        local_mac = mac_to_text(node.virtual_mac)
        for transmission in report.transmissions:
            if transmission.source_mac != local_mac:
                raise TelemetryError("transmission source does not match registered Agent")
        for transfer in report.transfers:
            local_endpoint = (
                (transfer.source_node, transfer.source_mac)
                if transfer.direction == "outgoing"
                else (transfer.destination_node, transfer.destination_mac)
            )
            if local_endpoint[1] != local_mac or local_endpoint[0] not in {
                None,
                node.node_id,
            }:
                raise TelemetryError("transfer endpoint does not match registered Agent")

    async def accept(
        self, socket_session_id: UUID, node: RegisteredNode, report: Telemetry
    ) -> TelemetryRecord:
        if report.session_id != socket_session_id or node.session_id != socket_session_id:
            raise TelemetryError("telemetry session does not match registered socket")
        self._validate_summary_identity(node, report)
        async with self._lock:
            previous = self._records.get(socket_session_id)
            if previous and report.report_sequence <= previous.report.report_sequence:
                raise TelemetryError("telemetry report sequence is stale or duplicated")
            previous_transfers = (
                {str(item.transfer_id): item for item in previous.report.transfers}
                if previous
                else {}
            )
            changed_transfers = tuple(
                item
                for item in report.transfers
                if (prior := previous_transfers.get(str(item.transfer_id))) is None
                or prior.status != item.status
                or prior.completed_chunks != item.completed_chunks
                or prior.confirmed_bytes != item.confirmed_bytes
            )
            record = TelemetryRecord(
                node_id=node.node_id,
                virtual_mac=mac_to_text(node.virtual_mac),
                vlan_id=node.vlan_id,
                session_id=node.session_id,
                received_monotonic=monotonic(),
                received_at=datetime.now(UTC).isoformat(),
                report=report,
                changed_transfers=changed_transfers,
            )
            self._records[socket_session_id] = record
            self._records.move_to_end(socket_session_id)
            while len(self._records) > self.history_limit:
                self._records.popitem(last=False)
            return record

    async def record(self, session_id: UUID) -> TelemetryRecord | None:
        async with self._lock:
            return self._records.get(session_id)

    async def records(self) -> list[TelemetryRecord]:
        async with self._lock:
            return list(self._records.values())

    def status(self, record: TelemetryRecord | None, online: bool) -> TelemetryStatus:
        if not online:
            return TelemetryStatus.OFFLINE if record else TelemetryStatus.NOT_REPORTED
        if record is None:
            return TelemetryStatus.NOT_REPORTED
        if monotonic() - record.received_monotonic > self.stale_after_s:
            return TelemetryStatus.STALE
        return TelemetryStatus.AVAILABLE

    def public(self, record: TelemetryRecord, *, online: bool) -> dict[str, object]:
        report = record.report
        return {
            "node_id": record.node_id,
            "virtual_mac": record.virtual_mac,
            "vlan_id": record.vlan_id,
            "session_id": str(record.session_id),
            "status": self.status(record, online),
            "received_at": record.received_at,
            "age_seconds": max(0, monotonic() - record.received_monotonic),
            "schema_version": report.schema_version,
            "report_sequence": report.report_sequence,
            "measurement_timestamp": report.measurement_timestamp.isoformat(),
            "process_instance_id": str(report.process_instance_id),
            "metrics": report.metrics.model_dump(mode="json"),
            "transmissions": [item.model_dump(mode="json") for item in report.transmissions],
            "transfers": [item.model_dump(mode="json") for item in report.transfers],
        }
