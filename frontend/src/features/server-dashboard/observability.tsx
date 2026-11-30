import { Activity, GitBranch, Network } from "lucide-react";
import { NetworkChart } from "@/components/charts/network-chart";
import { Empty, Notice, PageHeading, Section } from "@/components/shared/ui";
import { NetworkTopology } from "@/components/topology/network-topology";
import { PersistenceHealth } from "@/components/workspace/persistence-health";
import { useNetwork } from "@/services/network";

function scalar(value: unknown) {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "—";
}

export function ServerTopology() {
  const data = useNetwork();
  return (
    <>
      <PageHeading
        title="Network Topology"
        description="Live logical NFP topology grouped deterministically by VLAN."
      />
      {data.connectivity.serverError && (
        <Notice>
          {data.connectivity.serverError} No fixture topology is substituted.
        </Notice>
      )}
      <Notice>
        This is the Server's logical switching view. It does not represent
        physical WLAN associations or direct Agent-to-Agent links.
      </Notice>
      <Section title="Logical switch and registered Agents" icon={<Network />}>
        <NetworkTopology large />
      </Section>
    </>
  );
}

export function FlowInspector() {
  const data = useNetwork();
  const groups = new Map<string, typeof data.serverEvents>();
  for (const event of [...data.serverEvents].reverse()) {
    const details = event.details;
    const key = [
      scalar(details["origin_session_id"] ?? details["ingress_port"]),
      scalar(details["source_mac"]),
      scalar(details["destination_mac"]),
      scalar(details["sequence_number"]),
      scalar(details["frame_type"]),
      scalar(details["vlan_id"]),
    ].join("|");
    if (key === "—|—|—|—|—|—") continue;
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  return (
    <>
      <PageHeading
        title="Flow Inspector"
        description="Correlated observations from the Server's bounded event stream."
      />
      <Notice>
        A forwarding or scheduled-delivery event confirms only what the Server
        observed. It does not confirm that the remote application accepted a
        message.
      </Notice>
      <Section title="Observed NFP flows" icon={<GitBranch />}>
        {[...groups.entries()]
          .slice(-64)
          .reverse()
          .map(([key, events]) => {
            const first = events[0];
            return (
              <details
                key={key}
                className="border-b border-border px-4 py-3"
                data-testid="flow-group"
              >
                <summary className="cursor-pointer text-xs">
                  <span className="mono">
                    {scalar(first?.details["source_mac"])} →{" "}
                    {scalar(first?.details["destination_mac"])}
                  </span>
                  <span className="ml-3">
                    VLAN {scalar(first?.details["vlan_id"])} · seq{" "}
                    {scalar(first?.details["sequence_number"])} ·{" "}
                    {scalar(first?.details["frame_type"])}
                  </span>
                </summary>
                <ol className="mt-3 space-y-2">
                  {events.map((event) => (
                    <li key={event.id} className="text-xs">
                      <span className="mono mr-3 text-muted-foreground">
                        {event.timestamp}
                      </span>
                      <strong>{event.category}</strong> — {event.message}
                    </li>
                  ))}
                </ol>
              </details>
            );
          })}
        {!groups.size && (
          <Empty>No frame correlation data has been observed.</Empty>
        )}
      </Section>
      <Section title="Agent-reported outcomes" icon={<GitBranch />}>
        <div className="table-scroll">
          <table className="data-table" data-testid="distributed-flow-reports">
            <thead>
              <tr>
                <th>Source</th>
                <th>Flow key</th>
                <th>State</th>
                <th>Attempts</th>
                <th>RTT</th>
              </tr>
            </thead>
            <tbody>
              {data.distributedTransmissions.map((item) => (
                <tr key={`${item.reportingSessionId}-${item.id}`}>
                  <td>Agent reported · {item.reportingNodeId}</td>
                  <td className="mono">
                    {item.sourceMac} → {item.destinationMac} · VLAN {item.vlan}{" "}
                    · seq {item.sequence} · {item.frameType}
                  </td>
                  <td>{item.state}</td>
                  <td>
                    {item.attempts} ({item.retransmissions} retries)
                  </td>
                  <td>
                    {item.rttMs === null
                      ? "Unavailable"
                      : `${item.rttMs.toFixed(2)} ms`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.distributedTransmissions.length && (
          <Empty>No Agent-reported terminal outcomes can be correlated.</Empty>
        )}
        <p className="p-4 text-xs text-muted-foreground">
          Server observations and Agent reports are separate evidence sources.
          Telemetry is not cryptographic proof of delivery.
        </p>
      </Section>
    </>
  );
}

export function ServerMetrics() {
  const data = useNetwork();
  const details = data.serverMetricDetails;
  const values: Array<[string, number | null, string]> = [
    ["Frames received", data.metrics.frames, "validated cumulative frames"],
    ["Rejected frames", details.rejectedFrames, "bounded event count"],
    ["Known forwarding", data.metrics.forwarded, "successfully queued copies"],
    ["Flooding decisions", data.metrics.flooded, "unknown unicast decisions"],
    ["Flooded copies", details.floodCopies, "scheduled egress copies"],
    ["Filtered frames", details.filteredFrames, "ingress-port filters"],
    ["VLAN drops", details.vlanDrops, "isolation decisions"],
    ["Fault drops", data.metrics.faultDrops, "Server drop counter"],
    ["ACK drops", details.ackDrops, "bounded event count"],
    ["Corrupted copies", details.corruptedCopies, "bounded event count"],
    ["Packet-loss drops", details.packetLossDrops, "bounded event count"],
    ["Scheduler pending", data.metrics.schedulerQueueDepth, "current queue"],
    ["Scheduler active", details.schedulerActive, "current active deliveries"],
    ["Scheduler capacity", details.schedulerCapacity, "configured maximum"],
    ["Scheduler overflow", details.schedulerOverflow, "cumulative rejects"],
  ];
  return (
    <>
      <PageHeading
        title="Server Metrics"
        description="Real cumulative counters and bounded local rate samples derived from successive snapshots."
      />
      <div className="metric-grid">
        {values.map(([label, value, note]) => (
          <div className="metric" key={label}>
            <div className="metric-label">{label}</div>
            <div className="metric-value">
              {value === null ? (
                <span className="text-sm text-muted-foreground">
                  Unavailable
                </span>
              ) : (
                value.toLocaleString("en-US", { maximumFractionDigits: 2 })
              )}
            </div>
            <div className="metric-note text-muted-foreground">{note}</div>
          </div>
        ))}
      </div>
      <Section
        title="Locally sampled frame rate"
        icon={<Activity />}
        action={
          <span className="section-note">
            Last {data.metrics.history.length} polls · not persisted
          </span>
        }
      >
        <NetworkChart metric="fps" />
        <div className="legend">
          Rate is calculated from counter deltas and elapsed browser time. Null
          samples remain gaps.
        </div>
      </Section>
      <Section title="Distributed Agent telemetry" icon={<Activity />}>
        <div className="table-scroll">
          <table className="data-table" data-testid="distributed-telemetry">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Freshness</th>
                <th>Session / process</th>
                <th>Report</th>
                <th>RTT</th>
                <th>Retries / CRC</th>
                <th>Delivery</th>
              </tr>
            </thead>
            <tbody>
              {data.distributedTelemetry.map((item) => (
                <tr
                  key={item.sessionId}
                  data-testid={`telemetry-${item.nodeId}`}
                >
                  <td>
                    {item.nodeId}
                    <small className="block mono">
                      {item.virtualMac} · VLAN {item.vlan}
                    </small>
                  </td>
                  <td>
                    <span
                      className={
                        item.status === "AVAILABLE"
                          ? "text-success"
                          : "text-warning"
                      }
                    >
                      {item.status}
                    </span>
                    <small className="block">
                      {item.receivedAt ?? "Never reported"}
                      {item.ageSeconds === null
                        ? ""
                        : ` · ${item.ageSeconds.toFixed(1)}s ago`}
                    </small>
                  </td>
                  <td className="mono">
                    {item.sessionId}
                    <small className="block">
                      {item.processInstanceId ?? "Unavailable"}
                    </small>
                  </td>
                  <td>
                    {item.reportSequence ?? "—"}
                    <small className="block">
                      {item.measurementTimestamp ?? "Unavailable"}
                    </small>
                  </td>
                  <td>
                    {item.metrics?.["average_rtt_ms"] == null
                      ? "Unavailable"
                      : `${Number(item.metrics["average_rtt_ms"]).toFixed(2)} ms`}
                  </td>
                  <td>
                    {item.metrics?.["retransmissions"] ?? "—"} /{" "}
                    {item.metrics?.["crc_errors"] ?? "—"}
                  </td>
                  <td>
                    {item.metrics?.["delivered_transmissions"] ?? "—"} delivered
                    · {item.metrics?.["failed_transmissions"] ?? "—"} failed
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.distributedTelemetry.length && (
          <Empty>No Agent has reported telemetry.</Empty>
        )}
      </Section>
      <div className="overview-grid">
        <Section title="Server observed" icon={<Activity />}>
          <dl className="detail-list p-5">
            <div>
              <dt>Frames received</dt>
              <dd>{data.metrics.frames}</dd>
            </div>
            <div>
              <dt>CRC errors observed by Server</dt>
              <dd>{data.serverMetricDetails.rejectedFrames}</dd>
            </div>
          </dl>
        </Section>
        <Section title="Agent reported aggregate" icon={<Activity />}>
          <dl className="detail-list p-5">
            <div>
              <dt>Original transmissions</dt>
              <dd>
                {data.agentReportedMetrics["original_transmissions"] ??
                  "Unavailable"}
              </dd>
            </div>
            <div>
              <dt>Retransmissions</dt>
              <dd>
                {data.agentReportedMetrics["retransmissions"] ?? "Unavailable"}
              </dd>
            </div>
            <div>
              <dt>CRC errors</dt>
              <dd>
                {data.agentReportedMetrics["crc_errors"] ?? "Unavailable"}
              </dd>
            </div>
            <div>
              <dt>Weighted RTT</dt>
              <dd>
                {data.agentReportedMetrics["average_rtt_ms"] == null
                  ? "Unavailable"
                  : `${Number(data.agentReportedMetrics["average_rtt_ms"]).toFixed(2)} ms`}
              </dd>
            </div>
          </dl>
        </Section>
      </div>
      <PersistenceHealth value={data.serverPersistence} scope="Server" />
    </>
  );
}

export function ServerTransfers() {
  const data = useNetwork();
  return (
    <>
      <PageHeading
        title="Transfer History"
        description="Outgoing and incoming summaries reported independently by Agents."
      />
      <Notice>
        The Server stores metadata only. Downloads remain available exclusively
        from the receiving Agent.
      </Notice>
      <Section title="Agent-reported transfers" icon={<Activity />}>
        <div className="table-scroll">
          <table className="data-table" data-testid="server-transfer-history">
            <thead>
              <tr>
                <th>UUID</th>
                <th>Reporter / direction</th>
                <th>Source → destination</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Performance</th>
                <th>Integrity</th>
              </tr>
            </thead>
            <tbody>
              {data.distributedTransfers.map((item) => (
                <tr
                  key={`${item.reportingSessionId}-${item.id}-${item.direction}`}
                >
                  <td className="mono">{item.id}</td>
                  <td>
                    {item.reportingNodeId} · {item.direction}
                    <small className="block mono">
                      {item.reportingSessionId}
                    </small>
                  </td>
                  <td>
                    {item.source} → {item.destination}
                    <small className="block">VLAN {item.vlan}</small>
                  </td>
                  <td>
                    {item.status}
                    <small className="block">{item.telemetryStatus}</small>
                  </td>
                  <td>
                    {item.confirmedBytes.toLocaleString()} /{" "}
                    {item.totalBytes.toLocaleString()} B
                    <small className="block">
                      {item.completedChunks} / {item.totalChunks} chunks
                    </small>
                  </td>
                  <td>
                    {item.durationMs === null
                      ? "Unavailable"
                      : `${item.durationMs.toFixed(1)} ms`}
                    <small className="block">
                      Goodput{" "}
                      {item.goodput === null
                        ? "—"
                        : `${item.goodput.toFixed(1)} B/s`}{" "}
                      · NFP{" "}
                      {item.nfpRate === null
                        ? "—"
                        : `${item.nfpRate.toFixed(1)} B/s`}{" "}
                      · {item.retransmissions ?? "—"} retries
                    </small>
                  </td>
                  <td>
                    {item.integrityVerified === null
                      ? "Unavailable"
                      : item.integrityVerified
                        ? "Verified"
                        : "Failed"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.distributedTransfers.length && (
          <Empty>No transfer summaries have been reported.</Empty>
        )}
      </Section>
    </>
  );
}
