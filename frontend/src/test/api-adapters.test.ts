import { describe, expect, it } from "vitest";
import {
  AgentSnapshotSchema,
  HistoryPageSchema,
  ServerMetricsResponseSchema,
  ServerSnapshotSchema,
  ServerTransfersResponseSchema,
  ServerTransmissionsResponseSchema,
  TelemetryResponseSchema,
} from "@/lib/api/types";
import { createMockSnapshot } from "@/services/mock/fixtures";
import {
  adaptAgentOverview,
  adaptServerOverview,
} from "@/services/api/adapter";

const node = {
  session_id: "818ba172-886a-4ed2-b92a-e6f59918d98a",
  node_id: "f09-agent-a",
  virtual_mac: "06:A4:BD:DA:10:7F",
  vlan_id: 10,
  remote_ip: "127.0.0.1",
  status: "online" as const,
  connected_monotonic: 10,
  last_heartbeat_monotonic: 12,
};

const switchingMetrics = {
  frames_received: 3,
  frames_forwarded: 2,
  flooded_frames: 1,
  flood_copies: 1,
  filtered_frames: 0,
  dropped_frames: 0,
  vlan_drops: 0,
  crc_errors: 0,
};

describe("real backend adapters", () => {
  it("test_server_api_adapter_consumes_real_snapshot", () => {
    const server = ServerSnapshotSchema.parse({
      nodes: [node],
      mac_table: [],
      vlans: [{ vlan_id: 10, members: [node] }],
      metrics: switchingMetrics,
      events: [
        {
          sequence: 1,
          category: "NODE_ONLINE",
          message: "node registered",
          monotonic_time: 10,
          session_id: node.session_id,
          node_id: node.node_id,
          details: {},
        },
      ],
      protocol_version: 1,
    });
    const metrics = ServerMetricsResponseSchema.parse({
      metrics: switchingMetrics,
      scheduler: { pending: 0, capacity: 1024, overflow: 0 },
      conditions: [],
      faults: [],
      measurement_unit: "logical frames/copies; monotonic scheduler",
    });
    const result = adaptServerOverview(createMockSnapshot(), {
      snapshot: server,
      metrics,
    });
    expect(result.agents).toEqual([
      expect.objectContaining({
        id: "f09-agent-a",
        mac: node.virtual_mac,
        vlan: 10,
      }),
    ]);
    expect(result.metrics).toEqual(
      expect.objectContaining({
        connectedAgents: 1,
        onlineNodes: 1,
        frames: 3,
        forwarded: 2,
        flooded: 1,
      }),
    );
    expect(result.connectivity.serverApi).toBe("connected");
    expect(result.serverEvents[0]?.category).toBe("NODE_ONLINE");
  });

  it("test_agent_api_adapter_consumes_real_snapshot", () => {
    const agent = AgentSnapshotSchema.parse({
      identity: {
        node_id: "f09-agent-a",
        hostname: "fedora",
        virtual_mac: node.virtual_mac,
      },
      session_id: node.session_id,
      vlan_id: 10,
      connection_state: "online",
      server_url: "ws://127.0.0.1:8000/ws",
      known_nodes: [],
      frames_sent: 1,
      frames_received: 0,
      crc_errors: 0,
      received_messages: [],
      rtt_ms: null,
      throughput_mbps: null,
      last_error: null,
      updated_monotonic: 12,
      transfers: [],
      metrics: {
        original_transmissions: 1,
        total_attempts: 1,
        successful_transport_sends: 1,
        retransmissions: 0,
        acks_sent: 0,
        acks_received: 0,
        valid_acks: 0,
        rejected_acks: 0,
        timeouts: 0,
        duplicate_frames: 0,
        crc_errors: 0,
        filtered_frames: 0,
        delivered_transmissions: 0,
        failed_transmissions: 0,
        received_application_messages: 0,
        payload_bytes_transmitted: 14,
        payload_bytes_received: 0,
        nfp_bytes_transmitted: 42,
        nfp_bytes_received: 0,
        last_rtt_ms: null,
        average_rtt_ms: null,
        minimum_rtt_ms: null,
        maximum_rtt_ms: null,
        rtt_sample_count: 0,
        last_delivery_duration_ms: null,
        average_delivery_duration_ms: null,
        measurement_unit: "bytes and milliseconds",
      },
      events: [
        {
          sequence: 1,
          category: "CONNECTION_ESTABLISHED",
          message: "WebSocket registered",
          monotonic_time: 12,
          details: { session_id: node.session_id },
        },
      ],
    });
    const base = createMockSnapshot();
    base.agents = [{ ...base.agents[0]!, id: "f09-agent-b" }];
    const result = adaptAgentOverview(base, agent);
    expect(result.connection).toBe("connected");
    expect(result.agentIdentity).toEqual(
      expect.objectContaining({ nodeId: "f09-agent-a", vlanId: 10, peers: 1 }),
    );
    expect(result.metrics.rtt).toBeNull();
    expect(result.metrics.agentTransmissions).toBe(1);
    expect(result.agentEvents[0]?.category).toBe("CONNECTION_ESTABLISHED");
    expect(result.agentPeers).toEqual([]);

    // Regression: snapshot.known_nodes is only a cache. The overview must use
    // the independently fetched GET /api/v1/nodes response when it is present.
    const peer = {
      ...node,
      session_id: "7aa99de8-7a31-44b0-a7b6-3acf1646928e",
      node_id: "f09-agent-b",
      virtual_mac: "02:00:00:00:00:02",
    };
    const discovered = adaptAgentOverview(base, agent, {
      nodes: [node, peer],
    });
    expect(discovered.agentPeers).toEqual([
      expect.objectContaining({
        nodeId: "f09-agent-b",
        mac: peer.virtual_mac,
        sessionId: peer.session_id,
        vlan: 10,
        status: "online",
      }),
    ]);
  });

  it("validates distributed telemetry and preserves nullable remote metrics", () => {
    const reportedMetrics = {
      original_transmissions: 1,
      total_attempts: 2,
      successful_transport_sends: 2,
      retransmissions: 1,
      timeouts: 1,
      acks_sent: 0,
      acks_received: 1,
      valid_acks: 1,
      rejected_acks: 0,
      duplicate_frames: 0,
      crc_errors: 0,
      delivered_transmissions: 1,
      failed_transmissions: 0,
      received_application_messages: 0,
      payload_bytes_transmitted: 12,
      payload_bytes_received: 0,
      nfp_bytes_transmitted: 80,
      nfp_bytes_received: 28,
      rtt_sample_count: 1,
      last_rtt_ms: 4,
      average_rtt_ms: null,
      minimum_rtt_ms: 4,
      maximum_rtt_ms: 4,
      last_delivery_duration_ms: 5,
      average_delivery_duration_ms: 5,
    };
    const telemetry = TelemetryResponseSchema.parse({
      reports: [
        {
          node_id: node.node_id,
          virtual_mac: node.virtual_mac,
          vlan_id: 10,
          session_id: node.session_id,
          process_instance_id: "process-a",
          report_sequence: 7,
          measurement_timestamp: "2026-11-28T12:00:00Z",
          received_at: "2026-11-28T12:00:01Z",
          age_seconds: 1,
          status: "AVAILABLE",
          schema_version: 1,
          metrics: reportedMetrics,
          transmissions: [],
          transfers: [],
        },
      ],
      population: {
        registered_sessions: 1,
        online_agents: 1,
        available_reports: 1,
        stale_reports: 0,
        offline_reports: 0,
        not_reported: 0,
      },
      server_observed_metrics: switchingMetrics,
      agent_reported_metrics: { retransmissions: 1, average_rtt_ms: null },
    });
    const transmissions = ServerTransmissionsResponseSchema.parse({
      transmissions: [],
    });
    const transfers = ServerTransfersResponseSchema.parse({ transfers: [] });
    const server = ServerSnapshotSchema.parse({
      nodes: [node],
      mac_table: [],
      vlans: [{ vlan_id: 10, members: [node] }],
      metrics: switchingMetrics,
      events: [],
      protocol_version: 1,
    });
    const metrics = ServerMetricsResponseSchema.parse({
      metrics: switchingMetrics,
      scheduler: { pending: 0, capacity: 1024, overflow: 0 },
      conditions: [],
      faults: [],
      measurement_unit: "logical frames",
      persistence: {
        enabled: true,
        available: true,
        queue_depth: 0,
        queue_capacity: 256,
        records_written: 9,
        records_dropped: 0,
        write_errors: 0,
        last_successful_write: "2026-11-28T12:00:01Z",
      },
    });
    const result = adaptServerOverview(createMockSnapshot(), {
      snapshot: server,
      metrics,
      telemetry,
      transmissions,
      transfersReported: transfers,
    });
    expect(result.distributedTelemetry[0]).toEqual(
      expect.objectContaining({
        nodeId: node.node_id,
        status: "AVAILABLE",
        processInstanceId: "process-a",
      }),
    );
    expect(
      result.distributedTelemetry[0]?.metrics?.["average_rtt_ms"],
    ).toBeNull();
    expect(result.serverPersistence).toEqual(
      expect.objectContaining({
        enabled: true,
        available: true,
        recordsWritten: 9,
      }),
    );
  });

  it("validates bounded persistent history pages without inventing totals", () => {
    const page = HistoryPageSchema.parse({
      items: [
        {
          transfer_id: "2c6461bf-8611-4f42-83fb-9caf40da02a0",
          direction: "incoming",
          status: "COMPLETED",
          total_bytes: 10240,
          confirmed_bytes: 10240,
          total_chunks: 7,
          completed_chunks: 7,
          duration_ms: 100,
          goodput_bytes_per_second: 102400,
          nfp_bytes_per_second: 105000,
          download_eligible: true,
        },
      ],
      limit: 25,
      offset: 0,
      has_more: false,
    });
    expect(page.items).toHaveLength(1);
    expect(page).not.toHaveProperty("total");
  });
});
