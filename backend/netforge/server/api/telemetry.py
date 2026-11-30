"""Read-only distributed telemetry endpoints; no payload or file storage."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from ..telemetry import TelemetryStatus

router = APIRouter(prefix="/api/v1", tags=["telemetry"])


async def telemetry_payload(state) -> dict[str, object]:
    nodes = await state.registry.nodes(include_offline=True)
    online_sessions = {node.session_id for node in nodes if node.status == "online"}
    records = {record.session_id: record for record in await state.telemetry.records()}
    reports: list[dict[str, object]] = []
    seen_sessions = set()
    for node in nodes:
        record = records.get(node.session_id)
        seen_sessions.add(node.session_id)
        if record:
            reports.append(
                state.telemetry.public(record, online=node.session_id in online_sessions)
            )
        else:
            reports.append(
                {
                    "node_id": node.node_id,
                    "virtual_mac": node.public()["virtual_mac"],
                    "vlan_id": node.vlan_id,
                    "session_id": str(node.session_id),
                    "status": TelemetryStatus.NOT_REPORTED,
                    "received_at": None,
                    "age_seconds": None,
                    "schema_version": None,
                    "report_sequence": None,
                    "measurement_timestamp": None,
                    "process_instance_id": None,
                    "metrics": None,
                    "transmissions": [],
                    "transfers": [],
                }
            )
    for session_id, record in records.items():
        if session_id not in seen_sessions:
            reports.append(state.telemetry.public(record, online=False))

    available = [item for item in reports if item["status"] == TelemetryStatus.AVAILABLE]
    counter_names = (
        "original_transmissions",
        "total_attempts",
        "successful_transport_sends",
        "retransmissions",
        "timeouts",
        "acks_sent",
        "acks_received",
        "valid_acks",
        "rejected_acks",
        "duplicate_frames",
        "crc_errors",
        "delivered_transmissions",
        "failed_transmissions",
        "received_application_messages",
        "payload_bytes_transmitted",
        "payload_bytes_received",
        "nfp_bytes_transmitted",
        "nfp_bytes_received",
    )
    aggregate = {name: sum(item["metrics"][name] for item in available) for name in counter_names}
    samples = sum(item["metrics"]["rtt_sample_count"] for item in available)
    aggregate.update(
        {
            "rtt_sample_count": samples,
            "average_rtt_ms": (
                sum(
                    item["metrics"]["average_rtt_ms"] * item["metrics"]["rtt_sample_count"]
                    for item in available
                    if item["metrics"]["average_rtt_ms"] is not None
                )
                / samples
                if samples
                else None
            ),
            "minimum_rtt_ms": min(
                (
                    item["metrics"]["minimum_rtt_ms"]
                    for item in available
                    if item["metrics"]["minimum_rtt_ms"] is not None
                ),
                default=None,
            ),
            "maximum_rtt_ms": max(
                (
                    item["metrics"]["maximum_rtt_ms"]
                    for item in available
                    if item["metrics"]["maximum_rtt_ms"] is not None
                ),
                default=None,
            ),
        }
    )
    outgoing_completed: dict[str, int] = {}
    for item in available:
        for transfer in item["transfers"]:
            if transfer["direction"] == "outgoing" and transfer["status"] == "COMPLETED":
                outgoing_completed[transfer["transfer_id"]] = transfer["confirmed_bytes"]
    aggregate["completed_outgoing_payload_bytes"] = sum(outgoing_completed.values())
    return {
        "reports": reports,
        "population": {
            "registered_sessions": len(nodes),
            "online_agents": len(online_sessions),
            "available_reports": len(available),
            "stale_reports": sum(item["status"] == TelemetryStatus.STALE for item in reports),
            "offline_reports": sum(item["status"] == TelemetryStatus.OFFLINE for item in reports),
            "not_reported": sum(item["status"] == TelemetryStatus.NOT_REPORTED for item in reports),
        },
        "server_observed_metrics": state.dispatcher.metrics.public(),
        "agent_reported_metrics": aggregate,
    }


@router.get("/telemetry")
async def telemetry(request: Request) -> dict[str, object]:
    return await telemetry_payload(request.app.state.netforge)


@router.get("/telemetry/{node_id}")
async def node_telemetry(node_id: str, request: Request) -> dict[str, object]:
    payload = await telemetry_payload(request.app.state.netforge)
    matches = [item for item in payload["reports"] if item["node_id"] == node_id]
    if not matches:
        raise HTTPException(status_code=404, detail="unknown telemetry node")
    matches.sort(
        key=lambda item: (
            item["status"] == TelemetryStatus.AVAILABLE,
            item["received_at"] or "",
        ),
        reverse=True,
    )
    return matches[0]


@router.get("/transmissions")
async def transmissions(request: Request) -> dict[str, object]:
    payload = await telemetry_payload(request.app.state.netforge)
    return {
        "transmissions": [
            {
                "reporting_node_id": report["node_id"],
                "reporting_session_id": report["session_id"],
                "telemetry_status": report["status"],
                **item,
            }
            for report in payload["reports"]
            for item in report["transmissions"]
        ]
    }


@router.get("/transfers")
async def transfers(request: Request) -> dict[str, object]:
    payload = await telemetry_payload(request.app.state.netforge)
    return {
        "transfers": [
            {
                "reporting_node_id": report["node_id"],
                "reporting_session_id": report["session_id"],
                "telemetry_status": report["status"],
                **item,
            }
            for report in payload["reports"]
            for item in report["transfers"]
        ]
    }
