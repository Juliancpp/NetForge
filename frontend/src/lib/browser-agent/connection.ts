import type {
  BrowserAgentConfig,
  BrowserWebSocketFactory,
  BrowserWebSocketLike,
  ResolvedBrowserAgentConfig,
  TimerScheduler,
} from "./types";

export const WEB_SOCKET_CONNECTING = 0;
export const WEB_SOCKET_OPEN = 1;
export const WEB_SOCKET_CLOSING = 2;
export const WEB_SOCKET_CLOSED = 3;

export function validateWebSocketUrl(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:")
    throw new TypeError("Server NFP URL must use ws:// or wss://");
  if (!parsed.hostname) throw new TypeError("Server NFP URL requires a host");
  return parsed.toString();
}

export function validateServerRestUrl(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new TypeError("Server REST URL must use http:// or https://");
  if (!parsed.hostname) throw new TypeError("Server REST URL requires a host");
  return parsed.toString().replace(/\/$/, "");
}

export function deriveServerRestUrl(webSocketUrl: string): string {
  const parsed = new URL(validateWebSocketUrl(webSocketUrl));
  parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
  if (parsed.pathname.endsWith("/ws"))
    parsed.pathname = parsed.pathname.slice(0, -3) || "/";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

export const browserScheduler: TimerScheduler = {
  now: () => performance.now(),
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export const nativeWebSocketFactory: BrowserWebSocketFactory = (url) => {
  if (typeof WebSocket === "undefined")
    throw new Error("WebSocket is unavailable outside a browser runtime");
  return new WebSocket(url) as BrowserWebSocketLike;
};

export function resolveBrowserAgentConfig(
  config: BrowserAgentConfig = {},
): ResolvedBrowserAgentConfig {
  const serverWebSocketUrl = config.serverWebSocketUrl
    ? validateWebSocketUrl(config.serverWebSocketUrl)
    : null;
  const serverRestUrl = config.serverRestUrl
    ? validateServerRestUrl(config.serverRestUrl)
    : serverWebSocketUrl
      ? deriveServerRestUrl(serverWebSocketUrl)
      : null;
  const fetchImplementation = config.fetch ?? globalThis.fetch;
  if (typeof fetchImplementation !== "function")
    throw new Error(
      "fetch is unavailable; inject a browser-compatible implementation",
    );
  const resolved: ResolvedBrowserAgentConfig = {
    serverWebSocketUrl,
    serverRestUrl,
    admissionTicket: config.admissionTicket ?? null,
    admissionTicketExpiresInMs: config.admissionTicketExpiresInMs ?? null,
    requestAdmissionTicket: config.requestAdmissionTicket ?? null,
    registrationTimeoutMs: config.registrationTimeoutMs ?? 5_000,
    ackTimeoutMs: config.ackTimeoutMs ?? 1_000,
    maxRetransmissions: config.maxRetransmissions ?? 3,
    reconnectInitialDelayMs: config.reconnectInitialDelayMs ?? 1_000,
    reconnectMaxDelayMs: config.reconnectMaxDelayMs ?? 15_000,
    discoveryIntervalMs: config.discoveryIntervalMs ?? 1_000,
    discoveryTimeoutMs: config.discoveryTimeoutMs ?? 5_000,
    telemetryIntervalMs: config.telemetryIntervalMs ?? 1_000,
    telemetryTransmissionLimit: config.telemetryTransmissionLimit ?? 64,
    maximumMessagePayload: config.maximumMessagePayload ?? 1_500,
    eventHistoryLimit: config.eventHistoryLimit ?? 500,
    transmissionHistoryLimit: config.transmissionHistoryLimit ?? 128,
    receivedMessageLimit: config.receivedMessageLimit ?? 128,
    deduplicationLimit: config.deduplicationLimit ?? 1_024,
    timingSampleLimit: config.timingSampleLimit ?? 300,
    maxBufferedAmount: config.maxBufferedAmount ?? 1024 * 1024,
    webSocketFactory: config.webSocketFactory ?? nativeWebSocketFactory,
    // Native browser fetch performs a Web IDL brand check. Keeping the
    // unbound function here and later invoking it as `config.fetch(...)`
    // changes its receiver to the configuration object and fails with
    // "Illegal invocation" before any HTTP request is made.
    fetch: fetchImplementation.bind(globalThis),
    scheduler: config.scheduler ?? browserScheduler,
  };
  validateResolvedConfig(resolved);
  return resolved;
}

function validateResolvedConfig(config: ResolvedBrowserAgentConfig): void {
  const positiveIntervals = [
    config.registrationTimeoutMs,
    config.ackTimeoutMs,
    config.reconnectInitialDelayMs,
    config.reconnectMaxDelayMs,
    config.discoveryIntervalMs,
    config.discoveryTimeoutMs,
    config.telemetryIntervalMs,
  ];
  if (positiveIntervals.some((value) => !Number.isFinite(value) || value <= 0))
    throw new RangeError("Browser Agent intervals must be positive");
  const positiveLimits = [
    config.eventHistoryLimit,
    config.transmissionHistoryLimit,
    config.receivedMessageLimit,
    config.deduplicationLimit,
    config.timingSampleLimit,
    config.maxBufferedAmount,
  ];
  if (
    positiveLimits.some((value) => !Number.isSafeInteger(value) || value <= 0)
  )
    throw new RangeError("Browser Agent limits must be positive safe integers");
  if (config.reconnectMaxDelayMs < config.reconnectInitialDelayMs)
    throw new RangeError(
      "reconnectMaxDelayMs must not be lower than reconnectInitialDelayMs",
    );
  if (
    !Number.isInteger(config.maxRetransmissions) ||
    config.maxRetransmissions < 0
  )
    throw new RangeError("maxRetransmissions must be a non-negative integer");
  if (
    !Number.isInteger(config.maximumMessagePayload) ||
    config.maximumMessagePayload < 1 ||
    config.maximumMessagePayload > 1_500
  )
    throw new RangeError("maximumMessagePayload must be between 1 and 1500");
  if (
    !Number.isInteger(config.telemetryTransmissionLimit) ||
    config.telemetryTransmissionLimit < 1 ||
    config.telemetryTransmissionLimit > 64
  )
    throw new RangeError("telemetryTransmissionLimit must be between 1 and 64");
  if (
    config.admissionTicket !== null &&
    (config.admissionTicket.length < 32 || config.admissionTicket.length > 256)
  )
    throw new RangeError("admissionTicket must contain 32-256 characters");
  if (
    config.admissionTicketExpiresInMs !== null &&
    (!Number.isFinite(config.admissionTicketExpiresInMs) ||
      config.admissionTicketExpiresInMs <= 0)
  )
    throw new RangeError("admissionTicketExpiresInMs must be positive");
  if (typeof config.fetch !== "function")
    throw new Error(
      "fetch is unavailable; inject a browser-compatible implementation",
    );
}

export function detachWebSocket(socket: BrowserWebSocketLike): void {
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
}
