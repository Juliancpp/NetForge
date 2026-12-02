export interface ApiConfig {
  serverRestUrl: string;
  serverNfpUrl: string;
  agentRestUrl: string;
  agentEventsUrl: string;
  requestTimeoutMs: number;
  pollingIntervalMs: number;
}

export interface ClassroomEndpoints {
  serverRestUrl: string;
  serverNfpUrl: string;
  joinUrl: string;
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

export function getClassroomEndpoints(
  useBrowserOrigin = typeof window !== "undefined",
): ClassroomEndpoints {
  const browserOrigin =
    useBrowserOrigin && typeof window !== "undefined"
      ? new URL(window.location.href)
      : null;
  const host = browserOrigin?.hostname ?? "localhost";
  const secure = browserOrigin?.protocol === "https:";
  const serverRestUrl =
    import.meta.env["VITE_NETFORGE_SERVER_REST_URL"] ??
    `${secure ? "https" : "http"}://${host}:8000`;
  return {
    serverRestUrl,
    serverNfpUrl:
      import.meta.env["VITE_NETFORGE_SERVER_NFP_URL"] ??
      `${secure ? "wss" : "ws"}://${host}:8000/ws`,
    joinUrl:
      import.meta.env["VITE_NETFORGE_CLASSROOM_JOIN_URL"] ??
      (browserOrigin ? `${browserOrigin.origin}/join` : "/join"),
  };
}
