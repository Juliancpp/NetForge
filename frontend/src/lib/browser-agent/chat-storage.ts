import { FrameType, generateUuid } from "../nfp";
import type {
  BrowserAgentIdentity,
  BrowserAgentSnapshot,
} from "./types";

const DATABASE_NAME = "netforge-browser-chat";
const DATABASE_VERSION = 2;
const MAX_MESSAGES_PER_IDENTITY = 2_000;
const MAX_FILE_BYTES_PER_IDENTITY = 20 * 1024 * 1024;
const DEFAULT_LEASE_DURATION_MS = 15_000;
const DEFAULT_SYNC_DEBOUNCE_MS = 120;
const SESSION_ACTIVE_LEASE_KEY = "netforge-browser-tab-lease";
const SESSION_PREFERRED_KEY = "netforge-browser-tab-preferred";
const PREFERRED_IDENTITY_KEY = "preferredIdentityId";
const INTERRUPTED_MESSAGE_REASON =
  "Transmisión interrumpida al recargar o cerrar la sesión.";
const INTERRUPTED_FILE_REASON =
  "Transferencia interrumpida al recargar o cerrar la sesión.";

const TERMINAL_MESSAGE_STATES = new Set(["DELIVERED", "FAILED", "CANCELLED"]);
const TERMINAL_FILE_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

export interface PersistentBrowserIdentity extends BrowserAgentIdentity {
  readonly alias: string;
  readonly createdAt: number;
  readonly lastUsedAt: number;
}

export interface StoredConversation {
  readonly id: string;
  readonly ownerIdentityId: string;
  readonly peerNodeId: string;
  readonly peerMac: string;
  readonly peerAlias: string;
  readonly lastActivityAt: number;
  readonly lastPreview: string;
  readonly unreadCount: number;
  readonly lastReadAt: number;
}

export interface StoredChatMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly ownerIdentityId: string;
  readonly peerNodeId: string;
  readonly peerMac: string;
  readonly direction: "incoming" | "outgoing";
  readonly content: string | null;
  readonly timestamp: number;
  readonly transmissionId: string | null;
  readonly sourceSessionId: string | null;
  readonly sourceMac: string;
  readonly destinationMac: string;
  readonly sequenceNumber: number;
  readonly vlanId: number;
  readonly state: string;
  readonly attempts: number;
  readonly retransmissions: number;
  readonly rttMs: number | null;
  readonly failureReason: string | null;
}

export interface StoredChatFile {
  readonly id: string;
  readonly conversationId: string;
  readonly ownerIdentityId: string;
  readonly peerNodeId: string;
  readonly peerMac: string;
  readonly direction: "incoming" | "outgoing";
  readonly filename: string;
  readonly totalBytes: number;
  readonly totalChunks: number;
  readonly completedChunks: number;
  readonly status: string;
  readonly retransmissions: number;
  readonly error: string | null;
  readonly timestamp: number;
  readonly verifiedBlob: Blob | null;
}

export interface StoredLease {
  readonly instanceId: string;
  readonly owner: string;
  readonly acquiredAt: number;
  readonly updatedAt: number;
  readonly expiresAt: number;
}

export interface DeletedConversationTombstone {
  readonly conversationId: string;
  readonly ownerIdentityId: string;
  readonly peerNodeId: string;
  readonly peerMac: string;
  readonly deletedAt: number;
  readonly deletedIds: readonly string[];
}

interface StoredMetadata {
  readonly key: string;
  readonly instanceId: string;
}

export interface ChatHistory {
  readonly conversations: readonly StoredConversation[];
  readonly messages: readonly StoredChatMessage[];
  readonly files: readonly StoredChatFile[];
  readonly tombstones?: readonly DeletedConversationTombstone[] | undefined;
}

export interface IdentityLease {
  readonly identity: PersistentBrowserIdentity;
  readonly owner: string;
  readonly persistent: boolean;
  readonly expiresAt: number;
  readonly isActive: () => boolean;
  renew(): Promise<boolean>;
  onLost(listener: (reason: string) => void): () => void;
  release(options?: { readonly preserveReloadHint?: boolean | undefined }): Promise<void>;
}

export interface BrowserChatStorageOptions {
  readonly now?: (() => number) | undefined;
  readonly leaseDurationMs?: number | undefined;
  readonly renewIntervalMs?: number | undefined;
  readonly syncDebounceMs?: number | undefined;
}

export interface SyncSnapshotOptions {
  readonly activePeerMac?: string | null | undefined;
  readonly activePeerNodeId?: string | null | undefined;
  readonly getActivePeer?:
    | (() => {
        readonly mac?: string | null | undefined;
        readonly nodeId?: string | null | undefined;
      } | null)
    | undefined;
  readonly lease?: IdentityLease | null | undefined;
  readonly onSynced?:
    | ((result: {
        readonly ok: boolean;
        readonly error: string | null;
        readonly history: ChatHistory | null;
      }) => void)
    | undefined;
}

export interface ScheduleSyncOptions extends SyncSnapshotOptions {
  readonly immediate?: boolean | undefined;
}

interface PendingSyncJob {
  readonly owner: PersistentBrowserIdentity;
  readonly snapshot: BrowserAgentSnapshot;
  readonly receivedFile: (transferId: string) => { blob: Blob } | null;
  readonly options: SyncSnapshotOptions | undefined;
  readonly waiters: Array<(persisted: boolean) => void>;
}

interface SessionActiveLeaseHint {
  readonly instanceId: string;
  readonly owner: string;
}

interface SessionPreferredHint {
  readonly instanceId: string;
  readonly alias: string;
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function onAllRequests<const T extends readonly IDBRequest[]>(
  requests: T,
  callback: (results: {
    [K in keyof T]: T[K] extends IDBRequest<infer R> ? R : never;
  }) => void,
): void {
  const results = new Array<unknown>(requests.length);
  let remaining = requests.length;
  if (remaining === 0) {
    callback(results as never);
    return;
  }
  requests.forEach((request, index) => {
    request.onsuccess = () => {
      results[index] = request.result;
      remaining -= 1;
      if (remaining === 0) callback(results as never);
    };
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("identities")) {
        const identities = database.createObjectStore("identities", {
          keyPath: "instanceId",
        });
        identities.createIndex("lastUsedAt", "lastUsedAt");
      }
      if (!database.objectStoreNames.contains("conversations")) {
        const conversations = database.createObjectStore("conversations", {
          keyPath: "id",
        });
        conversations.createIndex("ownerIdentityId", "ownerIdentityId");
      }
      if (!database.objectStoreNames.contains("messages")) {
        const messages = database.createObjectStore("messages", {
          keyPath: "id",
        });
        messages.createIndex("ownerIdentityId", "ownerIdentityId");
        messages.createIndex("conversationId", "conversationId");
      }
      if (!database.objectStoreNames.contains("files")) {
        const files = database.createObjectStore("files", { keyPath: "id" });
        files.createIndex("ownerIdentityId", "ownerIdentityId");
        files.createIndex("conversationId", "conversationId");
      }
      if (!database.objectStoreNames.contains("leases")) {
        database.createObjectStore("leases", { keyPath: "instanceId" });
      }
      if (!database.objectStoreNames.contains("tombstones")) {
        const tombstones = database.createObjectStore("tombstones", {
          keyPath: "conversationId",
        });
        tombstones.createIndex("ownerIdentityId", "ownerIdentityId");
      }
      if (!database.objectStoreNames.contains("metadata")) {
        database.createObjectStore("metadata", { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB is unavailable"));
    request.onblocked = () =>
      reject(new Error("IndexedDB upgrade is blocked"));
  });
}

function normalizeProfileKey(alias: string): string {
  return alias.trim().toLowerCase();
}

function conversationId(ownerIdentityId: string, peerNodeId: string): string {
  return `${ownerIdentityId}|${peerNodeId}`;
}

function parseConversationId(id: string): {
  ownerIdentityId: string;
  peerNodeId: string;
} {
  const sep = id.indexOf("|");
  if (sep < 0) return { ownerIdentityId: "", peerNodeId: id };
  return {
    ownerIdentityId: id.slice(0, sep),
    peerNodeId: id.slice(sep + 1),
  };
}

function peerAlias(nodeId: string): string {
  if (nodeId.startsWith("BROWSER-")) {
    return nodeId.slice("BROWSER-".length).replace(/-[0-9a-f]{12}$/i, "");
  }
  return nodeId;
}

function normalizeConversation(raw: StoredConversation): StoredConversation {
  return {
    ...raw,
    unreadCount:
      typeof raw.unreadCount === "number" &&
      Number.isFinite(raw.unreadCount) &&
      raw.unreadCount >= 0
        ? raw.unreadCount
        : 0,
    lastReadAt:
      typeof raw.lastReadAt === "number" && Number.isFinite(raw.lastReadAt)
        ? raw.lastReadAt
        : 0,
  };
}

function isTerminalMessageState(state: string): boolean {
  return TERMINAL_MESSAGE_STATES.has(state.toUpperCase());
}

function isTerminalFileStatus(status: string): boolean {
  return TERMINAL_FILE_STATUSES.has(status.toUpperCase());
}

function messageProgressRank(state: string): number {
  switch (state.toUpperCase()) {
    case "DELIVERED":
      return 50;
    case "FAILED":
    case "CANCELLED":
      return 40;
    case "RETRANSMITTING":
      return 30;
    case "WAITING_ACK":
      return 20;
    case "SENDING":
      return 10;
    default:
      return 5;
  }
}

function fileProgressRank(status: string): number {
  switch (status.toUpperCase()) {
    case "COMPLETED":
      return 50;
    case "FAILED":
    case "CANCELLED":
      return 40;
    case "VERIFYING":
      return 30;
    case "SENDING":
    case "RECEIVING":
      return 20;
    case "PREPARING":
      return 10;
    default:
      return 5;
  }
}

function mergeMessage(
  existing: StoredChatMessage | undefined,
  incoming: StoredChatMessage,
): StoredChatMessage {
  if (!existing) return incoming;
  const existingTerminal = isTerminalMessageState(existing.state);
  const incomingTerminal = isTerminalMessageState(incoming.state);
  if (existingTerminal && !incomingTerminal) return existing;
  if (existing.state.toUpperCase() === "DELIVERED") {
    return {
      ...existing,
      content: existing.content ?? incoming.content,
      rttMs: existing.rttMs ?? incoming.rttMs,
      attempts: Math.max(existing.attempts, incoming.attempts),
      retransmissions: Math.max(
        existing.retransmissions,
        incoming.retransmissions,
      ),
    };
  }
  if (existingTerminal && incomingTerminal) {
    if (incoming.state.toUpperCase() === "DELIVERED") return incoming;
    return {
      ...existing,
      content: existing.content ?? incoming.content,
      attempts: Math.max(existing.attempts, incoming.attempts),
      retransmissions: Math.max(
        existing.retransmissions,
        incoming.retransmissions,
      ),
      rttMs: incoming.rttMs ?? existing.rttMs,
      failureReason: incoming.failureReason ?? existing.failureReason,
    };
  }
  if (!existingTerminal && incomingTerminal) return incoming;
  // Both non-terminal: keep most advanced attempt/retransmission/state
  const useIncoming =
    incoming.attempts > existing.attempts ||
    (incoming.attempts === existing.attempts &&
      (incoming.retransmissions > existing.retransmissions ||
        messageProgressRank(incoming.state) >=
          messageProgressRank(existing.state)));
  const primary = useIncoming ? incoming : existing;
  return {
    ...primary,
    content: primary.content ?? existing.content ?? incoming.content,
    attempts: Math.max(existing.attempts, incoming.attempts),
    retransmissions: Math.max(
      existing.retransmissions,
      incoming.retransmissions,
    ),
  };
}

function mergeFile(
  existing: StoredChatFile | undefined,
  incoming: StoredChatFile,
): StoredChatFile {
  if (!existing) return incoming;
  const preservedBlob = incoming.verifiedBlob ?? existing.verifiedBlob ?? null;
  const existingTerminal = isTerminalFileStatus(existing.status);
  const incomingTerminal = isTerminalFileStatus(incoming.status);
  if (existingTerminal && !incomingTerminal) {
    return preservedBlob === existing.verifiedBlob
      ? existing
      : { ...existing, verifiedBlob: preservedBlob };
  }
  if (existing.status.toUpperCase() === "COMPLETED") {
    return {
      ...existing,
      completedChunks: Math.max(
        existing.completedChunks,
        incoming.completedChunks,
      ),
      retransmissions: Math.max(
        existing.retransmissions,
        incoming.retransmissions,
      ),
      verifiedBlob: preservedBlob,
    };
  }
  if (existingTerminal && incomingTerminal) {
    if (incoming.status.toUpperCase() === "COMPLETED") {
      return { ...incoming, verifiedBlob: preservedBlob };
    }
    return {
      ...existing,
      completedChunks: Math.max(
        existing.completedChunks,
        incoming.completedChunks,
      ),
      retransmissions: Math.max(
        existing.retransmissions,
        incoming.retransmissions,
      ),
      error: incoming.error ?? existing.error,
      verifiedBlob: preservedBlob,
    };
  }
  if (!existingTerminal && incomingTerminal) {
    return { ...incoming, verifiedBlob: preservedBlob };
  }
  const useIncoming =
    incoming.completedChunks > existing.completedChunks ||
    (incoming.completedChunks === existing.completedChunks &&
      fileProgressRank(incoming.status) >= fileProgressRank(existing.status));
  const primary = useIncoming ? incoming : existing;
  return {
    ...primary,
    completedChunks: Math.max(
      existing.completedChunks,
      incoming.completedChunks,
    ),
    retransmissions: Math.max(
      existing.retransmissions,
      incoming.retransmissions,
    ),
    verifiedBlob: preservedBlob,
  };
}

function messagesEqual(left: StoredChatMessage, right: StoredChatMessage): boolean {
  return (
    left.conversationId === right.conversationId &&
    left.peerNodeId === right.peerNodeId &&
    left.peerMac === right.peerMac &&
    left.content === right.content &&
    left.timestamp === right.timestamp &&
    left.state === right.state &&
    left.attempts === right.attempts &&
    left.retransmissions === right.retransmissions &&
    left.rttMs === right.rttMs &&
    left.failureReason === right.failureReason
  );
}

function filesEqual(left: StoredChatFile, right: StoredChatFile): boolean {
  return (
    left.conversationId === right.conversationId &&
    left.peerNodeId === right.peerNodeId &&
    left.peerMac === right.peerMac &&
    left.completedChunks === right.completedChunks &&
    left.status === right.status &&
    left.retransmissions === right.retransmissions &&
    left.error === right.error &&
    left.verifiedBlob === right.verifiedBlob
  );
}

function conversationsEqual(
  left: StoredConversation,
  right: StoredConversation,
): boolean {
  return (
    left.peerNodeId === right.peerNodeId &&
    left.peerMac === right.peerMac &&
    left.peerAlias === right.peerAlias &&
    left.lastActivityAt === right.lastActivityAt &&
    left.lastPreview === right.lastPreview &&
    left.unreadCount === right.unreadCount &&
    left.lastReadAt === right.lastReadAt
  );
}

function readSessionActiveLease(): SessionActiveLeaseHint | null {
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(SESSION_ACTIVE_LEASE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionActiveLeaseHint> | null;
    if (
      parsed &&
      typeof parsed.instanceId === "string" &&
      typeof parsed.owner === "string"
    ) {
      return {
        instanceId: parsed.instanceId,
        owner: parsed.owner,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeSessionActiveLease(hint: SessionActiveLeaseHint | null): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (!hint) {
      sessionStorage.removeItem(SESSION_ACTIVE_LEASE_KEY);
      return;
    }
    sessionStorage.setItem(SESSION_ACTIVE_LEASE_KEY, JSON.stringify(hint));
  } catch {
    // Ignore restricted sessionStorage contexts.
  }
}

function readSessionPreferred(): SessionPreferredHint | null {
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(SESSION_PREFERRED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionPreferredHint> | null;
    if (
      parsed &&
      typeof parsed.instanceId === "string" &&
      typeof parsed.alias === "string"
    ) {
      return {
        instanceId: parsed.instanceId,
        alias: parsed.alias,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeSessionPreferred(hint: SessionPreferredHint | null): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (!hint) {
      sessionStorage.removeItem(SESSION_PREFERRED_KEY);
      return;
    }
    sessionStorage.setItem(SESSION_PREFERRED_KEY, JSON.stringify(hint));
  } catch {
    // Ignore restricted sessionStorage contexts.
  }
}

function webLockName(owner: string): string {
  return `netforge-browser-lease-owner:${owner}`;
}

async function isWebLockFree(owner: string): Promise<boolean> {
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks?.request) return false;
    return await locks.request(
      webLockName(owner),
      { ifAvailable: true },
      (lock) => Boolean(lock),
    );
  } catch {
    return false;
  }
}

async function acquireOwnerWebLock(owner: string): Promise<() => void> {
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks?.request) return () => undefined;
    let releaseLock: () => void = () => undefined;
    await new Promise<void>((resolveAcquired) => {
      void locks
        .request(webLockName(owner), { ifAvailable: true }, async (lock) => {
          resolveAcquired();
          if (!lock) return;
          await new Promise<void>((resolveHold) => {
            releaseLock = resolveHold;
          });
        })
        .catch(() => resolveAcquired());
    });
    return releaseLock;
  } catch {
    return () => undefined;
  }
}

function isQuotaError(error: unknown): boolean {
  return (
    error instanceof DOMException && error.name === "QuotaExceededError"
  );
}

function formatStorageError(error: unknown, fallback: string): string {
  if (isQuotaError(error)) {
    return "Se agotó la cuota local; elimina conversaciones o archivos antiguos.";
  }
  return error instanceof Error ? error.message : fallback;
}

export class BrowserChatStorage {
  readonly #database: IDBDatabase | null;
  readonly #volatileIdentities: PersistentBrowserIdentity[] = [];
  readonly #volatileLeases = new Map<
    string,
    { owner: string; expiresAt: number }
  >();
  readonly #now: () => number;
  readonly #leaseDurationMs: number;
  readonly #renewIntervalMs: number;
  readonly #syncDebounceMs: number;
  #lastError: string | null;
  #writeQueue: Promise<void> = Promise.resolve();
  #syncTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  #pendingSync: PendingSyncJob | null = null;
  #closed = false;

  private constructor(
    database: IDBDatabase | null,
    error: string | null,
    options: BrowserChatStorageOptions = {},
  ) {
    this.#database = database;
    this.#lastError = error;
    this.#now = options.now ?? (() => Date.now());
    this.#leaseDurationMs =
      options.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
    this.#renewIntervalMs =
      options.renewIntervalMs ?? Math.max(50, this.#leaseDurationMs / 3);
    this.#syncDebounceMs = options.syncDebounceMs ?? DEFAULT_SYNC_DEBOUNCE_MS;
  }

  static async open(
    options: BrowserChatStorageOptions = {},
  ): Promise<BrowserChatStorage> {
    if (!("indexedDB" in globalThis)) {
      return new BrowserChatStorage(
        null,
        "IndexedDB no está disponible.",
        options,
      );
    }
    try {
      return new BrowserChatStorage(await openDatabase(), null, options);
    } catch (error) {
      return new BrowserChatStorage(
        null,
        error instanceof Error
          ? error.message
          : "IndexedDB no está disponible.",
        options,
      );
    }
  }

  get available(): boolean {
    return this.#database !== null && !this.#closed;
  }

  get lastError(): string | null {
    return this.#lastError;
  }

  async preferredIdentity(): Promise<PersistentBrowserIdentity | null> {
    const now = this.#now();
    const activeLeaseHint = readSessionActiveLease();
    const preferredHint = readSessionPreferred();
    if (!this.#database || this.#closed) {
      return this.#pickPreferredIdentity(
        this.#volatileIdentities,
        [...this.#volatileLeases.entries()].map(([instanceId, lease]) => ({
          instanceId,
          owner: lease.owner,
          acquiredAt: now,
          updatedAt: now,
          expiresAt: lease.expiresAt,
        })),
        preferredHint?.instanceId ?? activeLeaseHint?.instanceId ?? null,
        null,
        null,
        now,
      );
    }
    try {
      const data = await new Promise<{
        identities: PersistentBrowserIdentity[];
        leases: StoredLease[];
        preferredMeta: StoredMetadata | undefined;
      }>((resolve, reject) => {
        const tx = this.#database!.transaction(
          ["identities", "leases", "metadata"],
          "readonly",
        );
        tx.onerror = () =>
          reject(tx.error ?? new Error("No se pudo leer la identidad preferida."));
        tx.onabort = () =>
          reject(tx.error ?? new Error("Transacción abortada."));
        const idReq = tx
          .objectStore("identities")
          .getAll() as IDBRequest<PersistentBrowserIdentity[]>;
        const leaseReq = tx
          .objectStore("leases")
          .getAll() as IDBRequest<StoredLease[]>;
        const metaReq = tx
          .objectStore("metadata")
          .get(PREFERRED_IDENTITY_KEY) as IDBRequest<
          StoredMetadata | undefined
        >;
        onAllRequests([idReq, leaseReq, metaReq], ([identities, leases, preferredMeta]) => {
          resolve({ identities, leases, preferredMeta });
        });
      });
      const reclaimableOwner =
        activeLeaseHint && (await isWebLockFree(activeLeaseHint.owner))
          ? activeLeaseHint.owner
          : null;
      return this.#pickPreferredIdentity(
        data.identities,
        data.leases,
        preferredHint?.instanceId ?? activeLeaseHint?.instanceId ?? null,
        data.preferredMeta?.instanceId ?? null,
        reclaimableOwner,
        now,
      );
    } catch (error) {
      this.#lastError = formatStorageError(
        error,
        "No se pudo consultar la identidad local.",
      );
      return null;
    }
  }

  async findIdentityByAlias(
    alias: string,
  ): Promise<PersistentBrowserIdentity | null> {
    const profileKey = normalizeProfileKey(alias);
    if (!profileKey) return null;
    const now = this.#now();
    const activeLeaseHint = readSessionActiveLease();
    const preferredHint = readSessionPreferred();
    if (!this.#database || this.#closed) {
      return (
        this.#volatileIdentities
          .filter((item) => normalizeProfileKey(item.alias) === profileKey)
          .sort((left, right) => right.lastUsedAt - left.lastUsedAt)[0] ?? null
      );
    }
    try {
      const data = await new Promise<{
        identities: PersistentBrowserIdentity[];
        leases: StoredLease[];
        preferredMeta: StoredMetadata | undefined;
      }>((resolve, reject) => {
        const tx = this.#database!.transaction(
          ["identities", "leases", "metadata"],
          "readonly",
        );
        tx.onerror = () =>
          reject(tx.error ?? new Error("No se pudo consultar el perfil local."));
        tx.onabort = () =>
          reject(tx.error ?? new Error("Transacción abortada."));
        const idReq = tx
          .objectStore("identities")
          .getAll() as IDBRequest<PersistentBrowserIdentity[]>;
        const leaseReq = tx
          .objectStore("leases")
          .getAll() as IDBRequest<StoredLease[]>;
        const metaReq = tx
          .objectStore("metadata")
          .get(PREFERRED_IDENTITY_KEY) as IDBRequest<
          StoredMetadata | undefined
        >;
        onAllRequests([idReq, leaseReq, metaReq], ([identities, leases, preferredMeta]) => {
          resolve({ identities, leases, preferredMeta });
        });
      });
      const reclaimableOwner =
        activeLeaseHint && (await isWebLockFree(activeLeaseHint.owner))
          ? activeLeaseHint.owner
          : null;
      const leaseById = new Map(
        data.leases.map((lease) => [lease.instanceId, lease]),
      );
      const tabPreferredId =
        preferredHint?.instanceId ?? activeLeaseHint?.instanceId ?? null;
      const matching = data.identities
        .filter((item) => normalizeProfileKey(item.alias) === profileKey)
        .filter((item) => {
          const lease = leaseById.get(item.instanceId);
          return (
            !lease ||
            lease.expiresAt <= now ||
            lease.owner === reclaimableOwner
          );
        })
        .sort((left, right) => {
          if (tabPreferredId === left.instanceId) return -1;
          if (tabPreferredId === right.instanceId) return 1;
          if (data.preferredMeta?.instanceId === left.instanceId) return -1;
          if (data.preferredMeta?.instanceId === right.instanceId) return 1;
          return right.lastUsedAt - left.lastUsedAt;
        });
      return matching[0] ?? null;
    } catch (error) {
      this.#lastError = formatStorageError(
        error,
        "No se pudo consultar el perfil local.",
      );
      return null;
    }
  }

  async acquireIdentity(
    alias: string,
    create: () => BrowserAgentIdentity,
  ): Promise<IdentityLease> {
    const normalizedAlias = alias.trim();
    const profileKey = normalizeProfileKey(normalizedAlias);
    const owner = generateUuid();
    const activeLeaseHint = readSessionActiveLease();
    const preferredHint = readSessionPreferred();
    const tabPreferredId =
      preferredHint?.instanceId ?? activeLeaseHint?.instanceId ?? null;
    const releaseWebLock = await acquireOwnerWebLock(owner);
    const reclaimablePriorOwner =
      activeLeaseHint &&
      activeLeaseHint.owner !== owner &&
      (await isWebLockFree(activeLeaseHint.owner))
        ? activeLeaseHint.owner
        : null;

    if (!this.#database || this.#closed) {
      const identity = this.#acquireVolatileIdentity(
        normalizedAlias,
        profileKey,
        owner,
        create,
      );
      writeSessionActiveLease({
        instanceId: identity.instanceId,
        owner,
      });
      writeSessionPreferred({
        instanceId: identity.instanceId,
        alias: normalizedAlias,
      });
      return this.#createLeaseHandle(
        identity,
        owner,
        false,
        this.#now() + this.#leaseDurationMs,
        releaseWebLock,
      );
    }

    try {
      const result = await this.#enqueueWrite(async () => {
        const now = this.#now();
        const db = this.#database;
        if (!db || this.#closed) {
          throw new Error("IndexedDB no está disponible.");
        }
        return await new Promise<{
          identity: PersistentBrowserIdentity;
          expiresAt: number;
        }>((resolve, reject) => {
          const tx = db.transaction(
            [
              "identities",
              "leases",
              "metadata",
              "messages",
              "files",
              "conversations",
            ],
            "readwrite",
          );
          let chosen: PersistentBrowserIdentity | null = null;
          const expiresAt = now + this.#leaseDurationMs;

          tx.oncomplete = () => {
            if (!chosen) {
              reject(new Error("No se pudo asignar identidad."));
              return;
            }
            resolve({ identity: chosen, expiresAt });
          };
          tx.onerror = () =>
            reject(tx.error ?? new Error("Error al adquirir identidad."));
          tx.onabort = () =>
            reject(tx.error ?? new Error("Transacción de identidad abortada."));

          const identitiesStore = tx.objectStore("identities");
          const leasesStore = tx.objectStore("leases");
          const metadataStore = tx.objectStore("metadata");
          const messagesStore = tx.objectStore("messages");
          const filesStore = tx.objectStore("files");

          const idReq = identitiesStore.getAll() as IDBRequest<
            PersistentBrowserIdentity[]
          >;
          const leaseReq = leasesStore.getAll() as IDBRequest<StoredLease[]>;
          const metaReq = metadataStore.get(
            PREFERRED_IDENTITY_KEY,
          ) as IDBRequest<StoredMetadata | undefined>;

          onAllRequests(
            [idReq, leaseReq, metaReq],
            ([identities, leases, preferredMeta]) => {
              const leaseById = new Map(
                leases.map((lease) => [lease.instanceId, lease]),
              );
              const candidates = identities
                .filter(
                  (item) => normalizeProfileKey(item.alias) === profileKey,
                )
                .sort((left, right) => {
                  if (tabPreferredId === left.instanceId) return -1;
                  if (tabPreferredId === right.instanceId) return 1;
                  if (preferredMeta?.instanceId === left.instanceId) return -1;
                  if (preferredMeta?.instanceId === right.instanceId) return 1;
                  return right.lastUsedAt - left.lastUsedAt;
                });

              const freeCandidate = candidates.find((candidate) => {
                const existingLease = leaseById.get(candidate.instanceId);
                if (!existingLease) return true;
                if (existingLease.expiresAt <= now) return true;
                if (existingLease.owner === owner) return true;
                if (
                  reclaimablePriorOwner !== null &&
                  existingLease.owner === reclaimablePriorOwner
                ) {
                  return true;
                }
                return false;
              });

              if (freeCandidate) {
                chosen = {
                  ...freeCandidate,
                  alias: normalizedAlias,
                  lastUsedAt: now,
                };
              } else {
                const created = create();
                chosen = {
                  ...created,
                  alias: normalizedAlias,
                  createdAt: now,
                  lastUsedAt: now,
                };
              }

              identitiesStore.put(chosen);
              leasesStore.put({
                instanceId: chosen.instanceId,
                owner,
                acquiredAt: now,
                updatedAt: now,
                expiresAt,
              } satisfies StoredLease);
              metadataStore.put({
                key: PREFERRED_IDENTITY_KEY,
                instanceId: chosen.instanceId,
              } satisfies StoredMetadata);

              const msgReq = messagesStore
                .index("ownerIdentityId")
                .getAll(chosen.instanceId) as IDBRequest<StoredChatMessage[]>;
              const fileReq = filesStore
                .index("ownerIdentityId")
                .getAll(chosen.instanceId) as IDBRequest<StoredChatFile[]>;
              onAllRequests([msgReq, fileReq], ([messages, files]) => {
                for (const msg of messages) {
                  if (!isTerminalMessageState(msg.state)) {
                    messagesStore.put({
                      ...msg,
                      state: "FAILED",
                      failureReason:
                        msg.failureReason ?? INTERRUPTED_MESSAGE_REASON,
                    });
                  }
                }
                for (const file of files) {
                  if (!isTerminalFileStatus(file.status)) {
                    filesStore.put({
                      ...file,
                      status: "FAILED",
                      error: file.error ?? INTERRUPTED_FILE_REASON,
                    });
                  }
                }
              });
            },
          );
        });
      });

      this.#lastError = null;
      writeSessionActiveLease({
        instanceId: result.identity.instanceId,
        owner,
      });
      writeSessionPreferred({
        instanceId: result.identity.instanceId,
        alias: normalizedAlias,
      });
      return this.#createLeaseHandle(
        result.identity,
        owner,
        true,
        result.expiresAt,
        releaseWebLock,
      );
    } catch (error) {
      this.#lastError = formatStorageError(
        error,
        "No se pudo adquirir persistencia local.",
      );
      const fallbackIdentity = this.#acquireVolatileIdentity(
        normalizedAlias,
        profileKey,
        owner,
        create,
      );
      return this.#createLeaseHandle(
        fallbackIdentity,
        owner,
        false,
        this.#now() + this.#leaseDurationMs,
        releaseWebLock,
      );
    }
  }

  async history(
    ownerIdentityId: string,
    options?: { readonly reconcileInterrupted?: boolean | undefined },
  ): Promise<ChatHistory> {
    if (!this.#database || this.#closed || !ownerIdentityId) {
      return { conversations: [], messages: [], files: [], tombstones: [] };
    }
    if (options?.reconcileInterrupted) {
      await this.reconcileInterrupted(ownerIdentityId);
    }
    try {
      return await new Promise<ChatHistory>((resolve, reject) => {
        const transaction = this.#database!.transaction(
          ["conversations", "messages", "files", "tombstones"],
          "readonly",
        );
        transaction.onerror = () =>
          reject(
            transaction.error ?? new Error("No se pudo leer el historial local."),
          );
        transaction.onabort = () =>
          reject(
            transaction.error ?? new Error("Lectura de historial abortada."),
          );
        const convReq = transaction
          .objectStore("conversations")
          .index("ownerIdentityId")
          .getAll(ownerIdentityId) as IDBRequest<StoredConversation[]>;
        const msgReq = transaction
          .objectStore("messages")
          .index("ownerIdentityId")
          .getAll(ownerIdentityId) as IDBRequest<StoredChatMessage[]>;
        const fileReq = transaction
          .objectStore("files")
          .index("ownerIdentityId")
          .getAll(ownerIdentityId) as IDBRequest<StoredChatFile[]>;
        const tombReq = transaction
          .objectStore("tombstones")
          .index("ownerIdentityId")
          .getAll(ownerIdentityId) as IDBRequest<DeletedConversationTombstone[]>;
        onAllRequests(
          [convReq, msgReq, fileReq, tombReq],
          ([conversations, messages, files, tombstones]) => {
            resolve({
              conversations: conversations.map(normalizeConversation),
              messages,
              files,
              tombstones,
            });
          },
        );
      });
    } catch (error) {
      this.#lastError = formatStorageError(
        error,
        "No se pudo leer el historial local.",
      );
      return { conversations: [], messages: [], files: [], tombstones: [] };
    }
  }

  async reconcileInterrupted(ownerIdentityId: string): Promise<void> {
    if (!this.#database || this.#closed || !ownerIdentityId) return;
    try {
      await this.#enqueueWrite(async () => {
        const db = this.#database;
        if (!db || this.#closed) return;
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(["messages", "files"], "readwrite");
          tx.oncomplete = () => resolve();
          tx.onerror = () =>
            reject(tx.error ?? new Error("No se pudo reconciliar el historial."));
          tx.onabort = () =>
            reject(tx.error ?? new Error("Reconciliación abortada."));
          const messagesStore = tx.objectStore("messages");
          const filesStore = tx.objectStore("files");
          const msgReq = messagesStore
            .index("ownerIdentityId")
            .getAll(ownerIdentityId) as IDBRequest<StoredChatMessage[]>;
          const fileReq = filesStore
            .index("ownerIdentityId")
            .getAll(ownerIdentityId) as IDBRequest<StoredChatFile[]>;
          onAllRequests([msgReq, fileReq], ([messages, files]) => {
            for (const msg of messages) {
              if (!isTerminalMessageState(msg.state)) {
                messagesStore.put({
                  ...msg,
                  state: "FAILED",
                  failureReason:
                    msg.failureReason ?? INTERRUPTED_MESSAGE_REASON,
                });
              }
            }
            for (const file of files) {
              if (!isTerminalFileStatus(file.status)) {
                filesStore.put({
                  ...file,
                  status: "FAILED",
                  error: file.error ?? INTERRUPTED_FILE_REASON,
                });
              }
            }
          });
        });
      });
    } catch (error) {
      this.#lastError = formatStorageError(
        error,
        "No se pudieron actualizar las transmisiones interrumpidas.",
      );
    }
  }

  async markConversationRead(
    ownerIdentityId: string,
    targetConversationId: string,
  ): Promise<void> {
    if (!this.#database || this.#closed) return;
    try {
      await this.#enqueueWrite(async () => {
        const db = this.#database;
        if (!db || this.#closed) return;
        const now = this.#now();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("conversations", "readwrite");
          tx.oncomplete = () => resolve();
          tx.onerror = () =>
            reject(
              tx.error ?? new Error("No se pudo marcar como leída la conversación."),
            );
          tx.onabort = () =>
            reject(tx.error ?? new Error("Lectura de conversación abortada."));
          const store = tx.objectStore("conversations");
          const getReq = store.get(
            targetConversationId,
          ) as IDBRequest<StoredConversation | undefined>;
          getReq.onsuccess = () => {
            const current = getReq.result;
            if (!current || current.ownerIdentityId !== ownerIdentityId) return;
            const normalized = normalizeConversation(current);
            if (normalized.unreadCount === 0 && normalized.lastReadAt >= now) {
              return;
            }
            store.put({
              ...normalized,
              unreadCount: 0,
              lastReadAt: Math.max(normalized.lastReadAt, now),
            });
          };
        });
      });
    } catch (error) {
      this.#lastError = formatStorageError(
        error,
        "No se pudo actualizar el conteo de no leídos.",
      );
    }
  }

  scheduleSync(
    owner: PersistentBrowserIdentity,
    snapshot: BrowserAgentSnapshot,
    receivedFile: (transferId: string) => { blob: Blob } | null,
    options?: ScheduleSyncOptions,
  ): Promise<boolean> {
    if (options?.lease && !options.lease.isActive()) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const existingWaiters = this.#pendingSync?.waiters ?? [];
      this.#pendingSync = {
        owner,
        snapshot,
        receivedFile,
        options,
        waiters: [...existingWaiters, resolve],
      };
      if (options?.immediate) {
        this.#clearSyncTimer();
        void this.#flushPendingSync();
        return;
      }
      if (this.#syncTimer === null) {
        this.#syncTimer = globalThis.setTimeout(() => {
          this.#syncTimer = null;
          void this.#flushPendingSync();
        }, this.#syncDebounceMs);
      }
    });
  }

  async flushSync(): Promise<void> {
    this.#clearSyncTimer();
    await this.#flushPendingSync();
    await this.#writeQueue;
  }

  cancelScheduledSync(): void {
    this.#clearSyncTimer();
    const pending = this.#pendingSync;
    this.#pendingSync = null;
    if (pending) {
      for (const resolve of pending.waiters) resolve(false);
    }
  }

  async syncSnapshot(
    owner: PersistentBrowserIdentity,
    snapshot: BrowserAgentSnapshot,
    receivedFile: (transferId: string) => { blob: Blob } | null,
    options?: SyncSnapshotOptions,
  ): Promise<boolean> {
    if (!this.#database || this.#closed) return false;
    if (options?.lease && !options.lease.isActive()) return false;
    return await this.#enqueueWrite(async () => {
      if (options?.lease && !options.lease.isActive()) return false;
      return await this.#syncSnapshotInternal(
        owner,
        snapshot,
        receivedFile,
        options,
      );
    });
  }

  async deleteConversation(
    id: string,
    options?: {
      readonly peerMac?: string | undefined;
      readonly extraDeletedIds?: readonly string[] | undefined;
    },
  ): Promise<void> {
    this.cancelScheduledSync();
    if (!this.#database || this.#closed) return;
    const { ownerIdentityId, peerNodeId } = parseConversationId(id);
    if (!ownerIdentityId) return;
    const extraDeletedIds = options?.extraDeletedIds ?? [];
    try {
      await this.#enqueueWrite(async () => {
        const db = this.#database;
        if (!db || this.#closed) return;
        const deletedAt = this.#now();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(
            ["conversations", "messages", "files", "tombstones"],
            "readwrite",
          );
          tx.oncomplete = () => resolve();
          tx.onerror = () =>
            reject(
              tx.error ?? new Error("No se pudo eliminar la conversación."),
            );
          tx.onabort = () =>
            reject(tx.error ?? new Error("Eliminación abortada."));

          const convStore = tx.objectStore("conversations");
          const msgStore = tx.objectStore("messages");
          const fileStore = tx.objectStore("files");
          const tombStore = tx.objectStore("tombstones");

          const convReq = convStore.get(id) as IDBRequest<
            StoredConversation | undefined
          >;
          const msgReq = msgStore
            .index("ownerIdentityId")
            .getAll(ownerIdentityId) as IDBRequest<StoredChatMessage[]>;
          const fileReq = fileStore
            .index("ownerIdentityId")
            .getAll(ownerIdentityId) as IDBRequest<StoredChatFile[]>;
          const tombReq = tombStore.get(id) as IDBRequest<
            DeletedConversationTombstone | undefined
          >;

          onAllRequests(
            [convReq, msgReq, fileReq, tombReq],
            ([conv, messages, files, existingTomb]) => {
              const peerMac =
                conv?.peerMac ??
                options?.peerMac ??
                existingTomb?.peerMac ??
                "";
              const deletedIds = new Set<string>([
                ...(existingTomb?.deletedIds ?? []),
                ...extraDeletedIds,
              ]);
              convStore.delete(id);
              for (const message of messages) {
                if (
                  message.conversationId === id ||
                  (peerMac && message.peerMac === peerMac)
                ) {
                  deletedIds.add(message.id);
                  msgStore.delete(message.id);
                }
              }
              for (const file of files) {
                if (
                  file.conversationId === id ||
                  (peerMac && file.peerMac === peerMac)
                ) {
                  deletedIds.add(file.id);
                  fileStore.delete(file.id);
                }
              }
              tombStore.put({
                conversationId: id,
                ownerIdentityId,
                peerNodeId,
                peerMac,
                deletedAt: Math.max(deletedAt, existingTomb?.deletedAt ?? 0),
                deletedIds: [...deletedIds].slice(-MAX_MESSAGES_PER_IDENTITY),
              } satisfies DeletedConversationTombstone);
            },
          );
        });
      });
      this.#lastError = null;
    } catch (error) {
      this.#lastError = formatStorageError(
        error,
        "No se pudo eliminar la conversación local.",
      );
    }
  }

  close(): void {
    this.#closed = true;
    this.cancelScheduledSync();
    this.#database?.close();
  }

  #clearSyncTimer(): void {
    if (this.#syncTimer !== null) {
      globalThis.clearTimeout(this.#syncTimer);
      this.#syncTimer = null;
    }
  }

  async #flushPendingSync(): Promise<void> {
    const job = this.#pendingSync;
    if (!job) return;
    this.#pendingSync = null;
    const ok = await this.syncSnapshot(
      job.owner,
      job.snapshot,
      job.receivedFile,
      job.options,
    );
    if (job.options?.onSynced) {
      const latestHistory = ok
        ? await this.history(job.owner.instanceId)
        : null;
      job.options.onSynced({
        ok,
        error: this.#lastError,
        history: latestHistory,
      });
    }
    for (const resolve of job.waiters) resolve(ok);
  }

  #enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.#writeQueue.then(operation, operation);
    this.#writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  #pickPreferredIdentity(
    identities: readonly PersistentBrowserIdentity[],
    leases: readonly StoredLease[],
    tabPreferredId: string | null,
    preferredMetaId: string | null,
    reclaimableOwner: string | null,
    now: number,
  ): PersistentBrowserIdentity | null {
    const leaseById = new Map(
      leases.map((lease) => [lease.instanceId, lease]),
    );
    const isAvailable = (identity: PersistentBrowserIdentity) => {
      const lease = leaseById.get(identity.instanceId);
      if (!lease) return true;
      if (lease.expiresAt <= now) return true;
      if (reclaimableOwner !== null && lease.owner === reclaimableOwner) {
        return true;
      }
      return false;
    };
    if (tabPreferredId) {
      const fromTab = identities.find(
        (item) => item.instanceId === tabPreferredId && isAvailable(item),
      );
      if (fromTab) return fromTab;
    }
    if (preferredMetaId) {
      const fromMeta = identities.find(
        (item) => item.instanceId === preferredMetaId && isAvailable(item),
      );
      if (fromMeta) return fromMeta;
    }
    return (
      [...identities]
        .filter(isAvailable)
        .sort((left, right) => right.lastUsedAt - left.lastUsedAt)[0] ?? null
    );
  }

  #acquireVolatileIdentity(
    normalizedAlias: string,
    profileKey: string,
    owner: string,
    create: () => BrowserAgentIdentity,
  ): PersistentBrowserIdentity {
    const now = this.#now();
    const existing = [...this.#volatileIdentities]
      .filter((item) => normalizeProfileKey(item.alias) === profileKey)
      .sort((left, right) => right.lastUsedAt - left.lastUsedAt)
      .find((candidate) => {
        const lease = this.#volatileLeases.get(candidate.instanceId);
        return !lease || lease.expiresAt <= now || lease.owner === owner;
      });
    if (existing) {
      const updated: PersistentBrowserIdentity = {
        ...existing,
        alias: normalizedAlias,
        lastUsedAt: now,
      };
      const idx = this.#volatileIdentities.findIndex(
        (item) => item.instanceId === existing.instanceId,
      );
      if (idx >= 0) this.#volatileIdentities[idx] = updated;
      this.#volatileLeases.set(updated.instanceId, {
        owner,
        expiresAt: now + this.#leaseDurationMs,
      });
      return updated;
    }
    const created = create();
    const identity: PersistentBrowserIdentity = {
      ...created,
      alias: normalizedAlias,
      createdAt: now,
      lastUsedAt: now,
    };
    this.#volatileIdentities.push(identity);
    this.#volatileLeases.set(identity.instanceId, {
      owner,
      expiresAt: now + this.#leaseDurationMs,
    });
    return identity;
  }

  #createLeaseHandle(
    identity: PersistentBrowserIdentity,
    owner: string,
    persistent: boolean,
    initialExpiresAt: number,
    releaseWebLock: () => void,
  ): IdentityLease {
    let released = false;
    let lost = false;
    let expiresAt = initialExpiresAt;
    let leaseOpQueue: Promise<void> = Promise.resolve();
    const lostListeners = new Set<(reason: string) => void>();

    const triggerLost = (reason: string) => {
      if (lost || released) return;
      lost = true;
      stopTimer();
      removeVisibilityListener();
      releaseWebLock();
      const hint = readSessionActiveLease();
      if (hint?.owner === owner) writeSessionActiveLease(null);
      for (const listener of [...lostListeners]) {
        try {
          listener(reason);
        } catch {
          // Ignore listener failure.
        }
      }
    };

    const runLeaseOp = <T>(op: () => Promise<T>): Promise<T> => {
      const next = leaseOpQueue.then(op, op);
      leaseOpQueue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    };

    const renew = (): Promise<boolean> =>
      runLeaseOp(async () => {
        if (released || lost) return false;
        if (!persistent || !this.#database || this.#closed) {
          expiresAt = this.#now() + this.#leaseDurationMs;
          if (!persistent) {
            this.#volatileLeases.set(identity.instanceId, {
              owner,
              expiresAt,
            });
          }
          return true;
        }
        const now = this.#now();
        try {
          const outcome = await new Promise<
            { ok: true; expiresAt: number } | { ok: false; reason: string }
          >((resolve, reject) => {
            const tx = this.#database!.transaction(
              ["leases", "identities"],
              "readwrite",
            );
            let result:
              | { ok: true; expiresAt: number }
              | { ok: false; reason: string } = {
              ok: false,
              reason: "El lease de identidad expiró.",
            };
            tx.oncomplete = () => resolve(result);
            tx.onerror = () =>
              reject(
                tx.error ?? new Error("No se pudo renovar el lease local."),
              );
            tx.onabort = () =>
              reject(tx.error ?? new Error("Renovación de lease abortada."));
            const leaseStore = tx.objectStore("leases");
            const idStore = tx.objectStore("identities");
            const getLease = leaseStore.get(
              identity.instanceId,
            ) as IDBRequest<StoredLease | undefined>;
            const getId = idStore.get(identity.instanceId) as IDBRequest<
              PersistentBrowserIdentity | undefined
            >;
            onAllRequests([getLease, getId], ([currentLease, currentId]) => {
              if (!currentLease) {
                result = {
                  ok: false,
                  reason: "Se perdió la sesión exclusiva en este navegador.",
                };
                return;
              }
              if (currentLease.owner !== owner) {
                result = {
                  ok: false,
                  reason:
                    "Esta identidad fue adquirida por otra pestaña tras expirar el lease.",
                };
                return;
              }
              if (currentLease.expiresAt <= now) {
                leaseStore.delete(identity.instanceId);
                result = {
                  ok: false,
                  reason:
                    "El lease de sesión expiró por inactividad; vuelve a unirte para evitar conexiones duplicadas.",
                };
                return;
              }
              const nextExpiry = now + this.#leaseDurationMs;
              leaseStore.put({
                ...currentLease,
                updatedAt: now,
                expiresAt: nextExpiry,
              } satisfies StoredLease);
              if (currentId) {
                idStore.put({ ...currentId, lastUsedAt: now });
              }
              result = { ok: true, expiresAt: nextExpiry };
            });
          });
          if (released || lost) return false;
          if (!outcome.ok) {
            triggerLost(outcome.reason);
            return false;
          }
          expiresAt = outcome.expiresAt;
          return true;
        } catch (error) {
          const message = formatStorageError(
            error,
            "No se pudo renovar la exclusividad de la pestaña.",
          );
          this.#lastError = message;
          triggerLost(message);
          return false;
        }
      });

    let timer: ReturnType<typeof globalThis.setInterval> | null = null;
    const stopTimer = () => {
      if (timer !== null) {
        globalThis.clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "visible" &&
        !released &&
        !lost
      ) {
        void renew();
      }
    };
    const removeVisibilityListener = () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
    if (typeof window !== "undefined") {
      timer = globalThis.setInterval(() => {
        void renew();
      }, this.#renewIntervalMs);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    const release = (releaseOptions?: {
      readonly preserveReloadHint?: boolean | undefined;
    }): Promise<void> =>
      runLeaseOp(async () => {
        if (released) return;
        released = true;
        stopTimer();
        removeVisibilityListener();
        releaseWebLock();
        if (!releaseOptions?.preserveReloadHint) {
          const hint = readSessionActiveLease();
          if (hint?.owner === owner) writeSessionActiveLease(null);
        }
        if (!persistent || !this.#database || this.#closed) {
          const current = this.#volatileLeases.get(identity.instanceId);
          if (current?.owner === owner) {
            this.#volatileLeases.delete(identity.instanceId);
          }
          return;
        }
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = this.#database!.transaction("leases", "readwrite");
            tx.oncomplete = () => resolve();
            tx.onerror = () =>
              reject(tx.error ?? new Error("No se pudo liberar el lease."));
            tx.onabort = () =>
              reject(tx.error ?? new Error("Liberación de lease abortada."));
            const store = tx.objectStore("leases");
            const req = store.get(identity.instanceId) as IDBRequest<
              StoredLease | undefined
            >;
            req.onsuccess = () => {
              if (req.result?.owner === owner) {
                store.delete(identity.instanceId);
              }
            };
          });
        } catch {
          // Best-effort release on close/unload.
        }
      });

    return {
      identity,
      owner,
      persistent,
      get expiresAt() {
        return expiresAt;
      },
      isActive: () => !released && !lost,
      renew,
      onLost: (listener) => {
        lostListeners.add(listener);
        return () => lostListeners.delete(listener);
      },
      release,
    };
  }

  async #syncSnapshotInternal(
    owner: PersistentBrowserIdentity,
    snapshot: BrowserAgentSnapshot,
    receivedFile: (transferId: string) => { blob: Blob } | null,
    options?: SyncSnapshotOptions,
  ): Promise<boolean> {
    if (!this.#database || this.#closed) return false;
    try {
      await this.#runSyncTransaction(
        owner,
        snapshot,
        receivedFile,
        options,
        true,
      );
      this.#lastError = null;
      return true;
    } catch (error) {
      this.#lastError = formatStorageError(
        error,
        "No se pudo guardar el historial local.",
      );
      if (isQuotaError(error)) {
        try {
          await this.#runSyncTransaction(
            owner,
            snapshot,
            receivedFile,
            options,
            false,
          );
          return true;
        } catch (fallbackError) {
          this.#lastError = formatStorageError(
            fallbackError,
            "Se agotó la cuota local; elimina conversaciones o archivos antiguos.",
          );
        }
      }
      return false;
    }
  }

  async #runSyncTransaction(
    owner: PersistentBrowserIdentity,
    snapshot: BrowserAgentSnapshot,
    receivedFile: (transferId: string) => { blob: Blob } | null,
    options: SyncSnapshotOptions | undefined,
    includeNewBlobs: boolean,
  ): Promise<void> {
    const db = this.#database;
    if (!db || this.#closed) return;

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        ["conversations", "messages", "files", "tombstones"],
        "readwrite",
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error("No se pudo persistir la conversación."));
      tx.onabort = () =>
        reject(tx.error ?? new Error("Persistencia abortada."));

      const convStore = tx.objectStore("conversations");
      const msgStore = tx.objectStore("messages");
      const fileStore = tx.objectStore("files");
      const tombStore = tx.objectStore("tombstones");

      const convReq = convStore
        .index("ownerIdentityId")
        .getAll(owner.instanceId) as IDBRequest<StoredConversation[]>;
      const msgReq = msgStore
        .index("ownerIdentityId")
        .getAll(owner.instanceId) as IDBRequest<StoredChatMessage[]>;
      const fileReq = fileStore
        .index("ownerIdentityId")
        .getAll(owner.instanceId) as IDBRequest<StoredChatFile[]>;
      const tombReq = tombStore
        .index("ownerIdentityId")
        .getAll(owner.instanceId) as IDBRequest<DeletedConversationTombstone[]>;

      onAllRequests(
        [convReq, msgReq, fileReq, tombReq],
        ([existingConvs, existingMsgs, existingFiles, tombstones]) => {
          const convMap = new Map<string, StoredConversation>(
            existingConvs.map((item) => [item.id, normalizeConversation(item)]),
          );
          const convByMac = new Map<string, StoredConversation>();
          for (const conv of convMap.values()) {
            convByMac.set(conv.peerMac, conv);
          }
          const msgMap = new Map<string, StoredChatMessage>(
            existingMsgs.map((item) => [item.id, item]),
          );
          const fileMap = new Map<string, StoredChatFile>(
            existingFiles.map((item) => [item.id, item]),
          );
          const tombMap = new Map<string, DeletedConversationTombstone>(
            tombstones.map((item) => [item.conversationId, item]),
          );
          const tombByMac = new Map<string, DeletedConversationTombstone>();
          for (const tomb of tombstones) {
            if (tomb.peerMac) tombByMac.set(tomb.peerMac, tomb);
          }

          const resolvePeerNodeId = (mac: string): string => {
            const live = snapshot.peers.find(
              (candidate) => candidate.virtualMac === mac,
            );
            if (live) return live.nodeId;
            const knownConv = convByMac.get(mac);
            if (knownConv) return knownConv.peerNodeId;
            return mac;
          };

          const isTombstoned = (
            convId: string,
            peerMac: string,
            recordId: string,
            timestamp: number,
          ): boolean => {
            const tomb = tombMap.get(convId) ?? tombByMac.get(peerMac);
            if (!tomb) return false;
            if (tomb.deletedIds.includes(recordId)) return true;
            return timestamp < tomb.deletedAt;
          };

          const isActiveConversation = (
            convId: string,
            peerMac: string,
            peerNodeId: string,
          ): boolean => {
            const dynamicActive = options?.getActivePeer?.() ?? null;
            const activeMac = dynamicActive?.mac ?? options?.activePeerMac ?? null;
            const activeNodeId =
              dynamicActive?.nodeId ?? options?.activePeerNodeId ?? null;
            if (
              activeMac &&
              activeMac.toUpperCase() === peerMac.toUpperCase()
            ) {
              return true;
            }
            if (
              activeNodeId &&
              (activeNodeId === peerNodeId ||
                conversationId(owner.instanceId, activeNodeId) === convId)
            ) {
              return true;
            }
            return false;
          };

          const dirtyConversations = new Set<string>();

          const touchConv = (
            peerNodeId: string,
            peerMac: string,
            preview: string,
            timestamp: number,
            incrementUnread: boolean,
          ) => {
            const id = conversationId(owner.instanceId, peerNodeId);
            const current = convMap.get(id);
            const activeNow = isActiveConversation(id, peerMac, peerNodeId);
            const currentLastRead = current?.lastReadAt ?? 0;
            const nextUnread =
              activeNow
                ? 0
                : (current?.unreadCount ?? 0) + (incrementUnread ? 1 : 0);
            const nextLastRead = activeNow
              ? Math.max(currentLastRead, timestamp)
              : currentLastRead;
            const shouldAdvanceActivity =
              !current || timestamp >= current.lastActivityAt;
            const nextConv: StoredConversation = {
              id,
              ownerIdentityId: owner.instanceId,
              peerNodeId,
              peerMac,
              peerAlias: peerAlias(peerNodeId),
              lastActivityAt: shouldAdvanceActivity
                ? timestamp
                : current.lastActivityAt,
              lastPreview: shouldAdvanceActivity
                ? preview.slice(0, 160)
                : current.lastPreview,
              unreadCount: nextUnread,
              lastReadAt: nextLastRead,
            };
            if (!current || !conversationsEqual(current, nextConv)) {
              convMap.set(id, nextConv);
              convByMac.set(peerMac, nextConv);
              dirtyConversations.add(id);
            }
          };

          for (const item of snapshot.receivedMessages) {
            const peerNodeId = resolvePeerNodeId(item.sourceMac);
            const convId = conversationId(owner.instanceId, peerNodeId);
            const id = `${owner.instanceId}|received|${item.messageId}`;
            if (
              isTombstoned(
                convId,
                item.sourceMac,
                id,
                item.receivedWallClockAt,
              )
            ) {
              continue;
            }
            const candidate: StoredChatMessage = {
              id,
              conversationId: convId,
              ownerIdentityId: owner.instanceId,
              peerNodeId,
              peerMac: item.sourceMac,
              direction: "incoming",
              content: item.text,
              timestamp: item.receivedWallClockAt,
              transmissionId: null,
              sourceSessionId: item.sourceSessionId,
              sourceMac: item.sourceMac,
              destinationMac: item.destinationMac,
              sequenceNumber: item.sequenceNumber,
              vlanId: item.vlanId,
              state: "DELIVERED",
              attempts: 1,
              retransmissions: 0,
              rttMs: null,
              failureReason: null,
            };
            const existing = msgMap.get(id);
            const merged = mergeMessage(existing, candidate);
            if (!existing || !messagesEqual(existing, merged)) {
              msgMap.set(id, merged);
              msgStore.put(merged);
            }
            touchConv(
              peerNodeId,
              item.sourceMac,
              merged.content ?? "Mensaje binario",
              merged.timestamp,
              !existing,
            );
          }

          const transmissions = snapshot.pendingTransmission
            ? [...snapshot.transmissions, snapshot.pendingTransmission]
            : snapshot.transmissions;
          for (const item of transmissions) {
            if (item.frameType !== FrameType.DATA) continue;
            const peerNodeId = resolvePeerNodeId(item.destinationMac);
            const convId = conversationId(owner.instanceId, peerNodeId);
            const id = `${owner.instanceId}|sent|${item.transmissionId}`;
            if (
              isTombstoned(
                convId,
                item.destinationMac,
                id,
                item.createdWallClockAt,
              )
            ) {
              continue;
            }
            const candidate: StoredChatMessage = {
              id,
              conversationId: convId,
              ownerIdentityId: owner.instanceId,
              peerNodeId,
              peerMac: item.destinationMac,
              direction: "outgoing",
              content: item.applicationLabel,
              timestamp: item.createdWallClockAt,
              transmissionId: item.transmissionId,
              sourceSessionId: item.originSessionId,
              sourceMac: item.sourceMac,
              destinationMac: item.destinationMac,
              sequenceNumber: item.sequenceNumber,
              vlanId: item.vlanId,
              state: item.state,
              attempts: item.attemptCount,
              retransmissions: item.retryCount,
              rttMs: item.rttMs,
              failureReason: item.completionReason,
            };
            const existing = msgMap.get(id);
            const merged = mergeMessage(existing, candidate);
            if (!existing || !messagesEqual(existing, merged)) {
              msgMap.set(id, merged);
              msgStore.put(merged);
            }
            touchConv(
              peerNodeId,
              item.destinationMac,
              merged.content ?? "Mensaje binario",
              merged.timestamp,
              false,
            );
          }

          for (const item of snapshot.fileTransfers) {
            const peerNodeId = resolvePeerNodeId(item.peerMac);
            const convId = conversationId(owner.instanceId, peerNodeId);
            const id = `${owner.instanceId}|file|${item.direction}|${item.transferId}`;
            if (
              isTombstoned(convId, item.peerMac, id, item.createdWallClockAt)
            ) {
              continue;
            }
            const existing = fileMap.get(id);
            const needsBlob =
              includeNewBlobs &&
              item.direction === "incoming" &&
              item.status === "COMPLETED" &&
              !existing?.verifiedBlob;
            const verified = needsBlob ? receivedFile(item.transferId) : null;
            const candidate: StoredChatFile = {
              id,
              conversationId: convId,
              ownerIdentityId: owner.instanceId,
              peerNodeId,
              peerMac: item.peerMac,
              direction: item.direction,
              filename: item.filename,
              totalBytes: item.totalBytes,
              totalChunks: item.totalChunks,
              completedChunks: item.completedChunks,
              status: item.status,
              retransmissions: item.retransmissions,
              error: item.error,
              timestamp: item.createdWallClockAt,
              verifiedBlob: verified?.blob ?? existing?.verifiedBlob ?? null,
            };
            const merged = mergeFile(existing, candidate);
            if (!existing || !filesEqual(existing, merged)) {
              fileMap.set(id, merged);
              fileStore.put(merged);
            }
            touchConv(
              peerNodeId,
              item.peerMac,
              item.filename,
              merged.timestamp,
              !existing && item.direction === "incoming",
            );
          }

          for (const convId of dirtyConversations) {
            const conv = convMap.get(convId);
            if (conv) convStore.put(conv);
          }

          // Enforce message and file byte limits atomically within the same transaction.
          if (msgMap.size > MAX_MESSAGES_PER_IDENTITY) {
            const sortedMsgs = [...msgMap.values()].sort(
              (left, right) =>
                left.timestamp - right.timestamp ||
                left.id.localeCompare(right.id),
            );
            const excess = sortedMsgs.slice(
              0,
              msgMap.size - MAX_MESSAGES_PER_IDENTITY,
            );
            for (const item of excess) {
              msgStore.delete(item.id);
            }
          }

          let fileBytes = [...fileMap.values()].reduce(
            (total, item) => total + (item.verifiedBlob?.size ?? 0),
            0,
          );
          if (fileBytes > MAX_FILE_BYTES_PER_IDENTITY) {
            const sortedFiles = [...fileMap.values()].sort(
              (left, right) =>
                left.timestamp - right.timestamp ||
                left.id.localeCompare(right.id),
            );
            for (const item of sortedFiles) {
              if (fileBytes <= MAX_FILE_BYTES_PER_IDENTITY) break;
              if (!item.verifiedBlob) continue;
              fileBytes -= item.verifiedBlob.size;
              fileStore.put({ ...item, verifiedBlob: null });
            }
          }
        },
      );
    });
  }
}
