import type { ApiClient } from "./client";
import {
  AdminSessionResponseSchema,
  CancelFaultResponseSchema,
  ClearMacResponseSchema,
  DeleteConditionsResponseSchema,
  FaultRuleSchema,
  FaultsResponseSchema,
  LinkStatusResponseSchema,
  HistoryPageSchema,
  MacTableResponseSchema,
  NetworkConditionSchema,
  NetworkConditionsResponseSchema,
  PausedLinksResponseSchema,
  ServerHealthSchema,
  ServerMetricsResponseSchema,
  ServerSnapshotSchema,
  ServerTransfersResponseSchema,
  ServerTransmissionsResponseSchema,
  TelemetryReportSchema,
  TelemetryResponseSchema,
  VlanAssignmentResponseSchema,
  VlansResponseSchema,
} from "./types";

const adminHeaders = (token: string): HeadersInit => ({
  "X-NetForge-Admin-Token": token,
});

export function createServerApi(client: ApiClient) {
  return {
    verifyAdminSession: (token: string) =>
      client.get(
        "/api/v1/admin/session",
        AdminSessionResponseSchema,
        undefined,
        adminHeaders(token),
      ),
    async overview(signal?: AbortSignal) {
      const [
        health,
        snapshot,
        metrics,
        macTable,
        vlans,
        faults,
        pausedLinks,
        conditions,
        telemetry,
        transmissions,
        transfers,
      ] = await Promise.all([
        client.get("/health", ServerHealthSchema, signal),
        client.get("/snapshot", ServerSnapshotSchema, signal),
        client.get("/api/v1/metrics", ServerMetricsResponseSchema, signal),
        client.get("/api/v1/mac-table", MacTableResponseSchema, signal),
        client.get("/api/v1/vlans", VlansResponseSchema, signal),
        client.get("/api/v1/faults", FaultsResponseSchema, signal),
        client.get("/api/v1/paused-links", PausedLinksResponseSchema, signal),
        client.get(
          "/api/v1/network-conditions",
          NetworkConditionsResponseSchema,
          signal,
        ),
        client.get("/api/v1/telemetry", TelemetryResponseSchema, signal),
        client.get(
          "/api/v1/transmissions",
          ServerTransmissionsResponseSchema,
          signal,
        ),
        client.get("/api/v1/transfers", ServerTransfersResponseSchema, signal),
      ]);
      return {
        health,
        snapshot,
        metrics,
        macTable,
        vlans,
        faults,
        pausedLinks,
        conditions,
        telemetry,
        transmissions,
        transfers,
      };
    },
    telemetry: (nodeId: string, signal?: AbortSignal) =>
      client.get(
        `/api/v1/telemetry/${encodeURIComponent(nodeId)}`,
        TelemetryReportSchema,
        signal,
      ),
    history: (category: string, query: URLSearchParams, signal?: AbortSignal) =>
      client.get(
        `/api/v1/history/${encodeURIComponent(category)}?${query.toString()}`,
        HistoryPageSchema,
        signal,
      ),
    clearMacTable: (token: string) =>
      client.delete(
        "/api/v1/mac-table",
        ClearMacResponseSchema,
        undefined,
        adminHeaders(token),
      ),
    assignVlan: (nodeId: string, vlanId: number, token: string) =>
      client.put(
        `/api/v1/nodes/${encodeURIComponent(nodeId)}/vlan`,
        VlanAssignmentResponseSchema,
        { vlan_id: vlanId },
        adminHeaders(token),
      ),
    createFault: (
      input: {
        fault_type: "drop_frame" | "drop_ack" | "corrupt_frame";
        source_node_id: string | null;
        destination_node_id: string | null;
        frame_type: string | null;
      },
      token: string,
    ) =>
      client.post(
        "/api/v1/faults",
        FaultRuleSchema,
        input,
        adminHeaders(token),
      ),
    cancelFault: (ruleId: string, token: string) =>
      client.delete(
        `/api/v1/faults/${encodeURIComponent(ruleId)}`,
        CancelFaultResponseSchema,
        undefined,
        adminHeaders(token),
      ),
    pauseLink: (
      source: string | null,
      destination: string | null,
      token: string,
    ) =>
      client.post(
        "/api/v1/paused-links",
        LinkStatusResponseSchema,
        { source_node_id: source, destination_node_id: destination },
        adminHeaders(token),
      ),
    restoreLink: (
      source: string | null,
      destination: string | null,
      token: string,
    ) =>
      client.delete(
        "/api/v1/paused-links",
        LinkStatusResponseSchema,
        { source_node_id: source, destination_node_id: destination },
        adminHeaders(token),
      ),
    putCondition: (
      input: {
        condition_id: string;
        source_node_id: string | null;
        destination_node_id: string | null;
        latency_ms: number;
        jitter_ms: number;
        packet_loss: number;
        bit_error_rate: number;
      },
      token: string,
    ) =>
      client.put(
        "/api/v1/network-conditions",
        NetworkConditionSchema,
        input,
        adminHeaders(token),
      ),
    deleteCondition: (conditionId: string, token: string) =>
      client.delete(
        `/api/v1/network-conditions?condition_id=${encodeURIComponent(conditionId)}`,
        DeleteConditionsResponseSchema,
        undefined,
        adminHeaders(token),
      ),
  };
}
