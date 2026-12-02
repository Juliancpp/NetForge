import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  Activity,
  Cable,
  Download,
  FileUp,
  MessageSquare,
  ScanLine,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Badge,
  Empty,
  Notice,
  PageHeading,
  Progress,
  Section,
  valueWithUnit,
} from "@/components/shared/ui";
import { NetworkChart } from "@/components/charts/network-chart";
import { PersistenceHealth } from "@/components/workspace/persistence-health";
import { AgentUnavailableNotice } from "@/features/workspace/screens";
import { ApiError } from "@/lib/api/errors";
import { agentActions } from "@/services/agent-actions";
import { useNetwork } from "@/services/network";
import { observabilityApi } from "@/services/observability";
import type { AgentFrameView, AgentPeer } from "@/types/network";

function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Unexpected operation failure.";
}

function peerLabel(peer: AgentPeer, localVlan: number | null) {
  const problem =
    peer.status === "offline"
      ? "offline"
      : localVlan !== null && peer.vlan !== localVlan
        ? `VLAN ${peer.vlan} incompatible`
        : null;
  return `${peer.nodeId} · ${peer.mac}${problem ? ` · ${problem}` : ""}`;
}

function usablePeer(peer: AgentPeer, localVlan: number | null) {
  return (
    peer.status === "online" && (localVlan === null || peer.vlan === localVlan)
  );
}

function useAgentHistory(category: "transmissions" | "transfers") {
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void observabilityApi
      .agentHistory(
        category,
        new URLSearchParams({ limit: "25", offset: String(offset) }),
        controller.signal,
      )
      .then((page) => {
        setItems(page.items);
        setHasMore(page.has_more);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setItems([]);
          setError(errorMessage(reason));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [category, offset, revision]);
  return {
    items,
    setItems,
    offset,
    setOffset,
    hasMore,
    loading,
    error,
    refresh: () => setRevision((value) => value + 1),
  };
}

export function ConnectionScreen() {
  const data = useNetwork();
  const [serverUrl, setServerUrl] = useState(
    data.agentIdentity?.serverUrl || data.settings.address,
  );
  const [busy, setBusy] = useState(false);
  const operate = async (kind: "connect" | "disconnect") => {
    setBusy(true);
    try {
      if (kind === "connect") await agentActions.connect(serverUrl.trim());
      else await agentActions.disconnect();
      toast.success(
        kind === "connect" ? "Agent connected." : "Agent disconnected.",
      );
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeading
        title="Connection"
        description="Control the local Agent's real NFP WebSocket session."
      />
      {data.connectivity.agentError && (
        <AgentUnavailableNotice error={data.connectivity.agentError} />
      )}
      <div className="overview-grid">
        <Section title="Connection controls" icon={<Cable />}>
          <form
            className="form-section"
            onSubmit={(event) => {
              event.preventDefault();
              void operate("connect");
            }}
          >
            <label className="field-label">
              Server NFP WebSocket URL
              <input
                data-testid="agent-server-url"
                required
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder="ws://127.0.0.1:8000/ws"
              />
            </label>
            <div className="mt-5 flex gap-2">
              <Button data-testid="agent-connect" disabled={busy} type="submit">
                Connect
              </Button>
              <Button
                data-testid="agent-disconnect"
                disabled={busy || data.connection === "disconnected"}
                type="button"
                variant="outline"
                onClick={() => void operate("disconnect")}
              >
                Disconnect
              </Button>
            </div>
          </form>
        </Section>
        <Section title="Observed state" icon={<Activity />}>
          <div className="p-5" data-testid="agent-live-identity">
            <div className="flex flex-wrap gap-2">
              <Badge
                tone={
                  data.connectivity.agentApi === "connected"
                    ? "success"
                    : "error"
                }
              >
                API {data.connectivity.agentApi}
              </Badge>
              <Badge
                tone={data.connection === "connected" ? "success" : "warning"}
              >
                NFP {data.connection}
              </Badge>
              <Badge
                tone={
                  data.connectivity.agentEvents === "connected"
                    ? "success"
                    : "warning"
                }
              >
                Events {data.connectivity.agentEvents}
              </Badge>
            </div>
            <dl className="detail-list">
              <div>
                <dt>Node ID</dt>
                <dd>{data.agentIdentity?.nodeId ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Virtual MAC</dt>
                <dd>{data.agentIdentity?.virtualMac ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Session UUID</dt>
                <dd>{data.session}</dd>
              </div>
              <div>
                <dt>VLAN (Server managed)</dt>
                <dd>{data.agentIdentity?.vlanId ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Agent REST</dt>
                <dd>{data.settings.apiUrl}</dd>
              </div>
              <div>
                <dt>Local events</dt>
                <dd>{data.settings.wsUrl}</dd>
              </div>
            </dl>
          </div>
        </Section>
      </div>
    </>
  );
}

export function MessagesScreen() {
  const data = useNetwork();
  const history = useAgentHistory("transmissions");
  const [destination, setDestination] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [operationError, setOperationError] = useState<string | null>(null);
  const bytes = new TextEncoder().encode(content).length;
  const localVlan = data.agentIdentity?.vlanId ?? null;
  const selected = data.agentPeers.find((peer) => peer.mac === destination);
  const valid = Boolean(
    selected &&
    usablePeer(selected, localVlan) &&
    content.trim() &&
    bytes <= 1500,
  );
  const send = async () => {
    setBusy(true);
    setOperationError(null);
    try {
      await agentActions.sendMessage(destination, content);
      setContent("");
      toast.success("Message admitted; delivery remains backend-confirmed.");
    } catch (error) {
      const message = errorMessage(error);
      setOperationError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeading
        title="Messages"
        description="Reliable DATA messages reported by the Agent ARQ state."
      />
      {operationError && <Notice>{operationError}</Notice>}
      <Section title="Conversation" icon={<MessageSquare />}>
        <div className="messages-layout">
          <div className="messages-peers">
            <label className="field-label">
              Destination
              <select
                data-testid="message-destination"
                value={destination}
                onChange={(event) => setDestination(event.target.value)}
              >
                <option value="">Select a peer</option>
                {data.agentPeers.map((peer) => (
                  <option
                    key={peer.sessionId}
                    value={peer.mac}
                    disabled={!usablePeer(peer, localVlan)}
                  >
                    {peerLabel(peer, localVlan)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="messages-main">
            <div className="message-history" data-testid="message-history">
              {data.agentMessages.map((message) => (
                <article
                  key={message.id}
                  className={`message ${message.direction === "outgoing" ? "outgoing" : ""}`}
                >
                  <p>{message.content ?? "Binary/non-text DATA payload"}</p>
                  <div className="message-meta">
                    <span>
                      {message.sourceMac} → {message.destinationMac}
                    </span>
                    <span>seq {message.sequence}</span>
                    <span>{message.state.toUpperCase()}</span>
                    <span>attempts {message.attempts}</span>
                    <span>retries {message.retransmissions}</span>
                    {message.rttMs !== null && (
                      <span>RTT {message.rttMs.toFixed(2)} ms</span>
                    )}
                    {message.failureReason && (
                      <span>{message.failureReason}</span>
                    )}
                  </div>
                </article>
              ))}
              {!data.agentMessages.length && (
                <Empty>No real messages recorded.</Empty>
              )}
            </div>
            <div className="message-compose">
              <textarea
                data-testid="message-content"
                aria-label="Message content"
                value={content}
                onChange={(event) => setContent(event.target.value)}
                placeholder="Message (maximum 1500 UTF-8 bytes)"
                rows={2}
              />
              <span
                className={
                  bytes > 1500 ? "text-destructive" : "text-muted-foreground"
                }
              >
                {bytes}/1500 B
              </span>
              <Button
                data-testid="message-send"
                disabled={busy || !valid}
                onClick={() => void send()}
              >
                Send
              </Button>
            </div>
          </div>
        </div>
      </Section>
      <Section
        title="Persistent transmission history"
        icon={<MessageSquare />}
        action={
          <Button variant="outline" onClick={history.refresh}>
            Refresh
          </Button>
        }
      >
        {history.error && <Notice>{history.error}</Notice>}
        {history.loading ? (
          <Empty>Loading persistent transmissions…</Empty>
        ) : history.items.length ? (
          <div className="table-scroll">
            <table
              className="data-table"
              data-testid="agent-transmission-history"
            >
              <thead>
                <tr>
                  <th>Completed</th>
                  <th>Transmission</th>
                  <th>Session</th>
                  <th>Flow</th>
                  <th>State</th>
                  <th>Attempts</th>
                </tr>
              </thead>
              <tbody>
                {history.items.map((item) => (
                  <tr key={String(item["transmission_id"])}>
                    <td>{String(item["completed_at"] ?? "Unavailable")}</td>
                    <td className="mono">{String(item["transmission_id"])}</td>
                    <td className="mono">
                      {String(item["origin_session_id"])}
                    </td>
                    <td>
                      {String(item["source_mac"])} →{" "}
                      {String(item["destination_mac"])} ·{" "}
                      {String(item["frame_type"])}
                    </td>
                    <td>{String(item["state"])}</td>
                    <td>
                      {String(item["attempt_count"])} (
                      {String(item["retry_count"])} retries)
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !history.error && <Empty>No persisted terminal transmissions.</Empty>
        )}
        <div className="toolbar justify-end">
          <span className="section-note">
            Previous sessions are historical, never pending work.
          </span>
          <Button
            variant="outline"
            disabled={history.offset === 0 || history.loading}
            onClick={() => history.setOffset(Math.max(0, history.offset - 25))}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            disabled={!history.hasMore || history.loading}
            onClick={() => history.setOffset(history.offset + 25)}
          >
            Next
          </Button>
        </div>
      </Section>
    </>
  );
}

export function TransfersScreen() {
  const data = useNetwork();
  const history = useAgentHistory("transfers");
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const localVlan = data.agentIdentity?.vlanId ?? null;
  const selected = data.agentPeers.find((peer) => peer.mac === destination);
  const acceptDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setFile(event.dataTransfer.files.item(0));
  };
  const upload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      await agentActions.upload(file, destination);
      toast.success(
        "Upload accepted; the NFP transfer continues asynchronously.",
      );
      setFile(null);
      if (input.current) input.current.value = "";
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeading
        title="File Transfer"
        description="Multipart staging and verified NFP transfer progress from the real Agent."
      />
      <Section title="Send a file" icon={<FileUp />}>
        <div className="form-section">
          <div className="form-grid">
            <label className="field-label">
              Destination
              <select
                data-testid="transfer-destination"
                value={destination}
                onChange={(event) => setDestination(event.target.value)}
              >
                <option value="">Select a peer</option>
                {data.agentPeers.map((peer) => (
                  <option
                    key={peer.sessionId}
                    value={peer.mac}
                    disabled={!usablePeer(peer, localVlan)}
                  >
                    {peerLabel(peer, localVlan)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label">
              File (backend limit applies)
              <input
                ref={input}
                data-testid="transfer-file"
                type="file"
                onChange={(event) =>
                  setFile(event.target.files?.item(0) ?? null)
                }
              />
            </label>
          </div>
          <div
            className="dropzone"
            onDragOver={(event) => event.preventDefault()}
            onDrop={acceptDrop}
            onClick={() => input.current?.click()}
          >
            <FileUp />
            <p>{file?.name ?? "Choose or drop a local file"}</p>
            <span>
              {file
                ? `${file.size.toLocaleString()} bytes`
                : "The HTTP upload is distinct from NFP completion."}
            </span>
          </div>
          <Button
            data-testid="transfer-upload"
            disabled={
              busy || !file || !selected || !usablePeer(selected, localVlan)
            }
            onClick={() => void upload()}
          >
            Upload and transfer
          </Button>
        </div>
      </Section>
      <Section
        title="Persistent transfer history"
        icon={<Activity />}
        action={
          <Button variant="outline" onClick={history.refresh}>
            Refresh
          </Button>
        }
      >
        {history.error && <Notice>{history.error}</Notice>}
        {downloadError && <Notice>{downloadError}</Notice>}
        {history.loading ? (
          <Empty>Loading persistent transfers…</Empty>
        ) : history.items.length ? (
          <div className="table-scroll">
            <table
              className="data-table"
              data-testid="agent-persistent-transfer-history"
            >
              <thead>
                <tr>
                  <th>Updated</th>
                  <th>File / UUID</th>
                  <th>Direction / status</th>
                  <th>Progress</th>
                  <th>Performance</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {history.items.map((item) => {
                  const id = String(item["transfer_id"]);
                  const name = String(item["filename"] ?? id);
                  const eligible =
                    item["download_eligible"] === true &&
                    item["direction"] === "incoming" &&
                    item["status"] === "COMPLETED";
                  return (
                    <tr key={id}>
                      <td>
                        {String(
                          item["updated_at"] ??
                            item["completed_at"] ??
                            "Unavailable",
                        )}
                      </td>
                      <td>
                        {name}
                        <small className="block mono">{id}</small>
                      </td>
                      <td>
                        {String(item["direction"])} · {String(item["status"])}
                      </td>
                      <td>
                        {Number(item["confirmed_bytes"] ?? 0).toLocaleString()}{" "}
                        / {Number(item["total_bytes"] ?? 0).toLocaleString()} B
                        <small className="block">
                          {String(item["completed_chunks"])} /{" "}
                          {String(item["total_chunks"])} chunks
                        </small>
                      </td>
                      <td>
                        {item["goodput_bytes_per_second"] == null
                          ? "Unavailable"
                          : `${Number(item["goodput_bytes_per_second"]).toFixed(1)} B/s`}
                        <small className="block">
                          NFP{" "}
                          {item["nfp_bytes_per_second"] == null
                            ? "Unavailable"
                            : `${Number(item["nfp_bytes_per_second"]).toFixed(1)} B/s`}
                        </small>
                      </td>
                      <td>
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid={`persistent-download-${id}`}
                          disabled={!eligible}
                          onClick={() => {
                            setDownloadError(null);
                            void agentActions
                              .download(id, name)
                              .catch((reason: unknown) => {
                                if (
                                  reason instanceof ApiError &&
                                  reason.status === 404
                                )
                                  history.setItems((current) =>
                                    current.map((record) =>
                                      record["transfer_id"] === id
                                        ? {
                                            ...record,
                                            download_eligible: false,
                                          }
                                        : record,
                                    ),
                                  );
                                const message = errorMessage(reason);
                                setDownloadError(message);
                                toast.error(message);
                              });
                          }}
                        >
                          <Download />
                          Download
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          !history.error && <Empty>No persisted transfers.</Empty>
        )}
        <div className="toolbar justify-end">
          <Button
            variant="outline"
            disabled={history.offset === 0 || history.loading}
            onClick={() => history.setOffset(Math.max(0, history.offset - 25))}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            disabled={!history.hasMore || history.loading}
            onClick={() => history.setOffset(history.offset + 25)}
          >
            Next
          </Button>
        </div>
      </Section>
      <Section title="Transfer history" icon={<Activity />}>
        <div className="table-scroll">
          <table className="data-table" data-testid="transfer-history">
            <thead>
              <tr>
                <th>File</th>
                <th>Direction / status</th>
                <th>Progress</th>
                <th>Chunks</th>
                <th>Performance</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.transfers.map((transfer) => (
                <tr key={transfer.id}>
                  <td>
                    {transfer.name}
                    <small className="block text-muted-foreground">
                      {transfer.totalBytes.toLocaleString()} B
                    </small>
                  </td>
                  <td>
                    {transfer.direction} · {transfer.rawStatus}
                    {transfer.failureReason && (
                      <small className="block text-destructive">
                        {transfer.failureReason}
                      </small>
                    )}
                  </td>
                  <td>
                    <Progress value={transfer.progress} />
                    <small>
                      {transfer.confirmedBytes.toLocaleString()} /{" "}
                      {transfer.totalBytes.toLocaleString()} B
                    </small>
                  </td>
                  <td>
                    {transfer.completedChunks}/{transfer.totalChunks}
                    <small className="block">
                      retries {transfer.retransmissions}
                    </small>
                  </td>
                  <td>
                    {valueWithUnit(transfer.goodputBytesPerSecond, "B/s")}
                    <small className="block">
                      NFP {valueWithUnit(transfer.nfpBytesPerSecond, "B/s")}
                    </small>
                  </td>
                  <td>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid={`download-${transfer.id}`}
                      disabled={
                        !transfer.downloadAvailable ||
                        transfer.direction !== "incoming" ||
                        transfer.rawStatus !== "COMPLETED"
                      }
                      onClick={() =>
                        void agentActions
                          .download(transfer.id, transfer.name)
                          .catch((error) => toast.error(errorMessage(error)))
                      }
                    >
                      <Download />
                      Download
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.transfers.length && <Empty>No transfers recorded.</Empty>}
        </div>
      </Section>
    </>
  );
}

function frameSegments(frame: AgentFrameView) {
  const hex = frame.hexadecimal;
  const pairs = (start: number, bytes: number) =>
    hex.slice(start * 2, (start + bytes) * 2);
  const payloadBytes = Math.max(0, hex.length / 2 - 28);
  return [
    ["Magic", pairs(0, 2)],
    ["Version", pairs(2, 1)],
    ["Type", pairs(3, 1)],
    ["Destination MAC", pairs(4, 6)],
    ["Source MAC", pairs(10, 6)],
    ["VLAN", pairs(16, 2)],
    ["Sequence", pairs(18, 4)],
    ["Length", pairs(22, 2)],
    ["Payload", pairs(24, payloadBytes)],
    ["CRC32", hex.slice(-8)],
  ];
}

export function FramesScreen() {
  const data = useNetwork();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected =
    data.agentFrames.find((frame) => frame.id === selectedId) ??
    data.agentFrames[0];
  return (
    <>
      <PageHeading
        title="Frame Inspector"
        description="Bounded Agent history containing actual encoded NFP frame bytes."
      />
      {data.agentEvents.some((event) => event.category === "CRC_ERROR") && (
        <Notice>
          CRC_ERROR observed: a corrupted frame was rejected before it could
          enter decoded frame history.
        </Notice>
      )}
      <Section title="Recorded frames" icon={<ScanLine />}>
        <div className="table-scroll">
          <table className="data-table" data-testid="agent-frame-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Direction</th>
                <th>Type</th>
                <th>Flow</th>
                <th>VLAN / sequence</th>
                <th>Payload / CRC</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.agentFrames.map((frame) => (
                <tr
                  className="selectable"
                  key={frame.id}
                  onClick={() => setSelectedId(frame.id)}
                >
                  <td>{frame.timestamp}</td>
                  <td>{frame.direction}</td>
                  <td>
                    {frame.frameType}
                    {frame.acknowledgedFrameType && (
                      <small className="block">
                        for {frame.acknowledgedFrameType}
                      </small>
                    )}
                  </td>
                  <td>
                    {frame.sourceMac} → {frame.destinationMac}
                  </td>
                  <td>
                    {frame.vlan} / {frame.sequence}
                  </td>
                  <td>
                    {frame.payloadLength} B / {frame.crc32}
                  </td>
                  <td>{frame.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.agentFrames.length && (
            <Empty>No decoded frames recorded.</Empty>
          )}
        </div>
      </Section>
      {selected && (
        <Section
          title={`NFP wire layout · sequence ${selected.sequence}`}
          icon={<ScanLine />}
        >
          <div className="segment-strip">
            {frameSegments(selected).map(([name, value]) => (
              <button key={name} title={value || "empty"}>
                {name}
                <small className="block truncate">{value || "∅"}</small>
              </button>
            ))}
          </div>
          <div className="hex-view">{selected.hexadecimal}</div>
          <p className="p-4 text-xs text-muted-foreground">
            The bounded record retains the complete encoded frame for
            inspection; file contents are never copied into transfer history.
          </p>
        </Section>
      )}
    </>
  );
}

export function MetricsScreen() {
  const data = useNetwork();
  const m = data.agentMetricDetails;
  const values = useMemo(
    () => [
      ["Original transmissions", data.metrics.agentTransmissions],
      ["Total attempts", m.totalAttempts],
      ["Transport sends", m.successfulTransportSends],
      ["Retransmissions", data.metrics.retransmissions],
      ["Timeouts", m.timeouts],
      ["ACKs sent / received", `${m.acksSent} / ${m.acksReceived}`],
      ["Valid / rejected ACKs", `${m.validAcks} / ${m.rejectedAcks}`],
      ["Duplicate frames", m.duplicateFrames],
      ["CRC errors", data.metrics.crcErrors],
      [
        "Delivered / failed",
        `${m.deliveredTransmissions} / ${m.failedTransmissions}`,
      ],
      [
        "Payload TX / RX",
        `${m.payloadBytesTransmitted} / ${m.payloadBytesReceived} B`,
      ],
      ["NFP TX / RX", `${m.nfpBytesTransmitted} / ${m.nfpBytesReceived} B`],
      ["RTT", valueWithUnit(data.metrics.rtt, "ms")],
      ["Delivery duration", valueWithUnit(m.averageDeliveryDurationMs, "ms")],
    ],
    [data, m],
  );
  return (
    <>
      <PageHeading
        title="Agent Metrics"
        description="Counters and bounded local samples sourced from the Agent API."
      />
      <Section title="Reliability counters" icon={<Activity />}>
        <dl className="detail-list p-5" data-testid="agent-metric-details">
          {values.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <div className="overview-grid">
        <Section title="Observed RTT" icon={<Activity />}>
          <NetworkChart metric="rtt" />
        </Section>
        <Section title="Observed delivery duration" icon={<Activity />}>
          <NetworkChart metric="duration" />
        </Section>
      </div>
      <Section title="Per-transfer performance" icon={<FileUp />}>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>File</th>
                <th>Status</th>
                <th>Duration</th>
                <th>Goodput</th>
                <th>NFP rate</th>
                <th>Retransmissions</th>
              </tr>
            </thead>
            <tbody>
              {data.transfers.map((transfer) => (
                <tr key={transfer.id}>
                  <td>{transfer.name}</td>
                  <td>{transfer.rawStatus}</td>
                  <td>{transfer.duration}</td>
                  <td>
                    {valueWithUnit(transfer.goodputBytesPerSecond, "B/s")}
                  </td>
                  <td>{valueWithUnit(transfer.nfpBytesPerSecond, "B/s")}</td>
                  <td>{transfer.retransmissions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <PersistenceHealth value={data.agentPersistence} scope="Agent" />
    </>
  );
}
