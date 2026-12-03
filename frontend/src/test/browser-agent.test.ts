import { describe, expect, it, vi } from "vitest";

import {
  BrowserAgentConnectionState,
  BrowserAgentBusyError,
  BrowserAgentEngine,
  BrowserAgentRegistrationError,
  PeerDiscovery,
  createBrowserAgentIdentity,
  createEphemeralBrowserIdentity,
  resolveBrowserAgentConfig,
  sha256Bytes,
  sha256Portable,
  type BrowserAgentConfig,
  type BrowserAgentPeer,
  type BrowserWebSocketLike,
  type TimerScheduler,
} from "../lib/browser-agent";
import {
  FrameType,
  buildAckFrame,
  decodeAckPayload,
  decodeControl,
  decodeFrame,
  encodeControl,
  encodeForwardingEnvelope,
  encodeFileChunkPayload,
  encodeFileEndPayload,
  encodeFileStartPayload,
  encodeFrame,
  macToBytes,
} from "../lib/nfp";

const SESSION_A = "10000000-0000-4000-8000-000000000001";
const SESSION_A_2 = "10000000-0000-4000-8000-000000000002";
const SESSION_B = "20000000-0000-4000-8000-000000000001";
const MAC_A = "02:4E:46:00:00:01";
const MAC_B = "02:4E:46:00:00:02";

class FakeScheduler implements TimerScheduler {
  #now = 0;
  #nextId = 1;
  readonly #tasks = new Map<
    number,
    { deadline: number; callback: () => void }
  >();

  now(): number {
    return this.#now;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.#nextId++;
    this.#tasks.set(id, { deadline: this.#now + delayMs, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") this.#tasks.delete(handle);
  }

  advance(milliseconds: number): void {
    const target = this.#now + milliseconds;
    while (true) {
      const next = [...this.#tasks.entries()]
        .filter(([, task]) => task.deadline <= target)
        .sort(
          ([leftId, left], [rightId, right]) =>
            left.deadline - right.deadline || leftId - rightId,
        )[0];
      if (!next) break;
      const [id, task] = next;
      this.#tasks.delete(id);
      this.#now = task.deadline;
      task.callback();
    }
    this.#now = target;
  }

  pendingCount(): number {
    return this.#tasks.size;
  }
}

class FakeWebSocket implements BrowserWebSocketLike {
  binaryType: BinaryType = "blob";
  readyState = 0;
  bufferedAmount = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly sent: Array<string | Uint8Array> = [];

  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
    if (this.readyState !== 1) throw new Error("socket is not open");
    if (typeof data === "string") {
      this.sent.push(data);
      return;
    }
    if (data instanceof Blob) throw new Error("tests do not send Blob values");
    const view = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    this.sent.push(view.slice());
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  message(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent<unknown>);
  }

  fail(): void {
    this.onerror?.(new Event("error"));
  }
}

interface TestRig {
  engine: BrowserAgentEngine;
  scheduler: FakeScheduler;
  sockets: FakeWebSocket[];
  peer: BrowserAgentPeer;
}

function createRig(overrides: Partial<BrowserAgentConfig> = {}): TestRig {
  const scheduler = new FakeScheduler();
  const sockets: FakeWebSocket[] = [];
  const peer: BrowserAgentPeer = {
    sessionId: SESSION_B,
    nodeId: "NATIVE-B",
    virtualMac: MAC_B,
    vlanId: 10,
    status: "online",
  };
  const fetchMock = async () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({
        nodes: [
          serverNode(SESSION_A, "BROWSER-A", MAC_A, 10),
          serverNode(SESSION_B, peer.nodeId, peer.virtualMac, peer.vlanId),
        ],
      }),
    }) as Response;
  const engine = new BrowserAgentEngine(
    createBrowserAgentIdentity("BROWSER-A", MAC_A),
    {
      serverWebSocketUrl: "ws://127.0.0.1:8000/ws",
      serverRestUrl: "http://127.0.0.1:8000",
      scheduler,
      fetch: fetchMock,
      webSocketFactory: () => {
        const socket = new FakeWebSocket();
        sockets.push(socket);
        return socket;
      },
      ackTimeoutMs: 100,
      maxRetransmissions: 3,
      reconnectInitialDelayMs: 50,
      reconnectMaxDelayMs: 200,
      discoveryIntervalMs: 10_000,
      discoveryTimeoutMs: 500,
      telemetryIntervalMs: 1_000,
      ...overrides,
    },
  );
  return { engine, scheduler, sockets, peer };
}

function serverNode(
  sessionId: string,
  nodeId: string,
  virtualMac: string,
  vlanId: number,
) {
  return {
    session_id: sessionId,
    node_id: nodeId,
    virtual_mac: virtualMac,
    vlan_id: vlanId,
    remote_ip: "127.0.0.1",
    status: "online",
    connected_monotonic: 1,
    last_heartbeat_monotonic: 1,
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

async function connectRig(
  rig: TestRig,
  sessionId = SESSION_A,
): Promise<FakeWebSocket> {
  const connected = rig.engine.connect();
  const socket = rig.sockets.at(-1)!;
  socket.open();
  const hello = decodeControl(
    socket.sent.find((item) => typeof item === "string") as string,
  );
  if (hello.type !== "HELLO") throw new Error("HELLO was not sent");
  socket.message(
    encodeControl({
      type: "HELLO_ACK",
      request_id: hello.request_id,
      protocol_version: 1,
      session_id: sessionId,
      node_id: "BROWSER-A",
      virtual_mac: MAC_A,
      vlan_id: 10,
      heartbeat_interval_s: 5,
      offline_timeout_s: 15,
    }),
  );
  await connected;
  await flush();
  return socket;
}

function lastDataFrame(socket: FakeWebSocket) {
  const raw = [...socket.sent]
    .reverse()
    .find((item): item is Uint8Array => item instanceof Uint8Array);
  if (!raw) throw new Error("binary frame was not sent");
  return { raw, frame: decodeFrame(raw) };
}

function deliverAck(
  socket: FakeWebSocket,
  original: ReturnType<typeof decodeFrame>,
  options: { envelopeOrigin?: string; payloadSession?: string } = {},
): void {
  const ack = buildAckFrame(original, options.payloadSession ?? SESSION_A);
  socket.message(
    encodeForwardingEnvelope({
      originSessionId: options.envelopeOrigin ?? SESSION_B,
      frameBytes: encodeFrame(ack),
    }).buffer,
  );
}

function incomingData(
  text: string,
  sequenceNumber = 7,
  destinationMac = MAC_A,
  vlanId = 10,
): Uint8Array {
  const frame = encodeFrame({
    sourceMac: macToBytes(MAC_B),
    destinationMac: macToBytes(destinationMac),
    vlanId,
    sequenceNumber,
    frameType: FrameType.DATA,
    payload: new TextEncoder().encode(text),
  });
  return encodeForwardingEnvelope({
    originSessionId: SESSION_B,
    frameBytes: frame,
  });
}

describe("Browser Agent connection lifecycle", () => {
  it("binds classroom admission metadata to HELLO without exposing it in snapshots", async () => {
    const ticket = "a".repeat(43);
    const rig = createRig({ admissionTicket: ticket });
    const connecting = rig.engine.connect();
    const socket = rig.sockets[0]!;
    socket.open();
    const hello = decodeControl(socket.sent[0] as string);
    expect(hello).toMatchObject({
      type: "HELLO",
      client_type: "browser",
      admission_ticket: ticket,
    });
    expect(JSON.stringify(rig.engine.getSnapshot())).not.toContain(ticket);
    socket.close(1000, "test complete");
    await expect(connecting).rejects.toBeDefined();
    await rig.engine.dispose();
  });

  it("requests a fresh admission ticket on reconnect instead of reusing a consumed ticket", async () => {
    const firstTicket = "a".repeat(43);
    const secondTicket = "b".repeat(43);
    const requests = vi.fn(async () => ({
      ticket: secondTicket,
      expiresInSeconds: 60,
    }));
    const rig = createRig({
      admissionTicket: firstTicket,
      admissionTicketExpiresInMs: 60_000,
      requestAdmissionTicket: requests,
    });
    const firstSocket = await connectRig(rig);
    expect(decodeControl(firstSocket.sent[0] as string)).toMatchObject({
      type: "HELLO",
      admission_ticket: firstTicket,
    });
    firstSocket.close(1006, "lost");
    rig.scheduler.advance(50);
    await flush();
    expect(requests).toHaveBeenCalledTimes(1);
    const replacement = rig.sockets[1]!;
    replacement.open();
    const reconnectHello = decodeControl(replacement.sent[0] as string);
    expect(reconnectHello).toMatchObject({
      type: "HELLO",
      admission_ticket: secondTicket,
    });
    expect(JSON.stringify(rig.engine.getSnapshot())).not.toContain(secondTicket);
    await rig.engine.dispose();
  });

  it("discards an expired initial ticket and requests a new admission before HELLO", async () => {
    const expiredTicket = "c".repeat(43);
    const freshTicket = "d".repeat(43);
    const requests = vi.fn(async () => ({
      ticket: freshTicket,
      expiresInSeconds: 60,
    }));
    const rig = createRig({
      admissionTicket: expiredTicket,
      admissionTicketExpiresInMs: 1_000,
      requestAdmissionTicket: requests,
    });
    rig.scheduler.advance(1_000);
    const connecting = rig.engine.connect();
    await flush();
    expect(requests).toHaveBeenCalledTimes(1);
    const socket = rig.sockets[0]!;
    socket.open();
    const hello = decodeControl(socket.sent[0] as string);
    expect(hello).toMatchObject({
      type: "HELLO",
      admission_ticket: freshTicket,
    });
    socket.message(
      encodeControl({
        type: "HELLO_ACK",
        request_id: hello.request_id,
        protocol_version: 1,
        session_id: SESSION_A,
        node_id: "BROWSER-A",
        virtual_mac: MAC_A,
        vlan_id: 10,
        heartbeat_interval_s: 5,
        offline_timeout_s: 15,
      }),
    );
    await expect(connecting).resolves.toMatchObject({
      connectionState: BrowserAgentConnectionState.CONNECTED,
    });
    await rig.engine.dispose();
  });

  it("stops reconnecting when ticket refresh fails with HTTP 403", async () => {
    const firstTicket = "e".repeat(43);
    const requests = vi.fn(async () => {
      throw Object.assign(new Error("invalid classroom admission code"), {
        status: 403,
      });
    });
    const rig = createRig({
      admissionTicket: firstTicket,
      admissionTicketExpiresInMs: 60_000,
      requestAdmissionTicket: requests,
    });
    const socket = await connectRig(rig);
    socket.close(1006, "lost");
    rig.scheduler.advance(50);
    await flush();
    expect(requests).toHaveBeenCalledTimes(1);
    expect(rig.sockets).toHaveLength(1);
    expect(rig.engine.getSnapshot().connectionState).toBe(
      BrowserAgentConnectionState.DISCONNECTED,
    );
    expect(rig.engine.getSnapshot().lastError).toBe(
      "invalid classroom admission code",
    );
    await rig.engine.dispose();
  });

  it("rejects an expired static ticket without sending it in HELLO", async () => {
    const expiredTicket = "f".repeat(43);
    const rig = createRig({
      admissionTicket: expiredTicket,
      admissionTicketExpiresInMs: 500,
    });
    rig.scheduler.advance(500);
    await expect(rig.engine.connect()).rejects.toBeInstanceOf(
      BrowserAgentRegistrationError,
    );
    expect(rig.sockets).toHaveLength(0);
    expect(rig.engine.getSnapshot().lastError).toBe("admission ticket expired");
    await rig.engine.dispose();
  });

  it("discovers peers with the real Server /nodes contract using bound browser fetch", async () => {
    const scheduler = new FakeScheduler();
    const updates: (readonly BrowserAgentPeer[])[] = [];
    const errors: unknown[] = [];
    const serverFetch = function (this: unknown): Promise<Response> {
      if (this !== globalThis)
        throw new TypeError("Failed to execute 'fetch': Illegal invocation");
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          nodes: [
            serverNode(SESSION_A, "BROWSER-A", MAC_A, 10),
            serverNode(SESSION_B, "NATIVE-B", MAC_B, 10),
          ],
        }),
      } as Response);
    };
    vi.stubGlobal("fetch", serverFetch);
    try {
      const config = resolveBrowserAgentConfig({
        serverRestUrl: "http://127.0.0.1:8000",
        scheduler,
      });
      const discovery = new PeerDiscovery(
        config,
        (peers) => updates.push(peers),
        (error) => errors.push(error),
      );
      discovery.start(SESSION_A);
      await flush();

      expect(errors).toEqual([]);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toEqual([
        {
          sessionId: SESSION_B,
          nodeId: "NATIVE-B",
          virtualMac: MAC_B,
          vlanId: 10,
          status: "online",
        },
      ]);
      discovery.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("exposes peer discovery failures in the engine snapshot", async () => {
    const rig = createRig({
      fetch: async () => {
        throw new TypeError("blocked by browser origin policy");
      },
    });
    await connectRig(rig);

    expect(rig.engine.getSnapshot().peerDiscovery).toEqual({
      state: "ERROR",
      url: "http://127.0.0.1:8000/nodes",
      lastError: "blocked by browser origin policy",
      lastSuccessAt: null,
    });
    expect(
      rig.engine
        .getSnapshot()
        .events.some((event) => event.type === "PEER_DISCOVERY_ERROR"),
    ).toBe(true);
    await rig.engine.dispose();
  });

  it("creates independent ephemeral identities for separate tabs", () => {
    const first = createEphemeralBrowserIdentity("CLASSROOM");
    const second = createEphemeralBrowserIdentity("CLASSROOM");
    expect(first.instanceId).not.toBe(second.instanceId);
    expect(first.nodeId).not.toBe(second.nodeId);
    expect(first.virtualMac).not.toBe(second.virtualMac);
  });

  it("sends HELLO, validates HELLO_ACK, and starts heartbeat", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    const snapshot = rig.engine.getSnapshot();
    expect(snapshot.connectionState).toBe(
      BrowserAgentConnectionState.CONNECTED,
    );
    expect(snapshot.session?.sessionId).toBe(SESSION_A);
    expect(snapshot.session?.vlanId).toBe(10);
    expect(snapshot.peerDiscovery).toEqual({
      state: "AVAILABLE",
      url: "http://127.0.0.1:8000/nodes",
      lastError: null,
      lastSuccessAt: 0,
    });
    rig.scheduler.advance(5_000);
    const heartbeat = socket.sent
      .filter((item): item is string => typeof item === "string")
      .map(decodeControl)
      .find((item) => item.type === "HEARTBEAT");
    expect(heartbeat?.type).toBe("HEARTBEAT");
    await rig.engine.dispose();
  });

  it("rejects a handshake ERROR without accepting a session", async () => {
    const rig = createRig();
    const connecting = rig.engine.connect();
    const socket = rig.sockets[0]!;
    socket.open();
    const hello = decodeControl(socket.sent[0] as string);
    socket.message(
      encodeControl({
        type: "ERROR",
        request_id: hello.request_id,
        protocol_version: 1,
        code: "DUPLICATE_IDENTITY",
        message: "already online",
      }),
    );
    await expect(connecting).rejects.toBeInstanceOf(
      BrowserAgentRegistrationError,
    );
    expect(rig.engine.getSnapshot().session).toBeNull();
    await rig.engine.dispose();
  });

  it("fails registration when HELLO_ACK does not arrive", async () => {
    const rig = createRig({ registrationTimeoutMs: 250 });
    const connecting = rig.engine.connect();
    rig.sockets[0]!.open();
    rig.scheduler.advance(250);
    await expect(connecting).rejects.toBeInstanceOf(
      BrowserAgentRegistrationError,
    );
    expect(rig.engine.getSnapshot().session).toBeNull();
    await rig.engine.dispose();
  });

  it("closes immediately when HELLO_ACK has an incompatible identity", async () => {
    const rig = createRig();
    const connecting = rig.engine.connect();
    const socket = rig.sockets[0]!;
    socket.open();
    const hello = decodeControl(socket.sent[0] as string);
    socket.message(
      encodeControl({
        type: "HELLO_ACK",
        request_id: hello.request_id,
        protocol_version: 1,
        session_id: SESSION_A,
        node_id: "DIFFERENT-NODE",
        virtual_mac: MAC_A,
        vlan_id: 10,
        heartbeat_interval_s: 5,
        offline_timeout_s: 15,
      }),
    );
    await expect(connecting).rejects.toBeInstanceOf(
      BrowserAgentRegistrationError,
    );
    expect(socket.readyState).toBe(3);
    expect(rig.engine.getSnapshot().session).toBeNull();
    await rig.engine.dispose();
  });

  it("reconnects with a new session and ignores callbacks from the old socket", async () => {
    const rig = createRig();
    const oldSocket = await connectRig(rig);
    const staleMessage = oldSocket.onmessage;
    oldSocket.close(1006, "lost");
    expect(rig.engine.getSnapshot().connectionState).toBe(
      BrowserAgentConnectionState.RECONNECTING,
    );
    rig.scheduler.advance(50);
    const replacement = rig.sockets[1]!;
    replacement.open();
    const hello = decodeControl(replacement.sent[0] as string);
    replacement.message(
      encodeControl({
        type: "HELLO_ACK",
        request_id: hello.request_id,
        protocol_version: 1,
        session_id: SESSION_A_2,
        node_id: "BROWSER-A",
        virtual_mac: MAC_A,
        vlan_id: 10,
        heartbeat_interval_s: 5,
        offline_timeout_s: 15,
      }),
    );
    staleMessage?.({
      data: encodeControl({
        type: "CONTROL",
        request_id: SESSION_B,
        protocol_version: 1,
        session_id: SESSION_A,
        action: "VLAN_ASSIGN",
        target: "BROWSER-A",
        parameters: { vlan_id: 20 },
      }),
    } as MessageEvent<unknown>);
    expect(rig.engine.getSnapshot().session).toMatchObject({
      sessionId: SESSION_A_2,
      vlanId: 10,
    });
    await rig.engine.dispose();
  });
});

describe("Browser Agent Stop-and-Wait", () => {
  it("enforces one pending frame and the UTF-8 byte limit", async () => {
    const limited = createRig({ maximumMessagePayload: 4 });
    await connectRig(limited);
    expect(() => limited.engine.sendMessage(MAC_B, "ééé")).toThrow(
      "UTF-8 message exceeds 4 bytes",
    );
    limited.engine.sendMessage(MAC_B, "four");
    expect(() => limited.engine.sendMessage(MAC_B, "busy")).toThrow(
      BrowserAgentBusyError,
    );
    await limited.engine.dispose();
  });

  it("delivers a normal outgoing DATA only after a valid ACK", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    const pending = rig.engine.sendMessage(MAC_B, "hello native");
    expect(pending.state).toBe("WAITING_ACK");
    const { frame } = lastDataFrame(socket);
    deliverAck(socket, frame);
    await flush();
    const snapshot = rig.engine.getSnapshot();
    expect(snapshot.pendingTransmission).toBeNull();
    expect(snapshot.transmissions[0]?.state).toBe("DELIVERED");
    expect(snapshot.metrics.delivered_transmissions).toBe(1);
    await rig.engine.dispose();
  });

  it("rejects ACK with the wrong envelope origin or payload session", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    rig.engine.sendMessage(MAC_B, "validate ack");
    const { frame } = lastDataFrame(socket);
    deliverAck(socket, frame, { envelopeOrigin: SESSION_A_2 });
    deliverAck(socket, frame, { payloadSession: SESSION_A_2 });
    await flush();
    expect(rig.engine.getSnapshot().pendingTransmission).not.toBeNull();
    expect(rig.engine.getSnapshot().metrics.rejected_acks).toBe(2);
    await rig.engine.dispose();
  });

  it("retransmits the identical bytes after timeout", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    rig.engine.sendMessage(MAC_B, "retry me");
    const first = lastDataFrame(socket).raw;
    rig.scheduler.advance(100);
    const binaries = socket.sent.filter(
      (item): item is Uint8Array => item instanceof Uint8Array,
    );
    expect(Array.from(binaries.at(-1)!)).toEqual(Array.from(first));
    expect(rig.engine.getSnapshot().pendingTransmission).toMatchObject({
      state: "WAITING_ACK",
      attemptCount: 2,
      retryCount: 1,
    });
    await rig.engine.dispose();
  });

  it("fails once after retry exhaustion", async () => {
    const rig = createRig();
    await connectRig(rig);
    rig.engine.sendMessage(MAC_B, "will fail");
    rig.scheduler.advance(400);
    const snapshot = rig.engine.getSnapshot();
    expect(snapshot.pendingTransmission).toBeNull();
    expect(snapshot.transmissions).toHaveLength(1);
    expect(snapshot.transmissions[0]).toMatchObject({
      state: "FAILED",
      attemptCount: 4,
      retryCount: 3,
    });
    expect(snapshot.metrics.failed_transmissions).toBe(1);
    await rig.engine.dispose();
  });

  it("resolves an ACK/timeout race with one terminal record", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    rig.engine.sendMessage(MAC_B, "race");
    const { frame } = lastDataFrame(socket);
    rig.scheduler.advance(99);
    deliverAck(socket, frame);
    await flush();
    rig.scheduler.advance(1_000);
    expect(rig.engine.getSnapshot().transmissions).toHaveLength(1);
    expect(rig.engine.getSnapshot().transmissions[0]?.state).toBe("DELIVERED");
    await rig.engine.dispose();
  });

  it("fails WAITING_ACK when the session disconnects", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    rig.engine.sendMessage(MAC_B, "disconnect");
    socket.close(1006, "lost");
    expect(rig.engine.getSnapshot().transmissions[0]).toMatchObject({
      state: "FAILED",
      completionReason: "session lost",
    });
    await rig.engine.dispose();
  });
});

describe("Browser Agent receiving path", () => {
  it("delivers DATA once and re-ACKs its duplicate", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    const incoming = incomingData("one delivery");
    socket.message(incoming.buffer);
    socket.message(incoming.buffer);
    await flush();
    const snapshot = rig.engine.getSnapshot();
    expect(snapshot.receivedMessages).toHaveLength(1);
    expect(snapshot.receivedMessages[0]?.text).toBe("one delivery");
    expect(snapshot.metrics.duplicate_frames).toBe(1);
    const acknowledgements = socket.sent
      .filter((item): item is Uint8Array => item instanceof Uint8Array)
      .map(decodeFrame)
      .filter((frame) => frame.frameType === FrameType.ACK);
    expect(acknowledgements).toHaveLength(2);
    expect(decodeAckPayload(acknowledgements[0]!.payload).sessionId).toBe(
      SESSION_B,
    );
    await rig.engine.dispose();
  });

  it("drops CRC corruption without ACK", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    const corrupt = incomingData("corrupt").slice();
    const payloadOffset = 19 + 24;
    corrupt[payloadOffset] = corrupt[payloadOffset]! ^ 1;
    const before = socket.sent.length;
    socket.message(corrupt.buffer);
    await flush();
    expect(rig.engine.getSnapshot().metrics.crc_errors).toBe(1);
    expect(socket.sent).toHaveLength(before);
    await rig.engine.dispose();
  });

  it("accepts and ACKs the start of a browser file transfer", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    const fileFrame = encodeFrame({
      sourceMac: macToBytes(MAC_B),
      destinationMac: macToBytes(MAC_A),
      vlanId: 10,
      sequenceNumber: 22,
      frameType: FrameType.FILE_START,
      payload: encodeFileStartPayload({
        transferId: "30000000-0000-4000-8000-000000000001",
        filename: "demo.txt",
        totalSize: 4n,
        chunkSize: 4,
        totalChunks: 1,
        sha256Digest: new Uint8Array(32),
      }),
    });
    const envelope = encodeForwardingEnvelope({
      originSessionId: SESSION_B,
      frameBytes: fileFrame,
    });
    const before = socket.sent.length;
    socket.message(envelope.buffer);
    await flush();
    const snapshot = rig.engine.getSnapshot();
    expect(socket.sent).toHaveLength(before + 1);
    expect(snapshot.receivedMessages).toHaveLength(0);
    expect(snapshot.fileTransfers[0]).toMatchObject({
      filename: "demo.txt",
      status: "RECEIVING",
      direction: "incoming",
    });
    await rig.engine.dispose();
  });

  it("reassembles, verifies and exposes a received browser file", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    const transferId = "30000000-0000-4000-8000-000000000002";
    const data = new TextEncoder().encode("demo");
    const digest = await sha256Bytes(data);
    const incomingFileFrame = (sequenceNumber: number, frameType: FrameType, payload: Uint8Array) =>
      encodeForwardingEnvelope({
        originSessionId: SESSION_B,
        frameBytes: encodeFrame({
          sourceMac: macToBytes(MAC_B),
          destinationMac: macToBytes(MAC_A),
          vlanId: 10,
          sequenceNumber,
          frameType,
          payload,
        }),
      });
    socket.message(
      incomingFileFrame(
        30,
        FrameType.FILE_START,
        encodeFileStartPayload({
          transferId,
          filename: "demo.txt",
          totalSize: 4n,
          chunkSize: 4,
          totalChunks: 1,
          sha256Digest: digest,
        }),
      ).buffer,
    );
    socket.message(
      incomingFileFrame(
        31,
        FrameType.FILE_CHUNK,
        encodeFileChunkPayload({ transferId, chunkIndex: 0, data }),
      ).buffer,
    );
    socket.message(
      incomingFileFrame(
        32,
        FrameType.FILE_END,
        encodeFileEndPayload({
          transferId,
          totalSize: 4n,
          totalChunks: 1,
          sha256Digest: digest,
        }),
      ).buffer,
    );
    await vi.waitFor(() => {
      expect(rig.engine.getSnapshot().fileTransfers[0]).toMatchObject({
        status: "COMPLETED",
        progress: 100,
        downloadAvailable: true,
      });
    });
    const downloaded = rig.engine.downloadFile(transferId);
    expect(downloaded.filename).toBe("demo.txt");
    const downloadedBytes = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () =>
        reject(reader.error ?? new Error("failed to read downloaded Blob"));
      reader.onload = () => {
        if (!(reader.result instanceof ArrayBuffer)) {
          reject(new TypeError("downloaded Blob did not produce an ArrayBuffer"));
          return;
        }
        resolve(new Uint8Array(reader.result));
      };
      reader.readAsArrayBuffer(downloaded.blob);
    });
    expect(Array.from(downloadedBytes)).toEqual(Array.from(data));
    await rig.engine.dispose();
  });

  it("matches independent SHA-256 vectors without requiring WebCrypto", async () => {
    const hexadecimal = (value: Uint8Array) =>
      [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(hexadecimal(await sha256Bytes(new Uint8Array()))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(hexadecimal(await sha256Bytes(new TextEncoder().encode("abc")))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(hexadecimal(sha256Portable(new TextEncoder().encode("abc")))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("filters destination and VLAN mismatches without delivery", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    socket.message(incomingData("wrong mac", 1, MAC_B).buffer);
    socket.message(incomingData("wrong vlan", 2, MAC_A, 20).buffer);
    await flush();
    expect(rig.engine.getSnapshot().receivedMessages).toHaveLength(0);
    expect(rig.engine.getSnapshot().metrics.filtered_frames).toBe(2);
    await rig.engine.dispose();
  });

  it("sends an incoming ACK while its own outgoing frame is pending", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    rig.engine.sendMessage(MAC_B, "A to B pending");
    const outgoing = lastDataFrame(socket).frame;
    socket.message(incomingData("B to A simultaneous").buffer);
    await flush();
    expect(rig.engine.getSnapshot().pendingTransmission).not.toBeNull();
    expect(rig.engine.getSnapshot().receivedMessages[0]?.text).toBe(
      "B to A simultaneous",
    );
    deliverAck(socket, outgoing);
    await flush();
    expect(rig.engine.getSnapshot().transmissions[0]?.state).toBe("DELIVERED");
    await rig.engine.dispose();
  });

  it("fails a pending transmission when VLAN assignment changes", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    rig.engine.sendMessage(MAC_B, "vlan race");
    socket.message(
      encodeControl({
        type: "CONTROL",
        request_id: SESSION_B,
        protocol_version: 1,
        session_id: SESSION_A,
        action: "VLAN_ASSIGN",
        target: "BROWSER-A",
        parameters: { vlan_id: 20 },
      }),
    );
    expect(rig.engine.getSnapshot().session?.vlanId).toBe(20);
    expect(rig.engine.getSnapshot().transmissions[0]).toMatchObject({
      state: "FAILED",
      completionReason: "VLAN changed during transmission",
    });
    await rig.engine.dispose();
  });
});

describe("Browser Agent telemetry and cleanup", () => {
  it("emits privacy-preserving TELEMETRY v1", async () => {
    const rig = createRig();
    const socket = await connectRig(rig);
    rig.engine.sendMessage(MAC_B, "private browser payload");
    deliverAck(socket, lastDataFrame(socket).frame);
    await flush();
    rig.scheduler.advance(1_000);
    const telemetry = socket.sent
      .filter((item): item is string => typeof item === "string")
      .map(decodeControl)
      .find((item) => item.type === "TELEMETRY");
    expect(telemetry).toMatchObject({
      type: "TELEMETRY",
      schema_version: 1,
      session_id: SESSION_A,
      report_sequence: 0,
    });
    if (telemetry?.type !== "TELEMETRY") throw new Error("telemetry missing");
    expect(telemetry.transmissions).toHaveLength(1);
    expect(telemetry.transmissions[0]).toMatchObject({
      source_mac: MAC_A,
      destination_mac: MAC_B,
      state: "delivered",
      attempt_count: 1,
      retry_count: 0,
    });
    const serialized = JSON.stringify(telemetry);
    expect(serialized).not.toContain("payload_text");
    expect(serialized).not.toContain("private browser payload");
    await rig.engine.dispose();
  });

  it("dispose is idempotent and leaves no scheduled work", async () => {
    const rig = createRig();
    await connectRig(rig);
    await Promise.all([rig.engine.dispose(), rig.engine.dispose()]);
    await rig.engine.dispose();
    await flush();
    expect(rig.engine.getSnapshot().connectionState).toBe(
      BrowserAgentConnectionState.DISCONNECTED,
    );
    expect(rig.scheduler.pendingCount()).toBe(0);
  });
});
