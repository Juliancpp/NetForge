import type { FrameType } from "../nfp";

export enum BrowserAgentConnectionState {
  DISCONNECTED = "DISCONNECTED",
  CONNECTING = "CONNECTING",
  HANDSHAKING = "HANDSHAKING",
  CONNECTED = "CONNECTED",
  RECONNECTING = "RECONNECTING",
}

export type TransmissionState =
  "WAITING_ACK" | "RETRANSMITTING" | "DELIVERED" | "FAILED";

export interface BrowserAgentIdentity {
  readonly instanceId: string;
  readonly nodeId: string;
  readonly virtualMac: string;
}

export interface BrowserAgentSession {
  readonly sessionId: string;
  readonly vlanId: number;
  readonly heartbeatIntervalMs: number;
  readonly offlineTimeoutMs: number;
  readonly establishedAt: number;
}

export interface BrowserAgentPeer {
  readonly sessionId: string;
  readonly nodeId: string;
  readonly virtualMac: string;
  readonly vlanId: number;
  readonly status: "connected" | "online" | "offline";
}

export interface ReceivedBrowserMessage {
  readonly messageId: string;
  readonly sourceSessionId: string;
  readonly sourceMac: string;
  readonly destinationMac: string;
  readonly vlanId: number;
  readonly sequenceNumber: number;
  readonly receivedAt: number;
  readonly receivedWallClockAt: number;
  readonly payload: Uint8Array;
  readonly text: string | null;
}

export interface BrowserTransmission {
  readonly transmissionId: string;
  readonly originSessionId: string;
  readonly destinationSessionId: string;
  readonly sourceMac: string;
  readonly destinationMac: string;
  readonly vlanId: number;
  readonly sequenceNumber: number;
  readonly frameType: FrameType;
  readonly payloadBytes: number;
  readonly createdAt: number;
  readonly createdWallClockAt: number;
  readonly applicationLabel: string | null;
  readonly attemptCount: number;
  readonly retryCount: number;
  readonly state: TransmissionState;
  readonly completionReason: string | null;
  readonly rttMs: number | null;
  readonly deliveryDurationMs: number | null;
}

export type BrowserFileTransferStatus =
  | "PREPARING"
  | "SENDING"
  | "RECEIVING"
  | "VERIFYING"
  | "COMPLETED"
  | "FAILED";

export interface BrowserFileTransfer {
  readonly transferId: string;
  readonly direction: "outgoing" | "incoming";
  readonly peerMac: string;
  readonly filename: string;
  readonly totalBytes: number;
  readonly totalChunks: number;
  readonly completedChunks: number;
  readonly progress: number;
  readonly status: BrowserFileTransferStatus;
  readonly retransmissions: number;
  readonly error: string | null;
  readonly createdWallClockAt: number;
  readonly downloadAvailable: boolean;
}

export interface BrowserAgentMetricsSnapshot {
  readonly original_transmissions: number;
  readonly total_attempts: number;
  readonly successful_transport_sends: number;
  readonly retransmissions: number;
  readonly timeouts: number;
  readonly acks_sent: number;
  readonly acks_received: number;
  readonly valid_acks: number;
  readonly rejected_acks: number;
  readonly duplicate_frames: number;
  readonly crc_errors: number;
  readonly filtered_frames: number;
  readonly delivered_transmissions: number;
  readonly failed_transmissions: number;
  readonly received_application_messages: number;
  readonly payload_bytes_transmitted: number;
  readonly payload_bytes_received: number;
  readonly nfp_bytes_transmitted: number;
  readonly nfp_bytes_received: number;
  readonly rtt_sample_count: number;
  readonly last_rtt_ms: number | null;
  readonly average_rtt_ms: number | null;
  readonly minimum_rtt_ms: number | null;
  readonly maximum_rtt_ms: number | null;
  readonly last_delivery_duration_ms: number | null;
  readonly average_delivery_duration_ms: number | null;
}

export interface BrowserAgentEvent {
  readonly sequence: number;
  readonly type: string;
  readonly timestamp: number;
  readonly details: Readonly<Record<string, unknown>>;
}

export type BrowserPeerDiscoveryState =
  "IDLE" | "POLLING" | "AVAILABLE" | "ERROR";

export interface BrowserPeerDiscoverySnapshot {
  readonly state: BrowserPeerDiscoveryState;
  readonly url: string | null;
  readonly lastError: string | null;
  readonly lastSuccessAt: number | null;
}

export interface BrowserAgentSnapshot {
  readonly identity: BrowserAgentIdentity;
  readonly connectionState: BrowserAgentConnectionState;
  readonly desiredConnection: boolean;
  readonly serverWebSocketUrl: string | null;
  readonly serverRestUrl: string | null;
  readonly session: BrowserAgentSession | null;
  readonly peers: readonly BrowserAgentPeer[];
  readonly peerDiscovery: BrowserPeerDiscoverySnapshot;
  readonly pendingTransmission: BrowserTransmission | null;
  readonly transmissions: readonly BrowserTransmission[];
  readonly receivedMessages: readonly ReceivedBrowserMessage[];
  readonly fileTransfers: readonly BrowserFileTransfer[];
  readonly metrics: BrowserAgentMetricsSnapshot;
  readonly events: readonly BrowserAgentEvent[];
  readonly lastError: string | null;
}

export type BrowserAgentSubscriber = (
  snapshot: BrowserAgentSnapshot,
  event: BrowserAgentEvent,
) => void;

export interface TimerScheduler {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface BrowserWebSocketLike {
  binaryType: BinaryType;
  readonly readyState: number;
  readonly bufferedAmount: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void;
  close(code?: number, reason?: string): void;
}

export type BrowserWebSocketFactory = (url: string) => BrowserWebSocketLike;

export interface BrowserAdmissionTicket {
  readonly ticket: string;
  readonly expiresInSeconds?: number | undefined;
}

export type AdmissionTicketProvider = () => Promise<
  string | BrowserAdmissionTicket
>;

export interface BrowserAgentConfig {
  readonly serverWebSocketUrl?: string | undefined;
  readonly serverRestUrl?: string | undefined;
  readonly admissionTicket?: string | undefined;
  readonly admissionTicketExpiresInMs?: number | undefined;
  readonly requestAdmissionTicket?: AdmissionTicketProvider | undefined;
  readonly registrationTimeoutMs?: number | undefined;
  readonly ackTimeoutMs?: number;
  readonly maxRetransmissions?: number;
  readonly reconnectInitialDelayMs?: number;
  readonly reconnectMaxDelayMs?: number;
  readonly discoveryIntervalMs?: number;
  readonly discoveryTimeoutMs?: number;
  readonly telemetryIntervalMs?: number;
  readonly telemetryTransmissionLimit?: number;
  readonly maximumMessagePayload?: number;
  readonly eventHistoryLimit?: number;
  readonly transmissionHistoryLimit?: number;
  readonly receivedMessageLimit?: number;
  readonly deduplicationLimit?: number;
  readonly timingSampleLimit?: number;
  readonly maxBufferedAmount?: number;
  readonly webSocketFactory?: BrowserWebSocketFactory;
  readonly fetch?: typeof globalThis.fetch;
  readonly scheduler?: TimerScheduler;
}

export interface ResolvedBrowserAgentConfig {
  readonly serverWebSocketUrl: string | null;
  readonly serverRestUrl: string | null;
  readonly admissionTicket: string | null;
  readonly admissionTicketExpiresInMs: number | null;
  readonly requestAdmissionTicket: AdmissionTicketProvider | null;
  readonly registrationTimeoutMs: number;
  readonly ackTimeoutMs: number;
  readonly maxRetransmissions: number;
  readonly reconnectInitialDelayMs: number;
  readonly reconnectMaxDelayMs: number;
  readonly discoveryIntervalMs: number;
  readonly discoveryTimeoutMs: number;
  readonly telemetryIntervalMs: number;
  readonly telemetryTransmissionLimit: number;
  readonly maximumMessagePayload: number;
  readonly eventHistoryLimit: number;
  readonly transmissionHistoryLimit: number;
  readonly receivedMessageLimit: number;
  readonly deduplicationLimit: number;
  readonly timingSampleLimit: number;
  readonly maxBufferedAmount: number;
  readonly webSocketFactory: BrowserWebSocketFactory;
  readonly fetch: typeof globalThis.fetch;
  readonly scheduler: TimerScheduler;
}

export interface IdentityStore {
  load(): BrowserAgentIdentity | null | Promise<BrowserAgentIdentity | null>;
  save(identity: BrowserAgentIdentity): void | Promise<void>;
}
