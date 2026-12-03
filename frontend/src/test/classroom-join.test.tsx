import { within } from "@testing-library/react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { JoinNetwork } from "@/features/classroom/join-network";
import { BrowserChatStorage } from "@/lib/browser-agent/chat-storage";
import {
  FrameType,
  buildAckFrame,
  decodeControl,
  decodeFrame,
  encodeControl,
  encodeForwardingEnvelope,
  encodeFrame,
  macToBytes,
} from "@/lib/nfp";
import {
  BrowserAgentConnectionState,
  createBrowserAgentIdentity,
} from "@/lib/browser-agent";

function createTestIndexedDb() {
  const databases = new Map<
    string,
    {
      version: number;
      stores: Map<
        string,
        {
          keyPath: string;
          indexes: Map<string, string>;
          records: Map<string, Record<string, unknown>>;
        }
      >;
    }
  >();
  let txChain = Promise.resolve();
  let failPut: ((storeName: string, value: Record<string, unknown>) => Error | null) | null =
    null;

  function cloneValue<T>(value: T): T {
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Blob) return value;
    if (Array.isArray(value)) {
      return value.map((item) => cloneValue(item)) as unknown as T;
    }
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      copy[key] = cloneValue(entry);
    }
    return copy as T;
  }

  function makeReq<T>() {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      _succeed(result: T) {
        req["result"] = result;
        (req["onsuccess"] as ((ev: Event) => void) | null)?.(new Event("success"));
      },
      _fail(error: Error) {
        req["error"] = error;
        (req["onerror"] as ((ev: Event) => void) | null)?.(new Event("error"));
      },
    };
    return req as unknown as IDBRequest<T> & {
      _succeed(result: T): void;
      _fail(error: Error): void;
    };
  }

  const factory: IDBFactory = {
    open(name: string, version = 1): IDBOpenDBRequest {
      const req = makeReq<IDBDatabase>() as unknown as IDBOpenDBRequest & {
        _succeed(result: IDBDatabase): void;
      };
      queueMicrotask(() => {
        let dbState = databases.get(name);
        const needsUpgrade = !dbState || dbState.version < version;
        if (!dbState) {
          dbState = { version, stores: new Map() };
          databases.set(name, dbState);
        }
        let closed = false;
        const db: IDBDatabase = {
          get objectStoreNames() {
            const names = [...dbState!.stores.keys()];
            return {
              contains: (storeName: string) => dbState!.stores.has(storeName),
              item: (index: number) => names[index] ?? null,
              get length() {
                return names.length;
              },
              [Symbol.iterator]: () => names[Symbol.iterator](),
            } as unknown as DOMStringList;
          },
          createObjectStore(storeName: string, opts?: IDBObjectStoreParameters) {
            const schema = {
              keyPath: typeof opts?.keyPath === "string" ? opts.keyPath : "id",
              indexes: new Map<string, string>(),
              records: new Map<string, Record<string, unknown>>(),
            };
            dbState!.stores.set(storeName, schema);
            return {
              createIndex(indexName: string, keyPath: string) {
                schema.indexes.set(indexName, keyPath);
                return {} as IDBIndex;
              },
            } as unknown as IDBObjectStore;
          },
          close() {
            closed = true;
          },
          transaction(storeNames: string | string[], mode: IDBTransactionMode = "readonly") {
            if (closed) {
              throw new DOMException("Closing", "InvalidStateError");
            }
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const tx: Record<string, unknown> = {
              mode,
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
            };
            let active = false;
            let aborted = false;
            let finalized = false;
            let pending = 0;
            const snapshots = new Map<string, Map<string, Record<string, unknown>>>();
            const queued: Array<() => void> = [];
            const finish = () => {
              if (pending > 0 || finalized) return;
              finalized = true;
              if (tx["error"] || aborted) {
                for (const [sn, snap] of snapshots) {
                  const st = dbState!.stores.get(sn);
                  if (st) {
                    st.records.clear();
                    for (const [k, v] of snap) st.records.set(k, v);
                  }
                }
                (tx["onerror"] as ((ev: Event) => void) | null)?.(new Event("error"));
                (tx["onabort"] as ((ev: Event) => void) | null)?.(new Event("abort"));
                return;
              }
              (tx["oncomplete"] as ((ev: Event) => void) | null)?.(new Event("complete"));
            };
            const runTx = () =>
              new Promise<void>((resolveTx) => {
                if (mode === "readwrite") {
                  for (const sn of names) {
                    const st = dbState!.stores.get(sn);
                    if (st) snapshots.set(sn, new Map(st.records));
                  }
                }
                active = true;
                const oc = tx["oncomplete"];
                const oa = tx["onabort"];
                const oe = tx["onerror"];
                tx["oncomplete"] = (ev: Event) => {
                  (oc as ((ev: Event) => void) | null)?.(ev);
                  resolveTx();
                };
                tx["onabort"] = (ev: Event) => {
                  (oa as ((ev: Event) => void) | null)?.(ev);
                  resolveTx();
                };
                tx["onerror"] = (ev: Event) => {
                  (oe as ((ev: Event) => void) | null)?.(ev);
                  if (!tx["onabort"]) resolveTx();
                };
                const ops = queued.splice(0, queued.length);
                if (!ops.length) queueMicrotask(finish);
                else ops.forEach((run) => run());
              });
            if (mode === "readwrite") {
              txChain = txChain.then(runTx, runTx);
            } else {
              queueMicrotask(() => void runTx());
            }
            const op = <T,>(
              fn: () => { ok: true; value: T } | { ok: false; error: Error },
            ): IDBRequest<T> => {
              const r = makeReq<T>();
              pending += 1;
              const exec = () =>
                queueMicrotask(() => {
                  if (aborted || tx["error"]) {
                    pending -= 1;
                    finish();
                    return;
                  }
                  const res = fn();
                  pending -= 1;
                  if (res.ok) r._succeed(res.value);
                  else {
                    tx["error"] = res.error;
                    aborted = true;
                    r._fail(res.error);
                  }
                  finish();
                });
              if (active) exec();
              else queued.push(exec);
              return r;
            };
            tx["objectStore"] = (storeName: string) => {
              const schema = dbState!.stores.get(storeName);
              if (!schema) throw new Error(`Missing store ${storeName}`);
              return {
                get: (key: IDBValidKey) =>
                  op(() => ({
                    ok: true,
                    value: cloneValue(schema.records.get(String(key))),
                  })),
                getAll: () =>
                  op(() => ({
                    ok: true,
                    value: [...schema.records.values()].map((item) => cloneValue(item)),
                  })),
                put: (value: Record<string, unknown>) => {
                  const cloned = cloneValue(value);
                  return op(() => {
                    const err = failPut?.(storeName, cloned) ?? null;
                    if (err) return { ok: false, error: err };
                    schema.records.set(String(cloned[schema.keyPath]), cloned);
                    return { ok: true, value: cloned[schema.keyPath] };
                  });
                },
                delete: (key: IDBValidKey) =>
                  op(() => {
                    schema.records.delete(String(key));
                    return { ok: true, value: undefined };
                  }),
                index: (indexName: string) => {
                  const field = schema.indexes.get(indexName)!;
                  return {
                    getAll: (q: IDBValidKey) =>
                      op(() => ({
                        ok: true,
                        value: [...schema.records.values()]
                          .filter((item) => item[field] === q)
                          .map((item) => cloneValue(item)),
                      })),
                  };
                },
              };
            };
            return tx as unknown as IDBTransaction;
          },
        } as unknown as IDBDatabase;
        if (needsUpgrade) {
          dbState.version = version;
          (req as unknown as { result: IDBDatabase }).result = db;
          req.onupgradeneeded?.({} as IDBVersionChangeEvent);
        }
        queueMicrotask(() => req._succeed(db));
      });
      return req;
    },
    deleteDatabase() {
      throw new Error("not implemented");
    },
    cmp: () => 0,
    databases: async () => [],
  };

  return {
    factory,
    setFailPut(fn: typeof failPut) {
      failPut = fn;
    },
  };
}

const SESSION_SELF = "10000000-0000-4000-8000-000000000001";
const SESSION_BOB = "20000000-0000-4000-8000-000000000001";
const SESSION_CHARLIE = "30000000-0000-4000-8000-000000000001";
const MAC_BOB = "02:4E:46:00:00:02";
const MAC_CHARLIE = "02:4E:46:00:00:03";
const VALID_CODE = "aula-ok";

describe("JoinNetwork Private Chat UI and persistence integration", () => {
  let idb: ReturnType<typeof createTestIndexedDb>;
  let sockets: Array<{
    readyState: number;
    bufferedAmount: number;
    binaryType: BinaryType;
    onopen: ((ev: Event) => void) | null;
    onmessage: ((ev: MessageEvent<unknown>) => void) | null;
    onerror: ((ev: Event) => void) | null;
    onclose: ((ev: CloseEvent) => void) | null;
    sent: Array<string | Uint8Array>;
    send: (data: string | Uint8Array) => void;
    close: (code?: number, reason?: string) => void;
    deliverIncoming: (
      sourceMac: string,
      sourceSessionId: string,
      destinationMac: string,
      text: string,
      sequenceNumber: number,
    ) => void;
  }>;
  let peersState: Array<{
    session_id: string;
    node_id: string;
    virtual_mac: string;
    vlan_id: number;
    remote_ip: string;
    status: "online" | "offline";
    connected_monotonic: number;
    last_heartbeat_monotonic: number;
    client_type: "browser" | "native";
  }>;

  beforeEach(() => {
    idb = createTestIndexedDb();
    sockets = [];
    peersState = [
      {
        session_id: SESSION_BOB,
        node_id: "BROWSER-Bob-111111111111",
        virtual_mac: MAC_BOB,
        vlan_id: 10,
        remote_ip: "127.0.0.1",
        status: "online",
        connected_monotonic: 1,
        last_heartbeat_monotonic: 1,
        client_type: "browser",
      },
      {
        session_id: SESSION_CHARLIE,
        node_id: "NATIVE-C",
        virtual_mac: MAC_CHARLIE,
        vlan_id: 10,
        remote_ip: "127.0.0.1",
        status: "online",
        connected_monotonic: 1,
        last_heartbeat_monotonic: 1,
        client_type: "native",
      },
    ];

    vi.stubGlobal("indexedDB", idb.factory);
    sessionStorage.clear();
    localStorage.clear();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-file");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/v1/classroom")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              enabled: true,
              name: "Aula Pruebas",
              admission_required: true,
              max_sessions: 5,
              ticket_ttl_seconds: 60,
              online_participants: peersState.length,
              clients: { browser: 1, native: 1, unknown: 0 },
            }),
          } as Response;
        }
        if (url.endsWith("/api/v1/classroom/admissions")) {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            node_id: string;
            virtual_mac: string;
            code: string | null;
          };
          if (parsed.code !== VALID_CODE) {
            return {
              ok: false,
              status: 403,
              json: async () => ({ detail: "invalid classroom admission code" }),
            } as Response;
          }
          return {
            ok: true,
            status: 201,
            json: async () => ({
              ticket: "t".repeat(43),
              expires_in_seconds: 60,
              node_id: parsed.node_id,
              virtual_mac: parsed.virtual_mac,
            }),
          } as Response;
        }
        if (url.endsWith("/nodes")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ nodes: peersState }),
          } as Response;
        }
        return {
          ok: false,
          status: 404,
          json: async () => ({ detail: "not found" }),
        } as Response;
      }),
    );

    class FakeWebSocket {
      readyState = 0;
      bufferedAmount = 0;
      binaryType: BinaryType = "blob";
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent<unknown>) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      sent: Array<string | Uint8Array> = [];

      constructor(_url: string) {
        sockets.push(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this.onopen?.(new Event("open"));
        });
      }

      send(data: string | Uint8Array): void {
        if (typeof data === "string") {
          this.sent.push(data);
          const control = decodeControl(data);
          if (control.type === "HELLO") {
            const selfEntry = {
              session_id: SESSION_SELF,
              node_id: control.node_id,
              virtual_mac: control.virtual_mac,
              vlan_id: 10,
              remote_ip: "127.0.0.1",
              status: "online" as const,
              connected_monotonic: 1,
              last_heartbeat_monotonic: 1,
              client_type: "browser" as const,
            };
            peersState = [
              selfEntry,
              ...peersState.filter((p) => p.session_id !== SESSION_SELF),
            ];
            queueMicrotask(() => {
              this.onmessage?.({
                data: encodeControl({
                  type: "HELLO_ACK",
                  request_id: control.request_id,
                  protocol_version: 1,
                  session_id: SESSION_SELF,
                  node_id: control.node_id,
                  virtual_mac: control.virtual_mac,
                  vlan_id: 10,
                  heartbeat_interval_s: 60,
                  offline_timeout_s: 120,
                }),
              } as MessageEvent<unknown>);
            });
          }
          return;
        }
        const copy = new Uint8Array(data).slice();
        this.sent.push(copy);
        const frame = decodeFrame(copy);
        if (frame.frameType === FrameType.DATA) {
          const destPeer = peersState.find(
            (p) =>
              macToBytes(p.virtual_mac).every(
                (b, idx) => b === frame.destinationMac[idx],
              ),
          );
          if (destPeer) {
            const ack = buildAckFrame(frame, SESSION_SELF);
            const env = encodeForwardingEnvelope({
              originSessionId: destPeer.session_id,
              frameBytes: encodeFrame(ack),
            });
            queueMicrotask(() => {
              this.onmessage?.({ data: env.buffer } as MessageEvent<unknown>);
            });
          }
        }
      }

      close(code = 1000, reason = ""): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code, reason } as CloseEvent);
      }

      deliverIncoming(
        sourceMac: string,
        sourceSessionId: string,
        destinationMac: string,
        text: string,
        sequenceNumber: number,
      ): void {
        const frame = encodeFrame({
          sourceMac: macToBytes(sourceMac),
          destinationMac: macToBytes(destinationMac),
          vlanId: 10,
          sequenceNumber,
          frameType: FrameType.DATA,
          payload: new TextEncoder().encode(text),
        });
        const env = encodeForwardingEnvelope({
          originSessionId: sourceSessionId,
          frameBytes: frame,
        });
        this.onmessage?.({ data: env.buffer } as MessageEvent<unknown>);
      }
    }

    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });

  async function joinAs(alias: string, code = VALID_CODE) {
    await screen.findByTestId("join-alias");
    fireEvent.change(screen.getByTestId("join-alias"), {
      target: { value: alias },
    });
    fireEvent.change(screen.getByTestId("join-code"), {
      target: { value: code },
    });
    fireEvent.click(screen.getByTestId("join-network"));
    await waitFor(() => {
      expect(screen.getByTestId("classroom-connection-state")).toHaveAttribute(
        "data-state",
        "CONNECTED",
      );
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("conversation-row").length).toBeGreaterThanOrEqual(
        2,
      );
    });
  }

  it("isolates A-B and A-C chats, shows readable aliases, unread badges, collapsible tech info, and mobile navigation", async () => {
    render(<JoinNetwork />);
    await joinAs("Alice");

    // Readable aliases without BROWSER- prefix or 12-hex suffix
    const rows = screen.getAllByTestId("conversation-row");
    const bobRow = rows.find(
      (el) => el.getAttribute("data-peer-mac") === MAC_BOB,
    )!;
    const charlieRow = rows.find(
      (el) => el.getAttribute("data-peer-mac") === MAC_CHARLIE,
    )!;
    expect(bobRow).toHaveTextContent("Bob");
    expect(bobRow.textContent).not.toContain("BROWSER-Bob");
    expect(charlieRow).toHaveTextContent("NATIVE-C");

    // Technical metrics collapsed by default, toggleable
    expect(screen.queryByTestId("classroom-tech-metrics")).toBeNull();
    fireEvent.click(screen.getByTestId("classroom-toggle-tech"));
    expect(screen.getByTestId("classroom-tech-metrics")).toBeInTheDocument();

    // Open Charlie (A-C)
    fireEvent.click(charlieRow);
    expect(charlieRow).toHaveClass("selected");
    expect(screen.getByTestId("conversation-back")).toBeInTheDocument();

    // Send message to Charlie
    fireEvent.change(screen.getByTestId("classroom-message-input"), {
      target: { value: "Hola Charlie" },
    });
    fireEvent.click(screen.getByTestId("classroom-send-message"));
    await screen.findByText("Hola Charlie");

    // Technical details inside message start collapsed
    const techDetails = document.querySelector(
      "details.message-technical",
    ) as HTMLDetailsElement | null;
    expect(techDetails).not.toBeNull();
    expect(techDetails!.open).toBe(false);

    // Incoming message from Bob while Charlie is active increments Bob's unread counter
    const selfMac = screen
      .getByTestId("classroom-identity-node-id")
      .getAttribute("data-virtual-mac")!;
    sockets[0]!.deliverIncoming(MAC_BOB, SESSION_BOB, selfMac, "Para Alice desde Bob", 1);

    await waitFor(() => {
      const updatedBobRow = screen
        .getAllByTestId("conversation-row")
        .find((el) => el.getAttribute("data-peer-mac") === MAC_BOB)!;
      expect(updatedBobRow.querySelector('[data-testid="conversation-unread"]'))
        .toHaveTextContent("1");
    });

    // Charlie's view does NOT include Bob's message (A-C vs A-B isolation)
    const activeConversation = screen
      .getByRole("textbox", { name: /mensaje/i })
      .closest("section");
    expect(activeConversation).not.toBeNull();
    expect(
      within(activeConversation as HTMLElement).queryByText("Para Alice desde Bob"),
    ).toBeNull();

    // Switching to Bob clears unread badge and isolates Bob's thread from Charlie's
    fireEvent.click(
      screen
        .getAllByTestId("conversation-row")
        .find((el) => el.getAttribute("data-peer-mac") === MAC_BOB)!,
    );
    const bobConversation = screen
      .getByRole("textbox", { name: /mensaje/i })
      .closest("section");
    expect(bobConversation).not.toBeNull();
    const bobThread = within(bobConversation as HTMLElement);

    await bobThread.findByText("Para Alice desde Bob");
    expect(bobThread.queryByText("Hola Charlie")).toBeNull();
    await waitFor(() => {
      const updatedBobRow = screen
        .getAllByTestId("conversation-row")
        .find((el) => el.getAttribute("data-peer-mac") === MAC_BOB)!;
      expect(
        updatedBobRow.querySelector('[data-testid="conversation-unread"]'),
      ).toBeNull();
    });

    // Mobile back button clears selection
    fireEvent.click(screen.getByTestId("conversation-back"));
    expect(screen.queryByTestId("conversation-back")).toBeNull();
  });

  it("blocks sending to peers on another VLAN or offline", async () => {
    render(<JoinNetwork />);
    await joinAs("Alice");

    const bobRow = screen
      .getAllByTestId("conversation-row")
      .find((el) => el.getAttribute("data-peer-mac") === MAC_BOB)!;
    fireEvent.click(bobRow);
    expect(screen.getByTestId("classroom-message-input")).not.toBeDisabled();

    // Move Bob to VLAN 20
    peersState = peersState.map((p) =>
      p.virtual_mac === MAC_BOB ? { ...p, vlan_id: 20 } : p,
    );
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));

    await waitFor(() => {
      expect(screen.getByTestId("classroom-message-input")).toBeDisabled();
      expect(screen.getByTestId("classroom-send-message")).toBeDisabled();
      expect(screen.getByTestId("classroom-attach-file")).toBeDisabled();
    });

    // Restore VLAN 10 but mark Bob offline
    peersState = peersState.map((p) =>
      p.virtual_mac === MAC_BOB ? { ...p, vlan_id: 10, status: "offline" } : p,
    );
    document.dispatchEvent(new Event("visibilitychange"));

    await waitFor(() => {
      const refreshedBob = screen
        .getAllByTestId("conversation-row")
        .find((el) => el.getAttribute("data-peer-mac") === MAC_BOB)!;
      expect(refreshedBob).toHaveAttribute("data-peer-online", "false");
      expect(screen.getByTestId("classroom-message-input")).toBeDisabled();
    });
  });

  it("keeps history consultable offline, downloads restored verified files, deletes permanently, and preserves history on rejected admission", async () => {
    // Seed IndexedDB with an existing Alice profile, unified message/file timeline, and verified file blob
    const seedStorage = await BrowserChatStorage.open();
    const aliceIdentity = createBrowserAgentIdentity(
      "BROWSER-Alice-aaaa11112222",
      "02:4E:46:00:00:AA",
    );
    const seedLease = await seedStorage.acquireIdentity("Alice", () => aliceIdentity);
    const verifiedBlob = new Blob([new TextEncoder().encode("contenido verificado")], {
      type: "application/octet-stream",
    });
    await seedStorage.syncSnapshot(
      seedLease.identity,
      {
        identity: seedLease.identity,
        connectionState: BrowserAgentConnectionState.CONNECTED,
        desiredConnection: true,
        serverWebSocketUrl: "ws://localhost:8000/ws",
        serverRestUrl: "http://localhost:8000",
        session: {
          sessionId: SESSION_SELF,
          vlanId: 10,
          heartbeatIntervalMs: 5_000,
          offlineTimeoutMs: 15_000,
          establishedAt: 0,
        },
        peers: [
          {
            sessionId: SESSION_BOB,
            nodeId: "BROWSER-Bob-111111111111",
            virtualMac: MAC_BOB,
            vlanId: 10,
            status: "online",
          },
        ],
        peerDiscovery: {
          state: "AVAILABLE",
          url: "http://localhost:8000/nodes",
          lastError: null,
          lastSuccessAt: 0,
        },
        pendingTransmission: null,
        transmissions: [],
        receivedMessages: [
          {
            messageId: "seed-msg-1",
            sourceSessionId: SESSION_BOB,
            sourceMac: MAC_BOB,
            destinationMac: seedLease.identity.virtualMac,
            vlanId: 10,
            sequenceNumber: 1,
            receivedAt: 1,
            receivedWallClockAt: 1_000,
            payload: new TextEncoder().encode("Mensaje previo"),
            text: "Mensaje previo",
          },
        ],
        fileTransfers: [
          {
            transferId: "seed-file-1",
            direction: "incoming",
            peerMac: MAC_BOB,
            filename: "verificado.txt",
            totalBytes: 20,
            totalChunks: 1,
            completedChunks: 1,
            progress: 100,
            status: "COMPLETED",
            retransmissions: 0,
            error: null,
            createdWallClockAt: 2_000,
            downloadAvailable: false,
          },
        ],
        metrics: {
          original_transmissions: 0,
          total_attempts: 0,
          successful_transport_sends: 0,
          retransmissions: 0,
          timeouts: 0,
          acks_sent: 0,
          acks_received: 0,
          valid_acks: 0,
          rejected_acks: 0,
          duplicate_frames: 0,
          crc_errors: 0,
          filtered_frames: 0,
          delivered_transmissions: 0,
          failed_transmissions: 0,
          received_application_messages: 1,
          payload_bytes_transmitted: 0,
          payload_bytes_received: 0,
          nfp_bytes_transmitted: 0,
          nfp_bytes_received: 0,
          rtt_sample_count: 0,
          last_rtt_ms: null,
          average_rtt_ms: null,
          minimum_rtt_ms: null,
          maximum_rtt_ms: null,
          last_delivery_duration_ms: null,
          average_delivery_duration_ms: null,
        },
        events: [],
        lastError: null,
      },
      () => ({ blob: verifiedBlob }),
    );
    await seedLease.release();
    seedStorage.close();

    // Render JoinNetwork -> offline history is consultable before connecting
    render(<JoinNetwork />);
    await screen.findByTestId("classroom-offline-history");
    expect(screen.getByTestId("join-alias")).toHaveValue("Alice");

    // Attempt joining with wrong admission code -> error shown AND history remains intact
    fireEvent.change(screen.getByTestId("join-code"), {
      target: { value: "wrong-code" },
    });
    fireEvent.click(screen.getByTestId("join-network"));
    await screen.findByTestId("join-error");
    expect(screen.getByTestId("classroom-offline-history")).toBeInTheDocument();

    // Open offline conversation, inspect unified chronological timeline & download restored verified file
    fireEvent.click(screen.getByTestId("conversation-row"));
    await screen.findByText("Mensaje previo");
    const verifiedFileLabel = await screen.findByText("verificado.txt", { selector: "p" });
    const verifiedFileMessage = verifiedFileLabel.closest("article");
    expect(verifiedFileMessage).not.toBeNull();
    expect(
      within(verifiedFileMessage as HTMLElement).getByText("verificado.txt", { selector: "p" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("classroom-message-input")).toBeDisabled();

    fireEvent.click(screen.getByTestId("classroom-file-download"));
    expect(URL.createObjectURL).toHaveBeenCalledWith(verifiedBlob);

    // Join with valid code -> connects, keeps restored history, disconnects cleanly keeping offline view
    fireEvent.change(screen.getByTestId("join-code"), {
      target: { value: VALID_CODE },
    });
    fireEvent.click(screen.getByTestId("join-network"));
    await waitFor(() => {
      expect(screen.getByTestId("classroom-connection-state")).toHaveAttribute(
        "data-state",
        "CONNECTED",
      );
    });
    fireEvent.click(
      screen
        .getAllByTestId("conversation-row")
        .find((el) => el.getAttribute("data-peer-mac") === MAC_BOB)!,
    );
    await screen.findByText("Mensaje previo");

    // Disconnect -> history remains consultable offline
    fireEvent.click(screen.getByTestId("classroom-disconnect"));
    await screen.findByTestId("classroom-offline-history");
    fireEvent.click(screen.getByTestId("conversation-row"));
    await screen.findByText("Mensaje previo");

    // Delete conversation effectively
    fireEvent.click(screen.getByTestId("classroom-delete-conversation"));
    await waitFor(() => {
      expect(screen.queryByTestId("classroom-offline-history")).toBeNull();
    });
  });

  it("handles storage QuotaExceededError without breaking NFP messaging", async () => {
    idb.setFailPut((storeName) => {
      if (storeName === "messages") {
        return new DOMException("Quota exceeded", "QuotaExceededError");
      }
      return null;
    });

    render(<JoinNetwork />);
    await joinAs("Alice");

    fireEvent.click(
      screen
        .getAllByTestId("conversation-row")
        .find((el) => el.getAttribute("data-peer-mac") === MAC_BOB)!,
    );
    fireEvent.change(screen.getByTestId("classroom-message-input"), {
      target: { value: "Sigue funcionando NFP" },
    });
    fireEvent.click(screen.getByTestId("classroom-send-message"));

    await screen.findByText("Sigue funcionando NFP");
    await waitFor(() => {
      const msg = screen.getByTestId("chat-message-outgoing");
      expect(msg).toHaveAttribute("data-state", "DELIVERED");
    });
    await screen.findByTestId("storage-warning");
  });
});
