import { z } from "zod";

const nullableString = z.string().nullable();
const nullableNumber = z.number().nullable();
const details = z.record(z.string(), z.unknown());

export const AdminSessionResponseSchema = z.object({
  authenticated: z.literal(true),
});

export const PersistenceHealthSchema = z.object({
  enabled: z.boolean(),
  available: z.boolean(),
  queue_depth: z.number().int(),
  queue_capacity: z.number().int(),
  records_written: z.number().int(),
  records_dropped: z.number().int(),
  write_errors: z.number().int(),
  last_successful_write: nullableString,
});

export const NodeSchema = z.object({
  session_id: z.string(),
  node_id: z.string(),
  virtual_mac: z.string(),
  vlan_id: z.number().int(),
  remote_ip: nullableString,
  status: z.enum(["connected", "online", "offline"]),
  connected_monotonic: z.number(),
  last_heartbeat_monotonic: z.number(),
  client_type: z.enum(["browser", "native", "unknown"]).optional(),
});

export const ClassroomInfoSchema = z.object({
  enabled: z.boolean(),
  name: z.string(),
  admission_required: z.boolean(),
  max_sessions: z.number().int().positive(),
  ticket_ttl_seconds: z.number().positive(),
  online_participants: z.number().int().nonnegative(),
  clients: z.object({
    browser: z.number().int().nonnegative(),
    native: z.number().int().nonnegative(),
    unknown: z.number().int().nonnegative(),
  }),
});

export const ClassroomAdmissionSchema = z.object({
  ticket: z.string().min(32),
  expires_in_seconds: z.number().positive(),
  node_id: z.string(),
  virtual_mac: z.string(),
});

export const ServerEventSchema = z.object({
  sequence: z.number().int(),
  category: z.string(),
  message: z.string(),
  monotonic_time: z.number(),
  session_id: nullableString,
  node_id: nullableString,
  details,
});

export const ServerMetricsSchema = z.object({
  frames_received: z.number().int(),
  frames_forwarded: z.number().int(),
  flooded_frames: z.number().int(),
  flood_copies: z.number().int(),
  filtered_frames: z.number().int(),
  dropped_frames: z.number().int(),
  vlan_drops: z.number().int(),
  crc_errors: z.number().int(),
});

export const ServerSnapshotSchema = z.object({
  nodes: z.array(NodeSchema),
  mac_table: z.array(
    z.object({
      vlan_id: z.number().int(),
      mac: z.string(),
      node_id: z.string(),
      session_id: z.string(),
      port_id: z.string(),
      learned_monotonic: z.number(),
      last_seen_monotonic: z.number(),
      learned_utc: z.string(),
      last_seen_utc: z.string(),
    }),
  ),
  vlans: z.array(
    z.object({ vlan_id: z.number().int(), members: z.array(NodeSchema) }),
  ),
  metrics: ServerMetricsSchema,
  events: z.array(ServerEventSchema),
  protocol_version: z.number().int(),
});

export const ServerHealthSchema = z.object({
  status: z.string(),
  service: z.string(),
  online_nodes: z.number().int(),
});

export const ServerMetricsResponseSchema = z.object({
  metrics: ServerMetricsSchema,
  scheduler: z.object({
    pending: z.number().int(),
    capacity: z.number().int(),
    overflow: z.number().int(),
    active: z.number().int().optional(),
  }),
  conditions: z.array(z.record(z.string(), z.unknown())),
  faults: z.array(z.record(z.string(), z.unknown())),
  measurement_unit: z.string(),
  persistence: PersistenceHealthSchema.optional(),
});

export const MacTableResponseSchema = z.object({
  entries: ServerSnapshotSchema.shape.mac_table,
});

export const VlansResponseSchema = z.object({
  vlans: ServerSnapshotSchema.shape.vlans,
});

export const FaultRuleSchema = z.object({
  rule_id: z.string(),
  type: z.enum(["drop_frame", "drop_ack", "corrupt_frame"]),
  status: z.enum(["armed", "triggered"]),
  source_node_id: nullableString,
  destination_node_id: nullableString,
  frame_type: nullableString,
});

export const FaultsResponseSchema = z.object({
  rules: z.array(FaultRuleSchema),
});

export const PausedLinksResponseSchema = z.object({
  links: z.array(z.tuple([nullableString, nullableString])),
});

export const NetworkConditionSchema = z.object({
  condition_id: z.string(),
  source_node_id: nullableString,
  destination_node_id: nullableString,
  latency_ms: z.number(),
  jitter_ms: z.number(),
  packet_loss: z.number(),
  bit_error_rate: z.number(),
  active: z.boolean(),
});

export const NetworkConditionsResponseSchema = z.object({
  conditions: z.array(NetworkConditionSchema),
});

export const CancelFaultResponseSchema = z.object({ cancelled: z.boolean() });
export const ClearMacResponseSchema = z.object({ cleared: z.number().int() });
export const DeleteConditionsResponseSchema = z.object({
  deleted: z.number().int(),
});
export const LinkStatusResponseSchema = z.object({ status: z.string() });
export const VlanAssignmentResponseSchema = z.object({
  node: NodeSchema,
  removed_mac_entries: z.number().int(),
});

export const AgentMetricsSchema = z
  .object({
    original_transmissions: z.number().int(),
    total_attempts: z.number().int(),
    successful_transport_sends: z.number().int(),
    retransmissions: z.number().int(),
    acks_sent: z.number().int(),
    acks_received: z.number().int(),
    valid_acks: z.number().int(),
    rejected_acks: z.number().int(),
    timeouts: z.number().int(),
    duplicate_frames: z.number().int(),
    crc_errors: z.number().int(),
    filtered_frames: z.number().int(),
    delivered_transmissions: z.number().int(),
    failed_transmissions: z.number().int(),
    received_application_messages: z.number().int(),
    payload_bytes_transmitted: z.number().int(),
    payload_bytes_received: z.number().int(),
    nfp_bytes_transmitted: z.number().int(),
    nfp_bytes_received: z.number().int(),
    last_rtt_ms: nullableNumber,
    average_rtt_ms: nullableNumber,
    minimum_rtt_ms: nullableNumber,
    maximum_rtt_ms: nullableNumber,
    rtt_sample_count: z.number().int(),
    last_delivery_duration_ms: nullableNumber,
    average_delivery_duration_ms: nullableNumber,
    measurement_unit: z.string(),
  })
  .passthrough();

export const AgentEventSchema = z.object({
  sequence: z.number().int(),
  category: z.string(),
  message: z.string(),
  monotonic_time: z.number(),
  details,
});

export const TransferSchema = z
  .object({
    transfer_id: z.string(),
    direction: z.enum(["incoming", "outgoing"]),
    filename: z.string(),
    source_node: nullableString,
    source_mac: z.string(),
    destination_node: nullableString,
    destination_mac: z.string(),
    total_bytes: z.number().int(),
    confirmed_bytes: z.number().int(),
    total_chunks: z.number().int(),
    completed_chunks: z.number().int(),
    progress_percentage: z.number(),
    status: z.string(),
    failure_reason: nullableString,
    download_available: z.boolean(),
    duration_ms: nullableNumber,
    goodput_bytes_per_second: nullableNumber,
    nfp_bytes_per_second: nullableNumber,
    nfp_bytes_sent: nullableNumber,
    transmission_attempts: nullableNumber,
    successful_transport_sends: nullableNumber,
    retransmissions: nullableNumber,
  })
  .passthrough();

export const TransmissionSchema = z.object({
  transmission_id: z.string(),
  origin_session_id: z.string(),
  sequence_number: z.number().int(),
  frame_type: z.string(),
  source_mac: z.string(),
  destination_mac: z.string(),
  vlan_id: z.number().int(),
  payload_length: z.number().int(),
  payload_text: nullableString,
  created_monotonic: z.number(),
  attempt_count: z.number().int(),
  retry_count: z.number().int(),
  state: z.string(),
  completion_reason: nullableString,
  rtt_ms: nullableNumber,
  delivery_duration_ms: nullableNumber,
});

export const ReceivedMessageSchema = z.object({
  source_mac: z.string(),
  destination_mac: z.string(),
  source_session_id: nullableString,
  sequence_number: z.number().int(),
  vlan_id: z.number().int(),
  monotonic_time: z.number(),
  payload_length: z.number().int(),
  payload_text: nullableString,
  frame_type: z.string(),
});

export const AgentFrameSchema = z.object({
  source_mac: z.string(),
  destination_mac: z.string(),
  vlan_id: z.number().int(),
  sequence_number: z.number().int(),
  frame_type: z.string(),
  payload_length: z.number().int(),
  crc32: z.string(),
  monotonic_time: z.number(),
  direction: z.enum(["sent", "received"]),
  status: z.string(),
  hexadecimal: z.string(),
  origin_session_id: nullableString,
  acknowledged_frame_type: nullableString,
});

export const AgentSnapshotSchema = z.object({
  identity: z.object({
    node_id: z.string(),
    hostname: z.string(),
    virtual_mac: z.string(),
  }),
  session_id: nullableString,
  vlan_id: nullableNumber,
  connection_state: z.enum([
    "disconnected",
    "connecting",
    "registering",
    "online",
    "reconnecting",
    "error",
  ]),
  server_url: z.string(),
  known_nodes: z.array(NodeSchema),
  frames_sent: z.number().int(),
  frames_received: z.number().int(),
  crc_errors: z.number().int(),
  received_messages: z.array(ReceivedMessageSchema),
  rtt_ms: nullableNumber,
  throughput_mbps: nullableNumber,
  last_error: nullableString,
  updated_monotonic: z.number(),
  transfers: z.array(TransferSchema),
  metrics: AgentMetricsSchema,
  events: z.array(AgentEventSchema),
  transmissions: z.array(TransmissionSchema).default([]),
});

export const AgentStatusSchema = AgentSnapshotSchema.omit({
  transfers: true,
  metrics: true,
  events: true,
  transmissions: true,
});
export const AgentNodesResponseSchema = z.object({
  nodes: z.array(NodeSchema),
  source: z.string(),
});
export const AgentFramesResponseSchema = z.object({
  frames: z.array(AgentFrameSchema),
  count: z.number().int(),
  state: z.string(),
});
export const AgentMetricsResponseSchema = z.object({
  metrics: AgentMetricsSchema,
  persistence: PersistenceHealthSchema.optional(),
});
export const TransferHistoryResponseSchema = z.object({
  transfers: z.array(TransferSchema),
});
export const ConnectResponseSchema = AgentStatusSchema;
export const DisconnectResponseSchema = z.object({ status: z.string() });
export const MessageResponseSchema = z.object({
  frame: AgentFrameSchema,
  created: AgentFrameSchema,
  transmission: TransmissionSchema,
});
export const UploadResponseSchema = z.object({
  transfer_id: z.string(),
  status: z.string(),
  filename: z.string(),
  total_bytes: z.number().int(),
});

export const AgentHealthSchema = z.object({
  status: z.string(),
  service: z.string(),
});

export const ReportedMetricSchema = z.object({
  original_transmissions: z.number().int(),
  total_attempts: z.number().int(),
  successful_transport_sends: z.number().int(),
  retransmissions: z.number().int(),
  timeouts: z.number().int(),
  acks_sent: z.number().int(),
  acks_received: z.number().int(),
  valid_acks: z.number().int(),
  rejected_acks: z.number().int(),
  duplicate_frames: z.number().int(),
  crc_errors: z.number().int(),
  delivered_transmissions: z.number().int(),
  failed_transmissions: z.number().int(),
  received_application_messages: z.number().int(),
  payload_bytes_transmitted: z.number().int(),
  payload_bytes_received: z.number().int(),
  nfp_bytes_transmitted: z.number().int(),
  nfp_bytes_received: z.number().int(),
  rtt_sample_count: z.number().int(),
  last_rtt_ms: nullableNumber,
  average_rtt_ms: nullableNumber,
  minimum_rtt_ms: nullableNumber,
  maximum_rtt_ms: nullableNumber,
  last_delivery_duration_ms: nullableNumber,
  average_delivery_duration_ms: nullableNumber,
});

export const ReportedTransmissionSchema = z.object({
  transmission_id: z.string(),
  origin_session_id: z.string(),
  source_mac: z.string(),
  destination_mac: z.string(),
  vlan_id: z.number().int(),
  sequence_number: z.number().int(),
  frame_type: z.string(),
  state: z.string(),
  attempt_count: z.number().int(),
  retry_count: z.number().int(),
  rtt_ms: nullableNumber,
  delivery_duration_ms: nullableNumber,
  failure_reason: nullableString,
});

export const ReportedTransferSchema = z.object({
  transfer_id: z.string(),
  direction: z.enum(["incoming", "outgoing"]),
  source_node: nullableString,
  source_mac: z.string(),
  destination_node: nullableString,
  destination_mac: z.string(),
  vlan_id: z.number().int(),
  session_id: z.string(),
  total_bytes: z.number().int(),
  confirmed_bytes: z.number().int(),
  total_chunks: z.number().int(),
  completed_chunks: z.number().int(),
  status: z.string(),
  retransmissions: nullableNumber,
  duration_ms: nullableNumber,
  goodput_bytes_per_second: nullableNumber,
  nfp_bytes_per_second: nullableNumber,
  integrity_verified: z.boolean().nullable(),
  failure_reason: nullableString,
});

export const TelemetryReportSchema = z.object({
  node_id: z.string(),
  virtual_mac: z.string(),
  vlan_id: z.number().int(),
  session_id: z.string(),
  status: z.enum(["AVAILABLE", "STALE", "OFFLINE", "NOT_REPORTED"]),
  received_at: nullableString,
  age_seconds: nullableNumber,
  schema_version: z.number().int().nullable(),
  report_sequence: z.number().int().nullable(),
  measurement_timestamp: nullableString,
  process_instance_id: nullableString,
  metrics: ReportedMetricSchema.nullable(),
  transmissions: z.array(ReportedTransmissionSchema),
  transfers: z.array(ReportedTransferSchema),
});

export const TelemetryResponseSchema = z.object({
  reports: z.array(TelemetryReportSchema),
  population: z.object({
    registered_sessions: z.number().int(),
    online_agents: z.number().int(),
    available_reports: z.number().int(),
    stale_reports: z.number().int(),
    offline_reports: z.number().int(),
    not_reported: z.number().int(),
  }),
  server_observed_metrics: ServerMetricsSchema,
  agent_reported_metrics: ReportedMetricSchema.partial().passthrough(),
});

export const ServerTransmissionsResponseSchema = z.object({
  transmissions: z.array(
    ReportedTransmissionSchema.extend({
      reporting_node_id: z.string(),
      reporting_session_id: z.string(),
      telemetry_status: z.string(),
    }),
  ),
});

export const ServerTransfersResponseSchema = z.object({
  transfers: z.array(
    ReportedTransferSchema.extend({
      reporting_node_id: z.string(),
      reporting_session_id: z.string(),
      telemetry_status: z.string(),
    }),
  ),
});

const historyBase = {
  limit: z.number().int(),
  offset: z.number().int(),
  has_more: z.boolean(),
};
export const SessionHistoryItemSchema = z
  .object({
    session_id: z.string(),
    node_id: z.string(),
    virtual_mac: z.string(),
    vlan_id: z.number().int(),
    connected_at: z.string(),
    disconnected_at: nullableString,
    disconnection_reason: nullableString,
  })
  .passthrough();
export const EventHistoryItemSchema = z
  .object({
    event_id: z.string(),
    occurred_at: z.string(),
    event_type: z.string(),
    session_id: nullableString,
    node_id: nullableString,
    source_mac: nullableString,
    destination_mac: nullableString,
    vlan_id: nullableNumber,
    sequence_number: nullableNumber,
    frame_type: nullableString,
    metadata: z.record(z.string(), z.unknown()),
  })
  .passthrough();
export const TelemetryHistoryItemSchema = z
  .object({
    reporting_session: z.string(),
    report_sequence: z.number().int(),
    node_id: z.string(),
    virtual_mac: z.string(),
    vlan_id: z.number().int(),
    process_instance_id: z.string(),
    measurement_timestamp: z.string(),
    received_at: z.string(),
    metrics: z.record(z.string(), z.union([z.number(), z.string(), z.null()])),
  })
  .passthrough();
export const TransmissionHistoryItemSchema = z
  .object({
    transmission_id: z.string(),
    origin_session_id: z.string(),
    frame_type: z.string(),
    state: z.string(),
    attempt_count: z.number().int(),
    retry_count: z.number().int(),
    rtt_ms: nullableNumber,
    delivery_duration_ms: nullableNumber,
  })
  .passthrough();
export const TransferHistoryItemSchema = z
  .object({
    transfer_id: z.string(),
    direction: z.enum(["incoming", "outgoing"]),
    status: z.string(),
    total_bytes: z.number().int(),
    confirmed_bytes: z.number().int(),
    total_chunks: z.number().int(),
    completed_chunks: z.number().int(),
    duration_ms: nullableNumber,
    goodput_bytes_per_second: nullableNumber,
    nfp_bytes_per_second: nullableNumber,
  })
  .passthrough();
export const HistoryPageSchema = z.object({
  ...historyBase,
  items: z.array(
    z.union([
      SessionHistoryItemSchema,
      EventHistoryItemSchema,
      TelemetryHistoryItemSchema,
      TransmissionHistoryItemSchema,
      TransferHistoryItemSchema,
    ]),
  ),
});

export type ServerSnapshotDto = z.infer<typeof ServerSnapshotSchema>;
export type ServerMetricsDto = z.infer<typeof ServerMetricsResponseSchema>;
export type MacTableDto = z.infer<typeof MacTableResponseSchema>;
export type VlansDto = z.infer<typeof VlansResponseSchema>;
export type FaultsDto = z.infer<typeof FaultsResponseSchema>;
export type PausedLinksDto = z.infer<typeof PausedLinksResponseSchema>;
export type NetworkConditionsDto = z.infer<
  typeof NetworkConditionsResponseSchema
>;
export type AgentSnapshotDto = z.infer<typeof AgentSnapshotSchema>;
export type AgentEventDto = z.infer<typeof AgentEventSchema>;
export type AgentFrameDto = z.infer<typeof AgentFrameSchema>;
export type AgentMetricsDto = z.infer<typeof AgentMetricsSchema>;
export type TransmissionDto = z.infer<typeof TransmissionSchema>;
export type PersistenceHealthDto = z.infer<typeof PersistenceHealthSchema>;
export type TelemetryResponseDto = z.infer<typeof TelemetryResponseSchema>;
export type TelemetryReportDto = z.infer<typeof TelemetryReportSchema>;
export type ReportedTransmissionDto = z.infer<
  typeof ReportedTransmissionSchema
>;
export type ReportedTransferDto = z.infer<typeof ReportedTransferSchema>;
export type HistoryPageDto = z.infer<typeof HistoryPageSchema>;
export type ServerTransmissionsDto = z.infer<
  typeof ServerTransmissionsResponseSchema
>;
export type ServerTransfersDto = z.infer<typeof ServerTransfersResponseSchema>;
