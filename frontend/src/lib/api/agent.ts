import type { ApiClient } from "./client";
import {
  AgentFramesResponseSchema,
  AgentHealthSchema,
  AgentMetricsResponseSchema,
  AgentNodesResponseSchema,
  AgentSnapshotSchema,
  AgentStatusSchema,
  ConnectResponseSchema,
  DisconnectResponseSchema,
  MessageResponseSchema,
  HistoryPageSchema,
  TransferSchema,
  TransferHistoryResponseSchema,
  TransmissionSchema,
  UploadResponseSchema,
} from "./types";

export function createAgentApi(client: ApiClient) {
  return {
    async overview(signal?: AbortSignal) {
      const [health, status, snapshot, frames, metrics, nodes, transfers] =
        await Promise.all([
          client.get("/api/v1/health", AgentHealthSchema, signal),
          client.get("/api/v1/status", AgentStatusSchema, signal),
          client.get("/api/v1/snapshot", AgentSnapshotSchema, signal),
          client.get("/api/v1/frames", AgentFramesResponseSchema, signal),
          client.get("/api/v1/metrics", AgentMetricsResponseSchema, signal),
          client.get("/api/v1/nodes", AgentNodesResponseSchema, signal),
          client.get(
            "/api/v1/transfers",
            TransferHistoryResponseSchema,
            signal,
          ),
        ]);
      return { health, status, snapshot, frames, metrics, nodes, transfers };
    },
    connect: (serverUrl: string) =>
      client.post("/api/v1/connect", ConnectResponseSchema, {
        server_url: serverUrl,
      }),
    disconnect: () =>
      client.post("/api/v1/disconnect", DisconnectResponseSchema, {}),
    sendMessage: (destinationMac: string, content: string) =>
      client.post("/api/v1/messages", MessageResponseSchema, {
        destination_mac: destinationMac,
        content,
      }),
    transmission: (id: string) =>
      client.get(
        `/api/v1/transmissions/${encodeURIComponent(id)}`,
        TransmissionSchema,
      ),
    upload: (file: File, destinationMac: string) => {
      const body = new FormData();
      body.append("file", file, file.name);
      body.append("destination_mac", destinationMac);
      return client.postForm("/api/v1/transfers", UploadResponseSchema, body);
    },
    transfer: (id: string) =>
      client.get(`/api/v1/transfers/${encodeURIComponent(id)}`, TransferSchema),
    download: (id: string) =>
      client.download(`/api/v1/transfers/${encodeURIComponent(id)}/download`),
    history: (
      category: "transmissions" | "transfers",
      query: URLSearchParams,
      signal?: AbortSignal,
    ) =>
      client.get(
        `/api/v1/history/${category}?${query.toString()}`,
        HistoryPageSchema,
        signal,
      ),
  };
}
