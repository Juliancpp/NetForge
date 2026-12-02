import { z } from "zod";

import { MAX_VLAN_ID, MIN_VLAN_ID, VERSION } from "./constants";
import { macToBytes, macToText, validateSourceMac } from "./addressing";
import { ControlValidationError } from "./errors";
import { normalizeUuid } from "./identity";

const nodeIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
const uuidSchema = z.string().transform((value, context) => {
  try {
    return normalizeUuid(value);
  } catch {
    context.addIssue({ code: "custom", message: "invalid canonical UUID" });
    return z.NEVER;
  }
});
const virtualMacSchema = z.string().transform((value, context) => {
  try {
    return macToText(validateSourceMac(macToBytes(value)));
  } catch {
    context.addIssue({
      code: "custom",
      message: "invalid locally administered unicast MAC",
    });
    return z.NEVER;
  }
});
const vlanSchema = z.number().int().min(MIN_VLAN_ID).max(MAX_VLAN_ID);
const nonNegativeInteger = z.number().int().nonnegative().safe();
const nonNegativeNumber = z.number().finite().nonnegative();
const nullableMetric = nonNegativeNumber.nullable().default(null);
const protocolVersionSchema = z.literal(VERSION);
const baseShape = {
  request_id: uuidSchema,
  protocol_version: protocolVersionSchema,
};

export const helloSchema = z.object({
  ...baseShape,
  type: z.literal("HELLO"),
  node_id: nodeIdSchema,
  virtual_mac: virtualMacSchema,
  client_type: z.enum(["native", "browser", "unknown"]).optional(),
  admission_ticket: z.string().min(32).max(256).optional(),
});

export const helloAckSchema = z
  .object({
    ...baseShape,
    type: z.literal("HELLO_ACK"),
    session_id: uuidSchema,
    node_id: nodeIdSchema,
    virtual_mac: virtualMacSchema,
    vlan_id: vlanSchema,
    heartbeat_interval_s: z.number().int().min(1).max(3600),
    offline_timeout_s: z.number().int().min(1).max(86400),
  })
  .refine(
    (message) => message.offline_timeout_s >= message.heartbeat_interval_s,
    {
      path: ["offline_timeout_s"],
      message: "offline_timeout_s must be at least heartbeat_interval_s",
    },
  );

export const heartbeatSchema = z.object({
  ...baseShape,
  type: z.literal("HEARTBEAT"),
  session_id: uuidSchema,
  node_id: nodeIdSchema,
  sent_monotonic_ms: nonNegativeInteger,
});

export const nodeInfoSchema = z.object({
  node_id: nodeIdSchema,
  virtual_mac: virtualMacSchema,
  vlan_id: vlanSchema,
  state: z.enum(["online", "offline"]),
});

export const nodeListSchema = z.object({
  ...baseShape,
  type: z.literal("NODE_LIST"),
  session_id: uuidSchema,
  nodes: z.array(nodeInfoSchema).max(1024),
});

export const controlCommandSchema = z.object({
  ...baseShape,
  type: z.literal("CONTROL"),
  session_id: uuidSchema,
  action: z.string().min(1).max(64),
  target: z.string().min(1).max(128),
  parameters: z.record(z.string(), z.unknown()).default({}),
});

export const errorControlSchema = z.object({
  ...baseShape,
  type: z.literal("ERROR"),
  code: z.string().min(1).max(64),
  message: z.string().min(1).max(512),
});

export const agentMetricSnapshotSchema = z
  .object({
    original_transmissions: nonNegativeInteger,
    total_attempts: nonNegativeInteger,
    successful_transport_sends: nonNegativeInteger,
    retransmissions: nonNegativeInteger,
    timeouts: nonNegativeInteger,
    acks_sent: nonNegativeInteger,
    acks_received: nonNegativeInteger,
    valid_acks: nonNegativeInteger,
    rejected_acks: nonNegativeInteger,
    duplicate_frames: nonNegativeInteger,
    crc_errors: nonNegativeInteger,
    delivered_transmissions: nonNegativeInteger,
    failed_transmissions: nonNegativeInteger,
    received_application_messages: nonNegativeInteger,
    payload_bytes_transmitted: nonNegativeInteger,
    payload_bytes_received: nonNegativeInteger,
    nfp_bytes_transmitted: nonNegativeInteger,
    nfp_bytes_received: nonNegativeInteger,
    rtt_sample_count: nonNegativeInteger,
    last_rtt_ms: nullableMetric,
    average_rtt_ms: nullableMetric,
    minimum_rtt_ms: nullableMetric,
    maximum_rtt_ms: nullableMetric,
    last_delivery_duration_ms: nullableMetric,
    average_delivery_duration_ms: nullableMetric,
  })
  .strict();

export const transmissionTelemetrySchema = z
  .object({
    transmission_id: uuidSchema,
    origin_session_id: uuidSchema,
    source_mac: z.string().length(17),
    destination_mac: z.string().length(17),
    vlan_id: vlanSchema,
    sequence_number: z.number().int().min(0).max(0xffffffff),
    frame_type: z.enum(["DATA", "FILE_START", "FILE_CHUNK", "FILE_END"]),
    state: z.enum(["delivered", "failed"]),
    attempt_count: z.number().int().min(1).safe(),
    retry_count: nonNegativeInteger,
    rtt_ms: nullableMetric,
    delivery_duration_ms: nullableMetric,
    failure_reason: z.string().max(512).nullable().default(null),
  })
  .strict();

export const transferTelemetrySchema = z
  .object({
    transfer_id: uuidSchema,
    direction: z.enum(["incoming", "outgoing"]),
    source_node: nodeIdSchema.nullable().default(null),
    source_mac: z.string().length(17),
    destination_node: nodeIdSchema.nullable().default(null),
    destination_mac: z.string().length(17),
    vlan_id: vlanSchema,
    session_id: uuidSchema,
    total_bytes: nonNegativeInteger,
    confirmed_bytes: nonNegativeInteger,
    total_chunks: nonNegativeInteger,
    completed_chunks: nonNegativeInteger,
    status: z.enum([
      "PENDING",
      "STARTING",
      "TRANSFERRING",
      "VERIFYING",
      "COMPLETED",
      "FAILED",
      "CANCELLED",
    ]),
    retransmissions: nonNegativeInteger.nullable().default(null),
    duration_ms: nullableMetric,
    goodput_bytes_per_second: nullableMetric,
    nfp_bytes_per_second: nullableMetric,
    integrity_verified: z.boolean().nullable().default(null),
    failure_reason: z.string().max(512).nullable().default(null),
  })
  .strict();

const awareTimestampSchema = z.string().refine((value) => {
  const hasOffset = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value);
  return hasOffset && Number.isFinite(Date.parse(value));
}, "measurement_timestamp must be a valid timestamp with a UTC offset");

export const telemetrySchema = z
  .object({
    ...baseShape,
    type: z.literal("TELEMETRY"),
    schema_version: z.literal(1),
    session_id: uuidSchema,
    process_instance_id: uuidSchema,
    report_sequence: nonNegativeInteger,
    measurement_timestamp: awareTimestampSchema,
    metrics: agentMetricSnapshotSchema,
    transmissions: z.array(transmissionTelemetrySchema).max(64).default([]),
    transfers: z.array(transferTelemetrySchema).max(64).default([]),
  })
  .strict();

export const controlMessageSchema = z.union([
  helloSchema,
  helloAckSchema,
  heartbeatSchema,
  nodeListSchema,
  controlCommandSchema,
  errorControlSchema,
  telemetrySchema,
]);

export type Hello = z.infer<typeof helloSchema>;
export type HelloAck = z.infer<typeof helloAckSchema>;
export type Heartbeat = z.infer<typeof heartbeatSchema>;
export type NodeInfo = z.infer<typeof nodeInfoSchema>;
export type NodeList = z.infer<typeof nodeListSchema>;
export type ControlCommand = z.infer<typeof controlCommandSchema>;
export type ErrorControl = z.infer<typeof errorControlSchema>;
export type AgentMetricSnapshot = z.infer<typeof agentMetricSnapshotSchema>;
export type TransmissionTelemetry = z.infer<typeof transmissionTelemetrySchema>;
export type TransferTelemetry = z.infer<typeof transferTelemetrySchema>;
export type Telemetry = z.infer<typeof telemetrySchema>;
export type ControlMessage = z.infer<typeof controlMessageSchema>;

const schemasByType = {
  HELLO: helloSchema,
  HELLO_ACK: helloAckSchema,
  HEARTBEAT: heartbeatSchema,
  NODE_LIST: nodeListSchema,
  CONTROL: controlCommandSchema,
  ERROR: errorControlSchema,
  TELEMETRY: telemetrySchema,
} as const;

function parseControl(value: unknown): ControlMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new ControlValidationError("control message must be a JSON object");
  const type = Reflect.get(value, "type");
  if (typeof type !== "string" || !(type in schemasByType))
    throw new ControlValidationError(
      `unknown control message type: ${String(type)}`,
    );
  try {
    return schemasByType[type as keyof typeof schemasByType].parse(
      value,
    ) as ControlMessage;
  } catch (error) {
    if (error instanceof z.ZodError)
      throw new ControlValidationError(z.prettifyError(error));
    throw error;
  }
}

export function decodeControl(raw: string): ControlMessage {
  if (typeof raw !== "string")
    throw new ControlValidationError(
      "control messages must be WebSocket text, not binary",
    );
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new ControlValidationError("control message is not valid JSON");
  }
  return parseControl(value);
}

function sortForJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortForJson);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, nested]) => [key, sortForJson(nested)]),
  );
}

export function encodeControl(message: unknown): string {
  return JSON.stringify(sortForJson(parseControl(message)));
}
