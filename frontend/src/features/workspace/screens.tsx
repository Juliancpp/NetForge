import { Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowRight,
  Cable,
  FileText,
  GitBranch,
  Layers,
  MessageSquare,
  Network,
  Settings,
  ShieldAlert,
} from "lucide-react";
import { NetworkChart } from "@/components/charts/network-chart";
import { Badge, Notice, PageHeading, Section } from "@/components/shared/ui";
import { NetworkTopology } from "@/components/topology/network-topology";
import { MetricGrid } from "@/features/dashboard/overview";
import { useNetwork } from "@/services/network";

export function TopologyScreen() {
  return (
    <>
      <PageHeading
        title="Network Topology"
        description="Logical topology rendered from demonstrative service fixtures."
      />
      <Notice>
        Topology reflects demo fixtures only; it does not discover or configure
        physical network equipment.
      </Notice>
      <Section title="Laboratory topology" icon={<Network />}>
        <NetworkTopology large />
      </Section>
    </>
  );
}

export function MetricsScreen() {
  return (
    <>
      <PageHeading
        title="Performance Metrics"
        description="Fixture-based visualizations reserved for future backend measurements."
      />
      <Notice>
        Values below are sample fixtures, not measurements from a running
        laboratory.
      </Notice>
      <MetricGrid />
      <div className="overview-grid">
        <Section title="Throughput fixture" icon={<Activity />}>
          <NetworkChart metric="throughput" compare />
        </Section>
        <Section title="Round-trip time fixture" icon={<Activity />}>
          <NetworkChart metric="rtt" compare />
        </Section>
      </div>
    </>
  );
}

export function PendingScreen({
  title,
  description,
  icon,
}: {
  title: string;
  description: string;
  icon: "vlans" | "flows" | "fault" | "settings";
}) {
  const Icon = {
    vlans: Layers,
    flows: GitBranch,
    fault: ShieldAlert,
    settings: Settings,
  }[icon];
  return (
    <>
      <PageHeading title={title} description={description} />
      <section className="section">
        <div className="empty">
          <Icon size={28} />
          <strong className="block text-sm text-foreground">
            Pending backend integration
          </strong>
          <p className="mx-auto mt-2 max-w-md leading-relaxed">
            This workspace surface has been reserved in Phase 01. It
            intentionally has no control buttons until its server contract and
            behavior are implemented.
          </p>
        </div>
      </section>
    </>
  );
}

export function AgentUnavailableNotice({
  error,
  note,
}: {
  error: string;
  note?: string | undefined;
}) {
  return (
    <Notice>
      <div className="flex flex-1 flex-wrap items-center justify-between gap-3">
        <span>
          {error}
          {note ? ` ${note}` : ""} This interface requires a local Python Agent
          service.
        </span>
        <Link
          to="/join"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-current px-3 py-1 font-medium text-foreground hover:bg-secondary"
        >
          Join Classroom in browser
          <ArrowRight size={14} />
        </Link>
      </div>
    </Notice>
  );
}

export function AgentOverview() {
  const data = useNetwork();
  const identity = data.agentIdentity;
  return (
    <>
      <PageHeading
        title="Agent Overview"
        description="Live state reported by the local NetForge Agent."
      />
      {data.connectivity.agentError && (
        <AgentUnavailableNotice
          error={data.connectivity.agentError}
          note="No synthetic Agent data is shown."
        />
      )}
      <div className="overview-grid">
        <Section title="Connection state" icon={<Cable />}>
          <div className="p-5" data-testid="agent-connection-state">
            <div className="flex flex-wrap gap-2">
              <Badge
                tone={
                  data.connectivity.agentApi === "connected"
                    ? "success"
                    : "warning"
                }
              >
                Backend {data.connectivity.agentApi}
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
                <dt>Agent REST</dt>
                <dd>{data.settings.apiUrl}</dd>
              </div>
              <div>
                <dt>Events WebSocket</dt>
                <dd>{data.settings.wsUrl}</dd>
              </div>
              <div>
                <dt>Server NFP</dt>
                <dd>{identity?.serverUrl ?? data.settings.address}</dd>
              </div>
              <div>
                <dt>Last update</dt>
                <dd>{data.updatedAt}</dd>
              </div>
            </dl>
          </div>
        </Section>
        <Section title="Agent identity" icon={<Network />}>
          <div className="p-5" data-testid="agent-identity">
            <dl className="detail-list">
              <div>
                <dt>Node ID</dt>
                <dd>{identity?.nodeId ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Hostname</dt>
                <dd>{identity?.hostname ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Virtual MAC</dt>
                <dd>{identity?.virtualMac ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Session UUID</dt>
                <dd>{data.session}</dd>
              </div>
              <div>
                <dt>VLAN</dt>
                <dd>{identity?.vlanId ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Connected peers</dt>
                <dd>{identity?.peers ?? "Unavailable"}</dd>
              </div>
            </dl>
          </div>
        </Section>
      </div>
      <div className="overview-grid">
        <Section title="Local metrics" icon={<Activity />}>
          <div className="p-5" data-testid="agent-metrics">
            <dl className="detail-list">
              <div>
                <dt>RTT average</dt>
                <dd>
                  {data.metrics.rtt === null
                    ? "Unavailable"
                    : `${data.metrics.rtt.toFixed(2)} ms`}
                </dd>
              </div>
              <div>
                <dt>Transmissions</dt>
                <dd>{data.metrics.agentTransmissions}</dd>
              </div>
              <div>
                <dt>NFP bytes</dt>
                <dd>{data.metrics.agentNfpBytes}</dd>
              </div>
              <div>
                <dt>Retransmissions</dt>
                <dd>{data.metrics.retransmissions}</dd>
              </div>
              <div>
                <dt>CRC errors</dt>
                <dd>{data.metrics.crcErrors}</dd>
              </div>
              <div>
                <dt>Active transfers</dt>
                <dd>{data.metrics.activeTransfers}</dd>
              </div>
              <div>
                <dt>Transfer history</dt>
                <dd>{data.transfers.length}</dd>
              </div>
            </dl>
          </div>
        </Section>
        <Section title="Recent Agent events" icon={<Activity />}>
          {data.agentEvents.slice(0, 6).map((event) => (
            <div className="event-row" key={event.id}>
              <div
                className={`event-icon ${event.severity === "error" ? "text-destructive" : event.severity === "warning" ? "text-warning" : "text-primary"}`}
              >
                <span className="dot" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex justify-between gap-2">
                  <span className="mono text-[9px]">{event.category}</span>
                  <time>{event.timestamp}</time>
                </div>
                <p>{event.message}</p>
              </div>
            </div>
          ))}
          {!data.agentEvents.length && (
            <div className="empty">No Agent events available.</div>
          )}
        </Section>
      </div>
    </>
  );
}

export function AgentMessages() {
  const data = useNetwork();
  return (
    <>
      <PageHeading
        title="Messages"
        description="Read-only message fixtures for the agent-side conversation surface."
      />
      <Notice>
        Sending is unavailable until an agent backend and delivery contract
        exist.
      </Notice>
      <Section title="Demo message history" icon={<MessageSquare />}>
        <div className="message-history">
          {data.messages.map((message) => (
            <article
              key={message.id}
              className={`message ${message.source === "NODE-A" ? "outgoing" : ""}`}
            >
              <p>{message.text}</p>
              <div className="message-meta">
                <span>
                  {message.source} → {message.destination}
                </span>
                <span>{message.timestamp}</span>
                <span>{message.status}</span>
              </div>
            </article>
          ))}
        </div>
      </Section>
    </>
  );
}

export function AgentConnection() {
  const data = useNetwork();
  return (
    <>
      <PageHeading
        title="Connection Settings"
        description="Configuration fields are displayed for integration planning only."
      />
      <Notice>No connection attempt is available in demo mode.</Notice>
      <Section title="Agent configuration" icon={<Settings />}>
        <div className="form-section">
          <div className="form-grid">
            {[
              ["Agent name", data.settings.name],
              ["Server address", "Not configured"],
              ["API URL", "Not configured"],
              ["WebSocket URL", "Not configured"],
              ["ACK timeout", `${data.settings.ackTimeout} ms`],
              ["Maximum retries", String(data.settings.maxRetries)],
            ].map(([label, value]) => (
              <label key={label} className="field-label">
                {label}
                <input value={value} readOnly aria-label={label} />
              </label>
            ))}
          </div>
          <p className="mt-6 text-xs leading-relaxed text-muted-foreground">
            Editable connection configuration and persistence await the Python
            service contract.
          </p>
        </div>
      </Section>
    </>
  );
}

export function AgentTransferNotice() {
  return (
    <div className="notice">
      <FileText />
      Transfer records are demo fixtures; no file bytes can be sent or received
      in this phase.
    </div>
  );
}
