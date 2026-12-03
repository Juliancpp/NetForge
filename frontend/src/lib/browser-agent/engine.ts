import {
  CrcMismatchError,
  FrameType,
  buildAckFrame,
  decodeControl,
  encodeFileChunkPayload,
  encodeFileEndPayload,
  encodeFileStartPayload,
  encodeControl,
  encodeFrame,
  generateUuid,
  isUint8Array,
  macToBytes,
  macToText,
  type ControlMessage,
  type NfpFrame,
} from "../nfp";
import {
  WEB_SOCKET_CLOSED,
  WEB_SOCKET_CLOSING,
  WEB_SOCKET_OPEN,
  deriveServerRestUrl,
  detachWebSocket,
  resolveBrowserAgentConfig,
  validateServerRestUrl,
  validateWebSocketUrl,
} from "./connection";
import { PeerDiscovery } from "./discovery";
import { BrowserAgentMetrics } from "./metrics";
import { buildDataFrame } from "./messaging";
import {
  BrowserFrameFilteredError,
  BrowserFrameReceiver,
  type ReceiverResult,
} from "./receiver";
import { StopAndWaitController } from "./reliability";
import { clearSession, createSessionState } from "./session";
import { sha256Bytes } from "./sha256";
import { buildTelemetryText } from "./telemetry";
import {
  BrowserAgentConnectionState,
  type BrowserAgentConfig,
  type BrowserAgentEvent,
  type BrowserAgentIdentity,
  type BrowserFileTransfer,
  type BrowserAgentPeer,
  type BrowserPeerDiscoveryState,
  type BrowserAgentSession,
  type BrowserAgentSnapshot,
  type BrowserAgentSubscriber,
  type BrowserTransmission,
  type BrowserWebSocketLike,
  type ReceivedBrowserMessage,
  type ResolvedBrowserAgentConfig,
} from "./types";

export class BrowserAgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class BrowserAgentDisconnectedError extends BrowserAgentError {}
export class BrowserAgentRegistrationError extends BrowserAgentError {}
export class BrowserAgentBusyError extends BrowserAgentError {}

export interface ConnectOptions {
  readonly serverWebSocketUrl?: string;
  readonly serverRestUrl?: string;
}

const textEncoder = new TextEncoder();
const BROWSER_FILE_CHUNK_BYTES = 1200;
export const BROWSER_FILE_SIZE_LIMIT = 5 * 1024 * 1024;
const BROWSER_FILE_MEMORY_LIMIT = 20 * 1024 * 1024;
const BROWSER_FILE_HISTORY_LIMIT = 50;
const BROWSER_MAX_ACTIVE_INCOMING_FILES = 2;

interface IncomingBrowserFile {
  filename: string;
  peerMac: string;
  totalBytes: number;
  totalChunks: number;
  digest: Uint8Array;
  chunks: Map<number, Uint8Array>;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

export class BrowserAgentEngine {
  readonly #config: ResolvedBrowserAgentConfig;
  readonly #sessionState = createSessionState();
  readonly #receiver: BrowserFrameReceiver;
  readonly #metrics: BrowserAgentMetrics;
  readonly #reliability: StopAndWaitController;
  readonly #discovery: PeerDiscovery;
  readonly #subscribers = new Set<BrowserAgentSubscriber>();
  readonly #events: BrowserAgentEvent[] = [];
  readonly #transmissions: BrowserTransmission[] = [];
  readonly #messages: ReceivedBrowserMessage[] = [];
  readonly #fileTransfers: BrowserFileTransfer[] = [];
  readonly #incomingFiles = new Map<string, IncomingBrowserFile>();
  readonly #completedFileData = new Map<string, Uint8Array>();
  readonly #completedFileOrder: string[] = [];
  readonly #terminalWaiters = new Map<
    string,
    (transmission: BrowserTransmission) => void
  >();
  readonly #processInstanceId = generateUuid();

  #socket: BrowserWebSocketLike | null = null;
  #connectionGeneration = 0;
  #desiredConnection = false;
  #disposed = false;
  #pendingAdmissionTicket: string | null = null;
  #pendingAdmissionExpiresAt: number | null = null;
  #admissionRejectedCount = 0;
  #refreshingAdmissionGeneration: number | null = null;
  #sequenceNumber = 0;
  #eventSequence = 0;
  #telemetrySequence = 0;
  #reconnectDelayMs: number;
  #serverWebSocketUrl: string | null;
  #serverRestUrl: string | null;
  #peers: readonly BrowserAgentPeer[] = [];
  #peerDiscoveryState: BrowserPeerDiscoveryState = "IDLE";
  #peerDiscoveryError: string | null = null;
  #peerDiscoveryLastSuccessAt: number | null = null;
  #handshakeRequestId: string | null = null;
  #registrationTimer: unknown = null;
  #heartbeatTimer: unknown = null;
  #telemetryTimer: unknown = null;
  #reconnectTimer: unknown = null;
  #connectPromise: Promise<BrowserAgentSnapshot> | null = null;
  #disposePromise: Promise<void> | null = null;
  #resolveConnect: ((snapshot: BrowserAgentSnapshot) => void) | null = null;
  #rejectConnect: ((error: unknown) => void) | null = null;
  #visibilityHandler: (() => void) | null = null;
  #pageHideHandler: (() => void) | null = null;
  #fileSendActive = false;

  constructor(
    readonly identity: BrowserAgentIdentity,
    config: BrowserAgentConfig = {},
  ) {
    this.#config = resolveBrowserAgentConfig(config);
    this.#serverWebSocketUrl = this.#config.serverWebSocketUrl;
    this.#serverRestUrl = this.#config.serverRestUrl;
    this.#pendingAdmissionTicket = this.#config.admissionTicket;
    this.#pendingAdmissionExpiresAt =
      this.#config.admissionTicket !== null &&
      this.#config.admissionTicketExpiresInMs !== null
        ? this.#config.scheduler.now() + this.#config.admissionTicketExpiresInMs
        : null;
    this.#reconnectDelayMs = this.#config.reconnectInitialDelayMs;
    this.#receiver = new BrowserFrameReceiver(this.#config.deduplicationLimit);
    this.#metrics = new BrowserAgentMetrics(this.#config.timingSampleLimit);
    this.#reliability = new StopAndWaitController(
      this.#config.scheduler,
      this.#config.ackTimeoutMs,
      this.#config.maxRetransmissions,
      {
        sendExactBytes: (raw) => this.#sendBinary(raw),
        onAttempt: (transmission, retransmission) => {
          this.#metrics.increment("total_attempts");
          this.#metrics.increment("successful_transport_sends");
          this.#metrics.increment(
            "nfp_bytes_transmitted",
            transmission.payloadBytes + 28,
          );
          if (retransmission) this.#metrics.increment("retransmissions");
          this.#emit(retransmission ? "RETRANSMISSION" : "WAITING_ACK", {
            transmissionId: transmission.transmissionId,
            attemptCount: transmission.attemptCount,
          });
        },
        onTimeout: (transmission) => {
          this.#metrics.increment("timeouts");
          this.#emit("ACK_TIMEOUT", {
            transmissionId: transmission.transmissionId,
            retryCount: transmission.retryCount,
          });
        },
        onTerminal: (transmission) => this.#recordTerminal(transmission),
      },
    );
    this.#discovery = new PeerDiscovery(
      this.#discoveryConfig(),
      (peers) => {
        this.#peers = peers;
        this.#peerDiscoveryState = "AVAILABLE";
        this.#peerDiscoveryError = null;
        this.#peerDiscoveryLastSuccessAt = this.#config.scheduler.now();
        this.#emit("PEERS_UPDATED", { count: peers.length });
      },
      (error) => {
        this.#peerDiscoveryState = "ERROR";
        this.#peerDiscoveryError = errorText(error);
        this.#emit("PEER_DISCOVERY_ERROR", {
          error: this.#peerDiscoveryError,
          url: this.#discoveryUrl(),
        });
      },
    );
    this.#installLifecycleListeners();
  }

  async connect(options: ConnectOptions = {}): Promise<BrowserAgentSnapshot> {
    this.#assertUsable();
    if (
      this.#sessionState.connectionState ===
      BrowserAgentConnectionState.CONNECTED
    )
      return this.getSnapshot();
    if (this.#connectPromise) return this.#connectPromise;
    const webSocketUrl = options.serverWebSocketUrl ?? this.#serverWebSocketUrl;
    if (!webSocketUrl)
      throw new BrowserAgentRegistrationError(
        "Server NFP WebSocket URL is required",
      );
    this.#serverWebSocketUrl = validateWebSocketUrl(webSocketUrl);
    this.#serverRestUrl = options.serverRestUrl
      ? validateServerRestUrl(options.serverRestUrl)
      : (this.#serverRestUrl ?? deriveServerRestUrl(this.#serverWebSocketUrl));
    this.#desiredConnection = true;
    this.#admissionRejectedCount = 0;
    const connecting = new Promise<BrowserAgentSnapshot>((resolve, reject) => {
      this.#resolveConnect = resolve;
      this.#rejectConnect = reject;
    });
    this.#connectPromise = connecting;
    this.#openSocket(false);
    return connecting;
  }

  async disconnect(): Promise<void> {
    if (this.#disposed) return;
    this.#desiredConnection = false;
    this.#admissionRejectedCount = 0;
    this.#clearPendingTicket();
    this.#connectionGeneration += 1;
    this.#clearReconnect();
    this.#stopSessionResources("session closed");
    this.#settleConnectFailure(
      new BrowserAgentDisconnectedError("connection cancelled"),
    );
    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      detachWebSocket(socket);
      if (
        socket.readyState !== WEB_SOCKET_CLOSING &&
        socket.readyState !== WEB_SOCKET_CLOSED
      )
        socket.close(1000, "browser agent disconnected");
    }
    clearSession(this.#sessionState, BrowserAgentConnectionState.DISCONNECTED);
    this.#emit("DISCONNECTED", { requested: true });
  }

  sendMessage(destinationMac: string, content: string): BrowserTransmission {
    this.#assertConnected();
    if (this.#reliability.pending() || this.#fileSendActive)
      throw new BrowserAgentBusyError(
        "Stop-and-Wait already has one pending transmission",
      );
    const session = this.#sessionState.session!;
    const peer = this.#peers.find(
      (candidate) =>
        candidate.virtualMac.toUpperCase() === destinationMac.toUpperCase(),
    );
    if (!peer || peer.status !== "online")
      throw new BrowserAgentError(
        "destination is not an online discovered peer",
      );
    if (peer.vlanId !== session.vlanId)
      throw new BrowserAgentError(
        "destination belongs to an incompatible VLAN",
      );
    const sequenceNumber = this.#allocateSequence();
    const { frame, wire } = buildDataFrame({
      sourceMac: this.identity.virtualMac,
      destinationMac: peer.virtualMac,
      vlanId: session.vlanId,
      sequenceNumber,
      text: content,
      maximumBytes: this.#config.maximumMessagePayload,
    });
    this.#metrics.increment("original_transmissions");
    this.#metrics.increment("payload_bytes_transmitted", frame.payload.length);
    return this.#reliability.begin({
      transmissionId: generateUuid(),
      originSessionId: session.sessionId,
      destinationSessionId: peer.sessionId,
      sourceMac: this.identity.virtualMac,
      destinationMac: peer.virtualMac,
      frame,
      raw: wire,
      applicationLabel: content,
    });
  }

  async sendFile(destinationMac: string, file: File): Promise<string> {
    this.#assertConnected();
    if (this.#reliability.pending() || this.#fileSendActive)
      throw new BrowserAgentBusyError("another reliable transmission is active");
    if (file.size > BROWSER_FILE_SIZE_LIMIT)
      throw new BrowserAgentError("file exceeds the 5 MiB Browser Agent limit");
    if (!file.name || file.name.includes("/") || file.name.includes("\\"))
      throw new BrowserAgentError("file name is not valid");
    const peer = this.#resolvePeer(destinationMac);
    const transferId = generateUuid();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const digest = await sha256Bytes(bytes);
    if (this.#reliability.pending() || this.#fileSendActive)
      throw new BrowserAgentBusyError("another reliable transmission is active");
    this.#fileSendActive = true;
    const totalChunks = Math.ceil(bytes.length / BROWSER_FILE_CHUNK_BYTES);
    const createdWallClockAt = Date.now();
    this.#prependFileTransfer({
      transferId,
      direction: "outgoing",
      peerMac: peer.virtualMac,
      filename: file.name,
      totalBytes: bytes.length,
      totalChunks,
      completedChunks: 0,
      progress: 0,
      status: "PREPARING",
      retransmissions: 0,
      error: null,
      createdWallClockAt,
      downloadAvailable: false,
    });
    this.#emit("FILE_TRANSFER_PREPARING", { transferId, filename: file.name });
    try {
      this.#updateFileTransfer(transferId, { status: "SENDING" });
      const startTerminal = await this.#sendReliableFileFrame(
        peer,
        FrameType.FILE_START,
        encodeFileStartPayload({
          transferId,
          filename: file.name,
          totalSize: BigInt(bytes.length),
          chunkSize: BROWSER_FILE_CHUNK_BYTES,
          totalChunks,
          sha256Digest: digest,
        }),
        file.name,
      );
      let retransmissions = startTerminal.retryCount;
      for (let index = 0; index < totalChunks; index += 1) {
        const terminal = await this.#sendReliableFileFrame(
          peer,
          FrameType.FILE_CHUNK,
          encodeFileChunkPayload({
            transferId,
            chunkIndex: index,
            data: bytes.slice(
              index * BROWSER_FILE_CHUNK_BYTES,
              (index + 1) * BROWSER_FILE_CHUNK_BYTES,
            ),
          }),
          file.name,
        );
        retransmissions += terminal.retryCount;
        this.#updateFileTransfer(transferId, {
          completedChunks: index + 1,
          progress: totalChunks === 0 ? 100 : ((index + 1) / totalChunks) * 100,
          retransmissions,
        });
      }
      const terminal = await this.#sendReliableFileFrame(
        peer,
        FrameType.FILE_END,
        encodeFileEndPayload({
          transferId,
          totalSize: BigInt(bytes.length),
          totalChunks,
          sha256Digest: digest,
        }),
        file.name,
      );
      this.#updateFileTransfer(transferId, {
        status: "COMPLETED",
        progress: 100,
        retransmissions: retransmissions + terminal.retryCount,
      });
      this.#emit("FILE_TRANSFER_COMPLETED", { transferId, filename: file.name });
      return transferId;
    } catch (error) {
      const reason = errorText(error);
      this.#updateFileTransfer(transferId, { status: "FAILED", error: reason });
      this.#emit("FILE_TRANSFER_FAILED", { transferId, error: reason });
      throw error;
    } finally {
      this.#fileSendActive = false;
    }
  }

  downloadFile(transferId: string): { blob: Blob; filename: string } {
    const transfer = this.#fileTransfers.find((item) => item.transferId === transferId);
    const bytes = this.#completedFileData.get(transferId);
    if (!transfer || transfer.direction !== "incoming" || !bytes)
      throw new BrowserAgentError("received file is not available for download");
    return { blob: new Blob([Uint8Array.from(bytes).buffer]), filename: transfer.filename };
  }

  getSnapshot(): BrowserAgentSnapshot {
    return Object.freeze({
      identity: this.identity,
      connectionState: this.#sessionState.connectionState,
      desiredConnection: this.#desiredConnection,
      serverWebSocketUrl: this.#serverWebSocketUrl,
      serverRestUrl: this.#serverRestUrl,
      session: this.#sessionState.session,
      peers: this.#peers.map((peer) => Object.freeze({ ...peer })),
      peerDiscovery: Object.freeze({
        state: this.#peerDiscoveryState,
        url: this.#discoveryUrl(),
        lastError: this.#peerDiscoveryError,
        lastSuccessAt: this.#peerDiscoveryLastSuccessAt,
      }),
      pendingTransmission: this.#reliability.pending(),
      transmissions: this.#transmissions.map((item) =>
        Object.freeze({ ...item }),
      ),
      receivedMessages: this.#messages.map((message) =>
        Object.freeze({ ...message, payload: message.payload.slice() }),
      ),
      fileTransfers: this.#fileTransfers.map((transfer) =>
        Object.freeze({ ...transfer }),
      ),
      metrics: this.#metrics.snapshot(),
      events: this.#events.map((event) => Object.freeze({ ...event })),
      lastError: this.#sessionState.lastError,
    });
  }

  subscribe(subscriber: BrowserAgentSubscriber): () => void {
    this.#assertUsable();
    this.#subscribers.add(subscriber);
    return () => this.#subscribers.delete(subscriber);
  }

  dispose(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    if (this.#disposePromise) return this.#disposePromise;
    this.#disposePromise = this.#disposeOnce();
    return this.#disposePromise;
  }

  async #disposeOnce(): Promise<void> {
    await this.disconnect();
    this.#disposed = true;
    this.#reliability.dispose();
    this.#removeLifecycleListeners();
    this.#subscribers.clear();
    this.#incomingFiles.clear();
    this.#completedFileData.clear();
    this.#completedFileOrder.length = 0;
  }

  #openSocket(reconnecting: boolean): void {
    if (!this.#desiredConnection || !this.#serverWebSocketUrl) return;
    this.#clearReconnect();
    const generation = ++this.#connectionGeneration;
    this.#sessionState.connectionState = reconnecting
      ? BrowserAgentConnectionState.RECONNECTING
      : BrowserAgentConnectionState.CONNECTING;
    this.#sessionState.lastError = null;
    this.#emit(reconnecting ? "RECONNECTING" : "CONNECTING", {
      generation,
      serverWebSocketUrl: this.#serverWebSocketUrl,
    });
    if (this.#isPendingTicketExpired()) {
      this.#clearPendingTicket();
      this.#emit("ADMISSION_EXPIRED", { generation });
      if (!this.#config.requestAdmissionTicket) {
        this.#failAdmissionPermanently(
          new BrowserAgentRegistrationError("admission ticket expired"),
        );
        return;
      }
    }
    if (
      this.#pendingAdmissionTicket === null &&
      this.#config.requestAdmissionTicket
    ) {
      void this.#refreshTicketAndOpen(generation, reconnecting);
      return;
    }
    this.#createAndBindSocket(generation);
  }

  async #refreshTicketAndOpen(
    generation: number,
    reconnecting: boolean,
  ): Promise<void> {
    const provider = this.#config.requestAdmissionTicket;
    if (!provider) return;
    this.#refreshingAdmissionGeneration = generation;
    try {
      const next = await provider();
      if (this.#refreshingAdmissionGeneration === generation)
        this.#refreshingAdmissionGeneration = null;
      if (
        generation !== this.#connectionGeneration ||
        !this.#desiredConnection ||
        this.#disposed
      )
        return;
      const ticket = typeof next === "string" ? next : next.ticket;
      if (ticket.length < 32 || ticket.length > 256)
        throw new BrowserAgentRegistrationError(
          "admission ticket must contain 32-256 characters",
        );
      const expiresInMs =
        typeof next === "string" || next.expiresInSeconds === undefined
          ? null
          : next.expiresInSeconds * 1_000;
      if (
        expiresInMs !== null &&
        (!Number.isFinite(expiresInMs) || expiresInMs <= 0)
      )
        throw new BrowserAgentRegistrationError(
          "admission ticket expiration must be positive",
        );
      this.#pendingAdmissionTicket = ticket;
      this.#pendingAdmissionExpiresAt =
        expiresInMs !== null
          ? this.#config.scheduler.now() + expiresInMs
          : null;
      this.#emit("ADMISSION_REFRESHED", { reconnecting });
      this.#createAndBindSocket(generation);
    } catch (error) {
      if (this.#refreshingAdmissionGeneration === generation)
        this.#refreshingAdmissionGeneration = null;
      if (
        generation !== this.#connectionGeneration ||
        !this.#desiredConnection ||
        this.#disposed
      )
        return;
      const status =
        typeof error === "object" &&
        error !== null &&
        "status" in error &&
        typeof error.status === "number"
          ? error.status
          : null;
      if (status === 403 || !reconnecting) {
        this.#failAdmissionPermanently(error);
        return;
      }
      this.#emit("ADMISSION_RETRY_SCHEDULED", { error: errorText(error) });
      this.#handleConnectionLost(generation, errorText(error));
    }
  }

  #createAndBindSocket(generation: number): void {
    if (
      generation !== this.#connectionGeneration ||
      !this.#desiredConnection ||
      !this.#serverWebSocketUrl
    )
      return;
    let socket: BrowserWebSocketLike;
    try {
      socket = this.#config.webSocketFactory(this.#serverWebSocketUrl);
    } catch (error) {
      this.#connectionFailed(generation, error);
      return;
    }
    this.#socket = socket;
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      if (!this.#isCurrent(socket, generation)) return;
      this.#beginHandshake(socket, generation);
    };
    socket.onmessage = (event) => {
      if (!this.#isCurrent(socket, generation)) return;
      void this.#receiveMessage(socket, generation, event.data).catch(
        (error) => {
          if (!this.#isCurrent(socket, generation)) return;
          if (
            this.#sessionState.connectionState ===
            BrowserAgentConnectionState.HANDSHAKING
          ) {
            this.#connectionFailed(generation, error);
            return;
          }
          this.#emit("MESSAGE_REJECTED", { error: errorText(error) });
        },
      );
    };
    socket.onerror = () => {
      if (!this.#isCurrent(socket, generation)) return;
      this.#sessionState.lastError = "WebSocket transport error";
      this.#emit("CONNECTION_ERROR", { generation });
    };
    socket.onclose = (event) => {
      if (!this.#isCurrent(socket, generation)) return;
      this.#socket = null;
      this.#handleConnectionLost(
        generation,
        `WebSocket closed (${event.code}${event.reason ? `: ${event.reason}` : ""})`,
      );
    };
  }

  #beginHandshake(socket: BrowserWebSocketLike, generation: number): void {
    if (this.#isPendingTicketExpired()) {
      this.#clearPendingTicket();
      this.#emit("ADMISSION_EXPIRED", { generation });
      if (
        this.#config.requestAdmissionTicket &&
        this.#admissionRejectedCount < 1
      ) {
        this.#admissionRejectedCount += 1;
        detachWebSocket(socket);
        this.#socket = null;
        socket.close(1000, "admission ticket expired");
        clearSession(
          this.#sessionState,
          BrowserAgentConnectionState.RECONNECTING,
          "admission ticket expired",
        );
        this.#scheduleReconnect();
        return;
      }
      const error = new BrowserAgentRegistrationError(
        "admission ticket expired",
      );
      detachWebSocket(socket);
      this.#socket = null;
      socket.close(1000, "admission ticket expired");
      this.#failAdmissionPermanently(error);
      return;
    }
    const admissionTicket = this.#pendingAdmissionTicket;
    this.#clearPendingTicket();
    this.#sessionState.connectionState =
      BrowserAgentConnectionState.HANDSHAKING;
    const requestId = generateUuid();
    this.#handshakeRequestId = requestId;
    try {
      this.#sendText(
        encodeControl({
          type: "HELLO",
          request_id: requestId,
          protocol_version: 1,
          node_id: this.identity.nodeId,
          virtual_mac: this.identity.virtualMac,
          client_type: "browser",
          ...(admissionTicket ? { admission_ticket: admissionTicket } : {}),
        }),
      );
    } catch (error) {
      this.#connectionFailed(generation, error);
      return;
    }
    this.#registrationTimer = this.#config.scheduler.setTimeout(() => {
      if (
        !this.#isCurrent(socket, generation) ||
        this.#sessionState.connectionState !==
          BrowserAgentConnectionState.HANDSHAKING
      )
        return;
      this.#connectionFailed(
        generation,
        new BrowserAgentRegistrationError("HELLO_ACK timeout"),
      );
      socket.close(1000, "registration timeout");
    }, this.#config.registrationTimeoutMs);
    this.#emit("HANDSHAKING", { requestId });
  }

  async #receiveMessage(
    socket: BrowserWebSocketLike,
    generation: number,
    data: unknown,
  ): Promise<void> {
    if (typeof data === "string") {
      this.#receiveControl(decodeControl(data), socket, generation);
      return;
    }
    const raw = await binaryMessage(data);
    if (!this.#isCurrent(socket, generation)) return;
    if (
      this.#sessionState.connectionState !==
      BrowserAgentConnectionState.CONNECTED
    )
      throw new BrowserAgentDisconnectedError(
        "binary frame received before HELLO_ACK",
      );
    this.#receiveBinary(raw, generation);
  }

  #receiveControl(
    message: ControlMessage,
    socket: BrowserWebSocketLike,
    generation: number,
  ): void {
    if (message.type === "HELLO_ACK") {
      if (
        this.#sessionState.connectionState !==
          BrowserAgentConnectionState.HANDSHAKING ||
        message.request_id !== this.#handshakeRequestId
      )
        throw new BrowserAgentRegistrationError(
          "unexpected HELLO_ACK correlation",
        );
      if (
        message.node_id !== this.identity.nodeId ||
        message.virtual_mac !== this.identity.virtualMac
      )
        throw new BrowserAgentRegistrationError(
          "HELLO_ACK identity does not match Browser Agent identity",
        );
      this.#establishSession(message, generation);
      return;
    }
    if (message.type === "ERROR") {
      const error = new BrowserAgentRegistrationError(
        `${message.code}: ${message.message}`,
      );
      this.#sessionState.lastError = error.message;
      this.#emit("SERVER_ERROR", {
        code: message.code,
        message: message.message,
      });
      if (
        this.#sessionState.connectionState ===
        BrowserAgentConnectionState.HANDSHAKING
      ) {
        this.#clearRegistrationTimer();
        if (
          message.code === "ADMISSION_REJECTED" &&
          this.#config.requestAdmissionTicket &&
          this.#admissionRejectedCount < 1
        ) {
          this.#admissionRejectedCount += 1;
          detachWebSocket(socket);
          this.#socket = null;
          socket.close(1000, "admission ticket rejected");
          clearSession(
            this.#sessionState,
            BrowserAgentConnectionState.RECONNECTING,
            error.message,
          );
          this.#scheduleReconnect();
          return;
        }
        this.#desiredConnection = false;
        detachWebSocket(socket);
        this.#socket = null;
        this.#settleConnectFailure(error);
        clearSession(
          this.#sessionState,
          BrowserAgentConnectionState.DISCONNECTED,
          error.message,
        );
        socket.close(1000, "registration rejected");
        this.#emit("CONNECTION_LOST", { reason: error.message });
      }
      return;
    }
    if (message.type === "CONTROL") {
      this.#receiveServerControl(message);
      return;
    }
    if (message.type === "NODE_LIST") {
      this.#emit("NODE_LIST_IGNORED", {
        reason: "REST discovery is authoritative",
      });
      return;
    }
    this.#emit("CONTROL_IGNORED", { type: message.type });
  }

  #establishSession(
    message: Extract<ControlMessage, { type: "HELLO_ACK" }>,
    generation: number,
  ): void {
    this.#clearRegistrationTimer();
    const session: BrowserAgentSession = Object.freeze({
      sessionId: message.session_id,
      vlanId: message.vlan_id,
      heartbeatIntervalMs: message.heartbeat_interval_s * 1_000,
      offlineTimeoutMs: message.offline_timeout_s * 1_000,
      establishedAt: this.#config.scheduler.now(),
    });
    this.#sessionState.session = session;
    this.#sessionState.connectionState = BrowserAgentConnectionState.CONNECTED;
    this.#sessionState.lastError = null;
    this.#sequenceNumber = 0;
    this.#telemetrySequence = 0;
    this.#admissionRejectedCount = 0;
    this.#reconnectDelayMs = this.#config.reconnectInitialDelayMs;
    this.#handshakeRequestId = null;
    this.#receiver.clearSession();
    this.#scheduleHeartbeat(generation, session.heartbeatIntervalMs);
    this.#scheduleTelemetry(generation);
    this.#peerDiscoveryState = "POLLING";
    this.#peerDiscoveryError = null;
    this.#peerDiscoveryLastSuccessAt = null;
    this.#discovery.start(session.sessionId);
    this.#emit("CONNECTED", {
      sessionId: session.sessionId,
      vlanId: session.vlanId,
    });
    this.#settleConnectSuccess();
  }

  #receiveServerControl(
    message: Extract<ControlMessage, { type: "CONTROL" }>,
  ): void {
    const session = this.#sessionState.session;
    const vlan = message.parameters["vlan_id"];
    if (
      !session ||
      message.action !== "VLAN_ASSIGN" ||
      message.target !== this.identity.nodeId ||
      message.session_id !== session.sessionId ||
      typeof vlan !== "number" ||
      !Number.isInteger(vlan) ||
      vlan < 1 ||
      vlan > 4094
    ) {
      this.#emit("CONTROL_REJECTED", { action: message.action });
      return;
    }
    if (vlan === session.vlanId) return;
    this.#reliability.fail("VLAN changed during transmission");
    this.#receiver.clearSession();
    this.#sessionState.session = Object.freeze({ ...session, vlanId: vlan });
    this.#emit("VLAN_CHANGED", { vlanId: vlan });
    void this.#discovery.refresh(session.sessionId).then(
      (peers) => {
        if (this.#sessionState.session?.sessionId === session.sessionId) {
          this.#peers = peers;
          this.#peerDiscoveryState = "AVAILABLE";
          this.#peerDiscoveryError = null;
          this.#peerDiscoveryLastSuccessAt = this.#config.scheduler.now();
          this.#emit("PEERS_UPDATED", { count: peers.length });
        }
      },
      (error) => {
        this.#peerDiscoveryState = "ERROR";
        this.#peerDiscoveryError = errorText(error);
        this.#emit("PEER_DISCOVERY_ERROR", {
          error: this.#peerDiscoveryError,
          url: this.#discoveryUrl(),
        });
      },
    );
  }

  #receiveBinary(raw: Uint8Array, generation: number): void {
    const session = this.#sessionState.session;
    if (generation !== this.#connectionGeneration || !session) return;
    let result: ReceiverResult;
    try {
      result = this.#receiver.receive(
        raw,
        this.identity.virtualMac,
        session.vlanId,
        this.#config.scheduler.now(),
      );
    } catch (error) {
      if (this.#refreshingAdmissionGeneration === generation)
        this.#refreshingAdmissionGeneration = null;
      if (error instanceof CrcMismatchError) {
        this.#metrics.increment("crc_errors");
        this.#emit("CRC_ERROR", { error: error.message });
      } else if (error instanceof BrowserFrameFilteredError) {
        this.#metrics.increment("filtered_frames");
        this.#emit("FRAME_FILTERED", { error: error.message });
      } else {
        this.#emit("FRAME_REJECTED", { error: errorText(error) });
      }
      return;
    }
    if (result.kind === "ack") {
      try {
        const delivered = this.#reliability.acceptAck(
          result.frame,
          result.originSessionId,
        );
        this.#metrics.increment("acks_received");
        this.#metrics.increment("valid_acks");
        this.#emit("ACK_RECEIVED", {
          transmissionId: delivered.transmissionId,
        });
      } catch (error) {
        this.#metrics.increment("rejected_acks");
        this.#emit("ACK_REJECTED", { error: errorText(error) });
      }
      return;
    }
    if (result.kind === "file") {
      if (result.duplicate) {
        this.#metrics.increment("duplicate_frames");
      } else {
        if (!this.#acceptIncomingFile(result)) return;
        this.#metrics.increment(
          "payload_bytes_received",
          result.frame.payload.length,
        );
      }
      this.#metrics.increment("nfp_bytes_received", result.frame.payload.length + 28);
      this.#sendAck(result);
      return;
    }
    if (result.duplicate) {
      this.#metrics.increment("duplicate_frames");
      this.#emit("DUPLICATE_DETECTED", {
        sequenceNumber: result.frame.sequenceNumber,
      });
    } else if (result.message) {
      this.#boundedPush(
        this.#messages,
        result.message,
        this.#config.receivedMessageLimit,
      );
      this.#metrics.increment(
        "nfp_bytes_received",
        result.frame.payload.length + 28,
      );
      this.#metrics.increment(
        "payload_bytes_received",
        result.frame.payload.length,
      );
      this.#metrics.increment("received_application_messages");
      this.#emit("MESSAGE_RECEIVED", {
        messageId: result.message.messageId,
        sequenceNumber: result.message.sequenceNumber,
      });
    }
    this.#sendAck(result);
  }

  #sendAck(result: Extract<ReceiverResult, { kind: "data" | "file" }>): void {
    try {
      const ack = buildAckFrame(result.frame, result.originSessionId);
      this.#sendBinary(encodeFrame(ack));
      this.#metrics.increment("acks_sent");
      this.#emit("ACK_SENT", { sequenceNumber: result.frame.sequenceNumber });
    } catch (error) {
      this.#emit("ACK_SEND_FAILED", { error: errorText(error) });
      this.#loseCurrentConnection(
        `ACK transport write failed: ${errorText(error)}`,
      );
    }
  }

  #resolvePeer(destinationMac: string): BrowserAgentPeer {
    const session = this.#sessionState.session!;
    const peer = this.#peers.find(
      (candidate) =>
        candidate.virtualMac.toUpperCase() === destinationMac.toUpperCase(),
    );
    if (!peer || peer.status !== "online")
      throw new BrowserAgentError("destination is not an online discovered peer");
    if (peer.vlanId !== session.vlanId)
      throw new BrowserAgentError("destination belongs to an incompatible VLAN");
    return peer;
  }

  async #sendReliableFileFrame(
    peer: BrowserAgentPeer,
    frameType: FrameType,
    payload: Uint8Array,
    applicationLabel: string,
  ): Promise<BrowserTransmission> {
    this.#assertConnected();
    if (this.#reliability.pending())
      throw new BrowserAgentBusyError("Stop-and-Wait already has one pending transmission");
    const session = this.#sessionState.session!;
    const frame: NfpFrame = {
      sourceMac: macToBytes(this.identity.virtualMac),
      destinationMac: macToBytes(peer.virtualMac),
      vlanId: session.vlanId,
      sequenceNumber: this.#allocateSequence(),
      frameType,
      payload,
    };
    const transmissionId = generateUuid();
    const completion = new Promise<BrowserTransmission>((resolve) => {
      this.#terminalWaiters.set(transmissionId, resolve);
    });
    this.#metrics.increment("original_transmissions");
    this.#metrics.increment("payload_bytes_transmitted", payload.length);
    try {
      this.#reliability.begin({
        transmissionId,
        originSessionId: session.sessionId,
        destinationSessionId: peer.sessionId,
        sourceMac: this.identity.virtualMac,
        destinationMac: peer.virtualMac,
        frame,
        raw: encodeFrame(frame),
        applicationLabel,
      });
    } catch (error) {
      this.#terminalWaiters.delete(transmissionId);
      throw error;
    }
    const terminal = await completion;
    if (terminal.state !== "DELIVERED")
      throw new BrowserAgentError(
        terminal.completionReason ?? "file frame delivery failed",
      );
    return terminal;
  }

  #acceptIncomingFile(result: Extract<ReceiverResult, { kind: "file" }>): boolean {
    const peerMac = macToText(result.frame.sourceMac);
    const payload = result.payload;
    if ("filename" in payload) {
      const totalBytes = Number(payload.totalSize);
      if (totalBytes > BROWSER_FILE_SIZE_LIMIT) {
        this.#emit("FILE_TRANSFER_REJECTED", {
          transferId: payload.transferId,
          reason: "file exceeds Browser Agent limit",
        });
        return false;
      }
      this.#incomingFiles.set(payload.transferId, {
        filename: payload.filename,
        peerMac,
        totalBytes,
        totalChunks: payload.totalChunks,
        digest: payload.sha256Digest.slice(),
        chunks: new Map(),
      });
      if (this.#incomingFiles.size >= BROWSER_MAX_ACTIVE_INCOMING_FILES) {
        this.#emit("FILE_TRANSFER_REJECTED", {
          transferId: payload.transferId,
          reason: "too many simultaneous incoming files",
        });
        return false;
      }
      this.#prependFileTransfer({
        transferId: payload.transferId,
        direction: "incoming",
        peerMac,
        filename: payload.filename,
        totalBytes,
        totalChunks: payload.totalChunks,
        completedChunks: 0,
        progress: 0,
        status: "RECEIVING",
        retransmissions: 0,
        error: null,
        createdWallClockAt: Date.now(),
        downloadAvailable: false,
      });
      this.#emit("FILE_TRANSFER_RECEIVING", {
        transferId: payload.transferId,
        filename: payload.filename,
      });
      return true;
    }
    const incoming = this.#incomingFiles.get(payload.transferId);
    if (!incoming) {
      this.#emit("FILE_TRANSFER_REJECTED", {
        transferId: payload.transferId,
        reason: "FILE_START was not received",
      });
      return false;
    }
    if ("data" in payload) {
      if (payload.chunkIndex >= incoming.totalChunks) return false;
      incoming.chunks.set(payload.chunkIndex, payload.data.slice());
      const completedChunks = incoming.chunks.size;
      this.#updateFileTransfer(payload.transferId, {
        completedChunks,
        progress:
          incoming.totalChunks === 0
            ? 100
            : (completedChunks / incoming.totalChunks) * 100,
      });
      this.#emit("FILE_CHUNK_RECEIVED", {
        transferId: payload.transferId,
        chunkIndex: payload.chunkIndex,
      });
      return true;
    }
    if (
      Number(payload.totalSize) !== incoming.totalBytes ||
      payload.totalChunks !== incoming.totalChunks ||
      !sameBytes(payload.sha256Digest, incoming.digest) ||
      incoming.chunks.size !== incoming.totalChunks
    ) {
      this.#failIncomingFile(payload.transferId, "file metadata or chunks are incomplete");
      return false;
    }
    const bytes = new Uint8Array(incoming.totalBytes);
    let offset = 0;
    for (let index = 0; index < incoming.totalChunks; index += 1) {
      const chunk = incoming.chunks.get(index);
      if (!chunk) {
        this.#failIncomingFile(payload.transferId, `missing chunk ${index}`);
        return false;
      }
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== incoming.totalBytes) {
      this.#failIncomingFile(payload.transferId, "reassembled size does not match metadata");
      return false;
    }
    this.#updateFileTransfer(payload.transferId, { status: "VERIFYING", progress: 100 });
    void sha256Bytes(bytes).then(
      (digest) => {
        if (!sameBytes(digest, incoming.digest)) {
          this.#failIncomingFile(payload.transferId, "SHA-256 integrity check failed");
          return;
        }
        this.#storeCompletedFile(payload.transferId, bytes);
        this.#incomingFiles.delete(payload.transferId);
        this.#updateFileTransfer(payload.transferId, {
          status: "COMPLETED",
          downloadAvailable: true,
        });
        this.#emit("FILE_TRANSFER_COMPLETED", {
          transferId: payload.transferId,
          filename: incoming.filename,
        });
      },
      (error) => this.#failIncomingFile(payload.transferId, errorText(error)),
    );
    return true;
  }

  #failIncomingFile(transferId: string, error: string): void {
    this.#incomingFiles.delete(transferId);
    this.#updateFileTransfer(transferId, { status: "FAILED", error });
    this.#emit("FILE_TRANSFER_FAILED", { transferId, error });
  }

  #updateFileTransfer(
    transferId: string,
    patch: Partial<BrowserFileTransfer>,
  ): void {
    const index = this.#fileTransfers.findIndex(
      (transfer) => transfer.transferId === transferId,
    );
    if (index < 0) return;
    this.#fileTransfers[index] = { ...this.#fileTransfers[index]!, ...patch };
    this.#emit("FILE_TRANSFER_PROGRESS", {
      transferId,
      status: this.#fileTransfers[index]!.status,
      progress: this.#fileTransfers[index]!.progress,
    });
  }

  #prependFileTransfer(transfer: BrowserFileTransfer): void {
    this.#fileTransfers.unshift(transfer);
    while (this.#fileTransfers.length > BROWSER_FILE_HISTORY_LIMIT) {
      const removed = this.#fileTransfers.pop();
      if (!removed) break;
      this.#completedFileData.delete(removed.transferId);
      const orderIndex = this.#completedFileOrder.indexOf(removed.transferId);
      if (orderIndex >= 0) this.#completedFileOrder.splice(orderIndex, 1);
    }
  }

  #storeCompletedFile(transferId: string, bytes: Uint8Array): void {
    this.#completedFileData.set(transferId, bytes);
    this.#completedFileOrder.push(transferId);
    let retainedBytes = [...this.#completedFileData.values()].reduce(
      (total, value) => total + value.byteLength,
      0,
    );
    while (retainedBytes > BROWSER_FILE_MEMORY_LIMIT) {
      const oldest = this.#completedFileOrder.shift();
      if (!oldest) break;
      const removed = this.#completedFileData.get(oldest);
      if (!removed) continue;
      this.#completedFileData.delete(oldest);
      retainedBytes -= removed.byteLength;
      this.#updateFileTransfer(oldest, { downloadAvailable: false });
    }
  }

  #recordTerminal(transmission: BrowserTransmission): void {
    if (
      this.#transmissions.some(
        (item) => item.transmissionId === transmission.transmissionId,
      )
    )
      return;
    this.#boundedPush(
      this.#transmissions,
      transmission,
      this.#config.transmissionHistoryLimit,
    );
    if (transmission.state === "DELIVERED") {
      this.#metrics.increment("delivered_transmissions");
      if (transmission.deliveryDurationMs !== null)
        this.#metrics.recordDelivery(
          transmission.deliveryDurationMs,
          transmission.rttMs !== null,
        );
    } else {
      this.#metrics.increment("failed_transmissions");
    }
    this.#emit(
      transmission.state === "DELIVERED"
        ? "TRANSMISSION_DELIVERED"
        : "TRANSMISSION_FAILED",
      {
        transmissionId: transmission.transmissionId,
        reason: transmission.completionReason,
      },
    );
    const waiter = this.#terminalWaiters.get(transmission.transmissionId);
    if (waiter) {
      this.#terminalWaiters.delete(transmission.transmissionId);
      waiter(transmission);
    }
  }

  #scheduleHeartbeat(generation: number, intervalMs: number): void {
    this.#clearHeartbeat();
    this.#heartbeatTimer = this.#config.scheduler.setTimeout(() => {
      if (!this.#isActiveGeneration(generation)) return;
      try {
        this.#sendHeartbeat();
      } catch (error) {
        this.#loseCurrentConnection(`heartbeat failed: ${errorText(error)}`);
        return;
      }
      this.#scheduleHeartbeat(generation, intervalMs);
    }, intervalMs);
  }

  #sendHeartbeat(): void {
    const session = this.#sessionState.session;
    if (!session) return;
    this.#sendText(
      encodeControl({
        type: "HEARTBEAT",
        request_id: generateUuid(),
        protocol_version: 1,
        session_id: session.sessionId,
        node_id: this.identity.nodeId,
        sent_monotonic_ms: Math.max(
          0,
          Math.floor(this.#config.scheduler.now()),
        ),
      }),
    );
    this.#emit("HEARTBEAT_SENT", {});
  }

  #scheduleTelemetry(generation: number): void {
    this.#clearTelemetry();
    this.#telemetryTimer = this.#config.scheduler.setTimeout(() => {
      if (!this.#isActiveGeneration(generation)) return;
      const socket = this.#socket;
      if (
        socket &&
        !this.#reliability.pending() &&
        socket.bufferedAmount <= this.#config.maxBufferedAmount
      ) {
        try {
          this.#sendText(
            buildTelemetryText({
              identity: this.identity,
              session: this.#sessionState.session!,
              processInstanceId: this.#processInstanceId,
              reportSequence: this.#telemetrySequence,
              metrics: this.#metrics.snapshot(),
              transmissions: this.#transmissions,
              fileTransfers: this.#fileTransfers,
              transmissionLimit: this.#config.telemetryTransmissionLimit,
            }),
          );
          this.#telemetrySequence += 1;
          this.#emit("TELEMETRY_SENT", {
            reportSequence: this.#telemetrySequence - 1,
          });
        } catch (error) {
          this.#emit("TELEMETRY_ERROR", { error: errorText(error) });
        }
      }
      this.#scheduleTelemetry(generation);
    }, this.#config.telemetryIntervalMs);
  }

  #sendText(text: string): void {
    const socket = this.#activeSocket();
    const size = textEncoder.encode(text).length;
    if (socket.bufferedAmount + size > this.#config.maxBufferedAmount)
      throw new BrowserAgentError("WebSocket bufferedAmount limit reached");
    socket.send(text);
  }

  #sendBinary(raw: Uint8Array): void {
    const socket = this.#activeSocket();
    if (socket.bufferedAmount + raw.byteLength > this.#config.maxBufferedAmount)
      throw new BrowserAgentError("WebSocket bufferedAmount limit reached");
    socket.send(raw);
  }

  #activeSocket(): BrowserWebSocketLike {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WEB_SOCKET_OPEN)
      throw new BrowserAgentDisconnectedError("Browser Agent is not connected");
    return socket;
  }

  #handleConnectionLost(generation: number, reason: string): void {
    if (generation !== this.#connectionGeneration) return;
    this.#stopSessionResources("session lost");
    this.#sessionState.lastError = reason;
    this.#settleConnectFailure(new BrowserAgentDisconnectedError(reason));
    if (this.#desiredConnection) {
      clearSession(
        this.#sessionState,
        BrowserAgentConnectionState.RECONNECTING,
        reason,
      );
      this.#scheduleReconnect();
    } else {
      clearSession(
        this.#sessionState,
        BrowserAgentConnectionState.DISCONNECTED,
        reason,
      );
    }
    this.#emit("CONNECTION_LOST", { reason });
  }

  #connectionFailed(generation: number, error: unknown): void {
    if (generation !== this.#connectionGeneration) return;
    this.#sessionState.lastError = errorText(error);
    this.#settleConnectFailure(error);
    const socket = this.#socket;
    if (socket && socket.readyState !== WEB_SOCKET_CLOSED) socket.close();
    if (!socket) this.#handleConnectionLost(generation, errorText(error));
  }

  #loseCurrentConnection(reason: string): void {
    const socket = this.#socket;
    if (!socket) return;
    this.#sessionState.lastError = reason;
    if (socket.readyState !== WEB_SOCKET_CLOSED)
      socket.close(1011, reason.slice(0, 123));
  }

  #scheduleReconnect(): void {
    if (this.#reconnectTimer !== null || !this.#desiredConnection) return;
    const delay = this.#reconnectDelayMs;
    this.#emit("RECONNECT_SCHEDULED", { delayMs: delay });
    this.#reconnectTimer = this.#config.scheduler.setTimeout(() => {
      this.#reconnectTimer = null;
      if (!this.#desiredConnection || this.#disposed) return;
      this.#openSocket(true);
    }, delay);
    this.#reconnectDelayMs = Math.min(
      delay * 2,
      this.#config.reconnectMaxDelayMs,
    );
  }

  #stopSessionResources(reason: string): void {
    this.#clearRegistrationTimer();
    this.#clearHeartbeat();
    this.#clearTelemetry();
    this.#discovery.stop();
    this.#peerDiscoveryState = "IDLE";
    this.#reliability.fail(reason);
    for (const transferId of [...this.#incomingFiles.keys()]) {
      this.#failIncomingFile(transferId, reason);
    }
    this.#receiver.clearSession();
    this.#peers = [];
    this.#handshakeRequestId = null;
    this.#sessionState.session = null;
  }

  #clearPendingTicket(): void {
    this.#pendingAdmissionTicket = null;
    this.#pendingAdmissionExpiresAt = null;
  }

  #isPendingTicketExpired(): boolean {
    return (
      this.#pendingAdmissionTicket !== null &&
      this.#pendingAdmissionExpiresAt !== null &&
      this.#config.scheduler.now() >= this.#pendingAdmissionExpiresAt
    );
  }

  #failAdmissionPermanently(error: unknown): void {
    const message = errorText(error);
    this.#desiredConnection = false;
    this.#clearPendingTicket();
    this.#stopSessionResources("admission rejected");
    clearSession(
      this.#sessionState,
      BrowserAgentConnectionState.DISCONNECTED,
      message,
    );
    this.#emit("ADMISSION_FAILED", { error: message, permanent: true });
    this.#settleConnectFailure(error);
  }

  #discoveryUrl(): string | null {
    return this.#serverRestUrl ? `${this.#serverRestUrl}/nodes` : null;
  }

  #clearRegistrationTimer(): void {
    if (this.#registrationTimer !== null)
      this.#config.scheduler.clearTimeout(this.#registrationTimer);
    this.#registrationTimer = null;
  }

  #clearHeartbeat(): void {
    if (this.#heartbeatTimer !== null)
      this.#config.scheduler.clearTimeout(this.#heartbeatTimer);
    this.#heartbeatTimer = null;
  }

  #clearTelemetry(): void {
    if (this.#telemetryTimer !== null)
      this.#config.scheduler.clearTimeout(this.#telemetryTimer);
    this.#telemetryTimer = null;
  }

  #clearReconnect(): void {
    if (this.#reconnectTimer !== null)
      this.#config.scheduler.clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
  }

  #settleConnectSuccess(): void {
    this.#resolveConnect?.(this.getSnapshot());
    this.#connectPromise = null;
    this.#resolveConnect = null;
    this.#rejectConnect = null;
  }

  #settleConnectFailure(error: unknown): void {
    this.#rejectConnect?.(error);
    this.#connectPromise = null;
    this.#resolveConnect = null;
    this.#rejectConnect = null;
  }

  #emit(type: string, details: Readonly<Record<string, unknown>>): void {
    const event: BrowserAgentEvent = Object.freeze({
      sequence: this.#eventSequence++,
      type,
      timestamp: this.#config.scheduler.now(),
      details: Object.freeze({ ...details }),
    });
    this.#boundedPush(this.#events, event, this.#config.eventHistoryLimit);
    if (this.#subscribers.size === 0) return;
    const snapshot = this.getSnapshot();
    for (const subscriber of [...this.#subscribers]) {
      try {
        subscriber(snapshot, event);
      } catch {
        // Subscriber failures must not affect protocol state.
      }
    }
  }

  #boundedPush<T>(values: T[], value: T, limit: number): void {
    values.push(value);
    if (values.length > limit) values.splice(0, values.length - limit);
  }

  #allocateSequence(): number {
    const allocated = this.#sequenceNumber;
    this.#sequenceNumber = (this.#sequenceNumber + 1) >>> 0;
    return allocated;
  }

  #assertConnected(): void {
    this.#assertUsable();
    if (
      this.#sessionState.connectionState !==
        BrowserAgentConnectionState.CONNECTED ||
      !this.#sessionState.session
    )
      throw new BrowserAgentDisconnectedError("Browser Agent is not connected");
  }

  #assertUsable(): void {
    if (this.#disposed)
      throw new BrowserAgentError("Browser Agent is disposed");
  }

  #isCurrent(socket: BrowserWebSocketLike, generation: number): boolean {
    return this.#socket === socket && this.#connectionGeneration === generation;
  }

  #isActiveGeneration(generation: number): boolean {
    return (
      generation === this.#connectionGeneration &&
      this.#desiredConnection &&
      this.#sessionState.connectionState ===
        BrowserAgentConnectionState.CONNECTED
    );
  }

  #discoveryConfig(): ResolvedBrowserAgentConfig {
    return new Proxy(this.#config, {
      get: (target, property, receiver) =>
        property === "serverRestUrl"
          ? this.#serverRestUrl
          : Reflect.get(target, property, receiver),
    });
  }

  #installLifecycleListeners(): void {
    if (typeof document !== "undefined") {
      this.#visibilityHandler = () => {
        if (document.visibilityState !== "visible" || !this.#desiredConnection)
          return;
        if (
          this.#sessionState.connectionState ===
          BrowserAgentConnectionState.CONNECTED
        ) {
          try {
            this.#sendHeartbeat();
          } catch (error) {
            this.#loseCurrentConnection(
              `resume heartbeat failed: ${errorText(error)}`,
            );
          }
          const sessionId = this.#sessionState.session?.sessionId;
          if (sessionId)
            void this.#discovery.refresh(sessionId).then(
              (peers) => {
                if (this.#sessionState.session?.sessionId === sessionId) {
                  this.#peers = peers;
                  this.#peerDiscoveryState = "AVAILABLE";
                  this.#peerDiscoveryError = null;
                  this.#peerDiscoveryLastSuccessAt =
                    this.#config.scheduler.now();
                  this.#emit("PEERS_UPDATED", { count: peers.length });
                }
              },
              (error) => {
                this.#peerDiscoveryState = "ERROR";
                this.#peerDiscoveryError = errorText(error);
                this.#emit("PEER_DISCOVERY_ERROR", {
                  error: this.#peerDiscoveryError,
                  url: this.#discoveryUrl(),
                });
              },
            );
        } else if (
          !this.#socket &&
          this.#reconnectTimer === null &&
          this.#refreshingAdmissionGeneration !== this.#connectionGeneration
        ) {
          this.#reconnectDelayMs = this.#config.reconnectInitialDelayMs;
          this.#scheduleReconnect();
        }
      };
      document.addEventListener("visibilitychange", this.#visibilityHandler);
    }
    if (typeof window !== "undefined") {
      this.#pageHideHandler = () => void this.dispose();
      window.addEventListener("pagehide", this.#pageHideHandler);
    }
  }

  #removeLifecycleListeners(): void {
    if (this.#visibilityHandler && typeof document !== "undefined")
      document.removeEventListener("visibilitychange", this.#visibilityHandler);
    if (this.#pageHideHandler && typeof window !== "undefined")
      window.removeEventListener("pagehide", this.#pageHideHandler);
    this.#visibilityHandler = null;
    this.#pageHideHandler = null;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function binaryMessage(data: unknown): Promise<Uint8Array> {
  if (isUint8Array(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Object.prototype.toString.call(data) === "[object ArrayBuffer]")
    return new Uint8Array(data as ArrayBuffer);
  if (typeof Blob !== "undefined" && data instanceof Blob)
    return new Uint8Array(await data.arrayBuffer());
  throw new TypeError(
    "binary WebSocket message must be ArrayBuffer, Blob, or Uint8Array",
  );
}
