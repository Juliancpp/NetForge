export interface ApiConfig {
  serverRestUrl: string;
  serverNfpUrl: string;
  agentRestUrl: string;
  agentEventsUrl: string;
  requestTimeoutMs: number;
  pollingIntervalMs: number;
}

function positiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getApiConfig(): ApiConfig {
  return {
    serverRestUrl:
      import.meta.env["VITE_NETFORGE_SERVER_REST_URL"] ??
      "http://127.0.0.1:8000",
    serverNfpUrl:
      import.meta.env["VITE_NETFORGE_SERVER_NFP_URL"] ??
      "ws://127.0.0.1:8000/ws",
    agentRestUrl:
      import.meta.env["VITE_NETFORGE_AGENT_REST_URL"] ??
      "http://127.0.0.1:8001",
    agentEventsUrl:
      import.meta.env["VITE_NETFORGE_AGENT_EVENTS_URL"] ??
      "ws://127.0.0.1:8001/ws/v1/events",
    requestTimeoutMs: positiveInteger(
      import.meta.env["VITE_NETFORGE_REQUEST_TIMEOUT_MS"],
      4000,
    ),
    pollingIntervalMs: positiveInteger(
      import.meta.env["VITE_NETFORGE_POLL_INTERVAL_MS"],
      1000,
    ),
  };
}
