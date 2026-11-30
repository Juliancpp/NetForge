import { createAgentApi } from "@/lib/api/agent";
import { createApiClient } from "@/lib/api/client";
import { getApiConfig } from "@/lib/api/config";
import { createServerApi } from "@/lib/api/server";

const config = getApiConfig();
const server = createServerApi(
  createApiClient(config.serverRestUrl, config.requestTimeoutMs),
);
const agent = createAgentApi(
  createApiClient(config.agentRestUrl, config.requestTimeoutMs),
);

export const observabilityApi = {
  serverHistory: (
    category: string,
    query: URLSearchParams,
    signal?: AbortSignal,
  ) => server.history(category, query, signal),
  agentHistory: (
    category: "transmissions" | "transfers",
    query: URLSearchParams,
    signal?: AbortSignal,
  ) => agent.history(category, query, signal),
};
