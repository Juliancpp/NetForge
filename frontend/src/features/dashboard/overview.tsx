import { Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  CircleX,
  Download,
  GitBranch,
  Layers,
  Monitor,
  Network,
  Radio,
  RefreshCw,
  ShieldAlert,
  TableProperties,
  Terminal,
} from "lucide-react";
import { useState } from "react";
import { NetworkChart } from "@/components/charts/network-chart";
import { AgentDetails } from "@/components/networking/inspectors";
import { Badge, Empty, PageHeading, Section } from "@/components/shared/ui";
import { NetworkTopology } from "@/components/topology/network-topology";
import { Button } from "@/components/ui/button";
import { downloadData, useNetwork } from "@/services/network";
import type { Agent, NetworkMetrics } from "@/types/network";

const metricDefinitions: {
  key: keyof Omit<NetworkMetrics, "history">;
  label: string;
  icon: typeof Monitor;
  note: string;
  tone: string;
}[] = [
  {
    key: "onlineNodes",
    label: "Online Nodes",
    icon: Monitor,
    note: "Heartbeat-confirmed nodes",
    tone: "text-success",
  },
  {
    key: "connectedAgents",
    label: "Connected Agents",
    icon: Radio,
    note: "Registered sessions",
    tone: "text-success",
  },
  {
    key: "vlanMembers",
    label: "VLAN Memberships",
    icon: Layers,
    note: "Logical assignments",
    tone: "text-primary",
  },
  {
    key: "learnedMacs",
    label: "Learned MACs",
    icon: TableProperties,
    note: "Dynamic table entries",
    tone: "text-primary",
  },
  {
    key: "frames",
    label: "NFP Frames",
    icon: Activity,
    note: "Validated at Server",
    tone: "text-primary",
  },
  {
    key: "forwarded",
    label: "Forwarding Decisions",
    icon: GitBranch,
    note: "Known unicast copies",
    tone: "text-success",
  },
  {
    key: "flooded",
    label: "Flooding Decisions",
    icon: RefreshCw,
    note: "Unknown destinations",
    tone: "text-warning",
  },
  {
    key: "faultDrops",
    label: "Fault Drops",
    icon: CircleX,
    note: "Logical drops",
    tone: "text-warning",
  },
  {
    key: "schedulerQueueDepth",
    label: "Scheduler Queue",
    icon: ShieldAlert,
    note: "Pending deliveries",
    tone: "text-primary",
  },
];

export function MetricGrid() {
  const { metrics } = useNetwork();
  return (
    <div className="metric-grid">
      {metricDefinitions.map((metric) => {
        const value = metrics[metric.key];
        return (
          <div className="metric" key={metric.key}>
            <div className="metric-label">
              {metric.label}
              <metric.icon />
            </div>
            <div className="metric-value">
              {value === null ? (
                <span className="text-sm text-muted-foreground">
                  Unavailable
                </span>
              ) : (
                value.toLocaleString("en-US", { maximumFractionDigits: 2 })
              )}
            </div>
            <div className={`metric-note ${metric.tone}`}>
              <span className="dot" />
              <span className="text-muted-foreground">{metric.note}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Overview() {
  const data = useNetwork();
  const [selected, setSelected] = useState<Agent | null>(null);
  const [interval, setInterval] = useState("30m");
  const api = data.connectivity.serverApi;
  return (
    <>
      <PageHeading
        title="Overview"
        description="A real-time view of your distributed network laboratory."
        action={
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                downloadData("netforge-server-snapshot.json", data)
              }
            >
              <Download />
              Export snapshot
            </Button>
            <select
              aria-label="Overview time interval"
              value={interval}
              onChange={(event) => setInterval(event.target.value)}
            >
              <option value="30m">Last 30 minutes</option>
              <option value="15m">Last 15 minutes</option>
              <option value="5m">Last 5 minutes</option>
            </select>
          </div>
        }
      />
      <div className="statusbar" data-testid="server-api-state">
        <span
          className={`flex items-center gap-2 ${api === "connected" ? "text-success" : "text-warning"}`}
        >
          <span className="dot" />
          Server API {api}
        </span>
        <span>
          Updated <span className="mono ml-2">{data.updatedAt}</span>
        </span>
        <span>
          NFP <span className="mono ml-2">v{data.version}</span>
        </span>
        <span className="ml-auto flex items-center gap-1 text-primary">
          <Radio size={12} />
          REST polling
        </span>
      </div>
      {data.connectivity.serverError && (
        <div className="notice" role="alert">
          {data.connectivity.serverError} No synthetic network data is shown.
        </div>
      )}
      <MetricGrid />
      <div className="overview-grid">
        <Section
          title="Network Topology"
          icon={<Network />}
          action={
            <Button variant="ghost" size="sm" asChild>
              <Link to="/server/$section" params={{ section: "topology" }}>
                Open topology
                <ArrowUpRight />
              </Link>
            </Button>
          }
        >
          <NetworkTopology onSelect={setSelected} />
        </Section>
        <Section
          title="NFP Activity"
          icon={<Activity />}
          action={<span className="section-note">Real cumulative samples</span>}
        >
          <div className="chart-summary">
            <div>
              <label>VALIDATED FRAMES</label>
              <strong className="text-primary">
                {data.metrics.frames.toLocaleString()}
              </strong>
            </div>
            <div>
              <label>FORWARDING DECISIONS</label>
              <strong>{data.metrics.forwarded.toLocaleString()}</strong>
            </div>
          </div>
          <NetworkChart metric="fps" interval={interval} />
          <div className="legend">
            <span className="text-primary">
              <span className="dot" /> Frame rate from real counter deltas
            </span>
            <span className="ml-auto">{interval} window</span>
          </div>
        </Section>
      </div>
      <div className="overview-bottom">
        <Section
          title="Connected Agents"
          icon={<Monitor />}
          action={
            <Button variant="ghost" size="sm" asChild>
              <Link to="/server/$section" params={{ section: "agents" }}>
                View all
                <ArrowRight />
              </Link>
            </Button>
          }
        >
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>NODE</th>
                  <th>VIRTUAL MAC</th>
                  <th>VLAN</th>
                  <th>STATUS</th>
                  <th>HEARTBEAT</th>
                </tr>
              </thead>
              <tbody>
                {data.agents.map((agent) => (
                  <tr
                    key={agent.id}
                    className="selectable"
                    onClick={() => setSelected(agent)}
                  >
                    <td>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setSelected(agent)}
                      >
                        <span className="node-avatar">
                          <Monitor size={12} />
                        </span>
                        <span className="mono">{agent.id}</span>
                      </Button>
                    </td>
                    <td className="mono text-muted-foreground">{agent.mac}</td>
                    <td>
                      <Badge tone={agent.vlan === 20 ? "violet" : "cyan"}>
                        {agent.vlan}
                      </Badge>
                    </td>
                    <td>
                      <Badge
                        tone={agent.status === "online" ? "success" : "muted"}
                      >
                        {agent.status}
                      </Badge>
                    </td>
                    <td className="mono text-muted-foreground">
                      {agent.heartbeat}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.agents.length === 0 && (
            <Empty>
              {api === "connected"
                ? "No connected agents."
                : "Server data unavailable."}
            </Empty>
          )}
          <div className="legend" data-testid="connected-agent-count">
            <CheckCircle2 size={11} className="text-success" />
            {data.agents.length} registered agents
          </div>
        </Section>
        <Section
          title="Recent Events"
          icon={<Terminal />}
          action={
            <Button variant="ghost" size="sm" asChild>
              <Link to="/server/$section" params={{ section: "logs" }}>
                View logs
                <ArrowRight />
              </Link>
            </Button>
          }
        >
          {data.serverEvents.slice(0, 4).map((event) => (
            <div className="event-row" key={event.id}>
              <div
                className={`event-icon ${event.severity === "success" ? "text-success" : event.severity === "warning" ? "text-warning" : "text-primary"}`}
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
          {!data.serverEvents.length && (
            <Empty>No server events available.</Empty>
          )}
        </Section>
      </div>
      {selected && (
        <AgentDetails agent={selected} onClose={() => setSelected(null)} />
      )}
    </>
  );
}
