import { FrameType, encodeControl, generateUuid } from "../nfp";
import type {
  BrowserAgentIdentity,
  BrowserAgentMetricsSnapshot,
  BrowserAgentSession,
  BrowserTransmission,
} from "./types";

function frameTypeName(
  frameType: FrameType,
): "DATA" | "FILE_START" | "FILE_CHUNK" | "FILE_END" {
  switch (frameType) {
    case FrameType.DATA:
      return "DATA";
    case FrameType.FILE_START:
      return "FILE_START";
    case FrameType.FILE_CHUNK:
      return "FILE_CHUNK";
    case FrameType.FILE_END:
      return "FILE_END";
    default:
      throw new TypeError("ACK is not a reportable outgoing transmission");
  }
}

export function buildTelemetryText(input: {
  identity: BrowserAgentIdentity;
  session: BrowserAgentSession;
  processInstanceId: string;
  reportSequence: number;
  metrics: BrowserAgentMetricsSnapshot;
  transmissions: readonly BrowserTransmission[];
  transmissionLimit: number;
}): string {
  const metrics = input.metrics;
  const terminal = input.transmissions
    .filter(
      (item) =>
        item.originSessionId === input.session.sessionId &&
        (item.state === "DELIVERED" || item.state === "FAILED"),
    )
    .slice(-input.transmissionLimit)
    .reverse()
    .map((item) => ({
      transmission_id: item.transmissionId,
      origin_session_id: item.originSessionId,
      source_mac: item.sourceMac,
      destination_mac: item.destinationMac,
      vlan_id: item.vlanId,
      sequence_number: item.sequenceNumber,
      frame_type: frameTypeName(item.frameType),
      state: item.state === "DELIVERED" ? "delivered" : "failed",
      attempt_count: item.attemptCount,
      retry_count: item.retryCount,
      rtt_ms: item.rttMs,
      delivery_duration_ms: item.deliveryDurationMs,
      failure_reason:
        item.state === "FAILED"
          ? (item.completionReason?.slice(0, 512) ?? null)
          : null,
    }));
  return encodeControl({
    type: "TELEMETRY",
    request_id: generateUuid(),
    protocol_version: 1,
    schema_version: 1,
    session_id: input.session.sessionId,
    process_instance_id: input.processInstanceId,
    report_sequence: input.reportSequence,
    measurement_timestamp: new Date().toISOString(),
    metrics: {
      original_transmissions: metrics.original_transmissions,
      total_attempts: metrics.total_attempts,
      successful_transport_sends: metrics.successful_transport_sends,
      retransmissions: metrics.retransmissions,
      timeouts: metrics.timeouts,
      acks_sent: metrics.acks_sent,
      acks_received: metrics.acks_received,
      valid_acks: metrics.valid_acks,
      rejected_acks: metrics.rejected_acks,
      duplicate_frames: metrics.duplicate_frames,
      crc_errors: metrics.crc_errors,
      delivered_transmissions: metrics.delivered_transmissions,
      failed_transmissions: metrics.failed_transmissions,
      received_application_messages: metrics.received_application_messages,
      payload_bytes_transmitted: metrics.payload_bytes_transmitted,
      payload_bytes_received: metrics.payload_bytes_received,
      nfp_bytes_transmitted: metrics.nfp_bytes_transmitted,
      nfp_bytes_received: metrics.nfp_bytes_received,
      rtt_sample_count: metrics.rtt_sample_count,
      last_rtt_ms: metrics.last_rtt_ms,
      average_rtt_ms: metrics.average_rtt_ms,
      minimum_rtt_ms: metrics.minimum_rtt_ms,
      maximum_rtt_ms: metrics.maximum_rtt_ms,
      last_delivery_duration_ms: metrics.last_delivery_duration_ms,
      average_delivery_duration_ms: metrics.average_delivery_duration_ms,
    },
    transmissions: terminal,
    transfers: [],
  });
}
