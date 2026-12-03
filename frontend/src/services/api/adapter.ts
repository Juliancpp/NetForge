import { createAgentApi } from "@/lib/api/agent";
import { createApiClient } from "@/lib/api/client";
import type { ApiConfig } from "@/lib/api/config";
import { createServerApi } from "@/lib/api/server";
import type {
  AgentEventDto,
  AgentFrameDto,
  AgentMetricsDto,
  AgentSnapshotDto,
  FaultsDto,
  MacTableDto,
  NetworkConditionsDto,
  PausedLinksDto,
  ServerMetricsDto,
  ServerSnapshotDto,
  ServerTransfersDto,
  ServerTransmissionsDto,
  TelemetryResponseDto,
  VlansDto,
} from "@/lib/api/types";
import { AgentEventSchema, NetworkConditionSchema } from "@/lib/api/types";
import type {
  Agent,
  FileTransfer,
  NetworkCommand,
  NetworkEvent,
  NetworkService,
  NetworkSnapshot,
} from "@/types/network";

const EMPTY_METRICS: NetworkSnapshot["metrics"] = {
  connectedAgents: 0,
  onlineNodes: 0,
  vlanMembers: 0,
  learnedMacs: 0,
  frames: 0,
  forwarded: 0,
  flooded: 0,
  faultDrops: 0,
  schedulerQueueDepth: 0,
  agentTransmissions: 0,
  agentNfpBytes: 0,
  rtt: null,
  throughput: null,
  retransmissions: 0,
  crcErrors: 0,
  dropped: 0,
  activeTransfers: 0,
  history: [],
};

function initialSnapshot(config: ApiConfig): NetworkSnapshot {
  return {
    agents: [],
    vlans: [],
    macTable: [],
    frames: [],
    events: [],
    serverEvents: [],
    agentEvents: [],
    faultRules: [],
    pausedLinks: [],
    networkConditions: [],
    serverMetricDetails: {
      filteredFrames: 0,
      floodCopies: 0,
      vlanDrops: 0,
      schedulerCapacity: 0,
      schedulerOverflow: 0,
      schedulerActive: null,
      rejectedFrames: 0,
      ackDrops: 0,
      corruptedCopies: 0,
      packetLossDrops: 0,
    },
    metrics: { ...EMPTY_METRICS },
    transfers: [],
    experiments: [],
    conditions: { latency: 0, jitter: 0, packetLoss: 0, bitErrorRate: 0 },
    messages: [],
    agentPeers: [],
    agentMessages: [],
    agentFrames: [],
    agentMetricDetails: {
      totalAttempts: 0,
      successfulTransportSends: 0,
      timeouts: 0,
      acksSent: 0,
      acksReceived: 0,
      validAcks: 0,
      rejectedAcks: 0,
      duplicateFrames: 0,
      deliveredTransmissions: 0,
      failedTransmissions: 0,
      payloadBytesTransmitted: 0,
      payloadBytesReceived: 0,
      nfpBytesTransmitted: 0,
      nfpBytesReceived: 0,
      lastRttMs: null,
      averageDeliveryDurationMs: null,
    },
    distributedTelemetry: [],
    distributedTransmissions: [],
    distributedTransfers: [],
    agentReportedMetrics: {},
    serverPersistence: null,
    agentPersistence: null,
    connection: "disconnected",
    connectivity: {
      serverApi: "connecting",
      agentApi: "connecting",
      agentEvents: "connecting",
      serverError: null,
      agentError: null,
    },
    agentIdentity: null,
    settings: {
      name: "Local Agent",
      address: config.serverNfpUrl,
      port: new URL(config.serverRestUrl).port || "80",
      apiUrl: config.agentRestUrl,
      wsUrl: config.agentEventsUrl,
      heartbeat: 5,
      ackTimeout: 1000,
      maxRetries: 3,
      macAging: 300,
    },
    session: "No disponible",
    version: "No disponible",
    uptime: "No disponible",
    updatedAt: "Nunca",
  };
}

function severity(category: string): NetworkEvent["severity"] {
  if (/ERROR|FAILED|REJECTED/.test(category)) return "error";
  if (/DROP|TIMEOUT|RETRANSMISSION|PAUSED/.test(category)) return "warning";
  if (/CONNECTED|COMPLETED|DELIVERED|ACK_RECEIVED/.test(category))
    return "success";
  return "info";
}

function serverEvents(events: ServerSnapshotDto["events"]): NetworkEvent[] {
  return [...events].reverse().map((event) => ({
    id: `server-${event.sequence}`,
    timestamp: `t+${event.monotonic_time.toFixed(3)}s`,
    category: event.category,
    severity: severity(event.category),
    message: event.message,
    source: event.node_id ?? "Server",
    destination: "Network",
    sequence: event.sequence,
    details: {
      ...event.details,
      origin_session_id:
        event.details["origin_session_id"] ?? event.session_id ?? null,
    },
  }));
}

function agentEvents(events: AgentEventDto[]): NetworkEvent[] {
  return [...events].reverse().map((event) => ({
    id: `agent-${event.sequence}`,
    timestamp: `t+${event.monotonic_time.toFixed(3)}s`,
    category: event.category,
    severity: severity(event.category),
    message: event.message,
    source: "Local Agent",
    destination: "Network",
    sequence: event.sequence,
    details: event.details,
  }));
}

function mapNode(node: ServerSnapshotDto["nodes"][number]): Agent {
  return {
    id: node.node_id,
    hostname: node.node_id,
    ip: node.remote_ip ?? "No disponible",
    mac: node.virtual_mac,
    vlan: node.vlan_id,
    status: node.status === "offline" ? "offline" : "online",
    heartbeat: `t+${node.last_heartbeat_monotonic.toFixed(3)}s`,
    duration: `desde t+${node.connected_monotonic.toFixed(3)}s`,
    sessionId: node.session_id,
    connectedMonotonic: node.connected_monotonic,
    lastHeartbeatMonotonic: node.last_heartbeat_monotonic,
    clientType: node.client_type ?? "unknown",
  };
}

export function adaptServerOverview(
  current: NetworkSnapshot,
  data: {
    snapshot: ServerSnapshotDto;
    metrics: ServerMetricsDto;
    macTable?: MacTableDto;
    vlans?: VlansDto;
    faults?: FaultsDto;
    pausedLinks?: PausedLinksDto;
    conditions?: NetworkConditionsDto;
    telemetry?: TelemetryResponseDto;
    transmissions?: ServerTransmissionsDto;
    transfersReported?: ServerTransfersDto;
  },
): NetworkSnapshot {
  const { snapshot, metrics } = data;
  const macTable = data.macTable ?? { entries: snapshot.mac_table };
  const vlans = data.vlans ?? { vlans: snapshot.vlans };
  const faults = data.faults ?? { rules: [] };
  const pausedLinks = data.pausedLinks ?? { links: [] };
  const conditions = data.conditions ?? {
    conditions: metrics.conditions.flatMap((item) => {
      const parsed = NetworkConditionSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  };
  const now = new Date().toLocaleTimeString("en-GB");
  const observedAtMs = Date.now();
  const previous = current.metrics.history.at(-1);
  const elapsedSeconds = previous?.observedAtMs
    ? (observedAtMs - previous.observedAtMs) / 1000
    : 0;
  const framesPerSecond =
    previous && elapsedSeconds > 0
      ? Math.max(0, snapshot.metrics.frames_received - current.metrics.frames) /
        elapsedSeconds
      : null;
  const firstCondition = conditions.conditions[0];
  const telemetry = data.telemetry;
  const reportedTransmissions = data.transmissions?.transmissions ?? [];
  const reportedTransfers = data.transfersReported?.transfers ?? [];
  const countEvents = (category: string) =>
    snapshot.events.filter((event) => event.category === category).length;
  return {
    ...current,
    agents: snapshot.nodes.map(mapNode),
    vlans: vlans.vlans.map((vlan, index) => ({
      id: vlan.vlan_id,
      name: `VLAN ${vlan.vlan_id}`,
      tone: (["cyan", "violet", "amber"] as const)[index % 3] ?? "cyan",
    })),
    macTable: macTable.entries.map((entry) => ({
      mac: entry.mac,
      agent: entry.node_id,
      vlan: entry.vlan_id,
      lastSeen: entry.last_seen_utc,
      age: `t+${entry.last_seen_monotonic.toFixed(3)}s`,
      status: "Learned",
      sessionId: entry.session_id,
      portId: entry.port_id,
      lastSeenMonotonic: entry.last_seen_monotonic,
    })),
    events: serverEvents(snapshot.events),
    serverEvents: serverEvents(snapshot.events),
    faultRules: faults.rules.map((rule) => ({
      id: rule.rule_id,
      type: rule.type,
      status: rule.status,
      source: rule.source_node_id,
      destination: rule.destination_node_id,
      frameType: rule.frame_type,
    })),
    pausedLinks: pausedLinks.links.map(([source, destination]) => ({
      source,
      destination,
    })),
    networkConditions: conditions.conditions.map((condition) => ({
      id: condition.condition_id,
      source: condition.source_node_id,
      destination: condition.destination_node_id,
      latencyMs: condition.latency_ms,
      jitterMs: condition.jitter_ms,
      packetLossPercent: condition.packet_loss,
      bitErrorRate: condition.bit_error_rate,
      active: condition.active,
    })),
    serverMetricDetails: {
      filteredFrames: snapshot.metrics.filtered_frames,
      floodCopies: snapshot.metrics.flood_copies,
      vlanDrops: snapshot.metrics.vlan_drops,
      schedulerCapacity: metrics.scheduler.capacity,
      schedulerOverflow: metrics.scheduler.overflow,
      schedulerActive: metrics.scheduler.active ?? null,
      rejectedFrames: countEvents("FRAME_REJECTED"),
      ackDrops: countEvents("FAULT_ACK_DROPPED"),
      corruptedCopies: countEvents("FAULT_FRAME_CORRUPTED"),
      packetLossDrops: countEvents("PACKET_LOSS_DROP"),
    },
    distributedTelemetry:
      telemetry?.reports.map((report) => ({
        nodeId: report.node_id,
        virtualMac: report.virtual_mac,
        vlan: report.vlan_id,
        sessionId: report.session_id,
        processInstanceId: report.process_instance_id,
        reportSequence: report.report_sequence,
        measurementTimestamp: report.measurement_timestamp,
        receivedAt: report.received_at,
        ageSeconds: report.age_seconds,
        status: report.status,
        metrics: report.metrics,
      })) ?? [],
    distributedTransmissions: reportedTransmissions.map((item) => ({
      id: item.transmission_id,
      reportingNodeId: item.reporting_node_id,
      reportingSessionId: item.reporting_session_id,
      telemetryStatus: item.telemetry_status,
      originSessionId: item.origin_session_id,
      sourceMac: item.source_mac,
      destinationMac: item.destination_mac,
      vlan: item.vlan_id,
      sequence: item.sequence_number,
      frameType: item.frame_type,
      state: item.state,
      attempts: item.attempt_count,
      retransmissions: item.retry_count,
      rttMs: item.rtt_ms,
      durationMs: item.delivery_duration_ms,
      failureReason: item.failure_reason,
    })),
    distributedTransfers: reportedTransfers.map((item) => ({
      id: item.transfer_id,
      reportingNodeId: item.reporting_node_id,
      reportingSessionId: item.reporting_session_id,
      telemetryStatus: item.telemetry_status,
      direction: item.direction,
      source: item.source_node ?? item.source_mac,
      destination: item.destination_node ?? item.destination_mac,
      vlan: item.vlan_id,
      status: item.status,
      totalBytes: item.total_bytes,
      confirmedBytes: item.confirmed_bytes,
      totalChunks: item.total_chunks,
      completedChunks: item.completed_chunks,
      retransmissions: item.retransmissions,
      durationMs: item.duration_ms,
      goodput: item.goodput_bytes_per_second,
      nfpRate: item.nfp_bytes_per_second,
      integrityVerified: item.integrity_verified,
    })),
    agentReportedMetrics: Object.fromEntries(
      Object.entries(telemetry?.agent_reported_metrics ?? {}).filter(
        (entry): entry is [string, number | null] =>
          typeof entry[1] === "number" || entry[1] === null,
      ),
    ),
    serverPersistence: persistenceHealth(metrics.persistence),
    metrics: {
      ...current.metrics,
      connectedAgents: snapshot.nodes.filter(
        (node) => node.status !== "offline",
      ).length,
      onlineNodes: snapshot.nodes.filter((node) => node.status === "online")
        .length,
      vlanMembers: snapshot.vlans.reduce(
        (sum, vlan) => sum + vlan.members.length,
        0,
      ),
      learnedMacs: snapshot.mac_table.length,
      frames: snapshot.metrics.frames_received,
      forwarded: snapshot.metrics.frames_forwarded,
      flooded: snapshot.metrics.flooded_frames,
      faultDrops: snapshot.metrics.dropped_frames,
      schedulerQueueDepth: metrics.scheduler.pending,
      crcErrors: snapshot.metrics.crc_errors,
      dropped: snapshot.metrics.dropped_frames,
      history: [
        ...current.metrics.history,
        {
          time: now,
          observedAtMs,
          rtt: null,
          throughput: null,
          fps: framesPerSecond,
          retransmissions: null,
          crc: snapshot.metrics.crc_errors,
          loss: snapshot.metrics.dropped_frames,
          duration: null,
        },
      ].slice(-32),
    },
    conditions: {
      latency: firstCondition?.latency_ms ?? 0,
      jitter: firstCondition?.jitter_ms ?? 0,
      packetLoss: firstCondition?.packet_loss ?? 0,
      bitErrorRate: firstCondition?.bit_error_rate ?? 0,
    },
    connectivity: {
      ...current.connectivity,
      serverApi: "connected",
      serverError: null,
    },
    version: String(snapshot.protocol_version),
    updatedAt: now,
  };
}

function mapTransfer(
  transfer: AgentSnapshotDto["transfers"][number],
): FileTransfer {
  const status =
    transfer.status === "COMPLETED"
      ? "Completed"
      : transfer.status === "FAILED" || transfer.status === "CANCELLED"
        ? "Failed"
        : "Transferring";
  return {
    id: transfer.transfer_id,
    name: transfer.filename,
    source: transfer.source_node ?? transfer.source_mac,
    destination: transfer.destination_node ?? transfer.destination_mac,
    size: `${transfer.total_bytes.toLocaleString("es-EC")} B`,
    progress: transfer.progress_percentage,
    duration:
      transfer.duration_ms === null
        ? "No disponible"
        : `${transfer.duration_ms.toFixed(1)} ms`,
    throughput:
      transfer.goodput_bytes_per_second === null
        ? "No disponible"
        : `${transfer.goodput_bytes_per_second.toFixed(1)} B/s`,
    frames: transfer.completed_chunks,
    chunks: transfer.total_chunks,
    acknowledged: transfer.completed_chunks,
    retransmissions: transfer.retransmissions ?? 0,
    crcErrors: 0,
    status,
    received: transfer.direction === "incoming",
    direction: transfer.direction,
    rawStatus: transfer.status,
    totalBytes: transfer.total_bytes,
    confirmedBytes: transfer.confirmed_bytes,
    totalChunks: transfer.total_chunks,
    completedChunks: transfer.completed_chunks,
    failureReason: transfer.failure_reason,
    downloadAvailable: transfer.download_available,
    goodputBytesPerSecond: transfer.goodput_bytes_per_second,
    nfpBytesPerSecond: transfer.nfp_bytes_per_second,
  };
}

function mapAgentFrame(frame: AgentFrameDto, index: number) {
  return {
    id: `${frame.direction}-${frame.sequence_number}-${frame.frame_type}-${index}`,
    timestamp: `t+${frame.monotonic_time.toFixed(3)}s`,
    monotonicTime: frame.monotonic_time,
    direction: frame.direction,
    frameType: frame.frame_type,
    sourceMac: frame.source_mac,
    destinationMac: frame.destination_mac,
    vlan: frame.vlan_id,
    sequence: frame.sequence_number,
    payloadLength: frame.payload_length,
    crc32: frame.crc32,
    status: frame.status,
    hexadecimal: frame.hexadecimal,
    originSessionId: frame.origin_session_id,
    acknowledgedFrameType: frame.acknowledged_frame_type,
  } as const;
}

function metricDetails(metrics: AgentMetricsDto) {
  return {
    totalAttempts: metrics.total_attempts,
    successfulTransportSends: metrics.successful_transport_sends,
    timeouts: metrics.timeouts,
    acksSent: metrics.acks_sent,
    acksReceived: metrics.acks_received,
    validAcks: metrics.valid_acks,
    rejectedAcks: metrics.rejected_acks,
    duplicateFrames: metrics.duplicate_frames,
    deliveredTransmissions: metrics.delivered_transmissions,
    failedTransmissions: metrics.failed_transmissions,
    payloadBytesTransmitted: metrics.payload_bytes_transmitted,
    payloadBytesReceived: metrics.payload_bytes_received,
    nfpBytesTransmitted: metrics.nfp_bytes_transmitted,
    nfpBytesReceived: metrics.nfp_bytes_received,
    lastRttMs: metrics.last_rtt_ms,
    averageDeliveryDurationMs: metrics.average_delivery_duration_ms,
  };
}

function persistenceHealth(
  value: import("@/lib/api/types").PersistenceHealthDto | undefined,
) {
  return value
    ? {
        enabled: value.enabled,
        available: value.available,
        queueDepth: value.queue_depth,
        queueCapacity: value.queue_capacity,
        recordsWritten: value.records_written,
        recordsDropped: value.records_dropped,
        writeErrors: value.write_errors,
        lastSuccessfulWrite: value.last_successful_write,
      }
    : null;
}

export function adaptAgentOverview(
  current: NetworkSnapshot,
  snapshot: AgentSnapshotDto,
  extras?: {
    frames?: AgentFrameDto[];
    metrics?: AgentMetricsDto;
    nodes?: AgentSnapshotDto["known_nodes"];
    transfers?: AgentSnapshotDto["transfers"];
    persistence?: import("@/lib/api/types").PersistenceHealthDto;
  },
): NetworkSnapshot {
  const metrics = extras?.metrics ?? snapshot.metrics;
  const nodes = extras?.nodes ?? snapshot.known_nodes;
  const transfers = extras?.transfers ?? snapshot.transfers;
  const rawConnection =
    snapshot.connection_state === "online"
      ? "connected"
      : snapshot.connection_state;
  const connection =
    rawConnection === "registering" ? "connecting" : rawConnection;
  return {
    ...current,
    connection,
    agentIdentity: {
      nodeId: snapshot.identity.node_id,
      hostname: snapshot.identity.hostname,
      virtualMac: snapshot.identity.virtual_mac,
      serverUrl: snapshot.server_url,
      vlanId: snapshot.vlan_id,
      peers: (nodes.length ? nodes : current.agents).filter((node) =>
        "node_id" in node
          ? node.node_id !== snapshot.identity.node_id
          : node.id !== snapshot.identity.node_id,
      ).length,
      lastError: snapshot.last_error,
    },
    session: snapshot.session_id ?? "No disponible",
    transfers: transfers.map(mapTransfer),
    agentPeers: nodes
      .filter((node) => node.node_id !== snapshot.identity.node_id)
      .map((node) => ({
        nodeId: node.node_id,
        mac: node.virtual_mac,
        vlan: node.vlan_id,
        status: node.status === "offline" ? "offline" : "online",
        sessionId: node.session_id,
      })),
    agentMessages: [
      ...snapshot.transmissions
        .filter((item) => item.frame_type === "DATA")
        .map((item) => ({
          id: item.transmission_id,
          direction: "outgoing" as const,
          content: item.payload_text,
          sourceMac: item.source_mac,
          destinationMac: item.destination_mac,
          sequence: item.sequence_number,
          vlan: item.vlan_id,
          state: item.state,
          attempts: item.attempt_count,
          retransmissions: item.retry_count,
          rttMs: item.rtt_ms,
          deliveryDurationMs: item.delivery_duration_ms,
          failureReason: item.completion_reason,
          monotonicTime: item.created_monotonic,
        })),
      ...snapshot.received_messages.map((item) => ({
        id: `${item.source_session_id ?? "unknown"}-${item.sequence_number}-${item.source_mac}`,
        direction: "incoming" as const,
        content: item.payload_text,
        sourceMac: item.source_mac,
        destinationMac: item.destination_mac,
        sequence: item.sequence_number,
        vlan: item.vlan_id,
        state: "DELIVERED",
        attempts: 1,
        retransmissions: 0,
        rttMs: null,
        deliveryDurationMs: null,
        failureReason: null,
        monotonicTime: item.monotonic_time,
      })),
    ].sort((a, b) => a.monotonicTime - b.monotonicTime),
    agentFrames: (extras?.frames ?? []).map(mapAgentFrame).reverse(),
    agentMetricDetails: metricDetails(metrics),
    agentPersistence: persistenceHealth(extras?.persistence),
    agentEvents: agentEvents(snapshot.events),
    metrics: {
      ...current.metrics,
      rtt: metrics.average_rtt_ms,
      agentTransmissions: metrics.original_transmissions,
      agentNfpBytes: metrics.nfp_bytes_transmitted + metrics.nfp_bytes_received,
      retransmissions: metrics.retransmissions,
      crcErrors: metrics.crc_errors,
      activeTransfers: transfers.filter(
        (transfer) =>
          !["COMPLETED", "FAILED", "CANCELLED"].includes(transfer.status),
      ).length,
      history: [
        ...current.metrics.history,
        {
          time: new Date().toLocaleTimeString("en-GB"),
          observedAtMs: Date.now(),
          rtt: metrics.average_rtt_ms,
          throughput: null,
          fps: null,
          retransmissions: metrics.retransmissions,
          crc: metrics.crc_errors,
          loss: null,
          duration: metrics.average_delivery_duration_ms,
        },
      ].slice(-32),
    },
    connectivity: {
      ...current.connectivity,
      agentApi: "connected",
      agentError: null,
    },
    updatedAt: new Date().toLocaleTimeString("en-GB"),
  };
}

export function createApiService(config: ApiConfig): NetworkService {
  let snapshot = initialSnapshot(config);
  let serverPending: Promise<void> | null = null;
  let agentPending: Promise<void> | null = null;
  let poller: ReturnType<typeof setInterval> | null = null;
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  const listeners = new Set<() => void>();
  const serverApi = createServerApi(
    createApiClient(config.serverRestUrl, config.requestTimeoutMs),
  );
  const agentApi = createAgentApi(
    createApiClient(config.agentRestUrl, config.requestTimeoutMs),
  );
  const publish = () => listeners.forEach((listener) => listener());

  const refreshServer = () => {
    if (serverPending) return serverPending;
    serverPending = serverApi
      .overview()
      .then(
        ({
          snapshot: value,
          metrics,
          macTable,
          vlans,
          faults,
          pausedLinks,
          conditions,
          telemetry,
          transmissions,
          transfers,
        }) => {
          snapshot = adaptServerOverview(snapshot, {
            snapshot: value,
            metrics,
            macTable,
            vlans,
            faults,
            pausedLinks,
            conditions,
            telemetry,
            transmissions,
            transfersReported: transfers,
          });
        },
      )
      .catch((error: unknown) => {
        snapshot = {
          ...snapshot,
          connectivity: {
            ...snapshot.connectivity,
            serverApi: "error",
            serverError:
              error instanceof Error ? error.message : "Servidor no disponible.",
          },
        };
      })
      .finally(() => {
        serverPending = null;
        publish();
      });
    return serverPending;
  };

  const refreshAgent = () => {
    if (agentPending) return agentPending;
    agentPending = agentApi
      .overview()
      .then(({ snapshot: value, frames, metrics, nodes, transfers }) => {
        snapshot = adaptAgentOverview(snapshot, value, {
          frames: frames.frames,
          metrics: metrics.metrics,
          nodes: nodes.nodes,
          transfers: transfers.transfers,
          ...(metrics.persistence === undefined
            ? {}
            : { persistence: metrics.persistence }),
        });
      })
      .catch((error: unknown) => {
        snapshot = {
          ...snapshot,
          connection: "disconnected",
          connectivity: {
            ...snapshot.connectivity,
            agentApi: "error",
            agentError:
              error instanceof Error ? error.message : "Agente no disponible.",
          },
        };
      })
      .finally(() => {
        agentPending = null;
        publish();
      });
    return agentPending;
  };

  const connectEvents = () => {
    if (typeof WebSocket === "undefined" || listeners.size === 0) return;
    snapshot = {
      ...snapshot,
      connectivity: {
        ...snapshot.connectivity,
        agentEvents: reconnectAttempt ? "reconnecting" : "connecting",
      },
    };
    publish();
    socket = new WebSocket(config.agentEventsUrl);
    socket.onopen = () => {
      reconnectAttempt = 0;
      snapshot = {
        ...snapshot,
        connectivity: { ...snapshot.connectivity, agentEvents: "connected" },
      };
      publish();
      void refreshAgent();
    };
    socket.onmessage = (message) => {
      try {
        AgentEventSchema.parse(JSON.parse(String(message.data)));
        void refreshAgent();
      } catch {
        snapshot = {
          ...snapshot,
          connectivity: { ...snapshot.connectivity, agentEvents: "error" },
        };
        publish();
      }
    };
    socket.onerror = () => {
      snapshot = {
        ...snapshot,
        connectivity: { ...snapshot.connectivity, agentEvents: "error" },
      };
      publish();
    };
    socket.onclose = () => {
      socket = null;
      if (listeners.size === 0) return;
      snapshot = {
        ...snapshot,
        connectivity: { ...snapshot.connectivity, agentEvents: "reconnecting" },
      };
      publish();
      reconnectTimer = setTimeout(
        connectEvents,
        Math.min(500 * 2 ** reconnectAttempt++, 5000),
      );
    };
  };

  const start = () => {
    void refreshServer();
    void refreshAgent();
    connectEvents();
    poller = setInterval(() => {
      void refreshServer();
      void refreshAgent();
    }, config.pollingIntervalMs);
  };
  const stop = () => {
    if (poller) clearInterval(poller);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    poller = null;
    reconnectTimer = null;
    socket?.close();
    socket = null;
  };

  return {
    isMock: false,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    async refresh() {
      await Promise.allSettled([refreshServer(), refreshAgent()]);
    },
    async dispatch(_command: NetworkCommand) {
      return {
        success: false,
        message: "Este control corresponde a los módulos de administración o agente.",
      };
    },
  };
}
