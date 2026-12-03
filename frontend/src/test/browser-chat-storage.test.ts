import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BrowserAgentConnectionState,
  createBrowserAgentIdentity,
  type BrowserAgentSnapshot,
} from "../lib/browser-agent";
import {
  BrowserChatStorage,
  type StoredChatFile,
  type StoredChatMessage,
} from "../lib/browser-agent/chat-storage";
import { FrameType } from "../lib/nfp";

interface StoreSchema {
  readonly keyPath: string;
  readonly indexes: Map<string, string>;
  readonly records: Map<string, Record<string, unknown>>;
}

interface FailCondition {
  (storeName: string, value: Record<string, unknown>): Error | null;
}

function createInMemoryIdb() {
  const databases = new Map<
    string,
    { version: number; stores: Map<string, StoreSchema> }
  >();
  let failPut: FailCondition | null = null;
  let txChain = Promise.resolve();

  function cloneRecord<T>(value: T): T {
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Blob) return value;
    if (Array.isArray(value)) {
      return value.map((item) => cloneRecord(item)) as unknown as T;
    }
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      copy[key] = cloneRecord(entry);
    }
    return copy as T;
  }

  function makeRequest<T>(): IDBRequest<T> & {
    _succeed(result: T): void;
    _fail(error: Error): void;
  } {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      _succeed(result: T) {
        req["result"] = result;
        const handler = req["onsuccess"] as ((ev: Event) => void) | null;
        handler?.(new Event("success"));
      },
      _fail(error: Error) {
        req["error"] = error;
        const handler = req["onerror"] as ((ev: Event) => void) | null;
        handler?.(new Event("error"));
      },
    };
    return req as unknown as IDBRequest<T> & {
      _succeed(result: T): void;
      _fail(error: Error): void;
    };
  }

  function createDatabaseHandle(dbState: {
    version: number;
    stores: Map<string, StoreSchema>;
  }): IDBDatabase {
    let closed = false;
    return {
      get objectStoreNames() {
        const names = [...dbState.stores.keys()];
        return {
          contains: (name: string) => dbState.stores.has(name),
          item: (index: number) => names[index] ?? null,
          get length() {
            return names.length;
          },
          [Symbol.iterator]: () => names[Symbol.iterator](),
        } as unknown as DOMStringList;
      },
      createObjectStore(
        name: string,
        options?: IDBObjectStoreParameters,
      ): IDBObjectStore {
        const keyPath =
          typeof options?.keyPath === "string" ? options.keyPath : "id";
        const schema: StoreSchema = {
          keyPath,
          indexes: new Map(),
          records: new Map(),
        };
        dbState.stores.set(name, schema);
        return {
          createIndex(indexName: string, indexKeyPath: string) {
            schema.indexes.set(indexName, indexKeyPath);
            return {} as IDBIndex;
          },
        } as unknown as IDBObjectStore;
      },
      close() {
        closed = true;
      },
      transaction(
        storeNames: string | string[],
        mode: IDBTransactionMode = "readonly",
      ): IDBTransaction {
        if (closed) {
          throw new DOMException(
            "Database connection is closing",
            "InvalidStateError",
          );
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
        const snapshots = new Map<
          string,
          Map<string, Record<string, unknown>>
        >();
        const queuedOps: Array<() => void> = [];

        const finishIfIdle = () => {
          if (pending > 0 || finalized) return;
          finalized = true;
          if (tx["error"] || aborted) {
            for (const [storeName, snap] of snapshots) {
              const store = dbState.stores.get(storeName);
              if (store) {
                store.records.clear();
                for (const [k, v] of snap) store.records.set(k, v);
              }
            }
            const onerror = tx["onerror"] as ((ev: Event) => void) | null;
            const onabort = tx["onabort"] as ((ev: Event) => void) | null;
            onerror?.(new Event("error"));
            onabort?.(new Event("abort"));
            return;
          }
          const oncomplete = tx["oncomplete"] as ((ev: Event) => void) | null;
          oncomplete?.(new Event("complete"));
        };

        const runTransaction = () =>
          new Promise<void>((resolveTx) => {
            if (mode === "readwrite") {
              for (const name of names) {
                const store = dbState.stores.get(name);
                if (store) {
                  snapshots.set(name, new Map(store.records));
                }
              }
            }
            active = true;
            const origComplete = tx["oncomplete"];
            const origAbort = tx["onabort"];
            const origError = tx["onerror"];
            tx["oncomplete"] = (ev: Event) => {
              (origComplete as ((ev: Event) => void) | null)?.(ev);
              resolveTx();
            };
            tx["onabort"] = (ev: Event) => {
              (origAbort as ((ev: Event) => void) | null)?.(ev);
              resolveTx();
            };
            tx["onerror"] = (ev: Event) => {
              (origError as ((ev: Event) => void) | null)?.(ev);
              if (!tx["onabort"]) resolveTx();
            };
            const ops = queuedOps.splice(0, queuedOps.length);
            if (ops.length === 0) {
              queueMicrotask(finishIfIdle);
            } else {
              for (const op of ops) op();
            }
          });

        if (mode === "readwrite") {
          txChain = txChain.then(runTransaction, runTransaction);
        } else {
          queueMicrotask(() => {
            void runTransaction();
          });
        }

        const scheduleOp = <T>(
          exec: () => { ok: true; value: T } | { ok: false; error: Error },
        ): IDBRequest<T> => {
          const req = makeRequest<T>();
          pending += 1;
          const run = () => {
            queueMicrotask(() => {
              if (aborted || tx["error"]) {
                pending -= 1;
                finishIfIdle();
                return;
              }
              const result = exec();
              pending -= 1;
              if (result.ok) {
                req._succeed(result.value);
              } else {
                tx["error"] = result.error;
                aborted = true;
                req._fail(result.error);
              }
              finishIfIdle();
            });
          };
          if (active) run();
          else queuedOps.push(run);
          return req;
        };

        tx["objectStore"] = (name: string): IDBObjectStore => {
          const schema = dbState.stores.get(name);
          if (!schema) {
            throw new DOMException(
              `Missing object store: ${name}`,
              "NotFoundError",
            );
          }
          return {
            get(key: IDBValidKey) {
              return scheduleOp(() => ({
                ok: true,
                value: cloneRecord(schema.records.get(String(key))),
              }));
            },
            getAll() {
              return scheduleOp(() => ({
                ok: true,
                value: [...schema.records.values()].map((item) =>
                  cloneRecord(item),
                ),
              }));
            },
            put(value: Record<string, unknown>) {
              const cloned = cloneRecord(value);
              return scheduleOp(() => {
                if (mode !== "readwrite") {
                  return {
                    ok: false,
                    error: new DOMException("ReadOnlyError", "ReadOnlyError"),
                  };
                }
                const injectedError = failPut?.(name, cloned) ?? null;
                if (injectedError) {
                  return { ok: false, error: injectedError };
                }
                const key = String(cloned[schema.keyPath]);
                schema.records.set(key, cloned);
                return { ok: true, value: key };
              });
            },
            delete(key: IDBValidKey) {
              return scheduleOp(() => {
                schema.records.delete(String(key));
                return { ok: true, value: undefined };
              });
            },
            index(indexName: string) {
              const field = schema.indexes.get(indexName);
              if (!field) {
                throw new DOMException(
                  `Missing index: ${indexName}`,
                  "NotFoundError",
                );
              }
              return {
                getAll(query: IDBValidKey) {
                  return scheduleOp(() => ({
                    ok: true,
                    value: [...schema.records.values()]
                      .filter((item) => item[field] === query)
                      .map((item) => cloneRecord(item)),
                  }));
                },
              };
            },
          } as unknown as IDBObjectStore;
        };

        return tx as unknown as IDBTransaction;
      },
    } as unknown as IDBDatabase;
  }

  const factory: IDBFactory = {
    open(name: string, version = 1): IDBOpenDBRequest {
      const req = makeRequest<IDBDatabase>() as unknown as IDBOpenDBRequest & {
        _succeed(result: IDBDatabase): void;
      };
      queueMicrotask(() => {
        let dbState = databases.get(name);
        const needsUpgrade = !dbState || dbState.version < version;
        if (!dbState) {
          dbState = { version, stores: new Map() };
          databases.set(name, dbState);
        }
        const handle = createDatabaseHandle(dbState);
        if (needsUpgrade) {
          const oldVersion = dbState.version;
          dbState.version = version;
          (req as unknown as { result: IDBDatabase }).result = handle;
          req.onupgradeneeded?.({
            oldVersion,
            newVersion: version,
          } as IDBVersionChangeEvent);
        }
        queueMicrotask(() => req._succeed(handle));
      });
      return req;
    },
    deleteDatabase() {
      throw new Error("not implemented");
    },
    cmp() {
      return 0;
    },
    databases: async () => [],
  };

  return {
    factory,
    setFailPut(fn: FailCondition | null) {
      failPut = fn;
    },
  };
}

const MAC_A = "02:4E:46:00:00:01";
const MAC_B = "02:4E:46:00:00:02";
const MAC_C = "02:4E:46:00:00:03";
const SESSION_A = "10000000-0000-4000-8000-000000000001";
const SESSION_B = "20000000-0000-4000-8000-000000000001";
const SESSION_C = "30000000-0000-4000-8000-000000000001";

function baseSnapshot(
  identity: ReturnType<typeof createBrowserAgentIdentity>,
  overrides: Partial<BrowserAgentSnapshot> = {},
): BrowserAgentSnapshot {
  return {
    identity,
    connectionState: BrowserAgentConnectionState.CONNECTED,
    desiredConnection: true,
    serverWebSocketUrl: "ws://127.0.0.1:8000/ws",
    serverRestUrl: "http://127.0.0.1:8000",
    session: {
      sessionId: SESSION_A,
      vlanId: 10,
      heartbeatIntervalMs: 5_000,
      offlineTimeoutMs: 15_000,
      establishedAt: 0,
    },
    peers: [
      {
        sessionId: SESSION_B,
        nodeId: "BROWSER-Bob-111111111111",
        virtualMac: MAC_B,
        vlanId: 10,
        status: "online",
      },
      {
        sessionId: SESSION_C,
        nodeId: "NATIVE-CHARLIE",
        virtualMac: MAC_C,
        vlanId: 10,
        status: "online",
      },
    ],
    peerDiscovery: {
      state: "AVAILABLE",
      url: "http://127.0.0.1:8000/nodes",
      lastError: null,
      lastSuccessAt: 0,
    },
    pendingTransmission: null,
    transmissions: [],
    receivedMessages: [],
    fileTransfers: [],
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
      received_application_messages: 0,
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
    ...overrides,
  };
}

describe("BrowserChatStorage IndexedDB persistence and lease hardening", () => {
  let idb: ReturnType<typeof createInMemoryIdb>;

  beforeEach(() => {
    idb = createInMemoryIdb();
    vi.stubGlobal("indexedDB", idb.factory);
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });

  it("acquires identities atomically across concurrent tabs without sharing localStorage", async () => {
    const storage1 = await BrowserChatStorage.open();
    const storage2 = await BrowserChatStorage.open();
    localStorage.clear();

    const [lease1, lease2] = await Promise.all([
      storage1.acquireIdentity("Alice", () =>
        createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
      ),
      storage2.acquireIdentity("Alice", () =>
        createBrowserAgentIdentity("BROWSER-Alice-bbbb33334444", MAC_B),
      ),
    ]);

    expect(lease1.persistent).toBe(true);
    expect(lease2.persistent).toBe(true);
    expect(lease1.identity.instanceId).not.toBe(lease2.identity.instanceId);
    expect(lease1.identity.virtualMac).not.toBe(lease2.identity.virtualMac);
    expect(localStorage.length).toBe(0);

    await lease1.release();
    await lease2.release();
    storage1.close();
    storage2.close();
  });

  it("maintains a stable preferred identity across reload and isolates distinct profiles", async () => {
    let now = 1_000;
    const storage1 = await BrowserChatStorage.open({ now: () => now });
    const leaseAlice = await storage1.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
    );
    await storage1.syncSnapshot(
      leaseAlice.identity,
      baseSnapshot(leaseAlice.identity, {
        receivedMessages: [
          {
            messageId: "m1",
            sourceSessionId: SESSION_B,
            sourceMac: MAC_B,
            destinationMac: MAC_A,
            vlanId: 10,
            sequenceNumber: 1,
            receivedAt: 10,
            receivedWallClockAt: 1_010,
            payload: new TextEncoder().encode("Secreto de Alice"),
            text: "Secreto de Alice",
          },
        ],
      }),
      () => null,
    );
    await leaseAlice.release();
    storage1.close();

    // Another profile ("Bob") must NOT recover Alice's identity or conversations.
    now = 2_000;
    const storage2 = await BrowserChatStorage.open({ now: () => now });
    sessionStorage.clear();
    const leaseBob = await storage2.acquireIdentity("Bob", () =>
      createBrowserAgentIdentity("BROWSER-Bob-bbbb11112222", MAC_B),
    );
    expect(leaseBob.identity.instanceId).not.toBe(leaseAlice.identity.instanceId);
    const bobHistory = await storage2.history(leaseBob.identity.instanceId);
    expect(bobHistory.conversations).toHaveLength(0);
    expect(bobHistory.messages).toHaveLength(0);
    await leaseBob.release();
    storage2.close();

    // Rejoining as Alice recovers Alice's exact identity and conversations.
    now = 3_000;
    const storage3 = await BrowserChatStorage.open({ now: () => now });
    const recoveredAlice = await storage3.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-new000000000", MAC_C),
    );
    expect(recoveredAlice.identity.instanceId).toBe(
      leaseAlice.identity.instanceId,
    );
    expect(recoveredAlice.identity.virtualMac).toBe(MAC_A);
    const aliceHistory = await storage3.history(
      recoveredAlice.identity.instanceId,
    );
    expect(aliceHistory.messages).toHaveLength(1);
    expect(aliceHistory.messages[0]?.content).toBe("Secreto de Alice");
    await recoveredAlice.release();
    storage3.close();
  });

  it("handles lease expiration, renewal, and lease loss without duplicate connections", async () => {
    let now = 10_000;
    const storage1 = await BrowserChatStorage.open({
      now: () => now,
      leaseDurationMs: 1_000,
    });
    const storage2 = await BrowserChatStorage.open({
      now: () => now,
      leaseDurationMs: 1_000,
    });

    const lease1 = await storage1.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
    );
    const lostEvents: string[] = [];
    lease1.onLost((reason) => lostEvents.push(reason));

    // Active renewal extends expiry
    now = 10_500;
    expect(await lease1.renew()).toBe(true);
    expect(lease1.expiresAt).toBe(11_500);

    // After lease expires without renewal, another tab takes over the identity
    now = 12_000;
    const lease2 = await storage2.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-unused", MAC_B),
    );
    expect(lease2.identity.instanceId).toBe(lease1.identity.instanceId);

    // Old tab detects loss when renewing and fires onLost
    expect(await lease1.renew()).toBe(false);
    expect(lease1.isActive()).toBe(false);
    expect(lostEvents).toHaveLength(1);

    await lease2.release();
    storage1.close();
    storage2.close();
  });

  it("prevents stale snapshots from overwriting terminal states and preserves verified blobs", async () => {
    const storage = await BrowserChatStorage.open();
    const lease = await storage.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
    );
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], {
      type: "application/octet-stream",
    });

    await storage.syncSnapshot(
      lease.identity,
      baseSnapshot(lease.identity, {
        transmissions: [
          {
            transmissionId: "tx-1",
            originSessionId: SESSION_A,
            destinationSessionId: SESSION_B,
            sourceMac: MAC_A,
            destinationMac: MAC_B,
            vlanId: 10,
            sequenceNumber: 1,
            frameType: FrameType.DATA,
            payloadBytes: 4,
            createdAt: 1,
            createdWallClockAt: 100,
            applicationLabel: "Hola Bob",
            attemptCount: 2,
            retryCount: 1,
            state: "DELIVERED",
            completionReason: "validated ACK",
            rttMs: 14.5,
            deliveryDurationMs: 25,
          },
        ],
        fileTransfers: [
          {
            transferId: "file-1",
            direction: "incoming",
            peerMac: MAC_B,
            filename: "prueba.bin",
            totalBytes: 4,
            totalChunks: 1,
            completedChunks: 1,
            progress: 100,
            status: "COMPLETED",
            retransmissions: 0,
            error: null,
            createdWallClockAt: 200,
            downloadAvailable: true,
          },
        ],
      }),
      (transferId) => (transferId === "file-1" ? { blob } : null),
    );

    // Stale/evicted snapshot: transmission regresses to WAITING_ACK, engine evicted blob
    await storage.syncSnapshot(
      lease.identity,
      baseSnapshot(lease.identity, {
        pendingTransmission: {
          transmissionId: "tx-1",
          originSessionId: SESSION_A,
          destinationSessionId: SESSION_B,
          sourceMac: MAC_A,
          destinationMac: MAC_B,
          vlanId: 10,
          sequenceNumber: 1,
          frameType: FrameType.DATA,
          payloadBytes: 4,
          createdAt: 1,
          createdWallClockAt: 100,
          applicationLabel: "Hola Bob",
          attemptCount: 1,
          retryCount: 0,
          state: "WAITING_ACK",
          completionReason: null,
          rttMs: null,
          deliveryDurationMs: null,
        },
        fileTransfers: [
          {
            transferId: "file-1",
            direction: "incoming",
            peerMac: MAC_B,
            filename: "prueba.bin",
            totalBytes: 4,
            totalChunks: 1,
            completedChunks: 1,
            progress: 100,
            status: "COMPLETED",
            retransmissions: 0,
            error: null,
            createdWallClockAt: 200,
            downloadAvailable: false,
          },
        ],
      }),
      () => null,
    );

    const history = await storage.history(lease.identity.instanceId);
    const msg = history.messages.find((item) => item.transmissionId === "tx-1");
    const file = history.files[0];
    expect(msg?.state).toBe("DELIVERED");
    expect(msg?.rttMs).toBe(14.5);
    expect(file?.verifiedBlob).toBe(blob);

    await lease.release();
    storage.close();
  });

  it("prevents deleted conversations from reappearing from old snapshots while allowing newer messages", async () => {
    let now = 5_000;
    const storage = await BrowserChatStorage.open({ now: () => now });
    const lease = await storage.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
    );
    const oldSnapshot = baseSnapshot(lease.identity, {
      receivedMessages: [
        {
          messageId: "m-old",
          sourceSessionId: SESSION_B,
          sourceMac: MAC_B,
          destinationMac: MAC_A,
          vlanId: 10,
          sequenceNumber: 1,
          receivedAt: 10,
          receivedWallClockAt: 4_500,
          payload: new TextEncoder().encode("Viejo mensaje"),
          text: "Viejo mensaje",
        },
      ],
    });
    await storage.syncSnapshot(lease.identity, oldSnapshot, () => null);
    const convId = `${lease.identity.instanceId}|BROWSER-Bob-111111111111`;
    await storage.deleteConversation(convId, { peerMac: MAC_B });

    // Resyncing the old snapshot MUST NOT restore the deleted conversation.
    await storage.syncSnapshot(lease.identity, oldSnapshot, () => null);
    let history = await storage.history(lease.identity.instanceId);
    expect(history.conversations).toHaveLength(0);
    expect(history.messages).toHaveLength(0);

    // A brand-new message after deletion creates a fresh conversation without old messages.
    now = 6_000;
    await storage.syncSnapshot(
      lease.identity,
      baseSnapshot(lease.identity, {
        receivedMessages: [
          ...oldSnapshot.receivedMessages,
          {
            messageId: "m-new",
            sourceSessionId: SESSION_B,
            sourceMac: MAC_B,
            destinationMac: MAC_A,
            vlanId: 10,
            sequenceNumber: 2,
            receivedAt: 20,
            receivedWallClockAt: 6_000,
            payload: new TextEncoder().encode("Nuevo mensaje"),
            text: "Nuevo mensaje",
          },
        ],
      }),
      () => null,
    );
    history = await storage.history(lease.identity.instanceId);
    expect(history.conversations).toHaveLength(1);
    expect(history.messages.map((item) => item.content)).toEqual([
      "Nuevo mensaje",
    ]);

    await lease.release();
    storage.close();
  });

  it("recovers interrupted transmissions and file transfers as FAILED after reload without retransmitting", async () => {
    const storage1 = await BrowserChatStorage.open();
    const lease1 = await storage1.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
    );
    await storage1.syncSnapshot(
      lease1.identity,
      baseSnapshot(lease1.identity, {
        pendingTransmission: {
          transmissionId: "tx-inflight",
          originSessionId: SESSION_A,
          destinationSessionId: SESSION_B,
          sourceMac: MAC_A,
          destinationMac: MAC_B,
          vlanId: 10,
          sequenceNumber: 9,
          frameType: FrameType.DATA,
          payloadBytes: 5,
          createdAt: 1,
          createdWallClockAt: 100,
          applicationLabel: "En vuelo",
          attemptCount: 1,
          retryCount: 0,
          state: "WAITING_ACK",
          completionReason: null,
          rttMs: null,
          deliveryDurationMs: null,
        },
        fileTransfers: [
          {
            transferId: "file-inflight",
            direction: "incoming",
            peerMac: MAC_B,
            filename: "parcial.bin",
            totalBytes: 100,
            totalChunks: 4,
            completedChunks: 2,
            progress: 50,
            status: "RECEIVING",
            retransmissions: 0,
            error: null,
            createdWallClockAt: 110,
            downloadAvailable: false,
          },
        ],
      }),
      () => null,
    );
    await lease1.release();
    storage1.close();

    // Reload and reopen
    const storage2 = await BrowserChatStorage.open();
    const lease2 = await storage2.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-unused", MAC_C),
    );
    const recovered = await storage2.history(lease2.identity.instanceId);
    const msg: StoredChatMessage | undefined = recovered.messages[0];
    const file: StoredChatFile | undefined = recovered.files[0];
    expect(msg?.state).toBe("FAILED");
    expect(msg?.failureReason).toMatch(/interrumpida/i);
    expect(file?.status).toBe("FAILED");
    expect(file?.error).toMatch(/interrumpida/i);

    await lease2.release();
    storage2.close();
  });

  it("tracks persistent unread counts per conversation and resets on markConversationRead", async () => {
    const storage = await BrowserChatStorage.open();
    const lease = await storage.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
    );

    const snapshot = baseSnapshot(lease.identity, {
      receivedMessages: [
        {
          messageId: "b-1",
          sourceSessionId: SESSION_B,
          sourceMac: MAC_B,
          destinationMac: MAC_A,
          vlanId: 10,
          sequenceNumber: 1,
          receivedAt: 1,
          receivedWallClockAt: 100,
          payload: new TextEncoder().encode("Hola 1"),
          text: "Hola 1",
        },
        {
          messageId: "b-2",
          sourceSessionId: SESSION_B,
          sourceMac: MAC_B,
          destinationMac: MAC_A,
          vlanId: 10,
          sequenceNumber: 2,
          receivedAt: 2,
          receivedWallClockAt: 200,
          payload: new TextEncoder().encode("Hola 2"),
          text: "Hola 2",
        },
        {
          messageId: "c-1",
          sourceSessionId: SESSION_C,
          sourceMac: MAC_C,
          destinationMac: MAC_A,
          vlanId: 10,
          sequenceNumber: 1,
          receivedAt: 3,
          receivedWallClockAt: 300,
          payload: new TextEncoder().encode("Activo C"),
          text: "Activo C",
        },
      ],
    });

    // Charlie is currently active; Bob is NOT active
    await storage.syncSnapshot(lease.identity, snapshot, () => null, {
      activePeerMac: MAC_C,
      activePeerNodeId: "NATIVE-CHARLIE",
    });
    // Syncing again must NOT double-count
    await storage.syncSnapshot(lease.identity, snapshot, () => null, {
      activePeerMac: MAC_C,
      activePeerNodeId: "NATIVE-CHARLIE",
    });

    let history = await storage.history(lease.identity.instanceId);
    const bobConv = history.conversations.find((c) => c.peerMac === MAC_B);
    const charlieConv = history.conversations.find((c) => c.peerMac === MAC_C);
    expect(bobConv?.unreadCount).toBe(2);
    expect(charlieConv?.unreadCount).toBe(0);

    await storage.markConversationRead(
      lease.identity.instanceId,
      bobConv!.id,
    );
    history = await storage.history(lease.identity.instanceId);
    expect(
      history.conversations.find((c) => c.peerMac === MAC_B)?.unreadCount,
    ).toBe(0);

    await lease.release();
    storage.close();
  });

  it("handles QuotaExceededError gracefully without throwing or breaking callers", async () => {
    const storage = await BrowserChatStorage.open();
    const lease = await storage.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
    );
    const bigBlob = new Blob([new Uint8Array(64)]);
    idb.setFailPut((storeName, value) => {
      if (storeName === "files" && value["verifiedBlob"] !== null) {
        return new DOMException("Quota full", "QuotaExceededError");
      }
      return null;
    });

    const ok = await storage.syncSnapshot(
      lease.identity,
      baseSnapshot(lease.identity, {
        fileTransfers: [
          {
            transferId: "f-big",
            direction: "incoming",
            peerMac: MAC_B,
            filename: "grande.bin",
            totalBytes: 64,
            totalChunks: 1,
            completedChunks: 1,
            progress: 100,
            status: "COMPLETED",
            retransmissions: 0,
            error: null,
            createdWallClockAt: 500,
            downloadAvailable: true,
          },
        ],
      }),
      () => ({ blob: bigBlob }),
    );

    expect(ok).toBe(true);
    expect(storage.lastError).toMatch(/cuota/i);
    const history = await storage.history(lease.identity.instanceId);
    expect(history.files).toHaveLength(1);
    expect(history.files[0]?.verifiedBlob).toBeNull();

    await lease.release();
    storage.close();
  });

  it("coalesces rapid scheduleSync writes into serialized batches", async () => {
    const storage = await BrowserChatStorage.open({ syncDebounceMs: 25 });
    const lease = await storage.acquireIdentity("Alice", () =>
      createBrowserAgentIdentity("BROWSER-Alice-aaaa11112222", MAC_A),
    );

    const p1 = storage.scheduleSync(
      lease.identity,
      baseSnapshot(lease.identity),
      () => null,
    );
    const p2 = storage.scheduleSync(
      lease.identity,
      baseSnapshot(lease.identity, {
        receivedMessages: [
          {
            messageId: "coalesced-1",
            sourceSessionId: SESSION_B,
            sourceMac: MAC_B,
            destinationMac: MAC_A,
            vlanId: 10,
            sequenceNumber: 1,
            receivedAt: 1,
            receivedWallClockAt: 900,
            payload: new TextEncoder().encode("Coalescido"),
            text: "Coalescido",
          },
        ],
      }),
      () => null,
    );

    const results = await Promise.all([p1, p2]);
    expect(results).toEqual([true, true]);
    const history = await storage.history(lease.identity.instanceId);
    expect(history.messages.map((m) => m.content)).toEqual(["Coalescido"]);

    await lease.release();
    storage.close();
  });
});
