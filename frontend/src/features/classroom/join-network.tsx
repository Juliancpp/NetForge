import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Download,
  FileText,
  LogOut,
  MessageSquare,
  Network,
  Paperclip,
  Send,
  Trash2,
  Wifi,
} from "lucide-react";

import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { getClassroomEndpoints } from "@/lib/api/config";
import {
  BROWSER_FILE_SIZE_LIMIT,
  BrowserAgentEngine,
  createEphemeralBrowserIdentity,
  type BrowserAgentSnapshot,
} from "@/lib/browser-agent";
import {
  BrowserChatStorage,
  type ChatHistory,
  type DeletedConversationTombstone,
  type IdentityLease,
  type PersistentBrowserIdentity,
} from "@/lib/browser-agent/chat-storage";
import {
  classroomAdmissionErrorMessage,
  getClassroomInfo,
  requestAdmission,
} from "@/lib/classroom/api";
import {
  translateBackendError,
  translateConnectionState,
  translateTransmissionState,
} from "@/lib/i18n/es";
import { FrameType } from "@/lib/nfp";

const EMPTY_HISTORY: ChatHistory = {
  conversations: [],
  messages: [],
  files: [],
  tombstones: [],
};

const SKIP_PERSIST_EVENTS = new Set([
  "HEARTBEAT_SENT",
  "TELEMETRY_SENT",
  "TELEMETRY_ERROR",
  "NODE_LIST_IGNORED",
  "PEER_DISCOVERY_ERROR",
  "CONNECTED",
  "CONNECTING",
  "HANDSHAKING",
  "RECONNECTING",
  "RECONNECT_SCHEDULED",
  "ADMISSION_REFRESHED",
  "ADMISSION_RETRY_SCHEDULED",
  "ACK_SENT",
  "ACK_RECEIVED",
  "ACK_TIMEOUT",
  "FRAME_FILTERED",
  "DUPLICATE_DETECTED",
]);

const IMMEDIATE_PERSIST_EVENTS = new Set([
  "MESSAGE_RECEIVED",
  "TRANSMISSION_DELIVERED",
  "TRANSMISSION_FAILED",
  "FILE_TRANSFER_COMPLETED",
  "FILE_TRANSFER_FAILED",
  "CONNECTION_LOST",
  "DISCONNECTED",
  "ADMISSION_FAILED",
  "VLAN_CHANGED",
]);

function aliasPrefix(alias: string): string {
  const normalized = alias
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 36);
  if (!normalized) {
    throw new Error("Ingresa un alias que contenga letras o números.");
  }
  return `BROWSER-${normalized}`;
}

function formatPeerAlias(nodeId: string): string {
  if (nodeId.startsWith("BROWSER-")) {
    const stripped = nodeId
      .slice("BROWSER-".length)
      .replace(/-[0-9a-f]{12}$/i, "");
    return stripped || nodeId;
  }
  return nodeId;
}

function translateChatState(state: string): string {
  if (state.toUpperCase() === "CANCELLED") return "Cancelado";
  return translateTransmissionState(state);
}

function translateFileStatus(
  status: string,
  direction: "incoming" | "outgoing",
): string {
  const labels: Record<string, string> = {
    PREPARING: "Preparando",
    SENDING: "Enviando",
    RECEIVING: "Recibiendo",
    VERIFYING: "Verificando integridad",
    COMPLETED:
      direction === "incoming"
        ? "Archivo verificado"
        : "Enviado (ACK confirmado)",
    FAILED: "Transferencia fallida",
    CANCELLED: "Transferencia cancelada",
  };
  return labels[status] ?? status;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function DeliveryPipeline({
  state,
  retryCount,
}: {
  state: string;
  retryCount: number;
}) {
  const upper = state.toUpperCase();
  const sendingDone =
    upper === "WAITING_ACK" ||
    upper === "RETRANSMITTING" ||
    upper === "DELIVERED" ||
    upper === "FAILED" ||
    upper === "CANCELLED";
  const isWaiting = upper === "WAITING_ACK";
  const isRetrying = upper === "RETRANSMITTING";
  const isDelivered = upper === "DELIVERED";
  const isFailed = upper === "FAILED" || upper === "CANCELLED";

  return (
    <div className="state-pipeline" data-state={upper}>
      <span
        className={`state-pill ${upper === "SENDING" || upper === "PENDING" ? "active" : sendingDone ? "done" : ""}`}
      >
        Enviando
      </span>
      <span
        className={`state-pill ${isWaiting ? "active" : isRetrying || isDelivered ? "done" : ""}`}
      >
        Esperando confirmación
      </span>
      {(isRetrying || retryCount > 0) && (
        <span
          className={`state-pill ${isRetrying ? "active" : isDelivered ? "done" : ""}`}
        >
          Retransmitiendo
        </span>
      )}
      {isDelivered && <span className="state-pill done">Entregado</span>}
      {isFailed && (
        <span className="state-pill fail">
          {upper === "CANCELLED" ? "Cancelado" : "Fallido"}
        </span>
      )}
      {!isDelivered && !isFailed && (
        <span className="state-pill">Entregado / Fallido</span>
      )}
    </div>
  );
}

interface ConversationPeerItem {
  readonly nodeId: string;
  readonly displayAlias: string;
  readonly virtualMac: string;
  readonly vlanId: number | null;
  readonly status: "connected" | "online" | "offline";
  readonly online: boolean;
  readonly lastActivityAt: number;
  readonly lastPreview: string;
  readonly unreadCount: number;
  readonly storedConversationId: string | null;
}

type TimelineItem =
  | {
      readonly kind: "message";
      readonly id: string;
      readonly direction: "incoming" | "outgoing";
      readonly timestamp: number;
      readonly content: string | null;
      readonly state: string;
      readonly sourceMac: string;
      readonly destinationMac: string;
      readonly sequenceNumber: number;
      readonly vlanId: number;
      readonly transmissionId: string | null;
      readonly attempts: number;
      readonly retransmissions: number;
      readonly rttMs: number | null;
      readonly failureReason: string | null;
      readonly isLive: boolean;
    }
  | {
      readonly kind: "file";
      readonly id: string;
      readonly transferId: string;
      readonly direction: "incoming" | "outgoing";
      readonly timestamp: number;
      readonly peerMac: string;
      readonly filename: string;
      readonly totalBytes: number;
      readonly totalChunks: number;
      readonly completedChunks: number;
      readonly progress: number;
      readonly status: string;
      readonly retransmissions: number;
      readonly error: string | null;
      readonly downloadAvailable: boolean;
      readonly verifiedBlob: Blob | null;
      readonly isLive: boolean;
    };

function buildConversationPeers(
  ownerIdentityId: string | null,
  snapshot: BrowserAgentSnapshot | null,
  history: ChatHistory,
  participantSearch: string,
): ConversationPeerItem[] {
  const peers = snapshot
    ? snapshot.peers.filter(
        (peer) => peer.sessionId !== snapshot.session?.sessionId,
      )
    : [];
  const itemsByMac = new Map<string, ConversationPeerItem>();

  for (const peer of peers) {
    const stored = history.conversations.find(
      (item) =>
        item.peerNodeId === peer.nodeId || item.peerMac === peer.virtualMac,
    );
    itemsByMac.set(peer.virtualMac, {
      nodeId: peer.nodeId,
      displayAlias: formatPeerAlias(peer.nodeId),
      virtualMac: peer.virtualMac,
      vlanId: peer.vlanId,
      status: peer.status,
      online: peer.status === "online",
      lastActivityAt: stored?.lastActivityAt ?? 0,
      lastPreview: stored?.lastPreview ?? "Sin mensajes todavía",
      unreadCount: stored?.unreadCount ?? 0,
      storedConversationId:
        stored?.id ??
        (ownerIdentityId ? `${ownerIdentityId}|${peer.nodeId}` : null),
    });
  }

  for (const stored of history.conversations) {
    if (itemsByMac.has(stored.peerMac)) continue;
    itemsByMac.set(stored.peerMac, {
      nodeId: stored.peerNodeId,
      displayAlias: stored.peerAlias || formatPeerAlias(stored.peerNodeId),
      virtualMac: stored.peerMac,
      vlanId: null,
      status: "offline",
      online: false,
      lastActivityAt: stored.lastActivityAt,
      lastPreview: stored.lastPreview,
      unreadCount: stored.unreadCount,
      storedConversationId: stored.id,
    });
  }

  const query = participantSearch.trim().toLowerCase();
  return [...itemsByMac.values()]
    .filter(
      (peer) =>
        !query ||
        `${peer.displayAlias} ${peer.nodeId} ${peer.virtualMac}`
          .toLowerCase()
          .includes(query),
    )
    .sort((left, right) => {
      if (right.unreadCount !== left.unreadCount) {
        return right.unreadCount - left.unreadCount;
      }
      if (right.lastActivityAt !== left.lastActivityAt) {
        return right.lastActivityAt - left.lastActivityAt;
      }
      if (left.online !== right.online) return left.online ? -1 : 1;
      return left.displayAlias.localeCompare(right.displayAlias, "es");
    });
}

function isRecordTombstoned(
  tombstones: readonly DeletedConversationTombstone[] | undefined,
  convId: string | null,
  peerMac: string,
  recordId: string,
  timestamp: number,
): boolean {
  if (!tombstones?.length) return false;
  const tomb = tombstones.find(
    (item) =>
      (convId !== null && item.conversationId === convId) ||
      (item.peerMac !== "" && item.peerMac === peerMac),
  );
  if (!tomb) return false;
  if (tomb.deletedIds.includes(recordId)) return true;
  return timestamp < tomb.deletedAt;
}

function buildUnifiedTimeline(
  ownerIdentityId: string | null,
  snapshot: BrowserAgentSnapshot | null,
  history: ChatHistory,
  selectedConversation: ConversationPeerItem | undefined,
): TimelineItem[] {
  if (!selectedConversation) return [];
  const targetMac = selectedConversation.virtualMac;
  const targetConvId =
    selectedConversation.storedConversationId ??
    (ownerIdentityId
      ? `${ownerIdentityId}|${selectedConversation.nodeId}`
      : null);
  const itemsById = new Map<string, TimelineItem>();

  const storedFilesByTransferId = new Map(
    history.files.map((item) => [
      `${item.direction}|${item.id.split("|file|")[1]?.split("|")[1] ?? item.id}`,
      item,
    ]),
  );

  for (const item of history.messages) {
    const matchesConversation =
      (targetConvId !== null && item.conversationId === targetConvId) ||
      item.peerMac === targetMac;
    if (!matchesConversation) continue;
    if (
      isRecordTombstoned(
        history.tombstones,
        item.conversationId,
        item.peerMac,
        item.id,
        item.timestamp,
      )
    ) {
      continue;
    }
    itemsById.set(item.id, {
      kind: "message",
      id: item.id,
      direction: item.direction,
      timestamp: item.timestamp,
      content: item.content,
      state: item.state,
      sourceMac: item.sourceMac,
      destinationMac: item.destinationMac,
      sequenceNumber: item.sequenceNumber,
      vlanId: item.vlanId,
      transmissionId: item.transmissionId,
      attempts: item.attempts,
      retransmissions: item.retransmissions,
      rttMs: item.rttMs,
      failureReason: item.failureReason,
      isLive: false,
    });
  }

  for (const item of history.files) {
    const matchesConversation =
      (targetConvId !== null && item.conversationId === targetConvId) ||
      item.peerMac === targetMac;
    if (!matchesConversation) continue;
    if (
      isRecordTombstoned(
        history.tombstones,
        item.conversationId,
        item.peerMac,
        item.id,
        item.timestamp,
      )
    ) {
      continue;
    }
    const transferId =
      item.id.split("|file|")[1]?.split("|")[1] ?? item.id;
    itemsById.set(item.id, {
      kind: "file",
      id: item.id,
      transferId,
      direction: item.direction,
      timestamp: item.timestamp,
      peerMac: item.peerMac,
      filename: item.filename,
      totalBytes: item.totalBytes,
      totalChunks: item.totalChunks,
      completedChunks: item.completedChunks,
      progress:
        item.status === "COMPLETED"
          ? 100
          : item.totalChunks > 0
            ? (item.completedChunks / item.totalChunks) * 100
            : 0,
      status: item.status,
      retransmissions: item.retransmissions,
      error: item.error,
      downloadAvailable: false,
      verifiedBlob: item.verifiedBlob,
      isLive: false,
    });
  }

  if (snapshot && ownerIdentityId) {
    for (const item of snapshot.receivedMessages) {
      if (item.sourceMac !== targetMac) continue;
      const id = `${ownerIdentityId}|received|${item.messageId}`;
      if (
        isRecordTombstoned(
          history.tombstones,
          targetConvId,
          targetMac,
          id,
          item.receivedWallClockAt,
        )
      ) {
        continue;
      }
      itemsById.set(id, {
        kind: "message",
        id,
        direction: "incoming",
        timestamp: item.receivedWallClockAt,
        content: item.text,
        state: "DELIVERED",
        sourceMac: item.sourceMac,
        destinationMac: item.destinationMac,
        sequenceNumber: item.sequenceNumber,
        vlanId: item.vlanId,
        transmissionId: null,
        attempts: 1,
        retransmissions: 0,
        rttMs: null,
        failureReason: null,
        isLive: true,
      });
    }

    const transmissions = snapshot.pendingTransmission
      ? [...snapshot.transmissions, snapshot.pendingTransmission]
      : snapshot.transmissions;
    for (const item of transmissions) {
      if (item.frameType !== FrameType.DATA) continue;
      if (item.destinationMac !== targetMac) continue;
      const id = `${ownerIdentityId}|sent|${item.transmissionId}`;
      if (
        isRecordTombstoned(
          history.tombstones,
          targetConvId,
          targetMac,
          id,
          item.createdWallClockAt,
        )
      ) {
        continue;
      }
      itemsById.set(id, {
        kind: "message",
        id,
        direction: "outgoing",
        timestamp: item.createdWallClockAt,
        content: item.applicationLabel,
        state: item.state,
        sourceMac: item.sourceMac,
        destinationMac: item.destinationMac,
        sequenceNumber: item.sequenceNumber,
        vlanId: item.vlanId,
        transmissionId: item.transmissionId,
        attempts: item.attemptCount,
        retransmissions: item.retryCount,
        rttMs: item.rttMs,
        failureReason: item.completionReason,
        isLive: true,
      });
    }

    for (const item of snapshot.fileTransfers) {
      if (item.peerMac !== targetMac) continue;
      const id = `${ownerIdentityId}|file|${item.direction}|${item.transferId}`;
      if (
        isRecordTombstoned(
          history.tombstones,
          targetConvId,
          targetMac,
          id,
          item.createdWallClockAt,
        )
      ) {
        continue;
      }
      const storedFile = storedFilesByTransferId.get(
        `${item.direction}|${item.transferId}`,
      );
      itemsById.set(id, {
        kind: "file",
        id,
        transferId: item.transferId,
        direction: item.direction,
        timestamp: item.createdWallClockAt,
        peerMac: item.peerMac,
        filename: item.filename,
        totalBytes: item.totalBytes,
        totalChunks: item.totalChunks,
        completedChunks: item.completedChunks,
        progress: item.progress,
        status: item.status,
        retransmissions: item.retransmissions,
        error: item.error,
        downloadAvailable: item.downloadAvailable,
        verifiedBlob: storedFile?.verifiedBlob ?? null,
        isLive: true,
      });
    }
  }

  return [...itemsById.values()].sort(
    (left, right) =>
      left.timestamp - right.timestamp || left.id.localeCompare(right.id),
  );
}

export function JoinNetwork() {
  const endpoints = useMemo(() => getClassroomEndpoints(), []);
  const mountedRef = useRef(true);
  const engineRef = useRef<BrowserAgentEngine | null>(null);
  const storageRef = useRef<BrowserChatStorage | null>(null);
  const leaseRef = useRef<IdentityLease | null>(null);
  const leaseLostUnsubRef = useRef<(() => void) | null>(null);
  const engineUnsubRef = useRef<(() => void) | null>(null);
  const joiningRef = useRef(false);
  const aliasLookupSeqRef = useRef(0);
  const aliasRef = useRef("");
  const activePeerRef = useRef<{ mac: string | null; nodeId: string | null }>({
    mac: null,
    nodeId: null,
  });

  const [alias, setAlias] = useState("");
  const [code, setCode] = useState("");
  const [labName, setLabName] = useState("Aula NetForge");
  const [classroomEnabled, setClassroomEnabled] = useState(true);
  const [admissionRequired, setAdmissionRequired] = useState(true);
  const [snapshot, setSnapshot] = useState<BrowserAgentSnapshot | null>(null);
  const [destination, setDestination] = useState("");
  const [message, setMessage] = useState("");
  const [participantSearch, setParticipantSearch] = useState("");
  const [consultableIdentity, setConsultableIdentity] =
    useState<PersistentBrowserIdentity | null>(null);
  const [history, setHistory] = useState<ChatHistory>(EMPTY_HISTORY);
  const historyRef = useRef<ChatHistory>(EMPTY_HISTORY);
  historyRef.current = history;
  const [storageError, setStorageError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTechInfo, setShowTechInfo] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [storageReady, setStorageReady] = useState(false);
  const [classroomReady, setClassroomReady] = useState(false);

  async function refreshHistory(
    identityId: string,
    reconcileInterrupted = false,
  ) {
    const storage = storageRef.current;
    if (!storage || !mountedRef.current) return;
    const nextHistory = await storage.history(identityId, {
      reconcileInterrupted,
    });
    if (!mountedRef.current) return;
    setHistory(nextHistory);
    setStorageError(storage.lastError);
  }

  useEffect(() => {
    mountedRef.current = true;
    setHydrated(true);
    const handlePageHide = () => {
      storageRef.current?.cancelScheduledSync();
      void leaseRef.current?.release({ preserveReloadHint: true });
    };
    window.addEventListener("pagehide", handlePageHide);

    void (async () => {
      try {
        const storage = await BrowserChatStorage.open();
        if (!mountedRef.current) {
          storage.close();
          return;
        }
        storageRef.current = storage;
        setStorageError(storage.lastError);
        const preferred = await storage.preferredIdentity();
        if (!mountedRef.current || !preferred) return;
        if (!aliasRef.current.trim()) {
          aliasRef.current = preferred.alias;
          setAlias(preferred.alias);
          setConsultableIdentity(preferred);
          await refreshHistory(preferred.instanceId, true);
        }
      } catch (caught: unknown) {
        if (mountedRef.current) {
          setStorageError(
            caught instanceof Error
              ? caught.message
              : "No fue posible inicializar el almacenamiento local.",
          );
        }
      } finally {
        if (mountedRef.current) {
          setStorageReady(true);
        }
      }
    })();

    return () => {
      mountedRef.current = false;
      window.removeEventListener("pagehide", handlePageHide);
      engineUnsubRef.current?.();
      engineUnsubRef.current = null;
      leaseLostUnsubRef.current?.();
      leaseLostUnsubRef.current = null;
      const engine = engineRef.current;
      engineRef.current = null;
      if (engine) void engine.dispose();
      void leaseRef.current?.release();
      leaseRef.current = null;
      storageRef.current?.close();
      storageRef.current = null;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const info = await getClassroomInfo(endpoints.serverRestUrl);
        if (!active) return;
        setLabName(info.name);
        setClassroomEnabled(info.enabled);
        setAdmissionRequired(info.admission_required);
        if (!info.enabled) {
          setError("Esta aula se encuentra cerrada en este momento.");
        }
      } catch (caught: unknown) {
        if (active) {
          setError(
            caught instanceof Error
              ? translateBackendError(caught.message)
              : "Aula no disponible.",
          );
        }
      } finally {
        if (active) {
          setClassroomReady(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [endpoints.serverRestUrl]);

  const activeOwnerIdentityId =
    snapshot?.identity.instanceId ?? consultableIdentity?.instanceId ?? null;

  const conversationPeers = useMemo(
    () =>
      buildConversationPeers(
        activeOwnerIdentityId,
        snapshot,
        history,
        participantSearch,
      ),
    [activeOwnerIdentityId, snapshot, history, participantSearch],
  );

  const aliasCollisionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const peer of conversationPeers) {
      counts.set(peer.displayAlias, (counts.get(peer.displayAlias) ?? 0) + 1);
    }
    return counts;
  }, [conversationPeers]);

  const selectedConversation = useMemo(
    () => conversationPeers.find((peer) => peer.virtualMac === destination),
    [conversationPeers, destination],
  );

  const selectedConversationId = selectedConversation?.storedConversationId ?? null;
  const selectedUnreadCount = selectedConversation?.unreadCount ?? 0;
  const selectedNodeId = selectedConversation?.nodeId ?? null;

  useEffect(() => {
    activePeerRef.current = {
      mac: destination || null,
      nodeId: selectedNodeId,
    };
    if (
      destination &&
      selectedConversationId &&
      selectedUnreadCount > 0 &&
      activeOwnerIdentityId &&
      storageRef.current
    ) {
      const targetId = selectedConversationId;
      const ownerId = activeOwnerIdentityId;
      setHistory((prev) => ({
        ...prev,
        conversations: prev.conversations.map((item) =>
          item.id === targetId ? { ...item, unreadCount: 0 } : item,
        ),
      }));
      void storageRef.current
        .markConversationRead(ownerId, targetId)
        .then(() => {
          setStorageError(storageRef.current?.lastError ?? null);
        });
    }
  }, [
    activeOwnerIdentityId,
    destination,
    selectedConversationId,
    selectedNodeId,
    selectedUnreadCount,
  ]);

  const timeline = useMemo(
    () =>
      buildUnifiedTimeline(
        activeOwnerIdentityId,
        snapshot,
        history,
        selectedConversation,
      ),
    [activeOwnerIdentityId, snapshot, history, selectedConversation],
  );

  function handleAliasChange(nextAlias: string) {
    aliasRef.current = nextAlias;
    setAlias(nextAlias);
    setDestination("");
    if (snapshot) return;
    const lookupSeq = ++aliasLookupSeqRef.current;
    const storage = storageRef.current;
    if (!storage || !nextAlias.trim()) {
      setConsultableIdentity(null);
      setHistory(EMPTY_HISTORY);
      return;
    }
    void storage.findIdentityByAlias(nextAlias).then(async (found) => {
      if (!mountedRef.current || lookupSeq !== aliasLookupSeqRef.current) {
        return;
      }
      if (!found) {
        setConsultableIdentity(null);
        setHistory(EMPTY_HISTORY);
        return;
      }
      setConsultableIdentity(found);
      await refreshHistory(found.instanceId, true);
    });
  }

  async function join() {
    if (joiningRef.current || engineRef.current) return;
    joiningRef.current = true;
    setBusy(true);
    setError(null);
    let acquiredLease: IdentityLease | null = null;
    try {
      const normalizedAlias = alias.trim();
      const storage = storageRef.current;
      if (leaseRef.current) {
        leaseLostUnsubRef.current?.();
        leaseLostUnsubRef.current = null;
        await leaseRef.current.release();
        leaseRef.current = null;
      }

      if (storage) {
        acquiredLease = await storage.acquireIdentity(normalizedAlias, () =>
          createEphemeralBrowserIdentity(aliasPrefix(normalizedAlias)),
        );
        leaseRef.current = acquiredLease;
        setStorageError(storage.lastError);
      }

      const identity: PersistentBrowserIdentity =
        acquiredLease?.identity ?? {
          ...createEphemeralBrowserIdentity(aliasPrefix(normalizedAlias)),
          alias: normalizedAlias,
          createdAt: Date.now(),
          lastUsedAt: Date.now(),
        };

      setConsultableIdentity(identity);
      await refreshHistory(identity.instanceId, false);

      if (acquiredLease) {
        const boundLease = acquiredLease;
        leaseLostUnsubRef.current = boundLease.onLost((reason) => {
          if (leaseRef.current !== boundLease || !mountedRef.current) return;
          leaseLostUnsubRef.current?.();
          leaseLostUnsubRef.current = null;
          leaseRef.current = null;
          storageRef.current?.cancelScheduledSync();
          engineUnsubRef.current?.();
          engineUnsubRef.current = null;
          const activeEngine = engineRef.current;
          engineRef.current = null;
          if (activeEngine) void activeEngine.dispose();
          setSnapshot(null);
          setDestination("");
          setError(reason);
        });
      }

      const admissionCode = admissionRequired ? code : null;
      const fetchAdmission = async () => {
        const next = await requestAdmission(endpoints.serverRestUrl, {
          node_id: identity.nodeId,
          virtual_mac: identity.virtualMac,
          code: admissionCode,
        });
        return {
          ticket: next.ticket,
          expiresInSeconds: next.expires_in_seconds,
        };
      };

      const initialAdmission = await fetchAdmission();
      const engine = new BrowserAgentEngine(identity, {
        serverRestUrl: endpoints.serverRestUrl,
        serverWebSocketUrl: endpoints.serverNfpUrl,
        admissionTicket: initialAdmission.ticket,
        admissionTicketExpiresInMs:
          initialAdmission.expiresInSeconds * 1_000,
        requestAdmissionTicket: fetchAdmission,
      });

      const unsubscribe = engine.subscribe((next, event) => {
        if (!mountedRef.current) return;
        setSnapshot(next);
        if (!storage) return;
        if (acquiredLease && !acquiredLease.isActive()) return;
        if (SKIP_PERSIST_EVENTS.has(event.type)) return;
        if (event.type === "PEERS_UPDATED") {
          const needsNodeResolution = historyRef.current.conversations.some(
            (conv) =>
              conv.peerNodeId === conv.peerMac &&
              next.peers.some((peer) => peer.virtualMac === conv.peerMac),
          );
          if (!needsNodeResolution) return;
        }
        const immediate = IMMEDIATE_PERSIST_EVENTS.has(event.type);
        void storage.scheduleSync(
          identity,
          next,
          (transferId) => {
            try {
              return engine.downloadFile(transferId);
            } catch {
              return null;
            }
          },
          {
            immediate,
            lease: acquiredLease,
            getActivePeer: () => activePeerRef.current,
            onSynced: ({ error: syncErr, history: nextHistory }) => {
              if (!mountedRef.current) return;
              setStorageError(syncErr);
              if (nextHistory) setHistory(nextHistory);
            },
          },
        );
      });

      engineUnsubRef.current = unsubscribe;
      engineRef.current = engine;
      try {
        const connectedSnapshot = await engine.connect();
        if (mountedRef.current) setSnapshot(connectedSnapshot);
      } catch (caught) {
        unsubscribe();
        if (engineUnsubRef.current === unsubscribe) {
          engineUnsubRef.current = null;
        }
        if (engineRef.current === engine) {
          engineRef.current = null;
        }
        await engine.dispose();
        if (mountedRef.current) setSnapshot(null);
        throw caught;
      }
    } catch (caught) {
      if (acquiredLease && leaseRef.current === acquiredLease) {
        leaseLostUnsubRef.current?.();
        leaseLostUnsubRef.current = null;
        leaseRef.current = null;
        await acquiredLease.release();
      }
      if (mountedRef.current) {
        setSnapshot(null);
        setError(
          classroomAdmissionErrorMessage(caught) ??
            (caught instanceof Error
              ? translateBackendError(caught.message)
              : "No fue posible unirse al aula."),
        );
      }
    } finally {
      joiningRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }

  function handleJoinSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      busy ||
      !classroomEnabled ||
      !alias.trim() ||
      (admissionRequired && !code)
    ) {
      return;
    }
    void join();
  }

  async function leave() {
    engineUnsubRef.current?.();
    engineUnsubRef.current = null;
    const engine = engineRef.current;
    engineRef.current = null;
    const activeIdentity = consultableIdentity;
    if (engine) {
      await engine.dispose();
      const finalSnapshot = engine.getSnapshot();
      if (storageRef.current && activeIdentity) {
        await storageRef.current.syncSnapshot(
          activeIdentity,
          finalSnapshot,
          (transferId) => {
            try {
              return engine.downloadFile(transferId);
            } catch {
              return null;
            }
          },
          {
            lease: leaseRef.current,
            getActivePeer: () => activePeerRef.current,
          },
        );
      }
    }
    await storageRef.current?.flushSync();
    leaseLostUnsubRef.current?.();
    leaseLostUnsubRef.current = null;
    await leaseRef.current?.release();
    leaseRef.current = null;
    if (activeIdentity) {
      await refreshHistory(activeIdentity.instanceId, true);
    }
    setSnapshot(null);
    setDestination("");
    setMessage("");
    setCode("");
    setFile(null);
    setError(null);
  }

  const isEngineConnected = snapshot?.connectionState === "CONNECTED";
  const selectedIncompatibleVlan = Boolean(
    snapshot &&
      selectedConversation &&
      selectedConversation.vlanId !== null &&
      snapshot.session?.vlanId !== undefined &&
      selectedConversation.vlanId !== snapshot.session.vlanId,
  );
  const canSendToSelected = Boolean(
    snapshot &&
      isEngineConnected &&
      destination &&
      selectedConversation?.online &&
      !selectedIncompatibleVlan,
  );

  function send() {
    if (
      !engineRef.current ||
      !canSendToSelected ||
      !destination ||
      !message.trim()
    ) {
      return;
    }
    try {
      engineRef.current.sendMessage(destination, message.trim());
      setSnapshot(engineRef.current.getSnapshot());
      setMessage("");
      setError(null);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? translateBackendError(caught.message)
          : "No se pudo enviar el mensaje.",
      );
    }
  }

  async function sendFile() {
    if (!engineRef.current || !canSendToSelected || !destination || !file) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await engineRef.current.sendFile(destination, file);
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (caught) {
      setError(
        caught instanceof Error
          ? translateBackendError(caught.message)
          : "No se pudo transferir el archivo.",
      );
    } finally {
      setBusy(false);
    }
  }

  function handleDeleteSelectedConversation() {
    if (
      !activeOwnerIdentityId ||
      !selectedConversation ||
      !window.confirm(
        "¿Eliminar esta conversación y sus archivos guardados en este navegador?",
      )
    ) {
      return;
    }
    const targetConvId =
      selectedConversation.storedConversationId ??
      `${activeOwnerIdentityId}|${selectedConversation.nodeId}`;
    const extraDeletedIds = timeline.map((entry) => entry.id);
    const peerMac = selectedConversation.virtualMac;
    setDestination("");
    setHistory((prev) => ({
      ...prev,
      conversations: prev.conversations.filter((c) => c.id !== targetConvId),
      messages: prev.messages.filter(
        (m) => m.conversationId !== targetConvId && m.peerMac !== peerMac,
      ),
      files: prev.files.filter(
        (f) => f.conversationId !== targetConvId && f.peerMac !== peerMac,
      ),
    }));
    void storageRef.current
      ?.deleteConversation(targetConvId, { peerMac, extraDeletedIds })
      .then(() => refreshHistory(activeOwnerIdentityId, false));
  }

  function renderConversationWorkspace(readOnlyOffline: boolean) {
    const composerPlaceholder = !destination
      ? "Selecciona una conversación primero"
      : readOnlyOffline
        ? "Desconectado · historial local en modo lectura"
        : !isEngineConnected
          ? "Sin conexión activa · historial en modo lectura"
          : selectedIncompatibleVlan
            ? "Otra VLAN · envío bloqueado por aislamiento VLAN"
            : !selectedConversation?.online
              ? "Participante desconectado · envío no disponible"
              : "Escribe un mensaje para enviar por NFP…";

    const headerNote = !selectedConversation
      ? null
      : readOnlyOffline
        ? "Desconectado · historial local en modo lectura"
        : !isEngineConnected
          ? "Reconectando · envío en pausa"
          : selectedIncompatibleVlan
            ? `Otra VLAN (VLAN ${selectedConversation.vlanId} ≠ VLAN ${snapshot?.session?.vlanId ?? "—"}) · envío bloqueado`
            : selectedConversation.online
              ? "En línea · entrega mediante ACK NFP"
              : "Offline · historial local, envío no disponible";

    const composerDisabled =
      readOnlyOffline ||
      busy ||
      !canSendToSelected ||
      snapshot?.pendingTransmission !== null;

    const selectedDisplayName = selectedConversation
      ? selectedConversation.displayAlias
      : "Selecciona una conversación";

    return (
      <div className="classroom-grid">
        <section
          className={`section classroom-conversation-list ${destination ? "has-selection" : ""}`}
        >
          <div className="section-heading">
            <h2>
              <MessageSquare />
              Conversaciones ({conversationPeers.length})
            </h2>
          </div>
          <div className="classroom-peers">
            <label className="classroom-peer-search">
              <span>Buscar participante</span>
              <input
                type="search"
                data-testid="conversation-search"
                value={participantSearch}
                placeholder="Nombre o MAC…"
                onChange={(event) => setParticipantSearch(event.target.value)}
              />
            </label>
            {conversationPeers.length ? (
              conversationPeers.map((peer) => {
                const incompatibleVlan = Boolean(
                  snapshot &&
                    peer.vlanId !== null &&
                    snapshot.session?.vlanId !== undefined &&
                    peer.vlanId !== snapshot.session.vlanId,
                );
                const duplicateAlias =
                  (aliasCollisionCounts.get(peer.displayAlias) ?? 0) > 1;
                return (
                  <button
                    key={`${peer.nodeId}-${peer.virtualMac}`}
                    type="button"
                    data-testid="conversation-row"
                    data-peer-node-id={peer.nodeId}
                    data-peer-mac={peer.virtualMac}
                    data-peer-online={String(peer.online)}
                    data-peer-vlan={
                      peer.vlanId !== null ? String(peer.vlanId) : ""
                    }
                    data-incompatible-vlan={String(incompatibleVlan)}
                    className={`conversation-row ${destination === peer.virtualMac ? "selected" : ""}`}
                    onClick={() => setDestination(peer.virtualMac)}
                  >
                    <span className="conversation-avatar" aria-hidden="true">
                      {peer.displayAlias.slice(0, 2).toUpperCase()}
                    </span>
                    <span className="conversation-copy">
                      <strong>
                        {peer.displayAlias}
                        {duplicateAlias
                          ? ` (${peer.virtualMac.slice(-5)})`
                          : ""}
                      </strong>
                      <small>{peer.lastPreview}</small>
                    </span>
                    <span className="conversation-side">
                      <time>
                        {peer.lastActivityAt
                          ? new Date(peer.lastActivityAt).toLocaleTimeString(
                              "es-EC",
                              {
                                hour: "2-digit",
                                minute: "2-digit",
                              },
                            )
                          : ""}
                      </time>
                      <span className="conversation-status-line">
                        {peer.unreadCount > 0 && (
                          <span
                            className="conversation-unread"
                            data-testid="conversation-unread"
                          >
                            {peer.unreadCount}
                          </span>
                        )}
                        <i
                          className={
                            incompatibleVlan
                              ? "vlan-mismatch"
                              : peer.online
                                ? "online"
                                : ""
                          }
                        >
                          {incompatibleVlan
                            ? `Otra VLAN (${peer.vlanId})`
                            : peer.online
                              ? "En línea"
                              : "Offline"}
                        </i>
                      </span>
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="classroom-peer-empty">
                <Network size={28} />
                <strong>Aún estás solo en el aula</strong>
                <p>
                  Cuando otro participante se conecte aparecerá aquí. Las
                  conversaciones anteriores permanecen disponibles offline.
                </p>
              </div>
            )}
          </div>
        </section>

        <section
          className={`section messages-panel ${destination ? "has-selection" : ""}`}
        >
          <div className="section-heading">
            {destination && (
              <Button
                className="conversation-back"
                type="button"
                size="sm"
                variant="outline"
                data-testid="conversation-back"
                aria-label="Volver a conversaciones"
                onClick={() => setDestination("")}
              >
                <ChevronLeft />
              </Button>
            )}
            <h2 className="conversation-title">
              <MessageSquare />
              <span>{selectedDisplayName}</span>
            </h2>
            {selectedConversation && (
              <div className="conversation-header-actions">
                <span className="section-note">{headerNote}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="classroom-delete-conversation"
                  aria-label="Eliminar conversación local"
                  onClick={handleDeleteSelectedConversation}
                >
                  <Trash2 />
                </Button>
              </div>
            )}
          </div>

          <div
            className="classroom-message-list"
            data-testid="classroom-message-list"
            aria-live="polite"
          >
            {timeline.map((entry) =>
              entry.kind === "file" ? (
                <article
                  key={entry.id}
                  className={`message file-message ${entry.direction === "outgoing" ? "outgoing" : ""}`}
                  data-testid={`chat-file-${entry.direction}`}
                  data-transfer-id={entry.transferId}
                  data-transfer-direction={entry.direction}
                  data-transfer-status={entry.status}
                  data-retransmissions={entry.retransmissions}
                >
                  <div className="file-message-main">
                    <FileText />
                    <div>
                      <p>{entry.filename}</p>
                      <span>
                        {(entry.totalBytes / 1024).toLocaleString("es-EC", {
                          maximumFractionDigits: 1,
                        })}{" "}
                        KiB · {entry.direction === "outgoing" ? "Para" : "De"}{" "}
                        {selectedDisplayName}
                      </span>
                    </div>
                  </div>
                  <progress max={100} value={entry.progress} />
                  <div className="message-meta">
                    <span>
                      {translateFileStatus(entry.status, entry.direction)}
                    </span>
                    <span>
                      {entry.completedChunks}/{entry.totalChunks} fragmentos
                    </span>
                    <span>reintentos {entry.retransmissions}</span>
                    <time>
                      {new Date(entry.timestamp).toLocaleTimeString("es-EC", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </div>
                  {entry.error && (
                    <span className="text-destructive">{entry.error}</span>
                  )}
                  {entry.direction === "incoming" &&
                    entry.status === "COMPLETED" &&
                    (entry.downloadAvailable || entry.verifiedBlob ? (
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid="classroom-file-download"
                        data-transfer-id={entry.transferId}
                        onClick={() => {
                          if (entry.downloadAvailable && engineRef.current) {
                            try {
                              const downloaded =
                                engineRef.current.downloadFile(
                                  entry.transferId,
                                );
                              triggerBlobDownload(
                                downloaded.blob,
                                downloaded.filename,
                              );
                              return;
                            } catch {
                              // Fall through to persisted blob copy if engine evicted it.
                            }
                          }
                          if (entry.verifiedBlob) {
                            triggerBlobDownload(
                              entry.verifiedBlob,
                              entry.filename,
                            );
                          }
                        }}
                      >
                        <Download /> Descargar copia verificada
                      </Button>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        Copia binaria no retenida por límite de almacenamiento
                        local.
                      </span>
                    ))}
                  <details className="message-technical">
                    <summary>Detalles técnicos</summary>
                    <span>UUID {entry.transferId}</span>
                    <span>MAC par {entry.peerMac}</span>
                    <span>
                      {entry.totalChunks} fragmentos · {entry.retransmissions}{" "}
                      reintentos · {entry.status}
                    </span>
                  </details>
                </article>
              ) : entry.direction === "incoming" ? (
                <article
                  key={entry.id}
                  className="message incoming"
                  data-testid="chat-message-incoming"
                  data-message-id={entry.id}
                  data-source-mac={entry.sourceMac}
                  data-state={entry.state}
                >
                  <div className="message-party">{selectedDisplayName}</div>
                  <p>{entry.content ?? "Trama DATA binaria"}</p>
                  <div className="message-meta">
                    <span>Recibido</span>
                    <time>
                      {new Date(entry.timestamp).toLocaleTimeString("es-EC", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </div>
                  <details className="message-technical">
                    <summary>Detalles técnicos</summary>
                    <span>
                      {entry.sourceMac} → {entry.destinationMac}
                    </span>
                    <span>
                      secuencia {entry.sequenceNumber} · VLAN {entry.vlanId}
                    </span>
                    <span>Estado ARQ: {entry.state}</span>
                  </details>
                </article>
              ) : (
                <article
                  key={entry.id}
                  className="message outgoing"
                  data-testid="chat-message-outgoing"
                  data-message-id={entry.id}
                  data-state={entry.state}
                  data-destination-mac={entry.destinationMac}
                  data-attempts={entry.attempts}
                  data-retransmissions={entry.retransmissions}
                  data-rtt-ms={entry.rttMs ?? ""}
                >
                  <div className="message-party">Para {selectedDisplayName}</div>
                  <p>{entry.content ?? "Mensaje DATA"}</p>
                  <div className="message-meta">
                    <span>{translateChatState(entry.state)}</span>
                    <time>
                      {new Date(entry.timestamp).toLocaleTimeString("es-EC", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                    {(entry.state === "FAILED" || entry.state === "CANCELLED") &&
                    entry.failureReason
                      ? ` · ${entry.failureReason}`
                      : ""}
                  </div>
                  {entry.isLive && (
                    <DeliveryPipeline
                      state={entry.state}
                      retryCount={entry.retransmissions}
                    />
                  )}
                  <details className="message-technical">
                    <summary>Detalles técnicos</summary>
                    <span>
                      {entry.sourceMac} → {entry.destinationMac}
                    </span>
                    <span>
                      UUID {entry.transmissionId ?? "Sin identificador"}
                    </span>
                    <span>
                      secuencia {entry.sequenceNumber} · VLAN {entry.vlanId}
                    </span>
                    <span>
                      intentos {entry.attempts} · reintentos{" "}
                      {entry.retransmissions}
                    </span>
                    <span>
                      {entry.rttMs === null
                        ? "RTT no disponible"
                        : `RTT ${entry.rttMs.toFixed(1)} ms`}
                    </span>
                    <span>Estado ARQ: {entry.state}</span>
                  </details>
                </article>
              ),
            )}
            {!timeline.length && (
              <p className="empty">
                {destination
                  ? "No hay mensajes en esta conversación todavía."
                  : conversationPeers.length
                    ? "Selecciona una conversación para leer o enviar mensajes privados."
                    : "Esperando a que se conecte otro participante…"}
              </p>
            )}
          </div>

          {!readOnlyOffline && file && (
            <div className="classroom-file-ready">
              <FileText />
              <span>
                <strong>{file.name}</strong>
                <small>
                  {(file.size / 1024).toLocaleString("es-EC", {
                    maximumFractionDigits: 1,
                  })}{" "}
                  KiB
                </small>
              </span>
              <Button
                size="sm"
                data-testid="classroom-file-send"
                disabled={composerDisabled}
                onClick={() => void sendFile()}
              >
                Enviar archivo
              </Button>
            </div>
          )}

          <div className="message-compose">
            {!readOnlyOffline && (
              <input
                ref={fileInputRef}
                type="file"
                hidden
                data-testid="classroom-file-input"
                onChange={(event) => {
                  const selected = event.target.files?.item(0) ?? null;
                  if (selected && selected.size > BROWSER_FILE_SIZE_LIMIT) {
                    setError(
                      "El archivo supera el límite de 5 MiB para Browser Agents.",
                    );
                    event.target.value = "";
                    return;
                  }
                  setFile(selected);
                }}
              />
            )}
            <Button
              type="button"
              variant="outline"
              aria-label="Adjuntar archivo"
              data-testid="classroom-attach-file"
              disabled={composerDisabled}
              onClick={() => fileInputRef.current?.click()}
            >
              <Paperclip />
            </Button>
            <input
              aria-label="Mensaje"
              data-testid="classroom-message-input"
              value={message}
              maxLength={1500}
              placeholder={composerPlaceholder}
              disabled={composerDisabled}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) send();
              }}
            />
            <Button
              aria-label="Enviar mensaje"
              data-testid="classroom-send-message"
              disabled={composerDisabled || !message.trim()}
              onClick={send}
            >
              <Send />
            </Button>
          </div>
        </section>
      </div>
    );
  }

  const hasOfflineHistory =
    !snapshot &&
    consultableIdentity !== null &&
    (history.conversations.length > 0 ||
      history.messages.length > 0 ||
      history.files.length > 0);

  if (!snapshot) {
    return (
      <main
        className={`classroom-shell ${hasOfflineHistory ? "has-offline-history" : ""}`}
      >
        <section
          className="join-card"
          aria-labelledby="join-title"
          data-testid="join-card"
          data-hydrated={String(hydrated)}
          data-storage-ready={String(storageReady)}
          data-classroom-ready={String(classroomReady)}
          data-ready={String(hydrated && storageReady && classroomReady)}
        >
          <div className="brand classroom-brand">
            <span className="brand-mark">
              <Network />
            </span>
            <div>
              <div className="brand-name">NetForge</div>
              <div className="brand-caption">Edición Aula</div>
            </div>
          </div>
          <form className="join-body" onSubmit={handleJoinSubmit}>
            <Badge tone="cyan">LABORATORIO DE REDES WLAN</Badge>
            <h1 id="join-title" data-testid="join-title">
              Unirse a {labName}
            </h1>
            <p>
              Ejecuta un Browser Agent NFP real directamente en tu navegador
              para enviar y recibir mensajes con confiabilidad ARQ. No requiere
              instalación ni Python local.
            </p>
            <label className="field-label">
              Alias o nombre del estudiante
              <input
                data-testid="join-alias"
                value={alias}
                maxLength={36}
                placeholder="Ej. Ana, Laptop-01"
                autoComplete="nickname"
                onChange={(event) => handleAliasChange(event.target.value)}
              />
            </label>
            {admissionRequired && (
              <label className="field-label">
                Código de admisión
                <input
                  data-testid="join-code"
                  value={code}
                  maxLength={128}
                  type="password"
                  placeholder="Ingresa el código indicado por el docente"
                  autoComplete="one-time-code"
                  onChange={(event) => setCode(event.target.value)}
                />
              </label>
            )}
            {error && (
              <div className="notice" role="alert" data-testid="join-error">
                {error}
              </div>
            )}
            {storageError && (
              <div className="notice" role="status">
                Persistencia local limitada: {storageError}
              </div>
            )}
            <Button
              type="submit"
              data-testid="join-network"
              size="lg"
              disabled={
                busy ||
                !classroomEnabled ||
                !alias.trim() ||
                (admissionRequired && !code)
              }
            >
              <Wifi />
              {busy ? "Conectando…" : "Unirse a la red"}
            </Button>
            <p className="classroom-warning">
              Usar únicamente dentro de la WLAN controlada del laboratorio. HTTP
              y WebSocket operan sin cifrado adicional para permitir análisis
              educativo.
            </p>
          </form>
        </section>

        {hasOfflineHistory && consultableIdentity && (
          <section
            className="classroom-workspace offline-history-workspace"
            data-testid="classroom-offline-history"
          >
            <header className="classroom-workspace-header">
              <div>
                <div className="brand-name">{consultableIdentity.alias}</div>
                <div className="brand-caption">
                  {consultableIdentity.nodeId}
                </div>
              </div>
              <Badge tone="warning">
                Historial local guardado (desconectado)
              </Badge>
            </header>
            {renderConversationWorkspace(true)}
          </section>
        )}
      </main>
    );
  }

  const workspaceError =
    error ?? snapshot.lastError ?? snapshot.peerDiscovery.lastError;

  return (
    <main className="classroom-shell workspace-mode">
      <section className="classroom-workspace">
        <header className="classroom-workspace-header">
          <div>
            <div className="brand-name">{alias}</div>
            <div
              className="brand-caption"
              data-testid="classroom-identity-node-id"
              data-virtual-mac={snapshot.identity.virtualMac}
            >
              {snapshot.identity.nodeId}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="classroom-connection-state"
              data-state={snapshot.connectionState}
            >
              <Badge
                tone={
                  snapshot.connectionState === "CONNECTED" ? "success" : "warning"
                }
              >
                {translateConnectionState(snapshot.connectionState)} (
                {snapshot.connectionState})
              </Badge>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="classroom-toggle-tech"
              onClick={() => setShowTechInfo((prev) => !prev)}
            >
              <Activity size={14} />
              {showTechInfo
                ? "Ocultar info técnica y métricas"
                : "Ver info técnica y métricas"}
              {showTechInfo ? (
                <ChevronUp size={14} />
              ) : (
                <ChevronDown size={14} />
              )}
            </Button>
            <Button
              variant="outline"
              data-testid="classroom-disconnect"
              onClick={() => void leave()}
            >
              <LogOut />
              Desconectarse
            </Button>
          </div>
        </header>

        {workspaceError && (
          <div className="notice" role="alert">
            {translateBackendError(workspaceError)}
          </div>
        )}
        {storageError && (
          <div className="notice" role="status" data-testid="storage-warning">
            Persistencia local no disponible: {storageError} Puedes continuar en
            línea, pero el historial nuevo podría no conservarse en este
            navegador.
          </div>
        )}

        {showTechInfo && (
          <div
            className="classroom-metrics"
            data-testid="classroom-tech-metrics"
          >
            <div data-testid="metric-virtual-mac">
              <span>MAC virtual</span>
              <strong>{snapshot.identity.virtualMac}</strong>
            </div>
            <div data-testid="metric-session-id">
              <span>Sesión NFP</span>
              <strong>
                {snapshot.session?.sessionId ?? "No disponible"}
              </strong>
            </div>
            <div data-testid="metric-vlan">
              <span>VLAN asignada</span>
              <strong>VLAN {snapshot.session?.vlanId ?? "—"}</strong>
            </div>
            <div data-testid="metric-peer-discovery">
              <span>Descubrimiento de pares</span>
              <strong>
                {translateConnectionState(snapshot.peerDiscovery.state)}
              </strong>
            </div>
            <div data-testid="metric-rtt">
              <span>RTT (ida y vuelta)</span>
              <strong>
                {snapshot.metrics.last_rtt_ms?.toFixed(1) ?? "—"} ms
              </strong>
            </div>
            <div data-testid="metric-retransmissions-crc">
              <span>Retransmisiones / CRC</span>
              <strong>
                {snapshot.metrics.retransmissions} /{" "}
                {snapshot.metrics.crc_errors}
              </strong>
            </div>
            <div data-testid="metric-delivered">
              <span>Entregados</span>
              <strong>{snapshot.metrics.delivered_transmissions}</strong>
            </div>
            <div data-testid="metric-failed">
              <span>Fallidos</span>
              <strong>{snapshot.metrics.failed_transmissions}</strong>
            </div>
            <div data-testid="metric-duplicates">
              <span>Duplicados</span>
              <strong>{snapshot.metrics.duplicate_frames}</strong>
            </div>
          </div>
        )}

        {renderConversationWorkspace(false)}

        <p className="classroom-warning">
          Archivos de hasta 5 MiB se fragmentan sobre tramas NFP confiables,
          conservan Stop-and-Wait ARQ y se verifican con SHA-256 al recibirlos.
        </p>
      </section>
    </main>
  );
}
