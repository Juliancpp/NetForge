"""Build privacy-preserving, bounded telemetry reports from local Agent state."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from netforge.protocol import (
    AgentMetricSnapshot,
    Telemetry,
    TransferTelemetry,
    TransmissionTelemetry,
)

from .reliability import ArqState


def build_telemetry(engine, session_id: UUID, report_sequence: int) -> Telemetry:
    metric_values = engine.metrics.public()
    metric_fields = AgentMetricSnapshot.model_fields
    metrics = AgentMetricSnapshot(**{name: metric_values[name] for name in metric_fields})
    transmissions = []
    for pending in reversed(engine.transmissions):
        if pending.origin_session_id != session_id or pending.state not in {
            ArqState.DELIVERED,
            ArqState.FAILED,
        }:
            continue
        public = pending.public()
        transmissions.append(
            TransmissionTelemetry(
                transmission_id=public["transmission_id"],
                origin_session_id=public["origin_session_id"],
                source_mac=public["source_mac"],
                destination_mac=public["destination_mac"],
                vlan_id=public["vlan_id"],
                sequence_number=public["sequence_number"],
                frame_type=public["frame_type"],
                state=public["state"],
                attempt_count=public["attempt_count"],
                retry_count=public["retry_count"],
                rtt_ms=public["rtt_ms"],
                delivery_duration_ms=public["delivery_duration_ms"],
                failure_reason=(
                    public["completion_reason"] if public["state"] == "failed" else None
                ),
            )
        )
        if len(transmissions) >= engine.config.telemetry_transmission_limit:
            break

    transfers = []
    for record in reversed(engine.transfers.records.values()):
        public = record.public()
        integrity = True if record.status == "COMPLETED" else None
        if record.status == "FAILED" and "checksum" in (record.failure_reason or ""):
            integrity = False
        transfers.append(
            TransferTelemetry(
                transfer_id=record.transfer_id,
                direction=record.direction,
                source_node=record.source_node,
                source_mac=record.source_mac,
                destination_node=record.destination_node,
                destination_mac=record.destination_mac,
                vlan_id=record.vlan_id,
                session_id=record.session_id,
                total_bytes=record.total_bytes,
                confirmed_bytes=record.confirmed_bytes,
                total_chunks=record.total_chunks,
                completed_chunks=record.completed_chunks,
                status=record.status,
                retransmissions=public["retransmissions"],
                duration_ms=public["duration_ms"],
                goodput_bytes_per_second=public["goodput_bytes_per_second"],
                nfp_bytes_per_second=public["nfp_bytes_per_second"],
                integrity_verified=integrity,
                failure_reason=record.failure_reason,
            )
        )
        if len(transfers) >= engine.config.telemetry_transfer_limit:
            break

    return Telemetry(
        request_id=uuid4(),
        protocol_version=1,
        schema_version=1,
        session_id=session_id,
        process_instance_id=engine.process_instance_id,
        report_sequence=report_sequence,
        measurement_timestamp=datetime.now(UTC),
        metrics=metrics,
        transmissions=transmissions,
        transfers=transfers,
    )
